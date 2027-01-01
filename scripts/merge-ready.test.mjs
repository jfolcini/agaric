import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

// Drives scripts/merge-ready.sh against recorded `gh api` responses for PR #6820, trimmed to the
// fields the script reads. The recording is of a merged PR: `state` is patched to `open` and
// `mergeable_state` to `clean`, and the main-side compare is the one up to the commit before the
// merge, so the green case reads as the PR did when it was ready. Every other case is the green
// recording with one response changed.

const SCRIPT = join(import.meta.dirname, 'merge-ready.sh')
const GREEN = JSON.parse(
  readFileSync(join(import.meta.dirname, 'fixtures', 'merge-ready', 'pr-6820.json'), 'utf8'),
)

const R = 'repos/jfolcini/agaric'
const HEAD = '6646bcdbf8f745909be86879e87af7f222e5f8e3'
const ROUTE = {
  pr: `${R}/pulls/6820`,
  checks: `${R}/commits/${HEAD}/check-runs?per_page=100`,
  files: `${R}/pulls/6820/files?per_page=100`,
  reviews: `${R}/pulls/6820/reviews?per_page=100`,
  mainFiles: `${R}/compare/07294ed635a0a0235bae47127f9553f89bec53ff...main?per_page=100`,
  run: `${R}/actions/runs/43713379704`,
  testedBase: `${R}/commits?sha=main&until=2026-11-15T12:20:58Z&per_page=1`,
  mergeBase: `${R}/compare/main...${HEAD}?per_page=1`,
  ci: `${R}/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=100`,
}

// A stand-in `gh`: `gh api [--paginate] <path>` prints the recorded response for <path> and exits
// 1, like an HTTP error, when there is none. A `-X PUT` is logged and answered with the response
// recorded under `PUT <path>`; an `{ error }` there goes to stderr, as `gh` prints a refusal.
const FAKE_GH = `#!/usr/bin/env bash
if [ "$2" = "-X" ]; then
  echo "$*" >>"$PUTS_FILE"
  answer=$(jq -ce --arg p "PUT $4" '.[$p]' "$ROUTES_FILE") || { echo "gh: no route for PUT $4" >&2; exit 1; }
  error=$(jq -r '.error // empty' <<<"$answer")
  [ -z "$error" ] || { echo "$error" >&2; exit 1; }
  echo "$answer"
  exit 0
fi
path="\${@: -1}"
jq -ce --arg p "$path" '.[$p]' "$ROUTES_FILE" || { echo "gh: no route for $path" >&2; exit 1; }
`

// A stand-in `git`: `diff` prints the recorded name-status list, or fails, like a clone that lacks
// the commit, when there is none.
const FAKE_GIT = `#!/usr/bin/env bash
[ "$1" = fetch ] && exit 0
[ -n "\${GIT_DIFF:-}" ] || { echo "fatal: bad object" >&2; exit 128; }
printf '%s\\n' "$GIT_DIFF"
`

/**
 * Runs the script on a copy of the green recording that `change` may edit; `routes` is the copy.
 * `puts` is every write it asked for; `gitDiff` is what `git diff --name-status` prints.
 */
function run(change, args = ['6820'], gitDiff = '') {
  const routes = structuredClone(GREEN)
  change?.(routes)
  const dir = mkdtempSync(join(tmpdir(), 'merge-ready-'))
  try {
    writeFileSync(join(dir, 'routes.json'), JSON.stringify(routes))
    writeFileSync(join(dir, 'puts'), '')
    writeFileSync(join(dir, 'gh'), FAKE_GH)
    chmodSync(join(dir, 'gh'), 0o755)
    writeFileSync(join(dir, 'git'), FAKE_GIT)
    chmodSync(join(dir, 'git'), 0o755)
    const r = spawnSync('bash', [SCRIPT, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${dir}:${process.env['PATH']}`,
        ROUTES_FILE: join(dir, 'routes.json'),
        PUTS_FILE: join(dir, 'puts'),
        GIT_DIFF: gitDiff,
      },
    })
    const puts = readFileSync(join(dir, 'puts'), 'utf8').split('\n').filter(Boolean)
    return { status: r.status, out: r.stdout, err: r.stderr, puts }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The one line of output about `label`. */
const line = (out, label) => {
  const found = out.split('\n').filter((l) => l.includes(label))
  assert.equal(found.length, 1, `expected one "${label}" line in:\n${out}`)
  return found[0]
}

/** Asserts the run failed on exactly the `label` line, with every other check still ok. */
function assertFailsOnly(r, label, detail) {
  assert.equal(r.status, 1, r.out)
  const failing = r.out.split('\n').filter((l) => l.startsWith('FAIL'))
  assert.equal(failing.length, 1, r.out)
  assert.ok(failing[0].includes(label), failing[0])
  if (detail) assert.ok(failing[0].includes(detail), failing[0])
  assert.ok(r.out.includes('not ready to merge'), r.out)
}

const setCheck = (routes, name, patch) => {
  const found = routes[ROUTE.checks].check_runs.find((c) => c.name === name)
  assert.ok(found, `fixture has no check run named ${name}`)
  Object.assign(found, patch)
}

const setCheckById = (routes, id, patch) =>
  Object.assign(
    routes[ROUTE.checks].check_runs.find((c) => c.id === id),
    patch,
  )

void test('green: every check passes and the exit code is 0', () => {
  const r = run()
  assert.equal(r.status, 0, r.out)
  assert.equal(r.out.split('\n').filter((l) => l.startsWith('ok')).length, 9, r.out)
  assert.ok(!r.out.includes('FAIL'), r.out)
  assert.ok(r.out.endsWith('ready to merge\n'), r.out)
  assert.ok(line(r.out, 'main CI').includes('run 43715117315 on 2eff170'), r.out)
  assert.deepEqual(r.puts, [])
})

const MERGE = `${R}/pulls/6820/merge`
const MERGE_CALL = `api -X PUT ${MERGE} -f merge_method=squash -f sha=${HEAD}`
const merged = (routes) => {
  routes[`PUT ${MERGE}`] = { sha: 'e'.repeat(40), merged: true, message: 'merged' }
}

void test('--merge: every check passes, so it squash-merges the head it checked', () => {
  const r = run(merged, ['6820', '--merge'])
  assert.equal(r.status, 0, r.out)
  assert.deepEqual(r.puts, [MERGE_CALL])
  assert.ok(r.out.endsWith(`merged #6820 as ${'e'.repeat(40)}\n`), r.out)
})

void test('--merge: one failing check merges nothing', () => {
  const r = run(
    (routes) => {
      merged(routes)
      setCheck(routes, 'build', { status: 'in_progress', conclusion: null })
    },
    ['6820', '--merge'],
  )
  assertFailsOnly(r, 'other checks', 'build in_progress')
  assert.deepEqual(r.puts, [])
})

void test('--merge: a merge GitHub refuses, or does not confirm, exits 1 and says why', () => {
  const refused = run(
    (routes) => {
      routes[`PUT ${MERGE}`] = { error: 'gh: Head branch was modified (HTTP 409)' }
    },
    ['6820', '--merge'],
  )
  assert.equal(refused.status, 1, refused.out)
  assert.ok(refused.out.includes('FAIL  merge: gh: Head branch was modified'), refused.out)

  const unconfirmed = run(
    (routes) => {
      routes[`PUT ${MERGE}`] = { sha: 'e'.repeat(40), merged: false, message: 'not merged' }
    },
    ['6820', '--merge'],
  )
  assert.equal(unconfirmed.status, 1, unconfirmed.out)
  assert.ok(unconfirmed.out.includes('FAIL  merge: {"sha":'), unconfirmed.out)
})

void test('usage: a missing or malformed argument exits 2 without calling the API', () => {
  for (const args of [
    [],
    ['abc'],
    ['1', '2'],
    ['1', '--tested-with'],
    ['1', '--tested-with', 'main'],
    ['1', '--other', 'd'.repeat(40)],
    ['--merge'],
    ['1', '--merge', '2'],
    ['1', '--tested-with', '--merge'],
  ]) {
    const r = run(merged, args)
    assert.equal(r.status, 2, args.join(' '))
    assert.deepEqual(r.puts, [], args.join(' '))
    assert.ok(r.err.includes('usage'), r.err)
  }
})

void test('the PR is not open', () => {
  const r = run((routes) => {
    routes[ROUTE.pr].state = 'closed'
  })
  assertFailsOnly(r, 'pull request #6820', 'is closed')
})

for (const name of ['validate / validate-all', 'e2e-tauri-gate', 'dco']) {
  void test(`required check ${name}: failed, pending and missing all fail`, () => {
    const failed = run((routes) => setCheck(routes, name, { conclusion: 'failure' }))
    assertFailsOnly(failed, name, 'failure')

    const pending = run((routes) =>
      setCheck(routes, name, { status: 'in_progress', conclusion: null }),
    )
    assertFailsOnly(pending, name, 'in_progress')

    const missing = run((routes) => {
      const runs = routes[ROUTE.checks].check_runs
      runs.splice(
        runs.findIndex((c) => c.name === name),
        1,
      )
    })
    assertFailsOnly(missing, name, 'no check run')
  })
}

void test('other checks: a run cancelled by a newer run of the same name does not fail', () => {
  const runs = (status, conclusion) => (routes) => {
    const list = routes[ROUTE.checks].check_runs
    list.push({ id: 2, name: 'diff-scoped-mutation', status, conclusion })
    list.push({ id: 1, name: 'diff-scoped-mutation', status: 'completed', conclusion: 'cancelled' })
  }
  const superseded = run(runs('completed', 'success'))
  assert.equal(superseded.status, 0, superseded.out)
  assertFailsOnly(
    run(runs('in_progress', null)),
    'other checks',
    'diff-scoped-mutation in_progress',
  )
})

void test('other checks: a required check under a workflow prefix is reported once', () => {
  const r = run((routes) =>
    setCheck(routes, 'dco', { name: 'ci / dco', status: 'in_progress', conclusion: null }),
  )
  assertFailsOnly(r, 'dco', 'ci / dco in_progress')
})

void test('other checks: a running or cancelled check that is not required still fails', () => {
  const running = run((routes) =>
    setCheck(routes, 'build', { status: 'in_progress', conclusion: null }),
  )
  assertFailsOnly(running, 'other checks', 'build in_progress')

  const cancelled = run((routes) => setCheck(routes, 'android-build', { conclusion: 'cancelled' }))
  assertFailsOnly(cancelled, 'other checks', 'android-build cancelled')
})

void test('required check: a check that merely contains the name does not count', () => {
  // The recording holds `stop-after-dco` (skipped) next to `dco`; with `dco` gone it must not stand in.
  const r = run((routes) => {
    const runs = routes[ROUTE.checks].check_runs
    runs.splice(
      runs.findIndex((c) => c.name === 'dco'),
      1,
    )
    assert.ok(runs.some((c) => c.name === 'stop-after-dco'))
  })
  assertFailsOnly(r, 'dco', 'no check run')
})

void test('review: approval of an older head sha fails', () => {
  const r = run((routes) => {
    for (const review of routes[ROUTE.reviews]) review.commit_id = 'a'.repeat(40)
  })
  assertFailsOnly(r, 'review', 'aaaaaaa')
})

void test('review: the newest review decides, not an earlier approval', () => {
  const r = run((routes) => {
    routes[ROUTE.reviews].push({
      state: 'CHANGES_REQUESTED',
      commit_id: HEAD,
      submitted_at: '2026-11-15T13:00:00Z',
      user: { login: 'agaric-reviewer[bot]' },
    })
  })
  assertFailsOnly(r, 'review', 'CHANGES_REQUESTED')
})

void test('review: a COMMENTED review after the approval decides nothing', () => {
  const comment = {
    state: 'COMMENTED',
    commit_id: HEAD,
    submitted_at: '2026-11-15T13:00:00Z',
    user: { login: 'agaric-reviewer[bot]' },
  }
  const after = run((routes) => routes[ROUTE.reviews].push(comment))
  assert.equal(after.status, 0, after.out)

  const alone = run((routes) => {
    routes[ROUTE.reviews] = [comment]
  })
  assertFailsOnly(alone, 'review', 'none submitted')
})

void test('review: none submitted fails; a pending review does not count', () => {
  const none = run((routes) => {
    routes[ROUTE.reviews] = []
  })
  assertFailsOnly(none, 'review', 'none submitted')

  const pending = run((routes) => {
    routes[ROUTE.reviews] = [
      { state: 'PENDING', commit_id: HEAD, submitted_at: null, user: { login: 'x' } },
    ]
  })
  assertFailsOnly(pending, 'review', 'none submitted')
})

void test('review: a Markdown-only diff needs none, one non-Markdown file brings the requirement back', () => {
  const markdownOnly = (routes) => {
    routes[ROUTE.files] = [
      { filename: 'docs/BUILD.md', status: 'modified', previous_filename: null },
    ]
    routes[ROUTE.reviews] = []
    routes[ROUTE.mainFiles] = { files: [] }
  }
  const skipped = run(markdownOnly)
  assert.equal(skipped.status, 0, skipped.out)
  assert.ok(line(skipped.out, 'review').includes('Markdown only'), skipped.out)

  const mixed = run((routes) => {
    markdownOnly(routes)
    routes[ROUTE.files].push({ filename: 'scripts/x.sh', status: 'added', previous_filename: null })
  })
  assertFailsOnly(mixed, 'review', 'none submitted')
})

void test('mergeable: dirty, unknown and draft fail; behind passes', () => {
  const dirty = run((routes) => {
    routes[ROUTE.pr].mergeable_state = 'dirty'
  })
  assertFailsOnly(dirty, 'mergeable', 'dirty')

  const unknown = run((routes) => {
    routes[ROUTE.pr].mergeable_state = 'unknown'
  })
  assertFailsOnly(unknown, 'mergeable', 'unknown')

  const draft = run((routes) => {
    routes[ROUTE.pr].draft = true
  })
  assertFailsOnly(draft, 'mergeable', 'draft')

  const behind = run((routes) => {
    routes[ROUTE.pr].mergeable_state = 'behind'
  })
  assert.equal(behind.status, 0, behind.out)
})

void test('a hold: the runs a draft skipped or cancelled give way to the newer ones', () => {
  const older = (name, conclusion) => (routes) => {
    const newest = routes[ROUTE.checks].check_runs.find((c) => c.name === name)
    newest.id = 2
    routes[ROUTE.checks].check_runs.unshift({ ...newest, id: 1, conclusion })
  }
  for (const [name, conclusion] of [
    ['e2e-tauri-gate', 'skipped'],
    ['validate / validate-all', 'failure'],
  ]) {
    const released = run(older(name, conclusion))
    assert.equal(released.status, 0, released.out)
  }

  const held = run((routes) => {
    older('e2e-tauri-gate', 'success')(routes)
    setCheckById(routes, 2, { conclusion: 'skipped' })
  })
  assertFailsOnly(held, 'e2e-tauri-gate', 'skipped')
})

void test('main moved: at 300 files, the compare API cap, git lists them, or it fails closed', () => {
  const filler = (n) =>
    Array.from({ length: n }, (_, i) => ({
      filename: `elsewhere/file-${i}.txt`,
      status: 'modified',
      previous_filename: null,
    }))
  const cap = (routes) => {
    routes[ROUTE.mainFiles].files = filler(300)
  }
  assertFailsOnly(run(cap), 'main moved', 'git could not list them')

  const prFile = GREEN[ROUTE.files].find((f) => !f.filename.endsWith('.md')).filename
  const apart = run(cap, ['6820'], 'M\telsewhere/a.txt\nR100\telsewhere/b.txt\telsewhere/c.txt')
  assert.equal(apart.status, 0, apart.out)
  assert.ok(line(apart.out, 'main moved').includes('none of the 2 file(s)'), apart.out)
  for (const diff of [`M\t${prFile}`, `R090\t${prFile}\telsewhere/moved.ts`]) {
    assertFailsOnly(run(cap, ['6820'], diff), 'main moved', '1 PR file(s) changed on main')
  }

  const below = run((routes) => {
    routes[ROUTE.mainFiles].files = filler(299)
  })
  assert.equal(below.status, 0, below.out)
})

const SHARED = 'src/components/block-tree/use-block-action-orchestration.ts'
const sharedChange = { filename: SHARED, status: 'modified', previous_filename: null }
// The commits on main that touched `file` since the run was created, as the API lists them.
const touching = (file) =>
  `${R}/commits?sha=main&path=${file}&since=2026-11-15T12:20:58Z&per_page=20`

void test('main moved onto a PR file: the file is named with the PR that changed it', () => {
  const shared = run((routes) => {
    routes[ROUTE.mainFiles].files.push(sharedChange)
    routes[touching(SHARED)] = [
      {
        sha: 'b'.repeat(40),
        commit: { message: 'refactor(editor): split the orchestration (#6900)\n\nbody' },
      },
      { sha: 'c'.repeat(40), commit: { message: 'a commit that is not a squash merge' } },
    ]
  })
  assertFailsOnly(shared, 'main moved', '1 PR file(s)')
  assert.ok(shared.out.includes(`        ${SHARED}  (#6900, ccccccc)`), shared.out)
  assert.ok(shared.out.includes('merge main into the branch and push'), shared.out)
  assert.ok(shared.out.includes('--tested-with <main sha>'), shared.out)
})

void test('main moved onto a PR file among large patches: still found, the overlap never fails open', () => {
  const big = run((routes) => {
    const patch = 'x'.repeat(20_000)
    for (let i = 0; i < 150; i++) {
      routes[ROUTE.mainFiles].files.push({
        filename: `src/filler/f${i}.ts`,
        status: 'modified',
        patch,
      })
    }
    routes[ROUTE.mainFiles].files.push(sharedChange)
    routes[touching(SHARED)] = []
  })
  assertFailsOnly(big, 'main moved', '1 PR file(s)')
})

void test('main moved onto a PR file under another name: a rename counts both ways', () => {
  const renamed = run((routes) => {
    routes[ROUTE.mainFiles].files.push({
      filename: 'src/elsewhere/orchestration.ts',
      status: 'renamed',
      previous_filename: SHARED,
    })
  })
  assertFailsOnly(renamed, 'main moved', '1 PR file(s)')
})

/** A run where the PR and main both changed files; each entry is a path or `[old, new]`, a rename. */
const bothChanged = (prFiles, mainFiles) =>
  run((routes) => {
    const entry = (f) =>
      Array.isArray(f)
        ? { filename: f[1], status: 'renamed', previous_filename: f[0] }
        : { filename: f, status: 'modified', previous_filename: null }
    routes[ROUTE.files].push(...prFiles.map(entry))
    routes[ROUTE.mainFiles].files.push(...mainFiles.map(entry))
  })

for (const file of ['docs/BUILD.md', 'mutation-accepted.tsv']) {
  void test(`main moved onto ${file} only: passes and names it`, () => {
    const r = bothChanged([file], [file])
    assert.equal(r.status, 0, r.out)
    const l = line(r.out, 'main moved')
    assert.ok(l.startsWith('ok') && l.includes(`left out: ${file}`), l)
  })
}

void test('main moved onto a Markdown file and a code file: fails on the code file alone', () => {
  const r = bothChanged(['docs/BUILD.md'], ['docs/BUILD.md', SHARED])
  assertFailsOnly(r, 'main moved', '1 PR file(s)')
  assert.ok(r.out.includes(`        ${SHARED}`), r.out)
  assert.ok(!r.out.includes('docs/BUILD.md'), r.out)
})

for (const file of ['something/mutation-accepted.tsv', 'docs/x.mdx']) {
  void test(`main moved onto ${file}: a near miss of the left-out names still fails`, () => {
    const r = bothChanged([file], [file])
    assertFailsOnly(r, 'main moved', '1 PR file(s)')
    assert.ok(r.out.includes(`        ${file}`), r.out)
  })
}

void test('main moved: a rename between a code file and Markdown still fails, on either side', () => {
  const code = 'src/notes.ts'
  const md = 'docs/notes.md'
  for (const rename of [
    [code, md],
    [md, code],
  ]) {
    for (const other of rename) {
      assertFailsOnly(bothChanged([rename], [other]), 'main moved', '1 PR file(s)')
      assertFailsOnly(bothChanged([other], [rename]), 'main moved', '1 PR file(s)')
    }
  }
})

void test('main moved with no overlap: passes, judged from the commit CI tested, not the merge base', () => {
  const tested = 'a'.repeat(40)
  const r = run((routes) => {
    // Main moved before the run started: a stale merge-base window would flag this file.
    routes[ROUTE.mainFiles].files.push(sharedChange)
    // CI tested main at `tested`; since then main only touched files the PR does not.
    routes[ROUTE.testedBase] = [{ sha: tested }]
    routes[`${R}/compare/${tested}...main?per_page=100`] = {
      files: [{ filename: 'docs/BUILD.md', status: 'modified', previous_filename: null }],
    }
  })
  assert.equal(r.status, 0, r.out)
  const l = line(r.out, 'main moved')
  assert.ok(l.startsWith('ok'), l)
  assert.ok(l.includes('aaaaaaa') && l.includes('no re-merge needed'), l)
})

void test('main moved onto a PR file after CI ran: fails even though the merge base is older', () => {
  const tested = 'a'.repeat(40)
  const r = run((routes) => {
    routes[ROUTE.testedBase] = [{ sha: tested }]
    routes[`${R}/compare/${tested}...main?per_page=100`] = { files: [sharedChange] }
    routes[touching(SHARED)] = [
      { sha: 'b'.repeat(40), commit: { message: 'fix: a later change (#6901)' } },
    ]
  })
  assertFailsOnly(r, 'main moved', 'aaaaaaa')
  assert.ok(r.out.includes(`${SHARED}  (#6901)`), r.out)
})

void test('main moved: when the tested commit cannot be found it falls back to the merge base and says so', () => {
  for (const route of [ROUTE.run, ROUTE.testedBase]) {
    const ok = run((routes) => {
      delete routes[route]
    })
    assert.equal(ok.status, 0, ok.out)
    const l = line(ok.out, 'main moved')
    assert.ok(l.includes('merge base 07294ed'), l)
    assert.ok(l.includes('could not be determined'), l)

    const overlapping = run((routes) => {
      delete routes[route]
      routes[ROUTE.mainFiles].files.push(sharedChange)
    })
    assertFailsOnly(overlapping, 'main moved', 'merge base 07294ed')
  }

  const none = run((routes) => {
    delete routes[ROUTE.run]
    delete routes[ROUTE.mergeBase]
  })
  assertFailsOnly(none, 'main moved', 'no base')
})

const TESTED = 'd'.repeat(40)
const testedWith = (compare, ...merge) =>
  run(
    (routes) => {
      // Main moved onto a PR file since CI ran; the author tested the merge with main at TESTED.
      routes[ROUTE.mainFiles].files.push(sharedChange)
      if (compare) routes[`${R}/compare/${TESTED}...main?per_page=100`] = compare
      merged(routes)
      routes[`${R}/commits?sha=main&path=${SHARED}&since=2026-11-15T14:00:00Z&per_page=20`] = [
        { sha: 'b'.repeat(40), commit: { message: 'fix: a later change (#6901)' } },
      ]
    },
    ['6820', '--tested-with', TESTED, ...merge],
  )
const since = (status, files) => ({
  status,
  base_commit: { sha: TESTED, commit: { committer: { date: '2026-11-15T14:00:00Z' } } },
  files,
})

void test('--tested-with: an overlap before the tested commit passes and says who tested it', () => {
  for (const status of ['ahead', 'identical']) {
    const r = testedWith(since(status, []))
    assert.equal(r.status, 0, r.out)
    const l = line(r.out, 'main moved')
    assert.ok(l.startsWith('ok') && l.includes('ddddddd'), l)
    assert.ok(l.includes('the author, not CI, tested'), l)
  }
})

void test('--tested-with --merge: merges once the tested commit covers the overlap, and not before', () => {
  assert.deepEqual(testedWith(since('ahead', []), '--merge').puts, [MERGE_CALL])

  const late = testedWith(since('ahead', [sharedChange]), '--merge')
  assertFailsOnly(late, 'main moved', 'ddddddd')
  assert.deepEqual(late.puts, [])
})

void test('--tested-with: an overlap since the tested commit fails and names the PR', () => {
  const r = testedWith(since('ahead', [sharedChange]))
  assertFailsOnly(r, 'main moved', 'ddddddd')
  assert.ok(r.out.includes(`        ${SHARED}  (#6901)`), r.out)
})

void test('--tested-with: a commit that is unknown, or not on main, fails', () => {
  assertFailsOnly(testedWith(null), 'main moved', 'could not be read')
  for (const status of ['diverged', 'behind', undefined]) {
    assertFailsOnly(testedWith(since(status, [])), 'main moved', 'is not a commit on main')
  }
})

void test('main CI: a failed newest run fails and is named', () => {
  const r = run((routes) => {
    Object.assign(routes[ROUTE.ci].workflow_runs[0], { conclusion: 'failure' })
  })
  assertFailsOnly(r, 'main CI', 'run 43715117315')
  assert.ok(line(r.out, 'main CI').includes('concluded failure'), r.out)
})

void test('main CI: an in-progress or cancelled run is skipped, the one before it decides', () => {
  const [newest, ...older] = GREEN[ROUTE.ci].workflow_runs
  const inProgress = { ...newest, id: 1, status: 'in_progress', conclusion: null }
  const cancelled = { ...newest, id: 2, conclusion: 'cancelled' }

  const green = run((routes) => {
    routes[ROUTE.ci].workflow_runs = [inProgress, cancelled, newest, ...older]
  })
  assert.equal(green.status, 0, green.out)
  assert.ok(line(green.out, 'main CI').includes(`run ${newest.id}`), green.out)

  // The newest run is still going and the last one that finished was red: that is the answer.
  const red = run((routes) => {
    routes[ROUTE.ci].workflow_runs = [
      inProgress,
      cancelled,
      { ...newest, id: 3, conclusion: 'failure' },
    ]
  })
  assertFailsOnly(red, 'main CI', 'run 3')
})

void test('main CI: the newest finished run decides even when the status-filtered listing lags', () => {
  const [newest, ...older] = GREEN[ROUTE.ci].workflow_runs
  const r = run((routes) => {
    routes[ROUTE.ci.replace('&per_page', '&status=completed&per_page')] = {
      workflow_runs: [{ ...newest, id: 4, conclusion: 'failure' }, ...older],
    }
  })
  assert.equal(r.status, 0, r.out)
  assert.ok(line(r.out, 'main CI').includes(`run ${newest.id}`), r.out)
})

void test('main CI: no completed run at all fails', () => {
  const r = run((routes) => {
    routes[ROUTE.ci].workflow_runs = []
  })
  assertFailsOnly(r, 'main CI', 'no completed')
})

void test('fail closed: an endpoint that errors fails its check and never reads as nothing wrong', () => {
  /** @type {[string, string, string][]} */
  const cases = [
    [ROUTE.checks, 'validate / validate-all: check runs', 'could not be read'],
    [ROUTE.reviews, 'review', 'could not be read'],
    [ROUTE.mainFiles, 'main moved', 'could not be read'],
    [ROUTE.ci, 'main CI', 'could not be read'],
  ]
  for (const [route, label, detail] of cases) {
    const r = run((routes) => {
      delete routes[route]
    })
    assert.equal(r.status, 1, `${label}\n${r.out}`)
    assert.ok(line(r.out, label).startsWith('FAIL'), r.out)
    assert.ok(r.out.includes(detail), r.out)
  }

  const noPr = run((routes) => {
    delete routes[ROUTE.pr]
  })
  assert.equal(noPr.status, 1, noPr.out)
  assert.ok(noPr.out.includes('could not be read'), noPr.out)
})
