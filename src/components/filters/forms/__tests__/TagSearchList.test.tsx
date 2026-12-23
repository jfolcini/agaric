/**
 * Tests for TagSearchList — the inline tag search the agenda, Pages and
 * backlink tag filters share.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { stubInvoke } from '@/__tests__/helpers/invoke'
import { TagSearchList } from '@/components/filters/forms/TagSearchList'
import type { TagCacheRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

function tagRow(tag_id: string, name: string): TagCacheRow {
  return { tag_id, name, usage_count: 0, updated_at: '2026-01-01T00:00:00Z' }
}

const WORK = tagRow('01TAGWORK', 'work')
const WORKOUT = tagRow('01TAGWORKOUT', 'workout')
const WIKI = tagRow('01TAGWIKI', 'wiki')

function stubTagSearch(handler: (prefix: string) => TagCacheRow[] | Promise<TagCacheRow[]>): void {
  stubInvoke(mockedInvoke, {
    list_tags_by_prefix: (args) => handler((args['prefix'] as string) ?? ''),
  })
}

/** Runs the 300 ms debounce out and lets the IPC promise chain settle. */
async function settleSearch(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300)
  })
}

/** `fireEvent`, not `userEvent`: user-event's own waits hang on the fake clock. */
function typeQuery(query: string): void {
  fireEvent.change(screen.getByRole('combobox'), { target: { value: query } })
}

function optionNames(): string[] {
  return screen.getAllByRole('option').map((o) => o.textContent ?? '')
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
  stubTagSearch((prefix) => [WIKI, WORK, WORKOUT].filter((tag) => tag.name.startsWith(prefix)))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('TagSearchList', () => {
  it('lists the space tags once the debounce runs out, capped at the shared limit', async () => {
    render(<TagSearchList onSelect={vi.fn()} />)

    expect(screen.getByRole('combobox', { name: t('search.searchTags') })).toHaveFocus()
    expect(mockedInvoke).not.toHaveBeenCalled()

    await settleSearch()

    expect(mockedInvoke).toHaveBeenCalledWith('list_tags_by_prefix', {
      prefix: '',
      limit: 50,
      scope: { kind: 'active', space_id: 'SPACE_TEST' },
    })
    expect(optionNames()).toEqual(['wiki', 'work', 'workout'])
  })

  it('searches the typed prefix only after 300 ms of quiet', async () => {
    render(<TagSearchList onSelect={vi.fn()} />)
    await settleSearch()
    mockedInvoke.mockClear()

    typeQuery('w')
    typeQuery('wo')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(299)
    })
    expect(mockedInvoke).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    expect(optionNames()).toEqual(['work', 'workout'])
  })

  it('hands the picked row to onSelect', async () => {
    vi.useRealTimers()
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<TagSearchList onSelect={onSelect} />)

    await user.click(await screen.findByRole('option', { name: 'workout' }))

    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenCalledWith(WORKOUT)
  })

  it('marks the rows the caller reports as selected', async () => {
    render(<TagSearchList onSelect={vi.fn()} isSelected={(tag) => tag.name === 'work'} />)
    await settleSearch()

    expect(screen.getByRole('option', { name: 'work' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('option', { name: 'wiki' })).toHaveAttribute('aria-checked', 'false')
  })

  it('keeps the newest results when an older search resolves after it', async () => {
    const pending = new Map<string, (rows: TagCacheRow[]) => void>()
    stubTagSearch(
      (prefix) =>
        new Promise((resolve) => {
          pending.set(prefix, resolve)
        }),
    )
    render(<TagSearchList onSelect={vi.fn()} />)

    typeQuery('w')
    await settleSearch()
    typeQuery('wo')
    await settleSearch()
    expect([...pending.keys()]).toEqual(['w', 'wo'])

    await act(async () => {
      pending.get('wo')?.([WORK, WORKOUT])
    })
    // Capped at the limit, the older answer lacks rows the newer one has.
    await act(async () => {
      pending.get('w')?.([WIKI, WORK])
    })

    expect(optionNames()).toEqual(['work', 'workout'])
  })

  it('drops the rows the typed text rules out before the new search answers', async () => {
    render(<TagSearchList onSelect={vi.fn()} />)
    const spinner = () => document.querySelector('.animate-spin')
    expect(spinner()).toBeInTheDocument()
    await settleSearch()
    expect(spinner()).not.toBeInTheDocument()

    typeQuery('WO ')
    expect(optionNames()).toEqual(['work', 'workout'])
    expect(spinner()).not.toBeInTheDocument()

    typeQuery('x')
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
    expect(spinner()).toBeInTheDocument()
    expect(screen.queryByText(t('search.noTagsFound'))).not.toBeInTheDocument()

    await settleSearch()
    expect(spinner()).not.toBeInTheDocument()
    expect(screen.getByText(t('search.noTagsFound'))).toBeInTheDocument()
  })

  it.each([
    ['before', 0],
    ['after', 300],
  ])(
    'does not report "none" when the answer to older text arrives %s the new search starts',
    async (_when, wait) => {
      const pending = new Map<string, (rows: TagCacheRow[]) => void>()
      stubTagSearch((prefix) => new Promise((resolve) => pending.set(prefix, resolve)))
      render(<TagSearchList onSelect={vi.fn()} />)
      await settleSearch()

      typeQuery('wo')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(wait)
        pending.get('')?.([WIKI])
      })

      expect(screen.queryByText(t('search.noTagsFound'))).not.toBeInTheDocument()
    },
  )

  it('logs a failed search and shows the empty state', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    stubTagSearch(() => Promise.reject(new Error('tag backend unavailable')))
    render(<TagSearchList onSelect={vi.fn()} />)

    await settleSearch()

    expect(warn).toHaveBeenCalledWith(
      'TagSearchList',
      'tag search failed',
      { prefix: '' },
      expect.any(Error),
    )
    expect(screen.getByText(t('search.noTagsFound'))).toBeInTheDocument()
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
    warn.mockRestore()
  })

  it('has no axe violations with results listed', async () => {
    vi.useRealTimers()
    const { container } = render(
      <TagSearchList onSelect={vi.fn()} isSelected={(tag) => tag.name === 'work'} />,
    )
    expect(await screen.findByRole('option', { name: 'work' })).toBeInTheDocument()

    expect(await axe(container)).toHaveNoViolations()
  })
})
