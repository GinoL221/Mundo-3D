const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const script = path.resolve(__dirname, '../pc/mundo-3d-media-backup');

function run(t, config, { resticStatus = 0 } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'media-backup-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const calls = path.join(home, 'calls');
  fs.writeFileSync(calls, '');
  fs.writeFileSync(path.join(home, 'restic'), `#!/bin/bash\necho " $*" >> "$FAKE_CALLS"\nexit ${resticStatus}\n`, { mode: 0o700 });
  const sleeps = path.join(home, 'sleeps');
  fs.writeFileSync(sleeps, '');
  fs.writeFileSync(path.join(home, 'sleep'), '#!/bin/bash\necho "$1" >> "$FAKE_SLEEPS"\n', { mode: 0o700 });
  if (config !== null) {
    fs.mkdirSync(path.join(home, '.config/mundo-3d-media-backup'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config/mundo-3d-media-backup/config'), config);
  }
  const env = { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH}`, FAKE_CALLS: calls, FAKE_SLEEPS: sleeps };
  const r = spawnSync('bash', [script], { encoding: 'utf8', env });
  return { ...r, calls: fs.readFileSync(calls, 'utf8'), sleeps: fs.readFileSync(sleeps, 'utf8') };
}

test('reads the VPS address, port, user and snapshot host from the private configuration', (t) => {
  const r = run(t, 'VPS_HOST=192.0.2.10\nVPS_PORT=2222\nVPS_USER=deploy\nSNAPSHOT_HOST=vps\n');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.calls, /^ --retry-lock 10m backup .*--host vps -- ssh .*-p 2222 deploy@192\.0\.2\.10$/m);
  assert.match(r.calls, /^ --retry-lock 10m forget /m);
});

test('stops without calling restic when the configuration is missing or incomplete', (t) => {
  for (const config of [null, 'VPS_HOST=192.0.2.10\n']) {
    const r = run(t, config);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /config|VPS_PORT/);
    assert.equal(r.calls, '');
  }
});

test('gives up after three failed backups without pruning', (t) => {
  const r = run(t, 'VPS_HOST=192.0.2.10\nVPS_PORT=2222\nVPS_USER=deploy\nSNAPSHOT_HOST=vps\n', { resticStatus: 1 });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /failed after 3 attempts/);
  assert.equal(r.calls.match(/ backup /g).length, 3);
  assert.doesNotMatch(r.calls, /forget/);
  assert.equal(r.sleeps, '60\n60\n');
});
