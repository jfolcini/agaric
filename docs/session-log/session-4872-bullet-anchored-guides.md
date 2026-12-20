# Session 4872 — bullets anchor the outline: drawn dots, guides from the bullet, a chevron clear of the text

Javier disliked how the indent guides and bullets looked, and that the chevron sat against the hover highlight's edge and against a heading's first letter. Four looks were mocked in the running app (CSS injected over the mock); he picked "bullet as anchor".

What shipped:

- Block mode's hover mark moved from the text box (`StaticBlock`'s `hover:bg-accent/50`) to the row's frame, the editing box's shape, so the grip and the chevron sit inside it. The canvas card's static text lost that tint too; its click does nothing, so the tint promised an edit it never opened.
- The chevron ends `--chevron-clearance` short of the first glyph in both modes; the grip moves to the start of its lane (block mode `justify-start`, page mode `-ml-(--block-hang)`), so the two do not touch. A tablet's `--block-room` grows by the clearance, or the sidebar clips 2 px of the top-level chevron's 44 px hit area (`outline-edge` caught it).
- A bullet marker carries `data-list-style` at its three makers (`ListMarker`, the roving editor's decoration, page mode's `PageBlockView`) and draws a dot (`--bullet-size`) in place of the font's `•`; the glyph stays for the width. A collapsed bullet's dot wears a ring, and its chevron hides at rest on a fine pointer, as an expanded one does. A collapsed block with no dot keeps its resting chevron.
- Indent guides drop from `--bullet-center` past the ancestor's first glyph instead of the chevron's centre. Page mode still draws no guides.

Tests: `e2e/outline-edge.spec.ts` asserts the guide x, the chevron clearance and a new bullet-parent test (dot under guide, row-wide hover, ring, chevron hidden at rest, a plain collapsed parent's kept); red on the old code with every new assertion failing as predicted, and the hover, ring and hide rules each falsified alone. `e2e/page-mode-gutter.spec.ts`'s grip-to-chevron gap and the `SortableBlock` lane test (`justify-end` → `justify-start`) changed with the behaviour. Ran: vitest over `src/components/editor`, `src/editor`, `src/components/canvas`, `src/components/pages`; typecheck; the related Playwright specs.
