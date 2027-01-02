import {
  API_URL,
  authFetch,
  getDemoSession,
  isDemoSessionActive,
  readApiErrorMessage,
  demoCredentialGeneration,
  hasLiveDemoLease,
  safeMercadoPagoUrl,
  demoGatewayPath,
} from '../../../config';
import { clearPurchasedItems, demoCartEdit, purchasableItems } from './cartState';
import { acceptPriceChanges, refreshRejectedCart, type PriceChange } from './priceChange';
import { confirmCartSync, discardPendingSync, saveHeldCart } from './cartSync';
import {
  clearCheckoutAttempt,
  clearDemoWarning,
  getPendingCheckoutKey,
  hasUnverifiableDemoAttempt,
  getUnresolvedCheckoutKey,
  startCheckoutAttempt,
} from './checkoutAttempt';
import { INCONCLUSIVE_STATUSES, type StockShortage } from './checkout';

export type DemoDelivery = 'pickup' | 'shipping';
export type DemoAddress = 'centro' | 'norte';
export type DemoMethod = 'card' | 'transfer' | 'cash' | 'mercadopago' | 'qr';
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
  | { ok: false; unresolved: boolean; message: string; expired?: boolean };

export { safeMercadoPagoUrl };

const SHIPPING_COST = 3500;
const CHECKOUT_PATH = '/api/demo/orders/checkout';
const CHOICES_STORAGE_KEY = 'm3d_demo_checkout_choices';

const DEMO_ENDED = 'Tu sesión demo venció. Iniciá una nueva demo para finalizar la compra.';
const CHECK_ORDERS =
  'No pudimos confirmar si el pedido se registró y el carrito quedó vacío. Revisá Mis pedidos antes de volver a comprar.';

type CartLines = { productId: number; quantity: number; unitPrice?: number }[];

// The unresolved request: a retry must repeat its choices and lines exactly.
interface StoredRequest {
  key: string;
  choices: DemoCheckoutChoices;
  items: CartLines;
  edit?: string;
  // Demo lease that received it: it must never be replayed into another one.
  lease?: string;
}

// Fallback for when sessionStorage is unavailable.
let memoryRequest: StoredRequest | null = null;
let memoryRequestLease: DemoLease | null = null;

export interface DemoLease {
  identity: string;
  generation: number;
}

export function demoShippingCost(delivery: DemoDelivery): number {
  return delivery === 'shipping' ? SHIPPING_COST : 0;
}

/** Whether the simulator decides the result of this payment method. */
export function hasSimulatedOutcome(method: DemoMethod): boolean {
  return method === 'card';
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

/** Opaque in-memory review identity; the cookie itself is never persisted. */
export function getDemoLease(): DemoLease | null {
  const generation = demoCredentialGeneration();
  if (!isDemoSessionActive()) return null;
  const lease = getDemoSession()?.lease;
  return { identity: lease?.absoluteExpiresAt ?? lease?.allocatedAt ?? '', generation };
}

/** Empty identities match only within the same observed cookie generation. */
export function isSameDemoLease(lease: DemoLease | null): boolean {
  const current = getDemoLease();
  return Boolean(
    current &&
    lease &&
    current.generation === lease.generation &&
    (!lease.identity || current.identity === lease.identity),
  );
}

/** Keep a reset cart hidden until its demo lease is actually replaced. */
export function createInterruptedCartGuard(): {
  interrupt: (lease: DemoLease | null) => void;
  isInterrupted: () => boolean;
} {
  let interrupted: DemoLease | null = null;
  return {
    interrupt: (lease) => {
      interrupted = lease;
    },
    isInterrupted: () => interrupted !== null && isSameDemoLease(interrupted),
  };
}

function matchesStoredRequest(stored: StoredRequest): boolean {
  const current = getDemoLease();
  if (!current) return false;
  if (stored === memoryRequest) return isSameDemoLease(memoryRequestLease);
  // Only the stable absolute expiry survives a reload; unknown is never a wildcard.
  const absolute = getDemoSession()?.lease?.absoluteExpiresAt;
  return Boolean(absolute && stored.lease && absolute === stored.lease && hasLiveDemoLease());
}

function readStoredRequest(): StoredRequest | null {
  if (memoryRequest) return memoryRequest;
  try {
    return JSON.parse(
      sessionStorage.getItem(CHOICES_STORAGE_KEY) ?? 'null',
    ) as StoredRequest | null;
  } catch {
    return null;
  }
}

function getUnresolvedRequest(): StoredRequest | null {
  const key = getUnresolvedCheckoutKey();
  if (key === null || getDemoLease() === null) return null;
  const stored = readStoredRequest();
  if (stored && stored !== memoryRequest && (!stored.lease || !hasLiveDemoLease())) return null;
  if (stored?.key !== key || !matchesStoredRequest(stored)) {
    memoryRequest = null;
    memoryRequestLease = null;
    clearCheckoutAttempt();
    return null;
  }
  return stored;
}

/** Choices of the unresolved attempt for the current cart, which a retry must repeat. */
export function getUnresolvedDemoChoices(): DemoCheckoutChoices | null {
  return getUnresolvedRequest()?.choices ?? null;
}

function rememberRequest(request: StoredRequest, lease: DemoLease): void {
  memoryRequest = request;
  memoryRequestLease = lease;
  try {
    sessionStorage.setItem(CHOICES_STORAGE_KEY, JSON.stringify(request));
  } catch {
    // The in-memory copy still covers retries without a reload.
  }
}

function cartLines(): CartLines {
  return purchasableItems().map(({ productId, quantity, unitPrice }) => ({
    productId,
    quantity,
    unitPrice,
  }));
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
    ['card', 'transfer', 'cash', 'mercadopago', 'qr'].includes(order.method as string) &&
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
    return failure(DEMO_ENDED);
  }

  let body: { code?: string; shortages?: StockShortage[]; priceChanges?: PriceChange[] } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    // No or malformed body: the fallback message below covers it.
  }

  if (res.status === 409 && body.code === 'SANDBOX_RESET') {
    return { ok: false, unresolved: false, expired: true, message: DEMO_ENDED };
  }
  if (body.code === 'CART_CHANGED') {
    const { ok, lines } = await refreshRejectedCart();
    const message = ok
      ? 'Tu carrito había cambiado, así que no creamos el pedido. Ya lo actualizamos: revisalo y volvé a confirmar.'
      : 'Tu carrito había cambiado, así que no creamos el pedido. Recargá la página para ver la versión actual.';
    return failure([message, ...lines].join(' '));
  }
  if (body.code === 'PRICE_CHANGED' && body.priceChanges?.length) {
    return failure(acceptPriceChanges(body.priceChanges).join(' '));
  }
  if (body.shortages?.length) {
    const shortages = body.shortages.map(
      (item) =>
        `Sin stock suficiente de "${item.productName}": pediste ${item.requested}, quedan ${item.available}.`,
    );
    // Sold out while buying: set it aside, so the rest can be bought.
    const soldOut = body.shortages.some(({ available }) => available === 0);
    const lines = soldOut ? (await refreshRejectedCart()).lines : [];
    return failure([...shortages, ...lines].join(' '));
  }
  return failure(
    readApiErrorMessage(body, 'No pudimos crear el pedido. Revisá los datos y volvé a intentar.'),
  );
}

// The demo expired or was replaced mid-checkout. The attempt stays bound to its
// lease, and the cart on screen now belongs to someone else: leave it alone.
function ended(): DemoCheckoutResult {
  return { ok: false, unresolved: true, message: DEMO_ENDED };
}

export interface DemoNotice {
  message: string;
  ordersLink: boolean;
}

/** A persisted attempt without a lease cannot safely be attributed after reload. */
export function getUnverifiableDemoNotice(): DemoNotice | null {
  const stored = readStoredRequest();
  if (
    !hasUnverifiableDemoAttempt() &&
    (!stored || stored === memoryRequest || stored.lease || stored.key !== getPendingCheckoutKey())
  ) {
    return null;
  }
  return {
    message:
      'No pudimos confirmar si el pedido anterior se registró ni verificar su sesión. Revisá Mis pedidos antes de volver a comprar.',
    ordersLink: true,
  };
}

/** Acknowledge the warning after checking orders; the old request is never replayed. */
export function acknowledgeUnverifiableDemoAttempt(lease: DemoLease | null): boolean {
  if (!isSameDemoLease(lease)) return false;
  clearDemoWarning();
  return true;
}

/**
 * Why the checkout step opened on `lease` has to close with an explanation, or
 * null to keep it. `result` is the answer of a submit, when there was one.
 */
export function getDemoInterruption(
  lease: DemoLease | null,
  result: DemoCheckoutResult | null,
  cartEmpty: boolean,
): DemoNotice | null {
  const failed = result && !result.ok ? result : null;
  if (failed?.expired || !isSameDemoLease(lease)) {
    return {
      message: `${failed?.message ?? DEMO_ENDED} No reenviamos esta compra a otra sesión; si llegó a registrarse, quedó en la demo anterior.`,
      ordersLink: false,
    };
  }
  if (!failed || !cartEmpty) return null;
  return failed.unresolved
    ? { message: CHECK_ORDERS, ordersLink: true }
    : { message: failed.message, ordersLink: false };
}

/** An unanswered attempt whose cart is gone, so it cannot be retried from here. */
export function getOrphanedDemoNotice(): DemoNotice | null {
  if (purchasableItems().length > 0) return null;
  const stored = readStoredRequest();
  if (!stored || stored.key !== getPendingCheckoutKey()) return null;
  return matchesStoredRequest(stored) ? { message: CHECK_ORDERS, ordersLink: true } : null;
}

const STATUS_TEXTS: Record<DemoPaymentStatus, string> = {
  approved: 'Registramos tu pedido y el pago simulado.',
  pending: 'Registramos tu pedido. El pago todavía no está confirmado.',
  rejected: 'El pedido quedó registrado sin pago. Revisalo desde el detalle del pedido.',
  cancelled: 'Este pedido está cancelado.',
};

/** Result copy of a registered order, with the next step when one is needed. */
export function demoResultText(order: DemoCheckoutOrder): string {
  if (demoGatewayPath(order)) {
    return 'Registramos tu pedido. Elegí la tarjeta y las cuotas en la pasarela de prueba para pagarlo.';
  }
  if (order.status === 'pending' && order.method === 'cash') {
    return 'Registramos tu pedido. Pagás en efectivo cuando lo retires.';
  }
  if (order.status === 'pending' && order.method === 'qr') {
    return 'Registramos tu pedido. Entrá al pedido para ver el QR y completar el pago simulado.';
  }
  if (order.status !== 'pending' || order.method !== 'mercadopago') {
    return STATUS_TEXTS[order.status];
  }
  if (safeMercadoPagoUrl(order.redirectUrl)) {
    return 'Te estamos llevando a Mercado Pago para completar el pago de prueba.';
  }
  if (order.redirectUrl) {
    return 'Registramos tu pedido, pero el enlace de pago no es de Mercado Pago y no lo abrimos. Revisá el estado desde el pedido.';
  }
  return 'Registramos tu pedido, pero todavía no tenemos el enlace de pago. Entrá a Seguir mi pedido y tocá Actualizar estado: si el enlace ya está disponible, vas a poder pagar desde ahí.';
}

/** Label of the link from the result to the registered order. */
export function demoOrderLinkText(order: DemoCheckoutOrder): string {
  const unpaid = order.status === 'pending' && order.method === 'qr';
  return unpaid || demoGatewayPath(order) ? 'Ir a pagar' : 'Seguir mi pedido';
}

/** `POST /api/demo/orders/checkout`, with the same retry rules as `checkout()`. */
export async function demoCheckout(
  selected: DemoCheckoutChoices,
  reviewedLease?: DemoLease | null,
): Promise<DemoCheckoutResult> {
  const lease = getDemoLease();
  if (lease === null || (reviewedLease !== undefined && !isSameDemoLease(reviewedLease))) {
    return failure(DEMO_ENDED);
  }
  const unverifiable = getUnverifiableDemoNotice();
  if (unverifiable) return { ok: false, unresolved: true, message: unverifiable.message };
  const stored = readStoredRequest();
  if (
    stored &&
    stored !== memoryRequest &&
    stored.key === getUnresolvedCheckoutKey() &&
    stored.lease &&
    !hasLiveDemoLease()
  ) {
    return failure(
      'No pudimos verificar la sesión de esta compra. Revisá Mis pedidos antes de volver a intentar.',
    );
  }
  const pending = getUnresolvedRequest();
  const choices = pending?.choices ?? toRequestBody(selected);
  // Taken before any await: these are the lines the buyer reviewed.
  const items = pending?.items ?? cartLines();
  const edit = pending ? (pending.edit ?? '') : demoCartEdit();
  if (choices.method === 'cash' && choices.delivery === 'shipping') {
    return failure('El efectivo solo está disponible si retirás el pedido.');
  }

  let key = getUnresolvedCheckoutKey();
  if (key === null) {
    const synced = await confirmCartSync();
    if (!isSameDemoLease(lease)) return failure(DEMO_ENDED);
    if (!synced) {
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
  rememberRequest(
    { key, choices, items, edit, lease: getDemoSession()?.lease?.absoluteExpiresAt },
    lease,
  );

  let res: Response;
  try {
    res = await authFetch(`${API_URL}${CHECKOUT_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({ ...choices, items }),
    });
  } catch {
    return isSameDemoLease(lease) ? unresolved() : ended();
  }

  if (!isSameDemoLease(lease)) return ended();
  if (res.status >= 500) return unresolved();
  if (!res.ok) {
    const result = await rejection(res);
    if (!isSameDemoLease(lease)) return ended();
    if (!INCONCLUSIVE_STATUSES.includes(res.status)) {
      clearCheckoutAttempt();
      return result;
    }
    // The attempt is retained, and its order may already be committed.
    return result.ok ? result : { ...result, unresolved: true };
  }

  let order: unknown;
  try {
    order = await res.json();
  } catch {
    return isSameDemoLease(lease) ? unresolved() : ended();
  }
  if (!isSameDemoLease(lease)) return ended();
  if (!isOrder(order)) return unresolved();

  clearCheckoutAttempt();
  // A second cart can contain the same pieces. Only clear the original purchase.
  if (edit === demoCartEdit() && sameLines(items, cartLines())) {
    clearPurchasedItems();
    discardPendingSync();
    saveHeldCart();
  }
  return { ok: true, order };
}
