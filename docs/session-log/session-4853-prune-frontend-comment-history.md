# Session 4853 — Prune history from frontend comments

Comment-only sweep of `src/` for comments that narrate how the code got here instead of saying why it is as it is: issue-number archaeology, "Phase N" labels, dated incident stories, review-round notes, and references to things that no longer exist.

What went:

- `usePaginatedQuery` is gone from every non-test comment (TanStack `useInfiniteQuery` replaced it); the `pre-migration` observability notes went with it.
- File:line references and other line-number pointers were replaced with symbol names.
- `useSyncEvents`' header now says it handles three events; `safe-limit.ts` no longer calls closed #4411 "being retired" and says the brand is a validated-constructor marker, not enforcement.
- The heavy-narration files named in the review were condensed to the WHY: `PairingDialog`, `ui/popover`, `CommandPalette`, `HistoryPanel`/`HistoryView`, `BlockTree`, `use-block-action-orchestration`, `useDraftAutosave`, `use-roving-editor`.
- `use-roving-editor` keeps its re-exports with a comment saying they exist only for `compute-content-delta-canonicalization.test.ts`; the code is untouched.

Traps:

- The `BlockPropertyEditor` reference to `TagValuePicker` was already gone with the shared tag search; no edit was needed.
- Bare `#NNNN` pointers that a WHY still needs, and the legacy-key notes in `preferences.ts` and `history-utils.ts`, stay.
- Generated `src/lib/bindings.ts` carries the same "Phase N" prose; it comes from Rust doc comments, so it is left for the backend sweep.

Verification: each changed `.ts`/`.tsx` file transpiles to identical JavaScript with comments removed before and after (so only comments changed); `npm run typecheck`, `oxlint` and `oxfmt --check` over the changed files are clean. No tests ran, since no code changed.
