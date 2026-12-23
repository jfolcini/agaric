# Session 5022 — one line under a field that is wrong

PR 3 of the design-system sweep (#7602): the red line under a field, or under a dialog whose action failed, is a `FieldError`.

- `src/components/ui/field-error.tsx`: 12 px (14 px on touch), 4 px below the field, `role="alert"`. Dialogs, property editors, filter forms, the token cards, the keyboard settings and the colour picker use it.
- The field says it too: `aria-invalid`, and `aria-describedby` at the error's `id`. Eight fields had neither or only half: the link popover's address, the date fields, a new property's name, the filter forms' days and date. The five that used `aria-errormessage`, the search box and the in-page find bar among them, use `aria-describedby`, which screen readers do read.
- Nobody paints a red border by hand: `aria-invalid` on `Input` does it.
- Three errors follow the typing, so they do not interrupt it: an unknown property key in the query builder is `aria-live="polite"`, and *Could not parse date* in the block's date picker and in the task's date chip, which comes and goes with every pause, is only the field's description.
- Left as they are, because they are no field's error: the pairing dialog's two lines (inside an alert of their own), the Markdown source editor's two, the filter chips' line, the in-page find bar's, and the status lines of Settings.

Shown red on the old code: twelve tests, on the missing `alert`, `aria-invalid` or description, and on the date chip's `alert` that should not be there.
