#!/usr/bin/env node
// How many merges to `main` no `ci.yml` run has started testing, this run's own
// included, and whether that reached the cap past which the run skips its
// debounce (`ci.yml`'s `untested` job). Without the cap, merges landing less
// than the debounce apart would keep cancelling each other's runs and leave
// `main` untested.
//
//   node scripts/ci-untested-merges.mjs   # in a ci.yml run on main; writes capped=true|false
//
// One merge is one push run. A run has started testing once its `validate`
// call holds the test queue; a run cancelled in its debounce, or replaced while
// it waited for the queue, has not. An API error counts as capped: the
// run then tests at once rather than waiting.

import { execFile } from 'node:child_process'
import { appendFileSync, realpathSync } from 'node:fs'
import { promisify } from 'node:util'

import { errorMessage } from './lib/error-message.mjs'

export const UNTESTED_MERGE_CAP = 5

const run = promisify(execFile)

/**
 * A `validate / …` job exists once the run holds the test queue, so one still
 * queued for a runner counts.
 *
 * @param {{ name: string, status: string, conclusion: string | null }[]} jobs
 */
export function startedTesting(jobs) {
  return jobs.some(
    (j) =>
      j.name.startsWith('validate / ') &&
      !(j.status === 'completed' && (j.conclusion === 'skipped' || j.conclusion === 'cancelled')),
  )
}

/** The runs before `runNumber`, newest first. */
export function earlierRuns(runs, runNumber) {
  return runs
    .filter((r) => r.run_number < runNumber)
    .toSorted((a, b) => b.run_number - a.run_number)
}

/**
 * One for this run, plus one per earlier run (newest first) until one that
 * started testing; stops at `cap` without reading older runs.
 */
export async function untestedMerges({ earlierRuns: runs, jobsOf, cap = UNTESTED_MERGE_CAP }) {
  let count = 1
  for (const r of runs) {
    if (count >= cap || startedTesting(await jobsOf(r.id))) break
    count += 1
  }
  return count
}

async function ghJson(path, jq) {
  const { stdout } = await run('gh', ['api', path, '--jq', jq])
  return JSON.parse(stdout)
}

async function main() {
  const { GITHUB_REPOSITORY: repo, GITHUB_RUN_NUMBER, GITHUB_OUTPUT } = process.env
  let capped = true
  try {
    const runs = await ghJson(
      `repos/${repo}/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=20`,
      '[.workflow_runs[] | {id, run_number}]',
    )
    const count = await untestedMerges({
      earlierRuns: earlierRuns(runs, Number(GITHUB_RUN_NUMBER)),
      jobsOf: (id) =>
        ghJson(
          `repos/${repo}/actions/runs/${id}/jobs?per_page=100`,
          '[.jobs[] | {name, status, conclusion}]',
        ),
    })
    capped = count >= UNTESTED_MERGE_CAP
    console.log(`${count} untested merge(s) on main, cap ${UNTESTED_MERGE_CAP}: capped=${capped}`)
  } catch (err) {
    console.log(`::warning::could not count untested merges, testing now: ${errorMessage(err)}`)
  }
  appendFileSync(GITHUB_OUTPUT ?? '/dev/stdout', `capped=${capped}\n`)
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) {
  await main()
}
