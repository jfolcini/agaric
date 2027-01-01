# Session 5688 — A page that changes while the screen-reader test reads it

Follow-up to #8329. The first run on `main` with that change (53147167448) failed in the real-app lane: `e2e-tauri/smoke.e2e.ts` *keeps the page for a screen reader as the caret passes pictures and controls*, on "No such interface “org.a11y.atspi.Accessible”". The next run, with the same change in it, passed.

**The cause is the test's.** `screen-reader.ts` walks the accessibility tree one D-Bus call at a time, about a second for a page, and WebKit drops an object when its element goes: a block that turns into an editor, a picture that turns into its placeholder. A walk that was told of an object and asks about it after that gets `UnknownMethod`. #8329 has no part in it: its pictures are attachments, and this page's are not.

**The fix.** A walk that meets a gone object starts over, six walks at most. It starts over instead of skipping the object, because a walk that skipped an editor would leave the test nothing to ask about, and it would pass. Any other error still ends the test, so a page whose process dies does.

## Reds

- The race, with twelve buttons put into the block tree and taken out every 120 ms for 2.5 s before `readEditors()`: the old helper failed three runs of three with `UnknownMethod`, the new one passed three of three, each after two walks that met a gone object. By itself the race came once in six runs here with the old helper, in a run that read the tree more often than the spec does, and not in five runs of the spec as it is.
- The page's process killed, with the new helper (the review's check): the test fails on the first walk after it, with no walk started over. Before the read: "WebKit is not on the accessibility bus". During a walk, with the buttons and without: `DBus.Error.NoReply`.
- What the test is for: `SpareText` left out of WebKitGTK in `spare-text.ts`, which is #8272 again. The session is gone at the first key beside the pictures, as session 5670 saw it, which is before the helper is asked.

## Review

No finding to fix but a section of this log that repeated `AGENTS.md`, deleted. In the review's own runs the buttons met the race in one of two with the old helper, and never when put at the top of the page. GLib words a gone object in two ways, and both are `UnknownMethod`.
