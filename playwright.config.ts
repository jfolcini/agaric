import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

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
// A spec joins them with a `// @real-backend` line of its own, once it passes
// there; `_validate.yml`'s `bridge-specs` job runs it on a PR whose diff
// reaches it. Unset, the run is the mock's: the `chromium` project skips these
// specs and `mock-only` runs their `@mock-only` tests.
const REAL_BACKEND = process.env['AGARIC_E2E_BRIDGE'] !== undefined
const E2E = path.join(import.meta.dirname, 'e2e')
const REAL_BACKEND_SPECS = readdirSync(E2E).filter(
  (file) =>
    file.endsWith('.spec.ts') &&
    /^\/\/ @real-backend$/m.test(readFileSync(path.join(E2E, file), 'utf8')),
)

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
    // The app draws its scrollbars in their own room, which the layout counts on.
    ignoreDefaultArgs: ['--hide-scrollbars'],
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
