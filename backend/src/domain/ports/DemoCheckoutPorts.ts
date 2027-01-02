import type { DemoCardChoice } from '../entities/DemoCard';
import { OrderStatus } from '../entities/Order';
import { IllegalOrderTransitionException } from '../exceptions/IllegalOrderTransitionException';
import type { OrderRepositoryPort } from './OrderRepositoryPort';
import type { TransactionContext } from './UnitOfWorkPort';

export type DemoCheckoutDelivery = 'pickup' | 'shipping';
export type DemoCheckoutAddress = 'centro' | 'norte';
export type DemoCheckoutMethod = 'card' | 'transfer' | 'cash' | 'mercadopago' | 'qr';
export type DemoCheckoutOutcome = 'approved' | 'pending' | 'rejected';
export type DemoCheckoutStatus = DemoCheckoutOutcome | 'cancelled';

/** Resolved outside the buyer's request: always starts pending and takes no simulator outcome. */
export function isExternallySettled(method: DemoCheckoutMethod): boolean {
  return method === 'mercadopago' || method === 'qr';
}

/** Journal bound: the initial attempt plus 20 retries. */
export const DEMO_CHECKOUT_MAX_ATTEMPTS = 21;

/** Journal entry. Timestamps are ISO 8601 UTC, as written by `Date#toISOString`. */
export interface DemoCheckoutAttempt {
  readonly attempt: number;
  /** Immutable method selected when this attempt was created. */
  readonly method: DemoCheckoutMethod;
  /** Chosen at the simulated gateway; absent until the attempt is paid there, never null. */
  readonly card?: DemoCardChoice;
  /** Null for the initial attempt. */
  readonly retryKey: string | null;
  /** Outcome as requested, kept to compare replays; null when none was sent. */
  readonly requestedOutcome: DemoCheckoutOutcome | null;
  readonly status: DemoCheckoutOutcome;
  readonly preferenceId: string | null;
  readonly paymentId: string | null;
  readonly redirectUrl: string | null;
  /** Both preference timestamps are set together, or neither is. */
  readonly preferenceStartsAt: string | null;
  readonly preferenceExpiresAt: string | null;
  /** Token and expiry are set together, or neither is. */
  readonly claimToken: string | null;
  readonly claimExpiresAt: string | null;
}

export interface DemoCheckoutPayment {
  orderId: number;
  leaseId: string;
  delivery: DemoCheckoutDelivery;
  address: DemoCheckoutAddress | null;
  method: DemoCheckoutMethod;
  status: DemoCheckoutOutcome;
  shipping: number;
  total: number;
  attempt: number;
  retryKeys: string[];
  reference: string | null;
  redirectUrl: string | null;
  /**
   * Ordered by attempt number; absent on payments stored without a journal, whose
   * journal then starts at the first attempt written afterwards.
   *
   * Invariant for every writer: top-level fields and the last entry change in the
   * same save. `attempt`, `method`, `status` and `redirectUrl` equal the entry's; `reference`
   * is its `paymentId`, or else its `preferenceId`; a new `retryKeys` key belongs
   * to a new entry. Manual order confirmation or cancellation does not touch either:
   * the order status overrides `status` when read.
   */
  attempts?: readonly DemoCheckoutAttempt[];
}

export interface DemoCheckoutEntry {
  userId: number;
  orderStatus: OrderStatus;
  payment: DemoCheckoutPayment;
}

export function effectiveStatus({ orderStatus, payment }: DemoCheckoutEntry): DemoCheckoutStatus {
  if (orderStatus === OrderStatus.CANCELLED) return 'cancelled';
  return orderStatus === OrderStatus.PAID ? 'approved' : paymentResult(payment);
}

/** What the payment itself resulted in, whatever ADMIN decided about the order. */
export function paymentResult(
  payment: Pick<DemoCheckoutPayment, 'attempt' | 'attempts' | 'status'>,
): DemoCheckoutOutcome {
  if (payment.attempts?.some((a) => a.status === 'approved')) return 'approved';
  return payment.status === 'rejected' && hasEarlierPending(payment) ? 'pending' : payment.status;
}

export interface DemoCheckoutResult {
  method: DemoCheckoutMethod;
  status: DemoCheckoutOutcome;
}

/** A superseded attempt may still be paid: it outranks a rejection of the current one. */
export function hasEarlierPending({
  attempt,
  attempts,
}: Pick<DemoCheckoutPayment, 'attempt' | 'attempts'>): boolean {
  return !!attempts?.some((entry) => entry.attempt !== attempt && entry.status === 'pending');
}

/** Time given to notifications and to the provider's search after a link expires. */
const LATE_RESULT_MS = 10 * 60_000;

/**
 * Whether a hosted attempt was paid or could still be: one not known to be rejected,
 * one missing from the journal, or one whose link closed too recently for its last
 * result to have arrived. Cancelling here does not close the provider's link.
 */
export function mayStillCharge(payment: DemoCheckoutPayment, now = Date.now()): boolean {
  if (payment.method !== 'mercadopago') return false;
  const attempts = payment.attempts ?? [];
  return (
    attempts.length < payment.attempt ||
    attempts.some(
      ({ status, preferenceExpiresAt: end }) =>
        status !== 'rejected' || (end !== null && Date.parse(end) + LATE_RESULT_MS > now),
    )
  );
}

/** The journal entry of an attempt; superseded ones must have been journaled. */
export function findAttempt(
  payment: DemoCheckoutPayment,
  attempt: number,
): DemoCheckoutAttempt | undefined {
  return attempt === payment.attempt
    ? currentAttempt(payment)
    : payment.attempts?.find((entry) => entry.attempt === attempt);
}

export function isCurrentHostedAttempt(
  payment: DemoCheckoutPayment,
  leaseId: string,
  attempt: number,
): boolean {
  return (
    payment.method === 'mercadopago' && payment.leaseId === leaseId && payment.attempt === attempt
  );
}

export function newAttempt(
  attempt: number,
  retryKey: string | null,
  requestedOutcome: DemoCheckoutOutcome | null,
  status: DemoCheckoutOutcome,
  method: DemoCheckoutMethod,
): DemoCheckoutAttempt {
  return {
    attempt,
    method,
    retryKey,
    requestedOutcome,
    status,
    preferenceId: null,
    paymentId: null,
    redirectUrl: null,
    preferenceStartsAt: null,
    preferenceExpiresAt: null,
    claimToken: null,
    claimExpiresAt: null,
  };
}

/** The current journal entry, rebuilt for payments stored without a journal. */
export function currentAttempt(payment: DemoCheckoutPayment): DemoCheckoutAttempt {
  const { attempt, attempts, retryKeys, status, redirectUrl } = payment;
  return (
    attempts?.find((entry) => entry.attempt === attempt) ?? {
      ...newAttempt(attempt, retryKeys[attempt - 2] ?? null, null, status, payment.method),
      redirectUrl,
    }
  );
}

export function withCurrentAttempt(
  payment: DemoCheckoutPayment,
  patch: Partial<Omit<DemoCheckoutAttempt, 'attempt' | 'method' | 'retryKey' | 'requestedOutcome'>>,
): DemoCheckoutPayment {
  const earlier = (payment.attempts ?? []).filter((entry) => entry.attempt !== payment.attempt);
  return { ...payment, attempts: [...earlier, { ...currentAttempt(payment), ...patch }] };
}

/** A rejected payment is final: a pending report of that same id is out of date. */
export function isStalePending(
  entry: DemoCheckoutAttempt,
  status: DemoCheckoutOutcome,
  paymentId: string | undefined,
): boolean {
  return status === 'pending' && entry.status === 'rejected' && entry.paymentId === paymentId;
}

/**
 * Records a provider result on one journaled attempt, keeping the journal order.
 * The top-level fields follow only the current attempt.
 */
export function withAttemptResult(
  payment: DemoCheckoutPayment,
  attempt: number,
  result: { status: DemoCheckoutOutcome; paymentId: string | null },
): DemoCheckoutPayment {
  const { status, paymentId } = result;
  // An expired, never confirmed submission also releases its claim.
  const released = status === 'rejected' && { claimToken: null, claimExpiresAt: null };
  const patch = { status, ...(paymentId && { paymentId }), ...released };
  if (attempt === payment.attempt) {
    const reference = paymentId ?? payment.reference;
    return withCurrentAttempt({ ...payment, status, reference }, patch);
  }
  return {
    ...payment,
    attempts: payment.attempts?.map((entry) =>
      entry.attempt === attempt ? { ...entry, ...patch } : entry,
    ),
  };
}

export async function markOrderPaid(
  orders: Pick<OrderRepositoryPort, 'transitionStatus'>,
  orderId: number,
  tx: TransactionContext,
): Promise<void> {
  const paid = await orders.transitionStatus(
    orderId,
    OrderStatus.AWAITING_PAYMENT,
    OrderStatus.PAID,
    tx,
  );
  if (!paid) throw new IllegalOrderTransitionException();
}

/** Identity of the slot fence; any reset changes at least one field. */
export interface DemoCheckoutFenceSnapshot {
  generation: number;
  resetAttemptId: string | null;
}

/** Payment results for the workshop list; orders without a payment are left out. */
export interface DemoCheckoutResultReader {
  findResults(orderIds: readonly number[]): Promise<ReadonlyMap<number, DemoCheckoutResult>>;
}

export interface DemoCheckoutStorePort extends DemoCheckoutResultReader {
  captureFence(): Promise<DemoCheckoutFenceSnapshot>;
  /** Holds a shared fence lock until commit, so a reset cannot interleave. */
  assertFence(snapshot: DemoCheckoutFenceSnapshot, tx: TransactionContext): Promise<void>;
  find(orderId: number): Promise<DemoCheckoutEntry | null>;
  /** Locks the order row, then the payment row. */
  lock(orderId: number, tx: TransactionContext): Promise<DemoCheckoutEntry | null>;
  create(payment: DemoCheckoutPayment, tx: TransactionContext): Promise<void>;
  /**
   * Order totals are derived from items, so shipping is persisted as an item
   * without a product (never restocked).
   */
  addShippingLine(orderId: number, amount: number, tx: TransactionContext): Promise<void>;
  save(payment: DemoCheckoutPayment, tx: TransactionContext): Promise<void>;
}

/**
 * The provider certainly created nothing, so a new attempt is safe. Any other
 * failure of `createCheckout` is ambiguous and must not be submitted again.
 */
export class DemoCheckoutProviderRejection extends Error {
  override readonly name = 'DemoCheckoutProviderRejection';
}

/** One immutable checkout deadline per lease: returns the first one ever reserved. */
export interface DemoCheckoutGracePort {
  reserve(leaseId: string, deadline: Date, tx: TransactionContext): Promise<Date>;
}

/**
 * Optional hosted checkout, test mode only. The preference is valid between
 * `startsAt` and `expiresAt` (ISO 8601 UTC) and is submitted once per
 * slot/lease/order/attempt.
 */
export interface DemoCheckoutProviderPort {
  isEnabled(): boolean;
  createCheckout(input: {
    slotId: string;
    leaseId: string;
    orderId: number;
    attempt: number;
    amount: number;
    currency: 'ARS';
    startsAt: string;
    expiresAt: string;
  }): Promise<{ reference: string; redirectUrl: string }>;
  /**
   * Every payment of one attempt, found by its exact external reference. Results are
   * trusted; a partial or mismatching search throws instead.
   */
  searchPayments?(input: {
    slotId: string;
    leaseId: string;
    orderId: number;
    attempt: number;
    amount: number;
  }): Promise<readonly DemoCheckoutFoundPayment[]>;
}

export interface DemoCheckoutFoundPayment {
  readonly status: DemoCheckoutOutcome;
  /** Provider payment id. */
  readonly reference: string;
}

export interface DemoCheckoutPreferencePort {
  /** Issues the hosted preference the current attempt still lacks, if it may. */
  execute(orderId: number, fence: DemoCheckoutFenceSnapshot): Promise<void>;
}

export interface DemoCheckoutOrderPlacerPort {
  /**
   * Turns the buyer's cart into an order. `guard` and `onCreated` run inside the
   * order transaction; a replayed key returns the existing id and runs neither.
   */
  place(input: {
    userId: number;
    idempotencyKey: string;
    confirmedItems?: { productId: number; quantity: number; unitPrice?: number }[];
    guard: (tx: TransactionContext) => Promise<void>;
    onCreated: (
      order: { idOrder: number; totalAmount: number },
      tx: TransactionContext,
    ) => Promise<void>;
  }): Promise<number>;
}
