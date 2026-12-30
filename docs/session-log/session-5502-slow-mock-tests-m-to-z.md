# Session 5502 — the slow tests of the mock lane, m to z

Asked: no browser test takes over six seconds alone on a quiet machine, and none gets there by checking less. The unreliable ones are sessions 5474 and 5482.

Seconds alone, one worker, the median of three on the same machine:

| Test | Before | After | What it waited for |
| --- | --- | --- | --- |
| `micro-animations`, each sidebar row's icon | 11.6 | 5.3 | Each move to end before the next hover, and the poll to look again. It hovers the row, asks often, and takes the last moves to their end with `finish()`, which throws on one that never ends. |
| `phone-bottom-sheets`, the drawer over a closing sheet | 7.9 | 2.8 | Every animation, slowed to 5 s. Only the closing sheet's is slow now. |
| `phone-bottom-sheets`, a confirm sheet slides away | 7.1 | 1.9 | The same. |
| `palette-desktop`, each *Open* command | 7.5 | 4.7 and 4.6 | Ten views in one test. Two tests of five. |
| `phone-keyboard-pan`, the caret above the keyboard | 7.5 | 5.3 | Typing 22 lines; they are seeded, and the last is typed. It swiped four times whatever happened; now until the top, and once on past it. |
| `sync-pairing-flows`, *Sync all* | 7.2 | 1.6 | The mock's two seconds for a pairing's answer, twice. |
| `voice-note-record`, saved and attached again | 7.2 | 5.0 | Three seconds of recording where one shows the same. |
| `voice-note-record`, Ogg Opus | 6.1 | 3.9 | The same. |
| `voice-note-record`, a WebM's length | 6.1 | 5.9 | Three seconds of recording, which stay: a shorter WebM often carries its length, and the test is for one without. |
| `phone-toolbar`, *Indent* and *Outdent* in page mode | 6.9 | 4.0 and 5.1 | Two tests' work. |
| `scroll-restore`, a long page | 6.1 | 3.8 | A poll that slept at each of its 30 steps. |

Under six before, and lighter for the same reasons: `mobile-overflow`'s paired row (4.6 to 2.3) and `page-mode-setting`'s page over the cap (3.4 to 2.4), which lowers the cap instead of seeding 5001 blocks.

- **`answerPairing`** in `e2e/helpers/backend.ts` answers a pairing at once, through the mock's `__answerMockPairing`. The mock's own two seconds stay for the tests that look at the wait.
- **The served bundle is not compressed any more.** Every test starts the app on an empty cache, and the server compressed some 320 files again each time. With the processor busy a page loads about a tenth sooner (mean 866 to 762 ms); alone the gain is within the spread.
- **`useReturnFocus.test.tsx`, *keeps it too for a layer opened from another one***, a unit test, failed by chance in this branch's first CI run; repeated under load it failed 4 to 9 times in 100. Its wait of 20 ms could end before the first layer's timer, which has no delay: happy-dom runs such timers together, so both layers gave the focus back in one task, and the second dropped what was typed. A browser keeps their order. The wait is now a timer without a delay too, which runs last of them.

## Shown red

Each fault put into the app by hand, the bundle built again and the changed tests run on it; each test was red at the line that is about its fault.

| Test | Fault |
| --- | --- |
| `micro-animations` | the Tags row without its move; and by a stylesheet: a stroke that does not keep its end, a move that never ends, a node that stays filled, a walking dot left in sight |
| `phone-bottom-sheets`, the drawer | a closed sheet counted as open for eight seconds more |
| `phone-bottom-sheets`, a confirm sheet | the question gone as the sheet begins to close |
| `palette-desktop` | *Open Templates* shows Tags; *Open Trash* shows History |
| `phone-keyboard-pan` | the caret let under the pinned toolbar; a page that does not scroll |
| `sync-pairing-flows` | *Sync all* starts with the first device only |
| `voice-note-record` | an Ogg nine times too long; a WebM whose length is not looked for; a saved WebM taken for a video |
| `phone-toolbar` | *Indent* does nothing; *Outdent* does nothing |
| `scroll-restore` | the measured heights lost on leaving the page |
| `mobile-overflow` | the device's buttons 600 px wide |
| `page-mode-setting` | the cap nine blocks too high |

## Checks

- The changed tests 20 times each with the processor busy (six workers and two busy loops on four cores): 300 of 300, and `phone-keyboard-pan` 60 of 60.
- The unit test 160 times over, three times, with four busy loops: 480 of 480. Before, 9 to 14 of 160 failed.

## Trap

- How far a flung touch swipe carries depends on how busy the machine is: a fixed number of swipes to the top held 5 of 5 alone and failed 6 of 20 under load.

## Seen, not fixed

- `voice-note-record`'s WebM test is the slowest left, at 5.9 s: half of it is the recording.
