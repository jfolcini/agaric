# Developer Documentation — Agaric

Local-first block-based note-taking app inspired by Org-mode and Logseq. React 19 + TipTap frontend, Rust + SQLite backend via Tauri 2. Event sourcing with materialized views, offline-first sync between the user's own devices.

> Edit this file only with explicit maintainer approval.

## How we work

Read this section first. It outranks everything below it and every nested `AGENTS.md`.

- **Be pragmatic. Simplicity is a value in itself.** The smallest change that solves the actual problem wins. Boring beats clever.
- **Climb the ladder before writing.** Stop at the first rung that holds: it does not need to exist; the codebase already does it; the standard library or the platform does it; an installed dependency does it; one plain line does it; only then the minimum that works. The best code is the code never written.
- **Lazy about the solution, never about reading.** Read the code you touch and trace the real path before picking a rung. A small change you do not understand is a bug with a delay.
- **Lazy, not negligent.** Trust-boundary validation, data-loss handling, security, accessibility, and a test shown red are the floor under the ladder, not rungs on it.
- **Work and code earn their keep.** A guard, test, abstraction, rule, comment, or issue exists because it prevents a real problem someone hit. If it does not, do not add it; if it already exists, delete it. This bar is for guards we write and maintain. A rule an existing linter provides (oxlint, clippy) may be turned on preventively when it encodes a best practice and its hits are real; turning it on means burning its infractions down to zero in the same PR.
- **Do not engineer for speculative situations.** "Could happen" is not a defect. Fix what broke, not what might. Threat model: one user, their own devices, no adversaries (see [Threat Model](#threat-model)).
- **No gold-plating.** No scope creep, no refactor-because-we-were-here, no second guard for the first guard, no observability for the observability, no helper for a one-off, no option nobody asked for.
- **Reviews judge impact.** A finding needs a concrete failure and a named victim. Otherwise fix it if trivial, or let it go. Filing an issue is the last resort, not the default. Over-building is a finding too: a helper, option, abstraction, or paragraph the fix did not need is deleted, not defended. On an approved, green PR a non-blocking note never causes a push by itself: merge as it stands, then act on the notes in a follow-up PR that batches them across the PRs merged in that sweep. Every push to an approved branch is another review round; one follow-up for several PRs is one.
- **Say it once.** A rule and its one reason, in the same breath. No war stories, no archaeology. An issue number is a pointer, not a justification.
- **Names do the explaining.** A comment says why, never what; when the what needs a comment, rename.
- **No figures that rot.** No line numbers, counts, or measurements in comments or docs unless a committed command regenerates them; name a symbol instead. Correcting a claim means fixing every copy of it.
- **Prefer deleting.** Removing a hook, a fallback, a config knob, or a paragraph needs no more justification than this section.

## Documentation Map

| Document | Purpose |
|----------|---------|
| **AGENTS.md** (this file) | Principles, invariants, conventions |
| [docs/BUILD.md](docs/BUILD.md) | Build guide: prerequisites, platforms, Android, CI, troubleshooting |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Deep-dive index: data model, op log, materializer, editor, sync, search |
| [docs/FEATURE-MAP.md](docs/FEATURE-MAP.md) | Feature index: one line per area, linking to its `docs/features/<area>.md` |
| Nested `AGENTS.md`: read before working there | Frontend: [`src/__tests__`](src/__tests__/AGENTS.md), [`src/components/__tests__`](src/components/__tests__/AGENTS.md), [`src/stores`](src/stores/AGENTS.md), [`src/stores/__tests__`](src/stores/__tests__/AGENTS.md), [`src/editor`](src/editor/AGENTS.md), [`e2e`](e2e/AGENTS.md), [`e2e-tauri`](e2e-tauri/AGENTS.md). Backend: [`src-tauri/tests`](src-tauri/tests/AGENTS.md), [`src-tauri/migrations`](src-tauri/migrations/AGENTS.md), [`src-tauri/benches`](src-tauri/benches/AGENTS.md), [`src-tauri/src/commands`](src-tauri/src/commands/AGENTS.md), [`src-tauri/src/mcp`](src-tauri/src/mcp/AGENTS.md), [`agaric-engine/src/materializer`](src-tauri/agaric-engine/src/materializer/AGENTS.md). CI: [`.github`](.github/AGENTS.md) |
| [GitHub Issues](https://github.com/jfolcini/agaric/issues) | Backlog |

## Build Commands

Full guide: [docs/BUILD.md](docs/BUILD.md). Prefer the `just` recipes (`just --list`); each one shells out to the canonical command below.

```bash
bash scripts/setup.sh                            # one-command dev-env setup (= npm run setup = just setup)
npm run dev                                      # browser + tauri mock, ~50 ms HMR — pure UI work
cargo tauri dev                                  # desktop app with hot reload — backend work
npm run test                                     # vitest
npm run typecheck                                # tsc -b across every tsconfig project
cd src-tauri && cargo nextest run --workspace    # Rust tests
PW_PORT=<port> npx playwright test               # e2e on the mock (see e2e/); one port per worktree
just e2e-real e2e-tauri/<file>.e2e.ts            # one real-backend spec (see e2e-tauri/)
just e2e-bridge e2e/<file>.spec.ts               # Playwright specs on the real commands (builds the bridge bin)
just e2e-related --range origin/main...HEAD      # the e2e specs a change can affect, per lane: run them before a push
cargo tauri android build --target aarch64 --debug
prek run --all-files                             # every pre-commit hook
prek run --hook-stage manual --all-files         # the CI-only hooks (self-tests, baselines) the lint job also runs
scripts/push.sh                                  # push after a Rust change (runs the pre-push verify first)
```

Four commands have a wrong-but-plausible form. Use the right one:

- **`npm run typecheck`, never `npx tsc --noEmit`.** The root tsconfig is solution-style, and `--noEmit` without `-b` checks an empty program and exits 0 (#3805).
- **`cargo nextest run --workspace`, never the bare form.** Bare `cargo nextest run` covers only the `agaric` package and silently skips every other workspace member (#3212); same for `cargo mutants --workspace`. `-p <crate>` is narrower still: it compiles no dependent crate and runs none of the boundary oracles in the app crate or `agaric-tests`, so a green `-p` run says nothing about consumers (#3443).
- **`just gen-sqlx`, never `cargo sqlx prepare`.** The bare form compiles only `agaric` and its deps and prunes every query it did not see from the cache (invariant 6).
- **`scripts/push.sh` for anything touching `.rs`, not raw `git push`.** Raw push holds the connection open through the multi-minute pre-push verify and GitHub drops it. `SKIP_CI_VERIFY='<real reason>' git push` skips the verify when it would only repeat CI (docs, CI or tooling-only ranges, a re-push after a review nit, a merge of `origin/main` that only resolves conflicts, a range already run through the full suite); CI is the merge gate.

Cloud sessions run setup automatically; their disk, memory, and hook-wiring limits are in [docs/BUILD.md](docs/BUILD.md#claude-code-on-the-web).

## Key Architectural Invariants

1. **The op log is append-only.** Never mutate or delete, except compaction.
2. **Event sourcing with materialized views.** Commands append to the op log and write primary state atomically in one `BEGIN IMMEDIATE` transaction; the materializer rebuilds derived views (FTS, tag inheritance, page ids, agenda, link graphs) in the background. Three layers: the op log is the typed history with a positional hash chain, not a Merkle one (local ops drive state; foreign devices' ops are stored as audit records with `is_replicated = 1` and never applied); the Loro engine (`loro_doc_state`) is the convergent merge truth for text, the block tree, typed scalar or list properties, and each space's property definitions (a `property_definitions` root per space doc; built-ins are code constants), and disaster recovery reprojects from it (`db/recovery.rs`); SQLite is the derived query view and the home of all derivations. Validation, the built-ins and integrations live in the app layer, not Loro. The engine has a format version (`loro::engine::ENGINE_FORMAT_VERSION`); mismatched peers are rejected at the sync handshake.
3. **Cursor pagination on every list query.** No offset pagination. Exceptions: small fixed-size lookups may return a flat `Vec` with a `limit`; "fetch the Nth row" with a small constant bound may use `OFFSET`, with the reason at the call site.
4. **One roving TipTap instance per mounted `BlockTree`.** The editor roves to the focused block; every other block renders static. Focus is global, so only one block hosts `<EditorContent>` at a time, but the journal week and stream views mount one tree per day. App-level editor access goes through the focus-published registry `src/editor/active-editor.ts`, never a module-level slot. Page mode replaces a page's `BlockTree` with one editor for the whole page, as *Edit as Markdown* replaces it with its buffer, and publishes to `active-editor.ts` on focus like the roving editor. A canvas replaces a page's `BlockTree` with one roving editor that moves between its cards, and publishes to `active-editor.ts` the same way.
5. **OXC only** (oxlint + oxfmt). No ESLint, Prettier, or Biome.
6. **sqlx compile-time queries** (`query!` and friends). After any SQL change run `just gen-sqlx` and commit the one `.sqlx/` cache, `src-tauri/.sqlx`, in the same commit; every member resolves from it. CI's `lint` job checks it against the workspace's queries (`scripts/clippy-sqlx-check.sh`).
7. **`PRAGMA foreign_keys = ON`** on every connection.
8. **ULIDs are uppercase** (Crockford base32), for hash determinism.
9. **Recursive CTEs over `blocks` bound `depth < 100`.** Active-block listings return the `ActiveBlockId` newtype, constructed via `verify_active(pool, &BlockId)`; the `From<String>` impl is for test fixtures only. Soft-deleted rows surface only through `list_trash` / `count_trash`.
10. **Pagination `limit` is validated, not clamped.** Backend IPCs reject out-of-range limits with `AppError::Validation`; frontend call sites take the `SafeLimit` brand from `src/lib/safe-limit.ts`. Caps: `list_blocks` 100, `PageRequest::new` 200, `list_projected_agenda` 500, MCP `list_pages` / `get_page` 100. "All of X" goes through a dedicated no-limit IPC (`list_all_pages_in_space`, `list_all_tags_in_space`, `load_page_subtree`, …). Details: `docs/architecture/queries.md`.

## Architectural Stability

No new tables, op types, Zustand stores, materializer queues, or sync message types without explicit maintainer approval. Nearly every feature fits the existing model:

- **Properties are the extension point.** New per-block metadata goes in `block_properties` + `property_definitions`, not new columns. Check `INTERNAL_PROPERTY_KEYS` (`src/lib/block-utils.ts`) before adding a reserved key.
- **Hot-path properties may be promoted to native columns** only when a measured JOIN cost justifies it and the access is per page load (`todo_state`, `priority`, `due_date`, `scheduled_date`, `space_id` today). The column is then the only SQL copy: `block_properties` rejects a promoted key by `CHECK` (migration 0088).
- Slash commands, filter dimensions, and UI components are additive and cheap. Prefer them.
- If a feature seems to need a migration, op type, or store, stop and ask.

## Coupled Dependency Updates

Some dependencies ship as a stack. Move the whole stack in one commit, or leave it alone and file a `dependencies` issue if the coupled bump needs a major we cannot take.

- **Tauri:** `tauri`, `tauri-build`, every `tauri-plugin-*`, `@tauri-apps/api`, `@tauri-apps/cli`, every `@tauri-apps/plugin-*`. The Android toolchain pins (AGP, Gradle wrapper, KGP, `src-tauri/gen/android/buildSrc/`) belong to `tauri-cli`; regenerate with `cargo tauri android init`, never hand-edit. A bump that moves `wry` or `tao` can change Android JNI initialisation (`src-tauri/agaric-sync/src/android_context.rs`), which CI never runs: read upstream's Android changes and launch the APK before merging.
- **pdfjs-dist:** re-vendor `public/pdf.worker.min.mjs` and bump the pin in `e2e/pdfjs-v6-smoke.spec.ts` (recipe in its header); a mismatch surfaces only as a bare `UnknownErrorException`.
- **React:** `react`, `react-dom`, `@types/react*`, `@testing-library/react`, and every React peer (`@tiptap/react`, `@radix-ui/react-*`, `react-day-picker`, `react-i18next`, …).
- **TipTap:** every `@tiptap/*` on one version line. **Radix:** every `@radix-ui/*` on one major. **StrykerJS:** `@stryker-mutator/core` and `@stryker-mutator/vitest-runner` pin each other exactly, so a split bump fails `npm ci`.
- **SQLx + `.sqlx/` cache:** bump the crate and run `just gen-sqlx` in the same commit.
- **specta + tauri-specta:** same exact `=2.0.0-rc.*`; `ts_bindings_up_to_date` fails on drift.
- **iroh:** `iroh`, `iroh-base`, `iroh-dns` at one exact `=` pin across `agaric-sync` and `agaric-store`; `iroh-mdns-address-lookup` is a caret range resolved against that pin, so re-resolve it in the same commit as any `iroh` bump (its `Endpoint` trait bounds compile only against one `iroh` line).
- **`src-tauri/fuzz/Cargo.lock`:** the fuzz crate is its own workspace that path-depends on the parent crates, so changing any `src-tauri/**/Cargo.toml` requirement invalidates it and `verify-lockfiles` reds. Refresh with `cd src-tauri/fuzz && cargo metadata --format-version 1 >/dev/null`. Never a bare `cargo update` or `cargo generate-lockfile` there (they lift deliberate holds); a targeted `cargo update -p <crate> --precise <ver>` is fine once the lock diff shows nothing else moved. `scripts/bump-version.sh` handles this for releases.

If you bump `X` and wonder whether `Y` moves too, it does, in the same commit.

## Threat Model

Single user, multiple devices they own, no cloud. There is no malicious actor.

- Sync runs over the LAN between explicitly paired devices. Mutually authenticated QUIC (iroh) and TOFU identity pinning exist for integrity and to catch misconfiguration, not to defend against attackers.
- Pairing requires a passphrase proof before an unknown peer is pinned (#855). That is the whole authorization story; do not extend it.
- **Do not add hardening that assumes adversarial peers.** No DoS protection, rate limiting, or traversal guards against sync peers.
- Spend defensive effort on data integrity: no accidental corruption, hash-chain consistency, transaction atomicity.

## Supply-chain pinning

Everything that enters the build from outside the repo is pinned by digest, so a replaced or compromised upstream cannot change what CI runs or what ships:

- **Packages:** the lockfiles (`package-lock.json` integrity, `Cargo.lock` checksums); CI installs with `npm ci`, and `verify-lockfiles` fails on drift.
- **GitHub Actions:** a 40-char commit SHA.
- **Every other tool and download:** `pins.txt`, the one place versions and sha256s live. Workflows read it through a `Read pins.txt` step (`steps.pins.outputs.<name>`), scripts and composite actions through `scripts/pins.sh` (`fetch` checks the sha256 before the file is used). Never write a version or a digest anywhere else; `pins.test.mjs` fails on one.
- **Gradle dependencies (Android):** `src-tauri/gen/android/gradle/verification-metadata.xml`. When a Tauri or plugin bump fails verification, CI regenerates it and commits it to the PR for review; by hand, `just update-gradle-verification` ([docs/BUILD.md](docs/BUILD.md#android)).

Where the installer takes no hash, `pins.txt` pins the exact version, never a range, tag, `latest` or bare major (`setup-java`, sdkmanager packages and the emulator build, a dated nightly, `cargo install`, `cargo binstall`, `uv tool`); `.nvmrc` and `rust-toolchain.toml` do the same for Node and Rust. Runner images, apt and brew packages are the accepted floating exceptions.

Dependabot cannot see these pins. `just pin-bump <name> <version>` moves one and recomputes its sha256s from the new downloads (review that diff: the hashes are trusted on first use), and the weekly `stale-pins` lane of `scheduled-deep-checks.yml` (`just pins-stale`) goes red when one falls behind its upstream past the 7-day cooldown.

Each release artifact ships SBOMs and an OpenVEX document generated together (`.github/actions/syft-sbom`; SECURITY.md § Mitigations). A waiver added to `deny.toml` or `.nsprc` becomes a VEX statement with its `reason` as the impact statement, so write the reason for a reader outside the repo. A waiver that matches no advisory fails `cargo deny` (`unused-ignored-advisory = "deny"`): a bump that clears an advisory deletes its waiver and reruns `node scripts/sync-audit-from-deny.mjs` in the same commit.

## Database

- `notes.db` under the app data dir; WAL mode; foreign keys on; pool of 2 writers + 4 readers.
- Migrations in `src-tauri/migrations/`, auto-run on pool init, append-only. Rules: [`src-tauri/migrations/AGENTS.md`](src-tauri/migrations/AGENTS.md).
- New tables are `STRICT` (FTS5 virtual tables excepted).
- New timestamps are `<col>_ms INTEGER NOT NULL CHECK (<col>_ms >= 0)`, written from `crate::db::now_ms()`.

## Frontend Architecture

- **State:** Zustand stores in `src/stores/`. `usePageBlockStore` is a per-page factory (`createPageBlockStore(pageId)` + `PageBlockContext`); `useBlockStore` holds focus and selection only.
- **Editor:** one roving TipTap instance per mounted `BlockTree` (invariant 4) with the extensions in `src/editor/extensions/`. Serializer: `src/editor/markdown-serializer.ts`, no external deps.
- **Logging:** `src/lib/logger.ts` writes to the console and, at `warn` and `error` only, to the Rust log; production drops `debug` and `info`, so a milestone that must reach the log calls `logFrontend` (`@/lib/ipc-helpers`). Never swallow errors silently; `.catch(() => {})` is banned, use `logger.warn` / `logger.error`.
- **Errors shown to the user** go through `formatErrorForDisplay` (`src/lib/error-display.ts`), never the raw `message`: a coded validation error is translated by its code, and an uncoded one carries a `Validation error: ` prefix the mock leaves out, so only the bridge shows the difference.
- **Style:** 2-space indent, single quotes, no semicolons, 100 columns (oxfmt).

## Frontend Development Guidelines

There is a design system. Use it, extend it, do not bypass it.

| Layer | Location | Contents |
|-------|----------|----------|
| Design tokens | `src/index.css` | OKLch colors, spacing, semantic status/priority tokens, themes, `prefers-contrast` / `prefers-reduced-motion` |
| UI primitives | `src/components/ui/` | Radix + CVA wrappers: Button, IconButton, Select, Dialog, Popover, Badge, Input, ScrollArea, Tooltip, Spinner, … |
| Shared components | `src/components/` (non-page) | EmptyState, LoadingSkeleton, ConfirmDialog, LoadMoreButton, RichContentRenderer, … |
| Shared hooks | `src/hooks/` | useListKeyboardNavigation, useDebouncedCallback, usePropertySave, …; paginated lists use TanStack `useInfiniteQuery` with `src/lib/query-client.ts` |
| Page components | `src/components/` (top level) | JournalPage, PageBrowser, HistoryView, SearchPanel |

Before writing frontend code, check those four places for an existing primitive, component, hook, or token. If nothing fits, add the reusable piece in the right layer, then use it.

**Mandatory patterns**

- CVA variants + `cn()` (`src/lib/utils.ts`) for every component with variants; `Badge` is the reference.
- Radix for every overlay (Select, Dialog, Popover, Tooltip, AlertDialog). Never hand-roll a dropdown or modal. A control under `TooltipTrigger asChild` keys its look on its ARIA state (`aria-checked`, `aria-pressed`), never `data-state`, which the trigger overwrites.
- Semantic color tokens, never raw Tailwind colors where a token exists. `ScrollArea` for scrollable containers, never bare `overflow-auto`.
- 44 px touch targets come from the primitives, so a call site on one adds no touch size; a hand-built control takes `touch-hit-area`, or `coarse:min-h-(--touch-target)` where it paints its whole target (a list or menu row), never `[@media(pointer:coarse)]`, which the desktop app can match for a mouse ([docs/UX.md § Quickstart](docs/UX.md#quickstart)); phone surfaces (sheet or dialog, menu sheet, drawer) keyed on `usePhoneLayout()`, touch-only layout on `useIsTouch() && usePhoneLayout()`, never width alone; a popover holding a field (`Popover`'s `sheetTitle`) and the phone header follow the same rule, listed in full in [docs/UX.md § Touch & responsive](docs/UX.md#touch--responsive); focus rings via `focus-ring-visible` (opaque 3 px; a half-alpha `ring-ring/50` fails 3:1); `aria-label` on every icon-only button, through `t()` i18n keys.
- `EmptyState` for empty lists, `LoadingSkeleton` for initial loads, `Spinner` for action feedback.
- Anything that creates DOM outside React (portals, `ReactRenderer`, `computePosition`) logs failures via `logger.warn`, guards stale callbacks, and carries `data-editor-portal` on its outermost element if it must not blur the editor (`src/hooks/useEditorBlur.ts`). Reference: `src/editor/suggestion-renderer.ts`.
- A list that hears Enter / Space at the document returns early on `pressesFocusedControl` (`src/hooks/useListKeyboardNavigation.ts`), or the key on a button in the view opens the cursor's row instead of pressing the button.
- Searchable pickers and filter inputs debounce IPC with `useDebouncedCallback` at 300 ms; `cancel()` before the non-search path.
- Test a key with `isInternalPropertyKey` (`src/lib/block-utils.ts`), never against `INTERNAL_PROPERTY_KEYS`: canvas connector keys are a prefix family the list cannot hold. Import `NON_DELETABLE_PROPERTIES` (`src/lib/property-save-utils.ts`, mirrors `is_builtin_property_key` in Rust); never redeclare either inline.
- React 19: `ref` is a normal prop (`ref?: React.Ref<T>`); no `React.forwardRef`, no `React.ComponentRef`, no ambient `JSX.*`.
- No `instanceof` against `@tiptap/pm/*` classes in app code (ProseMirror can be loaded twice); duck-type (`'node' in selection`).
- No numeric `limit:` literals in IPC calls; use `safeLimit(n, max)` or a named cap (invariant 10).
- Do not weaken strict settings. An `oxlint-disable` or `@ts-ignore` needs a reason comment and the narrowest scope.
- Hook filenames: kebab-case in `src/editor/`, camelCase in `src/hooks/`.

Components past ~500 lines: extract hooks first, then presentational sub-components, keep re-exports, test each extracted unit.

## Backend Architecture

- **Errors:** `AppError` (`src-tauri/agaric-core/src/error.rs`) serializes to `{ kind, message, code? }`; `Validation` carries a structured `ValidationCode` (construct with `AppError::validation_coded`, read with `validationCode(err)` in TS).
- **Undo:** in-editor via ProseMirror history; page-level via inverse ops in `agaric-engine/src/reverse/`. `purge_block` has no inverse; point-in-time restore also skips `delete_attachment`.
- **Materializer:** foreground queue (256, core tables + `BatchApplyOps`) and background queue (1024, caches/FTS). Failed or dropped tasks persist to `materializer_retry_queue` and are retried with backoff (shorter for tasks a saturated queue shed before they ran, #4208); `ApplyOp` rows are a correctness backstop, cache rebuilds are staleness backstops. `ApplyOp` / `BatchApplyOps` handlers propagate errors for retry, never `.ok()` them.
- **Tag inheritance:** materialized `block_tag_inherited`, maintained transactionally plus a background rebuild.
- **Commands:** `src-tauri/src/commands/`, one module per domain; every command pairs a thin `#[tauri::command]` wrapper with a `*_inner(&SqlitePool, …)` function. Recipe: [`src-tauri/src/commands/AGENTS.md`](src-tauri/src/commands/AGENTS.md).
- **Sync:** `sync_daemon/` (mDNS discovery, QUIC server, `SyncOrchestrator`, per-peer `SyncScheduler`) over iroh in `transport/`. `endpoint::lan_only` keeps iroh's relay and DNS publishing off; its guard tests exist so a `cargo update` cannot re-enable them. `transport/identity.rs` holds the persistent device key that `peer_refs.endpoint_id` pins against.

**Patterns caught in review**

1. Every descendant walk bounds `depth < 100` (invariant 9).
2. Multi-op sequences that must be atomic use `_in_tx` variants or `BEGIN IMMEDIATE`, with a test.
3. Batch by `json_each()`, never N+1. Bulk inserts are chunked multi-row `INSERT … VALUES` under `MAX_SQL_PARAMS`.
4. `total_count` is the post-filter count.
5. An invariant on a write or sync path is `assert!` or `return Err`, active in every build; a violation that only shows in release is silent data corruption (#412, #3726). `debug_assert!` only where the check is measured as hot (`hash.rs`, #1600), and never with side effects, because release builds compile the body out. Sweep: #4638.
6. A function stays under 70 code lines (`clippy::too_many_lines`, threshold in `src-tauri/clippy.toml`). Existing violators carry `#[expect(clippy::too_many_lines)]`, which fails the build once the function is split, so the count only goes down; test and bench code is exempt at the crate root. Sweep: #4639.
7. Release builds keep `overflow-checks` on, so a wrap aborts instead of corrupting. Arithmetic on a value decoded from a peer or a file uses `checked_*` and returns `AppError::Validation`; intended wrap says `wrapping_*`. Sweep: #4640.
8. Slice user text on char boundaries (`char_indices`, `split_at_checked`), never by byte arithmetic: a mid-character index panics, and release builds abort on panic.

## TypeScript Bindings (specta)

`src/lib/bindings.ts` is generated from the Rust command surface. New code imports from `@/lib/bindings`; the few hand-written helpers live in `@/lib/ipc-helpers`. Regenerate after any command signature, arg/return type, or command-list change (the `ts_bindings_up_to_date` test fails on drift), including doc-comment-only changes:

```bash
cd src-tauri && cargo test --lib -- specta_tests --ignored     # or: just gen-bindings
```

## Pre-commit & CI

- **Pre-commit:** `prek.toml` is the list. Formatters auto-fix and abort the commit once; re-stage and commit again. Tool config: `_typos.toml`, `.taplo.toml`, `.github/zizmor.yml`.
- **Pre-push:** `scripts/verify-ci-equivalent.sh` runs a `dev.db` migration preflight, the pre-commit hooks over the files the push changes, then vitest, nextest, doc-tests, and the `sqlx prepare --check` lane scoped to the pushed range. The related Playwright specs run on the mock, and the related `REAL_BACKEND_SPECS` specs on a freshly built `bridge` bin (at most `MAX_RUN_SPECS` each, `scripts/e2e-related.sh`; the whole lane is CI's). Not run locally: WebdriverIO, the manual-stage hooks, the full suites, coverage and bundle-budget gates, bundle builds. A push that only merges origin/main skips the verify. Run one heavy gate at a time; two concurrent nextest/clippy runs get OOM-killed silently.
- **CI:** `.github/workflows/_validate.yml` is the reusable workflow (`detect-changes` gates every lane behind `validate-all`; `playwright` is the mock lane, `bridge-specs` runs the `REAL_BACKEND_SPECS` specs on the real commands). `ci.yml` adds the Linux bundle and Android builds, and on `main` runs every lane whole, WebdriverIO included, and finishes every run that starts testing (the ordering is its comment above `untested`); `release.yml` the cross-OS matrix, attestation, and upload; `scheduled-deep-checks.yml` the weekly benches and mutation sweep. Required contexts on `main`: `dco`, `validate / validate-all`, `e2e-tauri-gate` (the real-binary smoke lane, `e2e-tauri-weekly.yml`: on `main`, on release tags, and on PRs touching capabilities, the Tauri stack, the sync, MCP, mirror or maintenance daemons, boot, media capture or the lane itself; a PR touching UI runs just the smoke specs tagged with its areas).
- **CI capacity is the bottleneck.** The free tier caps concurrent jobs and every push to a PR fans out a full run, so spend runs deliberately: one push per review round, no re-run of a red job except once beside a root-cause fix ("flake" is not a cause), and a PR that is behind `main` merges `main` in only when something merged since its run touches its files or it conflicts.
- **Reviewer:** `claude-code-review.yml` is advisory: the ruleset does not count its review. It reviews a non-draft PR when it is opened, marked ready or reopened, and again when the `re-review` label is added (a push alone does not), and skips a PR whose diff is only Markdown. Its posture is the one in [How we work](#how-we-work): block only on a concrete correctness or security defect.

### Guards earn their keep

The hook list in `prek.toml` is capped (`scripts/check-hook-budget.mjs`). Adding a guard is a trade, not an addition. Add one only when all five hold:

1. The defect has occurred; cite where.
2. Nothing else already catches it (`rustc`, `tsc`, `oxlint`, `clippy`, `sqruff`, `typos`, `knip`, a test, another guard).
3. It runs in under 500 ms, or is CI-only (`stages = ["manual"]`).
4. It fails loudly: file, line, fix.
5. It fails closed: an input it cannot parse, or a scan that could not look (empty selector, missing root, unreadable file), is a violation, never "found nothing".

Every hook carries a `# WHY: <defect class> — <#issue>` line directly above it. Adding a guard means deleting or justifying every guard it overlaps. A self-test exists only for a guard that parses source with its own parser; anything else that needs tests gets a vitest file. A guard that has never fired on a real defect is a liability: delete it. Deleting a guard needs no justification beyond this section. Review of a guard PR stops once it catches its cited defect and fails closed; inputs only our own files produce are not findings.

## Releases

Maintainer only, through `scripts/release.sh <version>`; the tag push publishes. Never push a release tag on the maintainer's behalf, never hand-edit version manifests, and do not add a CI bump button backed by a PAT. Guide: [docs/BUILD.md § Releasing](docs/BUILD.md#releasing).

## Testing

### Conventions

- Every exported function: happy path + error path. Every component: render + interaction + `axe(container)`. Every component that calls IPC: a rejection-path test.
- Rust tests in `#[cfg(test)] mod tests`; frontend in `__tests__/`. Details: [`src-tauri/tests/AGENTS.md`](src-tauri/tests/AGENTS.md), [`src/__tests__/AGENTS.md`](src/__tests__/AGENTS.md).
- Doc-tests only for pure helpers reachable through a public path; never for anything needing a pool or Tauri state. `cargo test --doc` runs them (nextest does not).
- Frameworks: vitest-axe, fast-check, insta. Benches: Criterion, run weekly by `scheduled-deep-checks.yml`, not per PR ([`src-tauri/benches/AGENTS.md`](src-tauri/benches/AGENTS.md)).
- Assert exact counts (`assert_eq!(count, 5)`), not inequalities.
- React 19: state updates from non-React sources (workers, timers, IPC promises) need `act(async …)`, `findBy*`, or `waitFor`. No sleeps.

### Acceptance is falsification

A test that cannot fail covers nothing. Before calling a test done, break the code it covers, see it go red, restore. Falsify in one shell command that backs up under a name of its own (`b=$(mktemp); cp /abs/f "$b"`: `/tmp` and the scratchpad are shared by every agent in the session), restores on exit (`trap 'cp "$b" /abs/f' EXIT`; a relative path misses after a `cd`), mutates once (a second mutation in the same command backs up the first's mutated file), confirms the mutation applied (`! cmp -s`), and runs: a mutation left between tool calls by an interrupted run has shipped (#4287). The red must be the assertion you predicted; a build break or startup failure is not a kill. Run `git diff` before your final message. Where mutation testing reaches the code, a killed mutant is the strongest form:

```bash
node scripts/run-mutation.mjs <module>       # frontend
cd src-tauri && cargo mutants --workspace --in-place   # Rust, in a throwaway worktree; src-tauri/tests/AGENTS.md § Mutants
```

Three test shapes that look like coverage and are not: the vacuous assertion (restates a precondition the test set up), the unreachable condition (a branch that cannot be taken; delete the code), and the half-covered pair (one arm of a symmetric property pinned, the other open, including a guard body tested without its call site). Ask of every test: *what production change would redden this?*

The same applies to prose: a comment or issue body that claims something was checked is a hypothesis until re-run. Cite issue numbers, not "filed separately". Delete comments that describe deleted code. When something cannot be tested, say so in the module docs.

### Testing invariants (anti-drift)

The browser/e2e Tauri mock (`src/lib/tauri-mock/`) is a hand-maintained second implementation of the backend. These rules keep it, and the e2e estate built on it, honest:

1. **Assert durable, re-queried effect, never call shape.** `expect(invoke).toHaveBeenCalledWith(…)` proves the frontend asked, not that anything persisted. Persist, re-query, assert the state.
2. **The mock is a contract pinned by conformance fixtures.** Every state-mutating handler is driven by a `conformance/fixtures/*.json` fixture whose `expected` is authored by the backend and asserted by both sides (recipe: [`src-tauri/tests/AGENTS.md` § Conformance fixtures](src-tauri/tests/AGENTS.md#conformance-fixtures)). Read commands are pinned through `queries` steps the same way; `conformance-coverage.test.ts` fails a new command without a fixture or a reasoned waiver. Wiring: `conformance_query.rs` + the `WIRE` table in `conformance-query.ts`.
3. **A migration that touches a table the mock references updates the mock in the same PR.**
4. **A bug that reached a user lands a spec on the real backend.** That is a Playwright spec on `REAL_BACKEND_SPECS` (the bridge, [`e2e/AGENTS.md`](e2e/AGENTS.md)), or, only when the real binary alone can show it, a test in an `e2e-tauri/` smoke spec ([`e2e-tauri/AGENTS.md`](e2e-tauri/AGENTS.md) lists the classes).
5. **Every user-facing feature lands with an end-to-end spec of at least its happy path, in the lane that can show its failure.** A scenario the mock cannot show failing goes on the bridge, in a spec listed in `REAL_BACKEND_SPECS`, with the tests that need a mock hook tagged `@mock-only`. Such scenarios are a sequence of several IPC calls, a view the materializer keeps up to date (`agenda_cache`, `pages_cache`, `tags_cache`, FTS), bytes on disk, or a path the mock does not model. A scenario only the real binary can show goes in `e2e-tauri/`, as an `it` in an existing smoke spec where one fits. Those are boot or restart, a capability or ACL grant, CSP, a plugin, a daemon (sync, MCP, mirror, maintenance) or WebKitGTK behaviour. Everything else goes to `e2e/`. Persistence is checked by navigating away and back and re-querying, never by reloading; the spec is shown red once by breaking the code it covers. #5365 is the reference sweep.

### Running tests efficiently

- The inner loop is cheap checks plus the relevant part of the slow ones: `just check-fe` / `just check-be` (typecheck, lint or clippy, and the tests the change can break) and the e2e specs `just e2e-related` selects. The full suites are CI's job; do not repeat them locally.
- Rust: `cd src-tauri && cargo nextest run --workspace -E 'test(name)'`. Use nextest, not `cargo test`, for anything that reads a process-global counter and asserts on the delta (`tests/command_integration/conformance.rs` does); see `src-tauri/tests/AGENTS.md` § "Process-global state".
- TS: `npx vitest run <paths>`. Vitest does not type-check; run `npm run typecheck` too.
- e2e: every top-level test or describe title in `e2e/` and `e2e-tauri/` ends with its area tags (`… @editor @pages`, vocabulary in `scripts/lib/e2e-areas.sh`); `node --test scripts/e2e-related.test.mjs` (run by `lint`) fails a spec without a known one. `just e2e-related` selects specs by these tags; where it prints "the whole lane", CI's run is the check.
- A filter that selects zero tests exits 0 (vitest `-t`; nextest under `--no-tests=pass`, as in `scripts/test-related-rust.sh`). Read the count on the summary line, never an exit code through a pipe.
- A whole-workspace nextest run can outlast a foreground tool call: split it with `--partition count:1/2` and `count:2/2`, or run it in the background.
- The hooks run fmt and oxlint at commit and clippy at push, and only when wired (cloud sessions can leave them unwired). Before handing off a Rust change, run `cd src-tauri && cargo clippy --workspace --all-targets -- -D warnings` yourself; `--lib` skips test code and `-p` skips the other crates.

### Verifying UI at runtime

Playwright runs the real frontend against the in-memory mock, no native build needed: `npx playwright test e2e/<file>.spec.ts --workers=1 --reporter=list`. Helpers in `e2e/helpers.ts`; click by accessible name; screenshot with `page.screenshot` and read the image. When a manual check found something, land the spec. See [`e2e/AGENTS.md`](e2e/AGENTS.md).

## Code Quality Enforcement

Strict settings are project-wide; do not weaken them.

- TypeScript: `exactOptionalPropertyTypes`, `noImplicitReturns`; `paths: { "@/*": ["./src/*"] }` with no `baseUrl`.
- oxlint (`.oxlintrc.json`): `require-await`, `explicit-length-check`, `only-throw-error`, `no-default-export`, `no-non-null-assertion` all error.
- Rust: `unsafe_code = "deny"`; clippy warnings are errors.

## Performance Conventions

At 100K blocks paginated lists stay flat; batch via `json_each()`. Lazy hash computation was rejected because the sync protocol verifies hashes up front. A performance claim needs a committed harness that reproduces it; report direction and noise band, never a delta inside its noise. When replacing a query implementation, keep the old one as a `#[cfg(test)]` oracle and assert both agree. Background rebuilds read from the reader pool and take a write connection only for the final transaction.

## Search & FTS

Detail: [`docs/architecture/search.md`](docs/architecture/search.md).

1. New search filters are fields on `SearchFilter` (`src-tauri/agaric-store/src/search_types.rs`) with `#[serde(default)]`, never new positional args.
2. `SearchBlockRow.snippet` carries the `SNIPPET_HL_OPEN` / `SNIPPET_HL_CLOSE` sentinels (U+E000 / U+E001), not HTML; only the MCP tool turns them into `<mark>`. Renderers split on them (`parseSnippet`) and emit text nodes; never `dangerouslySetInnerHTML`.
3. The inline filter syntax parser at `src/lib/search-query/` is the single source of truth; register new prefixes through `registerTokenPrefix`, never fork the parser. `parse(serialize(parse(s))) === parse(s)` is property-tested.
4. `MatchOffset` is UTF-16 code units, converted in Rust (`fts::toggle_filter::byte_to_utf16_offsets`). The frontend slices `substring(start, end)` directly.

## Pages view

Detail: [`docs/architecture/pages-view.md`](docs/architecture/pages-view.md).

1. `list_pages_with_metadata` rejects stale cursors with `ValidationCode::RequiresRefresh`; the frontend drops the cursor and refetches page 1. New sort keys reuse the existing `Cursor` slots (`deleted_at`, `seq`, `position`, `id`), never new fields.
2. `PageRow` stays inside `src/components/PageBrowser/`.
3. Sort comparators do not allocate; materialize lookups before `Array.sort`.

## Filters

Detail: [`docs/architecture/filters.md`](docs/architecture/filters.md). A `FilterPrimitive` (`src-tauri/agaric-store/src/filters/primitive.rs`) is a value; a `Projection` compiles it per surface. Adding a primitive to a surface is a deliberate change in both that surface's `ALLOWED_KEYS` set and its `Projection` impl. New search filter dimensions go through `SearchProjection`, not the legacy fragments in `fts/filter_builder.rs`.

## Android

- Debug and release APKs build, install, and run. Release uses R8; verify keep-rules when adding reflection-based deps.
- Diagnose with `adb logcat | grep RustStdoutStderr`; it works on a release build. Only `run-as` needs a debuggable build.
- Generated project: `src-tauri/gen/android/`. Min SDK 30, target 36, NDK 27, Java 17. 64-bit only (`aarch64`, `x86_64`); do not re-add 32-bit targets.
- Emulator: `emulator -avd spike_test -gpu host &`. DB path: `/data/data/com.agaric.app/notes.db`. More in [docs/BUILD.md](docs/BUILD.md#android).

## State Files

| File | When |
|------|------|
| `docs/session-log/session-NNN-<slug>.md` | One file per session, never edited after merge; see `docs/session-log/README.md` |
| [GitHub Issues](https://github.com/jfolcini/agaric/issues) | Only for a user-visible failure you are deferring, something that blocks planned work, or a design decision; name who is hurt and how |
| `docs/features/<area>.md` | When a user-facing feature is added or changed; the matching `docs/FEATURE-MAP.md` row only for a new area or a changed one-line summary |
| `AGENTS.md` | Only with maintainer approval |

Orchestration workflow: [the `batch-issues` skill](.claude/skills/batch-issues/SKILL.md).

<!-- code navigation -->
## Code Navigation

Prefer symbol-aware tools when the agent has them. `code-review-graph` is declared in [`.mcp.json`](.mcp.json) but optional (needs `uvx`) and not a prerequisite. If the tools are absent or fail on a target, use Grep/Glob/Read and move on; do not retry a missing tool. A symbol server's root is the main checkout, so edits from a git worktree must go through Read/Write/Edit with absolute paths.
