# Session 5658 — a file picked slowly is attached

On the packaged Linux app of 1.1.2 (GNOME 46, WebKitGTK 2.52.6) a file picked through `/attach` or *More* › *Attach file…* was lost without a word when the pick took a while: three of three picks made 12 seconds after the dialog opened attached nothing, three of three made at once did (#8261).

`handleAttach` made an `<input type="file">` that nothing held, and WebKit could free it, with its `change` listener, while the dialog was open. The document now holds it, hidden, until `change` or `cancel`, and it goes at once when `click()` throws. A web view that refuses the dialog without a word would leave one empty, hidden input behind. It was the only such input in `src`: the other file inputs are rendered by React and stay mounted.

In the document, the input's `click`, `input` and `change` events reach the app's listeners there. `useBlockMultiSelect` and `WriteBelow` ignore a target outside the view. `useToday`, `useScrolledUp` and `App.tsx` take any click, and `useJournalFollowsToday` takes the pick for writing, so the journal can wait up to a minute longer before it moves to a new day. None of that matters to a pick, and the editor keeps the focus.

Red before the fix, green after: `npx vitest run src/components/block-tree/use-block-slash-commands/__tests__/useSlashCommandProperty.test.ts`, both "the page holds the input until its dialog answers with …" (`toBeInTheDocument`). `just falsify` on the `cancel` listener turns the second red again. `e2e/attachments.spec.ts` passes on the bridge. jsdom cannot show the collection itself, so the slow pick is checked by hand on a desktop.

The other fault of this session, a notification that GNOME removes at once, (#8259), is fixed but waits: its fix depends on zbus directly, and RUSTSEC-2026-0752 stops any change of a manifest until zbus 5.19.3 is past the 7-day age gate.
