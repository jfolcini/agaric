import { describe, expect, it } from 'vitest'

import {
  dealSpecFiles,
  legsFor,
  secondsFromReport,
  testMinutes,
  // @ts-expect-error — no type declarations for the .mjs script.
} from '../../scripts/playwright-shard.mjs'

const SECONDS = { a: 9, b: 8, c: 7, d: 3, e: 2, f: 2, g: 1 }
const FILES = Object.keys(SECONDS)

function shardSeconds(shards: string[][], seconds: Record<string, number>): number[] {
  return shards.map((files) => files.reduce((sum, file) => sum + (seconds[file] ?? 0), 0))
}

describe('dealSpecFiles', () => {
  it('gives each shard about the same time', () => {
    expect(shardSeconds(dealSpecFiles(FILES, 3, SECONDS), SECONDS)).toEqual([11, 11, 10])
  })

  it('puts every file in exactly one shard', () => {
    const shards: string[][] = dealSpecFiles(FILES, 3, SECONDS)
    expect(shards.flat().toSorted()).toEqual(FILES)
  })

  it('counts a file it has no time for as the median of the known ones', () => {
    // Known times 9, 8, 1: median 8. Counted as 8, `new` pairs with `b` and
    // `a` with `g`. Counted as nothing, it would join `a` instead.
    expect(dealSpecFiles(['a', 'b', 'g', 'new'], 2, { a: 9, b: 8, g: 1 })).toEqual([
      ['a', 'g'],
      ['b', 'new'],
    ])
  })

  it('spreads zero-cost files instead of piling them on the first shard', () => {
    expect(dealSpecFiles(['a', 'b', 'z1', 'z2'], 2, { a: 5, b: 5, z1: 0, z2: 0 })).toEqual([
      ['a', 'z1'],
      ['b', 'z2'],
    ])
  })
})

describe('testMinutes', () => {
  it('sums the files given, rounded up to a minute', () => {
    expect(testMinutes(['a', 'b'], { a: 50, b: 20, c: 600 })).toBe(2)
  })

  it('counts a file it has no time for as the median of the known ones', () => {
    expect(testMinutes(['a', 'b', 'g', 'new'], { a: 90, b: 80, g: 10 })).toBe(5)
  })

  it('leaves zero-cost files out of the median', () => {
    expect(testMinutes(['a', 'new', 'z1', 'z2', 'z3'], { a: 120, z1: 0, z2: 0, z3: 0 })).toBe(4)
  })
})

describe('legsFor', () => {
  const LANE = ['a', 'b', 'c', 'd', 'e', 'f']
  const TIMES = { a: 100, b: 100, c: 100, d: 100, e: 100, f: 100 }

  it('gives a pick its share of the lane, rounded up', () => {
    expect(legsFor(['a'], LANE, 3, TIMES)).toBe(1)
    expect(legsFor(['a', 'b'], LANE, 3, TIMES)).toBe(1)
    expect(legsFor(['a', 'b', 'c'], LANE, 3, TIMES)).toBe(2)
    expect(legsFor(LANE, LANE, 3, TIMES)).toBe(3)
  })

  it('weighs by time, not by count', () => {
    expect(legsFor(['a'], LANE, 3, { ...TIMES, a: 1000 })).toBe(1)
    expect(legsFor(['a', 'b'], LANE, 3, { ...TIMES, a: 1000 })).toBe(2)
  })

  it('never asks for more shards than files, or for none', () => {
    expect(legsFor(['a', 'b'], ['a', 'b', 'c'], 3, { a: 500, b: 500, c: 1 })).toBe(2)
    expect(legsFor(['a'], LANE, 3, { ...TIMES, a: 0 })).toBe(1)
  })
})

describe('secondsFromReport', () => {
  const result = (status: string, duration: number) => ({ status, duration })

  it('sums the passed runs of each file, nested suites included', () => {
    const report = {
      suites: [
        {
          specs: [{ file: 'a.spec.ts', tests: [{ results: [result('passed', 1500)] }] }],
          suites: [
            {
              specs: [
                {
                  file: 'a.spec.ts',
                  tests: [{ results: [result('passed', 2000), result('failed', 9000)] }],
                },
                { file: 'b.spec.ts', tests: [{ results: [result('passed', 200)] }] },
              ],
            },
          ],
        },
      ],
    }
    expect(secondsFromReport(report)).toEqual({ 'e2e/a.spec.ts': 4, 'e2e/b.spec.ts': 1 })
  })

  it('leaves out a file with no passed run, so it counts as the median', () => {
    const report = {
      suites: [{ specs: [{ file: 'a.spec.ts', tests: [{ results: [result('failed', 50)] }] }] }],
    }
    expect(secondsFromReport(report)).toEqual({})
  })
})
