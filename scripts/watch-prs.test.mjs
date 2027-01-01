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
const NEWEST_RUN = 53020617850

const FAKE_GH = `#!/usr/bin/env bash
# As gh does for an error answer: its body, with no newline, and exit status 1.
jq -e --arg p "$2" 'has($p)' "$ROUTES_FILE" >/dev/null || { printf '{"message":"Bad Gateway"}'; exit 1; }
jq -r --arg p "$2" '.[$p]' "$ROUTES_FILE" | jq -r "$4"
`

const check = (id, name, conclusion) => ({ id, name, conclusion })

/**
 * The line the watch of PR 7 ends with.
 * @param {{ checks?: object[], annotations?: object, body?: string | null, main?: string[], unread?: string }} github
 */
function watch({ checks = [], annotations = {}, body = null, main = ['success'], unread = '' }) {
  const routes = {
    [`${R}/pulls?state=open&per_page=100`]: [
      { number: 7, draft: false, head: { sha: 'abcdef0123' } },
    ],
    [`${R}/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=50`]: {
      // The newest first.
      workflow_runs: main.map((conclusion, i) => ({
        id: NEWEST_RUN - i,
        status: 'completed',
        conclusion,
        head_sha: '8b773468aa',
      })),
    },
    [`${R}/commits/abcdef0123/check-runs?per_page=100`]: { check_runs: checks },
    [`${R}/pulls/7`]: { mergeable_state: checks.length === 0 ? 'clean' : 'blocked', body },
  }
  for (const [id, message] of Object.entries(annotations)) {
    routes[`${R}/check-runs/${id}/annotations`] = [{ message }]
  }
  for (const path of Object.keys(routes)) if (unread && path.includes(unread)) delete routes[path]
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

void test('a job past its time limit is red where no aggregator repeats it', () => {
  const checks = [
    check(2, 'validate / validate-all', 'success'),
    check(3, 'android-build', 'cancelled'),
  ]
  const annotations = { 3: 'The job has exceeded the maximum execution time of 45m0s' }
  assert.equal(watch({ checks, annotations }), 'red: #7 at abcdef0: android-build')
})

void test('a failed job is named, not the aggregator that repeats it', () => {
  assert.equal(
    watch({ checks: [...STOPPED, check(4, 'validate / vitest (2)', 'failure')] }),
    'red: #7 at abcdef0: validate / vitest (2)',
  )
})

void test('a job whose annotations could not be read is not called cancelled', () => {
  assert.equal(watch({ checks: STOPPED }), '')
})

void test('while main is red only the PR whose body names a run of that red can merge', () => {
  const main = ['failure', 'cancelled', 'failure', 'success', 'failure']
  const said = (run) => watch({ main, body: `Repairs run ${run}.` })
  assert.equal(watch({ main, body: 'Another change.' }), '')
  assert.equal(said(NEWEST_RUN), 'can merge: #7 at abcdef0')
  // The one that was red when the PR opened; another has ended red since.
  assert.equal(said(NEWEST_RUN - 2), 'can merge: #7 at abcdef0')
  // A longer number that holds a red run's.
  assert.equal(said(`1${NEWEST_RUN}`), '')
  assert.equal(said(`${NEWEST_RUN}1`), '')
  // Red before main was last green.
  assert.equal(said(NEWEST_RUN - 4), '')
  assert.equal(watch({}), 'can merge: #7 at abcdef0')
})

void test('nothing is said of an answer that could not be read', () => {
  assert.equal(watch({ unread: 'workflows/ci.yml' }), '')
  assert.equal(watch({ unread: '/commits/' }), '')
})
