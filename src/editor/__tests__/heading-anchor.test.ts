/**
 * Same-page anchor links: the GitHub slug of a heading, the slug a `#slug`
 * href names, and the jump to the heading, in an attachment's preview or among
 * the heading blocks of the page.
 */

import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'

import { anchorSlug, headingSlug, scrollToAnchor } from '@/editor/heading-anchor'
import { logger } from '@/lib/logger'
import { __resetBlockCommandBus, registerBlockCommandTarget } from '@/stores/block-command-bus'
import type { PageBlockState } from '@/stores/page-blocks-types'

let scrollIntoView: MockInstance<Element['scrollIntoView']>

beforeEach(() => {
  scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
})

afterEach(() => {
  scrollIntoView.mockRestore()
  __resetBlockCommandBus()
  document.body.innerHTML = ''
})

describe('headingSlug', () => {
  it('lower-cases, drops punctuation and hyphenates each space, as GitHub does', () => {
    expect(headingSlug('Action items')).toBe('action-items')
    expect(headingSlug('  Q3 plan: risks & next steps!  ')).toBe('q3-plan-risks--next-steps')
    expect(headingSlug('Décisions_prises')).toBe('décisions_prises')
  })
})

describe('anchorSlug', () => {
  it('reads the decoded, lower-cased slug of a `#slug` href', () => {
    expect(anchorSlug('#action-items')).toBe('action-items')
    expect(anchorSlug('#D%C3%A9cisions')).toBe('décisions')
    expect(anchorSlug('#100%')).toBe('100%')
  })

  it('is null for any other href', () => {
    expect(anchorSlug('#')).toBeNull()
    expect(anchorSlug('https://example.com/#action-items')).toBeNull()
    expect(anchorSlug('attachment:01ATT0000000000000000AT01')).toBeNull()
  })
})

describe('scrollToAnchor', () => {
  it('scrolls to the heading of the preview the link sits in', () => {
    document.body.innerHTML = `
      <div data-anchor-scope>
        <h2>Agenda</h2><a id="link">Action items</a>
        <h2>Action items</h2>
      </div>
      <h2>Action items</h2>`
    const link = document.getElementById('link') as Element

    expect(scrollToAnchor('action-items', link)).toBe(true)

    const target = document.querySelectorAll('h2')[1]
    expect(scrollIntoView.mock.contexts).toEqual([target])
    // At the top, and in one jump.
    expect(scrollIntoView.mock.calls).toEqual([[{ block: 'start' }]])
  })

  it('scrolls to the row of the page heading block the slug names', () => {
    document.body.innerHTML = `
      <ul>
        <li data-block-id="AGENDA"><a id="link">Action items</a></li>
        <li data-block-id="NOTES">Action items</li>
        <li data-block-id="HEADING">Action items</li>
      </ul>`
    const blocks = [
      { id: 'AGENDA', content: '[Action items](#action-items)' },
      { id: 'NOTES', content: 'Action items' },
      { id: 'HEADING', content: '## Action items' },
    ]
    const store = createStore<PageBlockState>(() => ({ blocks }) as unknown as PageBlockState)
    registerBlockCommandTarget(store, {})

    expect(scrollToAnchor('action-items', document.getElementById('link') as Element)).toBe(true)

    expect(scrollIntoView.mock.contexts).toEqual([
      document.querySelector('[data-block-id=HEADING]'),
    ])
  })

  it('scrolls to the first of two preview headings with the slug', () => {
    document.body.innerHTML = `
      <div data-anchor-scope>
        <a id="link">Action items</a>
        <h2>Action items</h2>
        <h3>Action items</h3>
      </div>`

    expect(scrollToAnchor('action-items', document.getElementById('link') as Element)).toBe(true)

    expect(scrollIntoView.mock.contexts).toEqual([document.querySelector('h2')])
  })

  it('scrolls to the first of two page heading blocks with the slug', () => {
    document.body.innerHTML = `
      <ul>
        <li data-block-id="AGENDA"><a id="link">Action items</a></li>
        <li data-block-id="FIRST">Action items</li>
        <li data-block-id="SECOND">Action items</li>
      </ul>`
    const blocks = [
      { id: 'AGENDA', content: '[Action items](#action-items)' },
      { id: 'FIRST', content: '## Action items' },
      { id: 'SECOND', content: '### Action items' },
    ]
    const store = createStore<PageBlockState>(() => ({ blocks }) as unknown as PageBlockState)
    registerBlockCommandTarget(store, {})

    expect(scrollToAnchor('action-items', document.getElementById('link') as Element)).toBe(true)

    expect(scrollIntoView.mock.contexts).toEqual([document.querySelector('[data-block-id=FIRST]')])
  })

  it('scrolls nowhere, and says so in the log, when no heading has the slug', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    document.body.innerHTML = `<div data-anchor-scope><a id="link">x</a><h2>Agenda</h2></div>`

    expect(scrollToAnchor('action-items', document.getElementById('link') as Element)).toBe(false)
    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith('heading-anchor', 'no heading has the slug', {
      slug: 'action-items',
    })
    warn.mockRestore()
  })
})
