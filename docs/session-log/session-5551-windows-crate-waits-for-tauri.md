# Session 5551 — The windows crate waits for Tauri

Dependabot's #8002 moved our `windows` crate from 0.62 to 0.101. A trial built it on a real Windows runner: with one more line in `tray.rs`, which converts Tauri's 0.62 window handle, the app builds, starts, answers a log-out in time and passes the Windows tests (`desktop-boot` run 52747813543). Without that line it does not compile for Windows, and no pull request lane shows it: only the weekly lane and a release build Windows.

It gains nothing: every call in `windows_session.rs` is the same in both versions. Tauri, wry, tao, `webview2-com` and `trash` all need `^0.62`, so a newer one ships beside theirs. #8002 is closed, and `.github/dependabot.yml` holds `windows` at 0.62 until Tauri moves. The hold covers version updates only, so a security fix still opens a pull request.
