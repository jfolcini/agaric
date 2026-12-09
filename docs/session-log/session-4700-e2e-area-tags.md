# Session 4700 — every e2e spec tagged with the areas its assertions depend on

The maintainer asked for every e2e spec to carry the right feature tags, after `sync-two-device.e2e.ts` was found driving the journal's Overdue tab without `@journal`. A spec runs when one of a changed path's areas (`scripts/lib/e2e-areas.sh`) matches one of its tags. CI picks the real-binary smoke specs this way on every PR (`classify-changes.sh`), and `just e2e-related` picks all three lanes this way locally.

## Rule

Tags cover every source path a spec's assertions depend on: each such path must have at least one of its areas among the spec's tags. Setup every spec goes through (boot, creating a page through `e2e/helpers.ts`, sidebar navigation) does not count. A tag is added only for a depended-on path that no existing tag covers, so tags do not swell to every area of every path. For a smoke spec this includes the selectors it drives: a UI change to a label or testid the spec clicks is the failure class that otherwise reds the next nightly run.

## What changed

Six agents split the specs: one took the 16 `e2e-tauri/` specs, five took about 90 `e2e/` specs each. Each added area cites a source path whose `areas_of` returns it; the per-spec evidence is in the agents' reports. Only `@area` tokens in top-level titles change, plus oxfmt's re-wrap of a few argument lists after a longer title.

- Smoke lane: 8 of 16 specs changed. `smoke` gains `@editor @journal`, `sync-two-device` gains `@journal @search @attachments`, and `block-clipboard` trades `@boot` (it never restarts) for `@markdown`. A change to `src/components/journal/DuePanel.tsx` now runs 4 smoke specs instead of 2.
- Mock lane: 121 files changed. Specs with a single tag went from 367 to 319. The removals are tags a spec reached only through setup, and the blanket `@pages @search @journal` copied onto all five describes of `menus-popovers.spec.ts`.

## Found, not fixed here

- The local pick runs at most `MAX_RUN_SPECS` (6) specs per lane, and nearly every area tags far more: a journal path selected 76 mock specs before this change and 98 after. So the mock and bridge tags rarely narrow a local run; they matter once the selector ranks or shards instead of giving up.
- 242 of the 1,216 non-test files under `src/` map to no area, including 48 of the 54 files in `src/components/ui`, `App.tsx`, `main.tsx` and `stores/navigation.ts`. A PR touching only those runs no smoke spec (`classify-changes.sh --stdin` confirms it for `src/App.tsx` and `src/components/ui/button.tsx`); session 4637 chose that and left them to the nightly run. Specs the agents traced to such paths include `AppSidebar.tsx`, `DateChip.tsx`, `index.css` and the mirror hooks.
- Some paths take an area by name that is not theirs: `agenda/StatusPanel.tsx` is the Settings sync panel but maps to journal; `lib/platform/window.ts` maps to mobile.

## Checks

- `node --test scripts/e2e-related.test.mjs`: 24 pass.
- `npx oxfmt --check` over the 129 changed specs: clean.
- `classify-changes.sh --stdin` picks each changed smoke spec from one of its depended-on UI paths.
- The removals were spot-checked against the specs.
- No test logic changed, so no Playwright or WebdriverIO run.
