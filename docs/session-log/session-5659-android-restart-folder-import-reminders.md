# Session 5659 — Android: the restart, the folder import, the reminders' icon and permission, the keyboard under find

Five faults of the Android app: #8260 (restart), #8263 (folder import), #8265 (find), and two of the reminders without an issue.

- **Restart.** *Restore and restart*, *Restart now* on the quarantined-sync card and the crash screen's button only closed the app: Tauri's `process::restart` runs the current executable, on Android the system's `app_process`. `relaunchApp` now calls `AgaricRestartBridge` in `MainActivity.kt`, which starts the activity again and kills the process, both on the UI thread, so the old process cannot take the new activity. Saves still go first.
- **Folder import.** Android's webview asks for a folder with a plain `GET_CONTENT`, so *Import folder* and *Import Obsidian vault* opened the picker for files, and a file picked there came in without its folder or attachments (`Projects/Plan.md` became the page *Plan*). The three commands the desktop's folder import uses now answer on Android from `FolderImportPlugin.kt`, which opens the system's folder picker and reads the folder through the documents provider, one file at a time. The page is the same on both, so its phone branch is gone.
- **Notification icon.** The plugin's config cannot name one: its Rust half declares no config type and refuses any. The icon is named on each notification instead, in `notifier.rs` and in `useAndroidReminders.ts`, whose stored copy is what Android posts after a restart of the phone.
- **Permission.** Turning *Remind me about due tasks* on asks for it on a phone. A refusal says so and leaves the switch on.
- **Find in page.** A finger that scrolls the page takes the focus off the find bar's field, and the keyboard goes. It is heard on the document: the page's own element ends before the margin a thumb scrolls in.

New files under `src-tauri/gen/android/` are ignored by git: stage them with `git add -f`.

`android-e2e-restart.mjs` and `android-e2e-folder-import.mjs` joined `android-launch-smoke.yml`, and `android-e2e-reminders.mjs` now answers the permission dialog and checks the icon. On `main`'s APK, before the fixes, the restart check failed on a gone process, the reminders check on a missing permission dialog and, with the permission granted beforehand, on Android's own icon (`0x0108009b`). The app opens after a restart on the view it was left on, Settings included, so a script that leaves it there stops the next ones, which start on the journal.
