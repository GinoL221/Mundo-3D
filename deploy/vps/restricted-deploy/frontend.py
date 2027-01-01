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

try:
    result = subprocess.run(
        ['/usr/bin/sudo', '-n', '/usr/bin/python3', '-I',
         '/usr/local/lib/mundo3d-restricted-deploy/helper.py', *COMMAND.split(' ')],
        env={'PATH': '/usr/bin:/bin', 'LANG': 'C'}, stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=600, check=False,
    )
except (OSError, subprocess.TimeoutExpired):
    sys.stderr.write('request failed\n')
    raise SystemExit(1) from None

# Never forward arbitrary privileged process output to the SSH client.
if result.returncode == 0 and result.stdout == b'ok\n':
    sys.stdout.write('ok\n')
    raise SystemExit(0)
sys.stderr.write('request failed\n')
raise SystemExit(1)
