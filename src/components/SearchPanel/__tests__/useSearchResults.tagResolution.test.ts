/**
 * Tests for the useSearchResults × useTagResolution interaction.
 *
 * Pins the three behaviours the issue demands at the level where the
 * bug lived (the query gate + the filter-param projection):
 *  1. Mixed query + unresolvable tag (`meeting tag:#typo`) → the search
 *     fires WITH the matches-nothing sentinel, never as an unfiltered
 *     FTS query for "meeting".
 *  2. While tag resolution is in flight the search is HELD — zero
 *     `searchBlocks` calls, so no transient unfiltered flash.
 *  3. A valid tag resolves → the search fires with the resolved id, and
 *     the FIRST call already carries it.
 *
 * The AST comes from the real `parse()` so the test exercises the real
 * tagNames projection; the IPC layer is mocked at the `lib/tauri`
 * wrapper (same pattern as useAliasResolution.test.ts).
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/ipc-helpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ipc-helpers')>()
  return {
    ...actual,
    searchBlocks: vi.fn(),
  }
})

// `useTagResolution` calls `commands.listAllTagsInSpace` directly (the
// space's own list) and unwraps the `Result` envelope, so the mock backs the
// `commands.*` surface and resolves the `{ status: 'ok', data }` shape.
const mockedListTags = vi.hoisted(() => vi.fn())
const mockBatchResolve = vi.hoisted(() => vi.fn())
const mockResolvePageTitle = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      listAllTagsInSpace: (...args: unknown[]) =>
        mockedListTags(...args).then((data: unknown) => ({ status: 'ok', data })),
      batchResolve: mockBatchResolve,
      resolvePageTitle: mockResolvePageTitle,
    },
  }
})

import { UNRESOLVED_TAG_SENTINEL } from '@/components/SearchPanel/searchFilterParams'
import { useSearchResults } from '@/components/SearchPanel/useSearchResults'
import type { TagCacheRow } from '@/lib/bindings'
import { searchBlocks } from '@/lib/ipc-helpers'
import { parse } from '@/lib/search-query'

const mockedSearchBlocks = vi.mocked(searchBlocks)

const emptyPage = { items: [], next_cursor: null, has_more: false, total_count: null }
const toggles = { caseSensitive: false, wholeWord: false, isRegex: false }

const wipTag: TagCacheRow = {
  tag_id: 'TAG_WIP',
  name: 'wip',
  usage_count: 1,
  updated_at: '2026-01-01T00:00:00Z',
}

function renderSearch(query: string) {
  // Parse once, outside the hook render, so `debouncedAst` stays
  // referentially stable across re-renders (mirrors SearchPanel's memo).
  const debouncedAst = parse(query)
  return renderHook(() =>
    useSearchResults({
      debouncedAst,
      debouncedQuery: query,
      currentSpaceId: 'SPACE_A',
      spaceIsReady: true,
      toggles,
    }),
  )
}

/** All `searchBlocks` payloads observed so far. */
function searchPayloads() {
  return mockedSearchBlocks.mock.calls.map((c) => c[0])
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  mockedSearchBlocks.mockResolvedValue(emptyPage)
  mockBatchResolve.mockResolvedValue({ status: 'ok', data: [] })
})

describe('useSearchResults — tag resolution gating (#717)', () => {
  it('mixed query + unresolvable tag fires with the sentinel, never unfiltered', async () => {
    // The tag name resolves to nothing (typo'd / nonexistent tag).
    mockedListTags.mockResolvedValue([])

    renderSearch('meeting tag:#typo')

    await waitFor(() => {
      expect(mockedSearchBlocks).toHaveBeenCalled()
    })
    // EVERY call must carry the matches-nothing sentinel: the old
    // behaviour sent `tagIds: undefined` and returned all FTS matches
    // for "meeting" while the tag chip rendered as active.
    for (const payload of searchPayloads()) {
      expect(payload.tagIds).toEqual([UNRESOLVED_TAG_SENTINEL])
      expect(payload.query).toBe('meeting')
    }
  })

  it('holds the search while tag resolution is in flight (no unfiltered flash)', async () => {
    let resolveLookup!: (tags: TagCacheRow[]) => void
    mockedListTags.mockReturnValue(
      new Promise<TagCacheRow[]>((resolve) => {
        resolveLookup = resolve
      }),
    )

    renderSearch('meeting tag:#wip')

    // Give any (wrong) eager fetch a chance to fire before asserting.
    await act(async () => {
      await Promise.resolve()
    })
    expect(mockedSearchBlocks).not.toHaveBeenCalled()

    await act(async () => {
      resolveLookup([wipTag])
    })

    await waitFor(() => {
      expect(mockedSearchBlocks).toHaveBeenCalled()
    })
    // The FIRST call already carries the resolved id — there was never an
    // unfiltered intermediate.
    expect(searchPayloads()[0]?.tagIds).toEqual(['TAG_WIP'])
    expect(searchPayloads()[0]?.query).toBe('meeting')
  })

  it('applies the resolved tag id once resolution settles', async () => {
    mockedListTags.mockResolvedValue([wipTag])

    renderSearch('meeting tag:#wip')

    await waitFor(() => {
      expect(mockedSearchBlocks).toHaveBeenCalled()
    })
    for (const payload of searchPayloads()) {
      expect(payload.tagIds).toEqual(['TAG_WIP'])
    }
  })

  it('a query without tag filters fires immediately and untouched', async () => {
    renderSearch('meeting')

    await waitFor(() => {
      expect(mockedSearchBlocks).toHaveBeenCalled()
    })
    expect(mockedListTags).not.toHaveBeenCalled()
    expect(searchPayloads()[0]?.tagIds).toBeUndefined()
    expect(searchPayloads()[0]?.query).toBe('meeting')
  })
})

describe('useSearchResults — a page named in the query', () => {
  const PAGE = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
  const links = { type: 'Leaf', primitive: { type: 'LinksTo', target: PAGE } }

  it('holds the search until the title is looked up, then sends the page id', async () => {
    let found!: (row: unknown) => void
    mockResolvePageTitle.mockReturnValue(new Promise((resolve) => (found = resolve)))
    renderSearch('links-to:[[Ursula K. Le Guin]]')

    await waitFor(() => expect(mockResolvePageTitle).toHaveBeenCalledTimes(1))
    expect(mockResolvePageTitle.mock.calls[0]?.[0]).toBe('Ursula K. Le Guin')
    expect(mockedSearchBlocks).not.toHaveBeenCalled()

    await act(async () => found({ status: 'ok', data: { page_id: PAGE } }))
    await waitFor(() => expect(mockedSearchBlocks).toHaveBeenCalled())
    expect(searchPayloads()[0]?.filterExpr).toEqual({ type: 'And', children: [links] })
  })

  it.each([
    ['a title no page has', () => ({ status: 'ok', data: { page_id: null } })],
    ['a failed lookup', () => ({ status: 'error', error: { kind: 'internal', message: 'down' } })],
  ])('finds nothing for %s, not every block', async (_name, answer) => {
    mockResolvePageTitle.mockImplementation(async () => answer())
    renderSearch('links-to:[[Nobody]]')

    await waitFor(() => expect(mockedSearchBlocks).toHaveBeenCalled())
    for (const payload of searchPayloads()) {
      expect(payload.filterExpr).toEqual({
        type: 'And',
        children: [{ type: 'Or', children: [] }],
      })
    }
  })

  it('looks up the page of a changed query', async () => {
    mockResolvePageTitle.mockImplementation(async (title: string) => ({
      status: 'ok',
      data: { page_id: title === 'Ursula' ? PAGE : null },
    }))
    const { rerender } = renderHook(
      ({ ast }) =>
        useSearchResults({
          debouncedAst: ast,
          debouncedQuery: ast.freeText,
          currentSpaceId: 'SPACE_A',
          spaceIsReady: true,
          toggles,
        }),
      { initialProps: { ast: parse('links-to:[[Nobody]]') } },
    )
    await waitFor(() => expect(mockedSearchBlocks).toHaveBeenCalled())
    rerender({ ast: parse('links-to:[[Ursula]]') })
    await waitFor(() =>
      expect(searchPayloads().at(-1)?.filterExpr).toEqual({ type: 'And', children: [links] }),
    )
  })

  it('looks nothing up for an id', async () => {
    renderSearch(`NOT links-to:[[${PAGE}]]`)
    await waitFor(() => expect(mockedSearchBlocks).toHaveBeenCalled())
    expect(mockResolvePageTitle).not.toHaveBeenCalled()
    expect(searchPayloads()[0]?.filterExpr).toEqual({ type: 'Not', child: links })
  })
})

describe('useSearchResults — not-tag: resolution', () => {
  it('holds the search while a not-tag: name resolves, then excludes its id', async () => {
    let resolveLookup!: (tags: TagCacheRow[]) => void
    mockedListTags.mockReturnValue(
      new Promise<TagCacheRow[]>((resolve) => {
        resolveLookup = resolve
      }),
    )

    renderSearch('meeting not-tag:#wip')

    await act(async () => {
      await Promise.resolve()
    })
    expect(mockedSearchBlocks).not.toHaveBeenCalled()

    await act(async () => {
      resolveLookup([wipTag])
    })

    await waitFor(() => {
      expect(mockedSearchBlocks).toHaveBeenCalled()
    })
    expect(searchPayloads()[0]?.excludedTagIds).toEqual(['TAG_WIP'])
    expect(searchPayloads()[0]?.tagIds).toBeUndefined()
  })

  it('excludes the tags nested under a name no tag holds, and nothing for an unknown name', async () => {
    mockedListTags.mockResolvedValue([
      { ...wipTag, tag_id: 'TAG_WEB', name: 'projects/web' },
      { ...wipTag, tag_id: 'TAG_API', name: 'projects/api' },
    ])

    renderSearch('meeting not-tag:#projects not-tag:#typo')

    await waitFor(() => {
      expect(mockedSearchBlocks).toHaveBeenCalled()
    })
    for (const payload of searchPayloads()) {
      expect(payload.excludedTagIds).toEqual(['TAG_WEB', 'TAG_API'])
      expect(payload.tagIds).toBeUndefined()
    }
  })

  it('compiles a not-tag: in an OR query to the complement of its resolved tag', async () => {
    mockedListTags.mockResolvedValue([wipTag])

    renderSearch('state:DONE OR not-tag:#wip')

    await waitFor(() => {
      expect(mockedSearchBlocks).toHaveBeenCalled()
    })
    expect(searchPayloads()[0]?.filterExpr).toEqual({
      type: 'Or',
      children: [
        {
          type: 'Leaf',
          primitive: { type: 'State', values: ['DONE'], is_null: false, exclude: false },
        },
        { type: 'Not', child: { type: 'Leaf', primitive: { type: 'Tag', tag: 'TAG_WIP' } } },
      ],
    })
  })
})
