# Session 5275 — Pick a heading in the `[[` picker, and paste a copied reference anywhere

The maintainer had turned down blocks in the `[[` picker (#7415: the list would be too noisy, and nobody refers to a block without having copied it).
What they asked for instead: a copied reference must work wherever it is pasted, and linking to a page or to one of its headings must be easy.

- `[[Page#` now lists that page's headings, then the page; `[[#` lists those of the page being edited.
  Before, only a heading typed letter for letter was found, and nothing on screen said so.
  `linkItems` (`src/editor/extensions/block-link-picker.ts`) decides the rows for every surface; the canvas card editor had no anchor support at all and has both now.
- `RefPaste` replaces a `((` or `[[` typed before a copied `((ULID))` / `[[ULID]]`. Before, the brackets stayed: `((((ULID))`.
  *Edit as Markdown* does the same in its own paste handler.
- `((ULID))` typed out becomes the chip; the rule looked for a block whose *text* was the id.
- A page with no headings still gets `[[#text` as a page name, as before: `[[#` falls back to pages when the page has no such heading.

The comparison rows of the five issues closed on 2026-12-24 (#6550, #6745, #6756, #6757, #6079) no longer call them open, and the rows on `/template` and background sync follow #7824 and #7819.

Plans filed: #7855 (random query tests), #7856 (one table everywhere), #7857 (tags as classes), #7858 (more powerful queries).
