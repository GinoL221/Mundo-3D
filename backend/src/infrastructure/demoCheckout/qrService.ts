import { OrderStatus } from '../../domain/entities/Order';
import { DemoCheckoutException } from '../../domain/exceptions/DemoCheckoutException';
import {
  effectiveStatus,
  markOrderPaid,
  withAttemptResult,
} from '../../domain/ports/DemoCheckoutPorts';
import type { DemoSandboxSlotQueryPort } from '../../domain/ports/DemoSandboxSlotRepositoryPort';
import type { DemoSandboxRuntimeHandle } from '../maintenance/demoSandboxRuntime';
import { createDemoCheckout } from './composition';
import { isLeaseActive } from './settle';
import { issueQrToken, readQrToken, type QrClaim } from './qrToken';

export class QrError extends Error {
  constructor(readonly status: number) {
    super('QR request failed');
  }
}

async function leaseExpiry(
  runtime: DemoSandboxRuntimeHandle,
  slotId: string,
  leaseId: string,
): Promise<number> {
  const slots = runtime.slotRepository as typeof runtime.slotRepository & DemoSandboxSlotQueryPort;
  const slot = (await slots.listSlotsByStatus(['leased'])).find(
    (s) => s.id === slotId && s.leaseId === leaseId,
  );
  return Math.min(slot?.idleExpiresAt?.getTime() ?? 0, slot?.absoluteExpiresAt?.getTime() ?? 0);
}

export async function issueQr(
  runtime: DemoSandboxRuntimeHandle,
  lease: { slotId: string; leaseId: string },
  userId: number,
  orderId: number,
) {
  const { store } = createDemoCheckout(runtime, lease);
  const uow = runtime.repositories.getUnitOfWork(lease.slotId);
  const fence = await store.captureFence();
  return uow.runInTransaction(async (tx) => {
    await store.assertFence(fence, tx);
    const entry = await store.lock(orderId, tx);
    const expiry = Math.min(
      Date.now() + 300_000,
      await leaseExpiry(runtime, lease.slotId, lease.leaseId),
    );
    if (expiry <= Date.now()) throw new QrError(409);
    if (!entry || entry.userId !== userId) throw new QrError(404);
    if (
      entry.payment.leaseId !== lease.leaseId ||
      entry.payment.method !== 'qr' ||
      entry.payment.status !== 'pending' ||
      effectiveStatus(entry) !== 'pending' ||
      entry.orderStatus !== OrderStatus.AWAITING_PAYMENT
    )
      throw new QrError(409);
    const claim: QrClaim = {
      slotId: lease.slotId,
      leaseId: lease.leaseId,
      fence,
      orderId,
      attempt: entry.payment.attempt,
      expiresAt: expiry,
    };
    return {
      token: issueQrToken(claim, runtime.jwtSecret),
      expiresAt: new Date(expiry).toISOString(),
      serverNow: new Date(Date.now()).toISOString(),
    };
  });
}

export async function accessQr(
  runtime: DemoSandboxRuntimeHandle,
  token: string,
  outcome?: 'approved' | 'rejected',
) {
  const claim = readQrToken(token, runtime.jwtSecret);
  if (!claim) throw new QrError(400);
  const { slotId, leaseId, fence, orderId, attempt, expiresAt } = claim;
  if (expiresAt <= Date.now() || !(await isLeaseActive(runtime, slotId, leaseId)))
    throw new QrError(409);
  const { store } = createDemoCheckout(runtime, { slotId, leaseId });
  const uow = runtime.repositories.getUnitOfWork(slotId);
  const orders = runtime.repositories.getOrderRepository(slotId);
  try {
    return await uow.runInTransaction(async (tx) => {
      await store.assertFence(fence, tx);
      const entry = await store.lock(orderId, tx);
      const active = await isLeaseActive(runtime, slotId, leaseId);
      if (!active || expiresAt <= Date.now()) throw new QrError(409);
      if (
        !entry ||
        entry.payment.leaseId !== leaseId ||
        entry.payment.method !== 'qr' ||
        entry.payment.attempt !== attempt ||
        entry.payment.status !== 'pending' ||
        effectiveStatus(entry) !== 'pending' ||
        entry.orderStatus !== OrderStatus.AWAITING_PAYMENT
      )
        throw new QrError(409);
      if (!outcome)
        return {
          orderId,
          amount: entry.payment.total.toFixed(2),
          expiresAt: new Date(expiresAt).toISOString(),
          serverNow: new Date(Date.now()).toISOString(),
        };
      await store.save(
        withAttemptResult(entry.payment, attempt, { status: outcome, paymentId: null }),
        tx,
      );
      if (outcome === 'approved') await markOrderPaid(orders, orderId, tx);
      return { status: outcome };
    });
  } catch (error) {
    if (error instanceof DemoCheckoutException && error.code === 'SANDBOX_RESET')
      throw new QrError(409);
    throw error;
  }
}
