# Session 4872 — bullets anchor the outline: drawn dots, guides from the bullet, a chevron clear of the text

Javier disliked how the indent guides and bullets looked, and that the chevron sat against the hover highlight's edge and against a heading's first letter. Four looks were mocked in the running app (CSS injected over the mock); he picked "bullet as anchor".

What shipped:

- Block mode's hover mark moved from the text box (`StaticBlock`'s `hover:bg-accent/50`) to the row's frame, the editing box's shape, so the grip and the chevron sit inside it. The canvas card's static text lost that tint too; its click does nothing, so the tint promised an edit it never opened.
- The chevron ends `--chevron-clearance` short of the first glyph in both modes by narrowing its box (and its glyph to `md`), so it still starts where the grip ends. Moving the grip left instead puts its glyph 2 px inside the hover and editing box, the cramping this set out to fix (`gutter-layout`'s `SLACK` caught it in page mode); shifting the chevron left overlaps the grip (`gutter-layout`'s chevron-right-of-grip). A tablet's `--block-room` grows by the clearance, or the sidebar clips 2 px of the top-level chevron's 44 px hit area (`outline-edge` caught it).
- A bullet marker carries `data-list-style` at its three makers (`ListMarker`, the roving editor's decoration, page mode's `PageBlockView`) and draws a dot (`--bullet-size`) in place of the font's `•`; the glyph stays for the width. A collapsed bullet's dot wears a ring, and its chevron hides at rest on a fine pointer, as an expanded one does. A collapsed block with no dot keeps its resting chevron.
- Indent guides drop from `--bullet-center` past the ancestor's first glyph instead of the chevron's centre. Page mode still draws no guides.

Tests: `e2e/outline-edge.spec.ts` asserts the guide x, the chevron clearance and a new bullet-parent test (dot under guide, row-wide hover, ring, chevron hidden at rest, a plain collapsed parent's kept); red on the old code with every new assertion failing as predicted, and the hover, ring and hide rules each falsified alone. `e2e/page-mode-gutter.spec.ts`'s and `e2e/batch-operations.spec.ts`'s chevron-to-text distances changed with the behaviour. Ran: vitest over `src/components/editor`, `src/editor`, `src/components/canvas`, `src/components/pages`; typecheck; the related Playwright specs.
