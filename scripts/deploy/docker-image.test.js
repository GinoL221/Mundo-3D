const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const runtime = readFileSync(join(__dirname, '../../Dockerfile'), 'utf8').split(
  'FROM node:22-bookworm-slim AS runtime',
)[1];

test('runtime starts as node with preflight and exec signal path', () => {
  assert.match(runtime, /USER node\s+[\s\S]*?CMD /);
  const match = runtime.match(/^CMD (\[.*\])$/m);
  assert.ok(match, 'CMD must use exec form');
  const command = JSON.parse(match[1]);
  assert.deepEqual(command.slice(0, 2), ['/bin/sh', '-c']);
  assert.match(command[2], /^node \S*env-preflight\.js && exec node \S*migrate-and-start\.js$/);
});

test('runtime has liveness healthcheck', () => {
  assert.match(runtime, /^HEALTHCHECK .*\/health\/live/m);
});
