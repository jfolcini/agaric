/**
 * Tests for SearchPanel — the palette→panel
 * `pendingViewQuery` handoff.
 *
 * SearchPanel's mount effect reads
 * `useCommandPaletteStore.getState().pendingViewQuery`:
 *  - non-null AND length > 0 → seed input + debouncedQuery + `searched`,
 *    fire the search, then clear the slot;
 * `''` (empty-string escalation seed) → seed nothing but
 *    STILL clear the slot.
 *
 * Unlike the capped test, we do NOT mock `useSearchResults`; the real hook
 * runs against the `invoke` / `../../lib/tauri` stub so we can assert the IPC
 * fired (or didn't).
 */

import { invoke } from '@tauri-apps/api/core'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { emptyPage } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'
import { SearchPanel } from '@/components/SearchPanel'
import { t } from '@/lib/i18n'
import { queryClient } from '@/lib/query-client'
import { useNavigationStore } from '@/stores/navigation'
import { useSearchHistoryStore } from '@/stores/search-history'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'

// Mirror the main SearchPanel.test.tsx virtualizer mock.
vi.mock('@tanstack/react-virtual', () => mockReactVirtual())

// Mock resolvePageByAlias separately so alias-resolution calls don't
// consume values from the FIFO invoke mock queue.
const mockResolvePageByAlias = vi.hoisted(() => vi.fn().mockResolvedValue(null))
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      resolvePageByAlias: (...args: unknown[]) =>
        mockResolvePageByAlias(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

const mockedInvoke = vi.mocked(invoke)

beforeEach(() => {
  vi.clearAllMocks()
  mockedInvoke.mockImplementation(mockInvokeCommands({ search_blocks: () => emptyPage }))
  localStorage.clear()
  // The migrated useSearchResults drives the module-level singleton queryClient;
  // clear it between tests so cached search entries can't bleed across cases.
  queryClient.clear()
  mockResolvePageByAlias.mockResolvedValue(null)
  useNavigationStore.setState({
    currentView: 'search',
    selectedBlockId: null,
  })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [], label: '' }],
    activeTabIndex: 0,
  })
  useSearchHistoryStore.setState({ bySpace: {}, historyEnabled: true })
  // Phase 2 — seed the SpaceStore so the render gets past the skeleton.
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [
      { id: 'SPACE_TEST', name: 'Test', accent_color: null },
      { id: 'SPACE_OTHER', name: 'Other', accent_color: null },
    ],
    isReady: true,
  })
})

afterEach(() => {
  vi.useRealTimers()
  // Reset the transient handoff slot so tests don't bleed.
  useCommandPaletteStore.setState({ pendingViewQuery: null })
})

describe('SearchPanel — pendingViewQuery handoff', () => {
  it('seeds the input and fires the search for a non-empty handoff, then clears the slot', async () => {
    // The palette wrote a handoff query before the panel mounts.
    useCommandPaletteStore.setState({ pendingViewQuery: 'hello' })

    render(<SearchPanel />)

    // (a) the input value is seeded from the handoff slot.
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder')) as HTMLInputElement
    await waitFor(() => {
      expect(input.value).toBe('hello')
    })

    // (b) the search IPC fired with the handoff query.
    await waitFor(() => {
      const searchCall = mockedInvoke.mock.calls.find(([cmd]) => cmd === 'search_blocks')
      expect(searchCall).toBeDefined()
      expect((searchCall?.[1] as { query: string } | undefined)?.query).toBe('hello')
    })

    // (c) the transient slot is consumed exactly once.
    expect(useCommandPaletteStore.getState().pendingViewQuery).toBeNull()
  })

  it('an empty-string handoff drops the query retained from the last visit', () => {
    const { unmount } = render(<SearchPanel />)
    fireEvent.change(screen.getByPlaceholderText(t('search.searchPlaceholder')), {
      target: { value: 'kept' },
    })
    unmount()
    useCommandPaletteStore.setState({ pendingViewQuery: '' })

    render(<SearchPanel />)

    expect(screen.getByPlaceholderText(t('search.searchPlaceholder'))).toHaveValue('')
  })

  it('clears the slot but seeds nothing for an empty-string handoff', async () => {
    // The "Search everywhere" command writes `''` to land the
    // user on this panel with a clean input. Slot must still be cleared.
    useCommandPaletteStore.setState({ pendingViewQuery: '' })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder')) as HTMLInputElement
    expect(input.value).toBe('')

    // The slot is cleared even though nothing was seeded.
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().pendingViewQuery).toBeNull()
    })

    // No search fired (empty seed means an empty query → disabled query).
    expect(mockedInvoke.mock.calls.some(([cmd]) => cmd === 'search_blocks')).toBe(false)
  })

  it('has no a11y violations on the seeded panel', async () => {
    useCommandPaletteStore.setState({ pendingViewQuery: 'hello' })
    const { container } = render(<SearchPanel />)
    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })
})
