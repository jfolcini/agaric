# Session 5030 — one colour picker, and no bare controls

PR 8 of the design-system sweep (#7602).

- `ColorSwatchPicker` draws a check in the picked swatch, as the spaces' own picker did, so the pick does not rest on telling two colours apart. The *no colour* swatch is there only with `onClear`.
- A space's row, the *New space* form and the highlight colours use it. `SpaceAccentPicker` is gone: the row shows the colour the space list holds, so a recolour that fails needs no going back.
- Spaces take the tags' palette, which has orange too, and its colour names are translated; *emerald* stood in English in the four other languages.
- The Pages filter's two native selects are `Select`, the Agenda filter's checkboxes `Checkbox`, the attachment's rename field `Input`.
- Twelve bare buttons got the app's focus ring: swipe delete, five of an embed's, the page link in a query table, an unlinked mention, and the attachments' four.

The picture's caption stays a line without a box, and Graph's own checkboxes wait for the PR that has that file.

The picture tour lost *Pages › filter* now and then: on a desktop it pressed Escape twice without waiting, and the second went to a dialog that was still closing. It waits now, as it did on a phone.

The review found four. A selection over two highlight colours showed the first as picked, so pressing that one did nothing: a colour is picked only when the whole selection has it. Pressing the picked colour closes the bubble's popover again. The two others were a stub the ratchet refuses and a translator's note about a string that is gone.
