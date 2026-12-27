import { OrderStatus } from '../entities/Order';
import type { TransactionContext } from './UnitOfWorkPort';

export type DemoCheckoutDelivery = 'pickup' | 'shipping';
export type DemoCheckoutAddress = 'centro' | 'norte';
export type DemoCheckoutMethod = 'card' | 'transfer' | 'cash' | 'mercadopago';
export type DemoCheckoutOutcome = 'approved' | 'pending' | 'rejected';
export type DemoCheckoutStatus = DemoCheckoutOutcome | 'cancelled';

/** Journal bound: the initial attempt plus 20 retries. */
export const DEMO_CHECKOUT_MAX_ATTEMPTS = 21;

/** Journal entry. Timestamps are ISO 8601 UTC, as written by `Date#toISOString`. */
export interface DemoCheckoutAttempt {
  readonly attempt: number;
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
   * same save. `attempt`, `status` and `redirectUrl` equal the entry's; `reference`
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
  return orderStatus === OrderStatus.PAID ? 'approved' : payment.status;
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
): DemoCheckoutAttempt {
  return {
    attempt,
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
      ...newAttempt(attempt, retryKeys[attempt - 2] ?? null, null, status),
      redirectUrl,
    }
  );
}

export function withCurrentAttempt(
  payment: DemoCheckoutPayment,
  patch: Partial<DemoCheckoutAttempt>,
): DemoCheckoutPayment {
  const earlier = (payment.attempts ?? []).filter((entry) => entry.attempt !== payment.attempt);
  return { ...payment, attempts: [...earlier, { ...currentAttempt(payment), ...patch }] };
}

/** Identity of the slot fence; any reset changes at least one field. */
export interface DemoCheckoutFenceSnapshot {
  generation: number;
  resetAttemptId: string | null;
}

export interface DemoCheckoutStorePort {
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
    confirmedItems?: { productId: number; quantity: number }[];
    guard: (tx: TransactionContext) => Promise<void>;
    onCreated: (
      order: { idOrder: number; totalAmount: number },
      tx: TransactionContext,
    ) => Promise<void>;
  }): Promise<number>;
}
