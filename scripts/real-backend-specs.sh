#!/usr/bin/env bash
# Prints the specs the bridge lane runs (#6529), one path per line: those in
# `e2e/` (or the directory given) that hold a `// @real-backend` line, as
# `REAL_BACKEND_SPECS` in `playwright.config.ts` finds them. Exits 1 when there
# is none, so a caller never takes "found nothing" for "lists nothing".
set -euo pipefail

dir=${1:-e2e}
grep -lx '// @real-backend' "$dir"/*.spec.ts || {
  echo "real-backend-specs: no spec in $dir has a '// @real-backend' line" >&2
  exit 1
}
