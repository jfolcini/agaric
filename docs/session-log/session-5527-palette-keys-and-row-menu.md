# Session 5527 — the palette's keys, its row menu and Create page

The first twelve command palette entries of #8053: N2-10 with R2-03, N2-08, N2-03, N2-12, N2-09, N2-15 with V8-23, N2-17, N2-16, N2-20, N2-21, N2-24 and N2-23. The other half of the heading is a PR of its own.

**The row menu** was placed by hand with `position: fixed` inside a dialog that is transformed, so it was offset by the dialog's own corner. It is a `Popover` at the row now, which also gives Escape to the top layer: the ref that told the dialog and the search sheet that a menu was open is gone. The trap is that a portal's keys still bubble through React: `cmdk` heard the menu's Enter and ran the lit row besides, so *Copy page link* opened the page. The menu stops Enter there.

**Other shortcuts over the palette** close it first, in each `try*` that acts on the page. With the palette in a phone's search sheet it is the sheet that closes. `Ctrl+F` keeps doing nothing over a dialog, as #8040 left it. A dialog opened that way from inside the row menu remembers the menu's row as the place to go back to, so the menu notes who had the focus before it.

**A waiting Enter** (#8025) ends when the menu opens or a key moves the choice: it would have opened the row under the menu.

**`[[` in the search sheet** had the palette's own field for the text to link in, because the sheet focuses it before the store opens. The store leaves that field out.

**`not`, `and`, `or`** are operators to the FTS sanitizer in any case, and a query that starts with `not` is an error there. The palette and the `[[` picker quote them; the Search view, where they are operators, gets the text as typed. The mock searches for the plain text, quotes and all, so this is asserted on the query sent.

Emulated touch in Chromium sends no `contextmenu` for a hold; Android's WebView does. The phone's menu was looked at through a dispatched one.

The row menu keeps `Tab` to itself, so walking the palette with it no longer comes round to a recent page's bookmark; `Shift+Tab` does. `e2e/touch-reachable-info.spec.ts` walked with `Tab`, which CI found.

Shown red with `just falsify`, one per test. The menu's Enter:

```
just falsify src/components/palette/PaletteActionMenu.tsx "if (e.key === 'Enter') e.stopPropagation()" "void e" -- npx vitest run src/components/common/__tests__/CommandPalette.test.tsx -t "Enter in the menu runs"
TestingLibraryElementError: Unable to find an element by: [data-testid="command-palette-input"]
```

Ran: the vitest files of the palette, the shortcuts, the pickers and the query parser, and on the mock and the bridge `e2e/palette-*.spec.ts`, `e2e/search-sheet-mobile.spec.ts`, `e2e/closing-gives-the-caret-back.spec.ts` and the specs of the shortcuts.
