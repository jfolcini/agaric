# Session 5111 — a held finger lifts a task row

#7616, its last part, on sessions 5079, 5089 and 5110: holding a task's row lifts it, moving carries it, letting go where it was opens its menu. The same targets as with a mouse.

**Decisions and traps**

- One rule for a hold, the one the notes have (`useBlockTouchLongPress`). `NewTabTarget` puts it round a row that has a menu: during the press it holds back Android's `contextmenu`, and Radix's own 700 ms timer by preventing the touch `pointerdown`; a release that did not move sends the row one `contextmenu`, which opens the sheet or the menu as a right-click does.
- It holds for every row with such a menu, the rows of Pages too, which drag nowhere: a hold opens its menu when let go, as in the notes. `selectPageByHold` holds a real finger now in place of a made-up `contextmenu`.
- The hold of a row's checkbox opens the menu of its states, so it neither lifts the row nor opens the row's menu.
- A finger hides a card under it, so the card hangs above.
- On touch `pointerup` comes before the `touchend` that drops. The calendar opened for a drop closed on `pointerup`, and the task went nowhere: it waits for the event that ends the drag now.
- A phone's bottom bar lies over the end of the page. The topmost element there is no scroll area, so the page did not scroll with the finger on the bar: the search goes through everything under the finger, but not past an open calendar.

**Red first:** `just falsify <file> <old> <new> -- <command>`, one break at a time.

| Broken | Red |
| --- | --- |
| `NewTabTarget.tsx`: no rule for the hold | on a phone, on a tablet, opens them when it is let go |
| `NewTabTarget.tsx`: Radix counts its own hold | on a tablet opens them when it is let go |
| `NewTabTarget.tsx`: the checkbox's hold is the row's | leaves the hold of a checkbox in it to that |
| `useRescheduleDragSource.ts`: the same, for lifting | is not lifted by its checkbox |
| `use-block-dnd.ts`: only a mouse gives a day tasks | by a finger changes the dates that are the day it left |
| `JournalControls.tsx`: the calendar closes on `pointerup` | opens the calendar when held on its button by a finger; the Day case of the spec, before the fix |
| `useAutoScrollOnDrag.ts`: only the topmost element's scroll area | the Agenda case of the spec, before the fix |
| `NewTabTarget.tsx`: the row goes on taking a `contextmenu` for its own after one hold; a mouse press is prevented too | opens them the same way a second time, and leaves a mouse its press |
| `useRescheduleDragSource.ts`: a mouse on the checkbox lifts nothing | is lifted by its checkbox too, with a mouse |

Stryker over the changed lines, by a temporary module entry. What survives: pixel positions (the spec checks that the card is above the finger), and the announcements' fallbacks.
