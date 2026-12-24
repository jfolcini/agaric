# Session 5213 — Faults found while walking the guides

Refs #7792. The guides are written by doing each step in the app; these are the steps that did not do what they should. All are frontend.

- **A PDF could be highlighted only the first time the reader opened.** `PdfViewerDialog` tore its viewer down with `cleanup()`, which leaves pdf.js's annotation manager listening to `selectionchange`. The closed reader's manager took the next selection and emptied it before the open one saw it, so nothing was highlighted and *Save* stayed off, until a restart. `setDocument(null)` is what destroys the manager.
- **The delete icon of a highlight's toolbar hung far below its button**: the button inherits the PDF text's size and line height. One rule in `index.css`.
- **The Agenda listed the tasks of template pages.** The day lists leave them out since #7786, whose text took the Agenda for one that did already; only its projected rows do. `loadTemplatePageIds` names the page templates and the journal template, for the Agenda and for `useOpenTasks`: a TODO in a journal template stood under *No date* every day.
- **A new day ignored `{{cursor}}` in the journal template**, and put the caret at the end of its first line, so typing on a template of headings wrote into the first heading. The caret goes to the day's block at the marker's place now, found in the template because the backend takes the marker out; without a marker it goes to the first line as before. A new page from a template already did. A page titled with a date, made in the *New page* dialog, still opens its day without a caret.
- An embed's strip said "Embedded from 2026-12-23" where every other place shows the date in the chosen format.
- The page's word count took `##` and other markers standing alone for words.

Left as it is: a dated or repeating task written in the journal template still reaches the day lists and the Agenda's projected rows, whose SQL knows only page templates. A fixed date in a daily template serves nobody.

**Reds**, each with its fix taken out. On the real backend: `templates.spec.ts` ("Notes" for "Sowed the beans" on the second line; "Water the beds" found once for none), `pdf-highlight-blocks-6629.spec.ts` (no `.highlightEditor` in the reopened reader; without the CSS rule the delete button's content overflows it). Unit: `agenda-filters`, `useOpenTasks`, `useJournalBlockCreation`, `PdfViewerDialog`, `EmbedContainer`, `PageMetadataBar`.

The tests that stub the commands one by one answer `list_template_page_ids_in_space` too (`JournalPage`, `MonthlyView`, `AppShellErrorBoundaries`).

Edited assertions: `useOpenTasks.test.ts` names `loadTemplatePageIds` for `loadTemplatePages`; the files that queue the answers of `query_by_property` stub the new name. The mock viewer of `PdfViewerDialog.test.tsx` lost its unused `cleanup`. `JournalPage.test.tsx` checked that Week never asks which page is the journal template; the open tasks ask that now, so it checks that Week never reads the template's blocks, which only the preview needs.

**Independent review**, of the first commit: five findings, every red reproduced.

| Finding | Disposition |
|---|---|
| CI's `unanchored-content-regex` rejects the word count's `[\p{L}\p{N}]` | `\p{M}` added |
| A window of 200 tasks that are all in templates came back empty with more to load, and the Agenda shows no *Load more* on an empty list | the unfiltered read goes on to the next window, as the filtered one does |
| The caret went to the first blank line, which a template can have above its `{{cursor}}` | follows the marker |
| `loadTemplatePageIds` had no test of its own, two comments ran wide | both done |

**The Agenda's perf spec went red in CI**: opening it sends 5 calls where 3 were pinned. The two new ones are the template pages and the journal template, two small reads. The filtered Agenda waited for them before it asked for its tasks, and the day's open tasks asked for them last; both read them beside the first page now (a unit test holds the order), and the pin is 5.
