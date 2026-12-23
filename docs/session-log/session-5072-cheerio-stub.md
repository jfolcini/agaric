# Session 5072 — no more domutils: cheerio replaced by an empty package

Three Dependabot alerts were open on domutils 3.2.2 (GHSA-42h4-gpjh-8xhf, GHSA-qx47-vpjg-465w, GHSA-pvqx-4ghw-x6gp), waived since session 4986. The fix is only in domutils 4.1.0, and no mix of released versions runs cheerio on it: with css-select 5 or 6, `adapter.isTag is not a function`; with css-select 7, `_compileToken` is gone.

cheerio came in only through webdriverio, which imports it lazily inside `getHTML()`. Its one caller here was the failure report in `wdio.conf.ts`, found by the review; it now reads `outerHTML` in the page. So `e2e-tauri/cheerio-stub` takes its place through an override, and its `description` says how to undo that.

- Gone with it: 17 packages, the six domutils waivers, and five overrides that existed for this family (css-what, encoding-sniffer, the three parse5 ones; jsdom asks for the same parse5 by itself).
- The override points to a root dev dependency (`$cheerio`), like katex: a bare `file:` in `overrides` makes npm write a path under `node_modules/webdriverio/` into the lockfile.

`main` was red at 172ca1c3 on `journal-week-columns.spec.ts` ("the week is a list beside the sidebar…"): it read the title's and the columns' left edges one after the other while the sidebar was still sliding shut (77 and 74 px). The spec now polls until they are equal. Thirty repeats with four workers: 2 failures before, none after.
