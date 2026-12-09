// check-migrations-immutable.sh against a scratch repo whose main holds one
// migration and whose feature branch added a second in an earlier commit.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { initScratchRepo, scrubbedGitEnv } from './lib/git-scratch-guard.mjs'

const GUARD = join(import.meta.dirname, 'check-migrations-immutable.sh')
const DIR = 'src-tauri/migrations'
const ON_MAIN = `${DIR}/0001_on_main.sql`
const ON_BRANCH = `${DIR}/0002_on_branch.sql`

function withFixture(fn) {
  const root = mkdtempSync(join(tmpdir(), 'migrations-immutable-'))
  try {
    const dir = join(root, 'repo')
    const env = scrubbedGitEnv(root)
    const git = initScratchRepo(dir, env)
    mkdirSync(join(dir, DIR), { recursive: true })
    const write = (path, body) => writeFileSync(join(dir, path), body)
    write(ON_MAIN, 'CREATE TABLE a (id TEXT) STRICT;\n')
    git('add', '-A')
    git('commit', '-qm', 'main migration')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    git('checkout', '-qb', 'feature')
    write(ON_BRANCH, 'CREATE TABLE b (id TEXT) STRICT;\n')
    git('add', '-A')
    git('commit', '-qm', 'branch migration')
    const run = (...args) => {
      const r = spawnSync('bash', [GUARD, ...args], { cwd: dir, env, encoding: 'utf8' })
      return { code: r.status, out: `${r.stdout}${r.stderr}` }
    }
    return fn({ git, write, run })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

void test('staged: editing a migration this branch added passes', () =>
  withFixture(({ git, write, run }) => {
    write(ON_BRANCH, 'CREATE TABLE b (id TEXT, n INTEGER) STRICT;\n')
    git('add', '-A')
    const r = run()
    assert.equal(r.code, 0, r.out)
  }))

void test('staged: renumbering a migration this branch added passes', () =>
  withFixture(({ git, run }) => {
    git('mv', ON_BRANCH, `${DIR}/0003_on_branch.sql`)
    const r = run()
    assert.equal(r.code, 0, r.out)
  }))

void test('staged: editing a migration on main fails', () =>
  withFixture(({ git, write, run }) => {
    write(ON_MAIN, 'CREATE TABLE a (id TEXT, n INTEGER) STRICT;\n')
    git('add', '-A')
    const r = run()
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, /M\s+src-tauri\/migrations\/0001_on_main\.sql/)
  }))

void test('staged: deleting a migration on main fails', () =>
  withFixture(({ git, run }) => {
    git('rm', '-q', ON_MAIN)
    const r = run()
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, /D\s+src-tauri\/migrations\/0001_on_main\.sql/)
  }))

void test('staged: with no main to compare against, an edit fails closed', () =>
  withFixture(({ git, write, run }) => {
    git('update-ref', '-d', 'refs/remotes/origin/main')
    git('branch', '-qD', 'main')
    write(ON_BRANCH, 'CREATE TABLE b (id TEXT, n INTEGER) STRICT;\n')
    git('add', '-A')
    const r = run()
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, /no merge base with main/)
  }))

void test('range: an edit to a migration this branch added passes, one on main fails', () =>
  withFixture(({ git, write, run }) => {
    write(ON_BRANCH, 'CREATE TABLE b (id TEXT, n INTEGER) STRICT;\n')
    git('commit', '-qam', 'edit branch migration')
    const own = run('--range', 'origin/main...HEAD')
    assert.equal(own.code, 0, own.out)
    write(ON_MAIN, 'CREATE TABLE a (id TEXT, n INTEGER) STRICT;\n')
    git('commit', '-qam', 'edit main migration')
    const shipped = run('--range', 'origin/main...HEAD')
    assert.equal(shipped.code, 1, shipped.out)
    assert.match(shipped.out, /0001_on_main\.sql/)
  }))
