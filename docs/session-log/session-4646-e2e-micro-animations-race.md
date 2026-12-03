# Session 4646 — the micro-animations spec reads what started, not what is running

`e2e/micro-animations.spec.ts` went red in CI on PRs whose diffs could not reach it: the fold chevron's `'folded'` check received `[]` instead of `['chevron-turn-closed']`.

**Cause.** The app was right: the click's re-render is synchronous (`toggleCollapse` is a plain state update, and `ChevronToggle` sets `data-turned` in that render), so the turned glyph is in the DOM before `click()` resolves. The read drifted: each check was a single `getAnimations()` call some time after the input, and on a loaded runner it could land after the 150 ms turn had ended. Under six workers on a loaded box, every failing read came about 200–300 ms after the glyph appeared. The same one-shot read sat under the Sync icon's half-turn, the `'unfolded'` and page-mode checks, and the `'on load'` checks, which could pass by luck when a mount animation ended before the read.

**Fix.** A document-level `animationstart` recorder (`recordAnimations`), installed before the input and before `openPage`, holds what started; `started(el)` reads it. The positive checks poll it, and the `'on load'` checks compare it to `[]`. It skips zero-length animations, because Chromium fires `animationstart` for the solid caret's 0s `chevron-turn-closed`, which `getAnimations()` never listed.

**Ran:**
- the unmodified spec under load (six workers, `--repeat-each=40` on the fold and Sync tests): 25 of 80 red, 13 of them the CI assertion;
- the fixed spec, same command: 80 passed; the whole spec at one worker: passed;
- oxlint, oxfmt and `typecheck:e2e`.

**Shown red:**
- the chevron's `animation:` line deleted: red at `'folded'`, received `[]`;
- `ChevronToggle` starting turned: red at `'on load'` in 5 of 5 runs (the old spec caught it in 1 of 5);
- the page gutter's chevron starting turned: red at `'page mode, on load'`;
- the Sync icon's animation deleted: red at its poll.

**Review** (independent) approved with no findings, after re-running the whole spec and the deletion red.
