#!/usr/bin/env bash
# Run a command under the heavy-gate lock, so two nextest, clippy or pre-push
# runs never build side by side: together they get OOM-killed, sometimes with
# exit 0. One lock for the machine by default; AGARIC_HEAVY_LOCK names another,
# which is how parallel batch lanes each take their own. A call nested inside a
# holder of the same lock runs at once rather than wait on its own parent.
#
# Usage: scripts/heavy-lock.sh <command> [args…]
set -euo pipefail

lock="${AGARIC_HEAVY_LOCK:-/tmp/agaric-heavy.lock}"
[ "${AGARIC_HEAVY_LOCK_HELD:-}" = "$lock" ] && exec "$@"
export AGARIC_HEAVY_LOCK_HELD="$lock"

if ! command -v flock >/dev/null; then
  echo "heavy-lock: flock not found, running unlocked (macOS: brew install flock)" >&2
  exec "$@"
fi
flock -n "$lock" true || echo "heavy-lock: waiting for $lock, held by another heavy run" >&2
# -o: a daemon the command leaves behind must not keep holding the lock.
exec flock -o "$lock" "$@"
