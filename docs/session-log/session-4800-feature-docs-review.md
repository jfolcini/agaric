# Session 4800 — feature docs checked against the code and cut to what a user needs

Javier asked for a deep review of the feature documentation: complete, up to date, accurate, and not excessively detailed. Scope was `docs/FEATURE-MAP.md`, `docs/features/*.md`, `docs/SEARCH.md` and `docs/PAGES.md`.

Three passes of subagents: twelve reviewers read each doc against the code (accuracy, staleness, completeness, excess detail; one swept the code side for undocumented surfaces), ten validators re-checked every finding against the code before applying it to the doc they owned, and five fresh checkers read the resulting diff for new errors and lost behaviour. No finding was applied on a reviewer's word alone.

The rule used for detail: a feature doc says what a user can do, where, how to reach it, the behaviour they rely on or would be surprised by, limits and platform differences. File paths, symbol and table names, test names, issue numbers, history and exhaustive edge-case lists went; rules are stated once and linked. The set shrank from about 400 KB to about 230 KB.

Wrong claims fixed include `Ctrl+Shift+E` (it copies the page, it does not export), the slash menu matching labels rather than ids, the repeat keys (`repeat-origin` is the chain's first task, `repeat-count` counts repeats after the first), the backlink filter list, the attachment types (no Word or Excel), the pairing countdown (it never pauses; also fixed in `docs/architecture/sync-and-network.md`), the activity feed's look, Trash confirmations, and several labels and menu locations. Quick capture and due-task reminders had no section anywhere; they now live in `journal-and-agenda.md`, and FEATURE-MAP's Roadmap (both of its items had shipped) is gone.

Traps: `src/lib/__tests__/custom-css-tokens.test.ts` parses the token list in `appearance.md` (kept byte-identical); other docs link into feature-doc anchors, so headings with inbound links were kept; markdownlint's MD038 rejects a code span ending in a space (`` `- ` ``).

Found in code and UI strings, not fixed here (listed in the PR): Pages' *Has property* is / is not compares text only; Search's `this-week` ignores the week-start setting; whole-word in Search is ASCII-only; several i18n strings contradict shipped behaviour (repeat-key descriptions, the manual-address and port hints in sync, the page-template tooltip, the search-help `path:` example); the query builder's Backlinks type asks for a raw page ULID; `useJournalAutoCreate` swallows an error with `.catch(() => {})`; `docs/architecture/search.md` describes deleted code.

**Ran.** markdownlint-cli2 on the changed docs (clean), `scripts/check-md-link-targets.mjs`, and an anchor check over every `](…#anchor)` in `docs/`. No code changed, so no test suite ran.
