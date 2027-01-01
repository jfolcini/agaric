# Session 5678 — three faults the phone checks found

#8315, #8316 and #8317, all seen on an Android 16 emulator.

**The line on the paused network (#8317).** Android blocks the network while the screen is off and lifts it as it comes on, so the line that asks to keep the screen on was only there in the dark. It stays now until the pairing sheet closes. The sheet holds a wake lock already, so it takes the power button to get there. Two tests pinned that the line goes with the block. One now pins the opposite; the other, for a block the status query found, is gone, since `useOsNetworkBlock.test.ts` pins that the hook itself still clears.

**The due date TalkBack never reads (#8316).** The announcement went out while the block menu's sheet was sliding away, and the focus going back to the page cut it off. `announcer.ts` now waits while a dialog is closing. That is the one place all announcements go through, so the scheduled date, the property drawer and the rest have it too. It asks a frame after the announcement, not at once: a menu row announces, and its sheet begins to close just after. The unit test alone had missed that; the Playwright test showed it.

**The keyboard that closes behind a chip (#8315).** After a deletion, and after a word the keyboard composed, Chromium puts the caret back by counting the characters before it, a chip's among them. It lands in the chip, where nothing can be typed, so the keyboard closes; since #8287 the block closes with it. 1.1.2 closes the keyboard too. `caret-behind-chip.ts` puts characters of no width before the chip while Chromium counts, and takes them out right after. Tried on the emulator and dropped: leaving the field and coming back, asking for the keyboard again, a place for the caret at the chip's edge.

Red first, by breaking the fix: the tests of `caret-behind-chip.test.ts`, `announcer.test.ts` and `PairingDialog.test.tsx`, and the phone test in `e2e/date-editor.spec.ts` (the announcement came with the sheet still there). No test on the real backend: a desktop has neither this keyboard, nor TalkBack, nor the block on the network.
