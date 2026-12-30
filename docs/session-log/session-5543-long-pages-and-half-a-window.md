# Session 5543 — long pages and half a window (#8058)

The third pull request of #8058: the page and its scrolling.

## Built

- **S2-04**: a row that was never drawn takes the room its text is likely to need (`estimatedLines`), not that of one line. On a page of 200 mixed blocks End arrived at the third press, on a desktop and on a phone's width; now it arrives at the first on a desktop and at the second on a phone's. The page was 5,800 px long before it had been read and is 10,500 now, of 10,400.
- **N7-07**: the header of Pages takes its short form when its own pane is under 688 px, not only in a window under 768. The sidebar stays as the reader left it.
- **R2-05**: the viewport observer skips a row that is laid out as nothing. In WebKit every row is for a moment, as KaTeX's stylesheet arrives with the first formula after a start.

## Left

- **S2-16**, a callout's title in place of its style's name: the app itself writes a callout's first line behind its marker, so every callout of one line would turn into a bold title. Telling the two apart needs a change to the notes' format.
- **R1-12**, Page Down under the toolbar in Page mode: gone since #8082, whose caret margin leaves the line 48 px clear of the bar in Chromium with and without tabs.
