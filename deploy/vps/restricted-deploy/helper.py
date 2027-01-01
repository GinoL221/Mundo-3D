#!/usr/bin/python3
"""Root-only deployment endpoint. Paths and command options are intentionally fixed."""
import fcntl
import os
import re
import stat
import subprocess
import sys
import syslog
import time

ROOT = '/etc/mundo3d/restricted-deploy'
STATE = '/var/lib/mundo3d/restricted-deploy'
COMPOSE = '/opt/mundo3d/compose.yaml'
RUNTIME = '/opt/mundo3d/.env'
DOCKER = '/usr/bin/docker'
SERVICE = 'mundo-3d-backend'
PROJECT = 'mundo-3d'
DIGEST = re.compile(r'sha256:[0-9a-f]{64}\Z', re.ASCII)
REPOSITORY = re.compile(r'[a-z0-9]+(?:[._-][a-z0-9]+)*(?::[0-9]+)?(?:/[a-z0-9]+(?:[._-][a-z0-9]+)*)+\Z', re.ASCII)
ID = re.compile(r'sha256:[0-9a-f]{64}\Z', re.ASCII)
ENV = {'PATH': '/usr/bin:/bin', 'HOME': '/nonexistent', 'LANG': 'C',
       'DOCKER_CONFIG': ROOT + '/docker'}
DEADLINE = None
# Keep below the frontend timeout, so a valid operation cannot outlive its request.
OPERATION_SECONDS = 540
PULL_SECONDS = 240
READINESS_SECONDS = 120
STAGE = 'request'  # Fixed names only: logged on the server, never sent to the SSH client.
OK = ('ok\n', 0)
UNRESOLVED_READY = ('unresolved deployment, service ready\n', 3)
UNRESOLVED_DOWN = ('unresolved deployment, service not ready\n', 3)


class Refused(Exception):
    pass


def trusted(path, directory=False, secret=False):
    """Reject links, untrusted owners, and writable components, including parents."""
    if not os.path.isabs(path) or os.path.normpath(path) != path:
        raise Refused()
    current = '/'
    parts = path.strip('/').split('/')
    for index, part in enumerate([''] + parts):
        if part:
            current = os.path.join(current, part)
        try:
            info = os.lstat(current)
        except OSError:
            raise Refused() from None
        last = index == len(parts)
        if info.st_uid != 0 or info.st_mode & 0o022 or stat.S_ISLNK(info.st_mode):
            raise Refused()
        if not last or directory:
            if not stat.S_ISDIR(info.st_mode):
                raise Refused()
        elif not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise Refused()
        if last and secret and info.st_mode & 0o077:
            raise Refused()


def read_small(path):
    trusted(path)
    try:
        with open(path, encoding='ascii') as source:
            data = source.read(16385)
    except OSError:
        raise Refused() from None
    if len(data) > 16384:
        raise Refused()
    return data


def run(args, timeout=30):
    if DEADLINE is not None:
        timeout = min(timeout, DEADLINE - time.monotonic())
        if timeout <= 0:
            raise Refused()
    result = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, env=ENV, timeout=timeout,
                            check=False)
    if result.returncode != 0 or len(result.stdout) > 4096:
        raise Refused()
    return result.stdout.decode('ascii').strip()


def compose(*args, timeout=30):
    return run([DOCKER, 'compose', '--project-name', PROJECT, '--project-directory',
                '/opt/mundo3d', '--env-file', STATE + '/image.env', '-f', COMPOSE, *args],
               timeout=timeout)


def current(repository):
    container = compose('ps', '-q', SERVICE)
    if not re.fullmatch(r'[0-9a-f]{64}', container, re.ASCII):
        raise Refused()
    info = run([DOCKER, 'inspect', '--format', '{{.State.Running}} {{.Image}} {{.Config.Image}}', container])
    fields = info.split(' ')
    if len(fields) != 3 or fields[0] != 'true' or not ID.fullmatch(fields[1]):
        raise Refused()
    prefix = repository + '@'
    if not fields[2].startswith(prefix) or not DIGEST.fullmatch(fields[2][len(prefix):]):
        raise Refused()
    expected_id = run([DOCKER, 'image', 'inspect', '--format', '{{.Id}}', fields[2]])
    if fields[1] != expected_id:
        raise Refused()
    return container, fields[2], fields[1]


def ready(container):
    # The check executes in the verified container, not on a public endpoint.
    script = "fetch('http://127.0.0.1:10000/health/ready',{signal:AbortSignal.timeout(5000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
    run([DOCKER, 'exec', container, 'node', '-e', script], timeout=10)


def approved(digest):
    # Exactly one approval: an older release cannot be redeployed once its successor is approved.
    if not DIGEST.fullmatch(digest) or read_small(ROOT + '/approved-digest') != digest + '\n':
        raise Refused()


def pin(repository):
    value = read_small(STATE + '/image.env')
    prefix = 'MUNDO3D_BACKEND_IMAGE=' + repository + '@'
    if not value.startswith(prefix) or not value.endswith('\n') or not DIGEST.fullmatch(value[len(prefix):-1]):
        raise Refused()
    return value[len('MUNDO3D_BACKEND_IMAGE='):-1]


def write_pin(target):
    staging = STATE + '/image.env.next'
    write_record(staging, os.O_CREAT | os.O_EXCL, 'MUNDO3D_BACKEND_IMAGE=' + target + '\n')
    os.replace(staging, STATE + '/image.env')
    sync_dir()


def write_record(path, flags, text):
    fd = os.open(path, os.O_WRONLY | flags | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        data = text.encode('ascii')
        if os.write(fd, data) != len(data):
            raise Refused()
        os.fsync(fd)
    finally:
        os.close(fd)


def enter(stage, marker=None):
    global STAGE
    STAGE = stage
    if marker is not None:
        write_record(marker, os.O_APPEND, 'stage=' + stage + '\n')


def wait_ready(repository, target):
    global DEADLINE
    if DEADLINE is None:
        raise Refused()
    previous_deadline = DEADLINE
    end = min(time.monotonic() + READINESS_SECONDS, previous_deadline)
    DEADLINE = end
    try:
        while time.monotonic() < end:
            container, actual, _ = current(repository)
            if actual != target:
                raise Refused()
            try:
                ready(container)
            except (Refused, subprocess.TimeoutExpired):
                remaining = end - time.monotonic()
                if remaining <= 0:
                    break
                time.sleep(min(2, remaining))
                continue
            # Reject replacement or image changes during the probe; same-ID restarts are not detected.
            verified, actual, _ = current(repository)
            if verified != container or actual != target or time.monotonic() >= end:
                raise Refused()
            return
        raise Refused()
    finally:
        DEADLINE = previous_deadline


def sync_dir():
    fd = os.open(STATE, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def verified_current(repository):
    selected = pin(repository)
    container, image, _ = current(repository)
    if image != selected:
        raise Refused()
    return container, image


def unresolved_health(repository):
    """Report whether the service answers without clearing the marker."""
    try:
        ready(current(repository)[0])
    except (Refused, subprocess.SubprocessError):
        return UNRESOLVED_DOWN
    return UNRESOLVED_READY


def deploy(repository, digest, marker):
    target = repository + '@' + digest
    enter('approval')
    approved(digest)
    if os.path.lexists(STATE + '/image.env.next'):
        raise Refused()
    enter('current')
    container, prior = verified_current(repository)
    if prior == target:
        ready(container)  # Repeated request: keep the recorded previous image.
        return OK
    # Pull before the fence: a registry failure leaves nothing to recover.
    enter('pull')
    run([DOCKER, 'pull', '--quiet', target], timeout=PULL_SECONDS)
    enter('approval')
    approved(digest)
    evidence = 'previous=' + prior + '\ntarget=' + target + '\n'
    # O_EXCL is the durable fail-closed fence before the service or its pin may change.
    enter('fence')
    write_record(marker, os.O_CREAT | os.O_EXCL, evidence)
    sync_dir()
    enter('pin', marker)
    write_pin(target)
    enter('up', marker)  # From here on, migrations may have started.
    compose('up', '-d', '--no-deps', SERVICE, timeout=120)
    enter('readiness', marker)
    wait_ready(repository, target)
    # Keep prior/target evidence after a confirmed success as well.
    enter('evidence', marker)
    evidence_path = STATE + '/last-deploy'
    if os.path.lexists(evidence_path):
        trusted(evidence_path, secret=True)
    write_record(evidence_path, os.O_CREAT | os.O_TRUNC, evidence)
    sync_dir()
    os.unlink(marker)
    sync_dir()
    return OK


def operate(argv):
    global DEADLINE
    DEADLINE = time.monotonic() + OPERATION_SECONDS
    enter('request')
    if not (argv == ['health'] or (len(argv) == 2 and argv[0] == 'deploy' and DIGEST.fullmatch(argv[1]))):
        raise Refused()
    if os.geteuid() != 0:
        raise Refused()
    enter('trust')
    for path in (ROOT, STATE, ROOT + '/docker'):
        trusted(path, directory=True)
    try:
        docker_config_entries = os.listdir(ROOT + '/docker')
    except OSError:
        raise Refused() from None
    if docker_config_entries:
        raise Refused()
    for path in (COMPOSE, DOCKER):
        trusted(path)
    trusted(RUNTIME, secret=True)  # Stat only: never read or print runtime secrets here.
    repository = read_small(ROOT + '/repository').removesuffix('\n')
    if not REPOSITORY.fullmatch(repository):
        raise Refused()
    lock_path = STATE + '/lock'
    trusted(lock_path, secret=True)  # A readable lock could be held by any local user.
    enter('lock')
    lock = os.open(lock_path, os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        marker = STATE + '/uncertain'
        if os.path.lexists(marker):
            enter('unresolved')
            if argv[0] != 'health':
                raise Refused()
            return unresolved_health(repository)
        if argv[0] == 'health':
            enter('health')
            ready(verified_current(repository)[0])
            return OK
        return deploy(repository, argv[1], marker)
    finally:
        os.close(lock)


def main():
    try:
        message, code = operate(sys.argv[1:])
    except (Refused, OSError, ValueError, UnicodeError, subprocess.SubprocessError):
        syslog.syslog('mundo3d-restricted-deploy: failed stage=' + STAGE)
        sys.stderr.write('request failed\n')
        return 1
    sys.stdout.write(message)
    return code


if __name__ == '__main__':
    raise SystemExit(main())
