import { API_URL, authFetch, demoCredentialGeneration, getSessionUser } from '../../../config';
import {
  cartItems,
  isCartCurrent,
  rememberCartOwner,
  renewalUnavailable,
  verifyCartRenewal,
  persistCart,
  type CartItem,
} from './cartState';
import { invalidateCheckoutAttempt } from './checkoutAttempt';

// Monotonic sequence guard: syncToBackend calls are fire-and-forget with no
// sequencing between them, so responses can arrive out of order (e.g. an
// older call's PUT resolves AFTER a newer call's PUT already succeeded and
// updated the store). Each call captures its own sequence number at call
// time; if a newer sync has already started by the time this call's
// response comes back, this call's failure is stale and must not roll back
// state that a newer, already-confirmed sync established.
let syncSeq = 0;

const inFlightSyncs = new Set<Promise<boolean>>();
// True when the server's cart may differ from the local one: a sync failed, or
// two syncs overlapped (they can land in either order).
let serverCartUncertain = false;

// Checkout waits for cart syncs, so a request that never ends must not block it.
const SYNC_TIMEOUT_MS = 15_000;

// Background sync to backend API.
// `previousItems` must reflect the cart state BEFORE the optimistic local
// update, so that a failed sync can roll back to a known-good state.
// Resolves to whether the server accepted the cart; it never rejects.
export async function syncToBackend(
  items: CartItem[],
  previousItems: CartItem[],
): Promise<boolean> {
  const sessionUser = getSessionUser();
  if (!sessionUser) return true; // Not authenticated — skip sync

  const mySeq = ++syncSeq;
  const overlapped = inFlightSyncs.size > 0;
  if (overlapped) serverCartUncertain = true;

  const request = sendCart(items, previousItems, mySeq);
  inFlightSyncs.add(request);
  const accepted = await request;
  inFlightSyncs.delete(request);

  if (!accepted) serverCartUncertain = true;
  else if (!overlapped && mySeq === syncSeq) serverCartUncertain = false;
  return accepted;
}

async function sendCart(
  items: CartItem[],
  previousItems: CartItem[],
  mySeq: number,
): Promise<boolean> {
  // These rows belong to the demo session that sent them. Once it ends or is
  // replaced, rolling back would save them into somebody else's cart.
  const generation = demoCredentialGeneration();
  const superseded = () => demoCredentialGeneration() !== generation;
  try {
    const payload = items.map((i) => ({ productId: i.productId, quantity: i.quantity }));
    const res = await authFetch(`${API_URL}/api/cart`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ items: payload }),
      // `keepalive` gives this request its best chance of actually reaching
      // the server if the page navigates away right after this call (e.g.
      // addToCart immediately followed by the user opening /cart, or
      // checkout()'s redirect to '/'). It does not cover the CORS preflight
      // that a cross-origin PUT with a JSON body + credentials triggers, so
      // a fast-enough navigation can still cancel the request before we
      // ever get a response — see the catch block below for how that case
      // is handled.
      keepalive: true,
      signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
    });

    if (superseded()) return false;
    if (!res.ok) {
      // The backend saw the request and explicitly rejected this cart
      // state (validation error, auth issue, etc). That is a real failure —
      // but only roll back if no newer sync has started since this one was
      // issued. If a newer call already started, its (likely successful)
      // result supersedes this stale failure, and rolling back here would
      // clobber state the user already saw confirmed.
      if (mySeq === syncSeq) {
        cartItems.set(previousItems);
        persistCart(previousItems);
      }
      window.dispatchEvent(
        new CustomEvent('cart-sync-error', {
          detail: { message: 'No se pudo sincronizar el carrito con el servidor.' },
        }),
      );
    }
    return res.ok;
  } catch {
    // `fetch()` itself threw, meaning we never got a response at all. This
    // is ambiguous — it can mean the network is genuinely down, but in
    // practice it is overwhelmingly the browser cancelling this in-flight
    // request (or its CORS preflight) because the document navigated away
    // right after the optimistic local update was applied. Unlike a
    // confirmed server rejection above, we deliberately do NOT roll back
    // local state here: the optimistic update already reflects what the
    // user did, and undoing it based on a request we cancelled ourselves
    // would silently corrupt state the user already saw applied (e.g. a
    // checkout that reported success). The server cart is marked uncertain,
    // so checkout sends the cart again before it creates an order.
    if (superseded()) return false;
    window.dispatchEvent(
      new CustomEvent('cart-sync-error', {
        detail: { message: 'No se pudo sincronizar el carrito con el servidor.' },
      }),
    );
    return false;
  }
}

// Trailing-edge debounce sitting between the mutation methods and
// syncToBackend: rapid mutations coalesce into a single PUT carrying the
// cart state as of the last mutation in the burst. A mutation stream
// sustained past SYNC_MAX_WAIT_MS still flushes without waiting for a quiet
// period, so a continuous stream of mutations cannot postpone the sync
// indefinitely.
export const SYNC_DEBOUNCE_MS = 300;
export const SYNC_MAX_WAIT_MS = 1000;

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
let pendingItems: CartItem[] | null = null;
// null doubles as "is a burst open?" and "what is the rollback baseline?".
// previousItems can legitimately be [], so the sentinel must be null, never
// `.length` or `debounceTimer !== null` (the cap timer can fire and leave
// the debounce handle stale for one tick).
let burstPreviousItems: CartItem[] | null = null;
// Credential generation the open burst was made under.
let burstGeneration = 0;
let burstRevision = 0;
let renewing: Promise<boolean> | null = null;

export function scheduleSync(items: CartItem[], previousItems: CartItem[]): void {
  // A changed cart is a new purchase, never a retry of the previous one.
  invalidateCheckoutAttempt();

  if (!getSessionUser()) return; // Guest carts never arm a timer.

  burstRevision++;
  pendingItems = items; // Latest snapshot wins.

  if (burstPreviousItems === null) {
    // First mutation of this burst: capture the rollback baseline once and
    // arm the ceiling timer once — never re-armed for the rest of the burst.
    burstPreviousItems = previousItems;
    burstGeneration = demoCredentialGeneration();
    rememberCartOwner();
    maxWaitTimer = setTimeout(() => void flushCartSync(), SYNC_MAX_WAIT_MS);
  }

  if (debounceTimer !== null) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => void flushCartSync(), SYNC_DEBOUNCE_MS); // Quiet window, re-armed every call.
}

// For an edit that leaves an unresolved purchase as it was. Saving the cart now
// would put lines that may already be ordered back on sale to the buyer, and
// closing the attempt would let them be bought twice. The cart is saved by
// saveHeldCart() after the purchase, or by the next confirmCartSync().
export function holdCartSync(): void {
  if (getSessionUser()) serverCartUncertain = true;
}

/** After a purchase: saves what is left if an edit was held during it. */
export function saveHeldCart(): void {
  if (!serverCartUncertain) return;
  const items = cartItems.get();
  void syncToBackend(items, items);
}

// Clears both timers and resets all scheduler state without issuing a
// request. Production caller: CartService.loadCartFromStorage(), which
// re-establishes the baseline from localStorage and therefore invalidates
// any open burst. Also the test-suite reset hook — module state here is a
// singleton shared across a whole test file.
export function discardPendingSync(): void {
  burstRevision++;
  if (debounceTimer !== null) clearTimeout(debounceTimer);
  if (maxWaitTimer !== null) clearTimeout(maxWaitTimer);
  debounceTimer = null;
  maxWaitTimer = null;
  pendingItems = null;
  burstPreviousItems = null;
}

// Additive accessor consumed by cartHydration.ts's replace-mode guard: true
// while a debounce burst is open (armed by scheduleSync, cleared by
// discardPendingSync/flushCartSync). See burstPreviousItems above for why
// null is the sentinel.
export function hasPendingSync(): boolean {
  return burstPreviousItems !== null;
}

// Returns a Promise so a caller that needs the flushed PUT to actually land
// before doing something else (cartHydration.ts's pre-GET flush) can await
// it. Resolves to whether the server accepted the flushed cart (true when
// there was nothing to flush). Fire-and-forget callers (pagehide/hidden-tab
// listeners, the debounce/max-wait timers) ignore the result.
export function flushCartSync(): Promise<boolean> {
  const items = pendingItems;
  const previous = burstPreviousItems;
  if (items === null || previous === null) return renewing ?? Promise.resolve(true);
  // Reset BEFORE issuing the request, so a mutation arriving during the
  // in-flight PUT opens a genuinely new burst instead of being folded into
  // the one that is already in flight.
  discardPendingSync();
  if (burstGeneration !== demoCredentialGeneration()) {
    const revision = burstRevision;
    const generation = demoCredentialGeneration();
    const pending = verifyCartRenewal().then((verified) => {
      if (
        !verified &&
        revision === burstRevision &&
        items === cartItems.get() &&
        generation === demoCredentialGeneration() &&
        renewalUnavailable()
      ) {
        // Keep the original generation and rollback baseline. A later explicit
        // flush must prove continuity again; never loop on an unavailable probe.
        pendingItems = items;
        burstPreviousItems = previous;
      }
      if (
        !verified ||
        revision !== burstRevision ||
        generation !== demoCredentialGeneration() ||
        !isCartCurrent() ||
        items !== cartItems.get()
      )
        return false;
      return syncToBackend(items, previous);
    });
    renewing = pending;
    void pending.finally(() => {
      if (renewing === pending) renewing = null;
    });
    return pending;
  }
  return syncToBackend(items, previous);
}

/**
 * Resolves to true only when the server holds the cart the buyer sees now.
 * Stops at the first failure instead of retrying: a rejected sync rolls the
 * visible cart back, and the buyer has to see that before ordering.
 */
export async function confirmCartSync(): Promise<boolean> {
  if (renewing && !(await renewing)) return false;
  while (hasPendingSync() || inFlightSyncs.size > 0 || serverCartUncertain) {
    const earlier = [...inFlightSyncs];
    if (hasPendingSync() || earlier.length > 0) {
      const results = await Promise.all([flushCartSync(), ...earlier]);
      if (results.includes(false)) return false;
    } else {
      // The buyer can change the cart during this request, so check again after it.
      if (!isCartCurrent()) return false;
      const items = cartItems.get();
      if (!(await syncToBackend(items, items))) return false;
    }
  }
  return true;
}

// Test-suite reset hook: module state is shared across a whole test file.
export function resetCartSync(): void {
  discardPendingSync();
  inFlightSyncs.clear();
  serverCartUncertain = false;
}

let teardownFlushListeners: (() => void) | null = null;

// Binds forced-flush triggers so a pending burst is never lost to page
// unload: `pagehide` on `win`, `visibilitychange` (filtered to `hidden`) on
// `doc`. Idempotent — a second call while already registered returns the
// same teardown without re-binding, mirroring cartBadge.ts's register-once/
// return-cleanup convention. `beforeunload` is deliberately not used.
export function registerCartFlushListeners(
  win: Window = window,
  doc: Document = document,
): () => void {
  if (teardownFlushListeners) return teardownFlushListeners;

  const onPagehide = () => void flushCartSync();
  const onVisibilityChange = () => {
    if (doc.visibilityState === 'hidden') void flushCartSync();
  };

  win.addEventListener('pagehide', onPagehide);
  doc.addEventListener('visibilitychange', onVisibilityChange);

  let active = true;
  const teardown = () => {
    if (!active) return;
    active = false;
    win.removeEventListener('pagehide', onPagehide);
    doc.removeEventListener('visibilitychange', onVisibilityChange);
    teardownFlushListeners = null;
  };
  teardownFlushListeners = teardown;
  return teardown;
}

// Self-register at import so no entry point can forget to wire the forced
// flush. No-op during Astro SSR and under vitest's default `node` test
// environment, where `window`/`document` are undefined at import time.
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  registerCartFlushListeners();
}
