import assert from 'node:assert/strict'
import test from 'node:test'

import { evaluateBudgets, startupError, TRACKED } from './check-bundle-budget.mjs'
import { VENDOR_CHUNK_GROUPS } from './vendor-chunk-groups.ts'

// Every `test()` below is `void`-ed: node:test's returned promise fulfils even
// when the test fails — the runner owns the failure report and the exit code —
// so there is nothing for a caller to await or catch.
void test('every declared vendor chunk is tracked by the budget gate', () => {
  assert.equal(TRACKED[0], 'index')
  assert.deepEqual(
    TRACKED.slice(1),
    VENDOR_CHUNK_GROUPS.map((group) => group.name),
  )
})

void test('sizes within complete budgets pass evaluation', () => {
  const result = evaluateBudgets({ index: 100, vendor: 40 }, { index: 110, vendor: 50 }, [
    'index',
    'vendor',
  ])

  assert.deepEqual(result, { failures: [], missing: [], ok: true })
})

void test('a declared chunk with no checked-in budget fails evaluation', () => {
  const result = evaluateBudgets({ index: 100, 'declared-vendor': 40 }, { index: 110 }, [
    'index',
    'declared-vendor',
  ])

  assert.equal(result.ok, false)
  assert.deepEqual(result.failures, [])
  assert.equal(result.missing.length, 1)
  assert.match(result.missing[0], /budget for tracked chunk "declared-vendor" missing/)
})

void test('a stale budget for an undeclared chunk fails evaluation', () => {
  const result = evaluateBudgets({ index: 100 }, { index: 110, 'retired-vendor': 30 }, ['index'])

  assert.equal(result.ok, false)
  assert.match(result.missing[0], /stale budget for undeclared chunk "retired-vendor"/)
})

void test('duplicate declared chunk names fail evaluation', () => {
  const result = evaluateBudgets({ index: 100, vendor: 40 }, { index: 110, vendor: 50 }, [
    'index',
    'vendor',
    'vendor',
  ])

  assert.equal(result.ok, false)
  assert.match(result.missing[0], /tracked chunk name "vendor" is declared more than once/)
})

const preloads = (...files) =>
  files.map((file) => `<link rel="modulepreload" crossorigin href="/assets/${file}">`).join('\n')
const ENTRY = '<script type="module" crossorigin src="/assets/index-Co8fMTuB.js"></script>\n'

void test('an index.html that preloads the editor chunk fails, and says how to fix it', () => {
  const error = startupError(ENTRY + preloads('dnd-Tc5hQf7x.js', 'editor-7bb3X6oi.js'))

  assert.match(error ?? '', /preloads the editor chunk[^]*src\/lib[^]*import\(\)/)
})

void test('an index.html without the editor chunk passes, whatever else is named after an editor', () => {
  assert.equal(startupError(ENTRY + preloads('editors-BNFaUb8W.js', 'dnd-Tc5hQf7x.js')), null)
})

void test('an index.html with no entry chunk to read fails', () => {
  assert.match(startupError(preloads('dnd-Tc5hQf7x.js')) ?? '', /no entry chunk/)
})
