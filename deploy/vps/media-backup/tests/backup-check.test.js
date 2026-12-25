const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const script = path.resolve(__dirname, '../pc/mundo-3d-media-backup-check');
const units = path.resolve(__dirname, '../pc/systemd');
const snapshot = (hoursAgo) =>
  JSON.stringify([{ time: new Date(Date.now() - hoursAgo * 3600e3).toISOString() }]);

// `after` is what restic reports once the fake backup unit has run.
function run(t, { before, after = before, backupStatus = 0, checkStatus = 0 }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'media-check-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const calls = path.join(tmp, 'calls');
  const snapshots = path.join(tmp, 'snapshots');
  fs.writeFileSync(calls, '');
  fs.writeFileSync(snapshots, before);
  fs.writeFileSync(
    path.join(tmp, 'restic'),
    '#!/bin/bash\necho "restic $*" >> "$FAKE_CALLS"\n[[ " $* " != *" snapshots "* ]] || cat "$FAKE_SNAPSHOTS"\n[[ " $* " != *" check "* ]] || exit "$FAKE_CHECK_STATUS"\n',
    { mode: 0o700 },
  );
  fs.writeFileSync(
    path.join(tmp, 'systemctl'),
    '#!/bin/bash\necho "systemctl $*" >> "$FAKE_CALLS"\nprintf %s "$FAKE_AFTER" > "$FAKE_SNAPSHOTS"\nexit "$FAKE_STATUS"\n',
    { mode: 0o700 },
  );
  const env = {
    ...process.env,
    HOME: tmp,
    PATH: `${tmp}:${process.env.PATH}`,
    FAKE_CALLS: calls,
    FAKE_SNAPSHOTS: snapshots,
    FAKE_AFTER: after,
    FAKE_STATUS: String(backupStatus),
    FAKE_CHECK_STATUS: String(checkStatus),
  };
  delete env.MAX_AGE_HOURS;
  const r = spawnSync('bash', [script], { encoding: 'utf8', env });
  return { ...r, calls: fs.readFileSync(calls, 'utf8') };
}

const start = /^systemctl --user start mundo-3d-media-backup\.service$/m;
const check = /^restic .*check .*--read-data-subset=25%$/m;

test('a fresh snapshot passes without starting a backup', (t) => {
  const r = run(t, { before: snapshot(1) });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.calls, /systemctl/);
  assert.match(r.calls, check);
});

test('fails when the integrity check fails, even with a fresh snapshot', (t) => {
  const r = run(t, { before: snapshot(1), checkStatus: 1 });
  assert.equal(r.status, 1);
  assert.match(r.calls, check);
});

test('every restic call waits for a lock held by the other unit', (t) => {
  const r = run(t, { before: snapshot(1) });
  for (const line of r.calls.trim().split('\n')) assert.match(line, /--retry-lock 10m/);
});

test('a stale snapshot is recovered by the catch-up backup before integrity is checked', (t) => {
  const r = run(t, { before: snapshot(72), after: snapshot(0) });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.calls, start);
  assert.ok(r.calls.search(start) < r.calls.search(check));
});

test('fails when the snapshot is stale and the backup fails, still checking integrity', (t) => {
  const r = run(t, { before: snapshot(72), backupStatus: 1 });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /backup failed/);
  assert.match(r.stderr, /old/);
  assert.match(r.calls, check);
});

test('fails when the backup reports success but the snapshot is still stale', (t) => {
  const r = run(t, { before: snapshot(72) });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /old/);
});

test('no snapshots triggers a backup and fails only if there are still none', (t) => {
  const recovered = run(t, { before: '[]', after: snapshot(0) });
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.match(recovered.calls, start);
  const empty = run(t, { before: '[]' });
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /no snapshots found/);
});

test('the check unit outlives a full backup run plus the lock wait', () => {
  const minutes = (unit) => {
    const [, value, suffix] = fs
      .readFileSync(path.join(units, unit), 'utf8')
      .match(/^TimeoutStartSec=(\d+)(min|h)$/m);
    return Number(value) * (suffix === 'h' ? 60 : 1);
  };
  assert.ok(
    minutes('mundo-3d-media-backup-check.service') >= minutes('mundo-3d-media-backup.service') + 30,
  );
});
