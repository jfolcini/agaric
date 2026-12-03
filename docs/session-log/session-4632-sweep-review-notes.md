# Session 4632 — the sweep's review notes, flakes, and a whole-project lint

The maintainer asked for one PR that settles every unaddressed review finding on the PRs merged on 3 Dec, fixes the flaky tests, and formats and lints the whole project.

- **Review findings.** None of the 38 PRs merged that day had an open blocking finding. The non-blocking notes:
  - Fixed in this PR: stale "nightly" wording and a slot-minute figure from #7247, a false Android-trigger comment, `file-scheduled-failures.test.mjs` modelling `full-suite` as nightly when the workflow runs it weekly, the shortcut sentence from #7243, the Shift+click fallback in a phone layout from #7256 (documented, since a background tab exists there), the trailing `use` in `front_matter.rs` from #7255, and the canvas and undo notes below.
  - The canvas notes: a first property read that fails fixed the unplaced grid at the origin, so a later good read drew the unplaced cards on top of the placed; an erased card's page-store subscription outlived the view, so clearing that card later discarded it; Copy link dropped the clipboard error (the palette's copy did too, fixed beside it); one toast id named only the move case; `undoByRefs` and `discard` repeated one revert.
  - Not fixed:
    - `desktop_re` names `src-tauri/.cargo/config.toml`, which does not exist, but `classify-changes.test.ts` pins that entry.
    - The side-pane test for a page moved out of the space already exists, and it fails when the close is removed.
    - `formatEdge`'s merge and the edge `label` member serve the Label action plan #7214 still has to build.
    - A template copy keeps `canvas_edge_*` keys pointing at the source page's cards. #7214's `Duplicate` row already states this, and its post-v1 item 3 remaps them.
    - `useCardEditor.ts`'s `keys` memo note waits for #7257, which edits that file.
- **The grid fix moved.** Clearing the grid in `settle` after a failed first read was not enough: the page load that sends the second read also replaces `blocks`, and the layout effect's `rebuild(false)` fixed the grid again before the read answered. `rebuild` now stores the grid only from a read that answered.
- **Flakes.** A sweep of every CI, e2e-tauri, deep-check and release job from 30 Nov to 3 Dec found nothing open:
  - `journal-header-sections.spec.ts` failed on a Monday, the week view's first day, and #7183 fixed it.
  - `micro-animations.spec.ts` read a popover's width mid-zoom; #7225 reads the layout width.
  - `mcp-settings-channel.e2e.ts` was main broken in a lane the path filter skips on most PRs, fixed by #7240.
  - The canvas press race is #7257's.
  - nextest logged no failure and no FLAKY line.
- **Whole-project format and lint** on current `main`: `npm run lint`, oxfmt, `cargo fmt`, `prek run --all-files`, `prek run --hook-stage manual --all-files` and `cargo clippy --workspace --all-targets -- -D warnings` all came back clean. The one remaining output is Cargo's warning about `panic` in `[profile.bench]`, which the comment above that profile explains and keeps.

Ran:
- `npm run typecheck`
- `npm run lint`
- vitest over the canvas tests, the undo store tests and `CommandPalette.test.tsx`
- `node --test scripts/file-scheduled-failures.test.mjs`
- `prek run` over the changed files

Every new test was shown red by a restoring mutation.
