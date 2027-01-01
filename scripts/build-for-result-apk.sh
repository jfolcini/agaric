#!/usr/bin/env bash
# Build the app `android-e2e-entry-points.mjs` plays another app with: it starts
# Agaric for a result, as Chrome and every text field do for *Agaric* in the menu
# over selected text, with the action, type and extras it was started with itself.
# `am start` cannot ask for a result, and Android then picks another task (#8267).
#
# Usage: build-for-result-apk.sh <keystore> <out.apk>
#   The keystore's password is `android`. CI only; needs $ANDROID_HOME and a JDK.
set -euo pipefail

keystore="$1" out="$2"
pins="$(dirname "${BASH_SOURCE[0]}")/pins.sh"
tools="${ANDROID_HOME:?}/build-tools/$(bash "$pins" version android-build-tools)"
platform="$(bash "$pins" version android-platform)"
android_jar="$ANDROID_HOME/platforms/android-${platform%%_*}/android.jar"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cat >"$work/AndroidManifest.xml" <<'XML'
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.agaric.forresult">
  <application android:label="For result">
    <activity android:name=".ForResultActivity" android:exported="true" />
  </application>
</manifest>
XML
cat >"$work/ForResultActivity.java" <<'JAVA'
package com.agaric.forresult;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

public class ForResultActivity extends Activity {
  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    if (state != null) return;
    // By package, not by activity: Agaric's intent filters are part of what is checked.
    Intent request = new Intent(getIntent()).setComponent(null).setPackage("com.agaric.app");
    startActivityForResult(request.setFlags(0), 1);
  }
}
JAVA

"$tools/aapt2" link -I "$android_jar" --manifest "$work/AndroidManifest.xml" \
  --min-sdk-version 30 --target-sdk-version 30 -o "$work/unaligned.apk"
javac --release 11 -cp "$android_jar" -d "$work/classes" "$work/ForResultActivity.java"
"$tools/d8" --min-api 30 --lib "$android_jar" --output "$work" "$work"/classes/com/agaric/forresult/*.class
(cd "$work" && zip -q unaligned.apk classes.dex)
"$tools/zipalign" -f 4 "$work/unaligned.apk" "$work/aligned.apk"
"$tools/apksigner" sign --ks "$keystore" --ks-pass pass:android --out "$out" "$work/aligned.apk"
