<!-- markdownlint-disable MD060 -->
# Bindings, Tooling, Security

Architectural contracts at the language / process boundaries. Workflow + catalogues live in [`docs/BUILD.md`](../BUILD.md); this file documents the **rules**, not the commands.

## Type-safe IPC bindings

The `agaric_commands!` macro in `src-tauri/src/lib.rs` is the **single source of truth** for the Tauri command surface. It expands to `tauri_specta::collect_commands!`, which feeds both:

1. The production invoke handler (`Builder::invoke_handler`, real runtime).
2. The TypeScript bindings export.

Because both consumers come from the same token tree, the handler and the bindings cannot drift. Add a command in one place → both update.

Bindings are generated into `src/lib/bindings.ts` by the `regenerate_ts_bindings` ignored test (`cargo test --lib -- specta_tests --ignored`). The generated file is checked in. A Rust test gate (`ts_bindings_up_to_date`) runs in CI; the generated content is whitespace-and-header-normalised before compare, so cosmetic diffs don't fail the gate.

The frontend never calls `invoke()` directly (enforced by an oxlint `no-restricted-imports` entry in `.oxlintrc.json`). It calls the generated `commands.*` surface and unwraps with `unwrap` from `@/lib/app-error`; the few hand-written helpers live in `src/lib/ipc-helpers.ts`. See [`frontend.md § Tauri command surface`](frontend.md).

## Compile-time SQL

Every `sqlx::query!` / `sqlx::query_as!` is validated at compile time against the schema. The offline cache is `src-tauri/.sqlx/` (checked in); CI's `lint` job (`scripts/clippy-sqlx-check.sh`) and the pre-push verifier's Phase E fail on a stale cache.

Runtime `sqlx::query()` (no macro) is restricted to genuinely-dynamic SQL: recursive CTEs, FTS5 query builders, snapshot ops, sync protocol fan-out. The `check-dynamic-sql` prek hook (#646) enforces this: it counts runtime `sqlx::query(`/`query_as(`/`query_scalar(` sites per production file against a checked-in baseline (`src-tauri/dynamic-sql-baseline.txt`) and fails any file that grows past its baseline unless every dynamic site in it carries a `// dynamic-sql: <reason>` marker. Existing sites are grandfathered; the gate applies back-pressure toward the compile-checked macro forms for new code. The marker attaches to the *statement*, not to a fixed line offset — it counts on the call line, on any earlier line of the same statement, or anywhere in the comment run directly above it, so a `cargo fmt` reflow cannot orphan a valid one. Files carrying a whole-file `#![cfg(test)]` inner attribute are skipped: they cannot reach a release binary.

Re-anchoring is scoped: `node scripts/check-dynamic-sql.mjs --update-baseline <path>...` rewrites only the named entries and leaves every other line byte-identical (bare, it takes the production `.rs` files in your current diff; `--all` regenerates everything). The guard also fails when the baseline records MORE sites than the tree has, or names a file the scan no longer covers: every stale entry is headroom a future unjustified site could be added into unnoticed.

## ULID + timestamp type-level contracts

Two invariants ride at the type level:

- **ULID uppercase Crockford-Base32** — `BlockId::Deserialize` / `::new` / `::from_trusted` all normalise. The op-log blake3 preimage is hash-stable only when this normalisation is, so the contract is enforced at construction. Lowercase ULIDs round-trip back to uppercase before storage.
- **Timestamps that get compared are INTEGER epoch-ms, not strings.** `op_log.created_at` is `INTEGER` epoch-ms (migration 0079), sourced from `crate::db::now_ms()` and compared **numerically** — the reverse-op "find prior op" queries rely on that intrinsic integer ordering, so there is no lex-collation or `Z`-suffix hazard. `now_rfc3339()` (a lex-monotonic `Z`-suffix string, millisecond precision) is retained only for legacy TEXT columns not yet migrated (e.g. `property_definitions.created_at`) and for log/display output; new tables take epoch-ms per the AGENTS.md timestamp-encoding rule.

Both contracts are documented at the construction site and enforced by tests.

## Dev tooling

The single source of truth for all pre-commit / pre-push gates is `prek.toml`. CI invokes `_validate.yml` (a reusable workflow shared by `ci.yml` and `release.yml`), whose `lint` job runs the same hooks plus the `manual`-stage ones; its other jobs run the test suites. The pre-commit vs pre-push split and the pre-push verifier are in [`ci-and-tooling.md`](ci-and-tooling.md).

Notable hooks that enforce architectural contracts:

- **`tauri-command-sanitize`** — see Security § Error sanitization below.
- **`tauri-mock-parity`** — fails if `src/lib/tauri-mock/handlers.ts` is missing a handler the frontend calls.
- **`lib-layering`** (CI-only, `manual` stage) — ranks the frontend tiers `lib(0) ← stores(1) ← hooks(2) ← components(3)` and fails CI where a lower tier imports a higher one. No baseline: any upward import fails. Distinct from `import-cycles` (which only proves acyclicity) and `store-layering` (store-to-store edges only); `src/editor/`, `src/workers/` and `src/types/` are out of scope on both sides. Full rules in [`frontend.md`](frontend.md) § `lib-layering` — the frontend tier guard.
- **`migrations-immutable`** — refuses changes to already-shipped migrations.
- **`migrations-strict-tables`** — every new schema migration must use `STRICT` mode.
- **`ipc-error-path-coverage`** — every Tauri command's error paths must be exercised by tests.
- **`snapshot-redaction`** — insta snapshots must not contain ULIDs or timestamps.
- **`axe-presence`** — every frontend component test must include an `axe(container)` audit.
- **`main-module-detection`** — a guard script's "am I the process entry point?" check must realpath **both** sides. `import.meta.url` / `import.meta.filename` is the resolved real path while `process.argv[1]` is the path as invoked, so the naive comparison is false through a symlinked `scripts/` dir, repo root or checkout — and the guard then exits 0 having run nothing, which is indistinguishable from a clean pass (#3373).

## Security

### Threat model

Single-user, local-only. The DB is in the user's home directory; kernel-level filesystem permissions are the trust boundary. No rate limits, no per-agent budgets. An MCP agent's token keeps it to its mode and spaces against its own mistakes, not an attacker — if an attacker can write to your home directory, they already have your data.

Full threat model in `SECURITY.md`. This file documents only the **architectural mechanisms**, not the policy.

### Error sanitization at the IPC boundary

Every Tauri command wraps its inner body with `sanitize_internal_error` (`src-tauri/src/commands/mod.rs`). The wrapper:

- Collapses internal `AppError` variants (`Database`, `Migration`, `Io`, `Json`, `Channel`, `Internal`, `Snapshot`) into a generic `Internal("an internal error occurred (err: <id>)")` over the wire; the id finds the cause in the log.
- Names the three storage failures the user can act on, read off that same error by `AppError::storage_failure` (SQLite's primary result code, or the I/O error kind): `storage_full`, `storage_read_only`, `storage_corrupt`. The frontend shows each once ([frontend.md](frontend.md#storage-failures)).
- Lets user-facing variants (`Validation`, `NotFound`, `InvalidOperation`, `NonReversible`, `Ulid`, `Conflict`, `PoolTimedOut`, `Cancelled`) pass through with their original message.

The split prevents accidental leakage of file paths, SQL errors, OS error codes, etc. to the frontend (and from there to user-facing toasts, screenshots, bug reports).

Enforced by the `tauri-command-sanitize` prek hook: every new `#[tauri::command]` must wrap its inner with `.map_err(sanitize_internal_error)`.

### Storage

- **No encryption at rest** by the app itself. The OS handles disk encryption (FileVault / BitLocker / LUKS / Android FBE). SQLCipher was rejected (overhead + key management complexity not worth the marginal threat).
- **Integration tokens** (GitHub / GitLab, for issue status) live in `integrations.json` in the app data dir, owner-only and never synced (`agaric-store/src/issue_status/integrations.rs`).
- **The sync identity is a file, not a keychain entry.** `sync-endpoint.key` holds this device's 32-byte ed25519 iroh secret, hex-encoded, mode `0o600`, in the app data dir (`agaric-sync/src/transport/identity.rs`). OS full-disk encryption is the confidentiality boundary, as it is for `notes.db`.

### Code-level

- `unsafe_code = "deny"` for every crate, in `[workspace.lints.rust]` or the member's own `[lints.rust]`. The only escape hatch is a per-file `#![allow(unsafe_code)]`, and each one must be listed in `src-tauri/unsafe-allowlist.txt` (audited by the `unsafe-allowlist` prek hook). See [`ci-and-tooling.md`](ci-and-tooling.md) § JNI / Android unsafe_code reconciliation.
- `gitleaks` pre-commit hook + GitHub secret scanning.
- `cargo deny` pre-commit, `npm audit` pre-push.
- `zizmor` pre-commit on GitHub Actions workflows, with no baseline; the few accepted findings are suppressed inline ([`ci-and-tooling.md`](ci-and-tooling.md)).
- CodeQL and OpenSSF Scorecard weekly; Dependabot keeps deps current.

## Observability

`tracing` macros throughout the Rust code. The OS-correct app data directory hosts the log file (`agaric.log` rolled by `tracing-appender`). `RUST_LOG` adds directives to both the file and the console; `AGARIC_STDERR_LOG`, when set, is the console's filter in place of those (the real-backend e2e harness sets it to `warn`, and the full log is in its diagnostics artifact). `src/lib/logger.ts` mirrors structured logging on the frontend and forwards `warn` / `error` to the Rust log, which the `BugReportDialog` attaches.

`reportIpcError` (`src/lib/report-ipc-error.ts`) is the helper for a failed command the user must hear about: it logs the error with its context and shows a translated toast.
