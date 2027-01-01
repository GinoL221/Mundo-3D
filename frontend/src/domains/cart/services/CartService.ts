import { demoCredentialGeneration, getSessionUser, isDemoSessionActive } from '../../../config';
import {
  cartItems,
  cartTotal,
  claimCart,
  getCartStorageKey,
  isCartCurrent,
  persistCart,
  recordCartEdit,
  verifyCartRenewal,
  type APICartSyncPayload,
  type CartItem,
} from './cartState';
import { discardPendingSync, holdCartSync, scheduleSync } from './cartSync';
import { isUnresolvedPurchase } from './checkoutAttempt';
import {
  hydrateFromServer,
  refreshGuestCart,
  type HydrationResult,
  type PriceDrift,
} from './cartHydration';
import {
  checkout,
  type CheckoutErrorCode,
  type CheckoutResult,
  type StockShortage,
} from './checkout';

export { cartItems, cartTotal };
export type { CartItem, APICartSyncPayload, HydrationResult, PriceDrift };
export type { CheckoutErrorCode, CheckoutResult, StockShortage };

export class CartService {
  static loadCartFromStorage(): void {
    claimCart();
    try {
      const raw = localStorage.getItem(getCartStorageKey());
      if (raw) {
        const parsed = JSON.parse(raw) as CartItem[];
        if (Array.isArray(parsed)) {
          cartItems.set(parsed);
          return;
        }
      }
    } catch {
      // Ignored
    } finally {
      // Re-establishing the baseline from localStorage invalidates any
      // open debounce burst.
      discardPendingSync();
    }
    cartItems.set([]);
  }

  // Never apply an edit from an old view, even if both carts look identical.
  // All demos share a storage key, so only the server can identify a new demo's rows.
  private static ensureCurrentCart(): boolean {
    if (isCartCurrent()) return true;
    if (!isDemoSessionActive()) CartService.loadCartFromStorage();
    return false;
  }

  /** `onAdded` runs once the item is in the cart: a session check can delay or drop the add. */
  static addToCart(
    product: { id: number; name: string; image: string; price: number },
    qty = 1,
    onAdded?: () => void,
  ): void {
    if (!CartService.ensureCurrentCart() && !isCartCurrent()) {
      const generation = demoCredentialGeneration();
      void verifyCartRenewal().then((verified) => {
        if (verified && generation === demoCredentialGeneration() && isCartCurrent()) {
          CartService.addToCart(product, qty, onAdded);
        }
      });
      return;
    }
    const current = cartItems.get();
    const existing = current.find((i) => i.productId === product.id);

    let updated: CartItem[];
    if (existing) {
      updated = current.map((i) =>
        i.productId === product.id
          ? { ...i, quantity: i.quantity + qty, unitPrice: product.price, availability: undefined }
          : i,
      );
    } else {
      updated = [
        ...current,
        {
          productId: product.id,
          name: product.name,
          image: product.image,
          unitPrice: product.price,
          quantity: qty,
        },
      ];
    }

    CartService.applyMutation(updated, current);
    onAdded?.();
  }

  static updateQuantity(productId: number, quantity: number): boolean {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) return false;
    if (!CartService.ensureCurrentCart()) return false;
    const current = cartItems.get();
    if (!current.some((item) => item.productId === productId)) return false;
    const updated = current.map((item) =>
      item.productId === productId ? { ...item, quantity } : item,
    );
    CartService.applyMutation(updated, current);
    return true;
  }

  static removeFromCart(productId: number): void {
    if (!CartService.ensureCurrentCart()) return;
    const current = cartItems.get();
    const updated = current.filter((item) => item.productId !== productId);
    // Removing what could not be bought does not start a different purchase.
    if (isUnresolvedPurchase(updated)) {
      cartItems.set(updated);
      persistCart(updated);
      holdCartSync();
      return;
    }
    CartService.applyMutation(updated, current);
  }

  private static applyMutation(updated: CartItem[], previous: CartItem[]): void {
    recordCartEdit();
    cartItems.set(updated);
    persistCart(updated);
    scheduleSync(updated, previous);
  }

  static clearCart(): void {
    recordCartEdit();
    const current = cartItems.get();
    cartItems.set([]);
    persistCart([]);
    scheduleSync([], current);
  }

  static hasToken(): boolean {
    return getSessionUser() !== null;
  }

  // Sole entry point for reconciling local cart state against
  // GET /api/cart (cart-hydration spec: "Hydration Entry Point and
  // Triggers"). Thin delegating static — all logic lives in cartHydration.ts.
  static hydrateFromServer(options?: { mergeLocal?: boolean }): Promise<HydrationResult> {
    // Login merges the guest snapshot, never rows left by an expired demo.
    if (options?.mergeLocal && !isCartCurrent()) CartService.loadCartFromStorage();
    return hydrateFromServer(options);
  }

  /** Current prices and availability for a cart without a session. */
  static refreshGuestCart(): Promise<PriceDrift[]> {
    return refreshGuestCart();
  }

  // Sole entry point for POST /api/orders (order-checkout spec). Thin
  // delegating static — all logic lives in checkout.ts, mirroring
  // hydrateFromServer()'s delegation pattern above. Replaces the old fake
  // destroy-and-return-`true` implementation entirely.
  static checkout(): Promise<CheckoutResult> {
    return checkout();
  }
}
