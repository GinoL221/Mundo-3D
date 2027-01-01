import { API_URL, authFetch, getSessionUser } from '../../../config';
import { clearPurchasedItems, purchasableItems } from './cartState';
import { hydrateFromServer } from './cartHydration';
import { confirmCartSync, discardPendingSync } from './cartSync';
import { acceptPriceChanges, type PriceChange } from './priceChange';
import {
  clearCheckoutAttempt,
  getUnresolvedCheckoutKey,
  startCheckoutAttempt,
} from './checkoutAttempt';

export type CheckoutErrorCode =
  | 'UNAUTHENTICATED'
  | 'EMPTY_CART'
  | 'CART_CHANGED'
  | 'PRICE_CHANGED'
  | 'INSUFFICIENT_STOCK'
  | 'CART_SYNC'
  | 'NETWORK'
  | 'UNKNOWN';

export interface StockShortage {
  idProduct: number;
  productName: string;
  requested: number;
  available: number;
}

export type CheckoutResult =
  | { ok: true; idOrder: number; totalAmount: number }
  | {
      ok: false;
      code: CheckoutErrorCode;
      message: string;
      shortages?: StockShortage[];
      lines?: string[];
    };

interface OrderApiErrorBody {
  error?: string;
  code?: string;
  shortages?: StockShortage[];
  priceChanges?: PriceChange[];
}

interface OrderApiSuccessBody {
  idOrder: number;
  totalAmount: number;
}

// Rejections that say nothing about whether an EARLIER request of the same
// attempt was committed: they are answered before the server looks the key up.
export const INCONCLUSIVE_STATUSES: readonly number[] = [401, 403, 408, 425, 429];

const KNOWN_ERROR_CODES: readonly CheckoutErrorCode[] = ['EMPTY_CART', 'INSUFFICIENT_STOCK'];

function toCheckoutErrorCode(code: string | undefined): CheckoutErrorCode {
  return (KNOWN_ERROR_CODES as readonly string[]).includes(code ?? '')
    ? (code as CheckoutErrorCode)
    : 'UNKNOWN';
}

// The order may or may not exist, so the attempt stays open: retrying the same
// cart replays the committed order instead of creating another one.
function unresolvedResult(): CheckoutResult {
  return {
    ok: false,
    code: 'NETWORK',
    message:
      'No pudimos confirmar si el pedido se registró. Reintentá sin modificar el carrito: si ya se creó, no se va a duplicar.',
  };
}

function sessionExpiredResult(): CheckoutResult {
  return {
    ok: false,
    code: 'UNAUTHENTICATED',
    message: 'Tu sesión expiró. Iniciá sesión o una nueva demo para finalizar la compra.',
  };
}

/**
 * `POST /api/orders` — the real checkout call, replacing the previous fake
 * destroy-and-return-`true` implementation (design.md "CartService.checkout()
 * becomes genuinely async"). Fixes two pre-existing bugs: (1) the server's
 * `ACTIVE` cart is confirmed in sync before the order is built, and checkout
 * stops when `confirmCartSync()` cannot confirm it; (2) the local
 * cart is only cleared AFTER a genuine 201, never optimistically — an
 * all-or-nothing stock rejection leaves the buyer's visible cart untouched.
 */
export async function checkout(): Promise<CheckoutResult> {
  if (!getSessionUser()) {
    return {
      ok: false,
      code: 'UNAUTHENTICATED',
      message: 'Debe iniciar sesión para finalizar la compra.',
    };
  }

  // A retry of an unresolved attempt skips the cart sync: the server already
  // confirmed this cart, and if the order was committed, sending it again
  // would recreate the purchased cart.
  let idempotencyKey = getUnresolvedCheckoutKey();
  if (idempotencyKey === null) {
    if (!(await confirmCartSync())) {
      if (!getSessionUser()) return sessionExpiredResult();
      return {
        ok: false,
        code: 'CART_SYNC',
        message:
          'No pudimos actualizar tu carrito, así que no creamos el pedido. Revisá los productos y volvé a intentar.',
      };
    }
    idempotencyKey = startCheckoutAttempt();
  }

  let res: Response;
  try {
    res = await authFetch(`${API_URL}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        items: purchasableItems().map(({ productId, quantity, unitPrice }) => ({
          productId,
          quantity,
          unitPrice,
        })),
      }),
    });
  } catch {
    return unresolvedResult();
  }

  if (res.ok) {
    let body: OrderApiSuccessBody;
    try {
      body = (await res.json()) as OrderApiSuccessBody;
    } catch {
      return unresolvedResult();
    }
    clearCheckoutAttempt();
    // Clear locally WITHOUT scheduling a background sync: the server already
    // flipped the bought rows to ORDERED, so a redundant PUT /api/cart [] would
    // race the transaction that just committed.
    clearPurchasedItems();
    discardPendingSync();
    return { ok: true, idOrder: body.idOrder, totalAmount: body.totalAmount };
  }

  // A 5xx can come from a proxy, or from a failure after the commit.
  if (res.status >= 500) return unresolvedResult();

  // Any other rejection is definitive: nothing was committed, so the next
  // checkout is a new attempt. The local cart is deliberately left untouched.
  if (!INCONCLUSIVE_STATUSES.includes(res.status)) clearCheckoutAttempt();

  if (res.status === 401) return sessionExpiredResult();

  let body: OrderApiErrorBody = {};
  try {
    body = (await res.json()) as OrderApiErrorBody;
  } catch {
    // No/malformed body — fall through to the UNKNOWN default below.
  }

  if (body.code === 'CART_CHANGED') {
    const { ok } = await hydrateFromServer();
    return {
      ok: false,
      code: 'CART_CHANGED',
      message: ok
        ? 'Tu carrito había cambiado, así que no creamos el pedido. Ya lo actualizamos: revisalo y volvé a confirmar.'
        : 'Tu carrito había cambiado, así que no creamos el pedido. Recargá la página para ver la versión actual.',
    };
  }

  if (body.code === 'PRICE_CHANGED' && body.priceChanges?.length) {
    const lines = acceptPriceChanges(body.priceChanges);
    return { ok: false, code: 'PRICE_CHANGED', message: lines.join(' '), lines };
  }

  return {
    ok: false,
    code: toCheckoutErrorCode(body.code),
    message: body.error ?? `Error ${res.status}`,
    shortages: body.shortages,
  };
}
