#!/bin/bash -p
# Installs the restricted deployment interface on the VPS. Run as root from this directory.
#   install.sh --stack DIR --from ADDRESS            checks only, changes nothing
#   install.sh --stack DIR --from ADDRESS --apply    installs without restarting the backend
#   install.sh --stack DIR --uninstall               returns to the plain Compose stack;
#                                                    once installed: sudo mundo3d uninstall
# Never prints the runtime file.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
umask 077

ACCOUNT=mundo3d-deploy
SERVICE=mundo-3d-backend
PROJECT=mundo-3d
LIB=/usr/local/lib/mundo3d-restricted-deploy
CONF=/etc/mundo3d
STATE=/var/lib/mundo3d
APP=/opt/mundo3d
SUDOERS=/etc/sudoers.d/mundo3d-restricted-deploy
ADMIN=/usr/local/sbin/mundo3d
PARKED=compose.yaml.before-restricted-deploy

here=$(cd "$(dirname "$0")" && pwd)
stack='' from='' mode=check
fail() { echo "STOP: $*" >&2; exit 1; }
ok() { echo "ok    $*"; }

while (($#)); do
  case $1 in
    --stack) stack=${2:?}; shift 2 ;;
    --from) from=${2:?}; shift 2 ;;
    --apply) mode=apply; shift ;;
    --uninstall) mode=uninstall; shift ;;
    *) fail "unknown argument: $1" ;;
  esac
done
[[ $EUID -eq 0 ]] || fail 'run it with sudo'
[[ $stack == /* && -d $stack && ! -L $stack ]] || fail '--stack must be the absolute path of the current stack'

# The one running backend container, whoever started it.
running_backend() {
  local ids
  ids=$(docker ps -q --no-trunc --filter "label=com.docker.compose.project=$PROJECT" \
    --filter "label=com.docker.compose.service=$SERVICE")
  [[ $ids =~ ^[0-9a-f]{64}$ ]] || fail "expected one running $SERVICE container in project $PROJECT"
  docker inspect -f '{{.Config.Image}}' "$ids"
}

# A session that is still closing keeps the account busy for a moment.
remove_account() {
  rm -f "$SUDOERS" "$SUDOERS.tmp"
  for _ in {1..20}; do
    id "$ACCOUNT" >/dev/null 2>&1 || return 0
    pkill -KILL -u "$ACCOUNT" 2>/dev/null || true
    userdel "$ACCOUNT" 2>/dev/null || sleep 0.5
  done
  ! id "$ACCOUNT" >/dev/null 2>&1
}

if [[ $mode == uninstall ]]; then
  clean_up() {
    rm -rf "$APP" "$STATE"
    rm -rf "$CONF" "$LIB" "$ADMIN"
    echo 'Uninstalled. The backend was not restarted; use docker compose in the stack again.'
    exit 0
  }
  # An earlier run restored the stack and was interrupted while deleting.
  if [[ -d $LIB && ! -e $APP/.env && -f $stack/compose.yaml && ! -e $stack/$PARKED ]]; then
    clean_up
  fi
  [[ -f $APP/.env && -f $STATE/restricted-deploy/image.env ]] || fail 'it is not installed'
  [[ -f $stack/$PARKED || -f $stack/compose.yaml ]] || fail "missing $stack/$PARKED"
  [[ ! -f $stack/$PARKED || ! -e $stack/compose.yaml ]] ||
    fail "$stack has a new compose.yaml besides $PARKED; keep only one"
  [[ ! -e $APP/settings-unconfirmed ]] ||
    fail 'the last settings were never seen healthy; fix them first, or run: sudo mundo3d config previous'
  exec 9<>"$STATE/restricted-deploy/lock"
  flock -n 9 || fail 'a deployment is running'
  [[ ! -e $STATE/restricted-deploy/uncertain ]] || fail 'an unresolved deployment needs review first'
  image=$(running_backend)
  # Each step can be repeated, so an interrupted run is finished by running it again.
  remove_account || fail "the account $ACCOUNT is still in use; run it again"
  # Keep later edits of the runtime file, with the image that is running now.
  next=$(mktemp "$stack/.env.XXXXXX")
  { grep -v '^MUNDO3D_BACKEND_IMAGE=' "$APP/.env" || true; echo "MUNDO3D_BACKEND_IMAGE=$image"; } > "$next"
  owner=$stack
  [[ ! -f $stack/.env ]] || owner=$stack/.env
  chown --reference="$owner" "$next"
  mv "$next" "$stack/.env"
  [[ ! -f $stack/$PARKED ]] || mv "$stack/$PARKED" "$stack/compose.yaml"
  clean_up
fi

# --- checks: nothing below changes the host until --apply
for path in "$APP" "$CONF" "$STATE" "$LIB" "$SUDOERS" "$ADMIN"; do
  [[ ! -e $path && ! -L $path ]] || fail "$path already exists; it is installed, or needs review"
done
! id "$ACCOUNT" >/dev/null 2>&1 || fail "account $ACCOUNT already exists"
[[ $from =~ ^[0-9a-fA-F:.]+$ ]] || fail '--from must be the address of the computer that deploys'

for tool in /usr/bin/python3 /usr/bin/sudo /usr/bin/docker /usr/bin/flock; do
  [[ -x $tool ]] || fail "missing $tool"
done
for tool in sshd visudo useradd userdel; do
  command -v "$tool" >/dev/null || fail "missing $tool"
done
/usr/bin/python3 -I -c 'import sys; sys.exit(sys.version_info < (3, 9))' || fail 'Python 3.9 or later is required'
compose_version=$(env -i PATH=/usr/bin:/bin HOME=/nonexistent /usr/bin/docker compose version --short 2>/dev/null) ||
  fail 'the Compose plugin must be installed for the whole system'
ok "$(/usr/bin/python3 -V), $(sudo -V | sed -n 1p), Compose $compose_version"

for file in helper.py frontend.py mundo3d compose.yaml deploy-key.pub; do
  [[ -f $here/$file ]] || fail "missing $here/$file"
done
key=$(<"$here/deploy-key.pub")
[[ $key != *$'\n'* && $key =~ ^ssh-ed25519\ [A-Za-z0-9+/]+=*(\ [A-Za-z0-9@._-]+)?$ ]] ||
  fail 'deploy-key.pub must hold one ed25519 public key'

for dir in / /opt /etc /var /var/lib /usr /usr/local /usr/local/lib /usr/local/sbin /usr/bin /etc/sudoers.d; do
  read -r uid perms < <(stat -c '%u %a' "$dir")
  [[ $uid == 0 && ! -L $dir && $((8#$perms & 8#022)) -eq 0 ]] ||
    fail "$dir must be a real directory that only root can write"
done
ok 'system directories belong to root'

[[ -f $stack/.env && ! -L $stack/.env ]] || fail 'the stack has no runtime file'
[[ ! -e $stack/$PARKED ]] || fail "$stack/$PARKED already exists"
diff -u "$stack/compose.yaml" "$here/compose.yaml" ||
  fail 'the Compose file of the server differs from the reviewed one (shown above)'
ok 'the Compose file is the reviewed one'

image=$(running_backend)
[[ $image =~ ^([a-z0-9._/-]+)@(sha256:[0-9a-f]{64})$ ]] || fail 'the running image is not pinned by digest'
repository=${BASH_REMATCH[1]} digest=${BASH_REMATCH[2]}
ok "running $image"

ssh_config=$(sshd -T -C "user=$ACCOUNT,host=$from,addr=$from") || fail 'the sshd configuration cannot be read'
grep -qx 'pubkeyauthentication yes' <<<"$ssh_config" || fail 'sshd does not accept public keys'
grep -qx 'permituserenvironment no' <<<"$ssh_config" || fail 'sshd must not accept user environments'
grep -qE '^authorizedkeysfile (.* )?\.ssh/authorized_keys( |$)' <<<"$ssh_config" ||
  fail 'sshd does not read .ssh/authorized_keys'
if grep -E '^(allow|deny)(users|groups) ' <<<"$ssh_config" >&2; then
  fail "sshd limits who can log in (shown above); allow $ACCOUNT first"
fi
ok 'sshd will accept the restricted key'

cat <<PLAN

Plan:
  - copy the runtime file to $APP (root only) and use that copy from now on
  - rename $stack/compose.yaml to $PARKED,
    so plain Compose cannot bring an old image back
  - create the account $ACCOUNT: no password, no Docker,
    and one SSH key that only works from $from
  - let it run two commands: "health" and "deploy" of the approved image
  - add the administrator command: sudo mundo3d
  - the backend keeps running; nothing restarts
PLAN
if [[ $mode == check ]]; then
  printf '\nChecks passed. Nothing was changed. Add --apply to install.\n'
  exit 0
fi

# --- apply: undo everything if any step fails
undo() {
  # A lost terminal must not stop the cleanup: ignore signals and failed messages.
  trap - ERR EXIT
  trap '' INT TERM HUP PIPE
  set +e
  echo 'Undoing the installation...' >&2
  [[ ! -f $stack/$PARKED ]] || mv "$stack/$PARKED" "$stack/compose.yaml"
  remove_account || echo "STOP: delete the account $ACCOUNT by hand" >&2
  rm -rf "$LIB" "$CONF" "$APP" "$STATE" "$ADMIN"
  echo 'STOP: nothing was installed; the backend was not touched.' >&2
  exit 1
}
trap undo ERR EXIT INT TERM HUP

install -d -m 755 "$LIB" "$CONF" "$STATE" "$APP" "$CONF/restricted-deploy" "$CONF/restricted-deploy/docker"
install -d -m 700 "$STATE/restricted-deploy"
install -m 644 "$here/helper.py" "$here/frontend.py" "$here/install.sh" "$LIB/"
printf '%s\n' "$stack" > "$CONF/restricted-deploy/stack"
install -m 644 "$here/compose.yaml" "$APP/compose.yaml"
install -m 600 "$stack/.env" "$APP/.env"
printf '%s\n' "$repository" > "$CONF/restricted-deploy/repository"
printf '%s\n' "$digest" > "$CONF/restricted-deploy/approved-digest"
printf 'MUNDO3D_BACKEND_IMAGE=%s\n' "$image" > "$STATE/restricted-deploy/image.env"
: > "$STATE/restricted-deploy/lock"

# The home belongs to root, so the account cannot change its own key or startup files.
home=$STATE/deploy-home
install -d -m 755 "$home" "$home/.ssh"
useradd --system --user-group --no-create-home --home-dir "$home" --shell /bin/sh "$ACCOUNT"
# No password can match, but unlike a locked account, sshd still accepts the key.
usermod -p '*' "$ACCOUNT"
printf 'restrict,from="%s",command="/usr/bin/python3 -I %s/frontend.py" %s\n' "$from" "$LIB" "$key" \
  > "$home/.ssh/authorized_keys"
chmod 644 "$home/.ssh/authorized_keys"

hex=$(printf '[0-9a-f]%.0s' {1..64})
cat > "$SUDOERS.tmp" <<RULES
Defaults:$ACCOUNT env_reset, !setenv, secure_path="/usr/bin:/bin"
$ACCOUNT ALL=(root) NOPASSWD: /usr/bin/python3 -I $LIB/helper.py health
$ACCOUNT ALL=(root) NOPASSWD: /usr/bin/python3 -I $LIB/helper.py deploy sha256\\:$hex
RULES
visudo -cqf "$SUDOERS.tmp"
chmod 440 "$SUDOERS.tmp"
mv "$SUDOERS.tmp" "$SUDOERS"
install -m 755 "$here/mundo3d" "$ADMIN"
mv "$stack/compose.yaml" "$stack/$PARKED"

result=$(/usr/bin/python3 -I "$LIB/helper.py" health)
[[ $result == ok ]]
trap - ERR EXIT INT TERM HUP
printf '\nInstalled. The backend is healthy and was not restarted.\n'
