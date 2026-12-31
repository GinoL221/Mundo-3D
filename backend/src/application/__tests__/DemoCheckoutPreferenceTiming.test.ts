import { OrderStatus } from '../../domain/entities/Order';
import {
  currentAttempt,
  type DemoCheckoutEntry,
  type DemoCheckoutStorePort,
} from '../../domain/ports/DemoCheckoutPorts';
import type { TransactionContext, UnitOfWorkPort } from '../../domain/ports/UnitOfWorkPort';
import { DemoCheckoutPreferenceUseCase } from '../use-cases/DemoCheckoutPreferenceUseCase';

const start = Date.parse('2026-01-01T00:00:00.000Z');
const fence = { generation: 1, resetAttemptId: null };

function fixture(
  options: { reserveDelay?: number; lockDelay?: number; saveDelay?: number; idleMs?: number } = {},
) {
  let entry: DemoCheckoutEntry = {
    userId: 1,
    orderStatus: OrderStatus.AWAITING_PAYMENT,
    payment: {
      orderId: 1,
      leaseId: 'lease',
      delivery: 'pickup',
      address: null,
      method: 'mercadopago',
      status: 'pending',
      shipping: 0,
      total: 100,
      attempt: 1,
      retryKeys: [],
      reference: null,
      redirectUrl: null,
    },
  };
  let locks = 0;
  let saves = 0;
  let reserved: Date | undefined;
  const store: DemoCheckoutStorePort = {
    captureFence: jest.fn(),
    assertFence: jest.fn().mockResolvedValue(undefined),
    findResults: jest.fn(),
    find: jest.fn(),
    create: jest.fn(),
    addShippingLine: jest.fn(),
    lock: jest.fn(async () => {
      locks += 1;
      if (locks === 2 && options.lockDelay) jest.setSystemTime(start + options.lockDelay);
      return entry;
    }),
    save: jest.fn(async (payment) => {
      entry = { ...entry, payment };
      saves += 1;
      if (saves === 2 && options.saveDelay) jest.setSystemTime(start + options.saveDelay);
    }),
  };
  const uow: UnitOfWorkPort = {
    runInTransaction: async (work) => work({} as TransactionContext),
  };
  const reserve = jest.fn(async (_leaseId: string, deadline: Date) => {
    reserved ??= deadline;
    if (options.reserveDelay) jest.setSystemTime(start + options.reserveDelay);
    return reserved;
  });
  const createCheckout = jest
    .fn()
    .mockResolvedValue({ reference: 'pref', redirectUrl: 'https://example.test' });
  const useCase = new DemoCheckoutPreferenceUseCase(
    { slotId: 'slot', leaseId: 'lease' },
    store,
    uow,
    { isEnabled: () => true, createCheckout },
    {
      grace: { reserve },
      idle: { extendCheckoutIdle: async () => new Date(start + (options.idleMs ?? 600_000)) },
    },
    { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  );
  return { useCase, createCheckout, reserve, entry: () => entry };
}

describe('DemoCheckoutPreferenceTiming', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(start);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('S3 issues a fresh claim after waiting for grace without extending the reserved deadline', async () => {
    const f = fixture({ reserveDelay: 31_000 });
    await f.useCase.execute(1, fence);
    expect(f.createCheckout).toHaveBeenCalledTimes(1);
    expect(f.reserve.mock.calls[0][1]).toEqual(new Date(start + 600_000));
  });

  it('S3 rejects a claim that expires while waiting for the order lock and allows recovery', async () => {
    const f = fixture({ lockDelay: 30_000 });
    await f.useCase.execute(1, fence);
    expect(f.createCheckout).not.toHaveBeenCalled();
    expect(currentAttempt(f.entry().payment).preferenceExpiresAt).toBeNull();
    await f.useCase.execute(1, fence);
    expect(f.createCheckout).toHaveBeenCalledTimes(1);
    expect(f.reserve).toHaveBeenCalledTimes(2);
    expect(f.createCheckout.mock.calls[0][0].expiresAt).toBe(
      new Date(start + 600_000).toISOString(),
    );
  });

  it('S7 does not store or submit a window that expires while waiting for the order lock', async () => {
    const f = fixture({ lockDelay: 10_000, idleMs: 10_000 });
    await f.useCase.execute(1, fence);
    expect(f.createCheckout).not.toHaveBeenCalled();
    expect(currentAttempt(f.entry().payment).preferenceExpiresAt).toBeNull();
  });

  it('S3 does not dispatch after the claim expires during the window save', async () => {
    const f = fixture({ saveDelay: 30_000 });
    await f.useCase.execute(1, fence);
    expect(f.createCheckout).not.toHaveBeenCalled();
    await f.useCase.execute(1, fence);
    expect(f.createCheckout).not.toHaveBeenCalled();
  });

  it('S3 submits once and uses the time after acquiring the order lock', async () => {
    const f = fixture({ lockDelay: 5_000 });
    await f.useCase.execute(1, fence);
    await f.useCase.execute(1, fence);
    expect(f.createCheckout).toHaveBeenCalledTimes(1);
    expect(f.createCheckout.mock.calls[0][0].startsAt).toBe(new Date(start + 5_000).toISOString());
  });

  it('S3 S7 does not dispatch after the stored window expires and never resubmits it', async () => {
    const f = fixture({ saveDelay: 10_000, idleMs: 10_000 });
    await f.useCase.execute(1, fence);
    expect(f.createCheckout).not.toHaveBeenCalled();
    await f.useCase.execute(1, fence);
    expect(f.createCheckout).not.toHaveBeenCalled();
  });
});
