import { cartItems, getCartStorageKey } from './cartState';

// The client-supplied dedup token of the checkout whose outcome is still
// unknown (order-checkout spec, "Idempotency Key on Checkout"). It lives in
// sessionStorage so a page reload can still replay an order whose response was
// lost. It belongs to one exact cart: reusing it for other contents would
// return the old order for a new purchase.
interface CheckoutAttempt {
  key: string;
  cart: string;
}

const STORAGE_KEY = 'm3d_checkout_attempt';

// Fallback for when sessionStorage is unavailable (blocked storage, SSR).
let memoryAttempt: CheckoutAttempt | null = null;

function describeCart(): string {
  const lines = cartItems.get().map((item) => [item.productId, item.quantity]);
  lines.sort((a, b) => a[0] - b[0]);
  return JSON.stringify([getCartStorageKey(), lines]);
}

function readAttempt(): CheckoutAttempt | null {
  if (memoryAttempt) return memoryAttempt;
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null');
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { key, cart } = parsed as Partial<CheckoutAttempt>;
    return typeof key === 'string' && typeof cart === 'string' ? { key, cart } : null;
  } catch {
    return null;
  }
}

/** Key of the unresolved attempt for the current cart, or null if there is none. */
export function getUnresolvedCheckoutKey(): string | null {
  const attempt = readAttempt();
  return attempt?.cart === describeCart() ? attempt.key : null;
}

export function startCheckoutAttempt(): string {
  memoryAttempt = { key: crypto.randomUUID(), cart: describeCart() };
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(memoryAttempt));
  } catch {
    // The in-memory copy still covers retries without a reload.
  }
  return memoryAttempt.key;
}

export function clearCheckoutAttempt(): void {
  memoryAttempt = null;
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing was persisted.
  }
}
