# Session 4929 — Property fields: created anywhere, ready to type in, and only the ones the user set

Set out from a brief with no issue: seven findings of a UI review, each to be checked in the code first, two of them seen by one reviewer only. All seven were real.

**A property with a new name could be created from a page only.** `AddPropertyPopover` took a `supportCreateDef` flag and an `onCreateDef` handler that `PagePropertyTable` alone passed. The popover now creates the definition itself, puts it in the space's shared definitions query and hands it to `onAdd`, so the drawer and a tag's *Properties for tagged blocks* get it with no code of their own; the flag and the handler are gone. The drawer reads that same query instead of its own copy of the definitions.
`create_property_def` answers a key the space already declares with its definition, so "creating" a held number key reached `onAdd` and wrote its starting 0 over the value. On main the page did this: 42 became 0. Each surface now ignores a key it holds.

**The app's own values showed as properties** (a bookmark's place, a list's style, a canvas connector). The page's count and rows and the drawer's rows now go through `isListedPropertyKey` (`block-utils.ts`): what `isInternalPropertyKey` hides, minus `repeat`, `repeat-seq`, `repeat-origin`, `created_at` and `completed_at`. The brief asked for `isInternalPropertyKey` alone. That would have hidden the repeat rule's only editor and the dates `properties.md` says the drawer lists, so the set has those five exceptions.

**The drawer opened right after a typed tag offered nothing.** Flushing the draft first is not enough: the tag in a block's text reaches `block_tag_refs` in a background batch after the save. The suggestions query is now one of the caches the change feed's `structure` domain drops, and that event is sent once the batch has run. `e2e/typed-tag-suggestions.spec.ts` holds the batch back a second, or the race hides the bug.

**Filling an offered field lost the focus.** The saved row leaves, and the focus went to the body with it. It now goes to the next offered row, unless the user has put it somewhere else by then. The rows sit under one *From #book* heading per tag.

**"Link it" replaced the person's words with the page's title.** Words that differ from the title (case, an alias) become the link's label, through `blockLinkToken` and `storableLinkLabel`. In a table row every `|` of the link is escaped, one in the words included (CodeQL found the first version escaped only the first), or it ends the cell; a row is recognised by the start of its line, behind a quote's marks or an indent.

**`/assignee`, `/location` and their *Custom…*** open the drawer on that field in both modes: a draft row when the block lacks the key, its value selected when it holds one. Enter in the property search takes the only match.

**The priority filter** said "A (highest) through C" in every language; the choices are 1 to 3.

**Traps.**
- The key names the drawer's field through a state beside `propertyDrawerBlockId`, so the next opener must clear it: the two "opens the drawer on no field" tests in `e2e/page-mode-slash.spec.ts` go red when either mode stops doing so.
- The Enter that takes a match calls `preventDefault`, or its keypress can land on the button the closing picker hands the focus to and open it again.

**Red first.** The branch's tests on `origin/main`'s sources, in a worktree: `npx vitest run` on the twelve changed test files, 64 failed and 501 passed; `just e2e-bridge` on `properties-system`, `tag-suggested-properties`, `typed-tag-suggestions`, `unlinked-references` and `page-mode-slash`, 11 failed; `e2e/slash-command-families.spec.ts` on the mock, 4. Every failure is a new or changed test.

**Independent review**, at 8c290a6, reproduced the reds and found two defects, both fixed here with a test shown red first.
- `/assignee` on a list that already holds items put the focus on the first item's remove button, so typing a name with a space in it deleted that item. The caret now goes to the control that adds one.
- The picker created a property under a name the app keeps (`bookmark`, `template`), and the drawer then hid the value it had just stored. The picker says the app uses the name and does not offer it, as the rename in Settings does.

**Mutants.** Stryker on the changed lines of the twelve source files: 282 mutants, 278 killed, 4 survived, all equivalent and accepted in `mutation-accepted.tsv` with their reasons. The first pass, over 293, left 61 alive or uncovered; new tests killed most, and the rest sat in code that did nothing (a second held-key check, an array fallback, an early exit), now gone. By hand, `just e2e-bridge e2e/page-mode-slash.spec.ts` kills both ways of leaving a field named for the next opener.

**Suites.** on the branch with `main` merged in: `just e2e-bridge` on the six changed or neighbouring specs (`page-mode-slash`, `slash-command-properties`, `unlinked-references`, `tag-suggested-properties`, `properties-system`, `typed-tag-suggestions`), 59 passed; `slash-command-families` on the mock, 12 passed; the changed unit test files, 556 passed; every unit test related to the diff, 29,250 passed and one red, `usePageProperties.test.tsx`, which read the now hidden `template` flag out of the page's table and reads an ordinary property since; five more property specs, 29 passed on the bridge and 12 on the mock; typecheck, oxlint and the hooks on the changed files, the manual-stage ones included. `just e2e-related` picks whole lanes (`playwright.config.ts` changed), so the PR's CI run is that check.

**After the first CI run** of the three parts combined, `background-tabs.spec.ts` was red, 10 of 10 here too: the reading part's query tables scroll sideways, so on the tablet the *Page* column starts out of view and the long-press landed beside it. The test scrolls to the name first. Both Playwright lanes were then run whole: 1,655 passed on the mock, 1,481 on the bridge with 2 red, both faults of the tests. `agenda-advanced` counted the done boxes before the click had drawn (1 of 40 red under load, none of 40 once it waits), and `canvas-open-at-card` compared `-0` with `0`.

**The welcome kept the caret.** CI's `onboarding-first-run` "closing the welcome with Escape" was red on this branch for a race that is on `main` since #7629. On a slow first start the welcome is up before the day has its first block; that block's editor opens behind the dialog, which refuses it the focus, so nothing closes it. On close `setFocused` names the block the store already holds, which changes nothing, and typing goes nowhere. The close now also focuses the open editor. Red first: `npx playwright test e2e/onboarding-first-run.spec.ts` with the day's `create_block` held until the welcome has the focus, 3 of 3 red with CI's assertion, and one unit test in `WelcomeModal.test.tsx`; after the fix the spec passes 70 of 70 on a loaded box. Four mutants of the new lines by hand, all killed (the module is in no Stryker group).
