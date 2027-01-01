import { atom, computed } from 'nanostores';
import { captureCartIdentity, verifyCartIdentity, type CartIdentity } from './cartContinuity';
import { demoCredentialGeneration, isDemoSessionActive } from '../../../config';

export const STANDARD_CART_STORAGE_KEY = 'cart';
export const DEMO_CART_STORAGE_KEY = 'm3d_demo_cart';

export function getCartStorageKey(): string {
  return isDemoSessionActive() ? DEMO_CART_STORAGE_KEY : STANDARD_CART_STORAGE_KEY;
}

export type CartAvailability = 'available' | 'out_of_stock' | 'unavailable';

export interface CartItem {
  productId: number;
  name: string;
  image: string;
  unitPrice: number;
  quantity: number;
  /** Missing in carts saved before the server reported it: still buyable. */
  availability?: CartAvailability;
}

export function isPurchasable(item: Pick<CartItem, 'availability'>): boolean {
  return !item.availability || item.availability === 'available';
}

/** What is being bought. The rest stays in the cart without adding to the total. */
export function purchasableItems(items: readonly CartItem[] = cartItems.get()): CartItem[] {
  return items.filter(isPurchasable);
}

export interface APICartSyncPayload {
  items: {
    productId: number;
    quantity: number;
  }[];
}

// Core state atoms
export const cartItems = atom<CartItem[]>([]);

// Credential generation the rows in memory were loaded for; null until loaded.
let cartGeneration: number | null = null;

let owner: CartIdentity | null = null;
let serverRows: CartItem[] | null = null;
let baseline = 0;
let renewedFrom: number | null = null;
let unavailableGeneration: number | null = null;

export function renewalUnavailable(): boolean {
  return unavailableGeneration === demoCredentialGeneration();
}

export function wasCartRenewed(generation: number): boolean {
  return renewedFrom === generation && isCartCurrent();
}
let verification: { generation: number; result: Promise<boolean> } | null = null;

/** Storage is not evidence that the server returned these rows for this demo. */
export function claimCart(rows: CartItem[] | null = null): void {
  baseline++;
  renewedFrom = null;
  unavailableGeneration = null;
  verification = null;
  serverRows = rows;
  cartGeneration = demoCredentialGeneration();
  owner = captureCartIdentity();
}

export function isServerCart(rows: CartItem[]): boolean {
  return rows === serverRows && isCartCurrent();
}

export function rememberCartOwner(): void {
  if (isCartCurrent() && !owner) owner = captureCartIdentity();
}

/** Rebind only this cart, never pending payment actions or the global credential. */
export function verifyCartRenewal(): Promise<boolean> {
  const generation = demoCredentialGeneration();
  if (cartGeneration === generation) return Promise.resolve(true);
  if (!owner || !isDemoSessionActive()) return Promise.resolve(false);
  if (verification?.generation === generation) return verification.result;
  const original = baseline;
  let unavailable = false;
  const result = verifyCartIdentity(owner, generation, () => {
    unavailable = true;
  }).then((matches) => {
    if (original !== baseline || generation !== demoCredentialGeneration()) return false;
    verification = null;
    unavailableGeneration = unavailable ? generation : null;
    if (matches) {
      renewedFrom = cartGeneration;
      cartGeneration = generation;
    }
    return matches;
  });
  verification = { generation, result };
  return result;
}

/** False when a demo started, ended or was replaced after the cart was loaded. */
export function isCartCurrent(): boolean {
  return cartGeneration === null || cartGeneration === demoCredentialGeneration();
}

// Computed total
export const cartTotal = computed(cartItems, (items) =>
  purchasableItems(items).reduce((sum, item) => sum + item.unitPrice * item.quantity, 0),
);

/** Shows the prices the server will charge, after it rejected the ones the buyer saw. */
export function applyCurrentPrices(changes: { idProduct: number; currentPrice: number }[]): void {
  const prices = new Map(changes.map((change) => [change.idProduct, change.currentPrice]));
  const updated = cartItems
    .get()
    .map((item) => ({ ...item, unitPrice: prices.get(item.productId) ?? item.unitPrice }));
  cartItems.set(updated);
  persistCart(updated);
}

/** Empties the cart after a purchase, except for what could not be bought. */
export function clearPurchasedItems(): void {
  const remaining = cartItems.get().filter((item) => !isPurchasable(item));
  cartItems.set(remaining);
  persistCart(remaining);
}

// Unlike hydration, a buyer edit starts a distinct cart even if its lines match.
// Store only an opaque change token, never a credential or product information.
const DEMO_EDIT_KEY = 'm3d_demo_cart_edit';
let unsavedEdit = '';

export function demoCartEdit(): string {
  try {
    return unsavedEdit || (localStorage.getItem(DEMO_EDIT_KEY) ?? '');
  } catch {
    return unsavedEdit;
  }
}

export function recordCartEdit(): void {
  if (!isDemoSessionActive()) return;
  unsavedEdit = crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-');
  try {
    localStorage.setItem(DEMO_EDIT_KEY, unsavedEdit);
    unsavedEdit = '';
  } catch {
    // Same-tab edits still have a distinct token when storage is unavailable.
  }
}

// Persist cart to localStorage
export function persistCart(items: CartItem[]): void {
  try {
    localStorage.setItem(getCartStorageKey(), JSON.stringify(items));
    window.dispatchEvent(new CustomEvent('cart-updated', { detail: { count: items.length } }));
  } catch {
    // localStorage may be unavailable in SSR context
  }
}
