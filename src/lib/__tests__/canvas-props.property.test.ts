/**
 * canvas-props: the `canvas_rect` codec reads back what it wrote and reads anything else
 * as absent, never throwing; the shape and colour readers, which read anything they do not know as
 * the default; the marker check; the connector keys, and the connector value, whose reader skips
 * what it cannot read and whose writer keeps it.
 */

import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { makePropertyRow } from '@/__tests__/fixtures'
import {
  type CanvasEdge,
  edgeKey,
  edgeTarget,
  formatEdge,
  formatRect,
  isCanvasPage,
  parseColor,
  parseEdge,
  parseRect,
  parseShape,
} from '@/lib/canvas-props'
import { TAG_COLOR_PRESETS } from '@/lib/tag-colors'

const arbRect = fc.record({
  x: fc.integer(),
  y: fc.integer(),
  w: fc.integer({ min: 1 }),
  h: fc.integer({ min: 1 }),
})

describe('canvas_rect codec', () => {
  it('parseRect(formatRect(r)) is r for every integer rect', async () => {
    await fc.assert(
      fc.property(arbRect, (r) => {
        expect(parseRect(formatRect(r))).toEqual(r)
      }),
    )
  })

  it('formatRect writes compact JSON', () => {
    expect(formatRect({ x: -10, y: 20, w: 240, h: 120 })).toBe('[-10,20,240,120]')
  })

  it('parseRect never throws, and what it returns is a valid rect', async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.string(), fc.json()), (text) => {
        const r = parseRect(text)
        if (r === null) return
        expect([r.x, r.y, r.w, r.h].every(Number.isInteger)).toBe(true)
        expect(r.w).toBeGreaterThanOrEqual(1)
        expect(r.h).toBeGreaterThanOrEqual(1)
      }),
    )
  })

  it.each([
    ['not JSON', '[0,0,240'],
    ['not an array', '{"x":0,"y":0,"w":240,"h":120}'],
    ['too few numbers', '[0,0,240]'],
    ['too many numbers', '[0,0,240,120,5]'],
    ['a fraction', '[0.5,0,240,120]'],
    ['a string member', '["0",0,240,120]'],
    ['a null member', '[null,0,240,120]'],
    ['a number too large to be finite', '[1e999,0,240,120]'],
    ['no width', '[0,0,0,120]'],
    ['a negative height', '[0,0,240,-1]'],
    ['an empty string', ''],
  ])('reads %s as absent', (_name, text) => {
    expect(parseRect(text)).toBeNull()
  })

  it('reads a missing value as absent', () => {
    expect(parseRect(null)).toBeNull()
    expect(parseRect(undefined)).toBeNull()
  })
})

const SHAPES = ['ellipse', 'diamond']
const COLOR_NAMES = TAG_COLOR_PRESETS.map((p) => p.name as string)

describe('canvas_shape reader', () => {
  it('reads back every shape a writer stores', () => {
    for (const shape of SHAPES) expect(parseShape(shape)).toBe(shape)
  })

  it('never throws, and reads anything but a known shape as a rectangle', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(fc.string(), fc.constantFrom(...SHAPES, 'rectangle', 'Ellipse')),
        (s) => {
          expect(parseShape(s)).toBe(SHAPES.includes(s) ? s : null)
        },
      ),
    )
    expect(parseShape(null)).toBeNull()
    expect(parseShape(undefined)).toBeNull()
  })
})

describe('canvas_color reader', () => {
  it('reads back every accent a writer stores', () => {
    for (const color of COLOR_NAMES) expect(parseColor(color)).toBe(color)
  })

  it('never throws, and reads anything but a known accent as no colour', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.string(),
          fc.constantFrom(...COLOR_NAMES, 'accent-blue', 'teal', '#3b82f6', 'Blue'),
        ),
        (s) => {
          expect(parseColor(s)).toBe(COLOR_NAMES.includes(s) ? s : null)
        },
      ),
    )
    expect(parseColor(null)).toBeNull()
    expect(parseColor(undefined)).toBeNull()
  })
})

describe('isCanvasPage', () => {
  it('is true only where the marker is set', () => {
    expect(isCanvasPage([makePropertyRow({ key: 'canvas', value_text: 'true' })])).toBe(true)
    expect(isCanvasPage([makePropertyRow({ key: 'canvas', value_text: 'false' })])).toBe(false)
    expect(isCanvasPage([makePropertyRow({ key: 'template', value_text: 'true' })])).toBe(false)
    expect(isCanvasPage([])).toBe(false)
    expect(isCanvasPage(undefined)).toBe(false)
  })
})

const ULID = '01HZ0000000000000000000ABC'

describe('connector keys', () => {
  it('edgeTarget(edgeKey(id)) is id for every uppercase ULID', async () => {
    const arbUlid = fc.string({
      unit: fc.constantFrom(...'0123456789ABCDEFGHJKMNPQRSTVWXYZ'.split('')),
      minLength: 26,
      maxLength: 26,
    })
    await fc.assert(
      fc.property(arbUlid, (id) => {
        expect(edgeTarget(edgeKey(id))).toBe(id)
      }),
    )
  })

  it('names the target in the key', () => {
    expect(edgeKey(ULID)).toBe(`canvas_edge_${ULID}`)
  })

  it.each([
    ['another canvas key', 'canvas_rect'],
    ['the bare prefix', 'canvas_edge_'],
    ['a lowercase id', `canvas_edge_${ULID.toLowerCase()}`],
    ['a short id', `canvas_edge_${ULID.slice(1)}`],
    ['a long id', `canvas_edge_${ULID}0`],
    ['a user key', `edge_${ULID}`],
  ])('reads %s as no connector', (_name, key) => {
    expect(edgeTarget(key)).toBeNull()
  })
})

const arbEdge: fc.Arbitrary<CanvasEdge> = fc.record(
  {
    line: fc.constantFrom('dashed', 'dotted'),
    ends: fc.constantFrom('none', 'both'),
    color: fc.constantFrom('emerald', 'blue', 'violet', 'amber', 'rose', 'slate', 'orange'),
    label: fc.string({ minLength: 1, maxLength: 200 }).filter((s) => s.trim() !== ''),
  },
  { requiredKeys: [] },
)

describe('connector value codec', () => {
  it('parseEdge(formatEdge(e)) is e for every valid connector', async () => {
    await fc.assert(
      fc.property(arbEdge, (e) => {
        expect(parseEdge(formatEdge(e))).toEqual(e)
      }),
    )
  })

  it('writes a default connector as an empty object', () => {
    expect(formatEdge({})).toBe('{}')
    expect(parseEdge('{}')).toEqual({})
  })

  it('parseEdge never throws, and keeps exactly the members that are valid', async () => {
    const COLORS = TAG_COLOR_PRESETS.map((p) => p.name as string)
    const valid: Record<string, (v: unknown) => boolean> = {
      line: (v) => v === 'dashed' || v === 'dotted',
      ends: (v) => v === 'none' || v === 'both',
      color: (v) => typeof v === 'string' && COLORS.includes(v),
      label: (v) => typeof v === 'string' && v.trim() !== '' && Array.from(v).length <= 200,
    }
    // Each member valid, of the wrong kind, or anything at all; and members no build knows.
    const member = (good: fc.Arbitrary<unknown>) => fc.oneof(good, fc.string(), fc.jsonValue())
    const arbRaw = fc.record(
      {
        line: member(fc.constantFrom('dashed', 'dotted', 'solid')),
        ends: member(fc.constantFrom('none', 'both', 'end')),
        color: member(fc.constantFrom(...COLORS, 'teal')),
        label: member(fc.string({ maxLength: 210, unit: 'grapheme' })),
        route: fc.jsonValue(),
      },
      { requiredKeys: [] },
    )
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.string(),
          fc.json(),
          arbRaw.map((raw) => JSON.stringify(raw)),
        ),
        (text) => {
          const e = parseEdge(text)
          if (e === null) return
          const raw = JSON.parse(text) as Record<string, unknown>
          const kept = Object.keys(valid).filter((key) => valid[key]?.(raw[key]))
          expect(Object.keys(e).toSorted()).toEqual(kept.toSorted())
          for (const key of kept) expect(e[key as keyof CanvasEdge]).toBe(raw[key])
          expect(parseEdge(formatEdge(e))).toEqual(e)
        },
      ),
    )
  })

  it.each([
    ['not JSON', '{"line":'],
    ['an array', '[]'],
    ['a string', '"dashed"'],
    ['null', 'null'],
    ['an empty string', ''],
  ])('reads %s as absent', (_name, text) => {
    expect(parseEdge(text)).toBeNull()
  })

  it('reads a missing value as absent', () => {
    expect(parseEdge(null)).toBeNull()
    expect(parseEdge(undefined)).toBeNull()
  })

  it('skips a member it cannot read, and draws it as its default', () => {
    expect(
      parseEdge(
        JSON.stringify({
          line: 'wavy',
          ends: 'end',
          color: 'teal',
          label: '   ',
          route: 'elbow',
        }),
      ),
    ).toEqual({})
    expect(parseEdge(JSON.stringify({ label: 'x'.repeat(201), ends: 'both' }))).toEqual({
      ends: 'both',
    })
    expect(parseEdge(JSON.stringify({ label: 'x'.repeat(200) }))).toEqual({
      label: 'x'.repeat(200),
    })
    // Counted in characters, not UTF-16 units: an emoji is one.
    expect(parseEdge(JSON.stringify({ label: '🍄'.repeat(200) }))).toEqual({
      label: '🍄'.repeat(200),
    })
    expect(parseEdge(JSON.stringify({ label: '🍄'.repeat(201) }))).toEqual({})
  })

  it('a write keeps the members it does not change, those it cannot read included', () => {
    const prior = JSON.stringify({ line: 'wavy', route: 'elbow', color: 'blue' })

    const next = formatEdge({ ends: 'both', color: null }, prior)

    expect(JSON.parse(next)).toEqual({ line: 'wavy', route: 'elbow', ends: 'both' })
    expect(parseEdge(next)).toEqual({ ends: 'both' })
  })

  it('a write over a value that does not parse starts from a default connector', () => {
    expect(formatEdge({ line: 'dotted' }, 'not json')).toBe('{"line":"dotted"}')
  })
})
