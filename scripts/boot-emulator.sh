#!/usr/bin/env bash
# Boot the emulator scripts/install-android-sdk.sh installed, in the background,
# and return once Android is up, unlocked and without animations. CI only.
set -euo pipefail

: "${ANDROID_HOME:?}"
image="$(bash "$(dirname "${BASH_SOURCE[0]}")/pins.sh" version android-system-image)"
log="${RUNNER_TEMP:-/tmp}/emulator.log"
adb="$ANDROID_HOME/platform-tools/adb"

# Unset, avdmanager writes below $XDG_CONFIG_HOME, which the runner sets and the
# emulator does not read.
export ANDROID_AVD_HOME="$HOME/.android/avd"
mkdir -p "$ANDROID_AVD_HOME"
"$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd --force \
  --name smoke --package "system-images;android-${image%%_*};default;x86_64" <<<no
"$ANDROID_HOME/emulator/emulator" -avd smoke -no-window -no-audio -no-boot-anim \
  -no-snapshot -gpu swiftshader_indirect >"$log" 2>&1 &

if ! timeout 300 bash -c '
  until [ "$("$1" shell getprop sys.boot_completed 2>/dev/null)" = 1 ]; do
    kill -0 "$2" || exit 1
    sleep 2
  done
' _ "$adb" "$!"; then
  tail -n 50 "$log" >&2
  echo "::error::the emulator did not boot" >&2
  exit 1
fi
"$adb" shell input keyevent 82
for scale in window_animation_scale transition_animation_scale animator_duration_scale; do
  "$adb" shell settings put global "$scale" 0
done
