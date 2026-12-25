#!/usr/bin/env bash
# Install the pinned Gitleaks release into the repository-local .tools directory.
set -euo pipefail

version=8.30.1
checksum=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
archive_name="gitleaks_${version}_linux_x64.tar.gz"
root=$(git rev-parse --show-toplevel)
destination="${root}/.tools"
binary="${destination}/gitleaks"

if [ "$(uname -s)" != "Linux" ] || [ "$(uname -m)" != "x86_64" ]; then
  printf 'gitleaks %s install supports only Linux x86_64\n' "${version}" >&2
  exit 1
fi

mkdir -p "${destination}"
archive=$(mktemp)
trap 'rm -f "${archive}"' EXIT
curl -fsSL -o "${archive}" \
  "https://github.com/gitleaks/gitleaks/releases/download/v${version}/${archive_name}"
echo "${checksum}  ${archive}" | sha256sum -c -
tar -xzf "${archive}" -C "${destination}" gitleaks
chmod 755 "${binary}"
printf '%s\n' "${binary}"
