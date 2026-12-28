import { API_URL, authFetch, readApiErrorMessage } from '../../../config';
import { cartItems, persistCart } from './cartState';
import { hydrateFromServer } from './cartHydration';
import { confirmCartSync, discardPendingSync } from './cartSync';
import {
  clearCheckoutAttempt,
  getUnresolvedCheckoutKey,
  startCheckoutAttempt,
} from './checkoutAttempt';
import { INCONCLUSIVE_STATUSES, type StockShortage } from './checkout';

export type DemoDelivery = 'pickup' | 'shipping';
export type DemoAddress = 'centro' | 'norte';
export type DemoMethod = 'card' | 'transfer' | 'cash' | 'mercadopago';
export type DemoOutcome = 'approved' | 'pending' | 'rejected';
export type DemoPaymentStatus = DemoOutcome | 'cancelled';

export interface DemoCheckoutChoices {
  delivery: DemoDelivery;
  address?: DemoAddress;
  method: DemoMethod;
  outcome?: DemoOutcome;
}

export interface DemoCheckoutOrder {
  orderId: number;
  status: DemoPaymentStatus;
  delivery: DemoDelivery;
  address?: DemoAddress;
  method: DemoMethod;
  shipping: number;
  total: number;
  redirectUrl?: string;
}

export type DemoCheckoutResult =
  | { ok: true; order: DemoCheckoutOrder }
  // `unresolved`: the order may exist, so only the same request may be retried.
  | { ok: false; unresolved: boolean; message: string };

const SHIPPING_COST = 3500;
const CHECKOUT_PATH = '/api/demo/orders/checkout';
const CHOICES_STORAGE_KEY = 'm3d_demo_checkout_choices';

type CartLines = { productId: number; quantity: number }[];

// The unresolved request: a retry must repeat its choices and lines exactly.
interface StoredRequest {
  key: string;
  choices: DemoCheckoutChoices;
  items: CartLines;
}

// Fallback for when sessionStorage is unavailable.
let memoryRequest: StoredRequest | null = null;

export function demoShippingCost(delivery: DemoDelivery): number {
  return delivery === 'shipping' ? SHIPPING_COST : 0;
}

/** Whether the simulator decides the result of this payment method. */
export function hasSimulatedOutcome(method: DemoMethod): boolean {
  return method === 'card';
}

/** The redirect URL when it points to Mercado Pago over HTTPS, otherwise null. */
export function safeMercadoPagoUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const trusted =
      url.protocol === 'https:' &&
      url.host === 'www.mercadopago.com.ar' &&
      url.username === '' &&
      url.password === '';
    return trusted ? url.href : null;
  } catch {
    return null;
  }
}

export async function fetchDemoCheckoutOptions(): Promise<{ mercadoPago: boolean }> {
  try {
    const res = await authFetch(`${API_URL}${CHECKOUT_PATH}/options`, { method: 'GET' });
    if (!res.ok) return { mercadoPago: false };
    const body = (await res.json()) as { mercadoPago?: unknown } | null;
    return { mercadoPago: body?.mercadoPago === true };
  } catch {
    return { mercadoPago: false };
  }
}

function getUnresolvedRequest(): StoredRequest | null {
  const key = getUnresolvedCheckoutKey();
  if (key === null) return null;
  let stored = memoryRequest;
  if (!stored) {
    try {
      stored = JSON.parse(
        sessionStorage.getItem(CHOICES_STORAGE_KEY) ?? 'null',
      ) as StoredRequest | null;
    } catch {
      return null;
    }
  }
  return stored?.key === key ? stored : null;
}

/** Choices of the unresolved attempt for the current cart, which a retry must repeat. */
export function getUnresolvedDemoChoices(): DemoCheckoutChoices | null {
  return getUnresolvedRequest()?.choices ?? null;
}

function rememberRequest(request: StoredRequest): void {
  memoryRequest = request;
  try {
    sessionStorage.setItem(CHOICES_STORAGE_KEY, JSON.stringify(request));
  } catch {
    // The in-memory copy still covers retries without a reload.
  }
}

function cartLines(): CartLines {
  return cartItems.get().map(({ productId, quantity }) => ({ productId, quantity }));
}

function sameLines(a: CartLines, b: CartLines): boolean {
  const describe = (lines: CartLines) =>
    lines
      .map(({ productId, quantity }) => `${productId}:${quantity}`)
      .sort()
      .join();
  return describe(a) === describe(b);
}

function toRequestBody(choices: DemoCheckoutChoices): DemoCheckoutChoices {
  const { delivery, address, method, outcome } = choices;
  return {
    delivery,
    ...(delivery === 'shipping' ? { address } : {}),
    method,
    ...(hasSimulatedOutcome(method) && outcome ? { outcome } : {}),
  };
}

function isOrder(value: unknown): value is DemoCheckoutOrder {
  if (typeof value !== 'object' || value === null) return false;
  const order = value as Record<string, unknown>;
  return (
    Number.isInteger(order.orderId) &&
    (order.orderId as number) > 0 &&
    ['approved', 'pending', 'rejected', 'cancelled'].includes(order.status as string) &&
    ['pickup', 'shipping'].includes(order.delivery as string) &&
    ['card', 'transfer', 'cash', 'mercadopago'].includes(order.method as string) &&
    Number.isFinite(order.shipping) &&
    Number.isFinite(order.total)
  );
}

function failure(message: string): DemoCheckoutResult {
  return { ok: false, unresolved: false, message };
}

function unresolved(): DemoCheckoutResult {
  return {
    ok: false,
    unresolved: true,
    message:
      'No pudimos confirmar si el pedido se registró. Reintentá sin modificar el carrito: si ya se creó, no se va a duplicar.',
  };
}

async function rejection(res: Response): Promise<DemoCheckoutResult> {
  if (res.status === 401) {
    return failure('Tu sesión demo venció. Iniciá una nueva demo para finalizar la compra.');
  }

  let body: { code?: string; shortages?: StockShortage[] } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    // No or malformed body: the fallback message below covers it.
  }

  if (body.code === 'CART_CHANGED') {
    const { ok } = await hydrateFromServer();
    return failure(
      ok
        ? 'Tu carrito había cambiado, así que no creamos el pedido. Ya lo actualizamos: revisalo y volvé a confirmar.'
        : 'Tu carrito había cambiado, así que no creamos el pedido. Recargá la página para ver la versión actual.',
    );
  }
  if (body.shortages?.length) {
    return failure(
      body.shortages
        .map(
          (item) =>
            `Sin stock suficiente de "${item.productName}": pediste ${item.requested}, quedan ${item.available}.`,
        )
        .join(' '),
    );
  }
  return failure(
    readApiErrorMessage(body, 'No pudimos crear el pedido. Revisá los datos y volvé a intentar.'),
  );
}

/** `POST /api/demo/orders/checkout`, with the same retry rules as `checkout()`. */
export async function demoCheckout(selected: DemoCheckoutChoices): Promise<DemoCheckoutResult> {
  const pending = getUnresolvedRequest();
  const choices = pending?.choices ?? toRequestBody(selected);
  // Taken before any await: these are the lines the buyer reviewed.
  const items = pending?.items ?? cartLines();
  if (choices.method === 'cash' && choices.delivery === 'shipping') {
    return failure('El efectivo solo está disponible si retirás el pedido.');
  }

  let key = getUnresolvedCheckoutKey();
  if (key === null) {
    if (!(await confirmCartSync())) {
      return failure(
        'No pudimos actualizar tu carrito, así que no creamos el pedido. Revisá los productos y volvé a intentar.',
      );
    }
    if (!sameLines(items, cartLines())) {
      return failure(
        'Tu carrito cambió mientras confirmabas, así que no creamos el pedido. Revisalo y volvé a confirmar.',
      );
    }
    key = startCheckoutAttempt();
  }
  rememberRequest({ key, choices, items });

  let res: Response;
  try {
    res = await authFetch(`${API_URL}${CHECKOUT_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({ ...choices, items }),
    });
  } catch {
    return unresolved();
  }

  if (res.status >= 500) return unresolved();
  if (!res.ok) {
    if (!INCONCLUSIVE_STATUSES.includes(res.status)) {
      clearCheckoutAttempt();
      return rejection(res);
    }
    // The attempt is retained, and its order may already be committed.
    const result = await rejection(res);
    return result.ok ? result : { ...result, unresolved: true };
  }

  let order: unknown;
  try {
    order = await res.json();
  } catch {
    return unresolved();
  }
  if (!isOrder(order)) return unresolved();

  clearCheckoutAttempt();
  // The server already ordered these rows, so no background sync is scheduled.
  cartItems.set([]);
  persistCart([]);
  discardPendingSync();
  return { ok: true, order };
}
