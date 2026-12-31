# Session 5621 — The last review notes before 1.2.0

Clears the notes of #8196 and #8185 on #7338, and what reviews of 30 and 31 December named and nobody had written there.

## What changed

- **`Ctrl+Q` on Linux.** *Quit Agaric* got that key in #8196, and it is read before every other shortcut, so for someone who had given `Ctrl+Q` to something else it now ended the app. `tryQuit` lets the key go when another shortcut has it as a key the user set.
- **Collapse / Expand all headings in the palette.** They were offered on every page. `PageHeader` marks its element with `data-folds-headings` exactly when its own menu shows the two rows, and the palette asks for that mark: whether the page is shown as Markdown or as a canvas is state of the page's own component, which no store holds.
- **The number of pages in half a window.** The short row has no room for it, so it is on the title's line. Not on a phone, whose header has no title line. `FeaturePageHeader` drops its room only for `actions == null`, so the prop is `null` there and never `false`; a test holds that.
- **A page's height before it is scrolled.** `estimatedLines` takes off the indent of nested blocks, so more of them are guessed at two lines, as they are drawn.
- **Text and code nobody reads.** The tip about Shift and click in `BatchActionToolbar` with its prop, and `pageHeader.deleteFailed` and `pageBrowser.deleteFailed`, in five languages.

## Checked, and nothing to change

- `keep_size` at `RunEvent::Exit` is needed. The relaunch after an update is Tauri's `request_restart`, which ends the event loop with the window still there and closes none; closing and *Quit* are the two that keep the size themselves.
- A page is never a row among the palette's block results: `mergeAndRankGroups` makes each page a group, whose title is shown whole.
- A pasted line that is only `$$a$$` is stored as `$a$`: the formula stays, on the line. The test that looks like an empty line reads the editor's text, and a formula has none.
- The day chosen in the month grid: *Today* with today's month on screen opens the day, and every other way to set a date there goes to another month. Only midnight sets the same month anew.
- `scripts/watch-prs.sh` is #8214's.

## Left

- **A window maximized on a screen of one scale and restored on one of another.** Its size is put right as the page first shows, when it is maximized and has none; doing it later needs a watch on the un-maximize of every platform, for a rare chain of steps.
- **A time saved at each change of a phone's own field.** Android's clock reports once, so nobody is hurt.
- **The word and block count at the foot of the page menu.** At the top it would push every action down in every window, for the ones that are too low.
- **A picture's file that stays with its line on *Turn into › Page*.** A file belongs to a block, and there is no op that moves one to another; `docs/features/editor.md` says where it stays.

## Seen red

The tests for `Ctrl+Q`, the palette's rows, the mark on the header, the count and the estimate were red before the change: `npx vitest run src/hooks/__tests__/palette-commands.test.ts src/components/pages/__tests__/PageHeader.test.tsx src/components/PageBrowser/__tests__/PageBrowserHeader.test.tsx src/components/editor/__tests__/estimated-lines.test.ts src/hooks/__tests__/useAppKeyboardShortcuts.test.ts`.
