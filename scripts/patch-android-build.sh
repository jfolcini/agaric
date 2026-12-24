#!/usr/bin/env bash
# scripts/patch-android-build.sh
#
# Patch the Tauri-generated src-tauri/gen/android/ scaffold with our
# project-specific overrides:
#
#   - minSdk: 24 -> 30          (Android 11, Sep 2020 — our platform baseline)
#   - targetSdk: -> 36          (fails closed; why at the sed below)
#   - buildToolsVersion: -> the android-build-tools pin
#   - jvmTarget: "1.8" -> "17"  (Java 17 LTS, matches JAVA_HOME in CI)
#   - compileOptions.sourceCompatibility / targetCompatibility = VERSION_17
#   - distributionSha256Sum in the Gradle wrapper properties, so the wrapper
#     refuses a Gradle distribution that differs from the one we vetted, and
#     retries for its download.
#   - android.builder.sdkDownload=false, so Gradle installs no SDK package.
#   - asserts gradle/verification-metadata.xml is present, so Gradle checks
#     every dependency's sha256 (regenerate: scripts/update-gradle-verification.sh).
#   - launcher icons: replace Tauri's generic placeholder with the agaric
#     mushroom (regenerated from app-icon.json -> public/agaric.svg).
#
# It also asserts, failing closed, that the tracked manifest still opts out
# of Auto Backup and device transfer (#6538).
#
# The Tauri Android generated folder (`src-tauri/gen/android/`) is listed
# in `.gitignore` because Tauri regenerates it on `cargo tauri android init`
# and on a missing-folder state. That means any manual edits we make to
# the generated `build.gradle.kts` are fragile — this script re-applies
# them idempotently and should be run:
#
#   1. After `cargo tauri android init` on a fresh checkout.
#   2. After a Tauri upgrade if the generated file structure shifts
#      (rerun this script and eyeball the diff; update the sed patterns
#      here if Tauri's template changes the exact lines).
#
# CI calls this script between `cargo tauri android init` (implicit, on
# first `android build` invocation) and the actual build.
#
# The sed patterns below match the line shape Tauri 2 emits today. If
# Tauri reshapes the template, this script will no-op silently (leaving
# the defaults in place) rather than fail — if that happens, re-derive
# the patterns from the diff and update this file.

set -euo pipefail

FILE="src-tauri/gen/android/app/build.gradle.kts"

if [[ ! -f "$FILE" ]]; then
  echo "error: $FILE not found — run 'cargo tauri android init' first" >&2
  exit 1
fi

# Apply minSdk bump (24 -> 30). Already-patched files are a no-op.
sed -i.bak -E 's/^(\s*minSdk = )24$/\130/' "$FILE"

# Apply jvmTarget bump ("1.8" -> "17"). Already-patched files are a no-op.
sed -i.bak -E 's/^(\s*jvmTarget = )"1\.8"$/\1"17"/' "$FILE"

# Add compileOptions block with sourceCompatibility / targetCompatibility
# if it isn't already present. We insert right before the existing
# `kotlinOptions {` block so Java settings sit next to Kotlin settings.
if ! grep -q 'sourceCompatibility = JavaVersion.VERSION_17' "$FILE"; then
  # Use awk because sed's multi-line insert syntax is ugly and fragile.
  awk '
    /^    kotlinOptions \{/ && !inserted {
      print "    compileOptions {"
      print "        sourceCompatibility = JavaVersion.VERSION_17"
      print "        targetCompatibility = JavaVersion.VERSION_17"
      print "    }"
      inserted = 1
    }
    { print }
  ' "$FILE" >"$FILE.new"
  mv "$FILE.new" "$FILE"
fi

# targetSdk -> 36. tauri-cli 2.12's template targets 37, and Android 17 blocks
# LAN traffic for an app that targets it unless the app holds
# ACCESS_LOCAL_NETWORK, which sync does not request. Fails closed, unlike the
# patterns above: a template that reshapes this line must not ship another
# target unnoticed.
sed -i.bak -E 's/^(\s*targetSdk = )[0-9]+$/\136/' "$FILE"
if ! grep -qE '^\s*targetSdk = 36$' "$FILE"; then
  echo "error: no 'targetSdk = 36' line in $FILE after patching; re-derive the pattern" >&2
  exit 1
fi

rm -f "$FILE.bak"

echo "patched $FILE — minSdk=30, targetSdk=36, jvmTarget=17, Java 17 compileOptions"

# ── Gradle wrapper checksum ───────────────────────────────────────────
# The wrapper downloads Gradle at build time; distributionSha256Sum makes it
# verify what it downloaded. Unlike the sed patterns above this FAILS CLOSED:
# a Gradle version bump from `tauri-cli` must come with its checksum here, from
# the matching https://services.gradle.org/distributions/gradle-<ver>-bin.zip.sha256
# (the Gradle project's official checksum for that exact distribution). The
# version is the one the pinned `@tauri-apps/cli` template emits (its
# `gradle-wrapper.properties`).
WRAPPER="src-tauri/gen/android/gradle/wrapper/gradle-wrapper.properties"

if [[ ! -f "$WRAPPER" ]]; then
  echo "error: $WRAPPER not found — run 'cargo tauri android init' first" >&2
  exit 1
fi

distribution_url="$(sed -n 's/^distributionUrl=//p' "$WRAPPER")"
case "$distribution_url" in
  'https\://services.gradle.org/distributions/gradle-9.9.2-bin.zip')
    gradle_sha256="971fcd7150ca4ba04852c0b2ca0d2d0ab9468e14b03473eab19528809914c76b"
    ;;
  *)
    echo "error: no pinned checksum for $WRAPPER distributionUrl '$distribution_url'." >&2
    echo "  Add a case above with the value from <distributionUrl>.sha256 and re-run." >&2
    exit 1
    ;;
esac

sed -i.bak -E '/^(distributionSha256Sum|retries|retryBackOffMs)=/d' "$WRAPPER"
rm -f "$WRAPPER.bak"
# The properties file may lack a trailing newline.
[[ -z "$(tail -c1 "$WRAPPER")" ]] || echo >>"$WRAPPER"
{
  echo "distributionSha256Sum=$gradle_sha256"
  # The wrapper tries the download once by default, so one connection reset
  # from services.gradle.org fails the build. Four tries, 2 s apart and doubling.
  echo "retries=3"
  echo "retryBackOffMs=2000"
} >>"$WRAPPER"

echo "patched $WRAPPER — distributionSha256Sum pinned, download retried"

# ── SDK packages ──────────────────────────────────────────────────────
# Every module compiles against the platform and build-tools pins.txt pins:
# Tauri's plugin modules name an older platform, and AGP has a build-tools
# default of its own. `finalizeDsl` runs after a module set its values.
pins="$(dirname "$0")/pins.sh"
platform="$(bash "$pins" version android-platform)"
build_tools="$(bash "$pins" version android-build-tools)"
ROOT_BUILD="src-tauri/gen/android/build.gradle.kts"
MARKER='// The SDK packages pins.txt pins (scripts/patch-android-build.sh); keep last.'
sed -i.bak "\\|^$MARKER|,\$d" "$ROOT_BUILD"
rm -f "$ROOT_BUILD.bak"
cat >>"$ROOT_BUILD" <<KTS
$MARKER
subprojects {
    plugins.withId("com.android.base") {
        extensions.configure<com.android.build.api.variant.AndroidComponentsExtension<*, *, *>>("androidComponents") {
            finalizeDsl {
                val android = it as com.android.build.api.dsl.CommonExtension
                android.compileSdk = ${platform%%.*}
                android.buildToolsVersion = "$build_tools"
            }
        }
    }
}
KTS
echo "patched $ROOT_BUILD — compileSdk=${platform%%.*}, buildTools=$build_tools in every module"

# Gradle would download a missing SDK package itself, unchecked. A build that
# needs one names it and stops instead.
PROPERTIES="src-tauri/gen/android/gradle.properties"
if ! grep -qx 'android.builder.sdkDownload=false' "$PROPERTIES"; then
  printf '\nandroid.builder.sdkDownload=false\n' >>"$PROPERTIES"
fi
echo "patched $PROPERTIES — no SDK downloads from Gradle"

# ── Backup opt-out (#6538) ────────────────────────────────────────────
# The tracked overrides keep the device identity and the vault out of Auto
# Backup and device transfer: a restore would bring device-id and
# sync-endpoint.key back on another phone. Nothing to patch, only to assert,
# and FAILS CLOSED: an `android init` that replaced the manifest, or an
# override that was not restored, would ship an APK without the opt-out.
APP_MAIN="src-tauri/gen/android/app/src/main"
for needle in 'android:allowBackup="false"' 'android:dataExtractionRules="@xml/data_extraction_rules"'; do
  if ! grep -qF "$needle" "$APP_MAIN/AndroidManifest.xml"; then
    echo "error: $APP_MAIN/AndroidManifest.xml lacks $needle (#6538)." >&2
    echo "  Restore the tracked file: git checkout -- $APP_MAIN/AndroidManifest.xml" >&2
    exit 1
  fi
done
RULES="$APP_MAIN/res/xml/data_extraction_rules.xml"
for section in '<cloud-backup>' '<device-transfer>'; do
  if ! grep -qF "$section" "$RULES"; then
    echo "error: $RULES lacks $section (#6538)." >&2
    echo "  Restore the tracked file: git checkout -- $RULES" >&2
    exit 1
  fi
done

echo "checked $APP_MAIN — backup and device transfer opted out"

# Gradle verifies dependencies only when this tracked file is present; without
# it every dependency resolves unchecked. CI restores it with the other tracked
# overrides after `android init`.
VERIFICATION="src-tauri/gen/android/gradle/verification-metadata.xml"
if [[ ! -f "$VERIFICATION" ]]; then
  echo "error: $VERIFICATION is missing — restore it with 'git checkout -- $VERIFICATION' (regenerate: scripts/update-gradle-verification.sh)" >&2
  exit 1
fi
echo "checked $VERIFICATION — Gradle dependency verification on"

# ── Launcher icons ────────────────────────────────────────────────────
# `cargo tauri android init` emits Tauri's generic placeholder launcher
# icon. Regenerate the Android mipmaps + adaptive icon from our manifest
# (app-icon.json -> public/agaric.svg foreground on a white background).
# `tauri icon` also rewrites the committed desktop/iOS icons under
# src-tauri/icons/ (already correct and version-controlled), so we restore
# those afterwards to keep the working tree clean.
MANIFEST="app-icon.json"
if [[ -f "$MANIFEST" ]]; then
  if npm run --silent tauri -- icon "$MANIFEST" >/dev/null 2>&1; then
    git checkout -- src-tauri/icons 2>/dev/null || true
    git clean -fdq src-tauri/icons 2>/dev/null || true
    echo "regenerated Android launcher icons from $MANIFEST"
  else
    echo "warning: 'npm run tauri -- icon $MANIFEST' failed — Android icons left as generated by 'android init'" >&2
  fi
else
  echo "warning: $MANIFEST not found — skipping Android icon regeneration" >&2
fi
