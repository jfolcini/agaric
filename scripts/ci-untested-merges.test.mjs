import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  UNTESTED_MERGE_CAP,
  earlierRuns,
  startedTesting,
  untestedMerges,
} from './ci-untested-merges.mjs'

/** @type {(name: string, status: string, conclusion?: string | null) => { name: string, status: string, conclusion: string | null }} */
const job = (name, status, conclusion = null) => ({ name, status, conclusion })
const debounced = [job('untested', 'completed', 'success'), job('debounce', 'completed', 'success')]
const inDebounce = [job('untested', 'completed', 'success'), job('debounce', 'waiting')]
const testing = [...debounced, job('validate / lint', 'in_progress')]

void test('a run has started testing once a job of its validate call has run', () => {
  assert.equal(startedTesting(testing), true)
  assert.equal(startedTesting([...debounced, job('validate / lint', 'completed', 'failure')]), true)
  assert.equal(startedTesting([...debounced, job('validate / lint', 'completed', 'success')]), true)
})

void test('a run in its debounce, waiting its turn, or cut off before validate has not', () => {
  assert.equal(startedTesting(inDebounce), false)
  assert.equal(startedTesting(debounced), false)
  assert.equal(startedTesting([...debounced, job('validate / lint', 'queued')]), false)
  assert.equal(
    startedTesting([...debounced, job('validate / docs-lint', 'completed', 'skipped')]),
    false,
  )
  assert.equal(
    startedTesting([...debounced, job('validate / lint', 'completed', 'cancelled')]),
    false,
  )
  assert.equal(startedTesting([job('debounce', 'completed', 'cancelled')]), false)
})

void test('earlier runs are the older ones, newest first', () => {
  const runs = [
    { id: 11, run_number: 101 },
    { id: 14, run_number: 104 },
    { id: 12, run_number: 102 },
    { id: 13, run_number: 103 },
  ]
  assert.deepEqual(
    earlierRuns(runs, 103).map((r) => r.id),
    [12, 11],
  )
})

/** `jobsOf` over a fixed table, recording which runs were asked for. */
function jobsTable(table) {
  const asked = []
  const jobsOf = (id) => {
    asked.push(id)
    return Promise.resolve(table[id])
  }
  return { asked, jobsOf }
}

void test("this run's merge is untested; the count stops at the last run that started testing", async () => {
  const { asked, jobsOf } = jobsTable({ 3: inDebounce, 2: debounced, 1: testing, 0: inDebounce })
  const runs = [{ id: 3 }, { id: 2 }, { id: 1 }, { id: 0 }]
  assert.equal(await untestedMerges({ earlierRuns: runs, jobsOf }), 3)
  assert.deepEqual(asked, [3, 2, 1])
  assert.equal(await untestedMerges({ earlierRuns: [], jobsOf }), 1)
  assert.equal(await untestedMerges({ earlierRuns: [{ id: 1 }], jobsOf }), 1)
})

void test('the count stops at the cap without reading older runs', async () => {
  const table = Object.fromEntries([...Array(10).keys()].map((id) => [id, inDebounce]))
  const { asked, jobsOf } = jobsTable(table)
  const runs = [...Array(10).keys()].map((id) => ({ id }))
  assert.equal(UNTESTED_MERGE_CAP, 5)
  assert.equal(await untestedMerges({ earlierRuns: runs, jobsOf }), UNTESTED_MERGE_CAP)
  assert.deepEqual(asked, [0, 1, 2, 3])
  assert.equal(await untestedMerges({ earlierRuns: runs.slice(0, 3), jobsOf }), 4)
})
