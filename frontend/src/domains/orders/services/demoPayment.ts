// Payment of a demo order. It has its own state, apart from the order's.
import { API_URL, authFetch, readApiErrorMessage } from '../../../config';
import type { AmountFormatter } from './orderPresenter';

export type DemoPaymentStatus = 'approved' | 'pending' | 'rejected' | 'cancelled';
export type DemoRetryOutcome = 'approved' | 'pending' | 'rejected';

export interface DemoPayment {
  orderId: number;
  status: DemoPaymentStatus;
  delivery: 'pickup' | 'shipping';
  address?: 'centro' | 'norte';
  method: 'card' | 'transfer' | 'cash' | 'mercadopago';
  shipping: number;
  /** Shipping included. */
  total: number;
  redirectUrl?: string;
}

// `none`: no payment to show (seeded orders, or a role without access). `unknown`: not readable.
export type DemoPaymentLookup =
  | { kind: 'ok'; payment: DemoPayment }
  | { kind: 'none' }
  | { kind: 'unknown' };

export type DemoRetryResult =
  | { ok: true; payment: DemoPayment }
  // `unresolved`: the attempt may have been applied, so only it may be repeated.
  | { ok: false; unresolved: boolean; message: string };

export interface DemoRetryAttempt {
  key: string;
  outcome?: DemoRetryOutcome;
}

const STATUS_TITLES: Record<DemoPaymentStatus, string> = {
  approved: 'Pago aprobado',
  pending: 'Pago pendiente',
  rejected: 'Pago rechazado',
  cancelled: 'Pedido cancelado',
};

const STATUS_TEXTS: Record<DemoPaymentStatus, string> = {
  approved: 'Registramos el pago simulado.',
  pending: 'El pago todavía no está confirmado.',
  rejected: 'El pedido quedó sin pago. Podés reintentar sobre este mismo pedido.',
  cancelled: 'Este pedido está cancelado.',
};

const METHOD_NAMES: Record<DemoPayment['method'], string> = {
  card: 'Tarjeta',
  transfer: 'Transferencia bancaria',
  cash: 'Efectivo al retirar',
  mercadopago: 'Mercado Pago',
};

const ADDRESS_NAMES = { centro: 'Centro', norte: 'Norte' } as const;

const INCONCLUSIVE_STATUSES: readonly number[] = [401, 403, 408, 425, 429];

// Fallback for when sessionStorage is unavailable.
const memoryAttempts = new Map<number, DemoRetryAttempt>();

const paymentUrl = (orderId: number): string => `${API_URL}/api/demo/orders/${orderId}/payment`;
const storageKey = (orderId: number): string => `m3d_demo_payment_retry_${orderId}`;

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

function isPayment(value: unknown): value is DemoPayment {
  if (typeof value !== 'object' || value === null) return false;
  const payment = value as Record<string, unknown>;
  return (
    Number.isInteger(payment.orderId) &&
    Object.hasOwn(STATUS_TITLES, String(payment.status)) &&
    ['pickup', 'shipping'].includes(payment.delivery as string) &&
    Object.hasOwn(METHOD_NAMES, String(payment.method)) &&
    Number.isFinite(payment.shipping) &&
    Number.isFinite(payment.total)
  );
}

export async function fetchDemoPayment(orderId: number): Promise<DemoPaymentLookup> {
  try {
    const res = await authFetch(paymentUrl(orderId), { method: 'GET' });
    // The route is buyer-only: the demo workshop roles get 403 on a readable order.
    if (res.status === 404 || res.status === 403) return { kind: 'none' };
    if (!res.ok) return { kind: 'unknown' };
    const payment: unknown = await res.json();
    return isPayment(payment) ? { kind: 'ok', payment } : { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  }
}

/** The retry whose answer never arrived, which the next one must repeat. */
export function getUnresolvedDemoRetry(orderId: number): DemoRetryAttempt | null {
  const memory = memoryAttempts.get(orderId);
  if (memory) return memory;
  try {
    const stored = JSON.parse(
      sessionStorage.getItem(storageKey(orderId)) ?? 'null',
    ) as DemoRetryAttempt | null;
    return typeof stored?.key === 'string' ? stored : null;
  } catch {
    return null;
  }
}

export function clearDemoRetry(orderId: number): void {
  memoryAttempts.delete(orderId);
  try {
    sessionStorage.removeItem(storageKey(orderId));
  } catch {
    // Nothing was persisted.
  }
}

function rememberRetry(orderId: number, attempt: DemoRetryAttempt): void {
  memoryAttempts.set(orderId, attempt);
  try {
    sessionStorage.setItem(storageKey(orderId), JSON.stringify(attempt));
  } catch {
    // The in-memory copy still covers retries without a reload.
  }
}

function unresolved(): DemoRetryResult {
  return {
    ok: false,
    unresolved: true,
    message:
      'No pudimos confirmar el reintento. Volvé a intentar: se repite la misma operación, sin crear otro pedido.',
  };
}

/** Retries a rejected payment of an existing order; it never creates an order. */
export async function retryDemoPayment(
  orderId: number,
  outcome?: DemoRetryOutcome,
): Promise<DemoRetryResult> {
  const attempt = getUnresolvedDemoRetry(orderId) ?? { key: crypto.randomUUID(), outcome };
  rememberRetry(orderId, attempt);

  let res: Response;
  try {
    res = await authFetch(`${paymentUrl(orderId)}/retry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': attempt.key },
      body: JSON.stringify(attempt.outcome ? { outcome: attempt.outcome } : {}),
    });
  } catch {
    return unresolved();
  }

  if (res.status >= 500) return unresolved();
  if (res.status === 401) {
    return {
      ok: false,
      unresolved: true,
      message: 'Tu sesión demo venció. Iniciá una nueva demo para seguir probando.',
    };
  }
  if (INCONCLUSIVE_STATUSES.includes(res.status)) return unresolved();

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (!res.ok) {
    clearDemoRetry(orderId);
    return {
      ok: false,
      unresolved: false,
      message: readApiErrorMessage(body ?? {}, 'No pudimos reintentar el pago.'),
    };
  }
  if (!isPayment(body)) return unresolved();

  clearDemoRetry(orderId);
  return { ok: true, payment: body };
}

export function presentDemoPayment(payment: DemoPayment, formatAmount: AmountFormatter) {
  const { status, method, delivery } = payment;
  const pendingUrl =
    method === 'mercadopago' && status === 'pending' ? payment.redirectUrl : undefined;
  const gatewayUrl = safeMercadoPagoUrl(pendingUrl);

  let text = STATUS_TEXTS[status];
  if (status === 'pending' && method === 'cash') text = 'Pagás en efectivo cuando lo retires.';
  if (pendingUrl && !gatewayUrl) {
    text = 'El enlace de pago no es de Mercado Pago y no lo abrimos.';
  }

  const address = payment.address ? ADDRESS_NAMES[payment.address] : undefined;
  return {
    title: STATUS_TITLES[status],
    text,
    deliveryLabel:
      delivery === 'pickup'
        ? 'Retiro en el taller'
        : `Envío simulado${address ? ` a ${address}` : ''}`,
    methodLabel: METHOD_NAMES[method],
    subtotalLabel: formatAmount(Math.round((payment.total - payment.shipping) * 100) / 100),
    shippingLabel: payment.shipping ? formatAmount(payment.shipping) : 'Gratis',
    totalLabel: formatAmount(payment.total),
    gatewayUrl,
  };
}
