const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const crypto = require('node:crypto');
const { canCheckEscapedNames } = require('./escaped-names');

const script = path.resolve(__dirname, '../vps/mundo-3d-media-dump.sh');
const restoreTest = path.resolve(__dirname, '../pc/mundo-3d-media-restore-test');
const busybox = '/usr/bin/busybox';
const allNames = [
  'with space.png',
  "it's.png",
  'say "hi".png',
  'back\\slash.png',
  'dir with space/x.png',
];

// Runs the in-container payload on the host, with rclone faked and the staging path redirected.
function dump(t, objects, { useBusybox = false } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'media-dump-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const bin = path.join(tmp, 'bin');
  const bucket = path.join(tmp, 'bucket');
  fs.mkdirSync(bin);
  fs.mkdirSync(bucket);
  for (const name of objects) {
    fs.mkdirSync(path.dirname(path.join(bucket, name)), { recursive: true });
    fs.writeFileSync(path.join(bucket, name), name);
  }
  fs.mkdirSync(path.join(tmp, '.config/mundo-3d-media-backup'), { recursive: true });
  fs.writeFileSync(path.join(tmp, '.config/mundo-3d-media-backup/garage-ro.env'), 'fixture only\n');
  fs.writeFileSync(
    path.join(bin, 'docker'),
    `#!/bin/bash
payload=\${!#}
[[ $payload == *stage=/tmp/stage* ]] || exit 99
exec sh -c "\${payload/stage=\\/tmp\\/stage/stage=$FAKE_STAGE}"
`,
    { mode: 0o700 },
  );
  fs.writeFileSync(path.join(bin, 'rclone'), '#!/bin/sh\ncp -R "$FAKE_BUCKET/." "$3"\n', {
    mode: 0o700,
  });
  if (useBusybox) {
    for (const tool of ['sh', 'find', 'sort', 'xargs', 'sha256sum', 'tar']) {
      fs.symlinkSync(busybox, path.join(bin, tool));
    }
  }
  const env = {
    ...process.env,
    HOME: tmp,
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_BUCKET: bucket,
    FAKE_STAGE: path.join(tmp, 'stage'),
  };
  return { ...spawnSync('bash', [script], { env }), tmp };
}

for (const useBusybox of [false, true]) {
  const tools = useBusybox ? 'busybox' : 'host';
  const options = { skip: useBusybox && !fs.existsSync(busybox) };

  test(
    `names with spaces, quotes and backslashes survive dump and restore (${tools} tools)`,
    options,
    (t) => {
      // The busybox run, the one that matches production, always keeps the backslash.
      const names = allNames.filter(
        (name) => useBusybox || canCheckEscapedNames || !name.includes('\\'),
      );
      if (names.length < allNames.length) t.diagnostic('host sha256sum: backslash name left out');
      const r = dump(t, names, { useBusybox });
      assert.equal(r.status, 0, String(r.stderr));
      const archive = path.join(r.tmp, 'snapshot.tar');
      fs.writeFileSync(archive, r.stdout);
      fs.writeFileSync(path.join(r.tmp, 'restic'), '#!/bin/bash\ncat "$FAKE_ARCHIVE"\n', {
        mode: 0o700,
      });
      const env = {
        ...process.env,
        HOME: r.tmp,
        TMPDIR: r.tmp,
        FAKE_ARCHIVE: archive,
        PATH: `${r.tmp}:${process.env.PATH}`,
      };
      const hashes = names.map((name) => crypto.createHash('sha256').update(name).digest('hex'));
      const restored = spawnSync('bash', [restoreTest, ...hashes], { encoding: 'utf8', env });
      assert.equal(restored.status, 0, restored.stderr);
      assert.match(
        restored.stdout,
        new RegExp(`PASS ${names.length} objects verified; ${names.length} expected`),
      );
    },
  );

  test(`an empty bucket is rejected without output (${tools} tools)`, options, (t) => {
    const r = dump(t, [], { useBusybox });
    assert.equal(r.status, 1);
    assert.match(String(r.stderr), /bucket listing is empty/);
    assert.equal(r.stdout.length, 0);
  });

  test(`names the manifest cannot carry are rejected (${tools} tools)`, options, (t) => {
    for (const name of ['new\nline.png', 'trailing\r', 'dir\nbreak/x.png']) {
      const r = dump(t, ['ok.png', name], { useBusybox });
      assert.equal(r.status, 1);
      assert.match(String(r.stderr), /line break/);
      assert.equal(r.stdout.length, 0);
    }
  });
}
