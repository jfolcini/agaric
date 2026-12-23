# Session 5063 — a picture for every journal day

Second of four PRs for #7594. In the Spore print look the Day view has a spore print at its top right, drawn from the date and coloured by the weekday.

## Decisions

- The drawing is a pure function of the date, `drawSporePrint`, and makes the canvas calls of the issue's recipe one for one. A look names its own in `LOOKS`; Plain's is `null`.
- The picture is the lowest thing in the pane, so the pane gives up its own ground while there is one (it is the page's colour anyway), and so does the row over the notes. An `isolate` on the pane would trap the overlays inside it.
- Beside the notes the picture hangs from the outlet of the day's heading, so it starts under the tabs and the recent pages, whichever show, and stays as the notes scroll. On a phone it scrolls away with the day's first row.
- "At least 140 px free" is a pane 280 px wider than the notes' centred column, which is 41 times the note text size since #7694: 936 px at the medium size.
- The fade in front of the tasks is tied to the head of their column, `--tasks-head`, as a taller heading moves it. The column sticks where it starts, so a scroll does not.
- A day that shows its template's preview has no picture on a phone: the text starts where the print would be.

## Where the picture differs from the recipe

Text over the print at full strength is as low as 1.4:1, and the notes' column reaches 100 px under it. So the print is full only where no text can stand, and `--under-text` (0.2 of its strength) everywhere else: under the notes' column, the head of the tasks (0.22 and 0.18 in the recipe) and, on a phone, below the row of the bookmark. At 0.2 the palest text keeps 4.5:1 on all seven weekdays, light and dark; Friday in light and Sunday in dark are the closest.

The strip of the formatting toolbar hides the notes that scroll under it, and cut the print in two while a block was edited. It is transparent past the notes now.

## Drawing time

Milliseconds, on this container's processor, for each place (beside the notes, beside the tasks, phone):

| Engine | First drawing after start | Later ones |
|---|---|---|
| WebKitGTK 4.1 | 150 to 180, 140 to 180, 105 to 125 | 66 to 100, 55 to 85, 28 to 50 |
| Chromium | 28, 15, 9 | 18 to 27, 14 to 16, 8 to 10 |
| Chromium slowed six times, for a phone | 186, 109, 70 | 127 to 176, 102 to 112, 46 to 64 |

The issue asks for fewer grains over 100 ms. Tried: a third of the grains draws no faster in WebKitGTK, so the time is not theirs and the print is as designed. An empty canvas already takes 30 to 60 of the first drawing there. It happens once per start, after the notes have painted. No Android phone was at hand.

## Reds

`just falsify`, one change at a time, each red on its own assertion:

| Broken | Test | Red |
|---|---|---|
| the date dropped from the seed; an unseeded draw; six colours; dark's colours | `spore-print` | the same print twice; two prints for one date; 12 and 7 colours for 14 |
| drawn before the notes paint; at one pixel to one | `DayPicture` | drawn at once; 240 for 480 |
| 139 and 141 px for 140; the medium text size's column at every size; no place beside the tasks; the pane for a phone; the preview; a narrow window with a mouse | same | the wrong place, or none |
| nothing kept; five or seven kept; the last seen not renewed; dark not in the key | same | the number of drawings |
| `aria-hidden` dropped | same | the attribute |
| `--under-text` at 0.32; the column's end 3 rem short; the phone's mask dropped | `journal-day-picture.spec.ts` | 4.49, 4.41 and 4.26; 2.93 and 2.05; 3.33 |
| the pane's ground, the row's or the strip's put back | same | no print there: 6.2, or 7.6 in dark |
| `print:hidden` dropped; the picture over the notes | same | visible on paper; it is what a click hits |
| the pane's size not watched | same | the fade 40 px off |
| hung from the page instead of the heading's outlet | `DayPicture.test.tsx` | another parent |
| the outlet not `relative` | `journal-day-picture.spec.ts` | the print at 0, the bar ends at 85 |

## Edited assertion

`ViewHeaderOutlet`: the row over the notes no longer paints `bg-background`; the one on a phone does.

## Review

An independent session re-ran 15 of the reds, all on the assertions named here.

- With enough tabs open the print lay behind their labels, down to 2.54:1. Fixed: the picture starts under the bars.
- The recent pages cut the top off the print. The same fix.
- While a block is edited beside the notes, the toolbar's strip cuts the print's faint part. Kept, and said in the comment there: the strip has to hide the notes that scroll under it.

## A test fixed on the way

`quick-capture-keys.spec.ts` lost the first letters once in this PR's CI. It waited for `networkidle`, which the page had reached before the dialog's chunk was asked for, so a slow chunk opened the dialog late. With the chunk held for half a second the old wait fails every time ("nd eggs", " eggs"). The test now waits for that chunk to arrive and run.
