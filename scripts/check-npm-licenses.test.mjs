import assert from 'node:assert/strict'
import test from 'node:test'

import { findViolations, isAllowed } from './check-npm-licenses.mjs'

const allowed = new Set(['MIT', 'Apache-2.0'])

void test('a single id passes only when allowed', () => {
  assert.equal(isAllowed('MIT', allowed), true)
  assert.equal(isAllowed('GPL-2.0-only', allowed), false)
})

void test('OR passes when any branch is allowed', () => {
  assert.equal(isAllowed('(MIT OR GPL-3.0-or-later)', allowed), true)
  assert.equal(isAllowed('GPL-3.0-or-later OR MIT', allowed), true)
  assert.equal(isAllowed('GPL-2.0-only OR EPL-2.0', allowed), false)
})

void test('AND passes only when every branch is allowed', () => {
  assert.equal(isAllowed('MIT AND Apache-2.0', allowed), true)
  assert.equal(isAllowed('(MIT AND Zlib)', allowed), false)
  assert.equal(isAllowed('Zlib AND MIT', allowed), false)
})

void test('AND binds tighter than OR, and parentheses override it', () => {
  assert.equal(isAllowed('EPL-2.0 AND Zlib OR MIT', allowed), true)
  assert.equal(isAllowed('EPL-2.0 AND (Zlib OR MIT)', allowed), false)
})

void test('WITH matches only the whole "id WITH exception" entry', () => {
  assert.equal(isAllowed('Apache-2.0 WITH LLVM-exception', allowed), false)
  assert.equal(
    isAllowed('Apache-2.0 WITH LLVM-exception', new Set(['Apache-2.0 WITH LLVM-exception'])),
    true,
  )
})

void test('an unparseable expression throws', () => {
  for (const expr of ['', 'MIT OR', '(MIT', 'MIT)', 'MIT Apache-2.0', 'mit or apache-2.0']) {
    assert.throws(() => isAllowed(expr, allowed), Error, expr)
  }
})

void test('findViolations fails closed on missing, non-string and unparseable licenses', () => {
  const packages = [
    { name: 'ok', version: '1.0.0', license: 'MIT' },
    { name: 'none', version: '1.0.0', license: undefined },
    { name: 'legacy', version: '1.0.0', license: { type: 'MIT' } },
    { name: 'broken', version: '1.0.0', license: 'MIT OR' },
    { name: 'gpl2', version: '1.0.0', license: 'GPL-2.0-only' },
  ]
  assert.deepEqual(findViolations(packages, {}, allowed), [
    'none@1.0.0: no SPDX license field (undefined)',
    'legacy@1.0.0: no SPDX license field ({"type":"MIT"})',
    'broken@1.0.0: expected a license id in "MIT OR"',
    'gpl2@1.0.0: GPL-2.0-only is not allowed',
  ])
})

void test('an exception admits its package, and a stale exception is a violation', () => {
  const packages = [{ name: 'none', version: '1.0.0', license: undefined }]
  assert.deepEqual(findViolations(packages, { none: 'reason' }, allowed), [])
  assert.deepEqual(findViolations(packages, { none: 'reason', gone: 'reason' }, allowed), [
    'exception "gone" matches no production package',
  ])
})

void test('private packages are out of scope', () => {
  const packages = [{ name: 'app', version: '1.0.0', license: 'GPL-3.0-or-later', private: true }]
  assert.deepEqual(findViolations(packages, {}, allowed), [])
})
