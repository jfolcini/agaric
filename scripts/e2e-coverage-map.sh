#!/usr/bin/env bash
# Rebuilds e2e/coverage-map.json, which `scripts/e2e-related.sh` picks
# Playwright specs by: `just e2e-coverage-map`, and the weekly
# `e2e-coverage-map` lane of scheduled-deep-checks.yml.
#
# Runs every spec with `E2E_COVERAGE_DIR` set, so the build has source maps and
# each test records the `src/` files it executes (`e2e/coverage.ts`): the mock
# lane, then the bridge lane, since the mock runs a `REAL_BACKEND_SPECS` spec
# only for its `@mock-only` tests. Three shards each, one after the other: on CI
# the config's `globalTimeout` is sized for a shard.
#
# A red spec does not stop the rebuild, because a test records what it ran
# before it failed; the exit status is still non-zero.
set -uo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root" || exit 1
E2E_COVERAGE_DIR=$(mktemp -d) || exit 1
export E2E_COVERAGE_DIR
trap 'rm -rf "$E2E_COVERAGE_DIR"' EXIT

red=0
for shard in 1/3 2/3 3/3; do
  npx playwright test --trace off --pass-with-no-tests --shard "$shard" || red=1
done
for shard in 1/3 2/3 3/3; do
  bash scripts/e2e-bridge.sh --trace off --shard "$shard" || red=1
done
node scripts/e2e-coverage-map.mjs build "$E2E_COVERAGE_DIR" || exit 1
if [ "$red" = 1 ]; then
  echo "e2e-coverage-map: a spec failed above; the map holds what its tests ran before failing." >&2
fi
exit "$red"
