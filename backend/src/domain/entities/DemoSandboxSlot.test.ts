import { DemoSandboxSlot } from './DemoSandboxSlot';

const MINUTE = 60_000;
const policy = { idleTimeoutMs: 20 * MINUTE, maxLifetimeMs: 60 * MINUTE };
const origin = new Date('2026-10-26T12:00:00.000Z');
const at = (minutes: number) => new Date(origin.getTime() + minutes * MINUTE);

describe('DemoSandboxSlot', () => {
  it('allocates only an available slot and bounds the lease by idle and absolute deadlines', () => {
    const slot = DemoSandboxSlot.create('slot-a');

    expect(slot.allocate('lease-a', origin, policy)).toBe(true);
    expect(slot.snapshot()).toMatchObject({
      id: 'slot-a',
      status: 'leased',
      generation: 0,
      leaseId: 'lease-a',
      allocatedAt: origin,
      lastActivityAt: origin,
      idleExpiresAt: at(20),
      absoluteExpiresAt: at(60),
    });
    const allocatedSnapshot = slot.snapshot();

    expect(slot.allocate('lease-b', origin, policy)).toBe(false);
    expect(slot.snapshot()).toEqual(allocatedSnapshot);
  });

  it('extends the idle deadline on activity but never extends the absolute deadline', () => {
    const slot = DemoSandboxSlot.create('slot-a');
    slot.allocate('lease-a', origin, policy);

    expect(slot.recordActivity('lease-a', at(15), policy)).toBe(true);
    expect(slot.snapshot().idleExpiresAt).toEqual(at(35));
    expect(slot.recordActivity('lease-a', at(34), policy)).toBe(true);
    expect(slot.snapshot().idleExpiresAt).toEqual(at(54));
    expect(slot.recordActivity('lease-a', at(53), policy)).toBe(true);
    expect(slot.snapshot()).toMatchObject({
      lastActivityAt: at(53),
      idleExpiresAt: at(60),
      absoluteExpiresAt: at(60),
    });
  });

  it('does not move activity or idle expiry backwards when activity arrives out of order', () => {
    const slot = DemoSandboxSlot.create('slot-a');
    slot.allocate('lease-a', origin, policy);
    expect(slot.recordActivity('lease-a', at(15), policy)).toBe(true);
    const snapshot = slot.snapshot();

    expect(slot.recordActivity('lease-a', at(5), policy)).toBe(true);
    expect(slot.snapshot()).toEqual(snapshot);
  });

  it('fences activity at expiry and drains the slot instead of making it reusable', () => {
    const slot = DemoSandboxSlot.create('slot-a');
    slot.allocate('lease-a', origin, policy);

    expect(slot.expireIfDue(at(20))).toBe(true);
    expect(slot.recordActivity('lease-a', at(20), policy)).toBe(false);
    expect(slot.snapshot()).toMatchObject({ status: 'draining', leaseId: 'lease-a' });
  });

  it('makes a slot available only after reset verification and advances its generation', () => {
    const slot = DemoSandboxSlot.create('slot-a');
    slot.allocate('lease-a', origin, policy);

    expect(slot.beginReset('attempt-a')).toBe(false);
    expect(slot.expireIfDue(at(20))).toBe(true);
    expect(slot.beginReset('attempt-a')).toBe(true);
    expect(slot.completeReset('attempt-a', at(21), true)).toBe(true);
    expect(slot.snapshot()).toMatchObject({
      status: 'available',
      generation: 1,
      leaseId: null,
      allocatedAt: null,
      lastActivityAt: null,
      idleExpiresAt: null,
      absoluteExpiresAt: null,
      lastResetVerifiedAt: at(21),
    });

    expect(slot.allocate('lease-b', at(22), policy)).toBe(true);
    expect(slot.snapshot()).toMatchObject({ generation: 1, leaseId: 'lease-b' });
  });

  it('quarantines at the unsigned 32-bit generation limit without reallocation', () => {
    const original = DemoSandboxSlot.create('slot-a');
    original.allocate('lease-a', origin, policy);
    original.expireIfDue(at(20));
    original.beginReset('attempt-a');
    const slot = DemoSandboxSlot.restore({ ...original.snapshot(), generation: 0xffff_ffff });

    expect(slot.completeReset('attempt-a', at(21), true)).toBe(false);
    expect(slot.snapshot()).toMatchObject({
      status: 'quarantined',
      generation: 0xffff_ffff,
      leaseId: null,
      resetAttemptId: null,
      quarantineReason: 'generation_exhausted',
    });
    expect(slot.allocate('lease-b', at(22), policy)).toBe(false);
  });

  it('releases normally when the next generation equals the storage limit', () => {
    const original = DemoSandboxSlot.create('slot-a');
    original.allocate('lease-a', origin, policy);
    original.expireIfDue(at(20));
    original.beginReset('attempt-a');
    const slot = DemoSandboxSlot.restore({ ...original.snapshot(), generation: 0xffff_fffe });
    expect(slot.completeReset('attempt-a', at(21), true)).toBe(true);
    expect(slot.snapshot()).toMatchObject({ status: 'available', generation: 0xffff_ffff });
  });

  it('quarantines a slot when reset verification fails', () => {
    const slot = DemoSandboxSlot.create('slot-a');
    slot.allocate('lease-a', origin, policy);
    slot.expireIfDue(at(20));
    slot.beginReset('attempt-a');

    expect(slot.completeReset('attempt-a', at(21), false)).toBe(false);
    expect(slot.snapshot()).toMatchObject({
      status: 'quarantined',
      generation: 0,
      leaseId: null,
      resetAttemptId: null,
    });
    expect(slot.allocate('lease-b', at(22), policy)).toBe(false);
  });

  it('fences an interrupted reset attempt before operator-mediated recovery', () => {
    const slot = DemoSandboxSlot.create('slot-a');
    slot.allocate('lease-a', origin, policy);
    slot.expireIfDue(at(20));
    expect(slot.beginReset('attempt-old')).toBe(true);

    expect(slot.beginResetRecovery('stale-attempt', 'attempt-new')).toBe(false);
    expect(slot.beginResetRecovery('attempt-old', 'attempt-new')).toBe(true);
    expect(slot.snapshot()).toMatchObject({ status: 'resetting', resetAttemptId: 'attempt-new' });
    expect(slot.completeReset('attempt-old', at(21), true)).toBe(false);
    expect(slot.quarantine('reset_failed', 'attempt-old')).toBe(false);
    expect(slot.snapshot()).toMatchObject({ status: 'resetting', resetAttemptId: 'attempt-new' });

    expect(slot.completeReset('attempt-new', at(22), true)).toBe(true);
    expect(slot.snapshot()).toMatchObject({ status: 'available', resetAttemptId: null });
  });

  it('releases an active lease to draining only when leased with matching leaseId', () => {
    const slot = DemoSandboxSlot.create('slot-a');
    expect(slot.release('lease-a')).toBe(false);

    slot.allocate('lease-a', origin, policy);
    expect(slot.release('   ')).toBe(false);
    expect(slot.release('wrong-lease')).toBe(false);
    expect(slot.snapshot().status).toBe('leased');

    expect(slot.release('lease-a')).toBe(true);
    expect(slot.snapshot()).toMatchObject({ status: 'draining', leaseId: 'lease-a' });
    expect(slot.recordActivity('lease-a', at(5), policy)).toBe(false);
    expect(slot.release('lease-a')).toBe(false);
  });

  function quarantinedSlot(reason = 'reset_failed') {
    const slot = DemoSandboxSlot.create('slot-a');
    slot.allocate('lease-a', origin, policy);
    slot.expireIfDue(at(20));
    slot.beginReset('attempt-a');
    slot.quarantine(reason, 'attempt-a');
    return slot;
  }

  it('requeues a quarantined slot to draining with a synthetic lease, never to available', () => {
    const slot = quarantinedSlot();

    expect(slot.requeueQuarantined('lease-retry', at(30))).toBe(true);
    expect(slot.snapshot()).toMatchObject({
      status: 'draining',
      generation: 0,
      leaseId: 'lease-retry',
      allocatedAt: at(30),
      lastActivityAt: at(30),
      idleExpiresAt: at(30),
      absoluteExpiresAt: at(30),
      resetAttemptId: null,
      quarantineReason: null,
    });
    expect(slot.beginReset('attempt-b')).toBe(true);
  });

  it('refuses to requeue non-quarantined slots, blank lease ids and exhausted generations', () => {
    const slot = DemoSandboxSlot.create('slot-a');
    expect(slot.requeueQuarantined('lease-retry', at(1))).toBe(false);
    slot.allocate('lease-a', origin, policy);
    expect(slot.requeueQuarantined('lease-retry', at(1))).toBe(false);
    slot.expireIfDue(at(20));
    expect(slot.requeueQuarantined('lease-retry', at(21))).toBe(false);
    slot.beginReset('attempt-a');
    expect(slot.requeueQuarantined('lease-retry', at(21))).toBe(false);

    const blank = quarantinedSlot();
    expect(blank.requeueQuarantined('  ', at(30))).toBe(false);
    expect(blank.snapshot().status).toBe('quarantined');

    const exhausted = quarantinedSlot('generation_exhausted');
    expect(exhausted.requeueQuarantined('lease-retry', at(30))).toBe(false);
    expect(exhausted.snapshot()).toMatchObject({
      status: 'quarantined',
      quarantineReason: 'generation_exhausted',
    });
  });
});
