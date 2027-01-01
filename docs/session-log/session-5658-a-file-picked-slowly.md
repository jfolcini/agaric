# Session 5658 — a file picked slowly is attached

On the packaged Linux app of 1.1.2 (GNOME 46, WebKitGTK 2.52.6) a file picked through `/attach` or *More* › *Attach file…* was lost without a word when the pick took a while: three of three picks made 12 seconds after the dialog opened attached nothing, three of three made at once did. No issue is filed for it.

`handleAttach` made an `<input type="file">` that nothing held, and WebKit could free it, with its `change` listener, while the dialog was open. The document now holds it, hidden, until `change` or `cancel`, and it goes at once when the dialog cannot open. It was the only such input in `src`: the other file inputs are rendered by React and stay mounted.

In the document, the input's own `click()` reaches the app's listeners there. Each was read: the ones that act look for a target inside the view or a press that began on empty space, so none takes it.

Red before the fix, green after: `npx vitest run src/components/block-tree/use-block-slash-commands/__tests__/useSlashCommandProperty.test.ts`, both "the page holds the input until its dialog answers with …" (`toBeInTheDocument`). `just falsify` on the `cancel` listener turns the second red again. `e2e/attachments.spec.ts` passes on the bridge. jsdom cannot show the collection itself, so the slow pick is checked by hand on a desktop.

The other fault of this session, a notification that GNOME removes at once, is fixed but waits: its fix depends on zbus directly, and RUSTSEC-2026-0752 stops any change of a manifest until zbus 5.19.3 is past the 7-day age gate.
