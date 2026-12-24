#!/usr/bin/env bash
# Put the Chromium builds the installed Playwright drives where it looks for them,
# each checked against its sha256 in pins.txt; `playwright install` checks none.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
platform="$(bash scripts/pins.sh platform)"
wanted="$(npx playwright install --dry-run chromium)"

# put <pin> <Playwright's name for it>
put() {
  local version dir tmp
  version="$(bash scripts/pins.sh version "$1")"
  dir="$(awk -v v=" $version (playwright $2 " 'index($0, v) { getline; sub(/^ *Install location: */, ""); print }' <<<"$wanted")"
  if [ -z "$dir" ]; then
    echo "error: the installed Playwright does not use the pinned $1 $version; it wants:" >&2
    grep "(playwright $2 " <<<"$wanted" >&2 || true
    echo "       Fix: just pin-bump $1 <that version>, in the commit that bumps Playwright" >&2
    exit 1
  fi
  [ ! -e "$dir/INSTALLATION_COMPLETE" ] || return 0
  tmp="$(mktemp -d)"
  bash scripts/pins.sh fetch "$1" "$platform" "$tmp/browser.zip"
  rm -rf "$dir"
  mkdir -p "$dir"
  unzip -q "$tmp/browser.zip" -d "$dir"
  touch "$dir/INSTALLATION_COMPLETE" # Playwright's own marker of a whole install
  rm -rf "$tmp"
}

put chromium chromium
put chromium-headless-shell chromium-headless-shell
