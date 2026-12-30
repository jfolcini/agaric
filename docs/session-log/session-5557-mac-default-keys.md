# Session 5557 — default keys of their own for a Mac

Asked: five default shortcuts cannot work on a Mac, because macOS takes the keys or they type a character (a comment on #8041). Give these a default of their own there only, as part of #8055.

## Built

`ShortcutBinding.macKeys` is the default on a Mac; `storage.ts` is the one place that reads it, so the matcher, the shortcut list, the menus, the tooltips and Settings follow. What somebody has set themselves stays, and other systems keep their keys.

| Action | Before | Now | Why |
| --- | --- | --- | --- |
| Next tab | `⌘Tab` | `⌃Tab` | macOS switches apps with `⌘Tab`; Safari's key |
| Previous tab | `⌘⇧Tab` | `⌃⇧Tab` | The same, the other way round |
| Select a block | `⌘Space` | `⌘⇧Enter` | Spotlight; every other key with Space is taken too, `⌘⇧Space` by Siri |
| Replace in page | `⌘H` | `⌘⌥F` | macOS hides the app with `⌘H`; the find key with `⌥` |
| Priority 1, 2, 3 | `⌘⇧1`, `2`, `3` | `⌘⌥⇧1`, `2`, `3` | `⌘⇧3` is a screenshot; moved as a set |
| Zoom in to a block | `⌥.` | `⌘⇧O` | `⌥.` types a character; `⌘O` opens a page, with `⇧` the block |

Letters, digits, Tab and Enter only: a symbol such as `.` is somewhere else on a German, French, Spanish, Greek or Russian keyboard, or needs `⇧`. The two letters, F and O, have the same place on all five.

## Checks

- The new tests in `keyboard-layouts.test.ts` are red without the keys, green here: each key, on several layouts, fires its action and no other; no new conflict in the catalog; own keys stay.
- The new test in `e2e/keyboard-layouts.spec.ts` presses them in the app, is red when `defaultKeys` leaves `macKeys` out, and passed 20 of 20 beside its neighbour with four workers.
- What macOS keeps for itself is from Apple's list of shortcuts and its page on screenshots. Not tried on a real Mac.
