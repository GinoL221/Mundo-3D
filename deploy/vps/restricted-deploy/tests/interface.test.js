const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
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
