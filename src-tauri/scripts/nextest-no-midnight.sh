#!/usr/bin/env bash
# A test that reads today's date twice fails when midnight passes in between, so
# a run that starts in the last two hours of the day is given a time zone that is not
# in them.
set -euo pipefail

if [[ "$(date +%H)" == 2[23] ]]; then
  zone=America/St_Johns
  if [[ "$(TZ=$zone date +%H)" == 2[23] ]]; then
    zone=Pacific/Chatham
  fi
  printf 'TZ=%s\n' "$zone" >>"$NEXTEST_ENV"
fi
