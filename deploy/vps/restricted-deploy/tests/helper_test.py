import contextlib
import fcntl
import importlib.util
import io
import os
import pathlib
import runpy
import signal
import stat
import subprocess
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('helper', pathlib.Path(__file__).resolve().parents[1] / 'helper.py')
assert SPEC is not None and SPEC.loader is not None
h = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(h)
A = 'sha256:' + 'a' * 64
B = 'sha256:' + 'b' * 64
IMAGE_ID = 'sha256:' + 'c' * 64
REPO = 'docker.io/example/mundo-3d-backend'
CID = 'd' * 64


class HelperTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        base = pathlib.Path(self.tmp.name)
        (base / 'docker').mkdir()
        (base / 'repository').write_text(REPO + '\n')
        (base / 'approved-digests').write_text(B + '\n')
        (base / 'image.env').write_text('MUNDO3D_BACKEND_IMAGE=' + REPO + '@' + A + '\n')
        (base / 'lock').touch()
        self.base = base
        self.patches = [patch.object(h, 'ROOT', str(base)), patch.object(h, 'STATE', str(base)),
                        patch.object(h, 'COMPOSE', str(base / 'compose')),
                        patch.object(h, 'RUNTIME', str(base / 'runtime')),
                        patch.object(h.os, 'geteuid', return_value=0), patch.object(h, 'trusted')]
        for p in self.patches:
            p.start()
            self.addCleanup(p.stop)
        self.calls = []
        self.actual = REPO + '@' + A
        def compose(*args, **kwargs):
            self.calls.append((args, kwargs))
            if args[0] == 'ps':
                return CID
            if args[0] == 'up':
                self.actual = REPO + '@' + B
            return ''
        def run(args, **kwargs):
            self.calls.append((tuple(args), kwargs))
            if args[1] == 'inspect':
                return 'true ' + IMAGE_ID + ' ' + self.actual
            if args[1:3] == ['image', 'inspect']:
                return IMAGE_ID
            return ''
        self.cp = patch.object(h, 'compose', side_effect=compose)
        self.rp = patch.object(h, 'run', side_effect=run)
        self.cp.start()
        self.rp.start()
        self.addCleanup(self.cp.stop)
        self.addCleanup(self.rp.stop)

    def test_grammar_and_approval_are_nonmutating(self):
        for args in [[], ['health', 'x'], ['deploy'], ['deploy', A], ['deploy', B.upper()], ['deploy', B, 'x']]:
            with self.subTest(args=args), self.assertRaises(h.Refused):
                h.operate(args)
        self.assertEqual(self.calls, [])
        self.assertFalse((self.base / 'uncertain').exists())

    def test_public_helper_rejections_leave_state_and_calls_unchanged(self):
        for args in [['deploy', A], ['deploy', B + 'x'], ['health', 'extra']]:
            before = {p.name: p.read_bytes() for p in self.base.iterdir() if p.is_file()}
            out, err = io.StringIO(), io.StringIO()
            with self.subTest(args=args), patch.object(h.sys, 'argv', ['helper.py', *args]), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                self.assertEqual(h.main(), 1)
            self.assertEqual(out.getvalue(), '')
            self.assertEqual(err.getvalue(), 'request failed\n')
            self.assertEqual(self.calls, [])
            self.assertEqual({p.name: p.read_bytes() for p in self.base.iterdir() if p.is_file()}, before)

    def test_deploy_persists_pin_and_compose_uses_pin_file(self):
        h.operate(['deploy', B])
        self.assertEqual((self.base / 'image.env').read_text(), 'MUNDO3D_BACKEND_IMAGE=' + REPO + '@' + B + '\n')
        self.cp.stop()
        h.compose('ps', '-q', h.SERVICE)
        self.assertIn(str(self.base / 'image.env'), self.calls[-1][0])
        self.assertNotIn(str(self.base / 'runtime'), self.calls[-1][0])
        self.cp.start()

    def test_readiness_retries_without_redeploying(self):
        with patch.object(h, 'ready', side_effect=[h.Refused(), None]) as ready, patch('time.sleep'):
            h.operate(['deploy', B])
        self.assertEqual(ready.call_count, 2)
        self.assertEqual([c[0][0] for c in self.calls].count('up'), 1)
        self.assertFalse((self.base / 'uncertain').exists())

    def test_readiness_expiry_retains_marker_and_does_not_retry_up(self):
        with patch.object(h, 'READINESS_SECONDS', 0), self.assertRaises(h.Refused):
            h.operate(['deploy', B])
        self.assertTrue((self.base / 'uncertain').exists())
        self.assertEqual([c[0][0] for c in self.calls].count('up'), 1)
        self.assertEqual((self.base / 'image.env').read_text(), 'MUNDO3D_BACKEND_IMAGE=' + REPO + '@' + B + '\n')

    def test_readiness_expires_after_unready_attempts(self):
        clock = [0.0]
        def advance(seconds):
            clock[0] += seconds
        with patch.object(h.time, 'monotonic', side_effect=lambda: clock[0]), patch.object(h.time, 'sleep', side_effect=advance), patch.object(h, 'READINESS_SECONDS', 5), patch.object(h, 'ready', side_effect=h.Refused()) as ready, self.assertRaises(h.Refused):
            h.operate(['deploy', B])
        self.assertEqual(clock[0], 5)
        self.assertEqual(ready.call_count, 3)
        self.assertTrue((self.base / 'uncertain').exists())
        self.assertEqual([c[0][0] for c in self.calls].count('up'), 1)

    def test_pin_write_failure_preserves_fence_and_previous_pin(self):
        with patch.object(h.os, 'replace', side_effect=OSError('fixture')), self.assertRaises(OSError):
            h.operate(['deploy', B])
        self.assertTrue((self.base / 'uncertain').exists())
        self.assertEqual((self.base / 'image.env').read_text(), 'MUNDO3D_BACKEND_IMAGE=' + REPO + '@' + A + '\n')
        self.assertNotIn('pull', [c[0][0] for c in self.calls])

    def test_approval_revoked_before_fence_causes_no_mutation(self):
        old = h.current
        def revoke(repository):
            result = old(repository)
            (self.base / 'approved-digests').write_text(A + '\n')
            return result
        with patch.object(h, 'current', side_effect=revoke), self.assertRaises(h.Refused):
            h.operate(['deploy', B])
        self.assertFalse((self.base / 'uncertain').exists())
        self.assertEqual((self.base / 'image.env').read_text(), 'MUNDO3D_BACKEND_IMAGE=' + REPO + '@' + A + '\n')
        self.assertNotIn('pull', [c[0][0] for c in self.calls])

    def test_approval_revoked_during_pull_blocks_up_and_preserves_marker(self):
        old = h.compose.side_effect
        def revoke(*args, **kwargs):
            result = old(*args, **kwargs)
            if args[0] == 'pull':
                (self.base / 'approved-digests').write_text(A + '\n')
            return result
        h.compose.side_effect = revoke
        with self.assertRaises(h.Refused):
            h.operate(['deploy', B])
        self.assertTrue((self.base / 'uncertain').exists())
        self.assertNotIn('up', [c[0][0] for c in self.calls])

    def test_health_and_deploy_verify_image_and_readiness(self):
        h.operate(['health'])
        self.assertFalse((self.base / 'uncertain').exists())
        h.operate(['deploy', B])
        self.assertFalse((self.base / 'uncertain').exists())
        self.assertEqual((self.base / 'last-deploy').read_text(), 'previous=' + REPO + '@' + A + '\ntarget=' + REPO + '@' + B + '\n')
        operations = [c[0][0] for c in self.calls]
        self.assertIn('pull', operations)
        self.assertIn('up', operations)
        execs = [c for c in self.calls if c[0][:2] == (h.DOCKER, 'exec')]
        self.assertEqual(len(execs), 2)
        self.assertEqual(execs[-1][0][2], CID)

    def test_failure_after_marker_retains_evidence_and_blocks_health(self):
        old = h.compose.side_effect
        def fail(*args, **kwargs):
            if args[0] == 'pull':
                raise subprocess.TimeoutExpired('docker', 120)
            return old(*args, **kwargs)
        h.compose.side_effect = fail
        with self.assertRaises(subprocess.TimeoutExpired):
            h.operate(['deploy', B])
        self.assertEqual((self.base / 'uncertain').read_text(), 'previous=' + REPO + '@' + A + '\ntarget=' + REPO + '@' + B + '\n')
        count = len(self.calls)
        with self.assertRaises(h.Refused):
            h.operate(['health'])
        self.assertEqual(len(self.calls), count)

    def test_nonempty_docker_config_is_rejected_without_calls(self):
        (self.base / 'docker' / 'config.json').write_text('untrusted fixture')
        with self.assertRaises(h.Refused):
            h.operate(['deploy', B])
        self.assertEqual(self.calls, [])
        self.assertFalse((self.base / 'uncertain').exists())

    def test_compose_uses_fixed_arguments(self):
        self.cp.stop()
        h.compose('pull', h.SERVICE, timeout=120)
        self.assertEqual(self.calls[-1], ((h.DOCKER, 'compose', '--project-name', 'mundo-3d', '--project-directory', '/opt/mundo3d', '--env-file', str(self.base / 'image.env'), '-f', str(self.base / 'compose'), 'pull', h.SERVICE), {'timeout': 120}))
        self.cp.start()

    def test_lock_is_nonblocking(self):
        with open(self.base / 'lock', 'r+') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaises(BlockingIOError):
                h.operate(['deploy', B])
        self.assertEqual(self.calls, [])
        self.assertFalse((self.base / 'uncertain').exists())

    def test_wrong_running_image_fails_before_mutation(self):
        self.actual = REPO + '@' + 'not-a-digest'
        with self.assertRaises(h.Refused):
            h.operate(['deploy', B])
        self.assertFalse((self.base / 'uncertain').exists())
        self.assertNotIn('pull', [c[0][0] for c in self.calls])

    def test_interrupted_mutation_retains_marker(self):
        old = h.compose.side_effect
        def interrupt(*args, **kwargs):
            if args[0] == 'up':
                raise KeyboardInterrupt()
            return old(*args, **kwargs)
        h.compose.side_effect = interrupt
        with self.assertRaises(KeyboardInterrupt):
            h.operate(['deploy', B])
        self.assertTrue((self.base / 'uncertain').exists())

    def test_process_killed_after_fence_blocks_later_public_health(self):
        ready_read, ready_write = os.pipe()
        child = os.fork()
        if child == 0:
            os.close(ready_read)
            old = h.compose.side_effect
            def pause(*args, **kwargs):
                if args[0] == 'pull':
                    os.write(ready_write, b'1')
                    signal.pause()
                return old(*args, **kwargs)
            h.compose.side_effect = pause
            try:
                h.operate(['deploy', B])
            finally:
                os._exit(1)
        os.close(ready_write)
        try:
            self.assertEqual(os.read(ready_read, 1), b'1')
            os.kill(child, signal.SIGKILL)
            _, status = os.waitpid(child, 0)
            self.assertTrue(os.WIFSIGNALED(status))
            self.assertEqual(os.WTERMSIG(status), signal.SIGKILL)
        finally:
            os.close(ready_read)
        self.assertEqual((self.base / 'uncertain').read_text(), 'previous=' + REPO + '@' + A + '\ntarget=' + REPO + '@' + B + '\n')
        out, err = io.StringIO(), io.StringIO()
        with patch.object(h.sys, 'argv', ['helper.py', 'health']), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            self.assertEqual(h.main(), 1)
        self.assertEqual(out.getvalue(), '')
        self.assertEqual(err.getvalue(), 'request failed\n')
        self.assertEqual(self.calls, [])
        self.assertTrue((self.base / 'uncertain').exists())

    def test_frontend_rejected_requests_never_call_sudo_or_change_state(self):
        frontend = pathlib.Path(__file__).resolve().parents[1] / 'frontend.py'
        for command in ['', 'health ', 'health; id', 'deploy', 'deploy ' + B + ' extra']:
            before = {p.name: p.read_bytes() for p in self.base.iterdir() if p.is_file()}
            out, err = io.StringIO(), io.StringIO()
            with self.subTest(command=command), patch.dict(os.environ, {'SSH_ORIGINAL_COMMAND': command}, clear=True), patch.object(h.sys, 'argv', [str(frontend)]), patch.object(subprocess, 'run') as call, contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), self.assertRaises(SystemExit) as exit_code:
                runpy.run_path(str(frontend), run_name='__main__')
            self.assertEqual(exit_code.exception.code, 2)
            self.assertEqual(out.getvalue(), '')
            self.assertEqual(err.getvalue(), 'invalid request\n')
            call.assert_not_called()
            self.assertEqual({p.name: p.read_bytes() for p in self.base.iterdir() if p.is_file()}, before)
            self.assertEqual(self.calls, [])

    def test_wrong_target_after_mutation_retains_marker(self):
        old = h.compose.side_effect
        def wrong(*args, **kwargs):
            result = old(*args, **kwargs)
            if args[0] == 'up':
                self.actual = REPO + '@' + A
            return result
        h.compose.side_effect = wrong
        with self.assertRaises(h.Refused):
            h.operate(['deploy', B])
        self.assertTrue((self.base / 'uncertain').exists())

    def test_trust_rejects_untrusted_parent_and_symlink(self):
        trust_patch = self.patches[-1]
        trust_patch.stop()
        good_dir = SimpleNamespace(st_uid=0, st_mode=stat.S_IFDIR | 0o755, st_nlink=1)
        good_file = SimpleNamespace(st_uid=0, st_mode=stat.S_IFREG | 0o600, st_nlink=1)
        link = SimpleNamespace(st_uid=0, st_mode=stat.S_IFLNK | 0o777, st_nlink=1)
        bad_dir = SimpleNamespace(st_uid=0, st_mode=stat.S_IFDIR | 0o775, st_nlink=1)
        for parent, leaf in [(bad_dir, good_file), (good_dir, link), (good_dir, SimpleNamespace(st_uid=1000, st_mode=stat.S_IFREG | 0o600, st_nlink=1))]:
            with patch.object(h.os, 'lstat', side_effect=[good_dir, parent, leaf]), self.assertRaises(h.Refused):
                h.trusted('/parent/file')
        trust_patch.start()

    def test_subprocess_environment_and_timeout(self):
        self.rp.stop()
        with patch.object(h.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, b'')) as call:
            h.run(['/usr/bin/docker', 'version'], image=REPO + '@' + B)
        kwargs = call.call_args.kwargs
        self.assertEqual(kwargs['env'], {**h.ENV, 'MUNDO3D_BACKEND_IMAGE': REPO + '@' + B})
        self.assertEqual(kwargs['timeout'], 30)
        self.assertEqual(kwargs['stderr'], subprocess.DEVNULL)
        self.rp.start()

    def test_subprocess_deadline_caps_timeout(self):
        self.rp.stop()
        with patch.object(h, 'DEADLINE', 105.0), patch.object(h.time, 'monotonic', return_value=100.0), patch.object(h.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, b'')) as call:
            h.run(['/usr/bin/docker', 'version'], timeout=30)
        self.assertEqual(call.call_args.kwargs['timeout'], 5)
        self.rp.start()

    def test_frontend_valid_requests_use_fixed_sudo_and_hide_output(self):
        frontend = pathlib.Path(__file__).resolve().parents[1] / 'frontend.py'
        for command, result, code, output, error in [
            ('health', subprocess.CompletedProcess([], 0, b'ok\n'), 0, 'ok\n', ''),
            ('deploy ' + B, subprocess.CompletedProcess([], 1, b'secret fixture'), 1, '', 'request failed\n'),
            ('health', subprocess.CompletedProcess([], 0, b'ok\nsecret fixture'), 1, '', 'request failed\n'),
        ]:
            out, err = io.StringIO(), io.StringIO()
            with self.subTest(command=command), patch.dict(h.os.environ, {'SSH_ORIGINAL_COMMAND': command, 'DOCKER_HOST': 'evil', 'PYTHONPATH': '/evil'}, clear=True), patch.object(h.sys, 'argv', [str(frontend)]), patch.object(subprocess, 'run', return_value=result) as call, contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), self.assertRaises(SystemExit) as exit_code:
                runpy.run_path(str(frontend), run_name='__main__')
            self.assertEqual(exit_code.exception.code, code)
            self.assertEqual(out.getvalue(), output)
            self.assertEqual(err.getvalue(), error)
            self.assertEqual(call.call_args.args[0], ['/usr/bin/sudo', '-n', '/usr/bin/python3', '-I', '/usr/local/lib/mundo3d-restricted-deploy/helper.py', *command.split(' ')])
            self.assertEqual(call.call_args.kwargs['env'], {'PATH': '/usr/bin:/bin', 'LANG': 'C'})
            self.assertEqual(call.call_args.kwargs['timeout'], 600)

    def test_public_helper_hides_errors(self):
        with patch.object(h, 'operate', side_effect=OSError('secret fixture')), patch.object(h.sys, 'argv', ['helper.py', 'health']):
            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                self.assertEqual(h.main(), 1)
            self.assertEqual(out.getvalue(), '')
            self.assertEqual(err.getvalue(), 'request failed\n')


if __name__ == '__main__':
    unittest.main()
