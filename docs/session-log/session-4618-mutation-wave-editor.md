# Session 4618 — five editor modules join the weekly mutation run

This session enrolled five modules in the weekly frontend mutation run: `page-paste`, `html-paste`, `in-page-find-replace`, `markdown-reveal` and `page-keys`. As with earlier enrolments, each module joins with every survivor and every uncovered mutant dealt with. The first run left 338 survivors and 189 uncovered mutants. New tests kill the ones that change behaviour, branches that no input can reach are deleted, and 81 entries in `mutation-accepted.tsv` record the rest as equivalent, each under a reason.

**Test lists.**
- `html-paste` adds `html-to-blocks.test.ts` and a new `html-paste-import-failure.test.ts`.
- `page-keys` adds `page-block-ids.test.ts`.
- `markdown-reveal` takes `page-mode-reveal.test.ts` in place of its property test. The property test killed nothing the example tests missed. On a loaded box its 5 s test timeout also "killed" equivalent mutants. The registry comment now says why the property tests stay out.

**Source.**
- **page-paste (bug fix):** page mode's Markdown paste marked its transaction as a paste. That made the paste rules run over text that had already been read as Markdown, so pasting `- \*\*x\*\*` made `x` bold, where block mode keeps the literal `**x**`. Every text paste read as Markdown now lands through `pasteWithStyles` without that meta.
- **Deleted as unreachable:**
  - page-paste: the count check, the id check, `pasting = false` in `handlePaste`, `caretAtJoin`'s zero-tail case.
  - html-paste: the `DOMParser` try/catch, `parseHtmlBody`, two destroyed-view guards that run synchronously after the post-`import()` check.
  - page-keys: `canSplit`, the depth-1 type check, the last-block return, the grandparent lookup, three `preventDefault` calls ProseMirror already makes.
  - markdown-reveal: `landOutsideRuns`' edge check, `enterTextblockOutsideMarkers`' inline-content check.
- **Removed test:** html-paste lost one existing test, "does not dispatch the inline insert when the view is destroyed mid-conversion". It pinned one of the deleted guards and had started passing because its fake view threw. Its replacement drives the plain-text fallback's guard through a rejected `import()` on a real editor.

**Traps.**
- Stryker's `location.start.column` is already 1-based, and `file-mutation-survivors.mjs` keys on it raw. An `--accept` id built from `column + 1` matches nothing. Check the whole set with the filer's own `parseFrontendMutants` and `parseAcceptedFile` before calling a module done.
- A loaded box turns equivalent mutants into Timeouts, which count as detected. Two `page-paste` mutants were hidden that way until a quieter run. Do the final run alone.

**Weekly legs.** The local run was on a box with a load average around 10–13, so these times run high: `in-page-find-replace` 31 s, `html-paste` 95 s, `page-keys` 328 s, `markdown-reveal` 344 s, `page-paste` 313 s. At 1.8× on CI, against the legs' times from the 30 November run, the legs come to roughly:
- leg 1: 27 min
- leg 2: 43 min (`page-paste` and `page-keys`)
- leg 3: 24 min
- leg 4: 38 min

All four are under the 60-minute timeout.

**Found, not fixed:**
- Backspace at the start of a block that opens with a list, right after a collapsed block's hidden blocks, joins the list into the last hidden block.
- Page mode pastes text whose only Markdown is escapes as plain, with the backslashes kept.

**Checks.**
- Stryker on all five modules: no survivor outside `mutation-accepted.tsv`.
- `npm run typecheck`; oxlint and oxfmt on the changed files.
- `vitest related` on the three changed sources: 71 files, 2124 tests.
- The five scoped suites; `check-stryker-modules` and its test.
- Playwright on the mock: the paste, page-mode keys, reveal, replace, chord and right-to-left specs (116 passed); on the bridge: the page-mode paste and keys, outline paste, replace and chord specs (98 passed). The rest of what `e2e-related` selects (the whole of both lanes) is CI's.
