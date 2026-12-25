# Mundo-3D media backup (Garage → pc-escritorio)

Daily encrypted, off-VPS copy of the Garage bucket `mundo-3d-media`. Same pull model as the
Engram VPS backup: the PC connects with a dedicated SSH key that can only run one forced
command, and the VPS holds no credentials for the backup destination.

```text
pc-escritorio timer ──ssh (forced command)──▶ VPS: mundo-3d-media-dump.sh
                                               └─ rclone (read-only Garage key) → tar on stdout
restic --stdin-from-command ◀────────────────────┘
~/Backups/restic-mundo-3d-media  ──pc-backup──▶ OneDrive (off-site)
```

| File | Where it runs | Purpose |
| --- | --- | --- |
| `vps/mundo-3d-media-dump.sh` | VPS `~/bin/` | Forced command. Copies the bucket with a pinned rclone image and the read-only key `mundo-3d-backup-ro`, then streams a tar with `objects/` and `SHA256SUMS`. |
| `pc/setup-first-time` | PC, once | Creates the SSH key and restic password, initializes the repo, runs both installers. Idempotent; prints no secret. |
| `pc/config.example` | PC, once | Template for `~/.config/mundo-3d-media-backup/config`: private addresses, port and user. The real file is never committed. |
| `pc/install-vps-side` | PC → VPS | Creates the read-only Garage key and stores its credentials only on the VPS (mode 600), installs the dump script, appends the restricted key to `authorized_keys`. |
| `pc/install-local` | PC | Installs scripts into `~/.local/bin` and the systemd user units. Does not enable timers. |
| `pc/mundo-3d-media-backup` | PC, daily 13:20 | Pulls the tar into restic (3 attempts), then `forget --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --prune`. Waits up to 10 minutes for a repository lock. |
| `pc/mundo-3d-media-backup-check` | PC, daily 14:20 | Starts the backup unit first when the latest snapshot is missing or older than 48 h, then `restic check --read-data-subset=25%`. Fails if that backup fails or the snapshot is still stale. |
| `pc/mundo-3d-media-restore-test` | PC, on demand | Restores the latest snapshot into a temporary directory and verifies every object against `SHA256SUMS`; optional expected hashes as arguments. |

On reinstall, the VPS installer stops if the existing SSH key has a different restriction line or duplicate entries, or if the Garage key's permissions differ from one read-only grant on `mundo-3d-media` with bucket creation disabled. It does not repair existing permissions automatically, with one exception: see "Rerun after a failed grant". To check this behavior without connecting to the VPS, run `node --test deploy/vps/media-backup/tests/*.test.js`.

Failures of either service raise a desktop notification (`mundo-3d-media-backup-notify@`).

After the PC has been off for more than 48 h both timers fire together. The check then starts
the backup unit (joining the catch-up run if one is already in progress) and judges freshness
afterwards, so it does not raise a false stale alert.

Object names may hold spaces, quotes and backslashes. A name with a line break (LF or CR) stops
the dump with an explicit error, because the busybox `sha256sum` in the rclone image cannot
record it in `SHA256SUMS`.

## Rerun after a failed grant

`pc/install-vps-side` stores the new key's credentials before granting it read access. If the
grant fails, it shows Garage's error and stops. Fix the cause and run it again: when the key
recorded in the credentials file has no permission on any bucket and cannot create buckets, the
read grant is retried. Any other mismatch (write, owner, extra buckets, bucket creation) is
still refused and left for you to resolve.

## Updating an existing installation

From an up-to-date checkout:

```bash
deploy/vps/media-backup/pc/install-local     # PC scripts and systemd units; timers stay as they are
deploy/vps/media-backup/pc/install-vps-side  # overwrites ~/bin/mundo-3d-media-dump.sh on the VPS
```

The second command copies the dump script on every successful run. It stops before copying if
the SSH key line or the Garage key permissions do not match, so check that it exits 0.

## Setup

```bash
install -D -m 600 deploy/vps/media-backup/pc/config.example ~/.config/mundo-3d-media-backup/config
"${EDITOR:-nano}" ~/.config/mundo-3d-media-backup/config  # fill in the real values
deploy/vps/media-backup/pc/setup-first-time
systemctl --user start mundo-3d-media-backup.service    # first snapshot
mundo-3d-media-restore-test                             # restore test
systemctl --user enable --now mundo-3d-media-backup.timer mundo-3d-media-backup-check.timer
```

Save `~/.config/restic-mundo-3d-media/password` in Bitwarden. Without it the repository cannot
be read; `~/Backups` is copied off-site by pc-backup, but the password is not.

## Restrictions and recovery

- The SSH key line is `restrict,from="<PC_ADDRESS>",command="/home/<VPS_USER>/bin/mundo-3d-media-dump.sh"`:
  no shell, no forwarding, only from pc-escritorio's Tailscale address.
- The Garage key `mundo-3d-backup-ro` has read permission on `mundo-3d-media` only. Revoke it
  with `garage key delete mundo-3d-backup-ro` and remove the line from `authorized_keys`.
- To restore objects into Garage, extract a snapshot (`restic dump --tag mundo-3d-media latest
  /mundo-3d-media.tar | tar -x`) and upload `objects/` with a read-write key, for example the
  backend key `mundo-3d-app`.
