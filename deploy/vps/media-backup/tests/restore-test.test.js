const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const crypto = require('node:crypto');
const { canCheckEscapedNames } = require('./escaped-names');

const script = path.resolve(__dirname, '../pc/mundo-3d-media-restore-test');
const hash = (data) => crypto.createHash('sha256').update(data).digest('hex');

// Builds a snapshot tar with GNU tools, then optionally damages it before packing.
function run(t, objects, args = [], damage = () => {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'media-restore-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const src = path.join(tmp, 'src');
  fs.mkdirSync(path.join(src, 'objects'), { recursive: true });
  for (const [name, data] of Object.entries(objects)) {
    fs.writeFileSync(path.join(src, 'objects', name), data);
  }
  const archive = path.join(tmp, 'snapshot.tar');
  const manifest = spawnSync(
    'sh',
    ['-c', 'find objects -type f -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS'],
    { cwd: src },
  );
  assert.equal(manifest.status, 0);
  damage(path.join(src, 'objects'));
  assert.equal(spawnSync('tar', ['-cf', archive, '-C', src, 'SHA256SUMS', 'objects']).status, 0);
  fs.writeFileSync(path.join(tmp, 'restic'), '#!/bin/bash\ncat "$FAKE_ARCHIVE"\n', { mode: 0o700 });
  const env = {
    ...process.env,
    HOME: tmp,
    TMPDIR: tmp,
    FAKE_ARCHIVE: archive,
    PATH: `${tmp}:${process.env.PATH}`,
  };
  return spawnSync('bash', [script, ...args], { encoding: 'utf8', env });
}

const objects = { 'a.png': 'first', 'b.png': 'second' };

test('passes a good snapshot and finds the expected hashes', (t) => {
  const r = run(t, objects, [hash('second')]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /PASS 2 objects verified; 1 expected hashes present/);
});

test('fails when a restored object is corrupted', (t) => {
  const r = run(t, objects, [], (dir) => fs.writeFileSync(path.join(dir, 'a.png'), 'changed'));
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stdout, /PASS/);
});

test('fails when a listed object is missing', (t) => {
  const r = run(t, objects, [], (dir) => fs.rmSync(path.join(dir, 'b.png')));
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stdout, /PASS/);
});

test('fails when an expected hash is not in the snapshot', (t) => {
  const r = run(t, objects, [hash('absent')]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /expected hash .* not found/);
});

const escaped = {
  skip: canCheckEscapedNames ? false : 'host sha256sum cannot check escaped names',
};
test('finds the hash of an object whose manifest line is escaped', escaped, (t) => {
  const r = run(t, { 'back\\slash.png': 'escaped' }, [hash('escaped')]);
  assert.equal(r.status, 0, r.stderr);
});

test('finds an early hash in a manifest larger than a pipe buffer', (t) => {
  const many = {};
  for (let i = 0; i < 3000; i += 1) many[`object-${String(i).padStart(4, '0')}`] = String(i);
  const r = run(t, many, [hash('0')]);
  assert.equal(r.status, 0, r.stderr);
});
