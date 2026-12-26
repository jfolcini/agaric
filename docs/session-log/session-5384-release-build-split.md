# Session 5384 — The desktop bundles are compiled without a write token (#7815)

`release.yml`'s `build-and-release` compiled, attested and uploaded in one job. It is now two: `build-desktop` calls the new `_desktop-build.yml` (token reads only, no `id-token`, no `attestations`), and `attest-desktop`, a matrix leg per target that compiles nothing, attests the files and uploads them to the draft.

- **`tauri-action` is gone.** It built and uploaded in one step, so it could not stay in a job that must not upload. The build is the CLI call the `desktop-boot` lane already made. What the action did besides is now explicit: `TAURI_BUNDLER_DMG_IGNORE_CI=true` on the build (without it the bundler skips the disk image's window layout on CI), and the macOS `.app.tar.gz`, tarred with the action's own arguments and named after the disk image, which gives the names every release has had (`Agaric_<v>_x64.app.tar.gz`, `Agaric_<v>_aarch64.app.tar.gz`). Every other file keeps the bundler's name. Checked against the 1.1.0 asset list and the action's source at the pinned commit.
- **The hand-over is checked by digest through a second channel.** The build job writes `scripts/handover.mjs list` (one `<sha256>  <name>` line per file) to a job output, keyed by target; the reusable workflow passes the four on as one JSON output. `attest-desktop` runs `handover.mjs verify` on what it downloaded before it attests: a changed, missing or extra file fails, and so does an empty list, which is what a lost output would be.
- **Linux moved too, Android did not.** One matrix for the four targets is smaller than a Linux job beside it, and the repacked AppImage is now the only one ever uploaded (the clobber step is gone). Android would trade its attest step for a list step and a second kind of check in `sign`: not smaller, so `sign` is untouched apart from its `needs`.
- **Everything the build hands over is attested**, the AppImage's `.zsync` included, with one `subject-path` glob; `publish-release` no longer skips `.zsync`. A list of extensions would have relied on how the action treats a pattern that matches nothing, which only a tag would show.
- **The weekly `desktop-boot` lane calls the same workflow** with `deep-checks: true` (start the apps, the Windows-only tests), so its copy of the build steps is deleted, and `desktop-handover` receives the files the way `attest-desktop` does. That lane is the only run of the build job and of the output plumbing before a tag.
- zizmor reads `matrix.target` as an input now that the list comes from the caller, so two `run:` blocks take it through `env`.
- `.github/AGENTS.md` says the workflows `release.yml` calls "restore caches but ship nothing"; `_desktop-build.yml` ships and restores none. Text proposed to the maintainer, not written.

Independent review (a session of its own), every finding fixed on the branch:

- The four `attest-desktop` legs start together, and GitHub does not refuse a second draft for a tag, so the old "the losers get a 422" comment was wrong where it now mattered. `max-parallel: 1`; the `|| gh release view` fallback went with the race.
- `handover.mjs verify` printed nothing, and its entry guard compared paths, which a symlinked checkout makes false: a run that checked nothing would have looked like one that passed. It uses `import.meta.main` and prints how many files matched, which the command's test asserts (red with the guard false). Both jobs that run it take Node from `.github/actions/setup-node`.
- `list` sorted its lines and nothing read the order; the sort is gone.
- The two Windows-only test steps had lost `!cancelled()`, so a failed boot check would have skipped them.
- SECURITY.md now says that the Android job compiles with `id-token: write` and `attestations: write`.
- Stale copies: `ci.yml`'s pointer to a comment that no longer exists, `fix-appimage-icons.sh`'s header, the apt-list sentence of docs/BUILD.md. `src-tauri/src/lib.rs` still names `release.yml` as what waits for the boot line, which is true through the workflow it calls; left, a Rust file in the diff would run every Rust lane for a comment.

Red first: `node --test scripts/handover.test.mjs` with `verify` a no-op failed the three refusal tests (changed/missing/extra file, empty list, the command's exit code); six pass with it written.

Ran: `node --test scripts/handover.test.mjs`, `prek run --all-files`, `prek run --hook-stage manual --all-files`. Not run here: any of the workflows. A tag alone runs `attest-desktop`, `sign`, `finalize-release-notes` and `publish-release`; the PR lists which job the dispatch proves.
