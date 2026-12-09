import { describe, expect, it } from 'vitest'

import {
  buildMap,
  decodePositions,
  encodePositions,
  lackedPicks,
  pick,
  // @ts-expect-error — no type declarations for the .mjs script.
} from '../../scripts/e2e-coverage-map.mjs'

describe('encodePositions / decodePositions', () => {
  it('joins runs into ranges and leaves single positions alone', () => {
    expect(encodePositions([0, 1, 2, 5, 7, 8])).toBe('0-2 5 7-8')
  })

  it('round-trips', () => {
    const positions = [0, 3, 4, 5, 9, 11, 12]
    expect(decodePositions(encodePositions(positions))).toEqual(positions)
  })

  it('refuses a value that is not a position or a range', () => {
    expect(() => decodePositions('0-2 x')).toThrow("not a position or range: 'x'")
    expect(() => decodePositions('5-2')).toThrow("not a position or range: '5-2'")
    expect(() => decodePositions('')).toThrow('not a position or range')
  })
})

describe('buildMap', () => {
  it('lists, for each file, the positions of the specs whose tests ran it', () => {
    const map = buildMap([
      { spec: 'e2e/b.spec.ts', files: ['src/shared.ts', 'src/b.ts'] },
      { spec: 'e2e/a.spec.ts', files: ['src/shared.ts'] },
      // A second test of the same spec, on another worker.
      { spec: 'e2e/a.spec.ts', files: ['src/a.ts', 'src/shared.ts'] },
      { spec: 'e2e/c.spec.ts', files: ['src/shared.ts'] },
    ])
    expect(map).toEqual({
      specs: ['e2e/a.spec.ts', 'e2e/b.spec.ts', 'e2e/c.spec.ts'],
      files: { 'src/a.ts': '0', 'src/b.ts': '1', 'src/shared.ts': '0-2' },
    })
    expect(Object.keys(map.files)).toEqual(['src/a.ts', 'src/b.ts', 'src/shared.ts'])
  })

  it('leaves out a spec whose tests ran no src file, so a file the others all ran is run by every spec', () => {
    const map = buildMap([
      { spec: 'e2e/a.spec.ts', files: ['src/app.ts'] },
      { spec: 'e2e/helper.spec.ts', files: [] },
      { spec: 'e2e/b.spec.ts', files: ['src/app.ts'] },
    ])
    expect(map).toEqual({
      specs: ['e2e/a.spec.ts', 'e2e/b.spec.ts'],
      files: { 'src/app.ts': '0-1' },
    })
    expect(pick(map, 'src/app.ts', () => true)).toBe('*')
  })
})

describe('pick', () => {
  const map = {
    specs: ['e2e/a.spec.ts', 'e2e/b.spec.ts', 'e2e/gone.spec.ts'],
    files: { 'src/a.ts': '0', 'src/most.ts': '0 2', 'src/all.ts': '0-2' },
  }
  const exists = (spec: string) => spec !== 'e2e/gone.spec.ts'

  it('names the specs that run the file', () => {
    expect(pick(map, 'src/a.ts', exists)).toEqual(['e2e/a.spec.ts'])
  })

  it('leaves out a spec that no longer exists', () => {
    expect(pick(map, 'src/most.ts', exists)).toEqual(['e2e/a.spec.ts'])
  })

  it('says every mapped spec runs the file', () => {
    expect(pick(map, 'src/all.ts', exists)).toBe('*')
  })

  it('says the map does not hold the file', () => {
    expect(pick(map, 'src/new.ts', exists)).toBe('?')
  })
})

describe('lackedPicks', () => {
  const older = {
    specs: ['e2e/a.spec.ts', 'e2e/b.spec.ts', 'e2e/c.spec.ts'],
    files: { 'src/a.ts': '0', 'src/all.ts': '0-2', 'src/ab.ts': '0-1' },
  }

  it('names a spec that now runs a file the older map held without it', () => {
    const newer = { ...older, files: { ...older.files, 'src/a.ts': '0 2' } }
    expect(lackedPicks(older, newer)).toEqual([['src/a.ts', 'e2e/c.spec.ts']])
  })

  it('matches specs by name, so a spec inserted before the others is not a miss by position', () => {
    const newer = {
      specs: ['e2e/0-new.spec.ts', ...older.specs],
      files: { 'src/a.ts': '1', 'src/ab.ts': '0-2' },
    }
    expect(lackedPicks(older, newer)).toEqual([['src/ab.ts', 'e2e/0-new.spec.ts']])
  })

  it('misses nothing for a file picked by tag or as the whole lane, or one that lost a spec', () => {
    const newer = {
      specs: [...older.specs, 'e2e/d.spec.ts'],
      files: { 'src/new.ts': '3', 'src/all.ts': '0-3', 'src/ab.ts': '0' },
    }
    expect(lackedPicks(older, newer)).toEqual([])
  })
})
