import assert from 'node:assert/strict'
import test from 'node:test'

import {
  assertWatchedSetMatchesDisk,
  buildResults,
  classifyStoreOffer,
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

// The Store listed 1.0.12 for a day while offering it to no Windows PC: the
// catalogue's answer of 2026-12-24, cut down to the fields the check reads.
const OUR_STORE_ANSWER = {
  Products: [
    {
      DisplaySkuAvailabilities: [
        {
          Sku: {
            SkuId: '0010',
            Properties: {
              Packages: [{ PackageFullName: 'Agaric.Agaric_1.0.12.0_x64__qsha7tqmwcdy4' }],
            },
          },
          Availabilities: [
            {
              Actions: ['Details', 'Fulfill', 'Purchase', 'Browse', 'Curate', 'Redeem'],
              Conditions: {
                ClientConditions: { AllowedPlatforms: [{ PlatformName: 'Windows.8828080' }] },
              },
            },
            {
              Actions: ['License', 'Details'],
              Conditions: {
                ClientConditions: { AllowedPlatforms: [{ PlatformName: 'Windows.Desktop' }] },
              },
            },
          ],
        },
      ],
    },
  ],
}

/** The same answer with the desktop in the availability a purchase uses. */
function offeredAnswer() {
  const answer = structuredClone(OUR_STORE_ANSWER)
  const purchase = answer.Products[0]?.DisplaySkuAvailabilities[0]?.Availabilities[0]
  purchase?.Conditions.ClientConditions.AllowedPlatforms.push({ PlatformName: 'Windows.Desktop' })
  return answer
}

/** @param {string} tag @param {number} daysAgo */
function release(tag, daysAgo) {
  return {
    tag_name: tag,
    draft: false,
    prerelease: false,
    published_at: new Date(NOW - daysAgo * 24 * 3600_000).toISOString(),
  }
}

void test('a Store product no Windows PC can install is reported', () => {
  const result = classifyStoreOffer({
    catalog: OUR_STORE_ANSWER,
    releases: [release('1.0.12', 6)],
    nowMs: NOW,
  })
  assert.match(result, /^not-offered \(.*`Windows\.Desktop`.*docs\/BUILD\.md § Microsoft Store/)
})

void test('a Store product offered to Windows PCs at the newest release is healthy', () => {
  const releases = [release('1.0.12', 6), release('1.0.9', 20)]
  assert.equal(classifyStoreOffer({ catalog: offeredAnswer(), releases, nowMs: NOW }), 'success')
})

void test('a release has five days to reach the Store, however many follow it', () => {
  /** @param {ReturnType<typeof release>[]} releases */
  const classify = (releases) =>
    classifyStoreOffer({ catalog: offeredAnswer(), releases, nowMs: NOW })
  assert.equal(classify([release('1.0.13', 4.9), release('1.0.12', 9)]), 'success')
  assert.match(
    classify([release('1.0.14', 1), release('1.0.13', 5.1), release('1.0.12', 9)]),
    /^outdated \(.*1\.0\.12\.0.*1\.0\.13\.0.*docs\/BUILD\.md § Microsoft Store/,
  )
  assert.equal(
    classify([{ ...release('1.0.13', 9), draft: true }, release('1.0.12', 9)]),
    'success',
  )
})

void test('an answer the check cannot read is reported, never healthy', () => {
  const releases = [release('1.0.12', 6)]
  const noPackage = offeredAnswer()
  const properties = noPackage.Products[0]?.DisplaySkuAvailabilities[0]?.Sku.Properties
  if (properties) properties.Packages = []
  for (const catalog of [undefined, {}, { Products: [] }, noPackage]) {
    assert.match(classifyStoreOffer({ catalog, releases, nowMs: NOW }), /^unreadable \(/)
  }
  const catalog = offeredAnswer()
  assert.match(classifyStoreOffer({ catalog, releases: [], nowMs: NOW }), /^unreadable \(/)
  assert.match(
    classifyStoreOffer({ catalog, releases: [release('nightly', 6)], nowMs: NOW }),
    /^unreadable \(/,
  )
})
