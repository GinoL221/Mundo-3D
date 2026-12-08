const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const REPO_ROOT = join(__dirname, '..', '..');
const dockerfile = readFileSync(join(REPO_ROOT, 'Dockerfile'), 'utf8');
const stages = dockerfile.split(/^FROM .+$/m);
const runtime = stages[stages.length - 1];
const lines = runtime.split('\n').map((line) => line.trim());

// Docker applies the last USER/CMD of the final stage, so assert on those.
const lastIndex = (prefix) => lines.findLastIndex((line) => line.startsWith(prefix));

test('runtime stage runs as the non-root node user', () => {
  const userAt = lastIndex('USER ');
  assert.ok(userAt >= 0, 'runtime stage must declare USER');
  assert.equal(lines[userAt], 'USER node');
  assert.ok(userAt < lastIndex('CMD '), 'USER node must precede CMD');
});

test('pnpm is prepared in a shared Corepack home readable by the node user', () => {
  const homeAt = lines.findIndex((line) => /^ENV COREPACK_HOME=\/opt\/corepack\b/.test(line));
  const prepareAt = lines.findIndex((line) => line.includes('corepack prepare'));
  assert.ok(homeAt >= 0, 'COREPACK_HOME must point to /opt/corepack');
  assert.ok(prepareAt > homeAt, 'COREPACK_HOME must be set before corepack prepare');
});

test('CMD execs the signal-forwarding supervisor after the same preflight as deploy:start', () => {
  const cmd = lines[lastIndex('CMD ')];
  const match = cmd.match(/^CMD (\[.*\])$/);
  assert.ok(match, 'CMD must use exec form');
  const [shell, flag, script] = JSON.parse(match[1]);
  assert.deepEqual([shell, flag], ['/bin/sh', '-c']);

  const backendPkg = JSON.parse(readFileSync(join(REPO_ROOT, 'backend', 'package.json'), 'utf8'));
  const deployStart = backendPkg.scripts['deploy:start'];
  const [preflight, supervisor] = deployStart.split('&&').map((part) => part.trim());
  assert.equal(script, `${preflight} && exec ${supervisor}`);

  const workdirAt = lastIndex('WORKDIR ');
  assert.equal(
    lines[workdirAt],
    'WORKDIR /app/backend',
    'relative deploy paths resolve from /app/backend',
  );
});

test('runtime stage declares a liveness healthcheck', () => {
  assert.match(lines[lastIndex('HEALTHCHECK ')] ?? '', /\/health\/live/);
});
