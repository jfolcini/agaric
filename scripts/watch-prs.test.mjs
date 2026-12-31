import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

// Drives scripts/watch-prs.sh for one PR, as its owner runs it, against `gh api` responses that
// hold the fields the script reads.

const SCRIPT = join(import.meta.dirname, 'watch-prs.sh')
const R = 'repos/jfolcini/agaric'
const RED_MAIN = 53020617850

const FAKE_GH = `#!/usr/bin/env bash
jq -r --arg p "$2" '.[$p]' "$ROUTES_FILE" | jq -r "$4"
`

const check = (id, name, conclusion) => ({ id, name, conclusion })

/**
 * The line the watch of PR 7 ends with.
 * @param {{ checks?: object[], annotations?: object, body?: string | null, main?: string }} github
 */
function watch({ checks = [], annotations = {}, body = null, main = 'success' }) {
  const routes = {
    [`${R}/pulls?state=open&per_page=100`]: [
      { number: 7, draft: false, head: { sha: 'abcdef0123' } },
    ],
    [`${R}/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=50`]: {
      workflow_runs: [
        { id: RED_MAIN, status: 'completed', conclusion: main, head_sha: '8b773468aa' },
      ],
    },
    [`${R}/commits/abcdef0123/check-runs?per_page=100`]: { check_runs: checks },
    [`${R}/pulls/7`]: { mergeable_state: checks.length === 0 ? 'clean' : 'blocked', body },
  }
  for (const [id, message] of Object.entries(annotations)) {
    routes[`${R}/check-runs/${id}/annotations`] = [{ message }]
  }
  const dir = mkdtempSync(join(tmpdir(), 'watch-prs-'))
  try {
    writeFileSync(join(dir, 'routes.json'), JSON.stringify(routes))
    writeFileSync(join(dir, 'gh'), FAKE_GH)
    chmodSync(join(dir, 'gh'), 0o755)
    // It sleeps a minute where it has nothing to say: that is no line, and no wait here.
    writeFileSync(join(dir, 'sleep'), '#!/usr/bin/env bash\nkill "$PPID"\n')
    chmodSync(join(dir, 'sleep'), 0o755)
    const env = {
      ...process.env,
      PATH: `${dir}:${process.env['PATH']}`,
      ROUTES_FILE: join(dir, 'routes.json'),
    }
    return spawnSync('bash', [SCRIPT, '7'], { encoding: 'utf8', env }).stdout.trim()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const STOPPED = [
  check(1, 'validate / bridge-specs (1)', 'cancelled'),
  check(2, 'validate / validate-all', 'failure'),
  check(3, 'android-build', 'cancelled'),
]

void test('a run somebody cancelled is not red', () => {
  const by = 'The run was canceled by @someone.'
  assert.equal(
    watch({ checks: STOPPED, annotations: { 1: by, 3: by } }),
    'cancelled: #7 at abcdef0: no job failed, and its checks need another run',
  )
})

void test('a job that ran into its time limit is red, and named without those it stopped', () => {
  const annotations = {
    1: 'The job has exceeded the maximum execution time of 30m0s',
    3: 'The operation was canceled.',
  }
  assert.equal(
    watch({ checks: STOPPED, annotations }),
    'red: #7 at abcdef0: validate / bridge-specs (1)',
  )
})

void test('a failed job is named, not the aggregator that repeats it', () => {
  assert.equal(
    watch({ checks: [...STOPPED, check(4, 'validate / vitest (2)', 'failure')] }),
    'red: #7 at abcdef0: validate / vitest (2)',
  )
})

void test('while main is red only the PR whose body names its run can merge', () => {
  assert.equal(watch({ main: 'failure', body: 'Another change.' }), '')
  assert.equal(
    watch({ main: 'failure', body: `Repairs run ${RED_MAIN}.` }),
    'can merge: #7 at abcdef0',
  )
  assert.equal(watch({}), 'can merge: #7 at abcdef0')
})
