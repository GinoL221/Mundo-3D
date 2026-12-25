const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const script = path.resolve(__dirname, '../pc/mundo-3d-media-backup');

function run(t, config) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'media-backup-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const calls = path.join(home, 'calls');
  fs.writeFileSync(calls, '');
  fs.writeFileSync(path.join(home, 'restic'), '#!/bin/bash\necho "$*" >> "$FAKE_CALLS"\n', { mode: 0o700 });
  if (config !== null) {
    fs.mkdirSync(path.join(home, '.config/mundo-3d-media-backup'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config/mundo-3d-media-backup/config'), config);
  }
  const env = { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH}`, FAKE_CALLS: calls };
  const r = spawnSync('bash', [script], { encoding: 'utf8', env });
  return { ...r, calls: fs.readFileSync(calls, 'utf8') };
}

test('reads the VPS address, port, user and snapshot host from the private configuration', (t) => {
  const r = run(t, 'VPS_HOST=192.0.2.10\nVPS_PORT=2222\nVPS_USER=deploy\nSNAPSHOT_HOST=vps\n');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.calls, /^backup .*--host vps -- ssh .*-p 2222 deploy@192\.0\.2\.10$/m);
  assert.match(r.calls, /^forget /m);
});

test('stops without calling restic when the configuration is missing or incomplete', (t) => {
  for (const config of [null, 'VPS_HOST=192.0.2.10\n']) {
    const r = run(t, config);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /config|VPS_PORT/);
    assert.equal(r.calls, '');
  }
});
