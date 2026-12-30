# Session 5457 — The caret stays where you put it, and opening a line moves nothing

Issue #8030, in its order. The aim: what you do beside the text (switch windows, indent, capture a thought, move a block) leaves the caret, and a line looks the same at rest and while it is edited.

**The caret.** Another window taking the focus saves the block and keeps the editor. A change that remounts the block hands the selection on, as the textblock it is in and how far into it, which a marker added in front does not shift (`held-selection.ts`). A click takes the nearest line of text at its x, in a resting line, the open one and Page mode. In the open ones ProseMirror's `handleClick` was the wrong hook: Chromium can put its own caret back between the release and the click, and an editor whose selection is already there writes nothing over it, so the handler is on `click` and ends in `view.focus()`. The caret keeps 24 px from the pinned toolbar and the foot, and scrolls 48 px clear; a press asks for no more than 5, or the line would move from under the pointer.

**The line.** The editor breaks lines as the static text does and draws the link's arrow, and an attachment's clip, in CSS; the static render draws the arrow once per link. Attachments are a sibling of both states of a block, so the swap leaves them alone.

**Spelling on Linux.** WebKitGTK checks nothing until it is told to. The languages are the session's, from glib, and the app's own, sent by the page at the start and on a change. It draws its marks outside the DOM, so the test in `smoke.e2e.ts` counts red pixels.

Measured before and after with one probe: clicks from 3 px above the letters to 3 px below, on text, headings, quotes, tasks, tables, code, lists and links, resting and open, in both modes, at 1280 px and by touch at 412 px. On `main` those beside the letters went to the line's start or end; now they land at the letter. The window switch is simulated in Chromium: Windows and Android themselves were not at hand.
