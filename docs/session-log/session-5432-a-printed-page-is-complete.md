# Session 5432 — A printed page is complete

Issue #8022, from the UX review of 1.1.2. A long page lost its last lines on paper, pictures not yet scrolled to were missing, bullets, ticks and P1 vanished without background graphics, and the side pane printed beside the page.

## What the sheets showed

Every sheet of a long page (pictures, tasks, bullets, a table, code, a query, a diagram, a text file) was printed with `page.pdf()` in both modes, before and after. Beside the four faults of the issue, the same causes left out more, fixed here with them:

- The page menu itself was on every sheet: `window.print()` ran before the menu had closed, and its closing animation outlasts a short wait. The print rules now hide all the app draws outside `#root`.
- In page mode, a task further than a screen away printed without its box, chips and files: `ControlsGate` had not mounted them.
- In block mode, a query or diagram not yet reached printed as its loading state, and what the filled-in rows read (properties, files, link titles) came too late.

## How a print waits

`src/lib/print-fill.ts`: *Print…* sends `PRINT_FILL`, which opens the viewport gates of rows, files and page mode's controls, waits until no read, query or spinner is left for three frames, decodes the pictures one after another, and gives up after ten seconds. `beforeprint` stays as it was for a print that does not come from the menu: it cannot wait.

- A row's attachments arrive after `PRINT_FILL` was sent, so a gate that mounts during the wait opens too (`isPrintFilling`).
- `print-color-adjust` is inherited, so the rule names the elements and not their pseudo-elements. `.priority-badge` is named apart from the metadata row because a query's results draw it without one.
- Pictures are decoded in turn: decoding a page of photos at once can take gigabytes.

## Tests

`e2e/print-page.spec.ts` reads the PDF with `pdfjs-dist`: its words, pictures and fill colours. Red on `main`: lines 119 and 120 missing, the picture missing in both modes, the side pane's words on the sheet. On 1.1.2 page mode lost a line too; on today's `main` no length tried did, so the test of the last lines is block mode's alone. Each print rule, gate and wait was taken out once and turned a test red; the bullet's dot and the done box are held by their computed style, since their colours are on the sheet for other reasons.
