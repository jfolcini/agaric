/**
 * A dialog's buttons are *Cancel* and the title's verb, never *Yes* or *No*
 * (docs/UX.md § Button hierarchy).
 */

import { describe, expect, it } from 'vitest'

import { i18n } from '@/lib/i18n'

describe('confirm buttons', () => {
  it('no English text starts with Yes or is No, but the values of a yes-or-no property', () => {
    const texts = Object.entries(
      i18n.getResourceBundle('en', 'translation') as Record<string, string>,
    )
    expect(texts.length).toBeGreaterThan(1000)

    expect(
      texts
        .filter(([, text]) => /^(?:yes\b|no$)/i.test(text))
        .map(([key]) => key)
        .toSorted(),
    ).toEqual([
      'graph.filter.no',
      'graph.filter.yes',
      'property.booleanFalse',
      'property.booleanTrue',
    ])
  })
})
