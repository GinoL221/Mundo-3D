const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const frontend = path.join(__dirname, '../frontend.py');

test('public frontend rejects malformed commands before invoking sudo', () => {
  for (const command of ['', 'health ', 'health; id', 'deploy', 'deploy sha256:abc', 'deploy sha256:' + 'a'.repeat(64) + ' extra']) {
    const result = spawnSync('/usr/bin/python3', [frontend], {
      encoding: 'utf8', env: { SSH_ORIGINAL_COMMAND: command },
    });
    assert.equal(result.status, 2, command);
    assert.equal(result.stdout, '', command);
    assert.equal(result.stderr, 'invalid request\n', command);
  }
});

test('privileged helper isolated unit fixtures', () => {
  const result = spawnSync('/usr/bin/python3', ['-B', path.join(__dirname, 'helper_test.py')], {
    encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: '/tmp', TMPDIR: '/tmp' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
});

// Runs a script with fake commands first in PATH; every ssh and scp call is recorded.
function runOnPc(script, args, { input = '', address = '192.0.2.20', health = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'restricted-deploy-'));
  const trace = path.join(dir, 'trace');
  fs.writeFileSync(trace, '');
  const fake = (name, body) => fs.writeFileSync(path.join(dir, name), `#!/bin/bash\necho "${name} $*" >> "$TRACE"\n${body}`, { mode: 0o700 });
  fake('ssh', 'case "$*" in *SSH_CONNECTION*) echo "$FAKE_ADDRESS" ;; *"mktemp -d"*) echo /tmp/tmp.test ;; *health*) echo ok; exit "$FAKE_HEALTH" ;; esac\n');
  fake('scp', '');
  fake('ssh-keygen', 'while (($#)); do [[ $1 != -f ]] || touch "$2" "$2.pub"; shift; done\n');
  const result = spawnSync('/bin/bash', [path.join(__dirname, '../pc', script), ...args], {
    encoding: 'utf8', input, env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, TRACE: trace, FAKE_ADDRESS: address, FAKE_HEALTH: String(health) },
  });
  const calls = fs.readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean);
  fs.rmSync(dir, { recursive: true, force: true });
  return { ...result, calls };
}

test('the PC command sends only the two accepted requests', () => {
  const digest = `sha256:${'a'.repeat(64)}`;
  for (const args of [[], ['id'], ['health', 'x'], ['deploy'], ['deploy', 'sha256:abc'], ['deploy', digest, 'x'], [`deploy ${digest}\nid`]]) {
    const result = runOnPc('mundo3d-deploy', args);
    assert.equal(result.status, 2, args.join(' '));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^usage: /);
    assert.deepEqual(result.calls, []);
  }
  const deploy = runOnPc('mundo3d-deploy', ['deploy', digest]);
  assert.equal(deploy.status, 0, deploy.stderr);
  assert.equal(deploy.calls.length, 1);
  assert.match(deploy.calls[0], / -l mundo3d-deploy /);
  assert.ok(deploy.calls[0].endsWith(` vps-hostgator deploy ${digest}`));
});

test('the installer checks first and applies only after the confirmation', () => {
  const refused = runOnPc('install-on-vps', [], { input: 'yes\n' });
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /Nothing was installed/);
  assert.equal(refused.calls.filter((call) => call.includes('install.sh --stack')).length, 1);
  assert.ok(!refused.calls.some((call) => call.includes('--apply')));
  assert.match(refused.calls.at(-1), /rmdir \/tmp\/tmp\.test$/);

  const accepted = runOnPc('install-on-vps', [], { input: 'INSTALL\n' });
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /Checking from this PC: ok/);
  const runs = accepted.calls.filter((call) => call.includes('install.sh --stack'));
  assert.equal(runs.length, 2);
  assert.ok(runs[0].endsWith('--from 192.0.2.20') && runs[1].endsWith('--from 192.0.2.20 --apply'));
  // The private key never leaves the PC.
  assert.ok(!accepted.calls.some((call) => call.startsWith('scp') && /mundo3d_deploy(?!\.pub)/.test(call)));
});

test('the installer stops without a valid address or arguments', () => {
  assert.equal(runOnPc('install-on-vps', ['x']).status, 2);
  for (const address of ['', '192.0.2.20; id', '$(id)']) {
    const result = runOnPc('install-on-vps', [], { address, input: 'INSTALL\n' });
    assert.equal(result.status, 1);
    assert.equal(result.calls.length, 1);
  }
});

test('the installer explains how to undo it when this PC cannot use it', () => {
  const result = runOnPc('install-on-vps', [], { input: 'INSTALL\n', health: 1 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /sudo mundo3d uninstall/);
});

test('the server scripts refuse to run without root', { skip: process.getuid?.() === 0 }, () => {
  for (const script of ['install.sh', 'mundo3d']) {
    const result = spawnSync('/bin/bash', [path.join(__dirname, '..', script)], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'STOP: run it with sudo\n');
  }
});
