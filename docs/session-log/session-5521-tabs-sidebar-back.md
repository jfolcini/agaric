# Session 5521 — tabs, sidebar, Back and the side pane, first half

Asked: #8052, the points of the latest UX review about tabs, the sidebar, Back, the side pane and the page header, one pull request per heading. This is the first half of the first heading.

## What changed

- **Find in page floats.** It made the top bar twice as tall and pushed the page down. It stands in the room kept for the formatting toolbar now, or under it while a block is edited, and covers none of the header's buttons. In a week, on Pages and in Search it can lie over a button of the view's first line, until it is closed or the view is scrolled.
- **Tabs.** The next tab takes a closed one's width until the pointer leaves the strip, so its × is under the pointer, in a strip scrolled to its end too. A window made narrower keeps the open tab in the strip. Back steps over the pages of a closed tab, unless the tab one is in is empty; Ctrl+Shift+T brings the tab back.
- **Sidebar.** A bookmark taken away has *Undo* in its message and comes back in its old place; its menu also opens the page in the side pane and takes the bookmark away. A small window keeps half its width for the page, and the width that was chosen waits for a larger one.
- **Side pane.** Its title opens the page in the view and closes the pane, or with Ctrl opens a tab behind. A heading and a quote carry no dot.
- **Journal.** Its modes have keys (Alt+D, W, M, S, A), and Alt+T goes to today, from every view. Alt+← and Alt+→ stop where the arrow buttons stop, and leave Stream and Agenda alone, where they moved a date nobody saw. A screen reader hears the day, page or view that came up.
- **Phone.** A press on the bottom bar lights its cell before the view opens.
- **After a stop in the background** the app opens the page where it was, not only the page.

## Two points were gone

Since #8088, Escape in the narrow window's sidebar gives the focus back, and the menu that opens the side pane returns it to the link it was opened on. An effect that gave the pane the focus was written before that was seen, and went again.

## Traps

- The names of places were in `navigation-history.ts`, which then needed the icons of every view: nine test files with their own `lucide-react` mock failed. They have a module of their own, `src/stores/location-name.ts`.
- With `AGARIC_E2E_BRIDGE` set Playwright runs the bridge's project alone, and a mock spec then "finds no tests".

## Checks

- Shown red by breaking the code: the bookmark's undo, its two new menu rows, the bottom bar's press, the place after a stop and its use for that view only, the wait while a place is still loading, the kept sidebar width, the side pane's title and its dots. The tests of the tabs' width, the open tab in a narrow window and Back were red on the old code.
- In a production build: 41 specs of the touched parts on the real commands (287 tests) and 89 on the mock (696, one red: `shortcut-labels`, whose first chord has no Ctrl any more, corrected). After the last three commits, the specs nearest to them again: 39 tests on the real commands and 164 on the mock, all green.
- The new and changed browser tests 20 times each with four workers: 120 of 120 on the mock, 80 of 80 on the real commands.
- The review found that Back lost all but the newest page of the last tab closed, that × moved in a scrolled strip, and that Shift+click on the side pane's title closed the pane. Each has a test, red without its fix; the two for the strip passed 40 of 40.
- The first CI run was red in one spec outside those 41, `drag-task-dates`: it told the open journal tab by `data-state`, which the tab's new tooltip overwrites. It reads `aria-selected` now, as the tab's look does. All specs tagged `@journal` then ran on the real commands in a production build with `main` merged in: 350 passed, 7 skipped.
- Not checked: whether a desktop window that is quit, not hidden, keeps its place; and how soon the bottom bar answers a finger. A browser's touch emulation does not show the delay; that takes a phone.
