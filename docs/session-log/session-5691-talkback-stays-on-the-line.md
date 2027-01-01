# Session 5691 — TalkBack stays on the line whose menu closed

**TalkBack read the whole page before "Priority set to P1" (#8335).** The sheet gives the focus back to what had it, and that was the page's scroller. On a touch phone the line that was held takes the focus first (`focusHeldLine`), so TalkBack reads the line, then the message. Not in a narrow window with a mouse: the keys for ticked blocks listen on the row, which the review found too.

Once in six tries TalkBack followed the focus only after two seconds and cut the message off, so the message waits three now. That costs next to nothing: it is read behind the line either way.

Red first: `the line that was held has the focus after its menu` fails with "Received: inactive", and with the ring the browser draws after a key ("Received: auto"); `in a narrow window Tab moves the ticked blocks` fails without the touch half of the condition.
