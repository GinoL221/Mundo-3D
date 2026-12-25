import type { DemoSandboxSlotSnapshot } from '../../../domain/entities/DemoSandboxSlot';
import { startDemoSandboxScheduler } from '../demoSandboxScheduler';

function slotSnapshot(
  overrides: Partial<DemoSandboxSlotSnapshot> & Pick<DemoSandboxSlotSnapshot, 'id' | 'status'>,
): DemoSandboxSlotSnapshot {
  return {
    generation: 1,
    leaseId: 'lease-1',
    allocatedAt: new Date('2026-11-23T00:00:00.000Z'),
    lastActivityAt: new Date('2026-11-23T00:00:00.000Z'),
    idleExpiresAt: new Date('2026-11-23T00:30:00.000Z'),
    absoluteExpiresAt: new Date('2026-11-23T01:00:00.000Z'),
    lastResetVerifiedAt: null,
    resetAttemptId: null,
    quarantineReason: null,
    ...overrides,
  };
}

function makeLogger() {
  return { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

describe('demoSandboxScheduler', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('expires due leases, resets draining slots, and leaves resetting slots untouched by default on boot', async () => {
    const logger = makeLogger();
    const expireDueLeases = jest.fn().mockResolvedValue([]);
    const listPendingSlots = jest.fn().mockResolvedValue([
      slotSnapshot({ id: 'slot-1', status: 'draining', leaseId: 'lease-1' }),
      slotSnapshot({
        id: 'slot-2',
        status: 'resetting',
        leaseId: 'lease-2',
        resetAttemptId: 'attempt-2',
      }),
    ]);
    const resetSlot = jest.fn().mockResolvedValue('available');
    const recoverInterruptedSlot = jest.fn().mockResolvedValue('available');

    const scheduler = startDemoSandboxScheduler({
      expireDueLeases,
      listPendingSlots,
      resetSlot,
      recoverInterruptedSlot,
      recoverInterruptedOnBoot: false,
      logger,
      intervalMs: 60_000,
    });
    await scheduler.ready;
    scheduler.stop();

    expect(expireDueLeases).toHaveBeenCalledTimes(1);
    expect(resetSlot).toHaveBeenCalledWith('slot-1', 'lease-1');
    expect(recoverInterruptedSlot).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ slotId: 'slot-2', resetAttemptId: 'attempt-2' }),
      expect.stringContaining('DEMO_SANDBOX_RECOVER_ON_BOOT'),
    );
  });

  it('recovers interrupted resetting slots only on boot when recoverInterruptedOnBoot=true', async () => {
    const logger = makeLogger();
    const resettingSlot = slotSnapshot({
      id: 'slot-2',
      status: 'resetting',
      leaseId: 'lease-2',
      resetAttemptId: 'attempt-2',
    });
    const listPendingSlots = jest.fn().mockResolvedValue([resettingSlot]);
    const recoverInterruptedSlot = jest.fn().mockResolvedValue('available');

    const scheduler = startDemoSandboxScheduler({
      expireDueLeases: jest.fn().mockResolvedValue([]),
      listPendingSlots,
      resetSlot: jest.fn().mockResolvedValue('available'),
      recoverInterruptedSlot,
      recoverInterruptedOnBoot: true,
      logger,
      intervalMs: 1_000,
    });
    await scheduler.ready;
    expect(recoverInterruptedSlot).toHaveBeenCalledTimes(1);
    expect(recoverInterruptedSlot).toHaveBeenCalledWith('slot-2', 'lease-2', 'attempt-2', true);

    await jest.advanceTimersByTimeAsync(1_000);
    scheduler.stop();
    expect(recoverInterruptedSlot).toHaveBeenCalledTimes(1);
  });

  it('prevents overlapping sweeps and isolates per-slot reset failures', async () => {
    const logger = makeLogger();
    let releaseFirstReset!: () => void;
    const firstResetPromise = new Promise<'available'>((resolve) => {
      releaseFirstReset = () => resolve('available');
    });
    const expireDueLeases = jest.fn().mockResolvedValue([]);
    const listPendingSlots = jest
      .fn()
      .mockResolvedValue([
        slotSnapshot({ id: 'slot-1', status: 'draining', leaseId: 'lease-1' }),
        slotSnapshot({ id: 'slot-2', status: 'draining', leaseId: 'lease-2' }),
      ]);
    const resetSlot = jest
      .fn()
      .mockReturnValueOnce(firstResetPromise)
      .mockRejectedValueOnce(new Error('slot-2-boom'));

    const scheduler = startDemoSandboxScheduler({
      expireDueLeases,
      listPendingSlots,
      resetSlot,
      recoverInterruptedSlot: jest.fn(),
      recoverInterruptedOnBoot: false,
      logger,
      intervalMs: 500,
    });

    await jest.advanceTimersByTimeAsync(1_000);
    expect(expireDueLeases).toHaveBeenCalledTimes(1);

    releaseFirstReset();
    await scheduler.ready;
    scheduler.stop();

    expect(resetSlot).toHaveBeenNthCalledWith(1, 'slot-1', 'lease-1');
    expect(resetSlot).toHaveBeenNthCalledWith(2, 'slot-2', 'lease-2');
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ slotId: 'slot-2' }),
      expect.stringContaining('reset'),
    );
  });
});

describe('demoSandboxScheduler quarantine recovery', () => {
  const MINUTE = 60_000;
  const start = new Date('2026-11-23T12:00:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(start);
  });
  afterEach(() => jest.useRealTimers());

  function harness(ids: string[] = ['slot-1'], quarantineReason = 'reset_failed') {
    const logger = makeLogger();
    const slots = new Map(
      ids.map((id) => [
        id,
        slotSnapshot({ id, status: 'quarantined', leaseId: null, quarantineReason }),
      ]),
    );
    const errors = new Map<string, unknown>();
    const attempts: Array<{ id: string; minute: number }> = [];
    const failing = new Set(ids);
    const set = (id: string, patch: Partial<DemoSandboxSlotSnapshot>) =>
      slots.set(id, { ...slots.get(id)!, ...patch });
    const requeue = jest.fn(async (id: string) => {
      set(id, { status: 'draining', leaseId: 'retry', quarantineReason: null });
      return slots.get(id)!;
    });
    const resetSlot = jest.fn(async (id: string) => {
      attempts.push({ id, minute: (Date.now() - start.getTime()) / MINUTE });
      if (failing.has(id)) {
        errors.set(id, new Error('seed failed'));
        set(id, { status: 'quarantined', leaseId: null, quarantineReason: 'reset_failed' });
        return 'quarantined' as const;
      }
      set(id, { status: 'available', leaseId: null });
      return 'available' as const;
    });
    const run = () =>
      startDemoSandboxScheduler({
        expireDueLeases: jest.fn().mockResolvedValue([]),
        listPendingSlots: async () => [...slots.values()].filter((s) => s.status === 'draining'),
        resetSlot,
        recoverInterruptedSlot: jest.fn(),
        recoverInterruptedOnBoot: false,
        takeResetError: (id) => errors.get(id),
        quarantineRecovery: { listSlots: async () => [...slots.values()], requeue },
        logger,
      });
    return { logger, attempts, failing, set, requeue, resetSlot, errors, run };
  }

  it('retries at boot, then doubles the wait from 1 minute up to 60 minutes', async () => {
    const { run, attempts, logger } = harness();
    const scheduler = run();
    await scheduler.ready;
    await jest.advanceTimersByTimeAsync(183 * MINUTE);
    scheduler.stop();

    expect(attempts.map((a) => a.minute)).toEqual([0, 1, 3, 7, 15, 31, 63, 123, 183]);
    expect(logger.warn).toHaveBeenCalledWith(
      { slotId: 'slot-1', quarantineReason: 'reset_failed' },
      'Demo sandbox slot is quarantined',
    );
    expect(logger.warn).toHaveBeenCalledWith(
      {
        slotId: 'slot-1',
        result: 'quarantined',
        err: { name: 'Error', message: 'seed failed' },
        retryInMs: MINUTE,
      },
      'Demo sandbox slot reset did not restore availability',
    );
  });

  it('clears the wait once the slot is available again', async () => {
    const { run, attempts, failing, set } = harness();
    const scheduler = run();
    await scheduler.ready;
    await jest.advanceTimersByTimeAsync(MINUTE);
    failing.clear();
    await jest.advanceTimersByTimeAsync(2 * MINUTE);
    failing.add('slot-1');
    set('slot-1', { status: 'draining', leaseId: 'lease-2' });
    await jest.advanceTimersByTimeAsync(2 * MINUTE);
    scheduler.stop();

    expect(attempts.map((a) => a.minute)).toEqual([0, 1, 3, 3.5, 4.5]);
  });

  it('logs an exhausted generation once and never retries it', async () => {
    const { run, requeue, logger } = harness(['slot-1'], 'generation_exhausted');
    const scheduler = run();
    await scheduler.ready;
    await jest.advanceTimersByTimeAsync(120 * MINUTE);
    scheduler.stop();

    expect(requeue).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      { slotId: 'slot-1', quarantineReason: 'generation_exhausted' },
      expect.stringContaining('never retried'),
    );
  });

  it('keeps recovering other slots when one requeue fails or loses its race', async () => {
    const { run, requeue, resetSlot } = harness(['slot-1', 'slot-2', 'slot-3']);
    requeue.mockRejectedValueOnce(new Error('lock wait')).mockResolvedValueOnce(null as never);
    const scheduler = run();
    await scheduler.ready;
    scheduler.stop();

    expect(resetSlot.mock.calls.map(([id]) => id)).toEqual(['slot-3']);
  });

  it('never logs connection settings or credentials carried by errors', async () => {
    const { run, errors, resetSlot, logger } = harness();
    resetSlot.mockImplementationOnce(async () => {
      errors.set(
        'slot-1',
        Object.assign(new Error("Access denied for user 'demo_u'@'10.1.2.3'"), {
          name: 'SequelizeAccessDeniedError',
          parent: { code: 'ER_ACCESS_DENIED_ERROR', password: 'hunter2' },
        }),
      );
      throw Object.assign(new Error("denied to user 'demo_u'@'db.internal' at 10.1.2.3:4000"), {
        sql: 'INSERT hunter2',
      });
    });
    const scheduler = run();
    await scheduler.ready;
    scheduler.stop();

    const logged = JSON.stringify([logger.warn.mock.calls, logger.error.mock.calls]);
    for (const secret of ['demo_u', '10.1.2.3', 'db.internal', 'hunter2']) {
      expect(logged).not.toContain(secret);
    }
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        slotId: 'slot-1',
        retryInMs: MINUTE,
        err: { name: 'SequelizeAccessDeniedError', code: 'ER_ACCESS_DENIED_ERROR' },
      }),
      expect.stringContaining('outcome could not be saved'),
    );
  });

  it.each([
    ['returns recovery_failed', async () => 'recovery_failed' as const],
    ['throws', () => Promise.reject(new Error('connect ETIMEDOUT'))],
  ])('recovers a slot left resetting by this process when the reset %s', async (_case, fail) => {
    const slot = slotSnapshot({ id: 'slot-1', status: 'draining' });
    const minutes: number[] = [];
    const recoverInterruptedSlot = jest.fn(async () => {
      minutes.push((Date.now() - start.getTime()) / MINUTE);
      if (minutes.length === 1) return 'recovery_failed' as const;
      slot.status = 'available';
      return 'available' as const;
    });
    const scheduler = startDemoSandboxScheduler({
      expireDueLeases: jest.fn().mockResolvedValue([]),
      listPendingSlots: async () => (slot.status === 'available' ? [] : [{ ...slot }]),
      resetSlot: jest.fn(async () => {
        Object.assign(slot, { status: 'resetting', resetAttemptId: 'attempt-1' });
        return fail();
      }),
      recoverInterruptedSlot,
      recoverInterruptedOnBoot: false,
      takeResetError: () => new Error('seed failed'),
      ownsResetAttempt: (attemptId) => attemptId === 'attempt-1',
      logger: makeLogger(),
    });
    await scheduler.ready;
    await jest.advanceTimersByTimeAsync(10 * MINUTE);
    scheduler.stop();

    expect(minutes).toEqual([1, 3]);
    expect(recoverInterruptedSlot).toHaveBeenCalledWith('slot-1', 'lease-1', 'attempt-1', true);
  });

  it.each([
    ["Table 'mundo_3d_slot_1.Category' doesn't exist", { parent: { code: 'ER_NO_SUCH_TABLE' } }],
    ["User 'm3d_slot_1' has exceeded the limit", { code: 'ER_USER_LIMIT_REACHED' }],
    ['lost db.internal', { name: 'SequelizeDatabaseError' }],
  ])('logs database errors without their message: %s', async (message, extra) => {
    const { run, errors, resetSlot, logger } = harness();
    resetSlot.mockImplementationOnce(async () => {
      errors.set('slot-1', Object.assign(new Error(message), extra));
      return 'quarantined' as const;
    });
    const scheduler = run();
    await scheduler.ready;
    scheduler.stop();

    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(message.slice(0, 12));
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.objectContaining({ name: expect.any(String) }) }),
      'Demo sandbox slot reset did not restore availability',
    );
  });

  it('waits longer after each failed requeue write', async () => {
    const { run, requeue } = harness();
    const minutes: number[] = [];
    requeue.mockImplementation(async () => {
      minutes.push((Date.now() - start.getTime()) / MINUTE);
      throw new Error('lock wait');
    });
    const scheduler = run();
    await scheduler.ready;
    await jest.advanceTimersByTimeAsync(10 * MINUTE);
    scheduler.stop();

    expect(minutes).toEqual([0, 1, 3, 7]);
  });

  it('waits longer after each failure to start recovering an abandoned reset', async () => {
    const minutes: number[] = [];
    const slot = slotSnapshot({ id: 'slot-1', status: 'resetting', resetAttemptId: 'mine' });
    const scheduler = startDemoSandboxScheduler({
      expireDueLeases: jest.fn().mockResolvedValue([]),
      listPendingSlots: async () => [slot],
      quarantineRecovery: { listSlots: async () => [slot], requeue: jest.fn() },
      resetSlot: jest.fn(),
      recoverInterruptedSlot: jest.fn(async () => {
        minutes.push((Date.now() - start.getTime()) / MINUTE);
        throw new Error('lock wait');
      }),
      recoverInterruptedOnBoot: false,
      ownsResetAttempt: () => true,
      logger: makeLogger(),
    });
    await scheduler.ready;
    await jest.advanceTimersByTimeAsync(10 * MINUTE);
    scheduler.stop();

    expect(minutes).toEqual([0, 1, 3, 7]);
  });

  it('never takes over the reset of another process, even after abandoning its own', async () => {
    const slot = slotSnapshot({ id: 'slot-1', status: 'draining' });
    const recoverInterruptedSlot = jest.fn();
    const scheduler = startDemoSandboxScheduler({
      expireDueLeases: jest.fn().mockResolvedValue([]),
      listPendingSlots: async () => [{ ...slot }],
      resetSlot: jest.fn(async () => {
        Object.assign(slot, { status: 'resetting', resetAttemptId: 'other-process' });
        return 'recovery_failed' as const;
      }),
      recoverInterruptedSlot,
      recoverInterruptedOnBoot: false,
      ownsResetAttempt: (attemptId) => attemptId === 'mine',
      logger: makeLogger(),
    });
    await scheduler.ready;
    await jest.advanceTimersByTimeAsync(120 * MINUTE);
    scheduler.stop();

    expect(recoverInterruptedSlot).not.toHaveBeenCalled();
  });

  it('leaves alone a resetting slot that this process did not abandon', async () => {
    const recoverInterruptedSlot = jest.fn();
    const scheduler = startDemoSandboxScheduler({
      expireDueLeases: jest.fn().mockResolvedValue([]),
      listPendingSlots: async () => [
        slotSnapshot({ id: 'slot-1', status: 'resetting', resetAttemptId: 'other' }),
      ],
      resetSlot: jest.fn(),
      recoverInterruptedSlot,
      recoverInterruptedOnBoot: false,
      logger: makeLogger(),
    });
    await scheduler.ready;
    await jest.advanceTimersByTimeAsync(120 * MINUTE);
    scheduler.stop();

    expect(recoverInterruptedSlot).not.toHaveBeenCalled();
  });
});
