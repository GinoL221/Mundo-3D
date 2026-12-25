const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const installer = path.resolve(__dirname, '../pc/install-vps-side');
const publicKey = 'ssh-ed25519 YWJjZA== backup-test';
const expected = `restrict,from="192.0.2.20",command="/home/deploy/bin/mundo-3d-media-dump.sh" ${publicKey}\n`;
const keyInfo = (permissions = 'R') => [
  '==== ACCESS KEY INFORMATION ====',
  'Key name: mundo-3d-backup-ro',
  'Can create buckets:  false',
  '',
  '==== BUCKETS FOR THIS KEY ====',
  'Permissions  ID                Global aliases  Local aliases',
  `${permissions}            5dd62b83c619ff25  mundo-3d-media`,
  '',
].join('\n');

function setup(t, info, entry = expected, existing = true, config = 'VPS_USER=deploy\nPC_ADDRESS=192.0.2.20\n') {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'garage-installer-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const local = path.join(tmp, 'local');
  const remote = path.join(tmp, 'remote');
  const bin = path.join(tmp, 'bin');
  const auth = path.join(remote, '.ssh/authorized_keys');
  for (const dir of [path.join(local, '.ssh'), path.dirname(auth), bin]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(local, '.ssh/id_ed25519_mundo3d_media_backup.pub'), `${publicKey}\n`);
  fs.writeFileSync(auth, entry);
  if (config !== null) {
    fs.mkdirSync(path.join(local, '.config/mundo-3d-media-backup'), { recursive: true });
    fs.writeFileSync(path.join(local, '.config/mundo-3d-media-backup/config'), config);
  }
  if (existing) {
    const cred = path.join(remote, '.config/mundo-3d-media-backup/garage-ro.env');
    fs.mkdirSync(path.dirname(cred), { recursive: true });
    fs.writeFileSync(cred, 'fixture only\n');
  }
  const trace = path.join(tmp, 'trace');
  fs.writeFileSync(trace, '');
  fs.writeFileSync(path.join(bin, 'ssh'), '#!/bin/bash\nif [[ $1 == -n ]]; then shift; fi\n[[ $1 == vps-hostgator && $# == 2 ]] || exit 99\nHOME="$FAKE_REMOTE" bash -c "$2"\n', { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'scp'), '#!/bin/bash\necho scp >> "$FAKE_TRACE"\ntouch "$FAKE_REMOTE/bin/mundo-3d-media-dump.sh"\n', { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/bash
case "$4 $5" in
  'key info')
    if [[ $FAKE_EXISTING != true ]] && ! grep -qx allow "$FAKE_TRACE"; then exit 1; fi
    printf '%s' "$FAKE_INFO" ;;
  'key create') printf 'Key ID: GK0123456789abcdef01234567\\nSecret key: %064d\\n' 0; echo create >> "$FAKE_TRACE" ;;
  'bucket allow') echo allow >> "$FAKE_TRACE" ;;
  *) exit 99 ;;
esac
`, { mode: 0o700 });
  const result = spawnSync('bash', [installer], { encoding: 'utf8', env: { ...process.env, HOME: local, PATH: `${bin}:${process.env.PATH}`, FAKE_REMOTE: remote, FAKE_TRACE: trace, FAKE_INFO: info, FAKE_EXISTING: String(existing) } });
  return { ...result, auth: fs.readFileSync(auth, 'utf8'), trace: fs.readFileSync(trace, 'utf8') };
}

test('rejects any Garage permissions other than exactly read-only on the intended bucket', (t) => {
  for (const info of [keyInfo('RW'), keyInfo().replace('false', 'true'), keyInfo() + 'R  abc123  another-bucket\n']) {
    const r = setup(t, info);
    assert.equal(r.status, 1);
    assert.equal(r.stderr, 'Garage backup key permissions do not match the expected read-only grant\n');
    assert.equal(r.auth, expected);
    assert.equal(r.trace, '');
  }
});

test('rejects the same SSH key with different or duplicate restrictions without writing', (t) => {
  for (const entry of [`${publicKey}\n`, expected + publicKey + '\n']) {
    const r = setup(t, keyInfo(), entry);
    assert.equal(r.status, 1);
    assert.equal(r.stderr, 'Backup SSH key exists with different restrictions or duplicate entries\n');
    assert.equal(r.stdout, '');
    assert.equal(r.auth, entry);
    assert.equal(r.trace, '');
  }
});

test('keeps an exact existing entry and does not rewrite Garage permissions', (t) => {
  const r = setup(t, keyInfo());
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.equal(r.trace, 'scp\n');
  assert.equal(r.auth, expected);
});

test('first setup creates the read grant and appends the restricted entry', (t) => {
  const r = setup(t, keyInfo(), '', false);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.equal(r.trace, 'create\nallow\nscp\n');
  assert.equal(r.auth, expected);
});

test('stops before contacting the VPS when the private configuration is missing or incomplete', (t) => {
  for (const config of [null, 'VPS_USER=deploy\n']) {
    const r = setup(t, keyInfo(), '', false, config);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /config|PC_ADDRESS/);
    assert.equal(r.auth, '');
    assert.equal(r.trace, '');
  }
});
