# Session 5202 — The closing checks of the lists

#7603's *Done when* list, gone through on `main`; the ticks and what proves each are in the issue.

What was missing:

- `just ui-review` lost most of the `menus-lists` scene, every filter menu but the Agenda's among it. The tour's vault purges the mock's own pages, and the shots of the selected blocks (#7763) and of the references' filters opened *Getting Started*, one of those. They use the roadmap page now, whose id `seedShowcase` returns; the scene writes its own links to it, since `seedLinksTo` puts them under another purged page.
- On the phone the scene closed the selection's sheets with `Escape`. Any key turns the keyboard hints on, which the tour refuses on a phone. It uses `dismiss`.
- `docs/PAGES.md` still said "orphaned pages".

A trap: a shot that fails leaves the run going, but a step between shots that throws ends the scene, so the missing shots after it are not listed one by one.

Ran: the `views` and `menus-lists` scenes on phone and desktop, in light and dark (`menus-lists` in dark by a local change to its sets), and looked at the Agenda, Search, a query's list and board, a tag's page, *Pages*, and each filter menu and form.
