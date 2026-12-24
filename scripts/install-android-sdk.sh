#!/usr/bin/env bash
# Put the Android packages pins.txt pins into $ANDROID_HOME, each checked against
# its sha256, in place of whatever the runner image has there. sdkmanager is not
# used: it takes no digest. CI only; locally, scripts/setup-android.sh.
#
#   install-android-sdk.sh             the platform, build-tools and NDK
#   install-android-sdk.sh build-tools only those, to sign with
#   install-android-sdk.sh emulator    the emulator and the system image it boots
set -euo pipefail

pins="$(dirname "${BASH_SOURCE[0]}")/pins.sh"
: "${ANDROID_HOME:?}"
# A workflow's `env.ANDROID_HOME` sees only what a step or the workflow set, not
# the runner's own variable.
[ -z "${GITHUB_ENV:-}" ] || echo "ANDROID_HOME=$ANDROID_HOME" >>"$GITHUB_ENV"
# The runner does not have adb on PATH.
[ -z "${GITHUB_PATH:-}" ] || echo "$ANDROID_HOME/platform-tools" >>"$GITHUB_PATH"

# put <pin> <directory below $ANDROID_HOME>
put() {
  local dest="$ANDROID_HOME/$2" tmp
  tmp="$(mktemp -d)"
  bash "$pins" fetch "$1" linux-x86_64 "$tmp/package.zip"
  unzip -q "$tmp/package.zip" -d "$tmp/out"
  rm -rf "$dest"
  mkdir -p "$(dirname "$dest")"
  # Each zip holds one directory, not always named as the SDK names it.
  mv "$tmp"/out/* "$dest"
  rm -rf "$tmp"
}
# describe <directory> <revision elements> <type-details>: the package.xml
# sdkmanager would write. Gradle finds an API level with a minor version only
# through it, and avdmanager the emulator.
describe() {
  cat >"$ANDROID_HOME/$1/package.xml" <<XML
<c:repository xmlns:c="http://schemas.android.com/repository/android/common/02"
  xmlns:g="http://schemas.android.com/repository/android/generic/02"
  xmlns:r="http://schemas.android.com/sdk/android/repo/repository2/04"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <localPackage path="${1//\//;}">
    $3
    <revision>$2</revision>
    <display-name>$1</display-name>
  </localPackage>
</c:repository>
XML
}
# property <directory> <name>, from the source.properties each zip has
property() { sed -n "s/^$2=//p" "$ANDROID_HOME/$1/source.properties"; }
version() { bash "$pins" version "$1"; }
# A platform's or image's version is its archive's: `37.0_r02` is API level 37.0.
api() {
  local v
  v="$(version "$1")"
  echo "android-${v%%_*}"
}

put_build_tools() { put android-build-tools "build-tools/$(version android-build-tools)"; }

case "${1:-}" in
  '')
    platform="$(api android-platform)"
    put android-platform "platforms/$platform"
    describe "platforms/$platform" "<major>$(property "platforms/$platform" Pkg.Revision)</major>" \
      "<type-details xsi:type='r:platformDetailsType'>
      <api-level>${platform#android-}</api-level>
      <base-extension>true</base-extension>
      <layoutlib api='$(property "platforms/$platform" Layoutlib.Api)'/>
    </type-details>"
    put_build_tools
    put android-ndk "ndk/$(version android-ndk)"
    ;;
  build-tools) put_build_tools ;;
  emulator)
    put android-emulator emulator
    IFS=. read -r major minor micro <<<"$(property emulator Pkg.Revision)"
    describe emulator "<major>$major</major><minor>$minor</minor><micro>$micro</micro>" \
      "<type-details xsi:type='g:genericDetailsType'/>"
    put android-system-image "system-images/$(api android-system-image)/default/x86_64"
    ;;
  *)
    echo "usage: install-android-sdk.sh [build-tools | emulator]" >&2
    exit 2
    ;;
esac
