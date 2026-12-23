# Session 5152 — The week's hooks and their mutants

Part E of the week's mutation run: the `.ts` files under `src/hooks/`, `src/components/` and `src/editor/` that are not in `stryker.modules.mjs`, on the lines changed since `0d3fd157`.

## The run

Stryker ran from a scratch config that is not committed, over the changed line ranges only, against the tests that import each file. A file no test imports ran against the tests of the components that use it. Eight small files went into one run: the start-up and the dry run are most of a small file's time.

The scratch config skips log texts, `cn` class names, `t()` keys and empty dependency lists. A timeout of the first pass counts only after a second run with a 40 s limit, because the box was loaded; most of them were kills that had been slow. Three are real endless loops (`useAutoScrollOnDrag`'s walk up the scrollers, the title recursion of `use-block-link-resolve`).

## What the survivors showed

- **Undo of a value written outside its page** (`block-value-write`). Nothing checked that the page keeps the step before the one taken back, that an Undo still works after the page lost its history, or that boards and inline queries read again.
- **Paths no test took.** `/move` in the slash menu, the property drawer's key and *Move to page* in `useBlockDialogs`, the page title of a restored row in the Trash, the phone drawer closing with the other overlays, the label in a `[[Page|label]]` search of *Edit as Markdown*.
- **The keyboard in a list whose focused row leaves it.** The hook that keeps it is tested where four lists call it themselves, but not in `useKeyboardNavigableList`, which the Due, Done, day and tag lists use. The hook itself (`useKeepListFocus`) had no test of a row that leaves after a click on blank space, of a focus outside the list, or of the last row.
- **Answers that come late.** A day whose read fails after it was left would mark the day shown as unread.
- **Tests that could not fail.** The null-block test of `useDraftAutosave` asserted before the deletion it forbids could have run.
- **An open canvas card.** Leaving the canvas saved its text either way, but nothing checked that the leave is one undo step.
- **Page mode's edge scroll.** No test dragged a block to the edge of the page, in any lane: the Playwright spec turns motion off.
- **A drag over a scrolling week.** Nothing scrolled an inner list under a still pointer, which `useDropDay` hears only because its listener captures.
- **Listeners left behind.** A new test helper, `listenersLeftBy`, says which ones a hook does not take off again.

One line went away: on resume `useSyncTrigger` cleared a timer that `scheduleNext` clears itself.

What stays alive changes nothing a user can see; each is in `mutation-accepted.tsv` with its reason.

## Reds and suites

Every new or sharpened test was shown red by its mutant: by `just falsify`, or as a kill in the second Stryker run. For example, `just falsify src/hooks/useDropDay.ts "addEventListener('scroll', look, true)" "addEventListener('scroll', look, false)" -- npx vitest run src/hooks/__tests__/useDropDay.test.tsx` fails with "expected [ 'Friday' ] to deeply equal [ 'Saturday' ]".

Ran: `npm run typecheck`, `just check-fe`. The one source change is in a file every Playwright spec runs, so `just e2e-related` leaves that lane to CI.
