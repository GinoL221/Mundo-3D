import { OrderStatus, type Order } from '../../domain/entities/Order';
import { DemoCheckoutException } from '../../domain/exceptions/DemoCheckoutException';
import { IllegalOrderTransitionException } from '../../domain/exceptions/IllegalOrderTransitionException';
import type {
  DemoCheckoutAddress,
  DemoCheckoutDelivery,
  DemoCheckoutEntry,
  DemoCheckoutFenceSnapshot,
  DemoCheckoutMethod,
  DemoCheckoutOrderPlacerPort,
  DemoCheckoutOutcome,
  DemoCheckoutPayment,
  DemoCheckoutProviderPort,
  DemoCheckoutStatus,
  DemoCheckoutStorePort,
} from '../../domain/ports/DemoCheckoutPorts';
import type { LoggerPort } from '../../domain/ports/LoggerPort';
import type { OrderRepositoryPort } from '../../domain/ports/OrderRepositoryPort';
import type { TransactionContext, UnitOfWorkPort } from '../../domain/ports/UnitOfWorkPort';

export const DEMO_SHIPPING_ARS = 3500;
const MAX_RETRIES = 20;

export interface DemoCheckoutInput {
  delivery: DemoCheckoutDelivery;
  address?: DemoCheckoutAddress;
  method: DemoCheckoutMethod;
  outcome?: DemoCheckoutOutcome;
  items?: { productId: number; quantity: number }[];
}

export interface DemoCheckoutView {
  orderId: number;
  status: DemoCheckoutStatus;
  delivery: DemoCheckoutDelivery;
  address?: DemoCheckoutAddress;
  method: DemoCheckoutMethod;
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

function effectiveStatus({ orderStatus, payment }: DemoCheckoutEntry): DemoCheckoutStatus {
  if (orderStatus === OrderStatus.CANCELLED) return 'cancelled';
  return orderStatus === OrderStatus.PAID ? 'approved' : payment.status;
}

// The simulator approves cards immediately; transfer and cash wait for a manual confirmation.
function initialStatus(
  method: DemoCheckoutMethod,
  outcome?: DemoCheckoutOutcome,
): DemoCheckoutOutcome {
  if (method === 'mercadopago') return 'pending';
  return outcome ?? (method === 'card' ? 'approved' : 'pending');
}

// The initial outcome is not stored: simulated statuses only change through a retry,
// which requires a rejected payment. Hosted checkouts always start pending.
function initialRequestMatches(input: DemoCheckoutInput, payment: DemoCheckoutPayment): boolean {
  return (
    input.delivery === payment.delivery &&
    (input.address ?? null) === payment.address &&
    input.method === payment.method &&
    (payment.method === 'mercadopago' ||
      initialStatus(input.method, input.outcome) ===
        (payment.attempt === 1 ? payment.status : 'rejected'))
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
    private readonly logger: LoggerPort,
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
          },
          tx,
        );
        // `order` predates this line, so the payment total above counts shipping once.
        if (shipping > 0) await this.store.addShippingLine(order.idOrder, shipping, tx);
        if (status === 'approved') await this.markPaid(order.idOrder, tx);
      },
    });
    await this.assertSameRequest(orderId, input);
    await this.ensureRedirect(orderId, fence);
    return this.get(userId, orderId);
  }

  async get(userId: number, orderId: number): Promise<DemoCheckoutView> {
    const entry = this.owned(userId, await this.store.find(orderId));
    const { payment } = entry;
    const status = effectiveStatus(entry);
    return {
      orderId,
      status,
      delivery: payment.delivery,
      ...(payment.address && { address: payment.address }),
      method: payment.method,
      shipping: payment.shipping,
      total: payment.total,
      ...(status === 'pending' && payment.redirectUrl && { redirectUrl: payment.redirectUrl }),
    };
  }

  async retry(
    userId: number,
    orderId: number,
    idempotencyKey: string,
    outcome: DemoCheckoutOutcome | undefined,
    fence: DemoCheckoutFenceSnapshot,
  ): Promise<DemoCheckoutView> {
    await this.fenced(fence, async (tx) => {
      const entry = this.owned(userId, await this.store.lock(orderId, tx));
      const { payment } = entry;
      if (payment.retryKeys.includes(idempotencyKey)) return;
      if (effectiveStatus(entry) !== 'rejected' || payment.retryKeys.length >= MAX_RETRIES) {
        throw new DemoCheckoutException('PAYMENT_NOT_RETRYABLE');
      }
      this.requireProvider(payment.method);
      const status = initialStatus(payment.method, outcome);
      await this.store.save(
        {
          ...payment,
          status,
          attempt: payment.attempt + 1,
          retryKeys: [...payment.retryKeys, idempotencyKey],
          reference: null,
          redirectUrl: null,
        },
        tx,
      );
      if (status === 'approved') await this.markPaid(orderId, tx);
    });
    await this.ensureRedirect(orderId, fence);
    return this.get(userId, orderId);
  }

  /** Applies a provider result already authenticated by the caller. */
  async settle(
    event: DemoCheckoutSettlement,
    fence: DemoCheckoutFenceSnapshot,
  ): Promise<DemoCheckoutSettlementResult> {
    return this.fenced(fence, async (tx) => {
      const entry = await this.store.lock(event.orderId, tx);
      if (!entry || !this.isCurrentAttempt(entry.payment, event.attempt)) return 'stale';
      const { payment } = entry;
      if (event.currency !== 'ARS' || cents(event.amount) !== cents(payment.total)) {
        return 'amount_mismatch';
      }
      const current = effectiveStatus(entry);
      if (current === 'cancelled') return 'stale';
      // Notifications arrive out of order: never downgrade to pending or leave approved.
      if (current === 'approved' || current === event.status || event.status === 'pending') {
        return 'unchanged';
      }
      await this.store.save(
        { ...payment, status: event.status, reference: event.reference ?? payment.reference },
        tx,
      );
      if (event.status === 'approved') await this.markPaid(event.orderId, tx);
      return 'applied';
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

  private isCurrentAttempt(payment: DemoCheckoutPayment, attempt: number): boolean {
    return (
      payment.method === 'mercadopago' &&
      payment.leaseId === this.lease.leaseId &&
      payment.attempt === attempt
    );
  }

  private awaitsRedirect(entry: DemoCheckoutEntry | null, attempt: number): boolean {
    return (
      entry !== null &&
      this.isCurrentAttempt(entry.payment, attempt) &&
      effectiveStatus(entry) === 'pending' &&
      !entry.payment.redirectUrl
    );
  }

  // Runs after commit so no row lock is held during the provider call. A replay
  // re-enters here, which recovers an attempt interrupted before its URL was saved.
  private async ensureRedirect(orderId: number, fence: DemoCheckoutFenceSnapshot): Promise<void> {
    const entry = await this.store.find(orderId);
    if (!this.provider.isEnabled() || !entry) return;
    const { attempt, total } = entry.payment;
    if (!this.awaitsRedirect(entry, attempt)) return;
    let patch: Partial<DemoCheckoutPayment>;
    try {
      const { reference, redirectUrl } = await this.provider.createCheckout({
        ...this.lease,
        orderId,
        attempt,
        amount: total,
        currency: 'ARS',
      });
      patch = { reference, redirectUrl };
    } catch (error) {
      this.logger.warn(
        { event: 'demo_checkout_initiate_failed', orderId, error: (error as Error).message },
        'Demo checkout provider initiation failed; payment marked rejected for retry',
      );
      patch = { status: 'rejected' };
    }
    await this.fenced(fence, async (tx) => {
      const locked = await this.store.lock(orderId, tx);
      if (locked && this.awaitsRedirect(locked, attempt)) {
        await this.store.save({ ...locked.payment, ...patch }, tx);
      }
    });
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

  private async markPaid(orderId: number, tx: TransactionContext): Promise<void> {
    const paid = await this.orders.transitionStatus(
      orderId,
      OrderStatus.AWAITING_PAYMENT,
      OrderStatus.PAID,
      tx,
    );
    if (!paid) throw new IllegalOrderTransitionException();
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
