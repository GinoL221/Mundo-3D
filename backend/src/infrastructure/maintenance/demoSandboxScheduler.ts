import type { DemoSandboxResetResult } from '../../application/use-cases/ResetDemoSandboxSlotUseCase';
import type { DemoSandboxSlotSnapshot } from '../../domain/entities/DemoSandboxSlot';

export interface DemoSandboxSchedulerLogger {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
  error(fields: Record<string, unknown>, message: string): void;
}

export interface DemoSandboxSchedulerDependencies {
  expireDueLeases: () => Promise<DemoSandboxSlotSnapshot[]>;
  listPendingSlots: () => Promise<DemoSandboxSlotSnapshot[]>;
  resetSlot: (slotId: string, leaseId: string) => Promise<DemoSandboxResetResult>;
  recoverInterruptedSlot: (
    slotId: string,
    leaseId: string,
    expectedResetAttemptId: string,
    operatorConfirmedWorkerStopped: boolean,
  ) => Promise<DemoSandboxResetResult>;
  recoverInterruptedOnBoot: boolean;
  /** Returns and forgets the error behind the slot's last failed reset. */
  takeResetError?: (slotId: string) => unknown;
  /**
   * Whether this process started the attempt. Resets run one at a time and are awaited, so a
   * row still `resetting` with such an attempt has no worker and is safe to recover.
   */
  ownsResetAttempt?: (resetAttemptId: string) => boolean;
  quarantineRecovery?: {
    listSlots: () => Promise<DemoSandboxSlotSnapshot[]>;
    requeue: (slotId: string) => Promise<DemoSandboxSlotSnapshot | null>;
  };
  logger: DemoSandboxSchedulerLogger;
  intervalMs?: number;
}

export interface DemoSandboxScheduler {
  ready: Promise<void>;
  stop(): void;
}

const DEFAULT_SWEEP_INTERVAL_MS = 30_000;
const FIRST_RETRY_DELAY_MS = 60_000;
const MAX_RETRY_DELAY_MS = 60 * FIRST_RETRY_DELAY_MS;
const STUCK_RESET_MESSAGE = 'Demo sandbox slot reset failed or its outcome could not be saved';

/**
 * Error fields that are safe to log. Driver and database messages can name hosts, users,
 * schemas, SQL and parameters, so only their name and code are kept.
 */
function describeError(err: unknown): { name: string; code?: string; message?: string } {
  if (!(err instanceof Error)) return { name: typeof err };
  const { code: ownCode, parent } = err as Error & { code?: string; parent?: { code?: string } };
  const code = ownCode ?? parent?.code;
  const fromDatabase =
    code !== undefined || parent !== undefined || 'sql' in err || err.name.startsWith('Sequelize');
  return { name: err.name, ...(code && { code }), ...(!fromDatabase && { message: err.message }) };
}

export function startDemoSandboxScheduler(
  deps: DemoSandboxSchedulerDependencies,
): DemoSandboxScheduler {
  const intervalMs = deps.intervalMs ?? DEFAULT_SWEEP_INTERVAL_MS;
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new Error('Demo sandbox sweep interval must be a finite positive number of milliseconds');
  }

  let stopped = false;
  let inFlight = false;
  const retries = new Map<string, { failures: number; retryAt: number }>();
  const reportedExhausted = new Set<string>();

  const recordFailure = (slotId: string): number => {
    const failures = (retries.get(slotId)?.failures ?? 0) + 1;
    const retryInMs = Math.min(FIRST_RETRY_DELAY_MS * 2 ** (failures - 1), MAX_RETRY_DELAY_MS);
    retries.set(slotId, { failures, retryAt: Date.now() + retryInMs });
    return retryInMs;
  };

  const reportUnrestored = (
    slotId: string,
    result: DemoSandboxResetResult,
    message: string,
  ): void => {
    const cause = deps.takeResetError?.(slotId);
    const fields = { slotId, result, ...(cause !== undefined && { err: describeError(cause) }) };
    if (result === 'quarantined') {
      deps.logger.warn({ ...fields, retryInMs: recordFailure(slotId) }, message);
    } else if (result === 'recovery_failed') {
      deps.logger.warn({ ...fields, retryInMs: recordFailure(slotId) }, STUCK_RESET_MESSAGE);
    } else {
      deps.logger.warn(fields, message);
    }
  };

  const reportThrown = (
    slotId: string,
    thrown: unknown,
    message: string,
    retryInMs: number | (() => number) | null,
  ): void => {
    const cause = deps.takeResetError?.(slotId);
    if (cause === undefined) {
      deps.logger.error(
        {
          err: describeError(thrown),
          slotId,
          retryInMs: typeof retryInMs === 'function' ? retryInMs() : retryInMs,
        },
        message,
      );
      return;
    }
    deps.logger.error(
      {
        err: describeError(cause),
        quarantineErr: describeError(thrown),
        slotId,
        retryInMs: recordFailure(slotId),
      },
      STUCK_RESET_MESSAGE,
    );
  };

  const requeueDueSlots = async (isBootPass: boolean): Promise<void> => {
    const recovery = deps.quarantineRecovery;
    if (!recovery) return;
    let slots: DemoSandboxSlotSnapshot[];
    try {
      slots = await recovery.listSlots();
    } catch (err) {
      deps.logger.error(
        { err: describeError(err) },
        'Failed to list demo sandbox slots for quarantine recovery',
      );
      return;
    }

    for (const { id: slotId, status, quarantineReason } of slots) {
      if (stopped) return;
      if (status !== 'quarantined') {
        // A `resetting` slot keeps its wait until its recovery succeeds.
        if (status === 'available' || status === 'leased') retries.delete(slotId);
        continue;
      }
      if (quarantineReason === 'generation_exhausted') {
        if (!reportedExhausted.has(slotId)) {
          reportedExhausted.add(slotId);
          deps.logger.error(
            { slotId, quarantineReason },
            'Demo sandbox slot is quarantined with an exhausted generation and is never retried',
          );
        }
        continue;
      }

      let retry = retries.get(slotId);
      if (!retry) {
        // Outside boot, being found quarantined already counts as the first failure.
        retry = isBootPass
          ? { failures: 0, retryAt: Date.now() }
          : { failures: 1, retryAt: Date.now() + FIRST_RETRY_DELAY_MS };
        retries.set(slotId, retry);
        deps.logger.warn({ slotId, quarantineReason }, 'Demo sandbox slot is quarantined');
      }
      if (Date.now() < retry.retryAt) continue;

      try {
        if (await recovery.requeue(slotId)) {
          deps.logger.info(
            { slotId, quarantineReason },
            'Requeued quarantined demo sandbox slot for a full reset',
          );
        }
      } catch (err) {
        deps.logger.error(
          { err: describeError(err), slotId, retryInMs: recordFailure(slotId) },
          'Failed to requeue quarantined demo sandbox slot',
        );
      }
    }
  };

  const processPendingSlots = async (isBootPass: boolean): Promise<void> => {
    const pending = await deps.listPendingSlots();
    for (const slot of pending) {
      if (stopped) return;
      if (slot.status === 'draining' && slot.leaseId) {
        try {
          const result = await deps.resetSlot(slot.id, slot.leaseId);
          if (result === 'available') {
            retries.delete(slot.id);
            deps.logger.info({ slotId: slot.id, result }, 'Demo sandbox slot reset completed');
          } else {
            reportUnrestored(
              slot.id,
              result,
              'Demo sandbox slot reset did not restore availability',
            );
          }
        } catch (err) {
          reportThrown(slot.id, err, 'Failed to reset draining demo sandbox slot', intervalMs);
        }
        continue;
      }

      const abandoned =
        slot.resetAttemptId !== null && deps.ownsResetAttempt?.(slot.resetAttemptId) === true;
      if (
        (isBootPass || abandoned) &&
        slot.status === 'resetting' &&
        slot.leaseId &&
        slot.resetAttemptId
      ) {
        if (abandoned) {
          if (Date.now() < (retries.get(slot.id)?.retryAt ?? 0)) continue;
        } else if (!deps.recoverInterruptedOnBoot) {
          deps.logger.warn(
            { slotId: slot.id, resetAttemptId: slot.resetAttemptId },
            'Interrupted demo sandbox slot left untouched; set DEMO_SANDBOX_RECOVER_ON_BOOT=true for single-instance startup recovery',
          );
          continue;
        }
        try {
          const result = await deps.recoverInterruptedSlot(
            slot.id,
            slot.leaseId,
            slot.resetAttemptId,
            true,
          );
          if (result === 'available') {
            retries.delete(slot.id);
            deps.logger.info(
              { slotId: slot.id, result },
              abandoned
                ? 'Demo sandbox slot reset completed'
                : 'Recovered interrupted demo sandbox slot on boot',
            );
          } else {
            reportUnrestored(
              slot.id,
              result,
              abandoned
                ? 'Demo sandbox slot reset did not restore availability'
                : 'Boot recovery for interrupted demo sandbox slot did not restore availability',
            );
          }
        } catch (err) {
          reportThrown(
            slot.id,
            err,
            'Failed to recover interrupted demo sandbox slot',
            abandoned ? () => recordFailure(slot.id) : null,
          );
        }
      }
    }
  };

  const runSweep = async (isBootPass: boolean): Promise<void> => {
    if (stopped || inFlight) return;
    inFlight = true;
    try {
      await deps.expireDueLeases();
      if (!stopped) {
        await requeueDueSlots(isBootPass);
        await processPendingSlots(isBootPass);
      }
    } catch (err) {
      deps.logger.error(
        { err: describeError(err), isBootPass },
        'Demo sandbox maintenance sweep failed',
      );
    } finally {
      inFlight = false;
    }
  };

  const ready = runSweep(true);
  const interval = setInterval(() => {
    void runSweep(false);
  }, intervalMs);
  if (typeof interval.unref === 'function') {
    interval.unref();
  }

  return {
    ready,
    stop: () => {
      stopped = true;
      clearInterval(interval);
    },
  };
}
