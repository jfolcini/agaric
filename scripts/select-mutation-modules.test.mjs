import assert from 'node:assert/strict'
import test from 'node:test'

import { renderSelection, selectModules } from './select-mutation-modules.mjs'

const MODULES = {
  a: { src: 'src/lib/a.ts', tests: ['src/lib/__tests__/a.test.ts'] },
  b: { src: 'src/lib/b.ts', tests: ['src/lib/__tests__/b.test.ts'] },
}

void test('the default cap mutates one module and does not call the one it skips unenrolled', () => {
  const result = selectModules({
    changedFiles: ['3\t1\tsrc/lib/a.ts', '5\t0\tsrc/lib/b.ts'],
    modules: MODULES,
  })

  assert.deepEqual(result.selected, ['a'])
  assert.deepEqual(result.skipped, ['b'])
  assert.equal(
    renderSelection(result),
    [
      'Selection: 2 enrolled module(s) touched; capped at 1 to keep this lane in minutes — the rest are covered by the weekly scheduled sweep',
      '',
      'Mutated: `a`',
      '',
      'Skipped here (the weekly sweep covers them): `b`',
      '',
      'Diff coverage: **1 of 2** changed source file(s) (4 of 9 changed line(s)) were mutated.',
      '',
      'The other 1 drew **no mutation signal** here (5 changed line(s)):',
      '`src/lib/b.ts`',
    ].join('\n'),
  )
})
