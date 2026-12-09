const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { REQUIRED } = require('./env-preflight');

const root = path.resolve(__dirname, '../../deploy/vps');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('VPS compose isolates the backend and permits graceful shutdown', () => {
  const text = read('compose.yaml');
  assert.match(text, /image:\s*\$\{MUNDO3D_BACKEND_IMAGE:\?/);
  assert.doesNotMatch(text, /^\s*ports\s*:/m);
  assert.doesNotMatch(text, /^\s*init:\s*true/m);
  assert.match(text, /env_file:\s*\.env/);
  assert.match(text, /networks:\s*\[web\]/);
  assert.match(text, /web:\s*\n\s*external:\s*true/);
  const grace = text.match(/stop_grace_period:\s*(\d+)s/);
  assert.ok(grace && Number(grace[1]) >= 15, 'stop_grace_period must leave room for the 10s drain');
});

test('environment template covers required keys with placeholders and rehearsal-safe sandbox flags', () => {
  const entries = Object.fromEntries(
    read('backend.env.template')
      .split('\n')
      .filter((line) => /^[A-Z_0-9]+=/.test(line))
      .map((line) => line.split(/=(.*)/s).slice(0, 2)),
  );
  for (const name of REQUIRED) assert.ok(Object.hasOwn(entries, name), `missing ${name}`);
  assert.equal(entries.DEMO_SANDBOX_ENABLED, 'false');
  assert.equal(entries.DEMO_SANDBOX_RECOVER_ON_BOOT, 'false');
  for (const [name, value] of Object.entries(entries)) {
    assert.ok(value === 'CHANGE_ME' || value === 'false', `${name} must hold a placeholder`);
  }
});

test('template documents optional sandbox fallbacks and sender requirements', () => {
  const text = read('backend.env.template');
  for (const suffix of ['HOST', 'PORT', 'CA_CERT']) {
    assert.match(text, new RegExp(`#.*DEMO_SANDBOX_DB_${suffix}.*DB_${suffix}`));
  }
  assert.match(text, /#.*MAIL_FROM.*verified sender email/);
  assert.match(text, /#.*DELETE.*unused/);
});

test('Caddy snippet proxies the agreed hostname to the backend container port', () => {
  const text = read('Caddyfile.snippet');
  assert.match(text, /^mundo3d-api\.ginolencina\.com\.ar \{$/m);
  assert.match(text, /^\treverse_proxy mundo-3d-backend:10000$/m);
});
