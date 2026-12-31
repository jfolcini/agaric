/**
 * Tests for TagsModeBody — error-path coverage.
 *
 * The tags-mode body debounces `searchBlocks({ blockTypeFilter:
 * 'tag' })`. On a non-cancellation rejection it must surface a
 * once-per-session failure toast (`notify.error`) rather than swallow
 * the failure. These tests cover both the rejection path and the
 * happy-path render.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { PALETTE_DEBOUNCE_MS, TAGS_QUERY_LIMIT } from '@/components/palette/constants'
import { TagsModeBody } from '@/components/palette/TagsModeBody'
import { Command, CommandList } from '@/components/ui/command'
import type { TagCacheRow } from '@/lib/bindings'
import { searchBlocks } from '@/lib/ipc-helpers'
import { notify } from '@/lib/notify'
import { useSpaceStore } from '@/stores/space'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'

vi.mock('@/lib/ipc-helpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ipc-helpers')>()
  return { ...actual, searchBlocks: vi.fn() }
})

vi.mock('@/lib/notify', () => ({
  notify: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

const mockSearch = vi.mocked(searchBlocks)
const mockNotify = vi.mocked(notify)

// A non-cancellation thrown value — `isCancellation` only matches
// `{ kind: 'cancelled' }`, so a bare Error takes the real-failure path.
const realFailure = new Error('search backend down')

function renderBody(
  onEscalate: (query: string) => void = vi.fn(),
  currentSpaceId: string | null = 'space-1',
  allTags: readonly TagCacheRow[] = [],
  onAnswer: (query: string | null) => void = vi.fn(),
) {
  // The search effect only fires once the space store is ready.
  useSpaceStore.setState({ currentSpaceId, isReady: true })
  const t = ((key: string) => key) as never
  // TagsModeBody renders cmdk `CommandGroup`/`CommandItem`/`CommandEmpty`
  // primitives, which sit in the palette's `Command` root and its listbox.
  return render(
    <Command label="Palette">
      <CommandList>
        <TagsModeBody allTags={allTags} onEscalate={onEscalate} onAnswer={onAnswer} t={t} />
      </CommandList>
    </Command>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  // Nothing typed asks the search nothing.
  useCommandPaletteStore.setState({ query: 'tag' })
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('TagsModeBody', () => {
  it('renders matched tags when searchBlocks resolves', async () => {
    mockSearch.mockResolvedValue({
      items: [{ id: 'b1', content: 'urgent' } as never],
    } as never)
    renderBody()
    await screen.findByTestId('palette-tag-b1')
    expect(mockSearch).toHaveBeenCalled()
    expect(mockNotify.error).not.toHaveBeenCalled()
  })

  it('has no a11y violations with matched tags', async () => {
    mockSearch.mockResolvedValue({
      items: [{ id: 'b1', content: 'urgent' } as never],
    } as never)
    const { container } = renderBody()
    await screen.findByTestId('palette-tag-b1')
    expect(await axe(container)).toHaveNoViolations()
  })

  // A multi-word tag escalates as one `tag:` chip, not `tag:#my`
  // plus the free text `tag`.
  it('quotes a spaced tag name when escalating to search', async () => {
    mockSearch.mockResolvedValue({
      items: [{ id: 'b1', content: 'my tag' } as never],
    } as never)
    const onEscalate = vi.fn()
    renderBody(onEscalate)
    fireEvent.click(await screen.findByTestId('palette-tag-b1'))
    expect(onEscalate).toHaveBeenCalledWith('tag:#"my tag"')
  })

  // #1270 error-path: a rejected (non-cancellation) tag search must
  // surface a failure toast, not be silently swallowed.
  it('surfaces a failure toast when searchBlocks rejects', async () => {
    mockSearch.mockRejectedValue(realFailure)
    renderBody()
    await waitFor(() => {
      expect(mockNotify.error).toHaveBeenCalled()
    })
    expect(screen.getByTestId('palette-tags-empty')).toBeInTheDocument()
  })

  it('lists the most used tags until something is typed', () => {
    useCommandPaletteStore.setState({ query: '' })
    const tag = (name: string, usage_count: number): TagCacheRow => ({
      tag_id: name,
      name,
      usage_count,
      updated_at: '2026-01-01T00:00:00Z',
    })
    const many = Array.from({ length: TAGS_QUERY_LIMIT }, (_, i) => tag(`rare-${i}`, 1))
    renderBody(vi.fn(), 'space-1', [...many, tag('work', 2), tag('garden', 7), tag('car', 2)])
    const names = screen.getAllByRole('option').map((row) => row.textContent)
    expect(names).toHaveLength(TAGS_QUERY_LIMIT)
    expect(names.slice(0, 4)).toEqual(['garden', 'car', 'work', 'rare-0'])
    expect(mockSearch).not.toHaveBeenCalled()
  })

  it('shows the welcome text when there is no space to search', () => {
    useCommandPaletteStore.setState({ query: '' })
    renderBody(vi.fn(), null)
    expect(screen.getByTestId('palette-tags-empty')).toHaveTextContent('palette.tagsWelcomeEmpty')
    expect(mockSearch).not.toHaveBeenCalled()
  })

  it('answers what is typed with no tags when there is no space to search', async () => {
    useCommandPaletteStore.setState({ query: '#plan' })
    const onAnswer = vi.fn()
    renderBody(vi.fn(), null, [], onAnswer)
    await waitFor(() => expect(onAnswer).toHaveBeenLastCalledWith('#plan'))
    expect(screen.getByTestId('palette-tags-empty')).toHaveTextContent('palette.tagsNoResults')
    expect(mockSearch).not.toHaveBeenCalled()
  })

  describe('while a newer query is on its way', () => {
    type SearchPage = Awaited<ReturnType<typeof searchBlocks>>
    const found = (...names: string[]) =>
      ({ items: names.map((name) => ({ id: name, content: name })) }) as unknown as SearchPage

    /** Settles the search the typed query starts, once `resolve` is called for it. */
    function deferSearches(): Map<string, (page: SearchPage) => void> {
      const pending = new Map<string, (page: SearchPage) => void>()
      mockSearch.mockImplementation(
        ({ query }) => new Promise((resolve) => pending.set(query, resolve)),
      )
      return pending
    }
    async function typeAndWait(query: string, ms: number): Promise<void> {
      act(() => useCommandPaletteStore.getState().setQuery(query))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms)
      })
    }
    const rowNames = () => screen.queryAllByRole('option').map((row) => row.textContent)

    beforeEach(() => {
      vi.useFakeTimers()
      useCommandPaletteStore.setState({ query: '' })
    })
    afterEach(() => {
      vi.useRealTimers()
      useCommandPaletteStore.setState({ query: '' })
    })

    it('keeps only the rows the typed text is in, and says "none" only once it is answered', async () => {
      const pending = deferSearches()
      renderBody()
      await typeAndWait('wor', PALETTE_DEBOUNCE_MS)
      expect(screen.queryByTestId('palette-tags-empty')).not.toBeInTheDocument()
      const answer = found('work', 'Homework')
      answer.items.push({ id: 'unnamed', content: null } as (typeof answer.items)[number])
      await act(async () => pending.get('wor')?.(answer))
      expect(rowNames()).toEqual(['work', 'Homework', 'palette.tagsUnnamed'])

      await typeAndWait('e', 0)
      expect(rowNames()).toEqual(['Homework'])

      await typeAndWait('zeb', 0)
      expect(rowNames()).toEqual([])
      expect(screen.queryByTestId('palette-tags-empty')).not.toBeInTheDocument()
      await typeAndWait('zeb', PALETTE_DEBOUNCE_MS)
      expect(screen.queryByTestId('palette-tags-empty')).not.toBeInTheDocument()

      await act(async () => pending.get('zeb')?.(found()))
      expect(screen.getByTestId('palette-tags-empty')).toHaveTextContent('palette.tagsNoResults')
    })

    it('lists what the search answered even where the typed text is not in the name', async () => {
      const pending = deferSearches()
      renderBody()
      await typeAndWait('work OR home', PALETTE_DEBOUNCE_MS)
      await act(async () => pending.get('work OR home')?.(found('work', 'home')))
      expect(rowNames()).toEqual(['work', 'home'])
    })

    const used = (name: string, usage_count: number): TagCacheRow => ({
      tag_id: name,
      name,
      usage_count,
      updated_at: '2026-01-01T00:00:00Z',
    })

    it('puts the tag of the very name first, also one used too little to be listed', async () => {
      deferSearches()
      const many = Array.from({ length: TAGS_QUERY_LIMIT }, (_, i) => used(`workshop-${i}`, 9))
      renderBody(vi.fn(), 'space-1', [...many, used('Work', 1)])
      await typeAndWait('work', 0)
      expect(rowNames()).toHaveLength(TAGS_QUERY_LIMIT + 1)
      expect(rowNames()[0]).toBe('Work')
    })

    it('keeps the tag of the very name first when the answer ranks it lower', async () => {
      const pending = deferSearches()
      renderBody(vi.fn(), 'space-1', [used('threads', 5), used('chrome', 4), used('hr', 1)])
      await typeAndWait('hr', PALETTE_DEBOUNCE_MS)
      await act(async () => pending.get('hr')?.(found('threads', 'chrome', 'hr')))
      expect(rowNames()).toEqual(['hr', 'threads', 'chrome'])
    })

    it('goes back to the most used tags once an answered text is cleared', async () => {
      const pending = deferSearches()
      renderBody(vi.fn(), 'space-1', [used('garden', 3), used('work', 2)])
      await typeAndWait('work', PALETTE_DEBOUNCE_MS)
      await act(async () => pending.get('work')?.(found('work')))
      await typeAndWait('', PALETTE_DEBOUNCE_MS)
      await typeAndWait('gar', PALETTE_DEBOUNCE_MS)
      expect(rowNames()).toEqual(['garden'])
    })

    it('ignores an older answer that arrives after the newer one', async () => {
      const pending = deferSearches()
      renderBody()
      await typeAndWait('wor', PALETTE_DEBOUNCE_MS)
      await typeAndWait('work', PALETTE_DEBOUNCE_MS)
      await act(async () => pending.get('work')?.(found('work')))
      await act(async () => pending.get('wor')?.(found('work', 'worry')))
      expect(rowNames()).toEqual(['work'])
    })
  })
})
