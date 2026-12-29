# Session 5428 — Property fields keep what is typed

Issue #8018: fifteen faults of the property fields found by the UX review of 1.1.2, in one pull request.

**One rule for leaving a field.** `unsavedField` (`src/lib/unsaved-field.ts`) gives a field that saves on leaving its Enter, its Escape and a `data-unsaved` mark. The mark is what the surfaces read: Radix hears Escape at the document before the field does, so the drawer and the dialog only refuse to close (`keepOpenForUnsavedField`) and the field takes the same key; and a popover takes its field out before the browser blurs it, where React hears no blur, so it blurs the marked field first (`leaveUnsavedField`).

**A chip's editor** is `ChipPopup` (where it opens, and where the focus goes afterwards) around `ChipTextField` or the typed editors. Traps on the way:

- The focus goes back to the text editor the caret was in, else to the chip. Going back to whatever had the focus sent it to the sidebar.
- A definition can arrive after the chip was opened. Text typed by then stays in its text field, and the typed editor is not swapped in under it.
- A refusal that comes once the popup is gone is a toast; while it is open it stands under the field.

**The page search and *Add property*** share `useMatchMark` over `useListKeyboardNavigation`. The list's own cursor follows a new search one effect later, so an Enter right after the last letter took nothing, or the match before. The mark is derived in the render instead. The real backend's run showed it, about one time in eight.

**Not a `DateChipEditor`.** The issue names it for a date chip, but it writes the due and scheduled dates only; the chip opens the `DateEditor` inside it.

Ran: the related vitest files with typecheck and lint (`just check-fe`), and the property, table, tag, picker and chip specs on the mock and on the real backend.
