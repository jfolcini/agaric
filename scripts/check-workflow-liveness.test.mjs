import assert from 'node:assert/strict'
import test from 'node:test'

import {
  assertWatchedSetMatchesDisk,
  buildResults,
  classifyWorkflow,
  newestCompletedRunId,
  WATCHED,
} from './check-workflow-liveness.mjs'

const NOW = Date.parse('2026-09-11T10:00:00Z')

// `gh run list --json databaseId,status,conclusion,createdAt,url` rows;
// `orderedRuns` sorts by `createdAt` newest-first regardless of input order.
/** @param {string | null} [conclusion] */
function run(databaseId, minutesAgo, status, conclusion = null) {
  return {
    databaseId,
    status,
    conclusion,
    createdAt: new Date(NOW - minutesAgo * 60_000).toISOString(),
    url: `https://example.test/runs/${databaseId}`,
  }
}
const lane = { nowMs: NOW, workflow: 'ci.yml', maxAgeHours: 0, event: 'push' }

// #3388 — a queued `main` run cancelled by the next merge's run is GitHub's
// concurrency rule, not a red merge. The tick that filed #3388's ci.yml row
// saw exactly this shape: the next merge's run queued, the cancelled one it
// superseded, an older run still in progress, and the last real verdict
// behind them all.
void test('a superseded cancelled run is skipped in favour of the last real verdict', () => {
  const runs = [
    run(4, 1, 'in_progress'),
    run(3, 9, 'completed', 'cancelled'),
    run(2, 30, 'in_progress'),
    run(1, 38, 'completed', 'success'),
  ]
  assert.equal(classifyWorkflow({ ...lane, runs }), 'success')
  assert.equal(newestCompletedRunId({ runs, workflow: 'ci.yml' }), 1)
})

void test('skipping a superseded cancelled run still surfaces an older real failure', () => {
  const runs = [
    run(4, 1, 'in_progress'),
    run(3, 9, 'completed', 'cancelled'),
    run(1, 38, 'completed', 'failure'),
  ]
  assert.match(
    classifyWorkflow({ ...lane, runs }),
    /^failure \(newest completed push run concluded `failure`\)/,
  )
  assert.equal(newestCompletedRunId({ runs, workflow: 'ci.yml' }), 1)
})

void test('a superseded cancelled run with nothing else completed waits for the newer run', () => {
  const runs = [run(3, 1, 'in_progress'), run(2, 5, 'completed', 'cancelled')]
  assert.match(classifyWorkflow({ ...lane, runs }), /^no-completed-run /)
  assert.equal(newestCompletedRunId({ runs, workflow: 'ci.yml' }), null)
})

void test('the newest run being cancelled with nothing after it is still a failure', () => {
  const runs = [run(2, 5, 'completed', 'cancelled'), run(1, 60, 'completed', 'success')]
  assert.match(classifyWorkflow({ ...lane, runs }), /concluded `cancelled`/)
  assert.equal(newestCompletedRunId({ runs, workflow: 'ci.yml' }), 2)
})

void test('two superseded cancelled runs are both skipped', () => {
  const runs = [
    run(4, 1, 'in_progress'),
    run(3, 2, 'completed', 'cancelled'),
    run(2, 30, 'completed', 'cancelled'),
    run(1, 45, 'completed', 'success'),
  ]
  assert.equal(classifyWorkflow({ ...lane, runs }), 'success')
  assert.equal(newestCompletedRunId({ runs, workflow: 'ci.yml' }), 1)
})

// The Microsoft Store submission failed for seven releases in a row and nobody
// was told. A Release run that fails leaves a `skipped` run of each store
// workflow behind, so a store failure is rarely the newest run.
const STORES = ['publish-msstore.yml', 'publish-play.yml', 'publish-snap.yml']

/** The one store entry's row in the watchdog's report. */
function storeRow(runs) {
  const watched = WATCHED.filter((w) => w.workflow === 'publish-msstore.yml')
  const runsByWorkflow = { 'publish-msstore.yml': runs }
  return buildResults({ runsByWorkflow, nowMs: NOW, excludeRunId: undefined, watched })[
    'publish-msstore.yml'
  ]
}

void test('the three store workflows are watched, and WATCHED matches the workflows on disk', () => {
  const stores = WATCHED.filter((w) => w.event === 'workflow_run').map((w) => w.workflow)
  assert.deepEqual(stores.toSorted(), STORES)
  assertWatchedSetMatchesDisk()
})

void test('a store failure behind skipped runs is reported, with its own run id', () => {
  const row = storeRow([
    run(3, 10, 'completed', 'skipped'),
    run(2, 60, 'completed', 'skipped'),
    run(1, 6000, 'completed', 'failure'),
  ])
  assert.match(row.result, /^failure \(newest completed workflow_run run concluded `failure`\)/)
  assert.equal(row.runId, 1)
})

void test('a store success behind skipped runs is healthy, however old', () => {
  const row = storeRow([
    run(3, 10, 'completed', 'skipped'),
    run(1, 90 * 24 * 60, 'completed', 'success'),
  ])
  assert.equal(row.result, 'success')
  assert.equal(row.runId, 1)
})

void test('a skipped run on any other lane is still a failure', () => {
  const runs = [run(2, 5, 'completed', 'skipped'), run(1, 60, 'completed', 'success')]
  assert.match(classifyWorkflow({ ...lane, runs }), /concluded `skipped`/)
})
