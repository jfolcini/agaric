# Session 5502 — mock browser specs a to l that took too long

The maintainer asked for every slow browser test to be made faster. A test is slow past six seconds, measured alone on a quiet machine. This share is the mock lane's specs whose names begin with a to l.

Seconds alone, from one machine and one build:

| Test | Before | After | What took the time |
|---|---|---|---|
| `interface-zoom`: at the largest zoom the default window scrolls no view sideways | 9.0 | 3.4 | the drawer slid in and out once for every view |
| `caret-stays`: the caret keeps clear of the toolbar and of the foot | 7.4 | 4.7 | most of its 80 key presses crossed lines already in view |
| `boot-gate`: a slow start says the notes are being made ready | 6.8 | 4.0 | six real seconds of a backend still starting |
| `editor-reference-sheets`: the hint opens both references | 5.4 | 3.1 | four sheets slid in and out |
| `date-editor`: a property | 4.8 | 2.3 | a drawer slid in and out three times |

The last two were over six seconds on a busier machine, and had the same cause as the first.

What each does now:

- **Slides:** the test asks for reduced motion, as a person can. None of the three is about the slide.
- **Slow start:** the page's clock is run ten seconds on instead of six being waited, so an app that gives up after seventy refusals is caught now and was not before.
- **Caret:** the window is half as tall, so the same two edges are reached in half the presses. With the room taken away at either edge, the old test and the new one measure the same distance.

Every changed test was seen red on a fault planted for it, and passed 60 of 60 with the processor busy.

A cost all tests shared: `vite preview` compressed each file for a browser on the same machine. The e2e build's preview sends them whole. It halves the server's processor time, and runs of the same specs side by side were about 6 % shorter on average, which is close to the spread between runs.

Trap: a block's caret is kept clear of the toolbar twice, by `useScrollIntoViewOnFocus` and by `CARET_PROPS`. Take one away and nothing shows, so a planted fault has to take both.
