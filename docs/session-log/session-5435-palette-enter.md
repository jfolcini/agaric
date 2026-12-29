# Session 5435 — the palette's Enter runs what was typed

The twelve palette faults of #8025. Most of them were one: the rows on screen were another text's.

What was not obvious:

- **An answer carries the text it is for.** `CommandPalette` keeps one `Answer` instead of the pages and the blocks apart. `Enter` before the answer is kept and runs the first row of it; typing on, `Esc` or another mode takes it back. The row is clicked from a microtask: `flushSync`, which a `[[` link insert needs, does nothing inside an effect, and a link into *Edit as Markdown* was lost.
- **cmdk is left with no choice when several rows go at once**, because only the last of the callbacks its rows schedule as they unmount runs. The first row is lit again on every answer, unless the arrow keys chose one that is still there. So is it after a change of mode, and when the palette is opened again while it is still leaving: it is the same component then, with other recent pages.
- **cmdk scrolls to the row that was lit before**, since the choice is ours (`value`), so the palette scrolls itself.
- **WebKit marks the `Enter` that confirms an input method's word by `keyCode` 229 alone**, so the kept Enter checks both, as cmdk does.
- **Short names come from `matchPages`**, the matcher of the `[[` picker. It also matches letters far apart, which in the palette would push down blocks that hold the text, so a title that does not hold the text is left out.
- **The rows of Settings are a kind of command** (`category: 'setting'`), found by `searchSettings` alone. In `>` they are a group below the actions: above them, `>quick capture` opened Settings.
- **Opened over a dialog, the palette focused its field too early**: the trap of that dialog was not paused yet. `onOpenAutoFocus` comes after.

Shown red on `main` with the new tests copied over it:

- `npx vitest run` on `CommandPalette`, `palette-commands`, `useAppKeyboardShortcuts`, `ranking` and `SettingsView.search-index`: 29 red. The kept Enter forgotten on a new text, on `Esc` and while an input method composes, the row the arrow keys chose, and the settings a phone lacks have no old behaviour to fail on; each was shown red with `just falsify`.
- `just e2e-bridge e2e/palette-switch.spec.ts e2e/search-sheet-mobile.spec.ts`: every test of the first, and the × over *All pages* in the second. `@mock-only`, on the mock: the recent pages leaving while the first answer is on its way.
- Found by the review, red before the fix, on the same `CommandPalette` file: the 229 `Enter`, `Ctrl+J` before an answer, no lit row after a change of mode. `just falsify` for the microtask (`e2e/palette-link-insert.spec.ts`, on the bridge) and for the tags asked for a second time.
