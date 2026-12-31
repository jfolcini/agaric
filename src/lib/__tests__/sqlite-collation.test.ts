import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { compareUtf8Bytes, foldCase, spellings } from '../sqlite-collation'

const encoder = new TextEncoder()

/** SQLite's `BINARY` order: a memcmp of the UTF-8 encodings. */
function memcmpUtf8(a: string, b: string): number {
  const x = encoder.encode(a)
  const y = encoder.encode(b)
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) return (x[i] as number) - (y[i] as number)
  }
  return x.length - y.length
}

// The units where UTF-16 order and UTF-8 order part ways: a surrogate pair
// against U+E000..U+FFFF, and lone surrogates, which encode as U+FFFD.
const UNITS = ['a', 'Z', 'é', '', '�', '\uD800', '\uDC00', '\u{1F600}', '\u{10FFFF}']

describe('compareUtf8Bytes', () => {
  it('agrees in sign with a memcmp of the UTF-8 encodings', async () => {
    const text = fc.array(fc.constantFrom(...UNITS), { maxLength: 4 }).map((u) => u.join(''))
    await fc.assert(
      fc.property(text, text, (a, b) => {
        expect(Math.sign(compareUtf8Bytes(a, b))).toBe(Math.sign(memcmpUtf8(a, b)))
      }),
    )
  })
})

// The rows of `a_word_is_the_same_in_every_case_of_its_letters`
// (`agaric-core/src/text_case.rs`).
describe('foldCase', () => {
  it.each([
    ['École', 'école'],
    ['ZOË', 'zoë'],
    ['Привет', 'ПРИВЕТ'],
    ['ΟΔΟΣ', 'οδος'],
    ['Straẞe', 'straße'],
    ['Dune', 'dUNE'],
  ])('%s is %s', (a, b) => {
    expect(foldCase(a)).toBe(foldCase(b))
  })

  it.each([
    ['École', 'Ecole'],
    ['ı', 'i'],
    ['\u212A', 'k'],
    ['İ', 'i̇'],
    ['Straße', 'Strasse'],
  ])('%s is not %s', (a, b) => {
    expect(foldCase(a)).not.toBe(foldCase(b))
  })
})

describe('spellings', () => {
  // `ẞ`, `ǅ` and `ϴ` are in no case of the small letter in JS; the Kelvin sign is no `k`.
  it.each(['ßẞ', 'ǆǄǅ', 'θΘϴ', 'σςΣ', 'éÉ', '\u{10428}\u{10400}', 'ı', '\u212A', '字'])(
    '%s are the cases of each of its letters',
    (cases) => {
      for (const c of cases) expect(new Set(spellings(c)), c).toEqual(new Set(cases))
    },
  )
})
