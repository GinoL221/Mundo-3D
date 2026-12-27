import {
  DemoSandboxLeasePolicy,
  DemoSandboxSlotSnapshot,
  DemoSandboxSlotStatus,
} from '../entities/DemoSandboxSlot';
import { DemoSandboxClockPort } from './DemoSandboxRuntimePorts';

export interface DemoSandboxSlotQueryPort {
  listSlotsByStatus(statuses: readonly DemoSandboxSlotStatus[]): Promise<DemoSandboxSlotSnapshot[]>;
}

export interface DemoSandboxLeaseReleasePort {
  releaseLease(slotId: string, leaseId: string): Promise<DemoSandboxSlotSnapshot | null>;
}

export interface DemoSandboxCheckoutIdlePort {
  /**
   * Extends the idle deadline of the same active lease, never shortening it. `deadline` must be
   * the stable value stored once per lease. Expiry and the ten minute cap are judged by the
   * repository clock, read after locking the slot. Null when the lease is not active.
   */
  extendCheckoutIdle(slotId: string, leaseId: string, deadline: Date): Promise<Date | null>;
}

export interface DemoSandboxQuarantineRequeuePort {
  /** Sends a quarantined slot back to `draining`; null when it is no longer eligible. */
  requeueQuarantined(
    slotId: string,
    leaseId: string,
    now: Date,
  ): Promise<DemoSandboxSlotSnapshot | null>;
}

export interface DemoSandboxSlotRepositoryPort {
  registerConfiguredSlots(slotIds: readonly string[], maxSlots: number): Promise<void>;
  claimAvailableSlot(
    leaseId: string,
    now: Date,
    policy: DemoSandboxLeasePolicy,
  ): Promise<DemoSandboxSlotSnapshot | null>;
  recordLeaseActivity(
    leaseId: string,
    clock: DemoSandboxClockPort,
    policy: DemoSandboxLeasePolicy,
  ): Promise<DemoSandboxSlotSnapshot | null>;
  expireDueLeases(now: Date): Promise<DemoSandboxSlotSnapshot[]>;
  beginReset(
    slotId: string,
    leaseId: string,
    resetAttemptId: string,
  ): Promise<DemoSandboxSlotSnapshot | null>;
  beginResetRecovery(
    slotId: string,
    leaseId: string,
    expectedResetAttemptId: string,
    nextResetAttemptId: string,
  ): Promise<DemoSandboxSlotSnapshot | null>;
  completeReset(
    slotId: string,
    leaseId: string,
    resetAttemptId: string,
    verifiedAt: Date,
    verified: boolean,
  ): Promise<'available' | 'quarantined' | 'stale'>;
  quarantine(
    slotId: string,
    leaseId: string,
    resetAttemptId: string,
    reason: string,
  ): Promise<boolean>;
}
