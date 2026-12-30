# Session 5590 — an undo past a committed marker and tag, one past a peer's text, and a rare draw of page mode's random test

`page-mode.property.test.ts` draws some fifty random runs each time, with a new seed. Of 67,500 more, drawn at once after #8120, two came out red.

**A fault of the app** (seed 810799153). When the caret leaves a block, page mode commits its task marker, its `key:: value` lines and its tags, and patches the text they leave in outside the undo history. The patch was one range, from the first difference to the last. With changes at both ends of the text that is all of it, so the undo history lost what was typed or pasted in between:

1. Type ` #newtag` after `buy milk`, cut the block's text and paste it back. Type `[ ] ` before it and leave.
2. Undo the marker, then the paste. The text stayed, under the id of the empty block the cut had left: its task state, its priority and the links to it were gone.
3. Undo the cut. The block came back with its text twice.

Each commit now notes the text after every change it makes (`noteCommitted`), and the patch brings them in one at a time, each touching only its own place. Three more things it needed:

- The saved text goes first. It can read otherwise than the document, as the serializer takes a space at the end of bold text out of the bold.
- A line taken off next to text with the same letter (`context:: home` over `call mum`) could be taken from its second letter on, with the `c` of `call`, and the undo then left `all mum`. On `main` this was so for a line alone. The range now starts at a line's edge.
- A line between two others can go with the break before it or the one after. Taking the older of the two made the undo join its neighbours. `typedLast` undoes a copy of the state that holds the history alone, until one of the breaks is gone: that one was typed.

`PageModeEditor.test.tsx` holds each of these. In 600 random mixes of markers, tags, lines and bold text, undone to the start, 260 did not come back whole on `main`, and 7 do not now; none of the 7 did on `main`. What still does not come back, on `main` either:

- What was typed in two undo steps and committed as one: ` #new`, a pause, `tag`, and two undos leave the tag. With a cut and paste between the two the text can come back twice.
- Text made bold or italic and then committed.
- A property line typed at the end of a list item. The commit itself joins the next item to it (`stripPropertyLines`), a fault of its own.

A change from elsewhere is still one range: which of its words were typed here is not known.

I first took this for the test's fault, an id it had not counted, and the review showed that counting it would have hidden the lost block. In this property an id that an undo gives to a block with text is never to be explained away.

**A second fault of the app** (seeds -207256167 and 1270438173, 2 of 100,000 runs on the fix above, and on `main`). Cut a block's text, paste it back, and have a peer's edit of the block come in before the undo. The undo of the paste put back the id the cut had given the empty block, and the peer's text went under it: the block itself was deleted. An undo now puts no text under an id that was minted for an empty block and never held any (`restoredIds`); the block keeps the one it had. Two bounds the review found, each with a test: a block typed in and cleared has held text, though typing alone changes no id, and an id the undo gives to another block is that block's.

The next undo can bring the block's own text back beside the peer's: after a cut from a block's start into a new empty block under it. The text then takes its id back, and the peer's goes under the one the first undo had put back (`lent`). I had left this, as it came up in 10 of 6,000 random runs with peer edits, but the property failed on it by chance. One case is left where `main` does better: a block deleted here that a peer brought back, then cut, pasted and edited by the peer. A third undo brings the older copy back, and that one takes the id. No text is lost, and one redo puts it right.

**Seed 1805177720**, red on `main` before #8120, is that session's fault of a copy taken for the last cut, here of a block a peer had deleted. It stands among the examples.

**A fault of the test** (seed 850153885). Enter on a block of spaces under another moves it out a level, as on an empty one (`page-keys.test.ts`). The test allowed that for the empty one alone.

**Another of the test** (seed -1066422107, 1 of 100,000 on both fixes, and on `main`). A peer moves a block cut here, which brings it back, and the undo of the cut brings a second one. That one gets a new id, as `page-block-ids.test.ts` has it, and the property now allows it: once for each block a peer brought back, and only on the text that block had when it went.

**And one of its stand-in for the backend**, found by the review with runs of many cuts and undos, 5 of 5,000. A block a peer deleted and a save here then deleted again came back with the undo here. `restore_block` refuses that, as the delete it names is not the block's; the mock restores whatever is deleted, and the API the test puts before it now refuses as the backend does. By another route, 1 in 10,000, a restore brought the block back above the one it restored and the same save deleted it as its own: from then on the delete is not the peer's, and the test no longer holds it to be.

**And one that `main` brought while this was open**, 4 in 30,000 runs. Since #8168 a line of spaces is an empty line, which Backspace in the block under it takes away; the property still expected the block to go.

Each is red without its change. To look for more, raise `random` in the `it.each` of the property: 2,000 a part take three minutes.
