# Demo slot recovery

One failed reset takes a demo slot out of service for good. Make the scheduler recover it.
Branch `fix/demo-slot-recovery`, based on `origin/main` 4f6a6d9. No push, deployment, or production change without separate approval.

## Specs

- S1: "Reintentos con espera creciente": the scheduler retries a quarantined slot. First retry after 1 minute, doubling after each failure up to 60 minutes. A slot found quarantined at boot is retried in the boot pass. The wait is kept in memory per slot and cleared when the slot becomes available.
- S2: "limpieza completa antes de reabrir": a quarantined slot becomes available only through the normal reset (wipe, seed, verify) with a new attempt id. Never set it to available directly.
- S3: "un aviso en los registros": each failed reset is logged with the slot id, the original error, and the wait before the next retry. A slot found quarantined is logged with its `quarantineReason`. Connection settings and credentials are never logged.
- S4: `generation_exhausted` is never retried. It is logged once per process.
- S5: existing behaviour stays the same: allocation, lease expiry, `resetting` slots recovered only at boot with `DEMO_SANDBOX_RECOVER_ON_BOOT=true`, and one failing slot never stops the others.
- S6: `docs/RUNBOOKS.md` section 5 explains the automatic recovery and which log lines to look for.
- S7: a slot left `resetting` because its outcome could not be saved is recovered by the same process, with the waits of S1. The process recognizes its own work by the reset attempt id. A `resetting` slot this process did not abandon keeps the S5 rule.

## Design

- Entity: `requeueQuarantined(leaseId, now)` moves `quarantined` to `draining` with a fresh synthetic lease whose four timestamps are `now`, and clears `quarantineReason`. It returns false for any other status, a blank lease id, or `generation_exhausted`. The normal sweep then resets the slot.
- Repository: one locked transaction, limited to configured slots, behind a new small port, so existing fakes of `DemoSandboxSlotRepositoryPort` keep compiling.
- The scheduler requeues due slots after expiring leases and before listing pending slots.
- No migration and no new environment variable.

## Tasks

- [x] T1 (S1-S7): recovery, tests, and runbook. Route: worker for S1-S6, inline for S7. Commit: `fix(demo): recover slots after a failed reset`, `fix(demo): recover only resets this process started`, `fix(demo): keep the wait of a slot that is still resetting`.

## Log

- L1 (user decision, verbatim option): "Sí, en una rama aparte (recomendado): Reintentos con espera creciente, limpieza completa antes de reabrir y un aviso en los registros. Commits locales, sin desplegar".
- L2 (evidence): production logs since the backend started on 2026-12-13 show 13 completed resets of `slot-1` and `slot-3`, none of `slot-2`, and no warning. With no other visitor known, only two of three simultaneous visitors got in. The database row was not read. The same logs show `connect ETIMEDOUT` sweep failures on 2026-12-18.
- D1: S7 was added after the worker's report. A database outage can fail both the reset and the write that quarantines the slot, and production already had such outages.
- E1: the fence accepts a new attempt id for the same generation after any failed reset, so requeued slots are not rejected.
- E2: native review `review-43185dc15c955af0` approved the first commit. The independent verifier ran 9,984 fault combinations in one process without a violation. It found that overlapping processes could take over each other's reset, that database messages could reach the logs, and that some failures retried every 30 seconds. The second commit fixes the three.
- E3: known limits, unchanged: a boot sweep that hits an outage misses boot recovery, and a query that never returns stops the sweeps.
- E4: native review `review-3d3632d9ae900ff0` approved the second and third commits. Backend unit 1726 passed; the disposable MySQL suites passed 16 of 16 before the third commit, which only changes the in-memory wait.
