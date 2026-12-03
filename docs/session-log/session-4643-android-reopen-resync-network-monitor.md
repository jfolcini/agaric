# Session 4643 — Android: reopening after Back, the resync tick, the network monitor

The user's Pixel 8 (Android 17, the 1.0.1 release build) was on adb, and they reported that opening the app sometimes showed it for a moment and then closed it. Its logcat turned up four defects.

**Reopening after Back closed the app.** Tauri's `AppPlugin` sends every Back to the web layer once `useAndroidBackButton` has registered its listener, and with nothing left to go back to (the journal, no dialog, no zoom) the hook called `exit(0)`. Tauri finishes the activity, `RunEvent::Exit` runs ("compaction check on exit") and the process ends about three seconds later. A launch inside that window lands in the dying process, which dies while on top ("has died: fg TOP"). Reproduced on the phone: the first Back after a cold launch stays in the app, and the second closes the task.

The hook now calls `AgaricBackBridge.moveTaskToBack()`, so the app leaves the screen and its process keeps running. Tauri has no call that sends an Android app to the background (`hide()` is macOS only, and tao's `set_minimized` does nothing on Android), so `MainActivity` binds the bridge beside the theme and share ones.

`MainActivity.onBackPressed` covers a Back that arrives before the listener is registered: `AppPlugin` then calls the activity's `onBackPressed()`, whose default on Android 11 finishes the activity. While a dispatcher callback is enabled the override passes the press to `super`, because up to Android 15 the Back key reaches `onBackPressed()` first and has to go on to the back chain.

**The 30 s resync never ran while the app was open.** tao's Android window answers `is_visible() == false` always, so the `Focused(true)` that follows every resume read as hidden, and `derive_app_state` returned Background. `session_supervisor` skips its resync round while backgrounded, so only the Resumed handler's one-shot foregrounding ran. A focused window now counts as on screen; minimized and an OS suspend still dominate.

**The network-block monitor never started.** `start_monitor_inner` looked up `com.agaric.app.NetworkBlockMonitor` with `FindClass` on a thread Rust attached, which searches only the system class loader. It now loads the class through the Application's loader (`getClassLoader().loadClass`). This was the only Rust lookup of an app class.

**targetSdk drifted to 37.** tauri-cli 2.12's template targets 37. Android 17 blocks LAN traffic for an app targeting 37 unless it holds ACCESS_LOCAL_NETWORK, which sync does not request. The phone's `RESTRICT_LOCAL_NETWORK` compat flag is still disabled, so it was not the cause today, but the next platform update would have cut sync. `patch-android-build.sh` pins 36 and fails closed when the line is missing.

**Not app bugs:**
- The `error sending mDNS: Operation not permitted` lines every 0.7 s on the phone are not explained. They go on with the phone's VPN off and after a restart, so the phone never announces itself; sync works because the desktop dials the phone at its saved address. Not fixed here.
- `ops_rx=3 ops_tx=3` every minute is one message per space, documented on `SyncSession` as the converged steady state.
- The two attachments the phone's integrity check reported missing arrived at the next completed sync. Their earlier transfers broke when the app was killed during the reproduction.

**Ran:**
- the `agaric-core` foreground tests, with the new test shown red before the fix;
- `useAndroidBackButton.test.tsx`: the root test red against `exit(0)`, and red again with the bridge call removed, with `exit(0)` added back, and with the chain's early return removed;
- `cargo clippy --workspace --all-targets -- -D warnings`;
- the Back-then-relaunch sequence on the phone: red on the release build, as described above.

The new check in `android-e2e-persist.mjs` (press Back until the app leaves the screen, relaunch at once, require the same pid five seconds later) runs in the Android launch smoke lane, which runs nightly and on release tags, not per PR.

**Not run:** the fixed build on a device. A debug APK cannot install over the phone's release build, so the Back fix, the network monitor and the targetSdk pin are checked by the launch smoke lane dispatched on this branch, not on the phone. The Kotlin of the Back fix was written without an Android SDK and has not been compiled; that lane's build is its first.

The lane's emulator runs Android 14, where Back arrives as a key event through `onBackPressed()`. From Android 16 an app targeting SDK 36 gets Back straight on the dispatcher, the route the phone takes, and no lane runs it.
