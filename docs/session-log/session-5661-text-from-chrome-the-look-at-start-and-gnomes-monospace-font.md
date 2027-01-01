# Session 5661 — text from Chrome, the look at a cold start, and GNOME's monospace font

Three faults the maintainer's test session found, in one PR.

- **#8267: *Agaric* in Chrome's menu over selected text opened a second, blank Agaric.** Chrome and every Android text field start that entry with `startActivityForResult`. Android never puts an activity asked for a result into another task than the caller's, whatever its `launchMode`, so the text went to a new `MainActivity` in Chrome's task. `TextEntryActivity` takes the text now, passes it to `MainActivity` with `FLAG_ACTIVITY_NEW_TASK` and ends. It takes shares too: a share sheet passes its caller's wish for a result on (`FLAG_ACTIVITY_FORWARD_RESULT`), so an app that opens the sheet for a result had the same fault. The shortcuts, the tile and a reminder start the app from the system and ask for no result, and `agaric://` links are not registered on Android.
- **#8268: a cold start showed Spore print's ground under every look.** The page tells Android its ground in light and in dark (`AgaricThemeBridge.keepGrounds`), kept in shared preferences, and the next start paints the window, the web view and the bars with the one for the phone's mode. The window too, since it is what shows for up to 0.3 s between Android's start screen and the web view: without it 4 of 8 cold starts on the emulator still had Spore print's ground there, with it none. Two and not one as on desktop (`window_start.rs`), because a phone that follows the time of day changes mode while the app is closed. Android's own start screen, with the icon, keeps Spore print's colour: a theme for it per look (`SplashScreen.setSplashScreenTheme`) would copy the colours of every look and theme into Android's resources.
- **#8269: on GNOME, code was in fontconfig's monospace font.** The app asks the desktop portal for GNOME's and gives it to WebKitGTK as what `monospace` means. The portal, and not GSettings, because a snap and an AppImage cannot be sure to see the host's schemas. Only where `XDG_CURRENT_DESKTOP` lists GNOME, since another desktop's portal can answer with GNOME's default.

**Trap:** `am start` cannot ask for a result, so the check on the emulator passed while Chrome's way in was broken. `scripts/build-for-result-apk.sh` builds a small app that asks for one.

**Trap:** on Android 16 `uiautomator dump` can leave out a field that is on screen, or keep one that is gone, once the on-screen keyboard has closed. A check there tells the screen by something else.

Red before the fix, green after:

- `android-launch-smoke.yml` on the commit with the checks alone, run 53068388999: `the icon did not go back to the app selected text started`, an empty screen, as in the issue.
- The same workflow on the code before the look's fix, run 53075447365: `Foxfire started in another look's 250,245,235 in light, not in 242,249,245`.
- The same check with the web view painted and the window not, run 53091028703: `Foxfire started in another look's 27,22,18 in dark, not in 10,21,18`.
- `just e2e-real e2e-tauri/keep-running.e2e.ts`, with `set_monospace_font_family` taken out: `code is not in Caladea`. The whole file passes with it.
