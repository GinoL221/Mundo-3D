import {
  currentAttempt,
  DemoCheckoutProviderRejection,
  effectiveStatus,
  hasEarlierPending,
  isCurrentHostedAttempt,
  withCurrentAttempt,
  type DemoCheckoutEntry,
  type DemoCheckoutFenceSnapshot,
  type DemoCheckoutGracePort,
  type DemoCheckoutPayment,
  type DemoCheckoutPreferencePort,
  type DemoCheckoutProviderPort,
  type DemoCheckoutStorePort,
} from '../../domain/ports/DemoCheckoutPorts';
import type { DemoSandboxCheckoutIdlePort } from '../../domain/ports/DemoSandboxSlotRepositoryPort';
import type { LoggerPort } from '../../domain/ports/LoggerPort';
import type { TransactionContext, UnitOfWorkPort } from '../../domain/ports/UnitOfWorkPort';

const GRACE_MS = 10 * 60_000;
const CLAIM_MS = 30_000;

export interface DemoCheckoutHostedSession {
  grace: DemoCheckoutGracePort;
  idle: DemoSandboxCheckoutIdlePort;
}

interface Claim {
  orderId: number;
  attempt: number;
  amount: number;
  token: string;
  deadline: Date;
  expiresAt: number;
}

/**
 * Issues the hosted preference of the current attempt at most once. Runs after the
 * order commits and never holds a lock across the idle extension or the provider:
 * each write re-checks the fence and the claim.
 *
 * A stored preference window marks the attempt as submitted. Without a preference
 * id it is ambiguous and stays pending for reconciliation.
 */
export class DemoCheckoutPreferenceUseCase implements DemoCheckoutPreferencePort {
  constructor(
    private readonly lease: { slotId: string; leaseId: string },
    private readonly store: DemoCheckoutStorePort,
    private readonly uow: UnitOfWorkPort,
    private readonly provider: DemoCheckoutProviderPort,
    private readonly session: DemoCheckoutHostedSession,
    private readonly logger: LoggerPort,
  ) {}

  async execute(orderId: number, fence: DemoCheckoutFenceSnapshot): Promise<void> {
    if (!this.provider.isEnabled()) return;
    const claim = await this.claim(orderId, fence);
    if (!claim) return;
    const window = await this.openWindow(claim, fence);
    if (!window) return;
    const change = await this.submit(orderId, claim, window);
    if (change) await this.update(claim, fence, change);
  }

  // Only the provider call is guarded: a reset or storage failure must surface.
  private async submit(
    orderId: number,
    claim: Claim,
    window: { startsAt: string; expiresAt: string },
  ): Promise<((payment: DemoCheckoutPayment) => DemoCheckoutPayment) | null> {
    const now = Date.now();
    if (now >= claim.expiresAt || now >= Date.parse(window.expiresAt)) return null;
    const released = { claimToken: null, claimExpiresAt: null };
    try {
      const { reference, redirectUrl } = await this.provider.createCheckout({
        ...this.lease,
        orderId,
        attempt: claim.attempt,
        amount: claim.amount,
        currency: 'ARS',
        ...window,
      });
      return (payment) =>
        withCurrentAttempt(
          { ...payment, reference, redirectUrl },
          { ...released, preferenceId: reference, redirectUrl },
        );
    } catch (error) {
      const rejected = error instanceof DemoCheckoutProviderRejection;
      // The thrown value may carry payloads or credentials: only a fixed code is logged.
      this.logger.warn(
        {
          event: `demo_checkout_initiate_${rejected ? 'failed' : 'ambiguous'}`,
          orderId,
          attempt: claim.attempt,
          code: `PROVIDER_INITIATION_${rejected ? 'REJECTED' : 'AMBIGUOUS'}`,
        },
        'Demo checkout provider initiation failed',
      );
      if (!rejected) return null;
      return (payment) =>
        withCurrentAttempt({ ...payment, status: 'rejected' }, { ...released, status: 'rejected' });
    }
  }

  private claim(orderId: number, fence: DemoCheckoutFenceSnapshot): Promise<Claim | null> {
    return this.fenced(fence, async (tx) => {
      const entry = await this.store.lock(orderId, tx);
      if (!entry || !this.awaitsRedirect(entry)) return null;
      const { payment } = entry;
      const { preferenceExpiresAt, claimExpiresAt } = currentAttempt(payment);
      const now = Date.now();
      if (preferenceExpiresAt || (claimExpiresAt && Date.parse(claimExpiresAt) > now)) return null;
      const token = crypto.randomUUID();
      const deadline = await this.session.grace.reserve(
        this.lease.leaseId,
        new Date(now + GRACE_MS),
        tx,
      );
      const expiresAt = Date.now() + CLAIM_MS;
      await this.store.save(
        withCurrentAttempt(payment, {
          claimToken: token,
          claimExpiresAt: new Date(expiresAt).toISOString(),
        }),
        tx,
      );
      return {
        orderId,
        attempt: payment.attempt,
        amount: payment.total,
        token,
        deadline,
        expiresAt,
      };
    });
  }

  // Extending to the stored deadline never grants more time: once it has passed,
  // the call only reports the idle time the lease still has.
  private async openWindow(
    claim: Claim,
    fence: DemoCheckoutFenceSnapshot,
  ): Promise<{ startsAt: string; expiresAt: string } | null> {
    const { slotId, leaseId } = this.lease;
    const idle = await this.session.idle.extendCheckoutIdle(slotId, leaseId, claim.deadline);
    const now = new Date();
    if (!idle || idle.getTime() <= now.getTime()) {
      const { orderId, attempt } = claim;
      this.logger.warn(
        {
          event: 'demo_checkout_idle_extension_skipped',
          orderId,
          attempt,
          code: 'CHECKOUT_IDLE_UNAVAILABLE',
        },
        'Demo checkout idle extension skipped',
      );
      return null;
    }
    let window: { startsAt: string; expiresAt: string } | null = null;
    const stored = await this.update(claim, fence, (payment) => {
      // Both deadlines must still be live after acquiring the order lock.
      const lockedNow = Date.now();
      const { claimExpiresAt } = currentAttempt(payment);
      if (
        !claimExpiresAt ||
        Date.parse(claimExpiresAt) <= lockedNow ||
        idle.getTime() <= lockedNow
      ) {
        return null;
      }
      window = { startsAt: new Date(lockedNow).toISOString(), expiresAt: idle.toISOString() };
      return withCurrentAttempt(payment, {
        preferenceStartsAt: window.startsAt,
        preferenceExpiresAt: window.expiresAt,
      });
    });
    return stored ? window : null;
  }

  private update(
    claim: Claim,
    fence: DemoCheckoutFenceSnapshot,
    change: (payment: DemoCheckoutPayment) => DemoCheckoutPayment | null,
  ): Promise<boolean> {
    return this.fenced(fence, async (tx) => {
      const entry = await this.store.lock(claim.orderId, tx);
      if (
        !entry ||
        !this.awaitsRedirect(entry) ||
        entry.payment.attempt !== claim.attempt ||
        currentAttempt(entry.payment).claimToken !== claim.token
      ) {
        return false;
      }
      const next = change(entry.payment);
      if (next) await this.store.save(next, tx);
      return next !== null;
    });
  }

  private awaitsRedirect(entry: DemoCheckoutEntry): boolean {
    return (
      isCurrentHostedAttempt(entry.payment, this.lease.leaseId, entry.payment.attempt) &&
      effectiveStatus(entry) === 'pending' &&
      entry.payment.status === 'pending' &&
      !hasEarlierPending(entry.payment) &&
      !entry.payment.redirectUrl
    );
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
