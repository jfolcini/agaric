/**
 * The words the app never shows: a dialog's buttons are *Cancel* and the
 * title's verb, never *Yes* or *No* (docs/UX.md), and no text names the engine.
 */

import { describe, expect, it } from 'vitest'

import { i18n } from '@/lib/i18n'

const texts = Object.entries(i18n.getResourceBundle('en', 'translation') as Record<string, string>)

function keysOf(pattern: RegExp): string[] {
  return texts
    .filter(([, text]) => pattern.test(text))
    .map(([key]) => key)
    .toSorted()
}

describe('plain words', () => {
  it('reads the English catalogue', () => {
    expect(texts.length).toBeGreaterThan(1000)
  })

  it('no English text starts with Yes or is No, but the values of a yes-or-no property', () => {
    expect(keysOf(/^(?:yes\b|no$)/i)).toEqual([
      'graph.filter.no',
      'graph.filter.yes',
      'pageProperty.booleanType',
      'property.booleanFalse',
      'property.booleanTrue',
    ])
  })

  it.each([
    ['op log', /\bop[ _-]?log/i],
    ['FTS', /\bfts/i],
    ['ULID', /ulid/i],
    ['materializer', /materiali[sz]/i],
    ['soft-delete', /soft[ -]?delet/i],
    ['localStorage', /localstorage/i],
    ['purge', /purg/i],
    ['peer', /(?<!\{\{)\bpeers?\b/i],
    ['op type', /\bop(?:eration)? types?\b/i],
  ])('no English text says %s', (_word, pattern) => {
    expect(keysOf(pattern)).toEqual([])
  })
})
