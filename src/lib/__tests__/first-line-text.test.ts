import { describe, expect, it } from 'vitest'

import { firstLineText } from '@/lib/first-line-text'

const PAGE = '01ABCDEFGHJKLMNPQRSTUVWXYZ'
const TAG = '01ZYXWVUTSRQPNMLKJHGFEDCBA'
const NAMES = {
  title: (id: string) => (id === PAGE ? 'Work/Budget' : `no page ${id}`),
  tagName: (id: string) => (id === TAG ? 'garden' : `no tag ${id}`),
}

describe('firstLineText', () => {
  it.each([
    ['bold and italics', 'Walked **far** and *slow*', 'Walked far and slow'],
    ['a page link, by its last name', `See [[${PAGE}]] first`, 'See Budget first'],
    ['a page link with a text of its own', `See [[${PAGE}|the sheet]]`, 'See the sheet'],
    ['a block reference', `As ((${PAGE})) says`, 'As Work/Budget says'],
    ['a tag', `Weeded #[${TAG}]`, 'Weeded #garden'],
    ['a web link', 'Read [the docs](https://example.com)', 'Read the docs'],
    ['a heading', '## Monday', 'Monday'],
    ['a list item', '- milk', 'milk'],
    ['a numbered item', '1. milk', 'milk'],
    ['a quote', '> so it goes', 'so it goes'],
    ['the first line alone', 'one\ntwo', 'one'],
    ['the first line of a quote', '> one\n> two', 'one'],
    ['an empty block', '', ''],
    ['an empty first line', '\ntwo', ''],
    ['a line break before any words', '\\\ntwo', ''],
    ['a table', '| a | b |\n| --- | --- |\n| 1 | 2 |', ''],
    ['a picture', '![a photo](photo.png)', ''],
    ['code', '```mermaid\ngraph TD\n```', ''],
    ['a rule', '---', ''],
    ['an equation', '$$\nx^2\n$$', ''],
  ])('%s', (_name, content, text) => {
    expect(firstLineText(content, NAMES)).toBe(text)
  })
})
