import { describe, expect, it } from 'vitest'

import { holdsWithoutMarks } from '@/lib/word-starts'

describe('holdsWithoutMarks', () => {
  it.each([
    ["What's next?", 'whats next', true],
    ['Node.js', 'nodejs', true],
    ['Café crème', 'cafe\u0301', true],
    // Digits alone are what their marks say.
    ['2025-12-01', '5.12', false],
    // A vowel sign is a mark to Unicode and another word to who reads it.
    ['की बात', 'का बात', false],
    ['का बात', 'का बात', true],
  ])('%s holds %s: %s', (text, typed, holds) => {
    expect(holdsWithoutMarks(text, typed)).toBe(holds)
  })
})
