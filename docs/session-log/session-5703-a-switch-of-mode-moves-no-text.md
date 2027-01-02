# Session 5703 — A switch of editing mode moves no text, and costs no more on a long page

The maintainer found the switch from block mode to page mode slow, more so the first time after a start, and saw the text move a little each way.

**The cost that grew with the page** was one CSS rule. WebKit, when a selector holds a child combinator inside `:is()` inside `:has()`, matches far too much again for every node put in or taken out. The collapsed-bullet rule in `editor.css` now lists the three places a marker stands. The short form (`:has(.list-marker…)`) is as fast and wrong: it also matches a row that holds an embed of a bullet.

**The fixed cost stays.** Drawing the document once instead of twice (TipTap's `EditorContent` draws it again when it mounts) and leaving the height unread in `ModeSwap` were both built and measured. Neither was outside the noise at 30 blocks, nor at 150 in Chromium, so neither shipped.

**The first switch after a start** waited for page mode's code inside a suspended render, which React holds back for 300 ms. The code now loads at idle once a page is open, and a press before that waits in block mode. What remains is every function of the switch taking about half as long again the first time; only a hidden editor at each start would warm it.

**The text** stands at one place in both modes because page mode took block mode's row: its padding inside the block, its heading room, its least heights. The frame had to start where block mode's first box does, or it slid under the toolbar. Two traps for a next reading: KaTeX's font changes a formula's height when it arrives, so wait for `document.fonts.ready` before comparing; and a callout's empty title line lets margins run together in the static view only.

**The toolbar** stays drawn through a switch (`keepViewToolbar`), inert until the next surface publishes its own, or the focus goes elsewhere, as it does in every view that opens. The press waits for page mode's code, so it takes the same guard as the way back: a second press used to find the caret gone.

Timings drift on a busy box by more than most gains here: runs of one build after the other said a settled first switch had slowed by 120 ms, and alternating the builds sample by sample said it had not.

Suites run: the page-mode, toolbar, page and journal vitest files; the page-mode specs and their neighbours on the mock and the bridge; `perf.spec.ts -g 'switch'` and `measure-page-mode-webkit.mjs` for the numbers in the PR.
