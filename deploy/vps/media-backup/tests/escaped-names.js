const { spawnSync } = require('node:child_process');

// uutils sha256sum (Ubuntu 26.04) escapes names with a backslash but rejects those
// lines on --check. Production is not affected: the busybox manifest never escapes.
const canCheckEscapedNames =
  spawnSync('sh', [
    '-c',
    'd=$(mktemp -d) && cd "$d" && : > "a\\\\b" && sha256sum "a\\\\b" > sums && sha256sum --check --status sums; rc=$?; rm -rf "$d"; exit $rc',
  ]).status === 0;

module.exports = { canCheckEscapedNames };
