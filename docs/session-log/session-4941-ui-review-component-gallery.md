# Session 4941 — The UI review tour covers components, content, themes and window sizes

The second half of the UI review tour's overhaul (session 4919 is the first). The tour showed every view, but with little on its pages, in two themes and at two sizes, and it showed a component only where a view happened to hold one. This session filled those gaps and settled where each thing is shown.

- **Three frames, smallest that works**: a component and its states on its board in the gallery, once; a menu or dialog as a crop of the app; a view, or a layer whose place matters, as the whole window. The rule is in `e2e/AGENTS.md` § UI review tour.
- **The gallery** (`src/gallery/`) is thirteen boards behind `#gallery` in the mock build. No Storybook: the boards need the app's own providers, tokens and locale, which the mock build already has, and a second build tool would need its own copy. `main.tsx` imports it inside the condition that loads the mock, so a release build drops both, and `@source not './gallery'` keeps the boards' class names out of its CSS: Tailwind scans every source file, imported or not. A size only a board needs is an inline style. Hover, press and focus are forced by the browser (`CSS.forcePseudoState`, on `data-force`), not imitated with classes.
- **Sets** are `<window>-<look>` (`sets.ts`): eight windows and eleven looks. Past the phone, the desktop, light and dark, a set takes only the shots it can break: the other four themes three pages and a sheet of boards, a window size a few views, German and the pseudo-locale the screens with the tightest text, forced colours two pages, more contrast one page and the sheet.
- **Content** (`seed-content.ts`): every mark and block type, right-to-left text, media, every task state and property kind, a worst case of long words, and a canvas.
- **Menus**: about forty more, in two scenes by where they open, so they run beside each other. **States** gained the crash screen, the storage and sync banners, boot, offline and a sync under way.

Traps:

- The mock's search is a plain substring match, so the palette's tag mode and Search's replace row get the wrong rows or none. The tour answers those two calls itself (`answerSearch`), and the history diff, which the mock refuses.
- `page.reload()` empties the mock: a shot that reloads loses the seed.
- A tooltip opens on focus as well as hover, so a menu's button can show one over the next layer.
- A step outside a shot's `open` that throws ends the scene and loses every shot after it. The review found eight; each now sits in the `open` that needs it.
- On a phone a block selection cannot be started by touch, so there is no such shot; the Pages list's selection is `pages-batch`.
- Picking an option near the end of a long Select with a click can pick nothing, which failed `history-purge.spec.ts` on this PR's CI. Radix unmounts the list's bottom scroll button between the press and the release, the options move a row, and the two land on different options. Radix also scrolls the focused option back into view, so scrolling first does not help. `chooseSelectOption` now focuses the option and presses Enter, and the two History specs use it.
- A shot that fails after the seed is usually the shot before it leaving a layer open: look at `<name>.failed.png` first.

What the shots showed, left alone here:

- The date popover on a task's date chip opens saying "Could not parse date" under the task's own valid date, because `useDateInput` never parses its initial value.
- On a phone, holding a row in Pages opens the batch toolbar above the list, which moves under the finger, and the release presses it (`pages-batch` shows "Add tag" open). `PageRow` swallows that click only when it lands on the row. Seen in Chromium's touch emulation, not on a device.

Independent review: fifteen findings, the CSS leak and the lost scenes first. All are fixed.

Ran: the tour in full twice on the final code (no shot differed), a release build searched for the gallery's code and classes, `npm run typecheck`, oxlint, knip, `npx vitest run src/__tests__ src/lib/__tests__/tauri-mock.test.ts`.
