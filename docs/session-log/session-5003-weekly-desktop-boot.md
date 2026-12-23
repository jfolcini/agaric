# Session 5003 — Windows and the Intel Mac are built and started every week

The *Weekly* part of #7646, and the spike #4080 left open: does the web view start on the hosted Windows and macOS runners?

The `desktop-boot` lane of `scheduled-deep-checks.yml` builds `release.yml`'s Windows and Intel Mac bundles without its secrets and uploads, starts each app in a sandboxed vault, and waits for the end of the Rust boot and then for the front end's `boot resolved` line. That second line goes through the backend sink, so a release build logs it, and only a running web view can send it.

## What the first run showed (run 51214811364)

- Both web views start. The Intel Mac app runs through Rosetta on the arm64 runner; its bundle was built, signed, started and resolved in 25 minutes. Windows took 27 minutes to build.
- That run was also the first build of the tray icon (#7636) on either system: it compiles and the app starts. The icon itself is made only when its switch is on, so nothing here drew one.
- The app crate's tests did not compile on Windows: three mirror tests called `std::os::unix::fs::symlink` with no `cfg`. So the tests only Windows compiles had not been runnable there. The three are `#[cfg(unix)]` now.
- With that fixed, one of the tests Windows alone compiles failed (run 51222757550): `socket_kind_pipe_carries_threaded_path` made a named pipe outside a Tokio runtime. It only read back a value it had just built, so it is deleted; `serve_pipe_uses_threaded_path_not_hardcoded_constant` builds the same variant and passes.

`cargo check --target x86_64-pc-windows-gnu --tests -p agaric -p agaric-sync`, with `gcc-mingw-w64-x86-64` installed, finds this kind of break on Linux in minutes.

## Red

- Run 51222757550 built a commit that panics before the end-of-boot line: both systems failed at the start step with "the app ended before it logged …" and the panic in the printed log.
- The step's script, run here against stub apps, also fails when the app dies before the web view reports, when the web view never does, when it reports the retry screen, and when the app dies within the 20 s after.

Green on both systems with the fixes: run 51233784295. `just clippy` and the related Rust tests pass. The independent review had no finding in this diff; it noted that `release.yml`'s comment above the AppImage boot smoke still calls this spike open, which that file's owner takes.

Not covered: installing the bundles, and an Intel processor.
