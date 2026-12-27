import type { OrderStatus } from '../entities/Order';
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
  /** Ordered by attempt number; absent on payments stored without a journal. */
  attempts?: readonly DemoCheckoutAttempt[];
}

export interface DemoCheckoutEntry {
  userId: number;
  orderStatus: OrderStatus;
  payment: DemoCheckoutPayment;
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
 * Optional hosted checkout, test mode only. `createCheckout` may be repeated for
 * the same slot/lease/order/attempt and must tolerate it.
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
  }): Promise<{ reference: string; redirectUrl: string }>;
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
