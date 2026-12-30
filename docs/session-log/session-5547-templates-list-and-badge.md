# Session 5547 — templates: rows that answer, and a template that says it is one

Asked: the entries of #8048 for Quick capture and templates, first half: the templates.

## What changed

- **Templates rows** work as other lists' rows: all of the row opens the template, Ctrl+click and a middle click open it in a tab behind, Shift+click in the side pane, a right click offers the tab, and the arrow keys go from the search field to the rows and back. The tooltip that said a row's name again over the row above is gone.
- **Making a template opens it**, as Settings › *New journal template* does. The name field used to empty itself, and with a search typed the new row was not to be seen. A name the space has is refused under the field, not in a message in the corner.
- **A template page says so** at the end of its tag row, *Page template* or *Journal template*, which leads to Templates. A tag's own page offers no template.
- **`/template` with no templates** says how to make one, with a button to Templates. It was a red error that described a way through the properties. The message *Template inserted* is gone: the lines have just appeared.
- The first line shown under a name is no longer cut at 60 characters in its stored form, which could fall inside a link. `{{cursor}}` is in the list of placeholders. A phone shows no *Page template* badge, so names fit.
- Filled buttons have a border with the system's own colours (Windows contrast themes), where no fill is painted.

## Traps

- The row's button covers the row with its `::after`, so what stands after it and has to be pressed needs a position of its own (`relative`), and a browser test cannot click the badge: Playwright says the button takes the click.
- The filled look is three variants of `Button`. A picture with `forcedColors: 'active'` showed that the first try had left out the default one.
- A page made outside *New page* has to tell the resolve store its name, or the side pane's heading is its raw id. The review found it by Shift+click on a fresh template.
- A list's own arrow keys leave alone an arrow among the candidates of an input method, and one with a key held.

## Reds

`node scripts/falsify.mjs <file> <old> <new> -- npx vitest run <test>`, each red at the assertion named for it: the row's Home and End guards, its ArrowUp guard, the input method and modifier guards, the name told to the store (Templates and Settings), `isTagPage` on its way to the menu, the mark in the tag row and in its tags section.
