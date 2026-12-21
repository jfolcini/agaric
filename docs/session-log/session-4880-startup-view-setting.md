# Session 4880 — Startup view setting

Javier asked for an option to open Agaric on the journal (today or the stream), on the last open page, or another sensible choice.

The app already restored the last view, tabs and journal date and mode per space (the persisted `navigation` and `journal` stores), so *where I left off* is the existing behaviour and stays the default. The new device preference `agaric:startup-view` (`PREFERENCES.startupView`) adds *Today's journal*, *Journal stream* and *Agenda*: `boot()` applies it before the journal prefetch, so the prefetch reads the view the app will show. It writes through the stores' normal actions, so it lands in the startup space's slice; other spaces keep their own last view. A deep link still wins, as it navigates after boot. The agenda option reuses `journal.agendaTab` for its label, which the locale catalogs already allow to match English.

Ran: vitest for `boot`, `src/components/settings`, `src/lib/i18n`; `npm run typecheck`; `e2e/startup-view.spec.ts` on the mock. Each was shown red with `scripts/falsify.mjs` (the boot call removed, the early return forced, the Select's handler emptied).
