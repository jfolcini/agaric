# Session 5224 — One date field everywhere

The date line of #7603, finished: Search's and the References panel's date filters, a property filter's date value, the query builder's *Add filter*, *New meeting* and the Pages selection's *Set property* used the browser's own date field, which reads none of `tom`, `3d` or `eow`. They all use `DateField` now, as does the gallery's date row.

Decisions and traps:

- In a form that is a sheet on a phone, `DateField` takes `inSheet`: its editor is a popover over the sheet. A sheet would have been the third in Search, over *Filters* and *Add filter*. The Pages toolbar is no sheet, so its editor is one.
- `DateField` hands over only an ISO day, so Search's own "Enter a valid date" went, with its text in five languages, the `initialShape` prop only its test used, and `filter-forms/__tests__/SearchDateFilterForm.test.tsx`, which pinned a date field degraded to a text one. The editor's own "Could not parse date" says it.
- *Created* offers *Clear* on an end that is set, so a range can go back to one end. The other forms need their date and have no use for an empty one.
- Enter picks the day and puts the focus back on the field's button; *Add* is the next press.
- No lint rule: `react/forbid-dom-props` can refuse a value but sees only a bare `<input>`, and `react/forbid-component-props`, which sees `<Input>`, has no `disallowedValues`.
- CDP's `Input.synthesizeScrollGesture` did not scroll the popover over a sheet; dispatched touches (`withTouch`) do. The first reading suggested a scroll-lock fault that is not there.
- `add_meeting` is a stub in the mock, so the typed day is followed to the saved page in `e2e/meeting-attachments.spec.ts` on the bridge.

Reds:

- `e2e/date-editor.spec.ts` on `main`'s source, all five new tests: no *Date* or *Created after* button in Search, the references and *New meeting* (nor in Search's sheet on a phone), and no *Type a date* field behind the Pages toolbar's date.
- The phone test with `sheetTitle` always passed: 3 sheets instead of 2.

Edited assertions, all on the old field's `type`, `value` or typing: `MeetingDialog`, `PageBrowserBatchToolbar`, `AddFilterPopover`, `BacklinkFilterForm`, `SearchDateFilterForm` and `FilterHelperPopover` tests, `meeting-attachments.spec.ts`, and four more bridge specs (`advanced-query-facets`, `references-filters`, `search-filters`, `pages-batch-actions`), which a mock run skips: grep the bridge list for the old control too.

Seen in the pictures: on a phone the Pages toolbar's *Set property* ran off the right edge, *Cancel* with it; the row wraps now.
