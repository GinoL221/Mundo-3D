import {
  API_URL,
  apiFetch,
  authFetch,
  demoCredentialGeneration,
  getSessionUser,
  isOperationalRole,
} from '../../../config';
import {
  cartItems,
  claimCart,
  isPurchasable,
  persistCart,
  purchasableItems,
  type CartAvailability,
  type CartItem,
} from './cartState';
import { flushCartSync, hasPendingSync, scheduleSync } from './cartSync';
import { invalidateCheckoutAttempt, getUnresolvedCheckoutKey } from './checkoutAttempt';

// The frontend cannot import from backend/; this mirrors backend
// ShoppingCartDTO / GetCartResult and is kept in sync by hand.
export interface ServerCartItemDTO {
  idProduct: number;
  quantity: number;
  unitPrice: number;
  availability?: CartAvailability;
  product: { idProduct: number; nameProduct: string; price: number; image: string | null };
}

export interface ServerCartResponse {
  items: ServerCartItemDTO[];
  total: number;
}

export const MAX_ITEM_QUANTITY = 99;

export interface PriceDrift {
  name: string;
  oldPrice: number;
  newPrice: number;
}

export interface HydrationResult {
  ok: boolean; // false ⇒ local state was NOT touched
  items: CartItem[]; // state now in the store (or the untouched local state)
  priceDrifts: PriceDrift[]; // [] unless ok
  syncScheduled: boolean; // true only when a merge PUT was issued
  reason?: 'guest' | 'operational' | 'network' | 'http' | 'superseded';
}

// Maps a GET /api/cart DTO entry to the local CartItem shape. unitPrice comes
// from the current product price (product.price), never the cart row's own
// stored unitPrice — that row-level value only reflects what the price was
// when the item was added server-side, not what the item is worth now.
export function mapServerCart(dtos: ServerCartItemDTO[]): CartItem[] {
  return dtos.map((dto) => ({
    productId: dto.idProduct,
    name: dto.product.nameProduct,
    image: dto.product.image ?? '',
    unitPrice: dto.product.price,
    quantity: dto.quantity,
    ...(dto.availability && { availability: dto.availability }),
  }));
}

// Unions a local (guest) cart with the server's cart by productId. Overlap
// sums quantities; server wins on name/image/unitPrice for overlapping items
// (the server is authority and re-prices at sync anyway — drift is reported,
// not resisted). Every merged item is clamped to MAX_ITEM_QUANTITY, not only
// summed ones, because addToCart has no client-side cap today and a
// local-only item can already exceed it. Items left non-finite or below 1
// after clamping are dropped, since the backend validator 400s the WHOLE
// PUT on an out-of-bounds quantity — one corrupt entry must not veto the
// rest of the merge. Output order is deterministic: server items in server
// order, then local-only items appended in their original local order.
export function mergeCartItems(local: CartItem[], server: CartItem[]): CartItem[] {
  const remainingLocalByProduct = new Map(local.map((item) => [item.productId, item]));
  const merged: CartItem[] = [];

  for (const serverItem of server) {
    const localItem = remainingLocalByProduct.get(serverItem.productId);
    if (localItem) {
      merged.push({ ...serverItem, quantity: localItem.quantity + serverItem.quantity });
      remainingLocalByProduct.delete(serverItem.productId);
    } else {
      merged.push({ ...serverItem });
    }
  }

  for (const localOnlyItem of remainingLocalByProduct.values()) {
    merged.push({ ...localOnlyItem });
  }

  return merged
    .map((item) => ({ ...item, quantity: Math.min(MAX_ITEM_QUANTITY, item.quantity) }))
    .filter((item) => Number.isFinite(item.quantity) && item.quantity >= 1);
}

// Compares the price the user last saw locally against the server's current
// price, for products present in both sets only — a server-only item has no
// locally-known price to have drifted from. Deliberately ignores the DTO's
// own `hasPriceDrift` field: that field compares the cart row's stored price
// against the current product price (a different, server-internal
// comparand), not what the user actually saw client-side.
export function detectPriceDrift(local: CartItem[], server: CartItem[]): PriceDrift[] {
  const localByProduct = new Map(local.map((item) => [item.productId, item]));
  const drifts: PriceDrift[] = [];

  for (const serverItem of server) {
    const localItem = localByProduct.get(serverItem.productId);
    if (isPurchasable(serverItem) && localItem && localItem.unitPrice !== serverItem.unitPrice) {
      drifts.push({
        name: serverItem.name,
        oldPrice: localItem.unitPrice,
        newPrice: serverItem.unitPrice,
      });
    }
  }

  return drifts;
}

/** The last price the buyer saw for each line that was already in the cart. */
function withSeenPrices(seen: CartItem[], current: CartItem[]): CartItem[] {
  const seenById = new Map(seen.map((item) => [item.productId, item.unitPrice]));
  return current.map((item) => ({
    ...item,
    unitPrice: seenById.get(item.productId) ?? item.unitPrice,
  }));
}

// A line off sale shows no price, so the buyer has not seen a new one. Keeping
// the last seen price lets the change be announced once it can be bought again.
function keepSeenPrices(seen: CartItem[], current: CartItem[]): CartItem[] {
  const withSeen = withSeenPrices(seen, current);
  return current.map((item, index) => (isPurchasable(item) ? item : withSeen[index]));
}

interface CatalogueProductDTO {
  idProduct: number;
  nameProduct: string;
  price: number;
  stock: number;
}

// A guest has no server cart, so its rows are checked against the catalogue,
// which leaves archived products out. Any failure keeps the cart as it is.
export async function refreshGuestCart(): Promise<PriceDrift[]> {
  if (getSessionUser() || cartItems.get().length === 0) return [];
  const generation = demoCredentialGeneration();
  try {
    const res = await apiFetch(`${API_URL}/api/products`);
    if (!res.ok) return [];
    const { products } = (await res.json()) as { products?: CatalogueProductDTO[] };
    if (!Array.isArray(products)) return [];
    if (getSessionUser() || demoCredentialGeneration() !== generation) return [];

    const byId = new Map(products.map((product) => [product.idProduct, product]));
    // Read after the response: the buyer may have edited the cart meanwhile.
    const current = cartItems.get();
    const refreshed = current.map((item): CartItem => {
      const product = byId.get(item.productId);
      if (!product) return { ...item, availability: 'unavailable' };
      return {
        ...item,
        name: product.nameProduct,
        unitPrice: product.price,
        availability: product.stock === 0 ? 'out_of_stock' : 'available',
      };
    });
    const adopted = keepSeenPrices(current, refreshed);
    cartItems.set(adopted);
    persistCart(adopted);
    return detectPriceDrift(current, refreshed);
  } catch {
    return [];
  }
}

// Reconciles local cart state against GET /api/cart. Never rejects and never
// writes local state on any failure path — the whole body sits in one
// try/catch so the returned promise always resolves, and every early return
// happens before the terminal store write. Both modes flush any pending
// debounce burst before the GET so a just-made local edit reaches the server
// before we read it back (checkout's own scheduleSync+flushCartSync pattern
// is reused, never bypassed, for the merge write itself).
export async function hydrateFromServer(options?: {
  mergeLocal?: boolean;
}): Promise<HydrationResult> {
  // Read at call time, before any await — this is the guest/pre-hydration
  // snapshot used for the merge/shouldMerge decision and for drift
  // detection, per design's "mode is an explicit flag" decision.
  const initialLocal = cartItems.get();
  const credentialGeneration = demoCredentialGeneration();
  const superseded = (): HydrationResult => ({
    ok: false,
    items: cartItems.get(),
    priceDrifts: [],
    syncScheduled: false,
    reason: 'superseded',
  });

  try {
    const sessionUser = getSessionUser();
    if (!sessionUser) {
      return {
        ok: false,
        items: initialLocal,
        priceDrifts: [],
        syncScheduled: false,
        reason: 'guest',
      };
    }
    if (isOperationalRole(sessionUser)) {
      return {
        ok: false,
        items: initialLocal,
        priceDrifts: [],
        syncScheduled: false,
        reason: 'operational',
      };
    }

    // Awaited: the GET below must observe this PUT's result, not race it.
    // flushCartSync() fires the PUT with keepalive but does not itself
    // guarantee it has landed server-side — without this await, a burst
    // flushed here could still be in flight when the GET resolves, and its
    // (stale) response would overwrite the very state we just flushed.
    const flushed = await flushCartSync();
    if (!flushed && hasPendingSync()) return superseded();
    if (demoCredentialGeneration() !== credentialGeneration) return superseded();

    let res: Response;
    try {
      res = await authFetch(`${API_URL}/api/cart`, { method: 'GET' });
    } catch {
      return {
        ok: false,
        items: cartItems.get(),
        priceDrifts: [],
        syncScheduled: false,
        reason: 'network',
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        items: cartItems.get(),
        priceDrifts: [],
        syncScheduled: false,
        reason: 'http',
      };
    }

    let server: CartItem[];
    try {
      const body = (await res.json()) as ServerCartResponse;
      if (!Array.isArray(body.items))
        throw new Error('malformed cart response: items is not an array');
      server = mapServerCart(body.items);
    } catch {
      return {
        ok: false,
        items: cartItems.get(),
        priceDrifts: [],
        syncScheduled: false,
        reason: 'http',
      };
    }

    // A response (including its asynchronously parsed body) belongs only to
    // the demo credential generation that initiated this hydration.
    if (demoCredentialGeneration() !== credentialGeneration) return superseded();

    // The server already confirmed the cart of an unresolved checkout. Merging
    // it again would double it, or bring back a cart that was ordered.
    const shouldMerge =
      options?.mergeLocal === true &&
      initialLocal.length > 0 &&
      getUnresolvedCheckoutKey() === null;

    if (!shouldMerge) {
      // A burst that opened DURING the GET (after our own pre-flush above)
      // means the user mutated the cart while we were mid-flight; adopting
      // the older server snapshot now would visibly undo their click.
      if (hasPendingSync()) {
        return {
          ok: false,
          items: cartItems.get(),
          priceDrifts: [],
          syncScheduled: false,
          reason: 'superseded',
        };
      }

      // Buyable lines on the server were not ordered, so the next checkout is a
      // new attempt and must not replay an earlier order.
      if (purchasableItems(server).length > 0) invalidateCheckoutAttempt();

      const priceDrifts = detectPriceDrift(initialLocal, server);
      server = keepSeenPrices(initialLocal, server);
      claimCart(server);
      cartItems.set(server);
      persistCart(server);
      return { ok: true, items: server, priceDrifts, syncScheduled: false };
    }

    // Login leaves this page before it can show a notice. Keeping the price the
    // guest saw lets /cart announce the change; checkout verifies it anyway.
    const merged = withSeenPrices(initialLocal, mergeCartItems(initialLocal, server));
    claimCart();
    cartItems.set(merged);
    persistCart(merged);
    // Never call syncToBackend() directly — scheduleSync + flushCartSync is
    // checkout()'s proven pattern: it coalesces into the merge PUT whatever
    // burst opened during the GET (rollback baseline: the server snapshot;
    // an already-open mid-flight burst keeps ITS OWN older baseline).
    scheduleSync(merged, server);
    // Deliberately not awaited: nothing after this point re-reads server
    // state, and the PUT's own `keepalive: true` already covers the
    // redirect that immediately follows in LoginForm.astro.
    void flushCartSync();
    return { ok: true, items: merged, priceDrifts: [], syncScheduled: true };
  } catch {
    return {
      ok: false,
      items: cartItems.get(),
      priceDrifts: [],
      syncScheduled: false,
      reason: 'network',
    };
  }
}
