import {
  DEMO_CART_STORAGE_KEY,
  getCartStorageKey,
  purchasableItems,
  type CartItem,
} from './cartState';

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
const DEMO_CHOICES_KEY = 'm3d_demo_checkout_choices';
const UNVERIFIABLE_KEY = 'm3d_demo_checkout_unverifiable';
let unverifiableDemoAttempt = false;

// Fallback for when sessionStorage is unavailable (blocked storage, SSR).
let memoryAttempt: CheckoutAttempt | null = null;

function describeCart(items?: readonly CartItem[]): string {
  const lines = purchasableItems(items).map((item) => [item.productId, item.quantity]);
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

/** True when `items` still hold the exact purchase whose outcome is unknown. */
export function isUnresolvedPurchase(items: readonly CartItem[]): boolean {
  return getUnresolvedCheckoutKey() !== null && readAttempt()?.cart === describeCart(items);
}

/** Key of the unresolved attempt, whatever the cart holds now. */
export function getPendingCheckoutKey(): string | null {
  return readAttempt()?.key ?? null;
}

export function startCheckoutAttempt(): string {
  if (getCartStorageKey() !== DEMO_CART_STORAGE_KEY) preserveUnattributedDemoWarning();
  memoryAttempt = { key: crypto.randomUUID(), cart: describeCart() };
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(memoryAttempt));
  } catch {
    // The in-memory copy still covers retries without a reload.
  }
  return memoryAttempt.key;
}

export function hasUnverifiableDemoAttempt(): boolean {
  try {
    return unverifiableDemoAttempt || sessionStorage.getItem(UNVERIFIABLE_KEY) === '1';
  } catch {
    return unverifiableDemoAttempt;
  }
}

/** Invalidate cart-bound keys without losing an unattributable demo warning. */
export function invalidateCheckoutAttempt(): void {
  let preserveWarning = hasUnverifiableDemoAttempt();
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(DEMO_CHOICES_KEY) ?? 'null');
    if (typeof stored === 'object' && stored !== null) {
      const request = stored as { key?: unknown; lease?: unknown };
      preserveWarning ||= request.key === getPendingCheckoutKey() && !request.lease;
    }
  } catch {
    // No readable persisted demo request to preserve.
  }
  clearCheckoutAttempt();
  if (preserveWarning) {
    unverifiableDemoAttempt = true;
    try {
      sessionStorage.setItem(UNVERIFIABLE_KEY, '1');
    } catch {
      // Keep the warning in memory when storage is unavailable.
    }
  }
}

function preserveUnattributedDemoWarning(): void {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(DEMO_CHOICES_KEY) ?? 'null');
    if (typeof stored === 'object' && stored !== null) {
      const request = stored as { key?: unknown; lease?: unknown };
      if (request.key === getPendingCheckoutKey() && !request.lease) {
        unverifiableDemoAttempt = true;
        sessionStorage.setItem(UNVERIFIABLE_KEY, '1');
      }
    }
  } catch {
    // Keep any warning already held in memory.
  }
}

export function clearCheckoutAttempt(): void {
  const clearWarning = getCartStorageKey() === DEMO_CART_STORAGE_KEY;
  if (!clearWarning) preserveUnattributedDemoWarning();
  memoryAttempt = null;
  if (clearWarning) unverifiableDemoAttempt = false;
  try {
    if (clearWarning) sessionStorage.removeItem(UNVERIFIABLE_KEY);
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing was persisted.
  }
}

/** Clear the demo warning without touching a registered checkout attempt. */
export function clearDemoWarning(): void {
  const attempt = readAttempt();
  let demoAttempt = false;
  try {
    const description: unknown = attempt ? JSON.parse(attempt.cart) : null;
    demoAttempt = Array.isArray(description) && description[0] === DEMO_CART_STORAGE_KEY;
  } catch {
    // An unreadable attempt cannot safely be attributed to the demo.
  }
  unverifiableDemoAttempt = false;
  if (demoAttempt) memoryAttempt = null;
  try {
    sessionStorage.removeItem(UNVERIFIABLE_KEY);
    if (demoAttempt) sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing was persisted.
  }
}
