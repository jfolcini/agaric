# Session 5197 — Five more files in the weekly mutation run

#7760 settled the week's mutants in the hooks and component logic that the weekly run does not cover, and proposed five of those files for it. The maintainer said yes to them, and to a fifth job.

Enrolled in `stryker.modules.mjs`: `block-value-write`, `move-to-page`, `task-buckets`, `use-block-dnd` and `useUndoShortcuts` (as `undo-shortcuts`). They write or undo what the user keeps, or decide where it lands. Left out: `useDropDay`, `useBlockReschedule`, `useScrolledUp` and `useListKeyboardNavigation`, which are pointer, scroll and focus handling or small.

**The fifth job.** `mutants-frontend` deals the modules round-robin over its legs, each capped at 60 minutes. The estimate took the slower of the runs 50793122008 and 50799796750 for each module they held, 5 minutes each as a guess for `import-runner` and `adopt-folder`, enrolled after them, and a local run times 1.5 for the new ones: with four legs the slowest goes from about 57 to about 61 minutes, with five it is about 51. The matrix is the only place that holds the number.

**Tests per file.** Each module runs the test files written for it. `setup` is on only for the three that fail without it; the other two kill the same mutants either way. For `use-block-dnd` the `BlockTree.dnd-autoscroll` and `BlockTree.zoom-dnd` suites were tried as well and left no fewer survivors.

The weekly tracking issue will list survivors on lines #7760 did not look at, `use-block-dnd` having most of them.

Ran: Stryker on each of the five, `scripts/check-stryker-modules.mjs`, vitest on the mutation scripts' tests, typecheck, lint. The weekly workflow was not dispatched.
