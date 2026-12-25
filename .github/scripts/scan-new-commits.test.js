const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const script = path.join(__dirname, 'scan-new-commits.sh');
const ZERO = '0'.repeat(40);
const MISSING = 'a'.repeat(40);

function repo(t, commits) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-range-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const git = (...args) => {
    const r = spawnSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args],
      { cwd: dir, env, encoding: 'utf8' },
    );
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q');
  const shas = [];
  for (let i = 0; i < commits; i += 1) {
    git('commit', '-q', '--allow-empty', '-m', String(i));
    shas.push(git('rev-parse', 'HEAD'));
  }
  fs.mkdirSync(path.join(dir, '.tools'));
  fs.writeFileSync(
    path.join(dir, '.tools/gitleaks'),
    '#!/bin/bash\nprintf "%s\\n" "$@" > gitleaks-args\nexit "${FAKE_STATUS:-0}"\n',
    { mode: 0o700 },
  );
  const scan = (vars) => {
    const r = spawnSync('bash', [script], { cwd: dir, env: { ...env, ...vars }, encoding: 'utf8' });
    const file = path.join(dir, 'gitleaks-args');
    const args = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : null;
    return { ...r, range: args && args[args.indexOf('--log-opts') + 1], args };
  };
  return { dir, git, shas, scan };
}

const scanned = (r) => r.range.split(' ').slice(1);

test('scans base..HEAD when the base commit is available', (t) => {
  const { shas, scan } = repo(t, 3);
  for (const EVENT_NAME of ['push', 'pull_request']) {
    const r = scan({ EVENT_NAME, BASE_SHA: shas[0] });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.range, `${shas[0]}..HEAD`);
    assert.ok(r.args.includes('--redact'));
  }
});

test('pull requests keep the plain range even when the base is unknown', (t) => {
  const { scan } = repo(t, 1);
  const r = scan({ EVENT_NAME: 'pull_request', BASE_SHA: MISSING });
  assert.equal(r.range, `${MISSING}..HEAD`);
});

test('fetches a base commit that the checkout lacks', (t) => {
  const origin = repo(t, 1);
  const { git, scan } = repo(t, 1);
  origin.git('config', 'uploadpack.allowAnySHA1InWant', 'true');
  git('remote', 'add', 'origin', origin.dir);
  const r = scan({ EVENT_NAME: 'push', BASE_SHA: origin.shas[0] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.range, `${origin.shas[0]}..HEAD`);
});

test('an unavailable or zero base falls back to recent and pushed commits', (t) => {
  const { shas, scan } = repo(t, 60);
  for (const BASE_SHA of [MISSING, ZERO, '']) {
    const r = scan({
      EVENT_NAME: 'push',
      BASE_SHA,
      PUSHED_SHAS: `${shas[2]} ${MISSING} ${shas[59]}`,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /fallback/i);
    assert.match(r.range, /^--no-walk /);
    // The 50 newest, plus the older pushed commit, without the unknown one.
    assert.equal(scanned(r).length, 51);
    assert.ok(scanned(r).includes(shas[59]));
    assert.ok(scanned(r).includes(shas[2]));
    assert.ok(!scanned(r).includes(shas[1]));
  }
});

test('the fallback still scans HEAD when the event lists no commits', (t) => {
  const { shas, scan } = repo(t, 1);
  const r = scan({ EVENT_NAME: 'push', BASE_SHA: ZERO, PUSHED_SHAS: '' });
  assert.deepEqual(scanned(r), shas);
});

test('ignores values that are not commit ids', (t) => {
  const { scan } = repo(t, 1);
  const r = scan({ EVENT_NAME: 'push', BASE_SHA: '--all', PUSHED_SHAS: '--all HEAD~9 $(false)' });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.range, /all|HEAD|false/);
});

test('a finding fails the step', (t) => {
  const { shas, scan } = repo(t, 2);
  assert.equal(scan({ EVENT_NAME: 'push', BASE_SHA: shas[0], FAKE_STATUS: '1' }).status, 1);
});

test('the workflow passes event values through env to the script', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../workflows/gitleaks.yml'), 'utf8');
  assert.match(workflow, /run: bash \.github\/scripts\/scan-new-commits\.sh/);
  assert.match(workflow, /EVENT_NAME: \$\{\{ github\.event_name \}\}/);
  assert.match(workflow, /PUSHED_SHAS: \$\{\{ join\(github\.event\.commits\.\*\.id, ' '\) \}\}/);
  for (const [, command] of workflow.matchAll(/run:(.*)$/gm))
    assert.doesNotMatch(command, /\$\{\{/);
});
