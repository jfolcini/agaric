import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildMap,
  decodePositions,
  encodePositions,
  pick,
  unknownSpecs,
} from './e2e-coverage-map.mjs'

// A node:test file so `lint`, which every non-docs PR runs, runs it on a
// change to the script alone. Every `test()` is `void`-ed: node:test's returned
// promise fulfils even when the test fails.

void test('encodePositions joins runs into ranges and leaves single positions alone', () => {
  assert.equal(encodePositions([0, 1, 2, 5, 7, 8]), '0-2 5 7-8')
})

void test('decodePositions reads back what encodePositions wrote', () => {
  const positions = [0, 3, 4, 5, 9, 11, 12]
  assert.deepEqual(decodePositions(encodePositions(positions)), positions)
})

void test('decodePositions refuses a value that is not a position or a range', () => {
  assert.throws(() => decodePositions('0-2 x'), /not a position or range: 'x'/)
  assert.throws(() => decodePositions('5-2'), /not a position or range: '5-2'/)
  assert.throws(() => decodePositions(''), /not a position or range/)
})

void test('buildMap lists, for each file, the positions of the specs whose tests ran it', () => {
  const map = buildMap([
    { spec: 'e2e/b.spec.ts', files: ['src/shared.ts', 'src/b.ts'] },
    { spec: 'e2e/a.spec.ts', files: ['src/shared.ts'] },
    // A second test of the same spec, on another worker.
    { spec: 'e2e/a.spec.ts', files: ['src/a.ts', 'src/shared.ts'] },
    { spec: 'e2e/c.spec.ts', files: ['src/shared.ts'] },
  ])
  assert.deepEqual(map, {
    specs: ['e2e/a.spec.ts', 'e2e/b.spec.ts', 'e2e/c.spec.ts'],
    files: { 'src/a.ts': '0', 'src/b.ts': '1', 'src/shared.ts': '0-2' },
  })
  assert.deepEqual(Object.keys(map.files), ['src/a.ts', 'src/b.ts', 'src/shared.ts'])
})

void test('buildMap leaves out a spec whose tests ran no src file, so a file the others all ran is run by every spec', () => {
  const map = buildMap([
    { spec: 'e2e/a.spec.ts', files: ['src/app.ts'] },
    { spec: 'e2e/helper.spec.ts', files: [] },
    { spec: 'e2e/b.spec.ts', files: ['src/app.ts'] },
  ])
  assert.deepEqual(map, {
    specs: ['e2e/a.spec.ts', 'e2e/b.spec.ts'],
    files: { 'src/app.ts': '0-1' },
  })
  assert.equal(
    pick(map, 'src/app.ts', () => true),
    '*',
  )
})

const MAP = {
  specs: ['e2e/a.spec.ts', 'e2e/b.spec.ts', 'e2e/gone.spec.ts'],
  files: { 'src/a.ts': '0', 'src/most.ts': '0 2', 'src/all.ts': '0-2' },
}
const exists = (spec) => spec !== 'e2e/gone.spec.ts'

void test('pick names the specs that run the file', () => {
  assert.deepEqual(pick(MAP, 'src/a.ts', exists), ['e2e/a.spec.ts'])
})

void test('pick leaves out a spec that no longer exists', () => {
  assert.deepEqual(pick(MAP, 'src/most.ts', exists), ['e2e/a.spec.ts'])
})

void test('pick says every mapped spec runs the file', () => {
  assert.equal(pick(MAP, 'src/all.ts', exists), '*')
})

void test('pick says the map does not hold the file', () => {
  assert.equal(pick(MAP, 'src/new.ts', exists), '?')
})

const OLDER = { specs: ['e2e/a.spec.ts', 'e2e/b.spec.ts'] }

void test('unknownSpecs names the specs the newer map holds and the older one does not', () => {
  const newer = { specs: ['e2e/0-new.spec.ts', 'e2e/a.spec.ts', 'e2e/z-new.spec.ts'] }
  assert.deepEqual(unknownSpecs(OLDER, newer), ['e2e/0-new.spec.ts', 'e2e/z-new.spec.ts'])
})

void test('unknownSpecs names none when the newer map only lost a spec', () => {
  assert.deepEqual(unknownSpecs(OLDER, { specs: ['e2e/b.spec.ts'] }), [])
})
