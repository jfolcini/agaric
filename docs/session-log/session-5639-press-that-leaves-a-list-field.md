# Session 5639: a press that leaves a list's fields still reaches its button

`main` went red on 839cfaa in `bridge-specs (5)`: "the list deleted while the calendar is open stays deleted" (`e2e/property-list-drawer.spec.ts`, added in #8228) found the property still there. The failing test found a real fault; #8239, the merge it went red on, touches none of this.

- A day waiting for its time is written when a press leaves the fields. With a mouse the write came back while the button was still down, the new chip wrapped the row onto another line, and the row's × moved from under the pointer, so the browser sent it no click: the day was added and nothing was deleted. The CI trace shows the press at the middle of the × and the row one line taller afterwards. The same holds for text typed in a list, and for any button below the row.
- `ListEditor` now shows a changed list once the press is over, through `afterPress`, which the block editor already uses for the same reason. The write is not held: it has to reach the backend before the delete that the click sends.
- The spec passed or failed by the font (whether a second chip fits the first line) and by how fast the write came back. It now starts from two days, so that the third wraps in either font, and holds the button for 200 ms; it fails every time without the fix.
- Left as they were on `main`: the row of a list with no item yet, or one a tag suggests, still moves or goes during the press, because the drawer and the page's table redraw their rows.
