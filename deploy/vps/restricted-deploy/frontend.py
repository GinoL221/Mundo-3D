#!/usr/bin/python3 -I
"""Forced SSH command: accept only the small public protocol."""
import os
import re
import subprocess
import sys

COMMAND = os.environ.get('SSH_ORIGINAL_COMMAND', '')
if sys.argv[1:] or not re.fullmatch(r'(?:health|deploy sha256:[0-9a-f]{64})', COMMAND, re.ASCII):
    sys.stderr.write('invalid request\n')
    raise SystemExit(2)

# The only helper results that may reach the SSH client.
RESULTS = {
    (0, b'ok\n'),
    (3, b'unresolved deployment, service ready\n'),
    (3, b'unresolved deployment, service not ready\n'),
}

try:
    process = subprocess.Popen(
        ['/usr/bin/sudo', '-n', '/usr/bin/python3', '-I',
         '/usr/local/lib/mundo3d-restricted-deploy/helper.py', *COMMAND.split(' ')],
        env={'PATH': '/usr/bin:/bin', 'LANG': 'C'}, stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
    )
    # Above the helper's 540-second budget. On expiry, exit without waiting: this account
    # cannot signal a root process, and subprocess.run would block until it ended.
    stdout, _ = process.communicate(timeout=600)
except (OSError, subprocess.TimeoutExpired):
    sys.stderr.write('request failed\n')
    raise SystemExit(1) from None

if (process.returncode, stdout) in RESULTS:
    sys.stdout.write(stdout.decode('ascii'))
    raise SystemExit(process.returncode)
sys.stderr.write('request failed\n')
raise SystemExit(1)
