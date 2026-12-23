#!/usr/bin/env bash
# Entry of the `gitleaks` hook in prek.toml, which puts the pinned binary on PATH.
#
# At commit time it scans the staged changes. A CI checkout has nothing staged,
# so there it scans commits: a pull request's own, otherwise the whole history.
set -euo pipefail

if [ "${GITHUB_ACTIONS:-}" != true ]; then
  exec gitleaks git --pre-commit --redact --staged --verbose
fi

range=HEAD
if [ -n "${GITHUB_BASE_REF:-}" ]; then range="origin/$GITHUB_BASE_REF..HEAD"; fi

# gitleaks reports "no leaks found" on a range that holds no commits.
if [ "$(git rev-parse --is-shallow-repository)" != false ]; then
  echo "::error::gitleaks: the checkout is shallow, so $range is incomplete. Check out with fetch-depth: 0."
  exit 1
fi
commits=$(git rev-list --count --no-merges "$range") || commits=0
if [ "$commits" -eq 0 ]; then
  echo "::error::gitleaks: no commits to scan in $range. Is the base branch fetched?"
  exit 1
fi

exec gitleaks git --redact --verbose --log-opts="--full-history $range"
