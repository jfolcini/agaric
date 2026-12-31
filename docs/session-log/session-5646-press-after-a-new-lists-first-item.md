# Session 5646: a press right after a new list's first item (#8241)

What #8240 left: the row of a list with no item yet, or one a tag suggests, still moved or went while the button was down.

- The Block properties drawer and the page's Properties table draw their rows through `useHeldDuringPress` (`useEditorBlur.ts`): while a primary mouse button is down they show what they showed when it went down, and one task after its end the current rows. Rows sorted into place, a suggested row that leaves its group and an empty draft that is dropped all wait. `ListEditor` holds its items by the same hook, in place of the effect #8240 gave it.
- A quick press on a new list's own × writes the item and removes the row before the write is answered. The row was still a draft then, so it was only dropped from the screen, and the reload brought it back with its item. `PropertyRowEditor` now hands its × the row's last write, and a draft waits for it: stored, it is deleted; refused, it is dropped with no `delete_property`, whose undo would fail.
- The × of a suggested row hid the row and kept what its press had written. It now takes that off too.
- Holding the rows keeps the × of an empty draft on screen after the press has dropped the draft, so the removal first checks that the row is still there.
