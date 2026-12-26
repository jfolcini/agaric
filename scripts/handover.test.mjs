import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { list, verify } from './handover.mjs'

const SCRIPT = join(import.meta.dirname, 'handover.mjs')
const sha256 = (text) => createHash('sha256').update(text).digest('hex')

/** A directory holding `files` (name → content), removed when the test ends. */
const directory = (t, files) => {
  const dir = mkdtempSync(join(tmpdir(), 'handover-'))
  t.after(() => rmSync(dir, { recursive: true }))
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
  return dir
}

const BUILT = { 'b.msi': 'installer', 'a-setup.exe': 'setup', 'c.spdx.json': '{}' }

void test('list names every file with its sha256', (t) => {
  assert.deepEqual(
    list(directory(t, BUILT)).split('\n').toSorted(),
    [
      '',
      `${sha256('installer')}  b.msi`,
      `${sha256('setup')}  a-setup.exe`,
      `${sha256('{}')}  c.spdx.json`,
    ].toSorted(),
  )
})

void test('list refuses a directory that holds nothing, one that is missing, and a subdirectory', (t) => {
  assert.throws(() => list(directory(t, {})), /holds no file/)
  assert.throws(() => list(join(tmpdir(), 'handover-no-such-directory')), /ENOENT/)
  const dir = directory(t, BUILT)
  mkdirSync(join(dir, 'Agaric.app'))
  assert.throws(() => list(dir), /Agaric\.app is not a file/)
})

void test('verify accepts the files the list was made from', (t) => {
  const expected = list(directory(t, BUILT))
  assert.doesNotThrow(() => verify(directory(t, BUILT), expected))
  // A job output arrives without the list's last newline.
  assert.doesNotThrow(() => verify(directory(t, BUILT), expected.trimEnd()))
})

void test('verify refuses a changed file, a missing one and one the list does not name', (t) => {
  const expected = list(directory(t, BUILT))

  const changed = directory(t, { ...BUILT, 'b.msi': 'another installer' })
  assert.throws(
    () => verify(changed, expected),
    /b\.msi: sha256 [0-9a-f]{64}, expected [0-9a-f]{64}/,
  )

  const missing = directory(t, BUILT)
  unlinkSync(join(missing, 'b.msi'))
  assert.throws(() => verify(missing, expected), /b\.msi: missing/)

  const extra = directory(t, { ...BUILT, 'd.dmg': 'image' })
  assert.throws(() => verify(extra, expected), /d\.dmg: not in the list/)
})

void test('verify refuses an empty list, so a lost job output passes nothing', (t) => {
  assert.throws(() => verify(directory(t, BUILT), ''), /no list/)
  assert.throws(() => verify(directory(t, BUILT), '\n'), /no list/)
})

void test('the command prints the list, and verify reads it from EXPECTED', (t) => {
  const dir = directory(t, BUILT)
  const listed = spawnSync(process.execPath, [SCRIPT, 'list', dir], { encoding: 'utf8' })
  assert.equal(listed.status, 0)
  assert.equal(listed.stdout, list(dir))

  const run = (expected) =>
    spawnSync(process.execPath, [SCRIPT, 'verify', dir], {
      encoding: 'utf8',
      env: { ...process.env, EXPECTED: expected },
    })
  const accepted = run(listed.stdout)
  assert.equal(accepted.status, 0)
  assert.equal(accepted.stdout, '3 files match their sha256\n')

  writeFileSync(join(dir, 'b.msi'), 'another installer')
  const refused = run(listed.stdout)
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /b\.msi: sha256/)

  const usage = spawnSync(process.execPath, [SCRIPT, 'check', dir], { encoding: 'utf8' })
  assert.equal(usage.status, 1)
  assert.match(usage.stderr, /usage/)
})
