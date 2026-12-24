# Session 5258 — Mutants of 1.1's hooks, editor, stores and lib

1.1 waits for its surviving mutants to be killed. This session took the lines changed in `89da68ae5..e5ed21fc4` under `src/hooks`, `src/lib`, `src/stores`, `src/editor`, `src/components/{editor,block-tree,canvas}`, `src/App.tsx` and `src/main.tsx`, and the survivors the weekly lane has in its own modules. The PR's table has the counts.

Method, as in #7752 and #7760: Stryker over the changed lines with the tests that import the file, then a second run of the survivors with the callers' tests added. Every new test was shown red with `just falsify`. Left out: log texts, class names, `t()` keys and empty dependency lists, except in the weekly modules, where `mutation-accepted.tsv` has them with a reason.

What was dead and went:

- `useVirtualizedGroupedRows` had `enabled: scroller !== null` from #7800; #7809's cleanup, which forgets the offset before the next scroller attaches, does the same job. Both PRs' specs in `journal-panels.spec.ts` pass without it.
- `use-block-dnd`: guards for ids the list always holds, and the single-block path, which is the multi-block one with one root.
- `useListMultiSelect`: the signature ref around an effect that already runs only when the signature changes.
- `useAppDialogs`: the setter that emptied Quick Capture's prefill on close. The dialog stays mounted and takes a prefill once, as it changes, so an old one is not added again.
- One-line guards for the type's sake in `block-value-write`, `useUndoShortcuts`, `agenda-filters`, `open-page-folder`, `SelectionToolbar`, `useDebouncedContentCommit`, `useLeftOutNotices`, `usePageBrowserFolders`, `BlockTreeDialogs`, `PageModeEditor` and `error-display`.

One bug, behind a flaky test. `focus-mode.spec.ts`, "the bars that come back do not push the caret out of view", failed now and then on `main`, always 11.5 px short. A log of every write to `scrollTop` showed why: leaving Focus mode puts the block at the top back in its place and then shows the caret, but a block still drawn as a bare box has its place restored a second time once it is there, which hid the caret again. `restoreScrollPlace` now shows the caret after each. `useFocusMode.test.tsx` has it without the race: "expected to be called 2 times, but got 1 times" before the fix.

Traps for the next run:

- A `Timeout` counts as detected in Stryker's score. On a full machine it can be a slow test, so each was read: a loop that never ends is a kill, and anything else was run again alone.
- A survivor is often only a missing test file. Most of the second run's kills came from callers' tests the first had not picked.
- Stryker copies the tree as it starts, so a scratch file deleted meanwhile ends the run.
- happy-dom has no layout. A test of the real virtualizer needs `clientHeight` on its scroller; `offsetHeight` does nothing, and the list draws no row.
- An accepted entry made after an edit above its line names the wrong place, and the list takes it. Read the line it quotes.
