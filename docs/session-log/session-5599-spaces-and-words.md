# Session 5599 — spaces and words

Asked: the second half of the second heading of the approved UX list (#8055), entries V8-04 to V9-26. Nine are built, two are left out.

## Built

- **The example page's lines can be done as they read** (V8-04): the line about Tab sits under another, so it says *out* first. The last line names the page *Ideas* too (V8-05).
- **A new space starts in the first colour no space has** (V9-08), and in none once all seven are taken. A space without a colour counts as blue, which it shows.
- **The colour of the space stands before its name** wherever a page is moved (V9-22). `SpaceDot` moved out of `SpaceSwitcher` for that.
- **Backspace in an empty pairing word goes to the one before** (V9-16).
- **Unpair is a destructive question** (V9-21), so the focus is on *Cancel*.
- **Messages go to the top while the drawer of a phone is open** (V9-19). Every sheet counts now, not only one at the bottom.
- **Task in Quick capture puts a caret from the indent after the new box**, a note of the review of #8118.
- **The gesture sheet says *in* and *out*** (V8-16), and the empty Templates screen names the field above it (V8-20).

## Left out

- **The space in the phone's header** (V9-25). The drawer button already has a coloured dot for the sync state, so the space's colour beside it would be read as that state; the header has no room for a letter. The coloured line stays.
- **An own order for spaces** (V9-26) needs a property on a synced node.

## Checks

- The new and changed unit tests are red with the code of the branch below (`claude/8055-sync-pairing`) under them, green here.
