# Session 4666 — the AppImageHub page shows Agaric's description and screenshot

AppImageHub merged Agaric's listing (AppImage/appimage.github.io#7535). Its page is built from the AppImage: the description and the default screenshot of a `usr/share/metainfo/*.appdata.xml`, else only the screenshot its test grabbed. Tauri's AppImage ships no metainfo, so `scripts/fix-appimage-icons.sh` now writes `io.github.jfolcini.Agaric.appdata.xml` from Flathub's metainfo before the repack, in CI and in releases. The launchable is pointed at the AppImage's `Agaric.desktop`: AppImageHub's lint runs `appstreamcli validate-tree`, which fails on Flathub's desktop-file name, and the script stops when that swap no longer applies. The page has no place for a video. The README gains an AppImageHub badge and names it beside the other stores.

The page changes once a release carries the file and `/retest` on #7535 re-tests it.

Checks: on the AppDir of a local release build, the patched script repacked the AppImage; unpacked, it holds the file, `appstreamcli validate-tree` (AppStream 1.0.2, with network) passes, and the screenshot AppImageHub would take is `journal.png` at the release tag. With Flathub's launchable left in, `validate-tree` fails with `desktop-file-not-found`; with the script's sed made a no-op, the script exits 1 with its error.
