# Session 5588 — A space switched off while the mirror looks loses its files at once

`mirror-spaces.spec.ts` went red on `main`: a page's file was still in the folder 30 s after its space was switched off. The app was at fault.

Each tick of the mirror reads its settings, and a few steps later takes the request for a full pass. *Settings › Data* stores the switch and then makes that request. When both fell between the two steps, the tick spent the request on the old list of spaces. The next tick saw the new list but wrote nothing, since no page had changed. So the files of a space switched off stayed until any page was edited, and those of one switched on were missing until the next full pass, at most an hour later. A changed list of spaces now makes a full pass due by itself, as a changed setting for attachments did already.

The other settings do not have the gap. A new folder makes a full pass due when the tick binds to it, as do a mirror that is off and a vault restored from a snapshot. Whether changes are read back, and whether the mirror asks first, need no full pass.

**Shown red:** `a_space_switched_during_a_tick_is_followed_by_the_next` takes the request away, as the earlier tick did, and failed on the code before with the file still there.
