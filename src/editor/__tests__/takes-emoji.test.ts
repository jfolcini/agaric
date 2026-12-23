import { expect, it } from 'vitest'

import { takesEmoji } from '@/editor/insert-emoji'

it.each([
  ['', true],
  ['Wonderful morning', true],
  ['see {{query tag:work}}', true],
  ['{{query tag:work}}', false],
  ['$$x^2$$', false],
  ['---', false],
  ['above\n---', true],
  ['{{embed ((01HZ00000000000000000000AB))}}', false],
])('%j takes an emoji: %s', (content, takes) => {
  expect(takesEmoji(content)).toBe(takes)
})
