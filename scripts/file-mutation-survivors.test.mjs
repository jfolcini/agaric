// Drives the filer as CI runs it, against a `gh` stub that keeps a list of
// issues: most tests set up issues and a lane's report, run, and read the
// issues back.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { MODULE_NAMES } from '../stryker.modules.mjs'
import { acceptedLinesFor } from './file-mutation-survivors.mjs'

const SCRIPT = join(import.meta.dirname, 'file-mutation-survivors.mjs')

// Extensionless, so Node runs it as CommonJS. A write of an issue that does not
// exist, or to the state it is already in, fails as `gh` does.
const GH_STUB = `#!/usr/bin/env node
const fs = require('node:fs')
const { GH_ISSUES: file, GH_LOG: log } = process.env
const [group, verb, ...rest] = process.argv.slice(2)
if (group !== 'issue') throw new Error('unexpected gh ' + group)
const flag = (name) => rest[rest.indexOf(name) + 1]
const issues = JSON.parse(fs.readFileSync(file, 'utf8'))
if (verb === 'list') {
  const state = rest.includes('--state') ? flag('--state').toUpperCase() : 'OPEN'
  process.stdout.write(JSON.stringify(issues.filter((i) => state === 'ALL' || i.state === state)))
  process.exit(0)
}
fs.appendFileSync(log, verb + (verb === 'create' ? '' : ' #' + rest[0]) + '\\n')
if (verb === 'create') {
  const labels = rest.flatMap((arg, i) => (arg === '--label' ? [rest[i + 1]] : []))
  const number = 1000 + issues.length
  issues.push({ number, title: flag('--title'), state: 'OPEN', labels, body: read() })
  console.log('https://github.com/owner/repo/issues/' + number)
} else {
  const issue = issues.find((i) => String(i.number) === rest[0])
  const to = { close: 'CLOSED', reopen: 'OPEN' }[verb]
  if (!issue || issue.state === to) process.exit(1)
  if (to) issue.state = to
  else if (verb === 'edit') issue.body = read()
  else throw new Error('unexpected gh issue ' + verb)
}
fs.writeFileSync(file, JSON.stringify(issues))
function read() {
  return fs.readFileSync(flag('--body-file') === '-' ? 0 : flag('--body-file'), 'utf8')
}
`

/**
 * @typedef {{ number: number, title: string, state: string, body: string, labels?: string[] }} Issue
 * @typedef {{ line: number, column: number, mutator?: string, status?: string }} Mutant
 */

const title = (area) => `Mutation survivors — ${area} (auto-filed, do not rename)`

/** @param {number} number @param {string} area @param {'OPEN' | 'CLOSED'} state @returns {Issue} */
const issue = (number, area, state) => ({ number, title: title(area), state, body: 'old list' })

/**
 * One filer process.
 * @param {string[]} argv @param {{ issues?: Issue[], run?: number }} [opts]
 */
function file(argv, { issues = [], run = 7 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mutation-filer-'))
  const issuesFile = join(dir, 'issues.json')
  const log = join(dir, 'gh.log')
  writeFileSync(issuesFile, JSON.stringify(issues))
  writeFileSync(log, '')
  writeFileSync(join(dir, 'gh'), GH_STUB)
  chmodSync(join(dir, 'gh'), 0o755)
  const accepted = join(dir, 'accepted.tsv')
  writeFileSync(accepted, '')
  const result = spawnSync(
    process.execPath,
    [SCRIPT, ...(argv.includes('--accepted-file') ? [] : ['--accepted-file', accepted]), ...argv],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${dir}:${process.env['PATH']}`,
        GH_ISSUES: issuesFile,
        GH_LOG: log,
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_REPOSITORY: 'owner/repo',
        GITHUB_RUN_ID: String(run),
      },
    },
  )
  return {
    ...result,
    writes: readFileSync(log, 'utf8').split('\n').filter(Boolean),
    issues: /** @type {Issue[]} */ (JSON.parse(readFileSync(issuesFile, 'utf8'))),
  }
}

/** Args of a rust run whose missed.txt holds `lines`. @param {string[]} lines */
function rustRun(lines) {
  const missed = join(mkdtempSync(join(tmpdir(), 'mutation-rust-')), 'missed.txt')
  writeFileSync(missed, lines.map((l) => `${l}\n`).join(''))
  return ['--lane', 'rust', '--rust-missed', missed, '--require-input']
}

/**
 * Args of a frontend run: one report per enrolled module, less `missing`, where
 * only the modules in `found` have a mutant that got away.
 * @param {Record<string, Mutant[]>} found
 * @param {{ missing?: string[], source?: string }} [opts]
 */
function frontendRun(found, { missing = [], source } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mutation-frontend-'))
  for (const module of MODULE_NAMES.filter((m) => !missing.includes(m))) {
    const mutants = (found[module] ?? []).map((m) => ({
      mutatorName: m.mutator ?? 'ConditionalExpression',
      status: m.status ?? 'Survived',
      location: { start: { line: m.line, column: m.column } },
    }))
    mkdirSync(join(dir, module))
    writeFileSync(
      join(dir, module, 'mutation.json'),
      JSON.stringify({ files: { [`src/lib/${module}.ts`]: { source, mutants } } }),
    )
  }
  return ['--lane', 'frontend', '--frontend-dir', dir, '--require-input']
}

const OP = 'rust: agaric-store/src/op.rs'
const OP_LINE = 'agaric-store/src/op.rs:10:5: replace foo with bar in x'
const DATES = 'frontend: date-utils'
const at = (line, column, module = 'date-utils') =>
  `[frontend] ${module}: src/lib/${module}.ts:${line}:${column} [ConditionalExpression]`

void test('each area with a survivor gets one issue, and nothing else is filed', () => {
  const { status, issues, writes } = file(
    rustRun([OP_LINE, 'agaric-engine/src/reverse/mod.rs:20:1: replace baz with qux in y']),
  )
  assert.equal(status, 0)
  assert.deepEqual(writes, ['create', 'create'])
  assert.deepEqual(
    issues.map((i) => i.title).toSorted(),
    [title('rust: agaric-engine/src/reverse/mod.rs'), title(OP)].toSorted(),
  )
  const op = issues.find((i) => i.title === title(OP))
  assert.match(op?.body ?? '', /```\n\[rust\] agaric-store\/src\/op\.rs:10:5: replace foo with bar/)
  assert.doesNotMatch(op?.body ?? '', /parent/i)
  assert.deepEqual(op?.labels, ['testing', 'github-actions'])
})

void test('a closed lane parent is neither reopened nor written to', () => {
  const parent = {
    ...issue(4690, OP, 'CLOSED'),
    title: 'Mutation testing: rust survivor triage (auto-filed, do not rename)',
  }
  const { issues, writes } = file(rustRun([OP_LINE]), { issues: [parent] })
  assert.deepEqual(writes, ['create'])
  assert.deepEqual(issues[0], parent)
})

void test('a survivor reopens the closed issue of its area instead of filing a second', () => {
  const { issues } = file(rustRun([OP_LINE]), { issues: [issue(101, OP, 'CLOSED')] })
  assert.equal(issues.length, 1)
  assert.equal(issues[0]?.state, 'OPEN')
  assert.match(issues[0]?.body ?? '', /op\.rs:10:5/)
})

void test('of several issues for one area, the open one is used, else the newest', () => {
  const closed = [issue(103, OP, 'CLOSED'), issue(102, OP, 'CLOSED')]
  assert.deepEqual(file(rustRun([OP_LINE]), { issues: closed }).writes, [
    'reopen #103',
    'edit #103',
  ])
  const withOpen = [...closed, issue(101, OP, 'OPEN')]
  assert.deepEqual(file(rustRun([OP_LINE]), { issues: withOpen }).writes, ['edit #101'])
})

void test('an open issue is edited when its list changes, and left alone when only the run does', () => {
  const first = file(rustRun([OP_LINE]), { run: 1 })
  const again = file(rustRun([OP_LINE]), { issues: first.issues, run: 2 })
  assert.deepEqual(again.writes, [])
  assert.match(again.issues[0]?.body ?? '', /actions\/runs\/1\)/)
  const more = file(rustRun([OP_LINE, OP_LINE.replace('10:5', '99:9')]), {
    issues: first.issues,
    run: 3,
  })
  assert.deepEqual(more.writes, ['edit #1000'])
  assert.match(more.issues[0]?.body ?? '', /op\.rs:99:9/)
  assert.match(more.issues[0]?.body ?? '', /actions\/runs\/3\)/)
})

void test('a complete run closes the open issue of an area with no survivor', () => {
  for (const [argv, area] of /** @type {const} */ ([
    [rustRun([]), OP],
    [frontendRun({}), DATES],
  ])) {
    const { issues, writes } = file(argv, { issues: [issue(101, area, 'OPEN')] })
    assert.deepEqual(writes, ['edit #101', 'close #101'])
    assert.equal(issues[0]?.state, 'CLOSED')
    assert.doesNotMatch(issues[0]?.body ?? '', /old list|accepted as equivalent/)
  }
})

void test('an issue that is already closed stays untouched while its area is clean', () => {
  assert.deepEqual(file(rustRun([]), { issues: [issue(101, OP, 'CLOSED')] }).writes, [])
})

void test('a run missing a module report files what it found and closes nothing', () => {
  const issues = [issue(101, DATES, 'OPEN')]
  const { writes } = file(
    frontendRun({ classify: [{ line: 7, column: 3 }] }, { missing: ['date-utils'] }),
    { issues },
  )
  assert.deepEqual(writes, ['create'])
})

void test('a truncated module report counts as missing', () => {
  const argv = frontendRun({})
  writeFileSync(join(argv[3] ?? '', 'date-utils', 'mutation.json'), '{"files":')
  assert.deepEqual(file(argv, { issues: [issue(101, DATES, 'OPEN')] }).writes, [])
})

void test('a report without files fails, naming it', () => {
  const argv = frontendRun({})
  writeFileSync(join(argv[3] ?? '', 'date-utils', 'mutation.json'), '{}')
  const { status, stderr } = file(argv, { issues: [] })
  assert.equal(status, 1)
  assert.match(stderr, /date-utils\/mutation\.json has no "files"/)
})

void test("a lane leaves the other lane's issues alone", () => {
  const issues = [issue(101, OP, 'OPEN'), issue(102, DATES, 'OPEN')]
  assert.deepEqual(file(rustRun([]), { issues }).writes, ['edit #101', 'close #101'])
  assert.deepEqual(file(frontendRun({}), { issues }).writes, ['edit #102', 'close #102'])
})

void test('--dry-run names every write and makes none', () => {
  const { stdout, writes } = file(
    [...frontendRun({ classify: [{ line: 7, column: 3 }] }), '--dry-run'],
    { issues: [issue(101, DATES, 'OPEN'), issue(102, 'frontend: classify', 'CLOSED')] },
  )
  assert.deepEqual(writes, [])
  assert.match(stdout, /would reopen #102 frontend: classify/)
  assert.match(stdout, /would close #101 frontend: date-utils/)
})

void test('an absent report fails --require-input; an empty missed.txt does not', () => {
  const absent = join(tmpdir(), 'no-such-report')
  assert.equal(existsSync(absent), false)
  const issues = [issue(101, OP, 'OPEN'), issue(102, DATES, 'OPEN')]
  for (const argv of [
    ['--lane', 'rust', '--rust-missed', absent],
    ['--lane', 'frontend', '--frontend-dir', absent],
    ['--lane', 'frontend', '--frontend-dir', mkdtempSync(join(tmpdir(), 'mutation-empty-'))],
  ]) {
    const required = file([...argv, '--require-input'], { issues })
    assert.equal(required.status, 1)
    assert.match(required.stderr, /--require-input: the (rust|frontend) lane left no report/)
    assert.deepEqual(required.writes, [])
    // Without the flag it is an incomplete run, which closes nothing.
    const tolerated = file(argv, { issues })
    assert.equal(tolerated.status, 0)
    assert.deepEqual(tolerated.writes, [])
  }
  assert.equal(file(rustRun([])).status, 0)
})

void test('an unknown or missing --lane is refused', () => {
  for (const argv of [['--lane', 'bogus'], []]) {
    const { status, stderr } = file(argv)
    assert.equal(status, 1)
    assert.match(stderr, /--lane must be one of rust, frontend/)
  }
})

void test('no-coverage mutants are listed first and apart, and killed ones not at all', () => {
  const { issues } = file(
    frontendRun({
      'date-utils': [
        { line: 86, column: 7 },
        { line: 86, column: 24 },
        // The mutator's other replacement of the same spot: the same id.
        { line: 86, column: 24 },
        { line: 120, column: 3, status: 'NoCoverage' },
        { line: 12, column: 1, status: 'Killed' },
        { line: 13, column: 1, status: 'Timeout' },
      ],
    }),
  )
  const body = issues[0]?.body ?? ''
  assert.match(body, /\*\*1 with no coverage\*\*.*\*\*2 survivor\(s\)\*\*/)
  assert.deepEqual(body.match(/^(### .*|\[frontend\].*)$/gm), [
    '### No coverage: no test executed this code (1)',
    `${at(120, 3)} (NoCoverage)`,
    '### Survivors: a test ran and did not fail (2)',
    at(86, 24),
    at(86, 7),
  ])
})

// Line 2 and line 4 hold the same text, so an entry has to say which it means.
const SOURCE = [
  '// one',
  '  if (a > b && ready) return',
  '// three',
  '  if (a > b && ready) return',
]

/** `--accept`'s lines for `ids`, on a checkout where date-utils.ts is SOURCE. */
function acceptedFile(...ids) {
  const repoRoot = mkdtempSync(join(tmpdir(), 'mutation-repo-'))
  mkdirSync(join(repoRoot, 'src/lib'), { recursive: true })
  writeFileSync(join(repoRoot, 'src/lib/date-utils.ts'), SOURCE.join('\n'))
  const path = join(repoRoot, 'accepted.tsv')
  writeFileSync(
    path,
    `# a comment\n\n${acceptedLinesFor(['```', ...ids, '```'].join('\n'), { repoRoot }).join('\n')}\n`,
  )
  return path
}

/** What a run lists of `mutants` in date-utils when `accepted` is recorded. */
function listed(accepted, source, mutants) {
  const run = file([
    ...frontendRun({ 'date-utils': mutants }, { source: source.join('\n') }),
    '--accepted-file',
    accepted,
  ])
  assert.equal(run.status, 0, run.stderr)
  return { ...run, ids: (run.issues[0]?.body ?? '').match(/^\[frontend\].*$/gm) ?? [] }
}

void test('an accepted mutant is not listed, and its entry survives a line shift', () => {
  const accepted = acceptedFile(at(2, 7))
  for (const shift of [0, 7]) {
    const { ids, stdout } = listed(
      accepted,
      [...Array.from({ length: shift }, () => '// inserted'), ...SOURCE],
      [
        { line: 2 + shift, column: 7 },
        // The same line at another column, and the same text on another line.
        { line: 2 + shift, column: 16 },
        { line: 4 + shift, column: 7 },
      ],
    )
    assert.deepEqual(ids.toSorted(), [at(2 + shift, 16), at(4 + shift, 7)].toSorted())
    assert.match(stdout, /1 accepted mutant\(s\) left out; 0 of 1 frontend entries matched nothing/)
  }
})

void test('an accepted entry whose line was edited is inert', () => {
  const edited = SOURCE.with(1, '  if (a >= b && ready) return')
  const { ids, stdout } = listed(acceptedFile(at(2, 7)), edited, [{ line: 2, column: 7 }])
  assert.deepEqual(ids, [at(2, 7)])
  assert.match(stdout, /0 accepted mutant\(s\) left out; 1 of 1 frontend entries matched nothing/)
})

void test('an area whose every mutant is accepted closes saying so', () => {
  const rustRoot = mkdtempSync(join(tmpdir(), 'mutation-rust-root-'))
  mkdirSync(join(rustRoot, 'agaric-store/src'), { recursive: true })
  writeFileSync(join(rustRoot, 'agaric-store/src/op.rs'), `${'\n'.repeat(9)}    foo(x)\n`)
  const accepted = join(rustRoot, 'accepted.tsv')
  writeFileSync(accepted, `${acceptedLinesFor(`[rust] ${OP_LINE}`, { rustRoot }).join('\n')}\n`)
  assert.equal(
    readFileSync(accepted, 'utf8'),
    'rust\tagaric-store/src/op.rs\treplace foo with bar in x\tfoo(x)\n',
  )
  const { issues } = file(
    [...rustRun([OP_LINE]), '--accepted-file', accepted, '--rust-root', rustRoot],
    { issues: [issue(101, OP, 'OPEN')] },
  )
  assert.equal(issues[0]?.state, 'CLOSED')
  assert.match(issues[0]?.body ?? '', /accepted as equivalent.*\(1\)[^]*\[rust\] agaric-store/i)
})

void test('a malformed accepted line fails the run before any write', () => {
  const accepted = acceptedFile(at(2, 7))
  writeFileSync(accepted, `${readFileSync(accepted, 'utf8')}not an entry\n`)
  const { status, stderr, writes } = file([...rustRun([OP_LINE]), '--accepted-file', accepted])
  assert.equal(status, 1)
  assert.match(stderr, /:4: not an accepted-equivalent entry/)
  assert.deepEqual(writes, [])
})

void test('--accept refuses an id whose source line it cannot read', () => {
  assert.throws(
    () => acceptedLinesFor(at(1, 1), { repoRoot: join(tmpdir(), 'no-such-repo') }),
    /cannot resolve the source line/,
  )
})
