# Session 4682 — links in canvas cards are followed

Asked whether #7214 was complete, the answer was no. Slice 13 was still unticked. Device checks remained. And a `[[page]]` link or a block chip inside a canvas card went nowhere on any device, though the plan says phones "follow links". The maintainer asked for the last gap to be closed.

## What shipped

- **A link in a card is followed as an outline's is.**
  - `useCardEditor` builds one handler with `useBlockNavigateToLink`, the hook `BlockTree` and page mode use. `CardView` hands it to the card's `StaticBlock`, and the card editor takes it as its `onNavigate`.
  - A page target opens through `PageEditor`'s `onNavigateToPage`. So does a block on another page.
  - A block of the same page becomes the navigation store's `selectedBlockId`, which the canvas already selects and centres.
- **A tag in the card being edited opens its page.** The card editor now takes `useTagClickHandler`, as `BlockTree`'s editor does. A tag in a card not being edited already did, through `useRichContent`.
- **A link followed from the card being edited saves its text first.** The save is the editor's blur, the same one that saves a card everywhere else.

## Decisions

- **The same-page case goes through `selectedBlockId`, not the card editor.** A link names a place to go, and on a canvas that is a selected, centred card, as for a search result. Opening the target's editor would be an edit the user did not ask for.
- **No middle-click to open in a new tab.** The outline's chips have it; nothing asked for it on the canvas.

## Traps

- **`openPage` fails a second time on the same title** once a page has been visited: its title is listed twice, so `getByText` matches two elements. The bridge spec returns to the board with the app's Back button instead, as `inner-links.spec.ts` does.
- **A bridge spec needs the `bridge` binary, a full Rust build.** With the disk near full, the spec ran against the binary built in a worktree whose tree matched `main` (`AGARIC_E2E_BRIDGE=<path>`). The change is frontend-only, and that binary serves the same commands.

## Checks

- **Bridge:** `canvas-open-at-card.spec.ts` gains a case: a `[[page]]` link opens its page; after Back, a `((block))` ref selects and centres its card. All canvas bridge specs, plus `inner-links` and `navigation-history`, passed (120 tests).
- **Mock:** `canvas-touch.spec.ts` gains a case: a phone finger's tap on a link opens the page. `canvas-render` and `canvas-touch` passed.
- **Vitest:** four new tests, in `CanvasView.navigate.test.tsx` and `CanvasView.edit.test.tsx`: a static `[[page]]` link, a static `((block))` ref on the same board, a link in the open editor (saved first), and a tag in the open editor. `src/components/canvas` and `src/components/pages` passed (1,456 tests); `npm run typecheck` and oxlint are clean.
- **Falsification:**
  - Without `onNavigate` on the card's `StaticBlock`, the two static unit tests, the bridge case and the phone case went red.
  - Without the editor's `onNavigate`, the open-editor link test went red.
  - With the blur skipped, the same test went red on the stored text.
  - With `setFocused` a no-op, the same-board ref test went red.
  - Without the editor's `onTagClick`, the tag test went red.
- **Not run here:** `just e2e-related` selects nearly the whole Playwright and bridge lanes, since `PageEditor.tsx` carries the `@pages` and `@editor` tags. CI runs them.
