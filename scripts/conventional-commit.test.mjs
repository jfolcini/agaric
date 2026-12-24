// Tests for scripts/conventional-commit.mjs, the commit-msg hook.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'

const SCRIPT = join(import.meta.dirname, 'conventional-commit.mjs')

/** @param {string} message */
function check(message) {
  const dir = mkdtempSync(join(tmpdir(), 'conventional-commit-'))
  try {
    writeFileSync(join(dir, 'MSG'), message)
    return spawnSync(process.execPath, [SCRIPT, join(dir, 'MSG')], { encoding: 'utf8' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

for (const message of [
  'docs: name the recipe\n',
  'feat(appearance): two more looks (#7791) (#7806)\n\nBody.\n\nSigned-off-by: A <a@b.c>\n',
  'fix(sync, db/pool)!: drop the old format\n',
  'Fix: a capital type\n',
  "Merge remote-tracking branch 'origin/main' into claude/x\n",
  'Merge pull request #1 from o/b\nno blank line\n',
  'fixup! feat: x\n',
  'chore: x\n# a comment git drops\n',
  `chore: x\n# ${'-'.repeat(24)} >8 ${'-'.repeat(24)}\ndiff --git a/x b/x\n`,
]) {
  void it(`accepts ${JSON.stringify(message)}`, () => {
    const r = check(message)
    assert.equal(r.status, 0, r.stderr)
  })
}

for (const message of [
  'add a thing\n',
  'feature: not a type\n',
  'feat:no space\n',
  'feat(): empty scope\n',
  'feat(a: unclosed scope\n',
  'feat: \n',
  'feat: x\nbody with no blank line\n',
  'Merged the branch\n',
  'Fixup! feat: x\n',
  '# only a comment\n',
]) {
  void it(`refuses ${JSON.stringify(message)}`, () => {
    const r = check(message)
    assert.equal(r.status, 1)
    assert.match(r.stderr, /Not a Conventional Commit/)
  })
}
