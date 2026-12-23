# Session 5071 — stalled test runs

Two stalls turned CI red with no test wrong: the browser stopped drawing in a phone test (#7697), and a vitest shard hung into its job cap (#7690). The first has its cause and a fix. The second has neither, only a way to tell next time.

## The browser that stopped drawing

- Both CI traces and five local stalls look the same: the page's scripts run, `requestAnimationFrame` never fires, a screenshot times out. A Chromium trace taken in a stall says "Not activating because pending tree not ready" on every frame, and every raster thread sleeps. The frame waits for a tile that nobody is drawing.
- The cause is a lost wake-up in Chromium, `CategorizedWorkerPoolJob::Run` in `cc/raster/categorized_worker_pool.cc`. The best-effort raster job finishes the tile that lets a foreground task run. It tells the foreground job only on its next turn of the loop, and leaves the loop first when the thread pool wants its thread back. It needs a busy thread pool, so it shows on a loaded runner.
- `--disable-best-effort-tasks` in `playwright.config.ts` and `e2e/ui-review/playwright.config.ts` keeps that job from running. A tile a frame needs is drawn by the foreground job.
- Not the cause: Playwright 1.66, merged the day before (#7545). Chromium 159 has the same file and stops as often. Nor #7682 or #7685: a page with none of the app's code stops too. Why it was first seen that day is not known.
- Others met it first: zoonk/zoonk#3991 has a report ready for Chromium and says none is filed. The switch goes when a Chromium that fixes it is pinned.

Measured on four cores, with CI's build of Chromium (160.0.8195.19):

| Page | Without the switch | With it |
|---|---|---|
| slow tiles, scrolling, `WebAssembly.compile` beside it, 6 browsers | 17 of 19 stopped | 0 of 37 |
| the same in one file, the script on #7697, a separate run | 11 of 19 | 0 of 36 |
| that script, run by the reviewer on Chromium 159 | 8 of 62 | 0 of 72 |
| the same, 3 browsers | 2 of 16 | 0 of 17 |
| the same, 3 browsers, Chromium 159 | 2 of 16 | not run |
| the app: load, open the drawer, press Pages, 8 to 10 browsers | 2 of 1,090, and 3 more in a run cut short | 0 of 721 |

The app's row is too rare to prove anything alone; the slow page is the proof. A stopped page used about 1% of a core, so it was stuck, not slow. No spec holds this: it needs minutes of full load, and it would test Chromium.

## The vitest shard

- Still one sighting, in 694 finished shard runs since 17 December. Not reproduced, no matching report found for vitest 5.1.
- A worker that cannot start is an error after 60 s, so these had started. One stuck loading its environment gives no error: shown with an environment that never finishes, silent for 80 s.
- `scripts/vitest-stall-reporter.mjs` prints, 10 minutes into a run, the open files, whether each is importing or running its tests, and the processes from `ps`. No open files beside live workers means they are stuck in their environment. If a capped run prints nothing, vitest's main process was the one blocked. The slowest healthy shard job of those 694 took 7.3 minutes.
- Tried and dropped: Node's `--report-on-signal`. A worker in a busy loop writes no report, and a waiting one lists handles without names.

Reds, `just falsify scripts/vitest-stall-reporter.mjs`: a finished file kept, the state after collecting left at importing, 5 minutes for 10. Each failed its own assertion, for the author and for the reviewer, in `src/__tests__/vitest-stall-reporter.test.ts`. Shown on a real run with a file that spins, one that waits and one stuck in an import: all three named.

## Also

`e2e/AGENTS.md` said that only the mock's seed can backdate op-log rows; `Bridge.backdate` does it on the real backend.

## Review

Four small findings, all fixed: the UI review's own browser config lacked the switch; the reporter's `ps` call worked on Linux only; a worker stuck in its environment left an unexplained empty list; the table did not say that the script on #7697 was a separate run.
