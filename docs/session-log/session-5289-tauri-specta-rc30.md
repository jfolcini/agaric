# Session 5289 — tauri-specta rc.30

**Ask.** Upgrade tauri-specta, and do not merge it until 1.1.0 is released. It came out of a trial of Tauri 3 alpha: v3 needs rc.30, and rc.30 also runs on Tauri 2.13, so the bump can land first and alone.

**Versions.** tauri-specta rc.30 requires `specta =2.0.0-rc.29` and the `specta-*` 0.0.16 line, all published on 2026-12-08 or 09. `cargo update -p tauri-specta --precise 2.0.0-rc.30` moved them, added `tauri-specta-pin` (no code: it holds Tauri at 2.x) and removed `specta-util`, `Inflector` and `paste`. It also re-pointed two unrelated `syn` edges (`cssparser-macros`, `data-encoding-macro-internal`), put back by hand. `paste` was the only crate behind RUSTSEC-2024-0436, so that waiver is gone from `deny.toml` and from the `osv-scanner.toml` files generated from it.

**What upstream changed.**

- A command needs only `#[tauri::command]`; `#[specta::specta]` is gone. A branch that adds a command with it merges cleanly and then does not compile: delete the line.
- specta's `chrono` feature is now `chrono04`.
- A command may take sixteen arguments, not ten. The comments that gave the number no longer do; `src-tauri/src/commands/AGENTS.md` is the one place that states it.
- With one shape per type, an `Option` field now exports as `field?: T | null`, because serde reads a missing key as `None`. That was over 400 type errors in more than 100 files, all to handle an `undefined` that a result never holds. `NullableOptions` in `specta_tests` takes off the mark that rule reads, so no type in `bindings.ts` changed. A field with `#[serde(default)]` or `#[specta(optional)]` stays optional.
- Phase-split export, the other way out, was far worse: it turns a type with an `Option` field into the union of its two directions.
- `bindings.ts` always holds `tauriEvents` now, typed listeners for Tauri's own events. Nothing uses it, and upstream has no switch for it.

**Shown red.** With the `remove("specta:nullable")` line replaced by `let _ = field;` (`just falsify`), `cargo nextest run --lib -E 'test(ts_bindings_up_to_date)'` fails on "TypeScript bindings are stale".

**Ran.** `just gen-bindings`, `just clippy`, `cargo deny check`, `npm run typecheck`, `npm run build` with the bundle budget, and the hooks of the pre-push verify. Its nextest phase was killed for memory on this 8 GB box, so it ran on its own with `CARGO_BUILD_JOBS=1`: 9043 passed. Vitest ran the files that mock `@tauri-apps/api/event`, plus `src/lib/tauri-mock`, `src/lib/__tests__` and `src/__tests__`. One test failed: `last-edited.test.ts`, "stays inside the years the engine reads", expects a clock at or behind UTC. It passes with `TZ=UTC`, and this change touches neither it nor its code.
