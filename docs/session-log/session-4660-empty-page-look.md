# Session 4660 — An empty page looks the same in both editing modes

The user asked for a review of an empty journal day in Blocks and Page mode, at rest and while edited, coherent with the rest of the UI. A pass on the browser mock (desktop and Pixel 7, light and dark, a journal day and a new page) found four problems:

- One empty page showed four different hints. Blocks mode at rest said *Type / for commands...* in italics, and editing changed it to *Type /template to start from a template, or just start typing...*. Page mode had its own link hint, plus the footer's.
- On a phone, both editing hints were cut off with an ellipsis.
- The edited block's box, and page mode's frame, sat about 2 px under the formatting toolbar's rule.
- Page mode kept a form-field frame and an underlined footer at rest, so an empty day read as a comment box above the Tasks panel.

The user compared two options on before/after sheets: A kept the frame at rest, B drew it only while editing. They chose B.

**What shipped:**
- `block.emptyPlaceholder` now says *Start writing, or type / for commands*, upright. It is shown by the static block and, while the page's first block is empty, by block mode's editor (`BlockTree`) and page mode's (`PageModeEditor`, by the empty node's position), so focusing changes nothing but the caret. `editor.templatePlaceholder` is deleted in every locale.
- Page mode's frame border is transparent and its footer `invisible` until the frame is `data-editing` (the `editing` state, which covers the toolbar outside the frame) or has the focus within it (the footer's own links). The room is kept, so the text does not move. This reverses the always-on frame decided on 2026-10-28; `docs/features/editor.md` says so.
- `ViewToolbarSlot`'s room is `calc(2.25rem - var(--pane-gutter))`, the bar's `h-7` past the scroller padding plus 8 px, at every width.

**Trap:** `page-mode-markdown-switch.spec.ts` is a `REAL_BACKEND_SPECS` spec, so the mock run skips it. Its footer helper clicked *Edit as Markdown* on a page opened at rest, which the footer now hides. The helper clicks into the page first. `sticky-toolbar.spec.ts` pinned the first row exactly the bar's 28 px under the header; it now expects 36.

**Checks:**
- vitest: `PageModeEditor.test.tsx` (three new tests), StaticBlock, BlockTree, i18n and the locale catalogs, view-toolbar, PageFooterHint, the PageEditor footer switch.
- `npm run typecheck`; oxlint and oxfmt on the changed files.
- Playwright on the mock: 46 specs, those that read the placeholders, page mode's frame and footer, the toolbar's room or phone layout (every `page-mode*`, `empty-page-look` (new), `sticky-toolbar`, `journal-page-mode`, `mobile-overflow`, `editor-desktop-polish` and others). On the bridge: the 20 of them `REAL_BACKEND_SPECS` lists. `just e2e-related` picked 340 mock and 164 bridge specs, so CI's full run is the check beyond these.
- Falsified: drop `data-editing` from the frame, and the frame test fails at `toHaveAttribute('data-editing')`. Make every line take the link hint, or every line the first-block one, and the matching placeholder test fails. With the frame's border always drawn, both `empty-page-look` tests fail at the rest frame's `border-top-color`. With the old `h-3 md:h-1` room, both fail at the toolbar gap, `expected 8, received 0`.
