# Session 4755 — `chooseSelectOption` missed its option when Radix's scroll-up button appeared

The bridge lane failed once in `references-filters.spec.ts` ("a Source page pill narrows to its page…", run 48233822225, `bridge-specs (3)`, green on its re-run): `expect(Filter category combobox).toHaveText('Source page')` found no combobox.

## Cause

Read from the job's trace and confirmed locally:

- The Filter category list was still open at the timeout. An open Radix Select hides the rest of the page from the accessibility tree, so the trigger was not "not found" because it unmounted: the option click had picked nothing.
- `chooseSelectOption` clicked the option while the list ran its open animation (`animate-in`, zoom and slide). Playwright found the option "not stable" three times, and its fourth try scrolls the target with `block: 'start'` (`_retryPointerAction` cycles `undefined`, `end`, `center`, `start`). That scrolled the list's viewport to its end (`scrollTop` 34 in every Filter category click of the trace).
- The scroll makes Radix mount `SelectScrollUpButton` on the next render, in flow above the options, which pushes them down by the button's height. Radix selects a mouse pick on pointerup. When that render lands between Playwright's computing the click point and its pointerup, the pointerup hits the scroll-up button and the list stays open. In the trace the click was at y=199, the option ended at y=223 under a scroll-up button at the list's top.

A user cannot get the forced `block: 'start'` scroll between pointing and releasing, so this is the helper, not the product.

## Fix

`chooseSelectOption` waits for the list's animations to finish before clicking the option, so the first actionability check passes and Playwright never force-scrolls. No timeout raised, no retry.

## Red to green

Locally the forced scroll happened on every run, but its render always came after the pointerup, so the spec passed 40/40 on the mock and under `stress-ng --cpu 6`. Holding the button (`click({ delay: 50 })` on the option, the same widening of the window CI's load gave) reproduces the ordering:

- Without the fix, the spec copied outside `REAL_BACKEND_SPECS` on the mock, `--repeat-each 8 --workers 4`: 8 failed, each with the CI error (`getByRole('combobox', { name: 'Filter category' })`, element(s) not found), at all three `addSourcePage` calls.
- With the fix and the same `delay: 50`: 8 passed.

Ran: the above, `just e2e-bridge e2e/references-filters.spec.ts`, and `just e2e-related` for the specs using `chooseSelectOption`.
