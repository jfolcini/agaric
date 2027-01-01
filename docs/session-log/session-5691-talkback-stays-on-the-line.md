# Session 5691 — TalkBack stays on the line whose menu closed

**TalkBack read the whole page before "Priority set to P1" (#8335).** The sheet gives the focus back to what had it, and that was the page's scroller. On a touch phone the line that was held takes the focus first (`focusHeldLine`), so TalkBack reads the line, then the message. Not in a narrow window with a mouse: the keys for ticked blocks listen on the row, which the review found too.

Once in six tries TalkBack followed the focus only after two seconds and cut the message off, so the message waits three now. That costs next to nothing: it is read behind the line either way.

On the emulator (Android 16, TalkBack 16, run 53155294961) the message was then read in full in 10 of 10 tries, four seconds after TalkBack reached the line, where the page took 12 to 16. Somebody who swipes on four seconds after the choice still cuts it off, in 4 of 4: TalkBack drops what waits behind its focus, and it says the line first. The swipe goes to the line's own priority, which it reads.

Red first: `the line that was held has the focus after its menu` fails with "Received: inactive", and with the ring the browser draws after a key ("Received: auto"); `in a narrow window Tab moves the ticked blocks` fails without the touch half of the condition.
