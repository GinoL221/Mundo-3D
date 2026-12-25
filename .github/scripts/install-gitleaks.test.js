const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');

test('gitleaks workflow pins checkout and the verified 8.30.1 release', () => {
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/gitleaks.yml'), 'utf8');
  const installer = fs.readFileSync(path.join(__dirname, 'install-gitleaks.sh'), 'utf8');
  const config = fs.readFileSync(path.join(root, '.gitleaks.toml'), 'utf8');
  const actionReferences = [...workflow.matchAll(/uses:\s+[^@\s]+@([^\s]+)/g)].map((match) => match[1]);

  assert.deepEqual(actionReferences, ['fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09']);
  assert.match(workflow, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.match(workflow, /fetch-depth:\s*0/);
  const scan = fs.readFileSync(path.join(__dirname, 'scan-new-commits.sh'), 'utf8');
  assert.match(scan, /\.tools\/gitleaks detect/);
  assert.match(scan, /--log-opts "\$\{log_opts\}"/);
  assert.match(workflow, /persist-credentials:\s*false/);
  assert.match(workflow, /permissions:\n {2}contents: read/);
  assert.match(installer, /version=8\.30\.1/);
  assert.match(installer, /551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb/);
  assert.match(installer, /sha256sum -c -/);
  assert.match(config, /useDefault = true/);
  assert.doesNotMatch(config, /\[allowlist\]/);
});
