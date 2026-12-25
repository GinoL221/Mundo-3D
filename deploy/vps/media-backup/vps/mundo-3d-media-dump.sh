#!/bin/sh
# Forced SSH command for the media backup key. Streams a tar of the Garage
# bucket `mundo-3d-media` to stdout and nothing else; any argument sent by the
# client (SSH_ORIGINAL_COMMAND) is ignored.
#
# The tar holds `objects/` (the bucket keys as paths) and `SHA256SUMS`.
# Credentials for the read-only key `mundo-3d-backup-ro` live only on the VPS in
# $CREDENTIALS (RCLONE_CONFIG_GARAGE_ACCESS_KEY_ID / _SECRET_ACCESS_KEY).
set -eu

CREDENTIALS="$HOME/.config/mundo-3d-media-backup/garage-ro.env"
# rclone v1.76.0 (image created 2026-11-06).
IMAGE="rclone/rclone@sha256:7cbeec24a44f206067597c0368be4de90ae19a64d5113c7d1938bd737a81e466"

[ -r "$CREDENTIALS" ] || { echo "mundo-3d-media-dump: missing $CREDENTIALS" >&2; exit 1; }

exec docker run --rm -i \
  --network web \
  --env-file "$CREDENTIALS" \
  -e RCLONE_CONFIG_GARAGE_TYPE=s3 \
  -e RCLONE_CONFIG_GARAGE_PROVIDER=Other \
  -e RCLONE_CONFIG_GARAGE_ENDPOINT=http://garage:3900 \
  -e RCLONE_CONFIG_GARAGE_REGION=garage \
  -e RCLONE_CONFIG_GARAGE_FORCE_PATH_STYLE=true \
  --memory 256m --pids-limit 128 --cap-drop ALL --security-opt no-new-privileges \
  --entrypoint sh "$IMAGE" -c '
set -eu
stage=/tmp/stage
mkdir -p "$stage/objects"
rclone copy garage:mundo-3d-media "$stage/objects" --retries 3 --s3-no-check-bucket -q
cd "$stage"
# busybox sha256sum does not escape line breaks, so such a name would corrupt SHA256SUMS.
nl="
"
cr=$(printf "\r")
[ -z "$(find objects -path "*$nl*" -o -path "*$cr*")" ] || { echo "mundo-3d-media-dump: an object name contains a line break" >&2; exit 1; }
# NUL-delimited: object names may hold blanks, quotes and backslashes.
find objects -type f -print0 | sort -z > files.txt
[ -s files.txt ] || { echo "mundo-3d-media-dump: bucket listing is empty" >&2; exit 1; }
xargs -0 sha256sum < files.txt > SHA256SUMS
rm files.txt
tar -cf - SHA256SUMS objects
'
