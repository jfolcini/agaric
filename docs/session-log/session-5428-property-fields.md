# Session 5428 — Property fields keep what is typed

Issue #8018: fifteen faults of the property fields found by the UX review of 1.1.2, in one pull request.

**One rule for leaving a field.** `unsavedField` (`src/lib/unsaved-field.ts`) gives a field that saves on leaving its Enter, its Escape and a `data-unsaved` mark. The mark is what the surfaces read: Radix hears Escape at the document before the field does, so the drawer and the dialog only refuse to close (`keepOpenForUnsavedField`) and the field takes the same key; and a popover takes its field out before the browser blurs it, where React hears no blur, so it blurs the marked field first (`leaveUnsavedField`).

**A chip's editor** is `ChipPopup` (where it opens, and where the focus goes afterwards) around `ChipTextField` or the typed editors. Traps on the way:

- The focus goes back to the text editor the caret was in, else to the chip. Going back to whatever had the focus sent it to the sidebar.
- A definition can arrive after the chip was opened. Text typed by then stays in its text field, and the typed editor is not swapped in under it.
- Page mode's editor is one element as tall as its page: focusing it scrolls to its top, so the focus goes back with `preventScroll`.
- A rename's new chip is drawn after the popup has gone, so the focus waits for it.
- A refusal that comes once the popup is gone is a toast; while it is open it stands under the field.

**The page search and *Add property*** share `useMatchMark` over `useListKeyboardNavigation`. The list's own cursor follows a new search one effect later, so an Enter right after the last letter took nothing, or the match before. The mark is derived in the render instead. The real backend's run showed it, about one time in eight.

**Not a `DateChipEditor`.** The issue names it for a date chip, but it writes the due and scheduled dates only; the chip opens the `DateEditor` inside it.

**Android's Back** is sent to the page as an Escape, which drops the text. `overlayBackHandler` leaves the marked field first.

**A picker without its pages** offered *Create* for a name whose page had not been read yet. It now waits, and a failed read says so.

Reds, each by its own command:

- `e2e/property-fields.spec.ts` with the sources of `main`: every test fails. `AGARIC_E2E_BRIDGE=$PWD/src-tauri/target/debug/bridge npx playwright test e2e/property-fields.spec.ts`, with `src/` checked out from `origin/main`.
- The mark one effect late: `just falsify src/components/properties/use-match-mark.ts 'movedIn === matches ? focusedIndex : start' 'focusedIndex' -- npx vitest run src/components/properties/__tests__/use-match-mark.test.tsx`.
- Pages not read: `just falsify src/components/properties/RefPageList.tsx 'classes !== undefined && pages !== null' 'classes !== undefined' -- npx vitest run src/components/properties/__tests__/RefPageList.test.tsx`.
- A list changed elsewhere: `just falsify src/components/properties/PropertyRowEditor/ListEditor.tsx 'if (writes.current === 0) held.current = prop.value_list ?? []' '' -- npx vitest run src/components/properties/__tests__/ListEditor.test.tsx`.
- Back: `just falsify src/stores/back-handlers.ts '  leaveUnsavedField()' '' -- npx vitest run src/stores/__tests__/back-handlers.test.ts`.
- The scroll, and the focus after a rename: *page mode stays where it was scrolled to* fails without `preventScroll` in `ChipPopup.tsx`, and *a chip renamed by keys* without its `drawn.observe`.

Ran: the related vitest files with typecheck and lint (`just check-fe`), and the property, table, tag, picker and chip specs on the mock and on the real backend.
