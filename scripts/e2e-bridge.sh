#!/usr/bin/env bash
# Builds the `bridge` bin and runs Playwright on it: `just e2e-bridge [SPECS…]`.
# The run is the `real-backend` project, the specs `REAL_BACKEND_SPECS` lists, on
# the real commands (e2e/AGENTS.md § The real backend); with no spec, all of
# them. Arguments go to `playwright test`, and `PW_PORT` picks its port.
#
# The build is `_validate.yml`'s `bridge-build`: the externalBin placeholder the
# app crate's build script checks for, then the bin. A failed build stops here,
# since the previous binary would still be in place.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
node scripts/prepare-external-bins.mjs --placeholder-only
(cd src-tauri && cargo build -p agaric-diagnostics --features bridge --bin bridge)
export AGARIC_E2E_BRIDGE="$root/src-tauri/target/debug/bridge"
exec npx playwright test "$@"
