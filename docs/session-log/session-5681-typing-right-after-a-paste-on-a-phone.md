# Session 5681 — Typing right after a paste on a phone

What is typed on a phone right after a paste of several lines goes behind them (#8304).

`keepTypedDuringPaste` kept only keys that `keydown` names, and an on-screen keyboard names none.
Measured on the emulator with its own keyboard and real taps, before the fix: a letter was at risk for 0.1 to 0.6 s after a short paste in block mode and for 0.1 to 1.1 s in page mode, where the lines name a page, and for 2 to 3 s after 200 lines in either.
Block mode lost it; page mode put it into another line, or kept it in place of the first line pasted.
Letters, words being composed and Android's own *Paste* went the same way, so somebody typing on at once hit it.

A composed word cannot be refused, and taking each letter off the page resets the keyboard, which then misses taps: *okay* came as *OY*.
So on Android the keyboard now types on in the line, with ProseMirror's observer stopped, and the text is read off the line when the paste lands or the document changes.
Letters that come one by one and Enter can be refused, and are kept off the line.

With the fix, on the emulator at about four letters a second: page mode got all 21 words right, after 3 lines and after 200.
Block mode got 9 of 12 words right behind 3 lines and 3 of 10 behind 200; each of the others was short of one letter, and one had another letter twice.
Most of those letters were tapped as the caret went to the last pasted line: the keyboard starts again there and never sends them, so the page cannot keep them.
Not tried: a real phone, and Gboard.

The bridge tests type without waiting, in both modes, and were red first; the wait that #8321 added is gone.
Emulator runs, on a branch that is not merged: 53134613583, 53136978365.
