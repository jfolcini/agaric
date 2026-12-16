import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  initScratchRepo,
  scrubbedGitEnv,
  withScrubbedProcessEnv,
} from './lib/git-scratch-guard.mjs'
import {
  archive,
  demoteHeadings,
  hundredOf,
  isFriction,
  lastReflected,
  notesOf,
  parseRange,
  planArchive,
  readSessions,
  renderDigest,
  rewriteLinks,
  splitArchive,
  themesOf,
} from './session-logs.mjs'

const REAL_LOGS = join(import.meta.dirname, '..', 'docs/session-log')

// Every `test()` below is `void`-ed: node:test's returned promise fulfils even
// when the test fails, so there is nothing for a caller to await or catch.

void test('a hundred runs from x01 to the next x00', () => {
  assert.deepEqual(hundredOf(4600), { first: 4501, last: 4600 })
  assert.deepEqual(hundredOf(4601), { first: 4601, last: 4700 })
  assert.deepEqual(hundredOf(7), { first: 1, last: 100 })
})

void test('every hundred below the newest closes, newest first, and the newest stays open', () => {
  const names = [
    'session-4602-a.md',
    'session-4736a-b.md',
    'session-4736b-c.md',
    'session-4700-d.md',
    'session-4801-e.md',
    'sessions-4501-4600.md',
    'README.md',
  ]
  const plans = planArchive(names)
  assert.deepEqual(
    plans.map((p) => [p.archive, p.files.map((f) => f.name)]),
    [
      ['sessions-4601-4700.md', ['session-4700-d.md', 'session-4602-a.md']],
      ['sessions-4701-4800.md', ['session-4736b-c.md', 'session-4736a-b.md']],
    ],
  )
  assert.deepEqual(planArchive(['session-4801-e.md', 'session-4899-f.md']), [])
})

void test('headings drop one level, except inside a code fence', () => {
  const text = '# Session 1 — t\n\n## Traps\n\n```sh\n# a shell comment\n```\n#7328 is no heading'
  assert.equal(
    demoteHeadings(text),
    '## Session 1 — t\n\n### Traps\n\n```sh\n# a shell comment\n```\n#7328 is no heading',
  )
})

void test('a link to an archived file points at its archive; other links stay', () => {
  const archiveOf = new Map([['session-4650-x.md', 'sessions-4601-4700.md']])
  const text = [
    'see [x](session-4650-x.md#traps) and [y](docs/session-log/session-4650-x.md)',
    'but [z](session-4750-z.md) and `session-4650-x.md` stay',
  ].join('\n')
  assert.equal(
    rewriteLinks(text, archiveOf),
    [
      'see [x](sessions-4601-4700.md) and [y](docs/session-log/sessions-4601-4700.md)',
      'but [z](session-4750-z.md) and `session-4650-x.md` stay',
    ].join('\n'),
  )
})

function scratchRepo() {
  const root = mkdtempSync(join(tmpdir(), 'session-logs-'))
  const dir = join(root, 'docs/session-log')
  mkdirSync(dir, { recursive: true })
  const write = (name, text) => writeFileSync(join(dir, name), text)
  write('README.md', 'Archives (`sessions-0001-0100.md` … `sessions-0001-0100.md`).\n')
  write(
    'sessions-0001-0100.md',
    '# Session Log Archive — Sessions 1 – 100\n\nFrozen archive of sessions 1 – 100, newest first. Sessions above 100 live as individual files in this folder — see [`README.md`](README.md).\n\n---\n\n## Session 2 — old\n\nA hook aborted the commit. The page broke too.\n\n---\n\n## Session 1 — first\n\nFine.\n',
  )
  write(
    'session-101-a.md',
    '# Session 101 — a\n\nThe page broke twice.\n\n## Traps\n\nThe sqlx cache went stale. See [b](session-150-b.md).\n',
  )
  write('session-150-b.md', '# Session 150 — b\n\nCI timed out twice.\n')
  write('session-201-c.md', '# Session 201 — c\n\nReflected: sessions 1–150\n')
  writeFileSync(join(root, 'NOTES.md'), 'Read [b](docs/session-log/session-150-b.md#x).\n')
  const git = initScratchRepo(root, scrubbedGitEnv(root))
  git('add', '-A')
  // Untracked, as a worktree under a gitignored folder is: left alone.
  writeFileSync(join(root, 'UNTRACKED.md'), 'Read [b](docs/session-log/session-150-b.md).\n')
  return { root, dir }
}

/** Runs `archive` on the scratch repo with git's ambient hook context scrubbed. */
const archiveIn = (root, dryRun) => withScrubbedProcessEnv(root, () => archive(root, dryRun))

void test('archive folds the closed hundred, relinks, and moves every archive header on', () => {
  const { root, dir } = scratchRepo()
  try {
    const relinked = archiveIn(root, false)
    assert.deepEqual(relinked, ['NOTES.md', 'docs/session-log/sessions-0101-0200.md'])
    assert.deepEqual(readdirSync(dir).toSorted(), [
      'README.md',
      'session-201-c.md',
      'sessions-0001-0100.md',
      'sessions-0101-0200.md',
    ])
    const made = readFileSync(join(dir, 'sessions-0101-0200.md'), 'utf8')
    assert.match(made, /^# Session Log Archive — Sessions 101 – 200\n/)
    assert.match(made, /Sessions above 200 live as individual files/)
    const sections = splitArchive(made)
    assert.deepEqual(
      sections.map((s) => s.num),
      [150, 101],
    )
    assert.equal(sections[0]?.text, '## Session 150 — b\n\nCI timed out twice.')
    assert.match(made, /^### Traps$/m)
    assert.match(made, /See \[b\]\(sessions-0101-0200\.md\)/)
    assert.match(
      readFileSync(join(dir, 'sessions-0001-0100.md'), 'utf8'),
      /Sessions above 200 live/,
    )
    assert.match(readFileSync(join(dir, 'README.md'), 'utf8'), /… `sessions-0101-0200\.md`/)
    assert.equal(
      readFileSync(join(root, 'NOTES.md'), 'utf8'),
      'Read [b](docs/session-log/sessions-0101-0200.md).\n',
    )
    assert.equal(
      readFileSync(join(root, 'UNTRACKED.md'), 'utf8'),
      'Read [b](docs/session-log/session-150-b.md).\n',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

void test('archive refuses a hundred whose archive already exists, and changes nothing', () => {
  const { root, dir } = scratchRepo()
  try {
    writeFileSync(join(dir, 'sessions-0101-0200.md'), '# taken\n')
    assert.throws(() => archiveIn(root, false), /sessions-0101-0200\.md already exists/)
    assert.ok(existsSync(join(dir, 'session-101-a.md')))
    assert.equal(readFileSync(join(dir, 'sessions-0101-0200.md'), 'utf8'), '# taken\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

void test('a dry run changes nothing', () => {
  const { root, dir } = scratchRepo()
  try {
    const before = readdirSync(dir).toSorted()
    archiveIn(root, true)
    assert.deepEqual(readdirSync(dir).toSorted(), before)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

void test('a digest range reads an archive and a partial hundred alike', () => {
  const { root, dir } = scratchRepo()
  try {
    const sessions = readSessions(dir)
    assert.deepEqual(
      sessions.map((s) => s.num),
      [201, 150, 101, 2, 1],
    )
    const range = parseRange('2-150', sessions[0].num, lastReflected(sessions))
    const md = renderDigest(
      sessions.filter((s) => s.num >= range.from && s.num <= range.to),
      range,
    )
    assert.match(md, /^# Session-log digest: sessions 2–150\n\n3 sessions/)
    assert.match(md, /- \*\*2\*\*: A hook aborted the commit\./)
    const rows = md.split('\n').filter((l) => l.startsWith('| ') && !/^\| (theme|---) /.test(l))
    assert.equal(rows.length, 6)
    assert.match(rows.at(-1) ?? '', /^\| other \| 2 \| 101 \|/)
    assert.match(md, /- \*\*150\*\*: CI timed out twice\./)
    assert.match(md, /### 101: a\n\nTraps\nThe sqlx cache went stale\./)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

void test('ranges', () => {
  assert.deepEqual(parseRange('all', 4795, 0), { from: 1, to: 4795 })
  assert.deepEqual(parseRange('new', 4795, 4700), { from: 4701, to: 4795 })
  assert.deepEqual(parseRange('latest', 4795, 0), { from: 4701, to: 4795 })
  assert.deepEqual(parseRange('4601-4700', 4795, 0), { from: 4601, to: 4700 })
  assert.deepEqual(parseRange('4650', 4795, 0), { from: 4650, to: 4650 })
  assert.throws(() => parseRange('4700-4601', 4795, 0), /runs backwards/)
  assert.throws(() => parseRange('recent', 4795, 0), /is not new, all, latest/)
})

void test('the last reflection is read from its marker line, and none reads as 0', () => {
  const log = (text) => ({ num: 1, suffix: '', text })
  assert.equal(
    lastReflected([log('Reflected: sessions 1–150'), log('Reflected: sessions 151 - 300\nmore')]),
    300,
  )
  assert.equal(lastReflected([log('mentions Reflected: sessions 1–9 mid-line')]), 0)
})

void test('friction is a failure or trap, not the red-first routine or a list of checks', () => {
  assert.equal(isFriction('The commit hook aborted on a stale cache.'), true)
  assert.equal(isFriction('Ran: vitest, nextest, and a run that failed before the fix.'), false)
  assert.equal(isFriction('The lane named `stale-pins` checks pins.'), false)
  assert.equal(isFriction('Shown red on the old code, then green.'), false)
  assert.deepEqual(themesOf('A prek hook timed out.'), [
    'timeouts & resources',
    'hooks (prek, pre-commit, pre-push)',
  ])
  assert.deepEqual(themesOf('Something broke.'), ['other'])
})

void test('lesson sections end at the next heading or bold lead-in', () => {
  const text =
    '## Traps\n\nOne.\n\n**Decisions.** Not a lesson.\n\n**Process notes:** Two.\n\n## Shipped\n\nNo.'
  assert.deepEqual(notesOf(text), ['Traps\n\nOne.', '**Process notes:** Two.'])
})

void test('every archive in the repo splits into exactly its session headings', () => {
  for (const name of readdirSync(REAL_LOGS).filter((n) => /^sessions-\d{4}-\d{4}\.md$/.test(n))) {
    const text = readFileSync(join(REAL_LOGS, name), 'utf8')
    let fenced = false
    let headings = 0
    for (const line of text.split('\n')) {
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced
      else if (!fenced && /^## Session \d+[a-z]?\b/.test(line)) headings++
    }
    assert.ok(headings > 0, `${name} has no session headings`)
    assert.equal(splitArchive(text).length, headings, name)
  }
})

void test('a lesson heading takes its title from an old archive’s `### Session N — title` line', () => {
  const old = {
    num: 853,
    suffix: '',
    text: '## Session 853\n\n### Session 853 — old shape\n\n**Lessons learned:** a trap.',
  }
  assert.match(renderDigest([old], { from: 853, to: 853 }), /^### 853: old shape$/m)
})
