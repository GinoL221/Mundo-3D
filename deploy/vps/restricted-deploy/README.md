# Restricted deployment interface — local preparation only

This is **not installed or authorized for production**. It accepts exactly `health` or
`deploy sha256:<64 lowercase hexadecimal characters>` through a forced SSH command.
The client receives only `ok` or a fixed failure; neither Docker output nor runtime
configuration is returned. The root helper independently checks its arguments and an
administrator-controlled repository and digest allowlist. It does not confirm a backup,
review image provenance, or approve migrations.

## Separate approval and host review required

Before any installation, an operator must review the code and explicitly approve installation,
then validate real SSH, sudo, Docker, Compose and the existing project identity on the host.
The local tests use mocks and do not prove those controls work on a VPS. Do not use the
media-backup account or give this account Docker-group membership or general sudo.

The proposed interface assumes Python 3.9+ at `/usr/bin/python3`, sudo at `/usr/bin/sudo`,
Docker at `/usr/bin/docker`, a trusted Docker Compose plugin, Linux `flock`, and the backend
image's Node runtime. No packages are installed by this preparation. All executable files,
interpreter and libraries, Docker/plugin configuration, Compose file, runtime file and each
parent directory must be root-owned, not group/world writable, and not symlinks. The helper
requires a regular, single-link runtime file with no group/world permissions; it never reads
or prints that file itself. Docker/Compose necessarily reads it. Protect the Docker daemon,
its socket, and the account's SSH configuration independently.

The fixed host layout to be reviewed is:

| Path | Purpose |
| --- | --- |
| `/usr/local/lib/mundo3d-restricted-deploy/{frontend.py,helper.py}` | Root-owned reviewed programs |
| `/etc/mundo3d/restricted-deploy/repository` | One lowercase fully qualified image repository, no tag or digest |
| `/etc/mundo3d/restricted-deploy/approved-digests` | One approved `sha256:` digest per line |
| `/etc/mundo3d/restricted-deploy/docker/` | Empty, root-controlled Docker client configuration directory (no registry credentials) |
| `/opt/mundo3d/compose.yaml`, `/opt/mundo3d/.env` | Fixed trusted Compose and existing runtime files |
| `/var/lib/mundo3d/restricted-deploy/lock` | Pre-created root-owned regular lock file |
| `/var/lib/mundo3d/restricted-deploy/image.env` | Root-owned nonsecret Compose interpolation pin |
| `/var/lib/mundo3d/restricted-deploy/image.env.next` | Exclusive staging file for atomic pin replacement |
| `/var/lib/mundo3d/restricted-deploy/uncertain` | Fail-closed operation fence and prior/target evidence |
| `/var/lib/mundo3d/restricted-deploy/last-deploy` | Prior/target evidence after a confirmed success |

The hard-coded Compose project is `mundo-3d`, service is `mundo-3d-backend`, and project
directory is `/opt/mundo3d`. The actual deployed project name, paths, image repository,
container identity and Compose behavior must be verified before authorizing installation;
relocating files or changing a project name can create another stack. The root-controlled
Compose file must be the reviewed backend-only configuration and must not introduce arbitrary
commands, mounts, additional dependencies, or interpolation from untrusted sources. The
runtime file must remain managed separately and is never rewritten by this interface.
Before any future installation, initialize the nonsecret `image.env` to exactly one line,
`MUNDO3D_BACKEND_IMAGE=<approved-repository>@sha256:<64-lowercase-hex-digest>`, matching
the currently running image. The helper refuses a missing, malformed, untrusted, or mismatched
pin. It passes this file explicitly to Compose for interpolation; Compose still supplies the
separate runtime file to the container. Do not put secrets or additional variables in the pin.

A future installation review must constrain the SSH key with `restrict` and an absolute
forced command invoking `/usr/bin/python3 -I` on the root-owned frontend. Independently,
its sudoers rule must permit **only** `/usr/bin/python3 -I` with the absolute helper path
and arguments, without a password or a shell; test sudo argument matching on the actual sudo
version. The helper rejects every argument other than its grammar even if invoked directly.
Disable caller-controlled SSH environment and forwarding; verify all other keys, account
groups, startup files and sudo rules cannot grant broader access. Review and protect the
entire executable and configuration trust chain, including Docker CLI plugins. These are
review requirements, not installation instructions or authorization.

## Per-deployment human gates

1. A person confirms a usable backup and reviews image provenance, content, compatibility,
   and migrations. A digest, successful health check, or allowlist entry is not that approval.
2. A separate administrator explicitly approves the digest by updating the root-owned
   allowlist while holding the same exclusive lock used by deployments. This administrative
   action is not exposed through SSH deployment commands; an administrator must not change
   approvals concurrently with an operation. Approvals are reusable: before **every** deployment a person must separately confirm a
   usable backup. The allowlist is neither backup confirmation nor a single-use token.
3. Send the exact command. Under a nonblocking exclusive lock, the helper checks the current
   running image and rechecks approval before the mutation fence. It fsyncs prior/target
   evidence, atomically replaces and fsyncs the pin, pulls, rechecks approval, and starts only
   the fixed service. It polls readiness for at most 120 seconds, rechecking the intended
   container and image; it never repeats pull or up. Every subprocess is bounded by both its
   own timeout and a 540-second monotonic operation deadline; the SSH frontend waits 600
   seconds. An interrupted or timed-out operation can leave Docker work in progress: stop and
   inspect rather than retrying.
4. On any failure or interruption after the fence, stop. An operator must inspect the
   `uncertain` evidence, actual container/image and migration/backup state before separately
   authorizing recovery and manual marker removal. Health does not clear the marker. There is
   no automatic retry, rollback or demo bootstrap. A helper success records `last-deploy`.

The marker is a local crash fence, not a substitute for reliable storage, external audit, or
operator incident handling. A host crash or filesystem I/O failure during the final marker
removal requires independent inspection; do not assume the marker alone proves a safe state.

## Canonical manual Compose context after installation

Once separately installed, all authorized manual Compose operations must use this exact
project, file, pin, and clean interpolation environment; ordinary `docker compose` can read
the old runtime-file pin and revert the selected image. Before any mutating operation, acquire
the same lock and then inspect the uncertain marker while holding it; if present, stop for
separately authorized recovery. Keep the lock through the operation: checking the marker
before acquiring the lock is not sufficient. Do not print Compose configuration or logs.
For example, the read-only service status operation is:

```sh
sudo /usr/bin/flock -n /var/lib/mundo3d/restricted-deploy/lock /usr/bin/env -i \
  PATH=/usr/bin:/bin HOME=/nonexistent LANG=C \
  DOCKER_CONFIG=/etc/mundo3d/restricted-deploy/docker \
  /usr/bin/docker compose --project-name mundo-3d --project-directory /opt/mundo3d \
  --env-file /var/lib/mundo3d/restricted-deploy/image.env \
  -f /opt/mundo3d/compose.yaml ps
```

Only an authorized operator may select another Compose operation, after its own safety
review. Never use this status example as approval to deploy, recover, or change the pin.
Human intervention after a failure must reconcile the marker, staging file, persistent pin,
actual running image, migration state and backup before separately authorizing recovery.

## Local validation

`node --test deploy/vps/restricted-deploy/tests/interface.test.js` runs public grammar checks
and mocked Python fixtures. The tests use disposable files and mock processes; they do not
contact a VPS or prove actual SSH/sudo/Docker isolation. Run them in an isolated environment.
