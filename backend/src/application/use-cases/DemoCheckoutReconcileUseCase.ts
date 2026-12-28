import { DemoCheckoutException } from '../../domain/exceptions/DemoCheckoutException';
import {
  effectiveStatus,
  findAttempt,
  isStalePending,
  markOrderPaid,
  withAttemptResult,
  type DemoCheckoutAttempt,
  type DemoCheckoutEntry,
  type DemoCheckoutFenceSnapshot,
  type DemoCheckoutFoundPayment,
  type DemoCheckoutPayment,
  type DemoCheckoutProviderPort,
  type DemoCheckoutStorePort,
} from '../../domain/ports/DemoCheckoutPorts';
import type { LoggerPort } from '../../domain/ports/LoggerPort';
import type { OrderRepositoryPort } from '../../domain/ports/OrderRepositoryPort';
import type { TransactionContext, UnitOfWorkPort } from '../../domain/ports/UnitOfWorkPort';

/** Bound for all the lookups of one request, whatever the journal length. */
const SEARCH_BUDGET_MS = 10_000;
const SEARCH_CONCURRENCY = 4;

/** Null marks a lookup that failed or did not answer in time. */
type Lookup = readonly DemoCheckoutFoundPayment[] | null;

interface Search {
  before: DemoCheckoutPayment;
  startedAt: number;
  found: Map<number, Lookup>;
}

// An attempt without a preference window never reached the provider.
const wasSubmitted = (entry: DemoCheckoutAttempt): boolean =>
  !!(entry.preferenceExpiresAt || entry.preferenceId || entry.paymentId || entry.redirectUrl);

const submittedAttempts = (payment: DemoCheckoutPayment): number[] => {
  const numbers = new Set([...(payment.attempts ?? []).map((a) => a.attempt), payment.attempt]);
  return [...numbers]
    .sort((a, b) => a - b)
    .filter((attempt) => wasSubmitted(findAttempt(payment, attempt)!));
};

/** Approved beats pending beats rejected. */
const strongest = (found: Lookup): DemoCheckoutFoundPayment | undefined =>
  (['approved', 'pending', 'rejected'] as const)
    .map((status) => found?.find((payment) => payment.status === status))
    .find(Boolean);

/**
 * The entry to write for the results of one attempt, if any. An entry that changed
 * during the lookup may only be upgraded.
 */
function resolveAttempt(
  now: DemoCheckoutAttempt,
  before: DemoCheckoutAttempt,
  found: readonly DemoCheckoutFoundPayment[],
): DemoCheckoutFoundPayment | null {
  const best = strongest(found.filter((item) => !isStalePending(now, item.status, item.reference)));
  if (!best || now.status === 'approved') return null;
  if (best.status === 'approved') return best;
  const changed = now.status !== before.status || now.paymentId !== before.paymentId;
  if (best.status === 'pending') {
    return now.status === 'rejected' || (!changed && now.paymentId !== best.reference)
      ? best
      : null;
  }
  if (now.status !== 'pending' || changed) return null;
  // A rejection must account for the pending payment already known, and keeps its id
  // so that a late pending report of it stays recognisable.
  return now.paymentId ? (found.find((item) => item.reference === now.paymentId) ?? null) : best;
}

// Only a complete search, made after the window closed, proves nothing was paid.
function expiredUnpaid(payment: DemoCheckoutPayment, search: Search): boolean {
  const { before, startedAt, found } = search;
  const { preferenceExpiresAt, status, paymentId } = findAttempt(payment, payment.attempt)!;
  return (
    payment.attempt === before.attempt &&
    status === 'pending' &&
    !paymentId &&
    preferenceExpiresAt !== null &&
    Date.parse(preferenceExpiresAt) <= startedAt &&
    found.get(payment.attempt)?.length === 0 &&
    [...found.values()].every((result) => result !== null)
  );
}

function applyResults(payment: DemoCheckoutPayment, search: Search): DemoCheckoutPayment {
  let next = payment;
  for (const [attempt, found] of search.found) {
    const now = findAttempt(next, attempt);
    const before = findAttempt(search.before, attempt)!;
    const result = now && found && resolveAttempt(now, before, found);
    if (!result) continue;
    next = withAttemptResult(next, attempt, {
      status: result.status,
      paymentId: result.reference,
    });
  }
  return expiredUnpaid(next, search)
    ? withAttemptResult(next, next.attempt, { status: 'rejected', paymentId: null })
    : next;
}

/**
 * Settles a hosted payment from the provider's records. It never issues a
 * preference and never holds a lock while asking the provider.
 */
export class DemoCheckoutReconcileUseCase {
  constructor(
    private readonly lease: { slotId: string; leaseId: string },
    private readonly store: DemoCheckoutStorePort,
    private readonly uow: UnitOfWorkPort,
    private readonly orders: Pick<OrderRepositoryPort, 'transitionStatus'>,
    private readonly provider: DemoCheckoutProviderPort,
    private readonly logger: LoggerPort,
  ) {}

  async execute(
    userId: number,
    orderId: number,
    fence: DemoCheckoutFenceSnapshot,
    stillLeased: () => Promise<boolean>,
  ): Promise<void> {
    const before = await this.fenced(fence, async (tx) => {
      const entry = await this.store.lock(orderId, tx);
      if (!entry || entry.userId !== userId) throw new DemoCheckoutException('PAYMENT_NOT_FOUND');
      return this.isOpen(entry) ? entry.payment : null;
    });
    if (!before) return;
    const attempts = submittedAttempts(before);
    if (attempts.length === 0) return;
    if (!this.provider.isEnabled() || !this.provider.searchPayments) {
      throw new DemoCheckoutException('PROVIDER_UNAVAILABLE');
    }
    const startedAt = Date.now();
    const found = await this.search(before, attempts);
    // Expiry does not move the fence, so the lease is checked again as well.
    if (!(await stillLeased())) throw new DemoCheckoutException('SANDBOX_RESET');
    await this.save(orderId, fence, { before, startedAt, found }, stillLeased);
  }

  private save(
    orderId: number,
    fence: DemoCheckoutFenceSnapshot,
    search: Search,
    stillLeased: () => Promise<boolean>,
  ): Promise<void> {
    return this.fenced(fence, async (tx) => {
      const entry = await this.store.lock(orderId, tx);
      if (!(await stillLeased())) throw new DemoCheckoutException('SANDBOX_RESET');
      if (!entry || !this.isOpen(entry)) return;
      const next = applyResults(entry.payment, search);
      if (next === entry.payment) return;
      await this.store.save(next, tx);
      const approved = next.status === 'approved' || next.attempts?.some(isApproved);
      if (approved) await markOrderPaid(this.orders, orderId, tx);
    });
  }

  // Paid and cancelled orders are final; other leases are never touched.
  private isOpen(entry: DemoCheckoutEntry): boolean {
    const status = effectiveStatus(entry);
    return (
      entry.payment.method === 'mercadopago' &&
      entry.payment.leaseId === this.lease.leaseId &&
      status !== 'approved' &&
      status !== 'cancelled'
    );
  }

  private async search(
    payment: DemoCheckoutPayment,
    attempts: number[],
  ): Promise<Map<number, Lookup>> {
    const found = new Map<number, Lookup>(attempts.map((attempt) => [attempt, null]));
    const queue = [...attempts];
    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        expired = true;
        resolve();
      }, SEARCH_BUDGET_MS);
    });
    const worker = async (): Promise<void> => {
      for (let attempt = queue.shift(); attempt && !expired; attempt = queue.shift()) {
        const result = await this.lookup(payment, attempt);
        if (!expired) found.set(attempt, result);
      }
    };
    const workers = Array.from({ length: SEARCH_CONCURRENCY }, worker);
    await Promise.race([Promise.all(workers), deadline]);
    clearTimeout(timer);
    if (expired) {
      this.logger.warn(
        {
          event: 'demo_checkout_lookup_deadline',
          orderId: payment.orderId,
          attempts: attempts.filter((attempt) => found.get(attempt) === null),
          code: 'PROVIDER_LOOKUP_DEADLINE',
        },
        'Demo checkout provider lookup deadline reached',
      );
    }
    return found;
  }

  private async lookup(payment: DemoCheckoutPayment, attempt: number): Promise<Lookup> {
    const { orderId, total: amount } = payment;
    try {
      return await this.provider.searchPayments!({ ...this.lease, orderId, attempt, amount });
    } catch {
      // Provider errors may carry payloads or credentials: only a fixed code is logged.
      this.logger.warn(
        {
          event: 'demo_checkout_lookup_failed',
          orderId,
          attempt,
          code: 'PROVIDER_LOOKUP_FAILED',
        },
        'Demo checkout provider lookup failed',
      );
      return null;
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
}

function isApproved(entry: DemoCheckoutAttempt): boolean {
  return entry.status === 'approved';
}
