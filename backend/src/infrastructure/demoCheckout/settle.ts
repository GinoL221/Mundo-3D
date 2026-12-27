import type {
  DemoCheckoutSettlement,
  DemoCheckoutSettlementResult,
} from '../../application/use-cases/DemoCheckoutUseCase';
import { DemoCheckoutException } from '../../domain/exceptions/DemoCheckoutException';
import type { DemoSandboxSlotQueryPort } from '../../domain/ports/DemoSandboxSlotRepositoryPort';
import * as rtMod from '../maintenance/demoSandboxRuntime';
import { createDemoCheckout } from './composition';

export type DemoCheckoutProviderEvent = DemoCheckoutSettlement & {
  slotId: string;
  leaseId: string;
};

// Read-only on purpose: a provider notification must not extend the buyer's idle lease.
export async function isLeaseActive(
  runtime: rtMod.DemoSandboxRuntimeHandle,
  slotId: string,
  leaseId: string,
): Promise<boolean> {
  // The runtime handle's type omits the query port its repository implements.
  const slots = runtime.slotRepository as typeof runtime.slotRepository & DemoSandboxSlotQueryPort;
  const leased = await slots.listSlotsByStatus(['leased']);
  const now = Date.now();
  return leased.some(
    (slot) =>
      slot.id === slotId &&
      slot.leaseId === leaseId &&
      (slot.idleExpiresAt?.getTime() ?? 0) > now &&
      (slot.absoluteExpiresAt?.getTime() ?? 0) > now,
  );
}

/**
 * Seam for the provider adapter. The caller authenticates the notification and
 * takes every field from provider data, never from the browser. Resolves 'stale'
 * for expired leases, reset slots and unjournaled attempts; a superseded attempt
 * that is still journaled is settled. Infrastructure errors reject so the
 * notification can be redelivered.
 */
export async function settleDemoCheckoutPayment(
  event: DemoCheckoutProviderEvent,
): Promise<DemoCheckoutSettlementResult> {
  const runtime = rtMod.getActiveDemoSandboxRuntime();
  const { slotId, leaseId } = event;
  if (!runtime || !(await isLeaseActive(runtime, slotId, leaseId))) return 'stale';
  const { store, useCase } = createDemoCheckout(runtime, { slotId, leaseId });
  try {
    // Capture before re-checking the lease, so a reset between the two is detected.
    const fence = await store.captureFence();
    if (!(await isLeaseActive(runtime, slotId, leaseId))) return 'stale';
    return await useCase.settle(event, fence, () => isLeaseActive(runtime, slotId, leaseId));
  } catch (error) {
    if (error instanceof DemoCheckoutException && error.code === 'SANDBOX_RESET') return 'stale';
    throw error;
  }
}
