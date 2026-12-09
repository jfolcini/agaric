# Session 4766 — the static-block click lands on a late chips row

Set out to root-cause a bridge flake: `e2e/property-list-drawer.spec.ts:164` timed out in PR #7387's `bridge-specs (3)` (head `fa341d86`) because `block-metadata-row` intercepted the click into the block for 15 s.

**Not new.** Across the CI runs since 2026-12-08 (about 176 `ci.yml` runs, every attempt), this test failed once: that #7387 run. No merge introduced it.

**Cause, in the test helper.** `clickIntoStaticBlock` (`e2e/helpers.ts`) measured the block once and clicked at `y = height - 2`, in the bottom padding. A block with chips drops that padding (`index.css`, `:has(+ .block-metadata-row)`, #5928). If the page's `get_batch_properties` lands between the measure and Playwright's hit check, the box shrinks by 4 px and the chips row's top edge sits exactly under the old point. Playwright reuses the point on every retry, so the click times out. The product is fine: the shrink is the intended layout, and a click on the text is unaffected.

**Fix.** The helper now aims at the right padding level with the block's last text line, measured from the box's top. A late chips row moves the bottom edge but not the text. Empty blocks (no line rects) fall back to the middle.

**Red, then green.** Reproduced on the mock by delaying `get_batch_properties` by `100 + repeatEachIndex * 5` ms (also `repeatEachIndex * 15`) through a wrapper on `__TAURI_INTERNALS__.invoke` installed before `openPage`, in a scratch config that ran the spec on the mock. Old helper: 3/40 and 1/16 red, all on `block-metadata-row … intercepts pointer events`. New helper: 40/40 and 32/32 green on the same sweeps. The repro scaffolding is not committed.

**Ran.** The mock repro sweeps above. Mock: `toolbar-and-blocks`, `query-blocks`, `markdown-syntax`, `keyboard-shortcuts`, `block-keyboard-move`, `inner-links`, `toolbar-controls`, `slash-commands`, `heading-folds`, `mobile-editor`, 138/138. Bridge: `property-list-drawer.spec.ts --repeat-each=3`, 9/9. `just e2e-related` picks both whole lanes for a `helpers.ts` change, so CI's run is the full check.
