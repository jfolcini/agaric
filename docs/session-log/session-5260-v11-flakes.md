# Session 5260 — the flakes before 1.1.0

A soak of the e2e specs changed since `89da68ae5`, on `e5ed21fc4`, on a machine with several times as many busy processes as it has cores. Two of the flakes it found were the app's.

- **One Ctrl+Z took back half a command.** `/h2` saves the typing, then writes the heading, then the list style. The undo store joined such writes only when each answered within `UNDO_GROUP_WINDOW_MS`, so a slow answer split them. They now join because they ran inside one `holdUndoWhile` (`openAction` in `src/stores/undo-holds.ts`), and the divider, the list styles and the typed list marker run inside one too. With the answer held past the window, `block-undo-chains-page-undo` "after /h2" failed 5 of 5 before and 0 of 5 after, on the bridge.
- **Text typed as a window closes went to the start of the block.** The window gave the editor back its focus with the DOM's `focus()`, which puts the caret at the start; ProseMirror corrects it 20 ms later. `giveFocusTo` asks the editor instead. Text entered at the moment of the focus landed wrong 4 of 4 times before, 0 of 4 after (`windows-close`).
- **`settleBackend` returned before a queued save was sent.** A save waits behind an unanswered one of the same block, and the settle knew only what had been sent. It now waits for the app's own writes first, on the mock and the bridge. A test that holds an answer back must therefore not call it. `insert-emoji` met it.
- **Two layout reads and one animation read.** The drawer's Graph icon ends its animations within one long frame, which reports them in any order: 18 of 40 failed before, 0 of 30 after. A tag row's two boxes were measured in two reads while the list above them could still move (`task-checkbox-rows`).

Traps for the next soak: `vite preview` allows one server per checkout, and a Playwright run whose port has no server rebuilds `dist` under the others. The bridge tests that seed hundreds of blocks run past 60 s when the machine is overloaded; that is the load, not a race. `--sequence.shuffle` makes some vitest files fail, the same tests each time for a seed: they depend on their file's order, which CI keeps.

Not changed: page mode joins a save, its list style and the cleared task only by the window (`setListStyle` in `PageModeEditor.tsx`).
