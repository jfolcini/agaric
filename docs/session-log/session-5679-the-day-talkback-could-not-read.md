# Session 5679 — the day TalkBack could not read, and the look check's lost pictures

The Android smoke was red on `main` at the reminders step since 30 December: a task from *Quick capture* "never reached the journal within 40s". The screenshot of each failure shows the task. It was missing only from the accessibility tree, which the check reads and TalkBack too.

**Why.** The journal took the focus on a box around the day (`tabIndex={-1}`, no name of its own). Android's web view makes a focusable box without a name a leaf, with its text as the name and nothing inside, while nothing in it takes the focus (`BrowserAccessibilityAndroid::IsLeaf`), and remembers the answer until the children of some node are reported as changed. That is the journal while the day loads. The last step is read from the code and not seen: a change inside a leaf is reported on the leaf, so the answer can stay after the blocks are there. What was seen: the renderer's own tree holds the task, Android's has one node "Daily view", and hiding and showing the panel brings the day back; 20 seconds, a swipe, and Home and back do not.

**What changed.** The focus goes to the `role="tabpanel"` just inside, which the web view never makes a leaf. Nothing else took part in the fix: naming the box would need a role for it too.

The look step of the same smoke failed by chance as well: adb drops the connection in the middle of a picture (`device offline`, or four bytes). `screenshot()` takes it again until it is whole.

**Traps**

- The fault needs the on-screen keyboard. The emulator has a hardware one, so it is off until an earlier step turns it on: the reminders script alone was green 71 times out of 71.
- A tree that lacks something says nothing about the screen. Look at the screenshot first.
- Android hides its permission dialog from an accessibility service that is not declared a tool for it.

**Red first**

- `npx vitest run src/components/__tests__/JournalPage.test.tsx -t "takes the focus on its tab panel"`: the panel did not have the focus.
- On the Android 16 emulator with the keyboard on, the reminders script's steps up to the journal, release build: without the fix 11 of 148 failed (runs 53121469165 and 53123605249), with it 0 of 143 (run 53126225013).
- The look step after the entry points: the old script ended at the one dropped connection it met, the new one went on past two (run 53126311778).

Ran: vitest for the changed files and what imports them, 334 specs around the journal and the focus on the mock, typecheck and lint. The full suites are CI's.
