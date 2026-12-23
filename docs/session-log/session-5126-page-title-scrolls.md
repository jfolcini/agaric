# Session 5126 — An open page's title scrolls away

Last of the three PRs of #7610. On the desktop a page's title, tags, aliases and properties took up to a third of the window for as long as you read. They scroll away with the text now, and the top bar has the page's name, its bookmark and its ⋮ until you are back at the title.

## Decisions

- **The page's header moves into the scroller** (`ViewHeaderOutletSlot insideScroller`), as a phone's already did, instead of being hidden by its scroll position. The browser does the scrolling, so nothing jumps, and Page mode and *Edit as Markdown* need no code of their own.
- **One set of buttons, in one of two places** (`usePageActionsPlace`). A change of place mounts them anew, which would close an open menu and drop the keyboard's place, so it waits for both. The title keeps the room of the buttons while they are away, or it would break into other lines and move the text under it.
- **The menu opens to the right from the bar**, where opening to the left would cover the sidebar.
- **The name fades only after the reader has scrolled, clicked or typed in the view.** A page that comes back scrolled has it from the first frame.
- **A canvas needs no code of its own**: it scrolls inside its frame, so its title stays. Only in a window too low for the title and the canvas's least height does the title give way.
- **In the bar's narrower row *Find in page* takes a line of its own**, as it does in the journal. Beside the page's part it lay over the ⋮.
- ***Add tag* from the bar scrolls to the top first**: its picker opens beside the tags, which are off the screen by then.
- **The phone's bar is the same component** (`PageBar`, before `PhonePageBar`), with Back and the whole name.

## Verification

Each rule was broken once and seen red, in `PageBar.test.tsx` and `ViewHeaderOutlet.test.tsx` or in `e2e/page-title-scrolls.spec.ts`: the hold for the menu and for the keyboard and both ways it ends, the room beside the title, the side the menu opens to, the last part of the path, the fade and its absence on another page, the slot, the find field's room, the rows the menu gets, the live title. One mutant changes nothing: the place's first value, which the same render corrects.

Changed specs, and why: `view-header-width` measures a journal day now, whose header still stays; `recents-row-hides` counts a page's header as part of its text; `reading-room` compares with where the heading stopped, since a scroller stops at whole pixels.
