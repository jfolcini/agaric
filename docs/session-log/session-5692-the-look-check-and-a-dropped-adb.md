# Session 5692 — the look check, and a dropped adb

The look step of the Android smoke lane (`scripts/android-e2e-look.mjs`) ended with "device offline" three times on 1 January, the last time on `main` with the retry of #8323 in it (run 53143291482). `release.yml` builds no APK before that lane has passed, so 1.2.0 waited for this.

**What happens.** adb's own log has one line for it: `connection terminated: read failed`. The emulator's side hangs up. In run 53143291482 it did so again and again for five seconds, and the ten tries of #8323 were over by then. `screenshot()` now tries for a minute.

Why the emulator hangs up is not known. It was always in this step, which takes one picture after the other.

**Not the cause.** The pictures looked too big, so they were packed on the device. But the lane's screen is 320 by 640 and a picture is under 1 MB. Packed and plain pictures both passed 18 of 18 on a big screen and 24 of 24 on a small one. Behind the lane's real earlier steps each passed 12 of 12 on three machines, and the one drop there came with plain pictures, which one retry got over (run 53157376387). The packing is not in the change.

**Checked.** On the emulator the drops did not come in a row again, so a stand-in for `adb` was made that says "device offline" for eight seconds and then sends a picture. The old script gives up after ten tries, with the lane's own error; the new one gets the picture at the fifteenth. The whole lane passed once with the longer wait and packed pictures (run 53150126496), the reminders and the keyboard steps behind this one with it.
