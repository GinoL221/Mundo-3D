// Payment of a demo order. It has its own state, apart from the order's.
import {
  API_URL,
  authFetch,
  readApiErrorMessage,
  safeMercadoPagoUrl,
  demoCredentialGeneration,
  hasLiveDemoLease,
  getDemoSession,
  isDemoSessionActive,
  demoCardLabel,
  demoGatewayPath,
  describePlan,
  isDemoCardView,
  parseDemoCardOptions,
  type DemoCardChoice,
  type DemoCardOptions,
  type DemoCardView,
} from '../../../config';
import type { AmountFormatter } from './orderPresenter';
import { METHOD_NAMES } from './paymentLabels';

export { safeMercadoPagoUrl };

export type DemoPaymentStatus = 'approved' | 'pending' | 'rejected' | 'cancelled';
export type DemoRetryOutcome = 'approved' | 'pending' | 'rejected';
export type DemoRetryMethod = 'card' | 'transfer' | 'cash' | 'qr';

export interface DemoPayment {
  orderId: number;
  status: DemoPaymentStatus;
  delivery: 'pickup' | 'shipping';
  address?: 'centro' | 'norte';
  method: 'card' | 'transfer' | 'cash' | 'mercadopago' | 'qr';
  /** Chosen at the gateway; a pending card payment without one is still to be paid there. */
  card?: DemoCardView;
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
  | { ok: false; unresolved: boolean; message: string; recovery?: boolean };

export type DemoReconcileResult =
  | { ok: true; payment: DemoPayment }
  | { ok: false; message: string };

/** Without a method the server repeats the one of the rejected attempt. */
export interface DemoRetryChoice {
  method?: DemoRetryMethod;
  outcome?: DemoRetryOutcome;
}

export interface DemoRetryAttempt extends DemoRetryChoice {
  key: string;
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

/** What a rejected order may be paid with; Mercado Pago orders never change method. */
export function retryMethods({ method, delivery }: DemoPayment): readonly DemoRetryMethod[] {
  if (method === 'mercadopago') return [];
  return delivery === 'pickup' ? ['card', 'transfer', 'cash', 'qr'] : ['card', 'transfer', 'qr'];
}

const ADDRESS_NAMES = { centro: 'Centro', norte: 'Norte' } as const;

const INCONCLUSIVE_STATUSES: readonly number[] = [401, 403, 408, 425, 429];

const CHECK_TIMEOUT_MS = 10_000;

const SESSION_EXPIRED = 'Tu sesión demo venció. Iniciá una nueva demo para seguir probando.';
const CHECK_FAILED =
  'No pudimos comprobar el pago. Probá de nuevo en unos instantes, sin crear otro pedido.';
const CHECK_ERRORS: Record<number, string> = {
  401: SESSION_EXPIRED,
  403: 'No pudimos comprobar el pago con esta cuenta. Volvé al rol Comprador y probá de nuevo.',
  404: 'No encontramos el pago de este pedido. Revisalo desde Mis pedidos.',
  429: 'Hiciste muchas comprobaciones seguidas. Esperá unos minutos y volvé a comprobar.',
};

// Fallback for when sessionStorage is unavailable.
interface DemoLeaseBinding {
  identity: string;
  generation: number;
}
interface StoredRetry extends DemoRetryAttempt {
  identity?: string;
}
const memoryAttempts = new Map<number, StoredRetry>();

export function captureDemoPaymentLease(): DemoLeaseBinding | null {
  const generation = demoCredentialGeneration();
  if (!isDemoSessionActive() || !hasLiveDemoLease()) return null;
  const session = getDemoSession();
  const expiry = session?.lease?.absoluteExpiresAt;
  if (!expiry || !session || !Number.isFinite(session.user.idUser)) return null;
  return {
    identity: JSON.stringify([
      session.lease.allocatedAt ?? null,
      expiry,
      session.user.idUser,
      session.role,
    ]),
    generation,
  };
}

export function isDemoPaymentLeaseCurrent(binding: DemoLeaseBinding | null): boolean {
  const current = captureDemoPaymentLease();
  return (
    !!binding &&
    !!current &&
    binding.generation === current.generation &&
    binding.identity === current.identity
  );
}

const paymentUrl = (orderId: number): string => `${API_URL}/api/demo/orders/${orderId}/payment`;
const storageKey = (orderId: number): string => `m3d_demo_payment_retry_${orderId}`;

function isPayment(value: unknown): value is DemoPayment {
  if (typeof value !== 'object' || value === null) return false;
  const payment = value as Record<string, unknown>;
  return (
    Number.isInteger(payment.orderId) &&
    Object.hasOwn(STATUS_TITLES, String(payment.status)) &&
    ['pickup', 'shipping'].includes(payment.delivery as string) &&
    Object.hasOwn(METHOD_NAMES, String(payment.method)) &&
    (payment.card === undefined || isDemoCardView(payment.card)) &&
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

/** Asks the server to check a hosted payment with its provider. Never retried automatically. */
export async function reconcileDemoPayment(orderId: number): Promise<DemoReconcileResult> {
  const binding = captureDemoPaymentLease();
  if (!binding) return { ok: false, message: SESSION_EXPIRED };
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Raced as well as aborted: a session refresh inside authFetch ignores the signal.
  const timedOut = new Promise<DemoReconcileResult>((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve({
        ok: false,
        message:
          'La comprobación tardó demasiado. Esperá un momento y volvé a comprobar, sin crear otro pedido.',
      });
    }, CHECK_TIMEOUT_MS);
  });
  const request = async (): Promise<DemoReconcileResult> => {
    try {
      const res = await authFetch(`${paymentUrl(orderId)}/reconcile`, {
        method: 'POST',
        signal: abort.signal,
      });
      if (!isDemoPaymentLeaseCurrent(binding)) return { ok: false, message: SESSION_EXPIRED };
      if (!res.ok) return { ok: false, message: CHECK_ERRORS[res.status] ?? CHECK_FAILED };
      const payment: unknown = await res.json();
      if (!isDemoPaymentLeaseCurrent(binding)) return { ok: false, message: SESSION_EXPIRED };
      return isPayment(payment) ? { ok: true, payment } : { ok: false, message: CHECK_FAILED };
    } catch {
      return { ok: false, message: CHECK_FAILED };
    }
  };
  try {
    return await Promise.race([request(), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

function readStoredRetry(orderId: number): StoredRetry | null {
  let stored: StoredRetry | null = memoryAttempts.get(orderId) ?? null;
  if (!stored) {
    try {
      stored = JSON.parse(
        sessionStorage.getItem(storageKey(orderId)) ?? 'null',
      ) as StoredRetry | null;
    } catch {
      return null;
    }
  }
  return stored && typeof stored.key === 'string' ? stored : null;
}

/** Only a verified owner can replay the original key, method and outcome. */
export function getUnresolvedDemoRetry(orderId: number): DemoRetryAttempt | null {
  const binding = captureDemoPaymentLease();
  if (!binding) return null;
  const stored = readStoredRetry(orderId);
  if (stored?.identity !== binding.identity) return null;
  if (stored.outcome !== undefined && !['approved', 'pending', 'rejected'].includes(stored.outcome))
    return null;
  if (stored.method !== undefined && !['card', 'transfer', 'cash', 'qr'].includes(stored.method))
    return null;
  return { key: stored.key, method: stored.method, outcome: stored.outcome };
}

export function clearDemoRetry(orderId: number): void {
  memoryAttempts.delete(orderId);
  try {
    sessionStorage.removeItem(storageKey(orderId));
  } catch {
    // Nothing was persisted.
  }
}

function rememberRetry(orderId: number, attempt: DemoRetryAttempt, identity: string): void {
  const stored = { ...attempt, identity };
  memoryAttempts.set(orderId, stored);
  try {
    sessionStorage.setItem(storageKey(orderId), JSON.stringify(stored));
  } catch {
    // The in-memory copy still covers retries without a reload.
  }
}

export function legacyRetrySnapshot(orderId: number): string | null {
  const stored = readStoredRetry(orderId);
  if (stored) return !stored.identity ? JSON.stringify(stored) : null;
  try {
    return sessionStorage.getItem(storageKey(orderId));
  } catch {
    return null;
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
  choice: DemoRetryChoice = {},
  fresh?: { binding: DemoLeaseBinding; stored: string | null },
): Promise<DemoRetryResult> {
  const binding = captureDemoPaymentLease();
  if (!binding) return { ok: false, unresolved: true, message: SESSION_EXPIRED };
  const stored = readStoredRetry(orderId);
  const legacySnapshot = legacyRetrySnapshot(orderId);
  if (fresh && (!isDemoPaymentLeaseCurrent(fresh.binding) || fresh.stored !== legacySnapshot)) {
    return { ok: false, unresolved: true, message: SESSION_EXPIRED };
  }
  if (legacySnapshot !== null && !stored) {
    if (fresh && isDemoPaymentLeaseCurrent(fresh.binding) && fresh.stored === legacySnapshot) {
      clearDemoRetry(orderId);
    } else {
      return {
        ok: false,
        unresolved: true,
        recovery: true,
        message:
          'No pudimos verificar el reintento anterior. Revisá el estado actual del pedido antes de decidir iniciar un pago nuevo.',
      };
    }
  }
  if (stored && !stored.identity) {
    const snapshot = JSON.stringify(stored);
    if (fresh && isDemoPaymentLeaseCurrent(fresh.binding) && fresh.stored === snapshot) {
      clearDemoRetry(orderId);
    } else {
      const legacyKey = stored.key;
      const validOutcome =
        stored.outcome === undefined ||
        ['approved', 'pending', 'rejected'].includes(stored.outcome);
      let matched = false;
      if (validOutcome) {
        try {
          const query = stored.outcome ? `?outcome=${encodeURIComponent(stored.outcome)}` : '';
          const abort = new AbortController();
          let timer: ReturnType<typeof setTimeout> | undefined;
          const timeout = new Promise<null>((resolve) => {
            timer = setTimeout(() => {
              abort.abort();
              resolve(null);
            }, CHECK_TIMEOUT_MS);
          });
          const request = async (): Promise<unknown> => {
            const res = await authFetch(`${paymentUrl(orderId)}/retry-verification${query}`, {
              method: 'GET',
              headers: { 'Idempotency-Key': legacyKey },
              signal: abort.signal,
            });
            return res.ok ? res.json() : null;
          };
          let body: unknown;
          try {
            body = await Promise.race([request(), timeout]);
          } finally {
            clearTimeout(timer);
          }
          matched =
            typeof body === 'object' &&
            body !== null &&
            (body as Record<string, unknown>).matched === true;
        } catch {
          matched = false;
        }
      }
      if (!isDemoPaymentLeaseCurrent(binding))
        return { ok: false, unresolved: true, message: SESSION_EXPIRED };
      if (!matched || JSON.stringify(readStoredRetry(orderId)) !== snapshot) {
        return {
          ok: false,
          unresolved: true,
          recovery: true,
          message:
            'No pudimos verificar el reintento anterior. Revisá el estado actual del pedido antes de decidir iniciar un pago nuevo.',
        };
      }
      rememberRetry(orderId, stored, binding.identity);
    }
  }
  const attempt = getUnresolvedDemoRetry(orderId) ?? { key: crypto.randomUUID(), ...choice };
  rememberRetry(orderId, attempt, binding.identity);

  let res: Response;
  try {
    res = await authFetch(`${paymentUrl(orderId)}/retry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': attempt.key },
      body: JSON.stringify({ method: attempt.method, outcome: attempt.outcome }),
    });
  } catch {
    return unresolved();
  }

  if (!isDemoPaymentLeaseCurrent(binding))
    return { ok: false, unresolved: true, message: SESSION_EXPIRED };
  if (res.status >= 500) return unresolved();
  if (res.status === 401) {
    return {
      ok: false,
      unresolved: true,
      message: SESSION_EXPIRED,
    };
  }
  if (INCONCLUSIVE_STATUSES.includes(res.status)) return unresolved();

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (!isDemoPaymentLeaseCurrent(binding))
    return { ok: false, unresolved: true, message: SESSION_EXPIRED };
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

/** Cards and plans of the gateway; empty when they cannot be read. */
export async function fetchDemoCardOptions(): Promise<DemoCardOptions> {
  try {
    const res = await authFetch(`${API_URL}/api/demo/orders/checkout/options`, { method: 'GET' });
    return parseDemoCardOptions(res.ok ? await res.json() : null);
  } catch {
    return parseDemoCardOptions(null);
  }
}

/** Pays a pending card order. The server takes one decision, so a lost answer is read back. */
export async function payDemoOrder(
  orderId: number,
  request: { card: DemoCardChoice; outcome: DemoRetryOutcome },
): Promise<DemoReconcileResult> {
  const binding = captureDemoPaymentLease();
  if (!binding) return { ok: false, message: SESSION_EXPIRED };
  let status = 0;
  let body: unknown = null;
  try {
    const res = await authFetch(`${paymentUrl(orderId)}/card`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
    status = res.status;
    body = await res.json();
  } catch {
    // Read back below.
  }
  if (status === 401 || !isDemoPaymentLeaseCurrent(binding)) {
    return { ok: false, message: SESSION_EXPIRED };
  }
  if (status === 200 && isPayment(body)) return { ok: true, payment: body };
  const lookup = await fetchDemoPayment(orderId);
  if (!isDemoPaymentLeaseCurrent(binding)) return { ok: false, message: SESSION_EXPIRED };
  if (lookup.kind === 'ok' && !demoGatewayPath(lookup.payment)) {
    return { ok: true, payment: lookup.payment };
  }
  return {
    ok: false,
    message:
      status >= 400 && status < 500
        ? readApiErrorMessage(body ?? {}, 'No pudimos procesar el pago.')
        : 'No pudimos confirmar el pago. Volvé a intentar: el pedido se paga una sola vez.',
  };
}

export function presentDemoPayment(payment: DemoPayment, formatAmount: AmountFormatter) {
  const { status, method, card, delivery } = payment;
  const plan = card && card.installments > 1 && describePlan(card, payment.total, formatAmount);
  const cardGateway = demoGatewayPath(payment);
  const pendingUrl =
    method === 'mercadopago' && status === 'pending' ? payment.redirectUrl : undefined;
  const gatewayUrl = safeMercadoPagoUrl(pendingUrl);

  let text = STATUS_TEXTS[status];
  if (status === 'rejected' && retryMethods(payment).length > 0) {
    text = 'El pedido quedó sin pago. Podés reintentar con el mismo medio o elegir otro.';
  }
  if (cardGateway) text = 'Falta elegir la tarjeta y pagar en la pasarela de prueba.';
  if (status === 'pending' && method === 'cash') text = 'Pagás en efectivo cuando lo retires.';
  if (status === 'pending' && method === 'qr') {
    text = 'Pagá con QR desde la billetera de demostración. No se mueve dinero real.';
  }
  if (method === 'mercadopago' && status === 'pending' && !gatewayUrl) {
    const problem = pendingUrl
      ? 'El enlace de pago no es de Mercado Pago y no lo abrimos.'
      : 'No tenemos un enlace para pagar.';
    text = `${problem} Tocá «Comprobar pago con Mercado Pago»; si sigue pendiente, volvé más tarde sin crear otro pedido.`;
  }

  const address = payment.address ? ADDRESS_NAMES[payment.address] : undefined;
  return {
    title: STATUS_TITLES[status],
    text,
    deliveryLabel:
      delivery === 'pickup'
        ? 'Retiro en el taller'
        : `Envío simulado${address ? ` a ${address}` : ''}`,
    methodLabel: card ? demoCardLabel(card) : METHOD_NAMES[method],
    planLabel: plan ? plan.summary : undefined,
    financedLabel: plan ? plan.financed : undefined,
    cardGateway,
    subtotalLabel: formatAmount(Math.round((payment.total - payment.shipping) * 100) / 100),
    shippingLabel: payment.shipping ? formatAmount(payment.shipping) : 'Gratis',
    totalLabel: formatAmount(payment.total),
    gatewayUrl,
    canCheck: method === 'mercadopago' && (status === 'pending' || status === 'rejected'),
  };
}
