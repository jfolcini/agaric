# Playwright e2e patterns

> E2E against a browser-served build with the JS tauri mock — not the Tauri runtime. Cross-cutting test conventions: [`src/__tests__/AGENTS.md`](../src/__tests__/AGENTS.md). Specs that need the real Rust backend: [`e2e-tauri/AGENTS.md`](../e2e-tauri/AGENTS.md).

## Configuration

Authoritative values are in [`playwright.config.ts`](../playwright.config.ts).

- Test dir `e2e/`, Chromium only, base URL `http://localhost:$PW_PORT` (default 5173).
- Web server: `VITE_E2E=1 vite build`, then `npm run preview:e2e` on `PW_PORT` — a static production build served by `vite preview`. `VITE_E2E=1` keeps the tauri mock in the bundle (`src/main.tsx` gates the import on it); a plain prod build tree-shakes it out. The build does not type-check: a type error in a spec shows in `npm run typecheck`.

```sh
npm run test:e2e                              # whole suite
npx playwright test e2e/pages-view.spec.ts    # one spec
npx playwright test -g 'edits a block'        # one test by title
npx playwright test --grep @editor            # one area (title tags)
just e2e-related                              # the specs your change can affect
npm run test:e2e:ui                           # Playwright UI mode
npm run typecheck:e2e                         # tsc for this directory only
```

### One run per port

`PW_REUSE=1` runs against a server already on the port, and so tests whatever bundle it serves. Give each worktree its own port (`PW_PORT=5557 npx playwright test …`), and one run at a time per worktree on any port: each run's web server rebuilds the worktree's `dist/` under the other's. Before a run, kill the PID from `lsof -ti :$PW_PORT`, never `pkill -f`, which also matches unrelated shells.

In CI, `scripts/classify-changes.sh` picks the lanes and, on a PR, the specs (`playwright_specs`, `bridge_specs`): the changed specs, and for a `src/` or `public/` file the specs `e2e-related.sh --pr-tier` picks for it, which are those the coverage map says run the file, those tagged with its areas, and those the map does not hold yet. Anything else that reaches the lane runs it whole: the mock, a non-spec under `e2e/`, a config or the lockfile, a file every spec runs, a file the map lacks with no area, a map it cannot read. A Rust path a build compiles (`rust_build`) runs the bridge lane whole; a test-only one runs none. A diff of only vitest tests outside `src/lib/tauri-mock/` or `e2e-tauri/` files runs no Playwright. `main`, like the weekly full suite, runs every spec. The `detect-changes` job's log names the specs a PR's pick left out.

### The coverage map

`just e2e-related` picks the specs for a changed `src/` file from [`coverage-map.json`](coverage-map.json): for each file, the specs in which one of its functions ran, on the mock or on the bridge. `just e2e-coverage-map` rebuilds it by running both lanes with `E2E_COVERAGE_DIR` set, which builds with source maps and turns on the `coverage` fixture (`coverage.ts`); the weekly `e2e-coverage-map` lane of `scheduled-deep-checks.yml` does the same, uploads the result, and goes red when the rebuilt map holds a spec the committed one does not. Never edit the map by hand. A file's module-level code runs with its chunk in every spec, so it does not count: a file of constants or types, CSS, and a file added since the last rebuild are not in the map and fall back to the area tags. So do the WebdriverIO lane and every Rust path. In a file that holds both, a change to a module-level value picks only the specs that called one of its functions, so for a constant other modules import, the PR's whole-lane run is the check.

## Mock backend

`src/lib/tauri-mock/` is an in-memory backend that activates when `window.__TAURI_INTERNALS__` is absent. It seeds fixed pages and blocks and exports `SEED_IDS` and `resetMock()`. `page.reload()` re-seeds it, so a spec verifies persistence by navigating away and back (`reopenPage`), never by reloading. It answers every command at once; `window.__setMockLatency(ms)` makes it answer `ms` later, to race a handler that awaits an IPC and then moves the editor (`enter-merge-latency.spec.ts`). It slows every command, the probe you race included; to delay one command, wrap `window.__TAURI_INTERNALS__.invoke` in the page (`block-paste-outline.spec.ts`), which works on the bridge too.

## The real backend, through the bridge (#6529)

A spec whose assertions depend on what the backend stores or derives belongs on `REAL_BACKEND_SPECS`: the specs with a `// @real-backend` line of its own. Put it there when you write the spec, tag `@mock-only` only the tests that drive a mock hook or need a precondition only the mock's seed can produce (backdated op-log rows are not one: `Bridge.backdate` writes them), and tag `@real-only` a test only the real backend can pass (BM25 ranking, a second page of results). Date it from the real clock: `page.clock` moves only the browser, and the backend groups undo and stamps the seed by its own time.

The same specs can run on the real commands instead of the mock. `AGARIC_E2E_BRIDGE` names the `bridge` binary; with it set, each worker starts one bridge (`e2e/bridge.ts`), each test starts on a fresh copy of its template vault, and the page sends every app command to it (`src/lib/tauri-mock/bridge.ts`). Unset, nothing changes. `just e2e-bridge` builds the binary as `bridge-build` does, sets it, and runs the specs given, or every listed spec with none:

```sh
PW_PORT=<port> just e2e-bridge e2e/search-nested-result.spec.ts
```

`just e2e-related --run-bridge` runs the listed specs a change can affect, a frontend change's through the coverage map and a Rust change's picked by its areas, and the pre-push verify runs it too ([docs/BUILD.md](../docs/BUILD.md#pre-commit--ci)).

What a spec can rely on there differs from the mock:

- **The vault holds the mock's seed**, written into its Personal space through the real commands once per worker (`seedCommands`, `src/lib/tauri-mock/seed-commands.ts`). `SEED_IDS` name the seeded rows, the two spaces included: `SEED_IDS.SPACE_PERSONAL` and `SEED_IDS.SPACE_WORK` are the backend's own space ids, on the mock too, so name a space by them, never by a literal. Inside a `page.evaluate` or `addInitScript` callback, pass the id in as its argument; the closure does not reach the browser. The seed's backdated op-log rows and its opt-in `localStorage` fixtures are not reproduced. A spec that makes its own pages runs.
- **A reload keeps the vault**; only the next test starts on a fresh copy. A loop that repeats inside one test seeds a page of its own each pass: `create_page_in_space` answers a title the space already holds with that page.
- **The mock's hooks are absent**: `__injectMockError`, `__setMockLatency` and the `__addMock*` seeds do not exist. `emitMockEvent` works: the backend emits the event. An optional-chained hook (`__injectMockError?.(…)`) is a silent no-op there and the test runs on without its precondition: tag the test `@mock-only`.
- **`plugin:*` commands stay in the browser**, on the mock's handlers.
- **A seed's events arrive late**: the backend sends a write's `blocks:changed` once its cache rebuilds, debounced ones included, have run, seconds after the command answered, and a view open by then refetches. Seed through the real commands, then `settleBackend(page)` before opening the view, in a spec-local seed too (`seedBulkPages`, `seedFacetPage`, `seedLinkedPages` in `graph-view.spec.ts`).
- **A slow materializer on request**: `test.use({ slowMaterializerMs: 1000 })` at a spec's top level gives it a worker whose bridge starts every background batch that much later, for a view that must not re-read before a cache rebuild has run.
- **Not carried**: a `Channel` argument's messages (an import's progress).
- **The mirror runs; MCP and sync do not**: each vault copy runs the Markdown mirror, which writes once a spec chooses a folder (`set_mirror_folder` with a temp directory of the spec's own). MCP and sync keep their state, so their Settings panels read it, but no server or peer runs behind them.

Every PR whose diff reaches them runs specs this way, in `_validate.yml`'s `bridge-specs` job: the `real-backend` project, the `REAL_BACKEND_SPECS`, minus tests tagged `@mock-only`. The mock run skips the listed specs and runs only their `@mock-only` tests, in its `mock-only` project. Show a spec red on the bridge by breaking the Rust command it reads and running it with `just e2e-bridge`, which stops on a failed build: the previous binary would still be in place, so its red would not be a kill.

## The mock is a contract, not a convenience

Root rule: [AGENTS.md § Testing invariants](../AGENTS.md#testing-invariants-anti-drift). A Playwright green proves nothing about backend parity; the conformance harness does.

- A new mock handler test is a conformance fixture unless its header says why it cannot be.
- Write the fixture (seed + ops + optional `scenarios` tags) without `expected`, and let the backend author it: the recipe is in [`src-tauri/tests/AGENTS.md` § Conformance fixtures](../src-tauri/tests/AGENTS.md#conformance-fixtures). Red `conformance.test.ts` means the mock diverges: fix the handler under `src/lib/tauri-mock/handlers/`, never the backend. A divergence unsafe to mirror becomes a `.skip` with a `// DRIFT(#763)` comment plus an issue, unless a decision says the mock never mirrors it: #5071 keeps the markdown grammar in Rust only (`markdown_imports`, and the render steps in `QUERY_STEPS_BACKEND_ONLY`).
- The mock refuses the commands it leaves to the backend (`real-backend-stubs.test.ts` lists them), so a spec that drives one goes on `REAL_BACKEND_SPECS`.
- Author handler behaviour from the Rust command, not from the issue or the existing mock, and reject what the backend rejects (out-of-range `limit`, unknown ids, refusals); a clamp turns a backend error the user hits into a green test. Then grep for tests that encode the old behaviour and run all of `src/lib`.
- A handler that ignores part of its input, or returns a thinner row than the backend (ids only), leaves every spec on that input unable to fail. Give the conformance step a variant per filter the UI sends, and compare every field the UI reads.
- A handler emits what the backend's wrapper emits, through `emitEvent` (`src/lib/tauri-mock/events.ts`), after its write succeeds; a handler another handler reuses internally runs it under `withoutEvents`, as internal backend calls emit nothing. The fixture's `events` pin both: a spec that waits on a refresh only the event drives can then fail on the mock lane.
- Handlers return copies of stored rows, as the real IPC returns fresh objects: a live row mutated in place keeps the same identity, and the React Compiler keeps rendering the old one.
- Order and fold like SQLite: `BINARY` is UTF-8 byte order and `NOCASE` folds ASCII only, so mock sorts use `compareUtf8Bytes` / `compareNocase` (`src/lib/sqlite-collation.ts`), never `localeCompare`, `toLowerCase` or `<` on user text.

## Patterns

Import `test` / `expect` and helpers from `./helpers`, not `@playwright/test`:

```ts
import { expect, focusBlock, openPage, replaceEditorText, test, waitForBoot } from './helpers'

test.beforeEach(async ({ page }) => { await waitForBoot(page) })   // goto('/') + wait for the shell

test('edits a block', async ({ page }) => {
  await openPage(page, 'Getting Started')
  await focusBlock(page, 0)
  await replaceEditorText(page, 'Hello, world!')
  await expect(page.getByText('Hello, world!')).toBeVisible()
})
```

- Replace a block editor's text with `replaceEditorText`, never `locator.fill`: `fill` selects all natively, ProseMirror reads that selection only later, and the text is appended or the block never empties.

- No page objects: flat tests, shared behaviour in its area's file in `e2e/helpers/`, which `e2e/helpers.ts` re-exports. Cross-test setup is a fixture on the exported `test`: a module-level `beforeEach` in a shared module binds only to the first spec file a worker loads.
- A spec reads as behaviour, not UI mechanics: a step two specs repeat becomes a domain operation in `e2e/domain.ts` (`runSlashCommand`, `pickDate`, `expectPersisted`), named by intent and built on `helpers.ts`. Reference: `slash-commands-happy-paths.spec.ts`.
- Select with `data-testid` / `data-slot`, not CSS classes.
- `installIpcRecorder` / `getInvokeCalls` / `clearInvokeCalls` assert on IPC traffic. The recorder sees only calls made after boot; counting boot IPC wraps the assignment instead (`boot-ipc-counts.spec.ts`).
- `fullyParallel` is on; a spec whose tests share global state sets `test.describe.configure({ mode: 'serial' })`.
- Changing a shared control's visibility, a label, a selector or seed data, or removing a behaviour: grep `e2e/` (including `helpers.ts`), `e2e-tauri/` and `scripts/` (`android-e2e-safe-area.mjs`, `android-e2e-persist.mjs`, `android-e2e-entry-points.mjs`, `android-e2e-look.mjs`, `android-e2e-reminders.mjs`) in the same PR, and run the specs it hits. A spec may assert the bug itself; re-premise it rather than keep the bug.
- Touch is `detectTouch()` (a coarse pointer with touch points) and phone surfaces are `usePhoneLayout()` (a window under 768 px, or a touch screen under 500 px tall), so a mobile spec sets the whole device (`devices['iPhone 13']`, as `mobile-editor.spec.ts` does). A landscape phone also sets `screen`: the viewport alone leaves a desktop-height screen (`phone-bottom-sheets.spec.ts`).
- Focus on a hidden element, Escape-listener order, CSS specificity and forced-colors are invisible to the vitest DOM; reproduce them here, and assert focus with `toBeFocused()`.

## Flakes

- Reproduce before fixing ([standard 6](../src/__tests__/AGENTS.md#quality-standards)): `npx playwright test e2e/<file>.spec.ts --repeat-each=30 --workers=8` under CPU load or CDP `Emulation.setCPUThrottlingRate`. The same assertion failing every time points at ordering, not a race. When neither reproduces it, run it with `E2E_LATE_ANSWERS=300`, which makes each backend answer up to 300 ms late, so that answers overtake each other, then with `E2E_LATE_FRAMES=80`, every animation frame 80 ms late. When those do not either, stretch the suspect gap itself and A/B it (slow the animation, delay the page's zero-delay timers from an init script): throttling slows every task alike, so it never reorders them.
- Do not build caret state from mid-stream `Home` / `End` / `ArrowLeft`: ProseMirror reads a native caret move on the next `selectionchange`, which Chrome fires late or coalesces, so the next key or paste sees the old selection. Type the whole string, assert it (`toHaveText`), then place the caret with `selectEditorRange`, which sets ProseMirror's selection itself and counts only editable text (not a list marker, revealed syntax or a chip label). Reach a block's start with `Control+Home`: `Home` stops at the visual line, mid-block when the block wraps. On a buffer that was just focused, wait for `toBeFocused()` first, then for a timer queued after the focus (`caret` in `page-mode.spec.ts`): ProseMirror writes its selection back over the DOM's on a 20 ms timer after a focus, which a stream of keys starves until it undoes a later arrow.
- After a view change, App moves focus to the view's primary element one frame later; after a dialog or drawer closes, focus returns to the editor a task later. Assert the focus you need with `toBeFocused()` before a key chord, or the chord lands in that element.
- A week-view day mounts its tree only once scrolled into view (`useEnteredViewport` in `DaySection.tsx`), and `BlockTree` renders rows outside the scroller as placeholder `li`s (`useViewportObserver`), so a click that scrolls can detach a locator resolved earlier. Scroll the day or row's `li` into view first, and check a date-keyed spec under `page.clock` on every weekday.
- A computed style or a position read mid-animation flakes (a colour mid-fade, a graph node during the fit's ease). A spec that does not test the animation turns it off, with `page.emulateMedia({ reducedMotion: 'reduce' })` or a `transition: none` style tag (`nav-active-item.spec.ts`); one that does waits for the value to stop changing, not merely to appear. Values compared with each other are read in one `evaluate`: between two `boundingBox()` calls a panel, a resize or a late list moves the second.
- An overlay that is closing still takes keys and still passes `toBeVisible` until its exit animation ends, so an Escape meant for the layer under it goes to it. Wait until it is gone (`toHaveCount(0)`) before the next key. A picker needs the same wait after its Enter, which is held until the last letter's results are in: an Escape or a blur before that drops the pick.
- `expect(promise).resolves`, `locator.evaluateAll`, `allTextContents` and `count()` read once and never retry. Use web-first matchers (`toHaveCount`, `toHaveText([...])`) or `expect.poll`.
- Assert the thing under test before any remount or navigation, which re-fetch and hide stale UI; a persistence round-trip is a separate assertion. `toContainText` passes with extra text, and a negative matcher (`toBeHidden`, `not.toBeVisible`) passes for unrelated reasons; see either go red without the fix.
- Click a block through `focusBlock` / `focusBlockById`, which hit a corner: a centre click lands on a chip or link. Wait first for a lazy block (KaTeX, Mermaid) to finish rendering: its fallback has another height, so the click point goes stale and lands in the block below.
- Drive time with `page.clock`, installed before boot, never a sleep. A paused clock reaches a path a debounce hides, a relative-time label needs `fastForward`, and edits closer than `UNDO_GROUP_WINDOW_MS` merge into one undo entry. On the bridge the backend stamps the undo group itself: wait the window out with `outlastUndoGroup(page)`, not `fastForward`.
- A block's text gains its list marker (`.list-marker`, `1.` or `•`) once its `listStyle` loads: wait for the marker before an exact `toHaveText`, or the read passes only by timing.
- dnd-kit swallows every click until 50 ms after a drop: a drag helper ends on `dndClickGuardLifted`, or the next click is lost.
- A drag aims at the target's centre measured on each move (`carryOver` in `helpers.ts`), never a point taken before the press: dnd-kit's edge auto-scroll moves the target mid-drag and the drop misses.
- A negative toast assertion (`toHaveCount(0)`) is vacuous until a toast could have rendered: sonner mounts on `setTimeout(0)`, which a paused `page.clock` never fires. A replaced toast lingers beside the new one until its removal frame, so wait for it to leave before counting.
- A toast raised twice is addressed as `[data-sonner-toast][data-front="true"]`, never `.first()` / `.last()`: sonner stacks the older toast behind, where it intercepts the click.
- `dispatchEvent('click')` where `.click()` cannot land: an atomic inline NodeView (headless Chromium delivers no DOM `click`, see `inner-links.spec.ts`), or a button that scroll auto-load unmounts mid-click (`pages-view.spec.ts`).
- A control that loses its first click moved between the press and the release. Fix the product, not the spec. A mouse press that blurs the block editor already holds its row in edit mode until the press ends (`useEditorBlur`), so a control below it needs nothing. A control whose press blurs another input that reshapes the layout (the Search input's history dropdown), or that must act on the edited block (gutter controls), keeps that focus with `onMouseDown={(e) => e.preventDefault()}`.

## Portal-scoped helpers

Radix portals mount to `document.body`; under parallel runs a vanilla `getByRole('dialog')` resolves to two elements or a stale subtree. Always use the `active*` helpers from `e2e/helpers.ts`, which scope to the newest portal via `.last()`:

| Helper | What it scopes |
|---|---|
| `activeDialog(page)` | `[data-slot="dialog-content"]` |
| `activeAlertDialog(page)` | `[data-slot="alert-dialog-content"]` |
| `activeSheet(page)` | `[data-slot="sheet-content"]` |
| `activePopover(page)` | `[data-slot="popover-content"]` |
| `activeMenu(page)` | `[role="menu"]` (block-context menu) |
| `activeRoleDialog(page)` | any `[role="dialog"]`, with or without a `data-slot` |
| `activeSuggestionPopup(page)` | `[data-testid="suggestion-popup"]` (TipTap) |
| `activeSuggestionList(page)` | `[data-testid="suggestion-list"]` (its `role="listbox"` child) |

Read a Radix Select's options inside `[data-slot="select-content"]`, never page-wide `getByRole('option')`: an open Select hides only the nodes present when it opened, so a listbox that mounts later beside an `aria-live` region adds its options (`advanced-query-group.spec.ts`).

## Undo / redo e2e helpers

Ctrl+Z depends on focus:

- `blurEditors(page)` — Escape out of `contentEditable` first, or Ctrl+Z hits ProseMirror's undo instead of `useUndoShortcuts`.
- `reopenPage(page, title)` — navigate away and back to force a `BlockTree` re-fetch, proving the undo persisted. It ends the visit too, so a Ctrl+Z after it takes nothing from before.
- Wait for the `"Undone"` / `"Redone"` toast before asserting.

## Console errors are asserted automatically

The `test` from `./helpers` carries an auto fixture, `consoleErrorGate`, that collects console + `pageerror` output and fails the test at teardown on anything not in its shared ignore list — so don't write a "no console errors" test or a hand-rolled `page.on('console', …)` listener. A spec that deliberately provokes an error asserts on `getConsoleErrors(page)` then calls `clearConsoleErrors(page)`; a benign error shared across specs goes in the ignore list in `e2e/helpers.ts`. Reference: `error-scenarios.spec.ts`.

## Horizontal-overflow assertion and the `data-overflow-clip` escape hatch

`expectNoHorizontalOverflow(page, target?, label?)` (`e2e/helpers.ts`) asserts a surface — a dialog/sheet locator, or the page when `target` is omitted — doesn't bleed past its right edge. On the page it also fails on any box that clips content wider than itself (`overflow-x: hidden|clip`), because the app shell and every `ScrollArea` viewport cut a too-wide view off before it reaches the document; a box the user can scroll, a text ellipsis and a visually hidden box are not flagged. `mobile-overflow.spec.ts` runs it across the app's views at phone widths; call it directly for a surface that renders differently on mobile.

It judges `position: absolute` children against their CSS containing block, not their DOM parent, and skips `fixed`/`sticky` descendants. Each containing-block trigger it recognises has a paired fixture in `horizontal-overflow-helper.spec.ts`; add one when you change the list.

`data-overflow-clip="intentional"` marks a container whose `overflow-x: hidden|clip` is deliberate (fixed-width panel, thumbnail, a zoom-and-pan surface): the page check skips the box itself, and the offender walk excludes its descendants like `overflow-x: auto|scroll` regions. The walk checks computed style, so the attribute alone does nothing. Never put it on `target` itself, and a `position: static` marker doesn't cover an absolutely-positioned descendant.

## Header label selection

`<FeaturePageHeader>` renders an `<h1>` with the same text as the App-shell `<header>`'s `data-testid="header-label"` span, so `header > getByText` hits both and trips strict mode. Use `page.getByRole('heading', { level: 1 })`, the view's title at every width; the label shows only on a phone, so on desktop `getByTestId('header-label')` holds for `toHaveText` but not `toBeVisible`.

## Performance runs

`perf.spec.ts`'s journey run is skipped unless `AGARIC_PERF=1`: it seeds a 500-page vault through the mock and prints per-journey frontend cost (INP, long animation frames, peak rendered blocks, React commits, main-thread time per chunk) to `test-results/perf-*`. Its other tests run whenever Playwright does: opening a 500-block page renders only the initial window (#5329), and opening Agenda, Pages, Tags or Search on 500 seeded rows renders at most 60 rows and makes exactly the view's `ipcOnOpen` IPC calls (#5366); opening a page and following a link chip each make exactly their pinned set of calls (#5445). A deliberate change to a view's open path re-measures that count from the failure message, which lists the calls. `AGARIC_PERF_CPU=4` throttles the CPU; `AGARIC_PERF_TRACE=1` saves a Chrome trace per journey. Backend query time comes from `AGARIC_OTEL=1` on the real app or the `interactive_slo` bench. Time inside the page (`performance.now()` in `evaluate`), never around an `expect` or `waitFor`, whose poll backoff rounds the wait up.

```sh
AGARIC_PERF=1 npx playwright test e2e/perf.spec.ts
AGARIC_PERF=1 AGARIC_PERF_CPU=4 npx playwright test e2e/perf.spec.ts
```

## UI review tour

`e2e/ui-review/` shoots every view, overlay, state and component for a person to judge (#7040): on a phone (a Pixel 7 user agent) and a 1440 px desktop in light and dark, and what other window sizes, themes, languages and contrast settings can break in those too. It asserts nothing, and neither this suite nor CI runs it: its `*.tour.ts` file and own config match no `testMatch` of theirs.

```sh
just ui-review                                   # shoot this checkout, against the last base shot
just ui-review --base origin/main                # shoot that ref too: what changed, side by side
just ui-review --base origin/main -- --grep "phone light"   # after --: playwright test arguments
just ui-review --report-only --notes notes.json  # rebuild the report, with a line under each change
```

`scripts/ui-review.mjs` builds each tree with the mock (`VITE_E2E=1`), the base in a temporary worktree that borrows this checkout's `node_modules`, serves each on a free port and tours both with this checkout's tour, so a screen the base lacks shows as new. A run without `--base` reshoots only this checkout, so a tweak is checked against the base already shot, and a run with arguments after `--` reshoots only the scenes they pick and keeps the rest.

`ui-review-out/report/index.html` has one row per shot, with its sets (`<window>-<look>`) side by side. A changed one shows its before, after and a diff (the share of pixels that moved); under it is the first `--notes` entry (`{ "<set>/<scene>/<shot>": "<line>" }`, `*` within one segment) that matches it, else where on the screen it changed. In the viewer `t` switches look and `p` window, and the address (`#desktop-light/views/graph`) opens one shot.

- A new dialog, menu or state gets a shot in the same PR: a `shot(name, open)` line in its scene, where `open` puts the app in the state to shoot. A new view or settings tab fails the typecheck until it is in `VIEW_SHOTS` or `SETTINGS_TABS`.
- Pick the smallest frame that shows what is judged:
  - a component and its states (hover, focus, disabled, tones, sizes): its board in the gallery, `src/gallery/boards/`, once. The gallery opens in the mock build at `/#gallery`, or `/?boards=buttons,fields#gallery` for some boards, and a release build has none of it. `data-force="hover"` has the tour force that state. A board shows only what the app uses.
  - a menu, popover or dialog on a desktop: the app with `crop`. A phone's sheets stay whole, since how much of the screen they cover is the point.
  - a view, or a layer whose place in the window matters: the whole window.
- A new scene is an entry in `SCENES`, with the sets it runs in: light and dark for what a theme can break on its own, light alone where another shot already shows the same colours. Windows and looks are in `sets.ts`; one beyond the phone, the desktop, light and dark takes only the shots it can break (`looks.ts`). The data is `seed.ts`, which writes a vault over the mock's, backdated, and `seed-content.ts`, whose pages hold every kind of block.
- The `editing` scene shoots the editing frame (block mode's editing block, page mode's page, on a page and a journal day): check it after any change to a row's leading controls or its text box.
- A shot whose `open` throws leaves `<name>.failed.txt` and goes on, so a selector the app outgrew costs one shot; the run lists it and exits 1.
- The clock is fixed (`NOW`), so one build shoots the same pixels twice; a toast's timing can still differ between runs.
- `just pictures` retakes the README's pictures with this harness, `just pictures appimagehub` and `just pictures stores` the store listings'. Each is an entry in `pictures.ts`; look at every one after a retake.
