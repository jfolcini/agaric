# Session 5277 — radix-ui 1.9, fast-check 5 and eight small npm updates in one PR

Three Dependabot PRs could not merge as they were: #7863 (radix-ui 1.9.1), #7869 (fast-check 5.0.1) and #7868 (eight small updates, conflicting with its siblings). This session put the same versions on one branch with the test changes they need.

**radix-ui 1.9** broke 14 tests of `GraphView.test.tsx`. The app was fine. Before 1.9, `Portal`, `Presence`, `useId` and a closed `Tooltip` set state in a layout effect right after mount, and that render flushed the graph's passive effect, so the worker existed as soon as `graph-view` was in the document. 1.9 drops those renders. The tests now wait for what the effect does: the worker, the main-thread simulation, or the first fit.

It also moved one focus. On a phone, *Block actions* opened by a tap now has the focus on the menu itself, where 1.8 put it on the first row: the sheet mounts in one pass, so `BlockContextMenu`'s own focus effect finds the menu before Radix's autofocus runs. That is what the effect is for (a pointer-opened menu holds the focus until a key enters the rows) and what the desktop menu does. `page-mode-touch.spec.ts` asked for a focused row and now asks for the focused menu; without the effect's `focus()` it goes red.

One change would have reached a user. An Android launcher's *Search* shortcut pressed while *Quick capture* is open left the search field without the focus. `PaletteBody` focused its input in a layout effect, which now runs in the commit that closes the other sheet, before that sheet's focus trap is cleaned up; the trap took the focus back and then went away. It focuses in a passive effect now, after every clean-up of the commit. `android-phone.spec.ts` ("the icon's shortcuts open over the page being edited") was red, 5 of 5, before the fix.

**fast-check 5** is not only a rename. `fc.property` is the old `asyncProperty`, so `fc.assert` always returns a promise and an assert without `await` lets its test end before the property has run. All asserts are awaited, the default import is `import * as fc`, and `asyncProperty` is `property`. No test used a removed runner parameter. The type-aware oxlint rule `typescript/no-floating-promises` reports a forgotten `await`, so nothing else guards it.

The lock file holds the versions of the three Dependabot lock files and nothing more. knip's nested `strip-json-comments` is new because knip 6.56.2 pins 5.0.3.

Falsified with `just falsify`: a `clampLimit` that returns its input turns the `safe-limit` fuzz property red with a counterexample; a graph that never starts its worker turns 13 of the 14 changed tests red, and the 14th covers the main-thread fallback the mutation forces; an assert without `await` fails oxlint.

Ran: the whole vitest suite and, by the independent reviewer, the whole mock Playwright lane on the first commit, which found the two focus changes above and nothing else; the related specs again after each fix. The reviewer's one finding, a comment in `useZoomPan` that named `Portal` as the cause of the second pass where it is `Presence`, is fixed. The graph specs are on `REAL_BACKEND_SPECS`, so the mock lane passes over them in silence; they ran on the bridge (`just e2e-bridge`). The rest of the bridge lane and WebdriverIO are left to CI.

radix-ui 1.9 took the `ui-radix` chunk over its gzip budget, which only CI's `vitest-coverage` job checks. That one entry of `scripts/bundle-budgets.json` is measured again with the usual headroom; the others stay.

CI then went red on `link-headings-and-copied-refs.spec.ts`, which has two races of its own and fails the same way on `main` without this update. It read the clipboard once, while *Copy block reference* was still loading the clipboard plugin; delaying that chunk by a second reproduces the empty read, and polling passes. And ProseMirror writes its own selection back shortly after focus, so an *End* or *Shift+Home* pressed right then was undone and the text landed in the wrong place. The spec now presses until the editor's own selection has moved. The four *Edit as Markdown* tests failed now and then before, and passed 60 of 60 each after.
