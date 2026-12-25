#!/usr/bin/env bash
# Scan only new commits with gitleaks: the published history has three known
# findings that would keep a full scan failing.
# Environment: EVENT_NAME, BASE_SHA, PUSHED_SHAS (space-separated, push only).
set -euo pipefail

fallback_depth=50
base=${BASE_SHA:-}

is_sha() { [[ $1 =~ ^[0-9a-f]{40}$ && $1 != 0000000000000000000000000000000000000000 ]]; }
has_commit() { git cat-file -e "$1^{commit}" 2>/dev/null; }

log_opts="${base}..HEAD"

# A force push can leave the previous tip out of the checkout.
if [[ ${EVENT_NAME:-} == push ]] && ! { is_sha "${base}" && has_commit "${base}"; }; then
  if is_sha "${base}"; then
    git fetch --quiet --no-tags origin "${base}" || true
  fi
  if ! { is_sha "${base}" && has_commit "${base}"; }; then
    # No range can be resolved: scan the newest commits plus every commit the
    # push event names, so that nothing determinable is skipped.
    recent=$(git rev-list --max-count="${fallback_depth}" HEAD)
    pushed=''
    read -ra candidates <<<"${PUSHED_SHAS:-}"
    for sha in "${candidates[@]}"; do
      if is_sha "${sha}" && has_commit "${sha}"; then
        pushed+="${sha}"$'\n'
      fi
    done
    commits=$(printf '%s\n%s' "${recent}" "${pushed}" | awk 'NF && !seen[$0]++')
    log_opts="--no-walk ${commits//$'\n'/ }"
    printf 'Base commit unavailable; fallback: scanning %s commits (newest %s plus those pushed).\n' \
      "$(wc -w <<<"${commits}")" "${fallback_depth}"
  fi
fi

exec .tools/gitleaks detect \
  --source . \
  --log-opts "${log_opts}" \
  --config .gitleaks.toml \
  --redact \
  --no-banner
