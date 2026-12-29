# Session 5441 — split the app crate's lib.rs

The second half of session 5440's splits. `src-tauri/src/lib.rs` held the command list, logging, boot, the maintenance jobs and the daemon wiring, so unrelated branches kept meeting in it. Code moves between files; behaviour stays.

- **New private modules:** `command_list`, `logging`, `boot_vault`, `boot_failure`, `cache_gating`, `background_jobs` and `wiring`. Tests moved with the code they cover, and `boot_path_tests` is divided the same way.
- **Left in `lib.rs`:** the module list and re-exports, the WebKit, capture and updater checks, the plugin builder, `boot()`'s order of steps, `setup_app`, the invoke handler and `run()`.
- **Repointed:** the smoke-lane path list in `classify-changes.sh`, the dynamic-SQL baseline, and the docs and comments that named `lib.rs`. `SECURITY.md` and `docs/architecture/threat-model.md` still name it for `agaric_commands!` (now `command_list.rs`) and `cleanup_stale` (now `cache_gating.rs`): the link check runs on every file a push changes, and this machine could not reach the sites those two link to.
- **From session 5440's review:** `e2e/AGENTS.md` says the `// @real-backend` marker is a line of its own, which is what the scan accepts.

Traps:

- A moved log line's tracing target is now its module (`agaric_lib::boot_vault`, not `agaric_lib`). The `agaric` and `RUST_LOG` filters match by prefix, so they still apply.
- `background_jobs` is not `background_tasks`: `scripts/lib/e2e-areas.sh` matches the word "task" to `@editor`, so every edit there would have picked the editor specs.
- A PR that touches only Rust files builds no Android app, so the moved `cfg(mobile)` code needed a dispatch of `android-launch-smoke.yml`. macOS and Windows compile no moved line that Linux does not, except the call to `rfd_boot_failure_dialog`, which is itself built on Linux.

Checked: the same test names and the same commands in the same order before and after, clippy, rustdoc, the fuzz crate, the app crate's tests, and `classify-changes.test.ts`. The dynamic-SQL guard goes red on `cache_gating.rs` without its new baseline line.
