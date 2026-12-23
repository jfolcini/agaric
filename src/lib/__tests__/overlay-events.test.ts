import { afterEach, describe, expect, it } from 'vitest'

import { isPopupOpen } from '@/lib/overlay-events'

describe('isPopupOpen', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it.each([
    ['nothing open', '<main></main>', false],
    ['a suggestion list', '<div class="suggestion-renderer"></div>', true],
    ['an open dialog', '<div role="dialog" data-state="open"></div>', true],
    ['a dialog on its way out', '<div role="dialog" data-state="closed"></div>', false],
    ['a peek the keyboard opened', '<div role="dialog" data-editor-portal=""></div>', true],
    ['a dialog that is part of the view', '<div role="dialog"></div>', false],
    ['the block menu', '<div role="menu"></div>', true],
    ['a menu on its way out', '<div role="menu" data-state="closed"></div>', false],
    ['a popover', '<div data-radix-popper-content-wrapper=""></div>', true],
    ['a link preview', '<div role="tooltip"></div>', true],
  ])('%s', (_, html, open) => {
    document.body.innerHTML = html
    expect(isPopupOpen()).toBe(open)
  })
})
