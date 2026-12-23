# Session 5203 — One name for the task state, and journal pages by their date in filters

Two things seen while looking at the filter menus for #7603; the maintainer asked for both.

- The task state is *State* wherever a filter, a table's column or a menu names it. It was *Status* in the Agenda, the Graph, the references, a query's table and the selection's *No status*. Portuguese and French mixed two words as well, and German said *Zustand* in Search alone. Keys, the search syntax and stored filters are as before. A test in `locale-catalogs.test.ts` holds each language to one word.
- A filter that lists pages shows a journal page in the user's date format, in the list, the chosen value and the chip, and finds it by that or by `2026-11-17` (`matchesPageTitle` in `date-utils.ts`).

The pickers looked at: *Source page* (References); *Links to*, *Linked from* and a property that holds a page (Pages, Query and *Build query*, one shared picker). The filters of Search, the Agenda and the Graph list no pages.

A trap: a page a test makes through `create_page_in_space` is unknown to the resolve store, so its chip shows `[[01M…]]`. The app announces its own writes; a test takes a seeded page instead.

Ran, each red first: the tests of the catalogs, `query-summary`, `PageRefInput`, `editors`, `BacklinkFilterForm` and `FilterPillRow`; `e2e/references-filters.spec.ts` on the real backend.
