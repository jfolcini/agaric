# `packaging/appimagehub/`: the AppImageHub listing

[AppImageHub](https://appimage.github.io/) lists AppImages and links to their authors' downloads; it hosts nothing. The listing is one file in [AppImage/appimage.github.io](https://github.com/AppImage/appimage.github.io) that names this repository, and its bot tests the AppImage of the newest release on every pull request.

## What the test checks

From [its README](https://github.com/AppImage/appimage.github.io#checklist-for-submitting-your-own-appimage):

- **It runs on the oldest Ubuntu LTS in standard support, with no extra packages.** That is 22.04 until June 2027. A binary needs the glibc it was built against or newer, so `release.yml` builds the Linux bundles on `ubuntu-22.04`; a newer runner fails the test with `error-glibc-too-new`.
- **It shows its main window within 30 seconds, offline, on X11.** Agaric needs no network to start.
- **Its desktop file passes `desktop-file-validate`, and the AppDir passes [`appdir-lint.sh`](https://github.com/AppImage/AppImages/blob/master/appdir-lint.sh).** Both pass, though Tauri writes an empty `Categories=`, which leaves the listing uncategorised until `bundle.category` in `tauri.conf.json` fills it.
- **It starts in English and in a light theme by default.** The test runs with the C locale and no dark-mode preference: Agaric falls back to English and follows the system theme.
- **Any AppStream metainfo in `usr/share/metainfo` passes `appstreamcli validate`.** Tauri's AppImage ships none.

## The listing

The listing is [AppImage/appimage.github.io#7535](https://github.com/AppImage/appimage.github.io/pull/7535), which their discovery bot opened for this repository; one application gets one pull request, so never open another. After a fix ships in a new release, comment `/retest` there; once merged, the listing follows new releases by itself.

The AppImage embeds update information (`gh-releases-zsync`, set in `release.yml`'s repack step) and each release carries its `.zsync`, so AppImageUpdate and the AppImage managers built on it update it from the newest release.
