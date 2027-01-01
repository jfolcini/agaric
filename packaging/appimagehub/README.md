# `packaging/appimagehub/`: the AppImageHub listing

[AppImageHub](https://appimage.github.io/) lists AppImages and links to their authors' downloads; it hosts nothing. The listing is one file in [AppImage/appimage.github.io](https://github.com/AppImage/appimage.github.io) that names this repository, and its bot tests the AppImage of the newest release on every pull request.

## What the test checks

From [its README](https://github.com/AppImage/appimage.github.io#checklist-for-submitting-your-own-appimage):

- **It runs on the oldest Ubuntu LTS in standard support, with no extra packages.** That is 22.04 until June 2027. A binary needs the glibc it was built against or newer, so `release.yml` builds the Linux bundles in an Ubuntu 22.04 container (`scripts/in-jammy.sh`); a newer one fails the test with `error-glibc-too-new`.
- **It shows its main window within 30 seconds, offline, on X11.** Agaric needs no network to start.
- **Its desktop file passes `desktop-file-validate`, and the AppDir passes [`appdir-lint.sh`](https://github.com/AppImage/AppImages/blob/master/appdir-lint.sh).** Both pass, though Tauri writes an empty `Categories=`, which leaves the listing uncategorised until `bundle.category` in `tauri.conf.json` fills it.
- **It starts in English and in a light theme by default.** The test runs with the C locale and no dark-mode preference: Agaric falls back to English and follows the system theme.
- **Any `*.appdata.xml` in `usr/share/metainfo` passes `appstreamcli validate-tree`.** Tauri's AppImage ships none, so `scripts/fix-appimage-icons.sh` copies [`io.github.jfolcini.Agaric.appdata.xml`](io.github.jfolcini.Agaric.appdata.xml) in before the repack. Its launchable names the AppImage's `Agaric.desktop`, the one desktop file in the AppDir: `validate-tree` fails on any other name.

## The listing

[AppImage/appimage.github.io#7535](https://github.com/AppImage/appimage.github.io/pull/7535), which their discovery bot opened for this repository, put Agaric on [its page](https://appimage.github.io/Agaric/); one application gets one pull request, so never open another. The page shows the description and the default screenshot of the AppImage's metainfo (the images are in [`screenshots/`](screenshots), taken with `just pictures appimagehub`), and no video. It is rebuilt from the newest release when their bot re-tests the entry: comment `/retest` to have that happen after a release changes what the page shows. Their bot answers a `/retest` on a merged pull request with a new one named *Re-test Agaric* and locks the old, so comment on [the newest of those](https://github.com/AppImage/appimage.github.io/pulls?q=%22Re-test+Agaric%22); #7535 is locked.

The AppImage embeds update information (`gh-releases-zsync`, set in the repack step of `_desktop-build.yml`, which `release.yml` builds with) and each release carries its `.zsync`, so AppImageUpdate and the AppImage managers built on it update it from the newest release.
