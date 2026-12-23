# Session 5052 — Android: a Quick capture tile in quick settings

Second of three PRs for #7613. `QuickCaptureTileService` starts `MainActivity` with the action of the *New note* shortcut, so nothing on the web side changed. `unlockAndRun` asks for the unlock first on a locked phone and runs at once on an unlocked one.

From Android 14, `startActivityAndCollapse` refuses a plain intent and wants a `PendingIntent`; before it, only the plain one exists. Both forms are there because the app supports Android 11 on.

The tile's name comes from Android resources, so it follows the phone's language, not Agaric's.

Android passes a click on to a tile only while the quick settings panel is open and the tile's service is bound; before that it is dropped without a word. `cmd statusbar click-tile` is no exception, so the script opens the panel and waits for the service.

On a local emulator (Android 14) with a PIN, Agaric was in front once the PIN was entered after a tap on the locked phone. That the phone asks for the PIN by itself was not seen there; it is a check on #6513.

Red first: `scripts/android-e2e-entry-points.mjs`, dispatched on the commit that has only the script, `Android did not start the tile with the panel open` (run 51240130331). Green with the tile: run 51245874941.
