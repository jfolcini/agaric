# Session 4618 — Split the engine's import.rs; shared lists in key order

The maintainer asked for the recommendations of a read-only hotspot analysis (2026-12-03, `origin/main` d5860d1) that ranked files by merge conflicts. Two conflict-reducing refactors, one PR, two commits.

## The import split

`src-tauri/agaric-engine/src/import.rs` (9,817 lines, 9 merge conflicts in three months) is now the `import/` directory, moved verbatim in the shape of #6389:

- Code seams: `types`, `properties`, `task_syntax`, `fences_links`, `foreign_inline`, `vault`, `outline`, `block_lines`, `front_matter`, `block_refs`. Four differ from the analysis's proposal. Front matter, property lines and the Logseq `((uuid))` refs had no seam in it, so they got `front_matter.rs`, `properties.rs` and `block_refs.rs`. The proposed `outline.rs` is split in two: `outline.rs` keeps the entry points and `block_lines.rs` takes `Scan`, `parse_block_lines` and the line probes. That puts the four most-touched hunks in two files instead of one.
- One file per former inline test module, under its old module name, so every test path (`import::tests_l9::…`) is unchanged; `line_soup` keeps its `pub mod` and its cfg.
- `mod.rs` holds the module doc, the shared `use` lines, the declarations and a `pub use <seam>::*` per seam. Each seam starts with `use super::*;`. A helper that another seam or a test module reaches went to `pub(super)`, found by compiling, not by hand.
- Two tools derive paths from the source file. insta looks for snapshots beside it, so `src/snapshots/` moved to `src/import/snapshots/` (all 27 were import's) and their `source:` header was updated. proptest's seeds are keyed by the file, so `proptest-regressions/import.txt` became `proptest-regressions/import/parse_proptest.txt`.
- Comments and docs that named `import.rs` now name the seam file that holds the symbol. Session logs are left as written.

Pure-move proof:

- The multiset of non-blank code lines, ignoring `mod` and `use` lines and `pub(super)`, differs only by the 19 closing braces of the inlined modules, the ten new `//!` seam headers, and lines rustfmt reflowed. Those reflows are dedented test bodies it joined and widened signatures it split. Token by token, the only difference beyond those braces is one net comma: rustfmt added trailing commas to two split signatures and dropped one from a joined call.
- `cargo nextest list -p agaric-engine` before and after: the same 1,413 tests by name, 208 of them under `import::`. All 208 pass.
- `cargo doc -p agaric-engine --no-deps` is clean under `-D warnings`. `import` has no doc-tests.

## Shared lists

- `FIXPOINT_SEEDS` is in issue order. The nine audit seeds now name their issues (#2412–#2420), and the #4049 table-cell and #4053 groups move ahead of #4071. Seed content is unchanged and the suite still runs 87 tests.
- `interactive_slo`'s `slo_green` is alphabetical. Its inline comments were dropped, because each repeated a probe's own doc or its helper's or module's. Sorted, they would have sat over probes they did not describe. `slo_problem` keeps its order, because `problem_tier_verdict` reads what the earlier probes recorded and must run last.
- `conformance_command.rs`: unchanged. Its `mod tests` conflicts were all the `MUTATING_ARM_COUNT` bump, which #6720 deleted. Since then the file only grows inside `RETURN_SHAPE`, beside related commands, not at a tail.
- `mcp/tools_ro.rs`: unchanged. With no `rustfmt.toml`, stable rustfmt packs a one-per-line `use crate::commands::{…}` list back to `Mixed`. `imports_layout` and `imports_granularity` are nightly-only.

## Suites run

`SQLX_OFFLINE=true cargo check --workspace --all-targets`; `just check-be`'s parts over the range (`cargo fmt --all --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `scripts/test-related-rust.sh --range origin/main...HEAD`), since the recipe takes no range; `npm run typecheck`; `just check-fe`; vitest over the range, which selected the whole suite. The mock Playwright lane (the range touches a mock handler, so the whole lane) and the eleven WebdriverIO specs `e2e-related` names were left to CI: the TypeScript changes are comments and one test title.
