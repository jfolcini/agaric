// @vitest-environment jsdom
// Pinned to jsdom to match the rest of this Radix-Popover + cmdk `<Command>`
// filter-form family (see BacklinkFilterBuilder.test.tsx): happy-dom trips
// axe's `aria-hidden-focus` rule on Radix focus-guard sentinels and can crash
// the runner mid-render for these portal-heavy popovers.

/**
 * Tests for HasTagFilterForm — the searchable `has-tag` filter picker.
 *
 * The form owns a Radix Popover around the shared `TagSearchList` (its own
 * tests cover the debounce and the stale-response guard); these pin what the
 * form adds: the trigger label and the picked tag's id as its state.
 */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { stubInvoke } from '@/__tests__/helpers/invoke'
import { HasTagFilterForm } from '@/components/backlink-filter/categories/HasTagFilterForm'
import type { FilterFormHandle } from '@/components/backlink-filter/categories/types'
import type { TagCacheRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

/** A `TagCacheRow` as the backend returns it. */
function makeTagRow(tag_id: string, name: string): TagCacheRow {
  return { tag_id, name, usage_count: 0, updated_at: '2025-01-01T00:00:00Z' }
}

/** The only command this form fires; anything else fails by name. */
function stubTagSearch(rows: () => TagCacheRow[] | Promise<TagCacheRow[]>): void {
  stubInvoke(mockedInvoke, { list_tags_by_prefix: rows })
}

beforeEach(() => {
  vi.clearAllMocks()
  stubTagSearch(() => [])
  useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
})

describe('HasTagFilterForm — happy path', () => {
  it('surfaces tags resolved by the debounced listTagsByPrefix search', async () => {
    const user = userEvent.setup()
    stubTagSearch(() => [makeTagRow('01TAG_BETA', 'Beta'), makeTagRow('01TAG_GAMMA', 'Gamma')])

    const ref = createRef<FilterFormHandle>()
    render(<HasTagFilterForm ref={ref} tags={[{ id: '01TAG_ALPHA', name: 'Alpha' }]} />)
    expect(ref.current?.getState()).toEqual({ tagValue: '01TAG_ALPHA' })

    // tagValue defaults to the first tag, so the trigger is labelled "Alpha".
    await user.click(screen.getByRole('button', { name: 'Alpha' }))

    const searchInput = screen.getByLabelText(t('search.searchTags'))
    await user.type(searchInput, 'be')

    // The debounced IPC fires with the exact command + arg shape.
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('list_tags_by_prefix', {
        prefix: 'be',
        limit: 50,
        scope: { kind: 'active', space_id: 'SPACE_TEST' },
      })
    })

    // Resolved rows render as selectable options; picking one relabels the
    // trigger and becomes the form's state as an id.
    await user.click(await screen.findByRole('option', { name: 'Gamma' }))
    expect(screen.getByRole('button', { name: 'Gamma' })).toBeInTheDocument()
    expect(ref.current?.getState()).toEqual({ tagValue: '01TAG_GAMMA' })
  })
})

describe('HasTagFilterForm — IPC error path (#1270)', () => {
  it('logs a rejected listTagsByPrefix and shows the empty state', async () => {
    const user = userEvent.setup()
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    // The debounced search (fired on open with the empty prefix) rejects.
    stubTagSearch(() => Promise.reject(new Error('tag backend unavailable')))

    render(<HasTagFilterForm tags={[]} />)

    // tagValue is empty (no tags), so the trigger shows the placeholder label.
    await user.click(screen.getByRole('button', { name: t('backlink.selectTag') }))

    // The `.catch` logged the failure — the rejection was handled, not thrown.
    await waitFor(() => {
      expect(warnSpy).toHaveBeenCalledWith(
        'TagSearchList',
        'tag search failed',
        { prefix: '' },
        expect.any(Error),
      )
    })

    await waitFor(() => {
      expect(screen.getByText(t('search.noTagsFound'))).toBeInTheDocument()
    })
    expect(screen.queryByRole('option')).not.toBeInTheDocument()

    warnSpy.mockRestore()
  })
})

describe('HasTagFilterForm — a11y', () => {
  it('has no axe violations', async () => {
    const { container } = render(<HasTagFilterForm tags={[{ id: '01TAG_ALPHA', name: 'Alpha' }]} />)

    await waitFor(
      async () => {
        expect(await axe(container)).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })
})
