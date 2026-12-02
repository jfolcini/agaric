// @vitest-environment jsdom
// Pinned to jsdom like the rest of the Radix-Popover filter-form family (see
// HasTagFilterForm.test.tsx): happy-dom trips axe on Radix focus-guard sentinels.

/**
 * Tests for SourcePageFilterForm — Add filter's Source page category: an
 * is / is not operator and a page picked from a searchable list of the
 * references' source pages. The Add filter flow around it (Apply, the pill,
 * the flip) is in BacklinkFilterBuilder.test.tsx.
 */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { describe, expect, it } from 'vitest'

import { axe } from '@/__tests__/helpers/axe'
import {
  type SourcePageOption,
  SourcePageFilterForm,
} from '@/components/backlink-filter/categories/SourcePageFilterForm'
import type { FilterFormHandle } from '@/components/backlink-filter/categories/types'

const samplePages: SourcePageOption[] = [
  { pageId: 'P2', pageTitle: 'Beta Page', blockCount: 3 },
  { pageId: 'P1', pageTitle: 'Alpha Page', blockCount: 5 },
  { pageId: 'P3', pageTitle: null, blockCount: 1 },
]

function renderForm(sourcePages: SourcePageOption[] = samplePages) {
  const ref = createRef<FilterFormHandle>()
  const view = render(<SourcePageFilterForm ref={ref} sourcePages={sourcePages} />)
  return { ...view, ref }
}

/** The list rows in order, as their visible text. */
function rowTexts(): string[] {
  return [...document.querySelectorAll('.source-page-filter-item')].map((b) => b.textContent ?? '')
}

describe('SourcePageFilterForm', () => {
  it('starts on "is" with no page picked', () => {
    const { ref } = renderForm()

    expect(screen.getByRole('button', { name: 'Select page' })).toBeInTheDocument()
    expect(ref.current?.getState()).toEqual({ sourcePageId: '', sourcePageExclude: false })
  })

  it('lists the source pages, most references first, an untitled one as Untitled', async () => {
    const user = userEvent.setup()
    renderForm()

    await user.click(screen.getByRole('button', { name: 'Select page' }))

    expect(rowTexts()).toEqual(['Alpha Page(5)', 'Beta Page(3)', 'Untitled(1)'])
  })

  it('narrows the list to the titles matching the search', async () => {
    const user = userEvent.setup()
    renderForm()

    await user.click(screen.getByRole('button', { name: 'Select page' }))
    await user.type(screen.getByLabelText('Search source pages'), 'beta')

    expect(rowTexts()).toEqual(['Beta Page(3)'])
  })

  // Unicode-aware fold: Turkish / accented titles match their ASCII-typed queries.
  it('matches Turkish İstanbul when the query is lowercase istanbul', async () => {
    const user = userEvent.setup()
    renderForm([
      { pageId: 'P1', pageTitle: 'İstanbul trip', blockCount: 5 },
      { pageId: 'P2', pageTitle: 'Ankara', blockCount: 3 },
    ])

    await user.click(screen.getByRole('button', { name: 'Select page' }))
    await user.type(screen.getByLabelText('Search source pages'), 'istanbul')

    expect(rowTexts()).toEqual(['İstanbul trip(5)'])
  })

  it('says so when no page matches the search', async () => {
    const user = userEvent.setup()
    renderForm()

    await user.click(screen.getByRole('button', { name: 'Select page' }))
    await user.type(screen.getByLabelText('Search source pages'), 'zzz')

    expect(rowTexts()).toEqual([])
    expect(screen.getByText('No pages found')).toBeInTheDocument()
  })

  it('picking a page closes the list, names it on the button and hands it to Apply', async () => {
    const user = userEvent.setup()
    const { ref } = renderForm()

    await user.click(screen.getByRole('button', { name: 'Select page' }))
    await user.click(screen.getByRole('button', { name: /^Beta Page/ }))

    await waitFor(() => {
      expect(screen.queryByLabelText('Search source pages')).not.toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'Beta Page' })).toBeInTheDocument()
    expect(ref.current?.getState()).toEqual({ sourcePageId: 'P2', sourcePageExclude: false })
  })

  it('"is not" makes the picked page an exclude', async () => {
    const user = userEvent.setup()
    const { ref } = renderForm()

    await user.selectOptions(screen.getByLabelText('Comparison operator'), 'is-not')
    await user.click(screen.getByRole('button', { name: 'Select page' }))
    await user.click(screen.getByRole('button', { name: /^Alpha Page/ }))

    expect(ref.current?.getState()).toEqual({ sourcePageId: 'P1', sourcePageExclude: true })
  })

  it('has no a11y violations, closed and with the list open', async () => {
    const user = userEvent.setup()
    const { container } = renderForm()
    expect(await axe(container)).toHaveNoViolations()

    await user.click(screen.getByRole('button', { name: 'Select page' }))
    const list = await screen.findByRole('dialog', { name: 'Filter by source page' })
    await waitFor(async () => {
      expect(await axe(list)).toHaveNoViolations()
    })
  })
})
