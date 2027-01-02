import {
  describeDemoCard,
  type DemoCardChoice,
  type DemoCardView,
} from '../../domain/entities/DemoCard';
import type { Order } from '../../domain/entities/Order';
import { DemoCheckoutException } from '../../domain/exceptions/DemoCheckoutException';
import {
  currentAttempt,
  effectiveStatus,
  findAttempt,
  hasEarlierPending,
  isExternallySettled,
  isStalePending,
  markOrderPaid,
  newAttempt,
  withAttemptResult,
  withCurrentAttempt,
  type DemoCheckoutAttempt,
  type DemoCheckoutAddress,
  type DemoCheckoutDelivery,
  type DemoCheckoutEntry,
  type DemoCheckoutFenceSnapshot,
  type DemoCheckoutMethod,
  type DemoCheckoutOrderPlacerPort,
  type DemoCheckoutOutcome,
  type DemoCheckoutPayment,
  type DemoCheckoutPreferencePort,
  type DemoCheckoutProviderPort,
  type DemoCheckoutStatus,
  type DemoCheckoutStorePort,
} from '../../domain/ports/DemoCheckoutPorts';
import type { OrderRepositoryPort } from '../../domain/ports/OrderRepositoryPort';
import type { TransactionContext, UnitOfWorkPort } from '../../domain/ports/UnitOfWorkPort';

export const DEMO_SHIPPING_ARS = 3500;
const MAX_RETRIES = 20;

export interface DemoCheckoutInput {
  delivery: DemoCheckoutDelivery;
  address?: DemoCheckoutAddress;
  method: DemoCheckoutMethod;
  outcome?: DemoCheckoutOutcome;
  items?: { productId: number; quantity: number; unitPrice?: number }[];
}

export interface DemoCheckoutView {
  orderId: number;
  status: DemoCheckoutStatus;
  delivery: DemoCheckoutDelivery;
  address?: DemoCheckoutAddress;
  method: DemoCheckoutMethod;
  /** A pending card payment without one still has to be paid at the gateway. */
  card?: DemoCardView;
  shipping: number;
  total: number;
  redirectUrl?: string;
}

export interface DemoCheckoutSettlement {
  orderId: number;
  attempt: number;
  status: DemoCheckoutOutcome;
  amount: number;
  currency: string;
  reference?: string;
}

export type DemoCheckoutSettlementResult = 'applied' | 'unchanged' | 'stale' | 'amount_mismatch';

const cents = (value: number): number => Math.round(value * 100);

// Notifications arrive out of order. Approved beats pending beats rejected, and only
// the payment known to be pending may reject its attempt.
function supersedes(event: DemoCheckoutSettlement, target: DemoCheckoutAttempt): boolean {
  if (target.status === 'approved') return false;
  if (event.status === 'approved') return true;
  if (isStalePending(target, event.status, event.reference)) return false;
  if (event.status === 'pending') {
    return target.status === 'rejected' || (!target.paymentId && !!event.reference);
  }
  return target.status === 'pending' && (!target.paymentId || target.paymentId === event.reference);
}

// A hosted link may still charge after a rejection, so those orders never change
// circuit. Cash is paid at the workshop, so it needs pickup.
function retryMethodFits(
  method: DemoCheckoutMethod,
  outcome: DemoCheckoutOutcome | undefined,
  payment: DemoCheckoutPayment,
): boolean {
  return (
    (method === 'mercadopago') === (payment.method === 'mercadopago') &&
    !(method === 'cash' && payment.delivery !== 'pickup') &&
    (outcome === undefined || !isExternallySettled(method))
  );
}

// The simulator approves cards immediately; transfer and cash wait for a manual confirmation.
function initialStatus(
  method: DemoCheckoutMethod,
  outcome?: DemoCheckoutOutcome,
): DemoCheckoutOutcome {
  if (isExternallySettled(method)) return 'pending';
  return outcome ?? (method === 'card' ? 'approved' : 'pending');
}

// A requested outcome is journaled, because the gateway changes the status afterwards.
// Without one, simulated statuses only change through a retry, which requires a rejected
// payment. Externally settled methods have no outcome to compare.
function initialRequestMatches(input: DemoCheckoutInput, payment: DemoCheckoutPayment): boolean {
  const initial = payment.attempts?.find((entry) => entry.attempt === 1);
  const initialMethod = initial?.method ?? payment.method;
  const requested =
    initial?.requestedOutcome ?? (payment.attempt === 1 ? payment.status : 'rejected');
  return (
    input.delivery === payment.delivery &&
    (input.address ?? null) === payment.address &&
    input.method === initialMethod &&
    (isExternallySettled(initialMethod) || initialStatus(input.method, input.outcome) === requested)
  );
}

// The shipping line has no product, so it is not part of the confirmed cart.
function linesMatch(items: DemoCheckoutInput['items'], order: Order): boolean {
  if (!items) return true;
  const lines = order.items.filter((line) => line.idProduct !== null);
  const quantities = new Map(items.map((item) => [item.productId, item.quantity]));
  return (
    items.length === lines.length &&
    quantities.size === lines.length &&
    lines.every((line) => quantities.get(line.idProduct!) === line.quantity)
  );
}

export class DemoCheckoutUseCase {
  constructor(
    private readonly lease: { slotId: string; leaseId: string },
    private readonly store: DemoCheckoutStorePort,
    private readonly uow: UnitOfWorkPort,
    private readonly orders: Pick<OrderRepositoryPort, 'findById' | 'transitionStatus'>,
    private readonly placer: DemoCheckoutOrderPlacerPort,
    private readonly provider: DemoCheckoutProviderPort,
    private readonly preference: DemoCheckoutPreferencePort,
  ) {}

  async checkout(
    userId: number,
    idempotencyKey: string,
    input: DemoCheckoutInput,
    fence: DemoCheckoutFenceSnapshot,
  ): Promise<DemoCheckoutView> {
    const status = initialStatus(input.method, input.outcome);
    const shipping = input.delivery === 'shipping' ? DEMO_SHIPPING_ARS : 0;
    const orderId = await this.placer.place({
      userId,
      idempotencyKey,
      confirmedItems: input.items,
      // Checked inside the transaction so a replay still answers if the provider is gone.
      guard: async (tx) => {
        this.requireProvider(input.method);
        await this.store.assertFence(fence, tx);
      },
      onCreated: async (order, tx) => {
        await this.store.create(
          {
            orderId: order.idOrder,
            leaseId: this.lease.leaseId,
            delivery: input.delivery,
            address: input.address ?? null,
            method: input.method,
            status,
            shipping,
            total: cents(order.totalAmount + shipping) / 100,
            attempt: 1,
            retryKeys: [],
            reference: null,
            redirectUrl: null,
            attempts: [newAttempt(1, null, input.outcome ?? null, status, input.method)],
          },
          tx,
        );
        // `order` predates this line, so the payment total above counts shipping once.
        if (shipping > 0) await this.store.addShippingLine(order.idOrder, shipping, tx);
        if (status === 'approved') await markOrderPaid(this.orders, order.idOrder, tx);
      },
    });
    await this.assertSameRequest(orderId, input);
    await this.preference.execute(orderId, fence);
    return this.get(userId, orderId);
  }

  async get(userId: number, orderId: number): Promise<DemoCheckoutView> {
    const entry = this.owned(userId, await this.store.find(orderId));
    const { payment } = entry;
    const status = effectiveStatus(entry);
    const { preferenceExpiresAt, card } = currentAttempt(payment);
    const cardView = card && describeDemoCard(card, payment.total);
    const expired = preferenceExpiresAt !== null && Date.parse(preferenceExpiresAt) <= Date.now();
    return {
      orderId,
      status,
      delivery: payment.delivery,
      ...(payment.address && { address: payment.address }),
      method: payment.method,
      ...(cardView && { card: cardView }),
      shipping: payment.shipping,
      total: payment.total,
      ...(status === 'pending' &&
        payment.status === 'pending' &&
        !hasEarlierPending(payment) &&
        !expired &&
        payment.redirectUrl && { redirectUrl: payment.redirectUrl }),
    };
  }

  async verifyRetry(
    userId: number,
    orderId: number,
    idempotencyKey: string,
    outcome: DemoCheckoutOutcome | undefined,
  ): Promise<boolean> {
    const { payment } = this.owned(userId, await this.store.find(orderId));
    return (
      payment.leaseId === this.lease.leaseId &&
      payment.retryKeys.includes(idempotencyKey) &&
      (payment.attempts?.some(
        (attempt) =>
          attempt.retryKey === idempotencyKey && attempt.requestedOutcome === (outcome ?? null),
      ) ??
        false)
    );
  }

  /** Opens a new attempt; without a method it repeats the current one. */
  async retry(
    userId: number,
    orderId: number,
    idempotencyKey: string,
    { method: requested, outcome }: Pick<Partial<DemoCheckoutInput>, 'method' | 'outcome'>,
    fence: DemoCheckoutFenceSnapshot,
  ): Promise<DemoCheckoutView> {
    await this.fenced(fence, async (tx) => {
      const entry = this.owned(userId, await this.store.lock(orderId, tx));
      const { payment } = entry;
      // Attempts stored without a journal have nothing to compare.
      const replayed = payment.attempts?.find((item) => item.retryKey === idempotencyKey);
      const method = requested ?? replayed?.method ?? payment.method;
      if (!retryMethodFits(method, outcome, payment)) {
        throw new DemoCheckoutException('INVALID_CHECKOUT');
      }
      if (payment.retryKeys.includes(idempotencyKey)) {
        if (
          replayed &&
          (replayed.method !== method || replayed.requestedOutcome !== (outcome ?? null))
        ) {
          throw new DemoCheckoutException('IDEMPOTENCY_KEY_CONFLICT');
        }
        return;
      }
      if (effectiveStatus(entry) !== 'rejected' || payment.retryKeys.length >= MAX_RETRIES) {
        throw new DemoCheckoutException('PAYMENT_NOT_RETRYABLE');
      }
      this.requireProvider(method);
      const status = initialStatus(method, outcome);
      // Legacy journals can be absent or start after attempt one. Preserve the
      // original method before this retry changes the current one.
      // Hosted payments never switch, and an entry would let late reports settle it.
      const history = payment.attempts ?? [];
      const initial =
        payment.method === 'mercadopago' || history.some((item) => item.attempt === 1)
          ? []
          : [
              payment.attempt === 1
                ? currentAttempt(payment)
                : newAttempt(1, null, null, 'rejected', payment.method),
            ];
      await this.store.save(
        {
          ...payment,
          method,
          status,
          attempt: payment.attempt + 1,
          retryKeys: [...payment.retryKeys, idempotencyKey],
          reference: null,
          redirectUrl: null,
          attempts: [
            ...initial,
            ...history,
            newAttempt(payment.attempt + 1, idempotencyKey, outcome ?? null, status, method),
          ],
        },
        tx,
      );
      if (status === 'approved') await markOrderPaid(this.orders, orderId, tx);
    });
    await this.preference.execute(orderId, fence);
    return this.get(userId, orderId);
  }

  /**
   * Pays a pending card order at the simulated gateway. Each attempt takes one decision;
   * sending the same one again only returns it, so a lost answer can be repeated.
   */
  async payByCard(
    userId: number,
    orderId: number,
    { card, outcome }: { card: DemoCardChoice; outcome: DemoCheckoutOutcome },
    fence: DemoCheckoutFenceSnapshot,
  ): Promise<DemoCheckoutView> {
    await this.fenced(fence, async (tx) => {
      const entry = this.owned(userId, await this.store.lock(orderId, tx));
      const { payment } = entry;
      const { card: paid, status } = currentAttempt(payment);
      const repeated =
        paid?.id === card.id && paid.installments === card.installments && status === outcome;
      if (repeated) return;
      if (
        paid ||
        payment.method !== 'card' ||
        payment.leaseId !== this.lease.leaseId ||
        effectiveStatus(entry) !== 'pending'
      ) {
        throw new DemoCheckoutException('PAYMENT_NOT_PAYABLE');
      }
      const choice = { id: card.id, installments: card.installments };
      await this.store.save(
        withCurrentAttempt({ ...payment, status: outcome }, { status: outcome, card: choice }),
        tx,
      );
      if (outcome === 'approved') await markOrderPaid(this.orders, orderId, tx);
    });
    return this.get(userId, orderId);
  }

  /** Applies a provider result already authenticated by the caller. */
  async settle(
    event: DemoCheckoutSettlement,
    fence: DemoCheckoutFenceSnapshot,
    stillLeased: () => Promise<boolean>,
  ): Promise<DemoCheckoutSettlementResult> {
    return this.fenced(fence, async (tx) => {
      const entry = await this.store.lock(event.orderId, tx);
      if (!(await stillLeased())) return 'stale';
      const payment = entry?.payment;
      const target = payment && findAttempt(payment, event.attempt);
      if (
        !payment ||
        !target ||
        payment.method !== 'mercadopago' ||
        payment.leaseId !== this.lease.leaseId
      ) {
        return 'stale';
      }
      if (event.currency !== 'ARS' || cents(event.amount) !== cents(payment.total)) {
        return 'amount_mismatch';
      }
      const current = effectiveStatus(entry);
      if (current === 'cancelled') return 'stale';
      if (current === 'approved' || !supersedes(event, target)) return 'unchanged';
      await this.store.save(
        withAttemptResult(payment, event.attempt, {
          status: event.status,
          paymentId: event.reference ?? null,
        }),
        tx,
      );
      if (event.status === 'approved') await markOrderPaid(this.orders, event.orderId, tx);
      return event.status === target.status ? 'unchanged' : 'applied';
    });
  }

  // A replayed key must describe the order it created. It may also belong to an
  // order placed through the plain orders route, which has no payment.
  private async assertSameRequest(orderId: number, input: DemoCheckoutInput): Promise<void> {
    const entry = await this.store.find(orderId);
    const order = await this.orders.findById(orderId);
    if (
      !entry ||
      !order ||
      !initialRequestMatches(input, entry.payment) ||
      !linesMatch(input.items, order)
    ) {
      throw new DemoCheckoutException('IDEMPOTENCY_KEY_CONFLICT');
    }
  }

  private fenced<T>(
    fence: DemoCheckoutFenceSnapshot,
    work: (tx: TransactionContext) => Promise<T>,
  ): Promise<T> {
    return this.uow.runInTransaction(async (tx) => {
      await this.store.assertFence(fence, tx);
      return work(tx);
    });
  }

  private requireProvider(method: DemoCheckoutMethod): void {
    if (method === 'mercadopago' && !this.provider.isEnabled()) {
      throw new DemoCheckoutException('PROVIDER_UNAVAILABLE');
    }
  }

  private owned(userId: number, entry: DemoCheckoutEntry | null): DemoCheckoutEntry {
    if (!entry || entry.userId !== userId) throw new DemoCheckoutException('PAYMENT_NOT_FOUND');
    return entry;
  }
}
