import { existsSync } from 'node:fs'

import { chromium, defineConfig, devices } from '@playwright/test'

import './scripts/lib/away-from-midnight'

// Parallel worktrees set `PW_PORT` so each one tests its own bundle.
const PORT = process.env['PW_PORT'] ?? '5173'
const ORIGIN = `http://localhost:${PORT}`

// A Claude cloud session ships one Chromium at this path, often older than the
// build the pinned Playwright asks for, and Playwright then refuses to launch.
const CLOUD_CHROMIUM = '/opt/pw-browsers/chromium'
const useCloudChromium = !existsSync(chromium.executablePath()) && existsSync(CLOUD_CHROMIUM)

// #6529 — with `AGARIC_E2E_BRIDGE` naming the `bridge` binary, the run is the
// `real-backend` project: these specs on the real commands (`e2e/bridge.ts`),
// minus every test tagged `@mock-only`, which drives a hook only the mock has.
// A test tagged `@real-only` asserts what only the real backend does (BM25
// ranking, a second page of results) and runs there alone.
// A spec joins the list once it passes there; `_validate.yml`'s `bridge-specs`
// job runs it on a PR whose diff reaches it. Unset, the run is the mock's: the
// `chromium` project skips the listed specs and `mock-only` runs their
// `@mock-only` tests.
const REAL_BACKEND = process.env['AGARIC_E2E_BRIDGE'] !== undefined
const REAL_BACKEND_SPECS = [
  'advanced-query-board.spec.ts',
  'advanced-query-facets.spec.ts',
  'advanced-query-group.spec.ts',
  'advanced-query-happy-paths.spec.ts',
  'advanced-query-linked-from.spec.ts',
  'advanced-query-saved-views.spec.ts',
  'advanced-query-sort.spec.ts',
  'agenda-advanced.spec.ts',
  'agenda-filter-builder.spec.ts',
  'agenda-projected-repeat.spec.ts',
  'agenda-sort-group.spec.ts',
  'agent-access.spec.ts',
  'app-health.spec.ts',
  'at-tag-prose-6530.spec.ts',
  'attachment-link-6032.spec.ts',
  'attachment-only-block-survives-blur.spec.ts',
  'attachment-outlives-trash.spec.ts',
  'attachment-paste-roundtrip.spec.ts',
  'attachments.spec.ts',
  'backend-error-language.spec.ts',
  'batch-toolbar-actions.spec.ts',
  'block-duplicate.spec.ts',
  'block-history-sheet.spec.ts',
  'block-keyboard-move.spec.ts',
  'block-line-break.spec.ts',
  'block-linked-references.spec.ts',
  'block-paste-outline.spec.ts',
  'block-ref-count.spec.ts',
  'block-ref-peek-keyboard.spec.ts',
  'block-ref-peek.spec.ts',
  'block-ref-picker.spec.ts',
  'block-reorder-persist.spec.ts',
  'block-undo-chains-page-undo.spec.ts',
  'bookmarked-pages.spec.ts',
  'breadcrumb-navigation.spec.ts',
  'canvas-connect.spec.ts',
  'canvas-connector-style.spec.ts',
  'canvas-create.spec.ts',
  'canvas-edit.spec.ts',
  'canvas-keyboard.spec.ts',
  'canvas-launch.spec.ts',
  'canvas-move.spec.ts',
  'canvas-open-at-card.spec.ts',
  'canvas-quick-create.spec.ts',
  'canvas-resize.spec.ts',
  'canvas-style.spec.ts',
  'capture-deep-link.spec.ts',
  'checkbox-typing.spec.ts',
  'command-keeps-peer-edit.spec.ts',
  'copy-blocks.spec.ts',
  'date-chip-editing.spec.ts',
  'deep-link.spec.ts',
  'delete-page-tabs.spec.ts',
  'draft-autosave.spec.ts',
  'drag-task-dates.spec.ts',
  'due-date-agenda.spec.ts',
  'edited-filter.spec.ts',
  'editor-lifecycle.spec.ts',
  'embed-edit-in-place.spec.ts',
  'embed-render-states.spec.ts',
  'embed-task-tick.spec.ts',
  'embed-typing.spec.ts',
  'emoji-in-titles-and-tags.spec.ts',
  'enter-delete-new-user.spec.ts',
  'enter-during-pull.spec.ts',
  'escape-keeps-text.spec.ts',
  'escape-right-after-enter-cleans-blank.spec.ts',
  'example-page.spec.ts',
  'features-coverage.spec.ts',
  'font-size-scaling.spec.ts',
  'graph-happy-paths.spec.ts',
  'graph-restore.spec.ts',
  'graph-view.spec.ts',
  'hash-tag-typing.spec.ts',
  'header-search-button.spec.ts',
  'heading-folds-drag.spec.ts',
  'heading-folds-selection.spec.ts',
  'history-advanced.spec.ts',
  'history-keyboard-controls.spec.ts',
  'history-keyboard.spec.ts',
  'history-page-scope.spec.ts',
  'history-purge.spec.ts',
  'history-revert.spec.ts',
  'import-export.spec.ts',
  'import-formats.spec.ts',
  'in-page-replace.spec.ts',
  'inline-image-1434.spec.ts',
  'inner-links.spec.ts',
  'insert-emoji.spec.ts',
  'journal-add-block-reuses-empty.spec.ts',
  'journal-delete-page.spec.ts',
  'journal-month-words.spec.ts',
  'journal-monthly.spec.ts',
  'journal-page-mode.spec.ts',
  'journal-panels.spec.ts',
  'journal-title-format.spec.ts',
  'journal-undo.spec.ts',
  'journal-week-empty-day-add-block.spec.ts',
  'journal-week-tasks.spec.ts',
  'keyboard-chords-page.spec.ts',
  'kind-change-undo.spec.ts',
  'link-chip-lifecycle.spec.ts',
  'link-it-linked-refs.spec.ts',
  'link-labels.spec.ts',
  'linked-references-revisit.spec.ts',
  'list-marker-only-lists.spec.ts',
  'list-style-keyboard.spec.ts',
  'mcp-agents.spec.ts',
  'meeting-attachments.spec.ts',
  'mirror-adopt.spec.ts',
  'mirror-inbound.spec.ts',
  'mirror-new-file.spec.ts',
  'mirror-read-back.spec.ts',
  'mirror-settings.spec.ts',
  'mirror-spaces.spec.ts',
  'mirror-structure.spec.ts',
  'move-to-page-kept.spec.ts',
  'navigation-history.spec.ts',
  'nested-tags.spec.ts',
  'new-page-dialog.spec.ts',
  'new-page-from-template.spec.ts',
  'outgoing-links.spec.ts',
  'page-alias-add.spec.ts',
  'page-icon.spec.ts',
  'page-kebab.spec.ts',
  'page-link-create.spec.ts',
  'page-link-prefetch.spec.ts',
  'page-mode-batch-writes.spec.ts',
  'page-mode-block-menu.spec.ts',
  'page-mode-durability.spec.ts',
  'page-mode-gutter.spec.ts',
  'page-mode-input.spec.ts',
  'page-mode-keys.spec.ts',
  'page-mode-markdown-switch.spec.ts',
  'page-mode-paste-html-list.spec.ts',
  'page-mode-paste-names-6033.spec.ts',
  'page-mode-paste.spec.ts',
  'page-mode-slash.spec.ts',
  'page-mode-text.spec.ts',
  'page-mode-toolbar.spec.ts',
  'page-mode.spec.ts',
  'page-source-edit.spec.ts',
  'pages-batch-actions.spec.ts',
  'pages-browser-happy-paths.spec.ts',
  'pages-filter-facets.spec.ts',
  'pages-header-routes.spec.ts',
  'pages-list-local-write.spec.ts',
  'pages-reopen.spec.ts',
  'pages-view.spec.ts',
  'palette-link-insert.spec.ts',
  'palette-switch.spec.ts',
  'paste-lands.spec.ts',
  'paste-one-line-names-6033.spec.ts',
  'paste-spliced-5160.spec.ts',
  'pdf-annotation-1452.spec.ts',
  'pdf-highlight-blocks-6629.spec.ts',
  'perf.spec.ts',
  'phone-filters.spec.ts',
  'phone-views.spec.ts',
  'picker-happy-paths.spec.ts',
  'properties-system.spec.ts',
  'properties-table-and-refusals.spec.ts',
  'property-change-refresh.spec.ts',
  'property-datetime.spec.ts',
  'property-def-undo.spec.ts',
  'property-description.spec.ts',
  'property-key-rename.spec.ts',
  'property-list-drawer.spec.ts',
  'property-picker.spec.ts',
  'property-ref-boolean-chips.spec.ts',
  'property-type-change.spec.ts',
  'property-types-happy-paths.spec.ts',
  'property-unfit-marks.spec.ts',
  'property-unfit-values.spec.ts',
  'query-block-text.spec.ts',
  'query-blocks.spec.ts',
  'query-hint.spec.ts',
  'query-table-cell-edit.spec.ts',
  'query-table-columns.spec.ts',
  'query-table-list-filter.spec.ts',
  'query-related-blocks.spec.ts',
  'query-typed-conditions.spec.ts',
  'references-add-filter-click.spec.ts',
  'references-filters.spec.ts',
  'references-sort.spec.ts',
  'reload-keeps-editor.spec.ts',
  'rename-invalidation.spec.ts',
  'rename-nested.spec.ts',
  'search-filter-chips.spec.ts',
  'search-filters.spec.ts',
  'search-happy-paths.spec.ts',
  'search-help.spec.ts',
  'search-history.spec.ts',
  'search-nested-result.spec.ts',
  'search-recent-click.spec.ts',
  'search-replace.spec.ts',
  'search-results.spec.ts',
  'search-sheet-mobile.spec.ts',
  'search-shown-text-6277.spec.ts',
  'search-toggles.spec.ts',
  'search-view-mobile.spec.ts',
  'select-blocks.spec.ts',
  'side-pane.spec.ts',
  'slash-command-properties.spec.ts',
  'slash-commands-happy-paths.spec.ts',
  'smoke.spec.ts',
  'space-move-property-loss.spec.ts',
  'spaces-coverage.spec.ts',
  'spaces-happy-paths.spec.ts',
  'spaces-management.spec.ts',
  'spaces-move-and-title.spec.ts',
  'suggestion-keyboard.spec.ts',
  'suggestion-popup-stability.spec.ts',
  'sync-refresh.spec.ts',
  'table-cell-link-backlink.spec.ts',
  'tag-chip-color.spec.ts',
  'tag-defaults.spec.ts',
  'tag-references.spec.ts',
  'tag-management.spec.ts',
  'tag-name-whitespace.spec.ts',
  'tag-page-notes.spec.ts',
  'tag-page-table.spec.ts',
  'tag-page-tagged-items.spec.ts',
  'tag-suggested-properties.spec.ts',
  'tags-and-links-happy-paths.spec.ts',
  'tags-lifecycle.spec.ts',
  'task-checkbox-rows.spec.ts',
  'task-list-kind.spec.ts',
  'task-repeat-cancel.spec.ts',
  'task-repeat-lines.spec.ts',
  'task-repeat-needs-date.spec.ts',
  'task-repeat-toggle-race.spec.ts',
  'task-rows-undo.spec.ts',
  'template-keeps-fields-6530.spec.ts',
  'templates-view.spec.ts',
  'templates.spec.ts',
  'tooltip-pointer-events.spec.ts',
  'trash-badge.spec.ts',
  'trash-bulk.spec.ts',
  'trash-deleted-time.spec.ts',
  'trash-page-cascade.spec.ts',
  'trashed-page-recents.spec.ts',
  'typed-anchor-links-6033.spec.ts',
  'typed-metadata-one-leave.spec.ts',
  'typed-tag-suggestions.spec.ts',
  'typing-popups-stay-still.spec.ts',
  'unanswered-save-peer-edit.spec.ts',
  'undo-from-message.spec.ts',
  'undo-keeps-words.spec.ts',
  'undo-last-thing.spec.ts',
  'undo-redo-blocks.spec.ts',
  'unlinked-references.spec.ts',
  'unsaved-text-kept.spec.ts',
  'voice-typing.spec.ts',
  'week-cross-day-clipboard.spec.ts',
  'week-tasks-after-write.spec.ts',
]

// A listed spec named in a mock run would answer "No tests found", or pass on its
// `@mock-only` tests alone, with nothing said about the rest. A caller that passes
// `--pass-with-no-tests` (e2e-related.sh) knows, and runs the bridge itself.
const unrun = REAL_BACKEND_SPECS.filter((spec) =>
  process.argv.some((arg) => arg.split(/[/:]/).includes(spec)),
)
if (
  !REAL_BACKEND &&
  !process.env['CI'] &&
  !process.argv.includes('--pass-with-no-tests') &&
  unrun.length > 0
) {
  const specs = unrun.map((spec) => `e2e/${spec}`).join(' ')
  console.warn(
    `The mock runs only the @mock-only tests of: ${specs}\nRun them on the real commands: just e2e-bridge ${specs}\n`,
  )
}

const LISTED = REAL_BACKEND_SPECS.map((spec) => `**/${spec}`)
const browser = {
  ...devices['Desktop Chrome'],
  launchOptions: {
    // Without it a page on a busy runner can stop drawing for good (#7697): when
    // Chromium's best-effort raster job finishes the tile a frame waits for and
    // yields its thread at once, it wakes nobody to show the frame
    // (`CategorizedWorkerPoolJob::Run`). A press then waits for "stable" and a
    // screenshot times out. The switch keeps that job from running.
    args: ['--disable-best-effort-tasks'],
    ...(useCloudChromium ? { executablePath: CLOUD_CHROMIUM } : {}),
  },
}

export default defineConfig({
  testDir: './e2e',
  // For its `@/` alias: `e2e/bridge.ts` imports the mock's seed from `src/`.
  tsconfig: './tsconfig.e2e.json',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  // No retries, in CI or locally: a retry turns a flake into a green run and
  // hides it, so a flaky test must fail and get fixed.
  retries: 0,
  // #1458: hard per-test ceiling. A single test taking a full minute is
  // already pathological; 60s fails it fast instead of letting it drift toward
  // the job cap, and is generous enough for the heaviest legitimate spec.
  timeout: 60_000,
  // #1458: global ceiling BELOW the CI job cap (`_validate.yml` playwright
  // `timeout-minutes`). At the ceiling Playwright aborts itself and still runs
  // the reporter, so the per-shard report uploads BEFORE the runner kills the
  // job — making any future cascade diagnosable instead of self-obscuring.
  // Sized for one shard under CI=1 plus the `webServer` build, with a wide
  // margin: `_validate.yml`'s `playwright` job deals three shards by measured
  // time (`scripts/playwright-shard.mjs`), and the bridge lanes cut theirs by
  // count (`--shard`). Unbounded locally.
  globalTimeout: process.env['CI'] ? 25 * 60_000 : 0,
  // File-level parallelism via `fullyParallel: true`, with
  // per-suite `test.describe.configure({ mode: 'serial' })` annotations on
  // the specs whose tests share global state (op-log, pairing mock, kebab
  // popover chains). The workers cap below is per-shard — the CI sharding
  // lives in `.github/workflows/_validate.yml`'s playwright job, so the
  // effective parallelism in CI is `shards × workers`. A CI runner has four
  // cores and one test keeps more than one busy (the renderer and its raster
  // threads), so three workers fill them and a fourth mostly adds contention.
  //
  // Locally there is no sharding, so `'50%'` on a 16-core box spawned 8
  // browser contexts against ONE server, and the contention made
  // popover/suggestion mounts miss their visibility deadline (~50% flake on
  // the heaviest specs). Cap local parallelism at 4 to keep the server
  // responsive; the suite stays comfortably parallel without thrashing.
  // (#1458: the server is now a static `vite preview` build, not dev+HMR.)
  workers: process.env['CI'] ? 3 : 4,
  // CI: one dot per test, full error and stack for each failure, plus GitHub
  // annotations. `list` printed one line per passing test (hundreds per shard).
  reporter: process.env['CI'] ? [['dot'], ['github']] : 'list',
  expect: {
    // Overlay mounts (popover/dialog/suggestion portals) can take a beat to
    // appear under parallel-context load; 8s occasionally clipped them. 15s
    // absorbs the jitter without hiding real hangs, and stays under the 60s
    // per-test ceiling so a genuinely stuck `expect` still fails fast (#1458).
    timeout: 15000,
  },
  use: {
    baseURL: ORIGIN,
    // A copy writes the browser's clipboard, which a pressed Ctrl+V reads; Chromium refuses it unasked.
    permissions: ['clipboard-read', 'clipboard-write'],
    // CI keeps a failed test's trace and final screenshot in `test-results/`,
    // which `_validate.yml` uploads on failure: with no retries a flake gets one
    // run, and that run is the only evidence. A passing test's trace is
    // discarded. No screencast frames, the costly part of a trace; the DOM
    // snapshots per action show what was on the page. Off locally.
    trace: process.env['CI']
      ? { mode: 'retain-on-failure', screenshots: false, snapshots: true, sources: true }
      : 'off',
    screenshot: process.env['CI'] ? 'only-on-failure' : 'off',
    // #1458: fail-fast navigation/action bounds. Against the static `vite
    // preview` build (no on-the-fly HMR transform), a `page.goto` resolves in
    // well under a second, so a 30s navigation bound only ever fires on a
    // genuinely wedged server — turning the old silent multi-minute hang into a
    // fast, attributable failure. 15s on individual actions mirrors the overlay
    // `expect.timeout` so a stuck click/fill surfaces quickly rather than
    // burning the whole per-test budget.
    navigationTimeout: 30_000,
    actionTimeout: 15_000,
    // Dismiss welcome modal by marking onboarding as done before app loads
    storageState: {
      cookies: [],
      origins: [
        {
          origin: ORIGIN,
          localStorage: [
            { name: 'agaric-onboarding-done', value: 'true' },
            // #1422: pre-dismiss the first-run mobile gesture coach-mark so its
            // overlay doesn't intercept taps in the mobile-viewport e2e specs.
            { name: 'agaric-gesture-coachmark-seen', value: 'true' },
          ],
        },
      ],
    },
  },
  projects: REAL_BACKEND
    ? [{ name: 'real-backend', testMatch: LISTED, grepInvert: /@mock-only/, use: browser }]
    : [
        { name: 'chromium', testIgnore: LISTED, grepInvert: /@real-only/, use: browser },
        { name: 'mock-only', testMatch: LISTED, grep: /@mock-only/, use: browser },
      ],
  webServer: {
    // #1458 ROOT-CAUSE FIX: serve a static *production* build via `vite
    // preview` instead of `npm run dev` (vite dev + HMR). The dev server
    // compiled/transformed modules on demand and ran HMR; under the load of a
    // sharded CI run it stalled (transform-under-load or an outright crash),
    // every test on that shard failed navigation until the shard ran to the
    // job cap — with the failing shard VARYING run-to-run (the signature of
    // infra/dev-server flake, not a bad spec). A pre-built static bundle has
    // no on-the-fly compilation, so there is nothing to stall.
    //
    // The build runs with `VITE_E2E=1`, which keeps the tauri IPC mock in
    // the bundle (main.tsx gates the mock on `import.meta.env.VITE_E2E`); the
    // suite depends on that mock, and a plain prod build would tree-shake it
    // out. `preview:e2e` serves `dist/` with `--strictPort` so the
    // baseURL/storageState origin stay unchanged; the trailing `--port` is
    // `PW_PORT`. The build skips `tsc -b` (`build:e2e` has it): the lint job's
    // `tsc` hook already type-checks `e2e/` on every frontend change. `npx`
    // finds vite where `node_modules/.bin` is not on PATH: a bare
    // `playwright test`, or an editor's test runner.
    command: `VITE_E2E=1 npx vite build && npm run preview:e2e -- --port ${PORT}`,
    url: ORIGIN,
    // #1458: bound server readiness. The build (~30-60s) + preview boot must
    // finish well within this; 180s absorbs a cold CI build + a slow mirror
    // without letting a wedged build hang the run indefinitely.
    timeout: 180_000,
    // A server already on the port fails the run unless `PW_REUSE=1`: reusing
    // it silently tested whatever bundle it was serving (a stale build, another
    // worktree's).
    reuseExistingServer: process.env['PW_REUSE'] === '1',
  },
})
