# Session 5678 — A paste test waits for the editor

`main` went red on 778bbbdb (#8319) in `e2e/keyboard-clipboard-paste.spec.ts`, "a text the system's clipboard no longer holds is pasted as its lines": `•Plums` where `PlumsX` was expected. The test typed `X` as soon as the backend had the pasted rows, before the editor had moved to the last of them, and the letter was lost. It now waits for the editor to show that row, as the tests beside it do.

#8319 touched the same editor but is not the cause. Typing right after the paste fails on the bridge 5 times in 5, and 3 in 3 with `ComposedWord` taken out. With the wait the test passed 20 times in 20.
