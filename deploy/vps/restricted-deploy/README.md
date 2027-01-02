# Restricted deployment interface

Lets one SSH key on the PC deploy the backend image that an administrator approved on the VPS,
and nothing else. It accepts exactly `health` or
`deploy sha256:<64 lowercase hexadecimal characters>` through a forced SSH command.
The client receives only one of the fixed results below; neither Docker output nor runtime
configuration is returned. The root helper independently checks its arguments and an
administrator-controlled repository and approved digest. It does not confirm a backup,
review image provenance, or approve migrations.

| Result | Exit | Meaning |
| --- | --- | --- |
| `ok` | 0 | The service answers and runs the pinned image; after `deploy`, the requested one |
| `unresolved deployment, service ready` | 3 | `health` only: an earlier deployment needs review; the running container answers, whichever image it has |
| `unresolved deployment, service not ready` | 3 | `health` only: same, and the service does not answer |
| `request failed` | 1 | Refused or failed; the stage is in the server log |
| `invalid request` | 2 | Not one of the two accepted commands |

## Separate approval and host review required

Before any installation, an operator must review the code and explicitly approve installation,
then validate real SSH, sudo, Docker, Compose and the existing project identity on the host.
The local tests use mocks and do not prove those controls work on a VPS. Do not use the
media-backup account or give this account Docker-group membership or general sudo.

The interface assumes Python 3.9+ at `/usr/bin/python3`, sudo at `/usr/bin/sudo`,
Docker at `/usr/bin/docker`, a trusted Docker Compose plugin, Linux `flock`, and the backend
image's Node runtime. The installer adds no packages. All executable files,
interpreter and libraries, Docker/plugin configuration, Compose file, runtime file and each
parent directory must be root-owned, not group/world writable, and not symlinks. The helper
requires a regular, single-link runtime file with no group/world permissions; it never reads
or prints that file itself. Docker/Compose necessarily reads it. Protect the Docker daemon,
its socket, and the account's SSH configuration independently.

The fixed host layout is:

| Path | Purpose |
| --- | --- |
| `/usr/local/lib/mundo3d-restricted-deploy/{frontend.py,helper.py}` | Root-owned reviewed programs |
| `/etc/mundo3d/restricted-deploy/repository` | One lowercase fully qualified image repository, no tag or digest |
| `/etc/mundo3d/restricted-deploy/approved-digest` | The single approved `sha256:` digest, one line |
| `/etc/mundo3d/restricted-deploy/docker/` | Empty, root-controlled Docker client configuration directory (no registry credentials) |
| `/opt/mundo3d/compose.yaml`, `/opt/mundo3d/.env` | Fixed trusted Compose and existing runtime files |
| `/var/lib/mundo3d/restricted-deploy/lock` | Pre-created root-owned regular lock file, mode `0600` |
| `/var/lib/mundo3d/restricted-deploy/image.env` | Root-owned nonsecret Compose interpolation pin |
| `/var/lib/mundo3d/restricted-deploy/image.env.next` | Exclusive staging file for atomic pin replacement |
| `/var/lib/mundo3d/restricted-deploy/uncertain` | Fail-closed operation fence: prior/target images and stages reached |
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
2. A separate administrator approves the digest by replacing the single line in the
   root-owned `approved-digest` while holding the same exclusive lock used by deployments.
   Only one digest can be approved, so the SSH key cannot return to an older release. The
   approval is not consumed: before **every** deployment a person must separately confirm a
   usable backup. It is neither backup confirmation nor a single-use token.
3. Send the exact command. Under a nonblocking exclusive lock, the helper:
   1. Checks the approval and that the running image matches the pin. If the requested image
      is already running, it only checks readiness and changes nothing.
   2. Pulls the image, for at most 240 seconds, and checks the approval again. A failure up
      to here changes neither the service nor the pin, and the command can be sent again.
   3. Writes the `uncertain` fence, replaces the pin and starts only the fixed service.
   4. Polls readiness for at most 120 seconds, rechecking the container and image. It never
      repeats the start.

   Subprocesses share a 540-second deadline; the SSH frontend stops waiting after 600
   seconds without stopping the helper. An interrupted or timed-out operation can leave
   Docker work in progress: send `health` and inspect rather than retrying.
4. On any failure or interruption after the fence, stop. Further deployments are refused and
   `health` reports the unresolved state without clearing it. Read `uncertain` as root: its
   last `stage=` line is the last stage entered. From `stage=up` on, migrations may have run.
   Inspect the container, image, migrations and backup before separately authorizing recovery
   and manual removal of the marker and any leftover `image.env.next`. There is no automatic
   retry, rollback or demo bootstrap. A success records `last-deploy`.

Every failure inside the helper also logs `mundo3d-restricted-deploy: failed stage=<name>`
to the server's syslog, with no other detail.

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
The read-only service status operation is:

```sh
sudo /usr/bin/flock -n /var/lib/mundo3d/restricted-deploy/lock /usr/bin/env -i \
  PATH=/usr/bin:/bin HOME=/nonexistent LANG=C \
  DOCKER_CONFIG=/etc/mundo3d/restricted-deploy/docker \
  /usr/bin/docker compose --project-name mundo-3d --project-directory /opt/mundo3d \
  --env-file /var/lib/mundo3d/restricted-deploy/image.env \
  -f /opt/mundo3d/compose.yaml ps
```

To apply an authorized change to the runtime file, such as a demo setting, check the marker
inside the same lock. It exits without starting anything when the lock is taken or the marker
exists:

```sh
sudo /usr/bin/flock -n /var/lib/mundo3d/restricted-deploy/lock /bin/sh -c '
  test ! -e /var/lib/mundo3d/restricted-deploy/uncertain || exit 1
  exec /usr/bin/env -i PATH=/usr/bin:/bin HOME=/nonexistent LANG=C \
    DOCKER_CONFIG=/etc/mundo3d/restricted-deploy/docker \
    /usr/bin/docker compose --project-name mundo-3d --project-directory /opt/mundo3d \
    --env-file /var/lib/mundo3d/restricted-deploy/image.env \
    -f /opt/mundo3d/compose.yaml up -d --no-deps mundo-3d-backend'
```

Only an authorized operator may select another Compose operation, after its own safety
review. Never use these examples as approval to deploy, recover, or change the pin.
Human intervention after a failure must reconcile the marker, staging file, persistent pin,
actual running image, migration state and backup before separately authorizing recovery.

## Daily use

On the VPS, a person with a recent database backup approves one image:

```sh
sudo mundo3d approve sha256:<digest>
```

On the PC, the deployment key installs it and waits until the backend is ready:

```sh
deploy/vps/restricted-deploy/pc/mundo3d-deploy deploy sha256:<digest>
```

| Command on the VPS | Use |
| --- | --- |
| `sudo mundo3d status` | Selected and approved images, unresolved deployment and health |
| `sudo mundo3d approve <digest>` | Asks for the backup confirmation and approves that single image |
| `sudo mundo3d config` | Edits the runtime settings, asks, restarts and checks the backend |
| `sudo mundo3d config previous` | Returns to the last settings that worked |
| `sudo mundo3d uninstall` | Returns to the plain Compose stack |

## Installation

It changes accounts and permissions on the VPS, so a person reviews it and runs it once, in a
terminal of the PC:

```sh
deploy/vps/restricted-deploy/pc/install-on-vps
```

It creates the key, copies the files and checks the server without changing it. Then it shows the
plan and installs only after typing `INSTALL`. `install.sh` on the VPS:

- Copies the runtime settings to `/opt/mundo3d`, readable only by root. The old copy stays in the
  stack directory, unused, until a person deletes it.
- Renames the old `compose.yaml`, so plain Compose cannot bring an old image back.
- Creates the account `mundo3d-deploy`, without password or Docker access. Its key works only from
  the PC address and only for the two commands.
- Does not restart the backend. If a step fails, it undoes everything.

`sudo mundo3d uninstall` keeps later settings and the running image, and does not restart the
backend. If it is interrupted, run it again.

## Local validation

`node --test deploy/vps/restricted-deploy/tests/interface.test.js` runs public grammar checks
and mocked Python fixtures. The tests use disposable files and mock processes; they do not
contact a VPS or prove actual SSH/sudo/Docker isolation. Run them in an isolated environment.
