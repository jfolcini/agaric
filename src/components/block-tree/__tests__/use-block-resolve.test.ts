/**
 * Tests for useBlockResolve hook — resolve callbacks, picker search, and page creation.
 *
 * Validates:
 * - resolveBlockTitle / resolveBlockStatus (cache hit & fallback)
 * - resolveTagName / resolveTagStatus (cache hit & fallback)
 * - All four resolve callbacks re-create when store version changes
 * - searchTags delegates to listAllTagsInSpace (space-scoped) and maps results
 * - searchPages short-query path (cache + fallback to listAllPagesInSpace)
 * - searchPages long-query path (cached titles ranked, then what only FTS finds)
 * - searchPages "Create new" option logic
 * - onCreatePage creates block, updates store, and updates pagesListRef
 */

import { act, renderHook } from '@testing-library/react'
import { Parentheses } from 'lucide-react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The hook now calls generated `commands.*` directly, so
// mocking only the hand-written wrapper no longer intercepts anything. Mock
// the bindings surface instead, resolving the same typed-result envelope
// `unwrap` expects (mirrors `use-block-link-resolve.test.ts`'s pattern).
const mockedCreateBlock = vi.hoisted(() => vi.fn())
const mockedCreatePageInSpace = vi.hoisted(() => vi.fn())
const mockedListAllPagesInSpace = vi.hoisted(() => vi.fn())
const mockedListAllTagsInSpace = vi.hoisted(() => vi.fn())
const mockedListPageAliasesByPrefix = vi.hoisted(() => vi.fn())
const mockedSearchBlocks = vi.hoisted(() => vi.fn())

vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      createBlock: (...args: unknown[]) =>
        mockedCreateBlock(...args).then((data: unknown) => ({ status: 'ok', data })),
      createPageInSpace: (...args: unknown[]) =>
        mockedCreatePageInSpace(...args).then((data: unknown) => ({ status: 'ok', data })),
      listAllPagesInSpace: (...args: unknown[]) =>
        mockedListAllPagesInSpace(...args).then((data: unknown) => ({ status: 'ok', data })),
      listAllTagsInSpace: (...args: unknown[]) =>
        mockedListAllTagsInSpace(...args).then((data: unknown) => ({ status: 'ok', data })),
      listPageAliasesByPrefix: (...args: unknown[]) =>
        mockedListPageAliasesByPrefix(...args).then((data: unknown) => ({ status: 'ok', data })),
      searchBlocks: (...args: unknown[]) =>
        mockedSearchBlocks(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

import { makePage } from '@/__tests__/fixtures'
import { useBlockResolve } from '@/components/block-tree/use-block-resolve'
import { i18n, t } from '@/lib/i18n'
import type { NameChange } from '@/lib/name-change-bus'
import {
  invalidateNameCaches,
  notifyPageAdded,
  notifyPageRemoved,
  notifyPageRenamed,
  notifyTagAdded,
  notifyTagRemoved,
  notifyTagRenamed,
  subscribeToNameChanges,
} from '@/lib/name-change-bus'
import { useNavigationStore } from '@/stores/navigation'
import { renamePage } from '@/stores/page-rename'
import { useRecentPagesStore } from '@/stores/recent-pages'
import { keyFor, useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

beforeEach(() => {
  vi.clearAllMocks()
  useResolveStore.setState({
    cache: new Map(),
    version: 0,
    _preloaded: false,
  })
  // Phase 2 — `onCreatePage` and the `searchPages` IPC paths now
  // consult `useSpaceStore`. Seed a deterministic space so both paths
  // exercise the real code instead of the defensive `!isReady` guard.
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
})

// ── Resolve callbacks ──────────────────────────────────────────────────

describe('resolveBlockTitle', () => {
  it('names the references in a cached title', () => {
    const page = '01KP36KDG2ABCDEFGHJKMNPQRS'
    useResolveStore.getState().set(page, 'My Page', false)
    useResolveStore.getState().set('BLOCK_A', `See \uE000${page}\uE001`, false)

    const { result } = renderHook(() => useBlockResolve())
    expect(result.current.resolveBlockTitle('BLOCK_A')).toBe('See My Page')
  })

  it('returns cached title when the block is in the store', () => {
    useResolveStore.getState().set('BLOCK_A', 'My Page', false)

    const { result } = renderHook(() => useBlockResolve())
    expect(result.current.resolveBlockTitle('BLOCK_A')).toBe('My Page')
  })

  it('returns [[ABCD1234...]] fallback for uncached block', () => {
    const { result } = renderHook(() => useBlockResolve())
    // ID shorter than 8 chars still works (slice returns what it can)
    expect(result.current.resolveBlockTitle('01ABCDEF99999999')).toBe('[[01ABCDEF...]]')
  })

  it('returns fallback with first 8 chars of the ULID', () => {
    const { result } = renderHook(() => useBlockResolve())
    expect(result.current.resolveBlockTitle('XYZW1234REST')).toBe('[[XYZW1234...]]')
  })

  it('returns the fallback for a CACHED but unresolved entry, whatever its title says', () => {
    // These resolvers read the very same store entries as
    // `useResolveStore.resolveTitle`, so they have to take the same verdict
    // from the same place. `fetchAndCacheLinks` parks a `resolved: false`
    // entry for a target the backend never returned; a `cached ? ... ` test
    // would count it as a hit and render whatever string is parked there.
    // The stored title here is deliberately NOT the broken-link shape, so the
    // assertion cannot pass by the bytes coincidentally matching.
    useResolveStore
      .getState()
      .batchSet([{ id: 'GONE1234REST', title: 'parked label', deleted: true, resolved: false }])

    const { result } = renderHook(() => useBlockResolve())
    expect(result.current.resolveBlockTitle('GONE1234REST')).toBe('[[GONE1234...]]')
    expect(result.current.resolveTagName('GONE1234REST')).toBe('#GONE1234...')
    // The chip must render as broken, not as live.
    expect(result.current.resolveBlockStatus('GONE1234REST')).toBe('deleted')
  })
})

describe('resolveBlockStatus', () => {
  it('returns "active" for a non-deleted cached block', () => {
    useResolveStore.getState().set('BLOCK_B', 'Active Page', false)

    const { result } = renderHook(() => useBlockResolve())
    expect(result.current.resolveBlockStatus('BLOCK_B')).toBe('active')
  })

  it('returns "deleted" for a deleted cached block', () => {
    useResolveStore.getState().set('BLOCK_C', 'Deleted Page', true)

    const { result } = renderHook(() => useBlockResolve())
    expect(result.current.resolveBlockStatus('BLOCK_C')).toBe('deleted')
  })

  it('defaults to "active" for uncached block', () => {
    const { result } = renderHook(() => useBlockResolve())
    expect(result.current.resolveBlockStatus('UNKNOWN_ID')).toBe('active')
  })

  it('reads an unresolved entry as deleted even when `deleted` is false (#4515)', () => {
    // Mirrors `useResolveStore.resolveStatus` — these callbacks read the very
    // same entries, so they must take the same verdict from the same field.
    // No writer parks this shape today; that is why it needs pinning.
    useResolveStore.getState().batchSet([
      { id: 'PARKED_BLOCK', title: 'Looks Real', deleted: false, resolved: false },
      // Same title, same `deleted`, flag set — so the assertions below cannot
      // pass by `resolveBlockStatus` returning 'deleted' unconditionally.
      { id: 'REAL_BLOCK', title: 'Looks Real', deleted: false },
    ])

    const { result } = renderHook(() => useBlockResolve())
    expect(result.current.resolveBlockStatus('PARKED_BLOCK')).toBe('deleted')
    expect(result.current.resolveTagStatus('PARKED_BLOCK')).toBe('deleted')
    expect(result.current.resolveBlockStatus('REAL_BLOCK')).toBe('active')
    expect(result.current.resolveTagStatus('REAL_BLOCK')).toBe('active')
  })
})

describe('resolveTagName', () => {
  it('returns cached title for a known tag', () => {
    useResolveStore.getState().set('TAG_1', 'important', false)

    const { result } = renderHook(() => useBlockResolve())
    expect(result.current.resolveTagName('TAG_1')).toBe('important')
  })

  it('returns #ABCD1234... fallback for uncached tag', () => {
    const { result } = renderHook(() => useBlockResolve())
    expect(result.current.resolveTagName('01ABCDEF99999999')).toBe('#01ABCDEF...')
  })
})

describe('resolveTagStatus', () => {
  it('returns "active" for a non-deleted cached tag', () => {
    useResolveStore.getState().set('TAG_2', 'urgent', false)

    const { result } = renderHook(() => useBlockResolve())
    expect(result.current.resolveTagStatus('TAG_2')).toBe('active')
  })

  it('returns "deleted" for a deleted cached tag', () => {
    useResolveStore.getState().set('TAG_3', 'obsolete', true)

    const { result } = renderHook(() => useBlockResolve())
    expect(result.current.resolveTagStatus('TAG_3')).toBe('deleted')
  })

  it('defaults to "active" for uncached tag', () => {
    const { result } = renderHook(() => useBlockResolve())
    expect(result.current.resolveTagStatus('UNKNOWN_TAG')).toBe('active')
  })
})

describe('resolve callbacks react to store version changes', () => {
  it('resolveBlockTitle picks up new cache entries after version bump', () => {
    const id = 'BLOCK_X_FULL_ID'

    const { result, rerender } = renderHook(() => useBlockResolve())

    // Initially uncached — shows fallback
    expect(result.current.resolveBlockTitle(id)).toBe('[[BLOCK_X_...]]')

    // Populate store (bumps version via .set())
    act(() => {
      useResolveStore.getState().set(id, 'Updated Title', false)
    })

    // Re-render picks up the new version and re-creates the callback
    rerender()
    expect(result.current.resolveBlockTitle(id)).toBe('Updated Title')
  })

  it('resolve callback references are stable across version bumps', () => {
    const { result, rerender } = renderHook(() => useBlockResolve())

    // Capture initial references
    const initialBlockTitle = result.current.resolveBlockTitle
    const initialBlockStatus = result.current.resolveBlockStatus
    const initialTagName = result.current.resolveTagName
    const initialTagStatus = result.current.resolveTagStatus

    // Bump the store version by adding a cache entry
    act(() => {
      useResolveStore.getState().set('BUMP_ID', 'Bump Title', false)
    })

    rerender()

    // All callback references should be the same (stable)
    expect(result.current.resolveBlockTitle).toBe(initialBlockTitle)
    expect(result.current.resolveBlockStatus).toBe(initialBlockStatus)
    expect(result.current.resolveTagName).toBe(initialTagName)
    expect(result.current.resolveTagStatus).toBe(initialTagStatus)
  })

  it('stable callbacks still read updated cache via ref', () => {
    const id = 'STABLE_REF_TEST'

    const { result, rerender } = renderHook(() => useBlockResolve())

    // Initially uncached
    expect(result.current.resolveBlockTitle(id)).toBe('[[STABLE_R...]]')

    // Update cache
    act(() => {
      useResolveStore.getState().set(id, 'Fresh Value', false)
    })

    rerender()

    // Same callback reference reads updated cache through ref
    expect(result.current.resolveBlockTitle(id)).toBe('Fresh Value')
    expect(result.current.resolveBlockStatus(id)).toBe('active')
    expect(result.current.resolveTagName(id)).toBe('Fresh Value')
    expect(result.current.resolveTagStatus(id)).toBe('active')
  })

  it('resolveBlockStatus picks up deleted status after version bump', () => {
    const { result } = renderHook(() => useBlockResolve())

    // Initially active (uncached)
    expect(result.current.resolveBlockStatus('BLOCK_Y')).toBe('active')

    // Mark as deleted in store
    act(() => {
      useResolveStore.getState().set('BLOCK_Y', 'Some Page', true)
    })

    // Re-render picks up new version
    const { result: result2 } = renderHook(() => useBlockResolve())
    expect(result2.current.resolveBlockStatus('BLOCK_Y')).toBe('deleted')
  })

  it('resolveTagName picks up new tag after version bump', () => {
    const { result } = renderHook(() => useBlockResolve())
    expect(result.current.resolveTagName('TAG_NEW')).toMatch(/^#TAG_NEW/)

    act(() => {
      useResolveStore.getState().set('TAG_NEW', 'fresh-tag', false)
    })

    const { result: result2 } = renderHook(() => useBlockResolve())
    expect(result2.current.resolveTagName('TAG_NEW')).toBe('fresh-tag')
  })

  it('resolveTagStatus picks up deleted status after version bump', () => {
    act(() => {
      useResolveStore.getState().set('TAG_Z', 'soon-deleted', false)
    })

    const { result } = renderHook(() => useBlockResolve())
    expect(result.current.resolveTagStatus('TAG_Z')).toBe('active')

    act(() => {
      useResolveStore.getState().set('TAG_Z', 'soon-deleted', true)
    })

    const { result: result2 } = renderHook(() => useBlockResolve())
    expect(result2.current.resolveTagStatus('TAG_Z')).toBe('deleted')
  })
})

// ── searchTags ──────────────────────────────────────────────────────────

describe('searchTags', () => {
  it('calls listAllTagsInSpace (space-scoped) and maps results to PickerItem[]', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      { tag_id: 'T1', name: 'project', usage_count: 5, updated_at: '2024-01-01' },
      { tag_id: 'T2', name: 'priority', usage_count: 3, updated_at: '2024-01-02' },
    ])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('pr')
    })

    // Space-scoped IPC, not the old space-unscoped listTagsByPrefix.
    expect(mockedListAllTagsInSpace).toHaveBeenCalledWith({
      kind: 'active',
      space_id: 'SPACE_TEST',
    })
    // Non-exact match, so a "Create new tag" option comes last: Enter on a
    // partial match picks the existing tag, not a near-duplicate.
    expect(items).toHaveLength(3)
    expect(items.at(-1)).toEqual({ id: '__create__', label: 'pr', isCreate: true })
    const tagItems = items.filter((i) => !i.isCreate)
    expect(tagItems).toHaveLength(2)
    expect(tagItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'T1', label: 'project' }),
        expect.objectContaining({ id: 'T2', label: 'priority' }),
      ]),
    )
  })

  it.each([
    ['ai', 'Create first: "email" only holds the letters', ['__create__', 'EMAIL']],
    ['ork', 'Create first: no word of "work/homework" starts so', ['__create__', 'WORK']],
    ['wo', 'the tag it starts first', ['WORK', '__create__']],
    ['home', 'a word after a slash counts', ['WORK', '__create__']],
    ['notes', 'a word after a dash counts', ['QUICK', '__create__']],
    ['qn', 'initials count', ['QUICK', '__create__']],
    ['ideen', 'accents do not', ['IDEEN', '__create__']],
    ['न', 'Create first: a vowel sign ends no word', ['__create__', 'HINDI']],
  ])('#%s: %s', async (query, _why, ids) => {
    mockedListAllTagsInSpace.mockResolvedValueOnce(
      [
        ['EMAIL', 'email'],
        ['WORK', 'work/homework'],
        ['QUICK', 'quick-notes'],
        ['IDEEN', 'große-Idéen'],
        ['HINDI', 'हिन्दी'],
      ].map(([tag_id, name]) => ({ tag_id, name, usage_count: 1, updated_at: '2024-01-01' })),
    )
    const { result } = renderHook(() => useBlockResolve())
    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags(query)
    })
    expect(items.map((i) => i.id)).toEqual(ids)
  })

  it('returns only "Create new tag" option when no tags match', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('zzz')
    })

    expect(items).toEqual([{ id: '__create__', label: 'zzz', isCreate: true }])
  })

  it('populates the resolve cache with fetched tags', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      { tag_id: 'T10', name: 'important', usage_count: 2, updated_at: '2024-01-01' },
      { tag_id: 'T11', name: 'urgent', usage_count: 1, updated_at: '2024-01-02' },
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchTags('imp')
    })

    // Verify the resolve store cache was populated.
    // Cache is composite-keyed (`${spaceId}::${ulid}`).
    const cache = useResolveStore.getState().cache
    expect(cache.get(keyFor('SPACE_TEST', 'T10'))).toEqual({
      title: 'important',
      deleted: false,
      resolved: true,
    })
    expect(cache.get(keyFor('SPACE_TEST', 'T11'))).toEqual({
      title: 'urgent',
      deleted: false,
      resolved: true,
    })
  })

  it('does not call batchSet when no tags match', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([])

    const initialVersion = useResolveStore.getState().version

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchTags('zzz')
    })

    // Version should not change — no batchSet call
    expect(useResolveStore.getState().version).toBe(initialVersion)
  })

  it('does NOT append "Create new tag" when exact match exists (case-insensitive)', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      { tag_id: 'T20', name: 'project', usage_count: 5, updated_at: '2024-01-01' },
    ])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('project')
    })

    const createOption = items.find((i) => i.isCreate)
    expect(createOption).toBeUndefined()
  })

  // #4514, fixed in #4522 — the sigma-collapse fix in `foldForSearch`
  // broadens this exact-match check, not just substring search: a tag
  // stored with a word-final sigma (U+03C2, 'ς') now folds equal to a
  // query typed with the regular sigma (U+03C3, 'σ'). Pin the
  // user-visible consequence (the create-new-tag affordance stays
  // suppressed), not just fold equality — a fold returning '' for both
  // sides would also satisfy a bare equality assertion.
  //
  // Both sigmas are written as escapes rather than pasted: the two glyphs
  // are indistinguishable at a glance, and if the stored name and the
  // query ended in the *same* sigma the assertion below would hold with
  // or without the fold — a tautology, not a test.
  it('does NOT append "Create new tag" when the only difference is Greek final-sigma form (#4514, fixed in #4522)', async () => {
    const STORED_TAG = 'οδο\u03C2' // word-final sigma
    const TYPED_QUERY = 'οδο\u03C3' // regular sigma
    // Tamper-detector: normalising either escape to the other sigma makes
    // the two words identical and the assertion below vacuous. Assert
    // which code points, not just that the strings differ — otherwise a
    // swap to any other distinct pair would also pass this check.
    expect(TYPED_QUERY).not.toBe(STORED_TAG)
    expect(STORED_TAG.codePointAt(3)).toBe(0x03c2)
    expect(TYPED_QUERY.codePointAt(3)).toBe(0x03c3)
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      { tag_id: 'T25', name: STORED_TAG, usage_count: 1, updated_at: '2024-01-01' },
    ])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      // Regular sigma (U+03C3) where the stored tag ends in the
      // word-final form (U+03C2) — same word, different sigma glyph.
      items = await result.current.searchTags(TYPED_QUERY)
    })

    const createOption = items.find((i) => i.isCreate)
    expect(createOption).toBeUndefined()
  })

  it('does NOT append "Create new tag" for empty query', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      { tag_id: 'T30', name: 'any-tag', usage_count: 1, updated_at: '2024-01-01' },
    ])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('')
    })

    const createOption = items.find((i) => i.isCreate)
    expect(createOption).toBeUndefined()
  })

  it('lists the tags used most before anything is typed, those used alike by name', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce(
      [
        ['archive', 0],
        ['home', 9],
        ['idea', 2],
        ['work', 9],
      ].map(([name, usage_count]) => ({
        tag_id: `T-${name}`,
        name: String(name),
        usage_count: Number(usage_count),
        updated_at: '2024-01-01',
      })),
    )
    const { result } = renderHook(() => useBlockResolve())

    const labels = async (query: string) =>
      (await result.current.searchTags(query)).map((item) => item.label)
    expect(await labels('')).toEqual(['home', 'work', 'idea', 'archive'])
    // The cached list keeps its own order.
    expect(await labels('')).toEqual(['home', 'work', 'idea', 'archive'])
  })

  it('draws 50 tags at most, the exact one and Create among them', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce(
      Array.from({ length: 120 }, (_, i) => ({
        tag_id: `T${i}`,
        name: `tag${i}`,
        usage_count: 0,
        updated_at: '2024-01-01',
      })),
    )
    const { result } = renderHook(() => useBlockResolve())

    expect(await result.current.searchTags('')).toHaveLength(50)
    const typed = await result.current.searchTags('tag')
    expect(typed).toHaveLength(51)
    expect(typed.at(-1)).toMatchObject({ label: 'tag', isCreate: true })
    expect((await result.current.searchTags('tag119'))[0]?.label).toBe('tag119')
  })

  it('preserves original casing in "Create new tag" label', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('  MyTag  ')
    })

    const createOption = items.find((i) => i.isCreate)
    expect(createOption).toEqual({ id: '__create__', label: 'MyTag', isCreate: true })
  })

  // The row names the tag `onCreateTag` makes for the query.
  it('labels "Create new tag" with the dashed name for a query holding spaces', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags(' deep  work]')
    })

    const createOption = items.find((i) => i.isCreate)
    expect(createOption).toEqual({ id: '__create__', label: 'deep-work', isCreate: true })
  })

  it('strips trailing ] from tag query', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      { tag_id: 'T40', name: 'todo', usage_count: 2, updated_at: '2024-01-01' },
    ])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('todo]')
    })

    expect(mockedListAllTagsInSpace).toHaveBeenCalledWith({
      kind: 'active',
      space_id: 'SPACE_TEST',
    })
    // Exact match against the STRIPPED query ('todo', not 'todo]') — no
    // create option. This is what actually proves the bracket was
    // stripped before the client-side filter/exact-match check ran (the
    // IPC itself no longer takes a query/prefix argument to inspect).
    const createOption = items.find((i) => i.isCreate)
    expect(createOption).toBeUndefined()
  })
})

// ── onCreateTag ─────────────────────────────────────────────────────────

describe('onCreateTag', () => {
  it('creates the tag atomically space-scoped in ONE createBlock call', async () => {
    mockedCreateBlock.mockResolvedValueOnce({
      id: 'NEW_TAG_1',
      block_type: 'tag',
      content: 'urgent',
      parent_id: null,
      position: null,
      deleted_at: null,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
      page_id: null,
      // CreateBlock resolves WithOps<BlockRow>.
      op_refs: [],
    })

    const { result } = renderHook(() => useBlockResolve())

    let newId = ''
    await act(async () => {
      newId = await result.current.onCreateTag('urgent')
    })

    // The active spaceId is threaded through so the backend stamps
    // `blocks.space_id` in the same transaction; there is NO separate
    // best-effort setProperty(space) follow-up.
    expect(mockedCreateBlock).toHaveBeenCalledWith(
      'tag',
      'urgent',
      null,
      null,
      { kind: 'active', space_id: 'SPACE_TEST' },
      null,
    )
    expect(newId).toBe('NEW_TAG_1')
  })

  // A new tag name holds no whitespace: a typed `#[[deep work]]`
  // naming no tag creates `deep-work`, and the chip reads it.
  it('creates the dashed name for a name holding whitespace', async () => {
    mockedCreateBlock.mockResolvedValueOnce({
      id: 'NEW_TAG_DASHED',
      block_type: 'tag',
      content: 'deep-work',
      parent_id: null,
      position: null,
      deleted_at: null,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
      page_id: null,
      op_refs: [],
    })

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.onCreateTag('deep \u00A0work')
    })

    expect(mockedCreateBlock).toHaveBeenCalledWith(
      'tag',
      'deep-work',
      null,
      null,
      { kind: 'active', space_id: 'SPACE_TEST' },
      null,
    )
    expect(useResolveStore.getState().cache.get(keyFor('SPACE_TEST', 'NEW_TAG_DASHED'))).toEqual({
      title: 'deep-work',
      deleted: false,
      resolved: true,
    })
  })

  it('updates the resolve store with the new tag', async () => {
    mockedCreateBlock.mockResolvedValueOnce({
      id: 'NEW_TAG_2',
      block_type: 'tag',
      content: 'important',
      parent_id: null,
      position: null,
      deleted_at: null,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
      page_id: null,
      // CreateBlock resolves WithOps<BlockRow>.
      op_refs: [],
    })

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.onCreateTag('important')
    })

    const cached = useResolveStore.getState().cache.get(keyFor('SPACE_TEST', 'NEW_TAG_2'))
    expect(cached).toEqual({ title: 'important', deleted: false, resolved: true })
  })

  it('returns the new block id', async () => {
    mockedCreateBlock.mockResolvedValueOnce({
      id: 'TAG_RETURNED_ID',
      block_type: 'tag',
      content: 'test',
      parent_id: null,
      position: null,
      deleted_at: null,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
      page_id: null,
      // CreateBlock resolves WithOps<BlockRow>.
      op_refs: [],
    })

    const { result } = renderHook(() => useBlockResolve())

    let newId = ''
    await act(async () => {
      newId = await result.current.onCreateTag('test')
    })

    expect(newId).toBe('TAG_RETURNED_ID')
  })

  it('propagates createBlock rejection', async () => {
    mockedCreateBlock.mockRejectedValue(new Error('tag creation failed'))

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await expect(result.current.onCreateTag('bad')).rejects.toThrow('tag creation failed')
    })
  })

  // With no active space there is no space to create the tag in: the
  // create is refused rather than sent space-less.
  it('refuses to create a tag when there is no active space', async () => {
    useSpaceStore.setState({ currentSpaceId: null })

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await expect(result.current.onCreateTag('nospace')).rejects.toThrow(/No active space/)
    })

    expect(mockedCreateBlock).not.toHaveBeenCalled()
  })
})

// ── onCreateTag — tagsListRef cache staleness ──────────
//
// `searchTags` lazily fills `tagsListRef` once and filters every subsequent
// keystroke client-side. `onCreatePage` appends the newly-created
// page to the mirror-image `pagesListRef` so it is immediately findable
// through the SAME picker session — `onCreateTag` must do the same for
// `tagsListRef`, or a tag created via the `@`-picker's "Create new tag"
// option stays invisible to that same picker (no new IPC is issued once the
// cache is filled, so nothing ever notices the tag exists) until a space
// switch clears the cache.

describe('onCreateTag — tagsListRef cache staleness (#3277 finding 1)', () => {
  function tagRow(id: string, name: string) {
    return { tag_id: id, name, usage_count: 1, updated_at: '2024-01-01' }
  }

  function tagBlock(id: string, content: string) {
    return {
      id,
      block_type: 'tag',
      content,
      parent_id: null,
      position: null,
      deleted_at: null,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
      page_id: null,
      op_refs: [],
    }
  }

  it('appends the new tag to tagsListRef so it is findable via searchTags without a new IPC call', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([tagRow('T1', 'existing')])
    mockedCreateBlock.mockResolvedValueOnce(tagBlock('NEW_TAG', 'brandnew'))

    const { result } = renderHook(() => useBlockResolve())

    // Prime the cache with one searchTags call.
    await act(async () => {
      await result.current.searchTags('existing')
    })
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)

    // Create a brand new tag through the picker's create-new-tag flow.
    await act(async () => {
      await result.current.onCreateTag('brandnew')
    })

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('brandnew')
    })

    // Still exactly ONE IPC call — served entirely from the (now-updated)
    // client-side cache — and the new tag IS present in the results.
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)
    const ids = items.filter((i) => !i.isCreate).map((i) => i.id)
    expect(ids).toContain('NEW_TAG')
  })

  it('leaves the cache stale-but-recoverable: a space switch clears the stale entries', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([tagRow('T1', 'existing')])
    mockedCreateBlock.mockResolvedValueOnce(tagBlock('NEW_TAG_2', 'freshtag'))

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchTags('existing')
    })
    await act(async () => {
      await result.current.onCreateTag('freshtag')
    })

    // Switching spaces invalidates the cache exactly like pagesListRef
    // — the failure mode is a stale cache that self-heals on the
    // next space switch or process restart, never a permanently poisoned
    // one.
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
    })

    mockedListAllTagsInSpace.mockResolvedValueOnce([tagRow('TB', 'other-space-tag')])
    await act(async () => {
      await result.current.searchTags('other')
    })
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(2)
  })

  it('does NOT poison the cache on an empty first fill — real tags surface once they exist', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('anything')
    })
    expect(items.filter((i) => !i.isCreate)).toEqual([])
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)

    // A later query, now that a real tag exists, must not be starved by an
    // empty cache latched from the first fill.
    mockedListAllTagsInSpace.mockResolvedValueOnce([tagRow('T9', 'realtag')])
    await act(async () => {
      items = await result.current.searchTags('real')
    })
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(2)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toContain('T9')
  })

  // The "empty ⇔ not yet fetched" invariant the test
  // above pins is destroyed by `onCreateTag`'s append when the space has ZERO
  // tags: the append flips the ref from empty (re-fetch every call) to
  // "filled" with a single entry, permanently suppressing the re-fetch for
  // the rest of the session. Every tag created elsewhere (another window, a
  // sync) then stays invisible to this picker until a space switch.
  it('an empty-space create must not latch the cache: searchTags still re-fetches', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([])
    mockedCreateBlock.mockResolvedValueOnce(tagBlock('T_FIRST', 'first'))

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchTags('any')
    })
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)

    await act(async () => {
      await result.current.onCreateTag('first')
    })

    // A tag that appeared from somewhere else must still be reachable: the
    // cache was never filled from the server, so the next query must re-fetch.
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      tagRow('T_FIRST', 'first'),
      tagRow('T_ELSEWHERE', 'elsewhere'),
    ])
    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('elsewhere')
    })
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(2)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toContain('T_ELSEWHERE')
  })
})

// ── searchPages ─────────────────────────────────────────────────────────

describe('searchPages — short query (<=2 chars)', () => {
  afterEach(() => {
    localStorage.clear()
  })

  it('uses pagesListRef cache for substring match', async () => {
    const { result } = renderHook(() => useBlockResolve())

    // Populate the ref cache
    act(() => {
      result.current.pagesListRef.current = [
        { id: 'P1', title: 'My Page' },
        { id: 'P2', title: 'Another Page' },
        { id: 'P3', title: 'Meeting Notes' },
      ]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('my')
    })

    // Should NOT call listAllPagesInSpace since cache is populated
    expect(mockedListAllPagesInSpace).not.toHaveBeenCalled()
    expect(items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'P1', label: 'My Page' })]),
    )
    // "Another Page" and "Meeting Notes" don't contain "my"
    const ids = items.filter((i) => !i.isCreate).map((i) => i.id)
    expect(ids).toContain('P1')
    expect(ids).not.toContain('P2')
    expect(ids).not.toContain('P3')
  })

  it('finds a journal page by its stored date and shows it in the journal date format (#6544)', async () => {
    localStorage.setItem('journal-date-format', 'dd/MM/yyyy')
    const { result } = renderHook(() => useBlockResolve())
    act(() => {
      result.current.pagesListRef.current = [
        { id: 'DAY', title: '2026-11-11' },
        { id: 'P1', title: 'My Page' },
      ]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('20')
    })

    expect(items.filter((i) => !i.isCreate)).toEqual([
      expect.objectContaining({ id: 'DAY', label: '11/11/2026', title: '2026-11-11' }),
    ])
  })

  it('falls back to listAllPagesInSpace when pagesListRef is empty', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      {
        id: 'P10',
        content: 'Alpha',
        todo_state: null,
        priority: null,
        due_date: null,
        scheduled_date: null,
      },
      {
        id: 'P11',
        content: 'Beta',
        todo_state: null,
        priority: null,
        due_date: null,
        scheduled_date: null,
      },
    ])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('al')
    })

    expect(mockedListAllPagesInSpace).toHaveBeenCalledWith(
      { kind: 'active', space_id: 'SPACE_TEST' },
      null,
    )
    // Should match "Alpha" (contains "al")
    const matchIds = items.filter((i) => !i.isCreate).map((i) => i.id)
    expect(matchIds).toContain('P10')
    // "Beta" does not contain "al"
    expect(matchIds).not.toContain('P11')
  })

  it('populates pagesListRef cache after listAllPagesInSpace fallback', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      {
        id: 'P20',
        content: 'Cached Page',
        todo_state: null,
        priority: null,
        due_date: null,
        scheduled_date: null,
      },
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('ca')
    })

    expect(result.current.pagesListRef.current).toEqual([{ id: 'P20', title: 'Cached Page' }])
  })

  // The cache SEED must store the raw title (`''` for NULL
  // content, matching the backend's `COALESCE(b.content, '')`), not the
  // `'Untitled'` placeholder. The placeholder is applied only at the render
  // site (`makePagePickerItem`), so it must still appear in the picker
  // label even though it is no longer part of the stored/searched title.
  it('seeds pagesListRef with the raw empty title for NULL content, not the "Untitled" placeholder', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      {
        id: 'P30',
        content: null,
        todo_state: null,
        priority: null,
        due_date: null,
        scheduled_date: null,
      },
    ])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    // Render site: still shows the "Untitled" placeholder.
    expect(items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'P30', label: 'Untitled' })]),
    )
    // Cache seed: stores the RAW empty title, not the placeholder — this is
    // what `comparePageRows` sorts on, and what must match the backend's
    // `COALESCE(b.content, '')`.
    expect(result.current.pagesListRef.current).toEqual([{ id: 'P30', title: '' }])
  })

  // A whitespace-only title (not just NULL/`''`) must also
  // render the placeholder. The pre-fix test was `title === ''`, which is
  // exact-empty: a `'   '` title fails that test and used to render as a
  // blank, unlabelled picker row instead of "Untitled".
  it('renders the "Untitled" placeholder for a whitespace-only page title, not a blank label (#4153)', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      {
        id: 'P31',
        content: '   ',
        todo_state: null,
        priority: null,
        due_date: null,
        scheduled_date: null,
      },
    ])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    expect(items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'P31', label: t('block.untitled') })]),
    )
  })

  // The placeholder must be routed through the LIVE i18n
  // instance (`translate('block.untitled')`), not a hardcoded English
  // literal. Asserting against `t('block.untitled')` alone would pass just
  // as well against a hardcoded `'Untitled'` literal, because this app's
  // single-locale (`en`) catalog happens to hold that exact string — so
  // that alone is not proof of routing. Overriding the catalog entry at
  // runtime and asserting the OVERRIDDEN value shows up is: it can only
  // pass if the production code actually calls into the i18n instance for
  // this string, at call time, rather than embedding English text.
  it('routes the placeholder through the live i18n instance, not a hardcoded literal (#4153)', async () => {
    const original = i18n.t('block.untitled')
    i18n.addResource('en', 'translation', 'block.untitled', 'UNTITLED_OVERRIDE_4153')
    try {
      mockedListAllPagesInSpace.mockResolvedValueOnce([
        {
          id: 'P32',
          content: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
        },
      ])

      const { result } = renderHook(() => useBlockResolve())

      let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
      await act(async () => {
        items = await result.current.searchPages('')
      })

      expect(items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'P32', label: 'UNTITLED_OVERRIDE_4153' }),
        ]),
      )
    } finally {
      i18n.addResource('en', 'translation', 'block.untitled', original)
    }
  })

  // #4138 item 1 made the cache seed store the RAW `''` title instead of
  // baking `'Untitled'` into it (so the sort key would match the backend's
  // `COALESCE(b.content, '')`), which had the side effect of making a
  // NULL-content page unfindable by typing its own displayed label — #4152.
  //
  // #4152's chosen fix (the "middle option" of its three): match the
  // DISPLAYED "Untitled" placeholder at FILTER time only, in both
  // `searchPages` code paths, without putting it back in the STORED title —
  // see the matching test below and `comparePageRows`'s "sorts FIRST" test,
  // which together keep the sort-key invariant intact.
  it('matches a NULL-content page by searching its "Untitled" placeholder text (#4152)', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      {
        id: 'P30',
        content: null,
        todo_state: null,
        priority: null,
        due_date: null,
        scheduled_date: null,
      },
    ])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('un')
    })

    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toContain('P30')
  })

  // The fix must not leak the placeholder back into the STORED
  // title: it is a match-time-only substitution, so the cache seed (and
  // thus the sort key `comparePageRows` reads) stays the raw `''` #4138
  // established. This is the thing the pre-#4152 test above was protecting;
  // asserting it directly here keeps that protection even though the
  // matching behaviour flipped.
  it('still seeds pagesListRef with the raw empty title, not "Untitled", after a placeholder-matching search (#4152)', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      {
        id: 'P30',
        content: null,
        todo_state: null,
        priority: null,
        due_date: null,
        scheduled_date: null,
      },
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('un')
    })

    expect(result.current.pagesListRef.current).toEqual([{ id: 'P30', title: '' }])
  })

  // PR #4152 prefix rule — this mirrors the FTS-path crowd-out test
  // below (`#4152 prefix rule`, in the long-query describe block) for
  // the SHORT-query cache path, which the PR's last commit deliberately left
  // untouched on the claim that `matchSorter`'s own ranking of the
  // "Untitled" placeholder text lands at "a fixed, low rank" that can only
  // crowd out a match no better than CONTAINS. That claim is wrong for
  // exactly the queries #4152 targets: verified against the installed
  // `match-sorter` (8.3.0), `matchSorter("Untitled", "un")` ranks
  // `STARTS_WITH` (5), the SAME tier a genuine `Unusual Page`-style match
  // gets, and same-tier ties fall back to `localeCompare` of the ranked
  // value — "Untitled" sorts before "Unusual", so it wins the tie too. A
  // genuine CONTAINS-tier match (e.g. "My Fun Page") loses outright, never
  // even tying. Past `.slice(0, 20)`, a run of blank pages crowds a genuine
  // match out entirely — the exact bug the prefix-only narrowing
  // (`matchesBlankRowFolded`) was meant to fix on the FTS path, just reached
  // through this path's own ranking instead of an unranked array slice.
  it('does not let "Untitled"-placeholder ranking crowd out a genuine cache match (#4152 prefix rule)', async () => {
    const { result } = renderHook(() => useBlockResolve())

    // 25 NULL-content ("Untitled") pages, plus one genuine page whose real
    // title merely CONTAINS "un" ("My Fun Page"), rather than starting with
    // it — the CONTAINS tier `matchSorter` ranks it at loses outright to
    // every blank row's STARTS_WITH hit against "Untitled".
    const blanks = Array.from({ length: 25 }, (_, i) => ({ id: `BLANK${i}`, title: '' }))
    act(() => {
      result.current.pagesListRef.current = [...blanks, { id: 'GENUINE', title: 'My Fun Page' }]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('un')
    })

    const nonCreateIds = items.filter((i) => !i.isCreate).map((i) => i.id)
    expect(nonCreateIds).toContain('GENUINE')
  })

  it('returns all pages (up to 20) for empty query string', async () => {
    const { result } = renderHook(() => useBlockResolve())

    const manyPages = Array.from({ length: 25 }, (_, i) => ({
      id: `P${i}`,
      title: `Page ${i}`,
    }))
    act(() => {
      result.current.pagesListRef.current = manyPages
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    // All pages match empty query, but capped at 20
    expect(items).toHaveLength(20)
    // Empty query should NOT append "Create new"
    expect(items.find((i) => i.isCreate)).toBeUndefined()
  })

  it('caps results at 20 for short queries', async () => {
    const { result } = renderHook(() => useBlockResolve())

    const manyPages = Array.from({ length: 30 }, (_, i) => ({
      id: `PA${i}`,
      title: `A Page ${i}`,
    }))
    act(() => {
      result.current.pagesListRef.current = manyPages
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('a')
    })

    // All 30 match "a" but capped at 20, plus possible "Create new"
    const nonCreate = items.filter((i) => !i.isCreate)
    expect(nonCreate).toHaveLength(20)
  })
})

describe('searchPages — nothing typed', () => {
  const page = (id: string, content: string | null) => ({ id, content })

  beforeEach(() => {
    mockedListAllPagesInSpace.mockResolvedValue([
      page('BLANK', null),
      page('D1', '2026-11-04'),
      page('D2', '2026-11-05'),
      page('D3', '2026-11-06'),
      page('APPLE', 'Apple'),
      page('PEAR', 'Pear'),
      page('ZEBRA', 'Zebra'),
    ])
    const recent = [
      { pageId: 'ZEBRA', title: 'Zebra' },
      { pageId: 'GONE', title: 'Deleted since' },
      { pageId: 'D1', title: '2026-11-04' },
    ]
    useRecentPagesStore.setState({ recentPagesBySpace: { SPACE_TEST: recent } })
  })

  afterEach(() => {
    useRecentPagesStore.setState({ recentPagesBySpace: {} })
    useNavigationStore.setState({ currentView: 'journal' })
    useTabsStore.setState({ tabs: [{ id: '0', pageStack: [], label: '' }], activeTabIndex: 0 })
  })

  async function listed(): Promise<string[]> {
    const { result } = renderHook(() => useBlockResolve())
    let ids: string[] = []
    await act(async () => {
      ids = (await result.current.searchPages('')).map((item) => item.id)
    })
    return ids
  }

  it('lists the pages used last, named pages, days from the newest, then untitled ones', async () => {
    expect(await listed()).toEqual(['ZEBRA', 'D1', 'APPLE', 'PEAR', 'D3', 'D2', 'BLANK'])
  })

  it.each([
    ['page-editor', ['D1', 'APPLE', 'PEAR', 'ZEBRA', 'D3', 'D2', 'BLANK']],
    ['journal', ['ZEBRA', 'D1', 'APPLE', 'PEAR', 'D3', 'D2', 'BLANK']],
  ] as const)('leaves the tab’s page out of the first group only in %s', async (view, order) => {
    useNavigationStore.setState({ currentView: view })
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [{ pageId: 'ZEBRA', title: 'Zebra' }], label: 'Zebra' }],
      activeTabIndex: 0,
    })
    expect(await listed()).toEqual(order)
  })
})

describe('searchPages — long query (>2 chars)', () => {
  it('looks for the word not as a word', async () => {
    const { result } = renderHook(() => useBlockResolve())
    await act(() => result.current.searchPages('Not today'))
    expect(mockedSearchBlocks.mock.calls[0]?.[0]).toBe('"not" today')
  })

  it('uses searchBlocks FTS and filters to pages', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'F1',
          block_type: 'page',
          content: 'Meeting Notes',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
        {
          id: 'F2',
          block_type: 'content',
          content: 'meeting agenda item',
          parent_id: 'F1',
          position: 0,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
        {
          id: 'F3',
          block_type: 'page',
          content: 'Team Meeting',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('meeting')
    })

    expect(mockedSearchBlocks).toHaveBeenCalledWith('meeting', null, 20, {
      parentId: null,
      tagIds: [],
      scope: { kind: 'spaces', space_ids: ['SPACE_TEST'] },
      includePageGlobs: [],
      excludePageGlobs: [],
      caseSensitive: false,
      wholeWord: false,
      isRegex: false,
      blockTypeFilter: null,
      stateFilter: [],
      priorityFilter: [],
      dueFilter: null,
      scheduledFilter: null,
      propertyFilters: [],
      excludedPropertyFilters: [],
      excludedStateFilter: [],
      excludedPriorityFilter: [],
    })
    // Only page-type blocks should be returned
    const nonCreate = items.filter((i) => !i.isCreate)
    expect(nonCreate).toEqual([
      expect.objectContaining({ id: 'F1', label: 'Meeting Notes' }),
      expect.objectContaining({ id: 'F3', label: 'Team Meeting' }),
    ])
  })

  // The supplement used to build one `candidates` array
  // (FTS ids already dropped) and then `.filter` it twice; it is now a
  // single pass with a per-bucket admit predicate, and the FTS dedup has to
  // be applied in BOTH predicates rather than once upstream. A blank row
  // that FTS already returned is the case that catches a half-applied
  // dedup: it is admitted by the blank bucket, which is exactly the arm the
  // old `candidates` array covered implicitly and the new one must state.
  it('does not duplicate a blank row the FTS pass already returned (#4337 item 2)', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'P_BLANK_A',
          block_type: 'page',
          content: null,
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [
        { id: 'P_BLANK_A', title: '' },
        { id: 'P_BLANK_B', title: '' },
      ]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('untitled')
    })

    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_BLANK_A', 'P_BLANK_B'])
  })

  it('adds the cached titles that match to what FTS returns', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'F10',
          block_type: 'page',
          content: 'Design Doc',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    // Populate pagesListRef cache with entries that contain "design"
    act(() => {
      result.current.pagesListRef.current = [
        { id: 'F10', title: 'Design Doc' }, // already in FTS results (should be deduped)
        { id: 'C1', title: 'Design Review' }, // should be added as supplement
        { id: 'C2', title: 'Design Sprint' }, // should be added as supplement
        { id: 'C3', title: 'Unrelated Page' }, // doesn't match "design"
      ]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('design')
    })

    const nonCreate = items.filter((i) => !i.isCreate)
    expect(nonCreate).toEqual([
      expect.objectContaining({ id: 'F10', label: 'Design Doc' }),
      expect.objectContaining({ id: 'C1', label: 'Design Review' }),
      expect.objectContaining({ id: 'C2', label: 'Design Sprint' }),
    ])
  })

  // #4152's fix touches BOTH `searchPages` code paths — this is the long
  // query / FTS-cache-supplement one (`searchPagesViaFts`'s
  // `matchesSearchFolded` filter). The matchSorter/short-query path is
  // covered above.
  it('supplements from pagesListRef by matching a NULL-content page\'s "Untitled" placeholder (#4152)', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [
        { id: 'C_NULL', title: '' },
        { id: 'C_OTHER', title: 'Something Else' },
      ]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('untitled')
    })

    const nonCreateIds = items.filter((i) => !i.isCreate).map((i) => i.id)
    expect(nonCreateIds).toContain('C_NULL')
    expect(nonCreateIds).not.toContain('C_OTHER')
  })

  // `matchesBlankRowFolded` matches a blank row's "Untitled" placeholder by
  // PREFIX only, not substring — see its docstring for why. "title" is a
  // substring of "Untitled" but not a prefix of it, so it is the case that
  // rule exists to reject: a substring test would wrongly admit every
  // NULL-content row here (and, pre-#4152's crowd-out fix, let a run of them
  // consume the `.slice(0, 10)` supplement budget ahead of a genuine match —
  // see the sibling `finding 1` test below for that scenario, which uses
  // "unt", an actual prefix). This test guards the prefix rule itself: none
  // of the ten NULL-content rows may appear, only the genuine match.
  it('does not match a blank row on a substring of "Untitled" that is not a prefix', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    // Ten NULL-content ("Untitled") pages, sorted first as #4138 dictates,
    // followed by one genuine page whose real title contains "title".
    const placeholders = Array.from({ length: 10 }, (_, i) => ({ id: `NULL${i}`, title: '' }))
    act(() => {
      result.current.pagesListRef.current = [
        ...placeholders,
        { id: 'GENUINE', title: 'My Title Page' },
      ]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('title')
    })

    const nonCreateIds = items.filter((i) => !i.isCreate).map((i) => i.id)
    expect(nonCreateIds).toContain('GENUINE')
    expect(nonCreateIds.filter((id) => id.startsWith('NULL'))).toHaveLength(0)
  })

  // PR #4152 prefix rule — the test above queries "title", which the
  // prefix-only `matchesBlankRowFolded` excludes from matching a blank row
  // at all, so it cannot exercise the crowd-out this test is written for. A
  // genuine PREFIX of "Untitled" — "unt" here — still matches every blank
  // row (prefix test), and the cached list is blanks-first, so without the
  // real-content-first partition blank rows would fill the list.
  it('does not let "Untitled"-prefix blank rows crowd out a genuine cache-only match for a prefix query (#4152 prefix rule)', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    // Ten NULL-content ("Untitled") pages, sorted first as #4138 dictates,
    // followed by one genuine page whose real title contains "unt" as a
    // substring.
    const placeholders = Array.from({ length: 10 }, (_, i) => ({ id: `NULL${i}`, title: '' }))
    act(() => {
      result.current.pagesListRef.current = [...placeholders, { id: 'GENUINE', title: 'Countdown' }]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('unt')
    })

    const nonCreateIds = items.filter((i) => !i.isCreate).map((i) => i.id)
    expect(nonCreateIds).toContain('GENUINE')
  })

  function ftsAnswers(...pages: Array<[id: string, content: string]>) {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: pages.map(([id, content]) => makePage({ id, content })),
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
  }

  async function idsFor(query: string, cached: Array<[id: string, title: string]>) {
    const { result } = renderHook(() => useBlockResolve())
    act(() => {
      result.current.pagesListRef.current = cached.map(([id, title]) => ({ id, title }))
    })
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages(query)
    })
    return items.map((i) => i.id)
  }

  it('ranks titles as for two letters: a word that starts with the text above one that holds it', async () => {
    ftsAnswers(
      ['HOLDS', 'Improve process'],
      ['HOLDS2', 'Approach'],
      ['HOLDS3', 'Unproven'],
      ['HOLDS4', 'Reproduce'],
      ['STARTS', 'Product roadmap'],
    )
    expect(
      await idsFor('pro', [
        ['HOLDS2', 'Approach'],
        ['WORD', 'Old projects'],
        ['STARTS', 'Product roadmap'],
        ['HOLDS3', 'Unproven'],
        ['HOLDS4', 'Reproduce'],
      ]),
      // Then what only the search found, then Create.
    ).toEqual(['STARTS', 'WORD', 'HOLDS2', 'HOLDS4', 'HOLDS3', 'HOLDS', '__create__'])
  })

  it('lists untitled pages after the matches, and titles that only hold the letters below Create', async () => {
    ftsAnswers()
    expect(
      await idsFor('unt', [
        ['BLANK', ''],
        ['LOOSE', 'Current list'],
        ['HOLDS', 'Countdown'],
      ]),
    ).toEqual(['HOLDS', 'BLANK', '__create__', 'LOOSE'])
  })

  it('keeps a page found by its alias above a loose match of its title', async () => {
    ftsAnswers()
    mockedListPageAliasesByPrefix.mockResolvedValueOnce([['P1', 'plan', 'Project lantern']])
    expect(
      await idsFor('plan', [
        ['P1', 'Project lantern'],
        ['P2', 'Planning'],
      ]),
    ).toEqual(['P1', 'P2'])
  })

  it('lists what FTS returns when pagesListRef is empty', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'F20',
          block_type: 'page',
          content: 'Lonely Result',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())
    // pagesListRef is empty by default

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('lonely')
    })

    const nonCreate = items.filter((i) => !i.isCreate)
    expect(nonCreate).toHaveLength(1)
    expect(nonCreate[0]).toEqual(expect.objectContaining({ id: 'F20', label: 'Lonely Result' }))
  })

  // Also the guard for the FTS path passing the raw `''` to
  // `makePagePickerItem` instead of pre-substituting `'Untitled'`: the value
  // is a label input only (never a sort or match key on this path), so the
  // rendered label must stay identical after that change.
  it('handles null content as "Untitled" in FTS results', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'F30',
          block_type: 'page',
          content: null,
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('untitled')
    })

    const nonCreate = items.filter((i) => !i.isCreate)
    expect(nonCreate).toEqual([expect.objectContaining({ id: 'F30', label: 'Untitled' })])
  })
})

describe('searchPages — "Create new" option', () => {
  it('appends "Create new" when query does not exactly match an existing page', async () => {
    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [
        { id: 'P1', title: 'My Page' },
        { id: 'P2', title: 'Another Page' },
      ]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('my')
    })

    const createOption = items.find((i) => i.isCreate)
    expect(createOption).toEqual({ id: '__create__', label: 'my', isCreate: true })
  })

  it('does NOT append "Create new" when query exactly matches (case-insensitive)', async () => {
    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P1', title: 'My Page' }]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('My Page')
    })

    const createOption = items.find((i) => i.isCreate)
    expect(createOption).toBeUndefined()
  })

  // `appendCreatePageOptionIfNeeded` folded the RAW title while the
  // filter folded the "Untitled" placeholder, so the two
  // disagreed about what a blank row is called: `foldForSearch('')` never
  // equals `foldForSearch('untitled')`, the exact-match suppression never
  // fired, and querying "Untitled" surfaced the matching blank page AND
  // offered to create a second one directly beneath it. Both halves are
  // asserted here — the row's presence is what makes the create option
  // incoherent rather than merely redundant.
  it('does NOT offer "Create new page: Untitled" beside the blank page it just matched (#4321)', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P_BLANK', title: '' }]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('Untitled')
    })

    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_BLANK'])
    expect(items.find((i) => i.isCreate)).toBeUndefined()
  })

  // The blank/non-blank branch used to be restated at every
  // site that needed it, in two different forms: `p.title.trim() === ''` in
  // the filters, `foldForSearch(p.title)` against a raw `''` here. A
  // WHITESPACE-only title is the case where those two forms disagree —
  // `.trim()` calls it blank (and `untitledOr` shows it as "Untitled"),
  // while `foldForSearch('   ')` is `'   '`, which matches no query anyone
  // can type. `isBlankPageRow` is now the single statement of the rule, so
  // the row is blank on BOTH paths.
  it('treats a whitespace-only title as blank on the create-suppression path too (#4337 item 1)', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P_WS', title: '   ' }]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('Untitled')
    })

    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_WS'])
    expect(items.find((i) => i.isCreate)).toBeUndefined()
  })

  // The other arm of #4321's fix: suppression must not over-fire. A blank
  // row MATCHES every prefix of "Untitled" (`matchesBlankRowFolded`), but it
  // only SATISFIES the query when the query is the whole placeholder — the
  // two questions share their match text, not their comparison. Without
  // this, typing "Untitle" would list the blank page and refuse to let the
  // user create the page they were actually naming.
  it('still offers "Create new" for a query that only PREFIXES the placeholder (#4321)', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P_BLANK', title: '' }]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('Untitle')
    })

    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_BLANK'])
    expect(items.find((i) => i.isCreate)).toEqual({
      id: '__create__',
      label: 'Untitle',
      isCreate: true,
    })
  })

  // `appendCreatePageOptionIfNeeded` has two source arms: `pagesListRef`'s
  // ROWS (raw titles — the arm #4321 was about) and, when that cache is
  // cold, the already-built `PickerItem`s (labels, which
  // `makePagePickerItem` has already run through `untitledOr`). Pinning
  // only the row arm would leave the label arm free to drift the other way,
  // so both are asserted; `foldedRowMatchText` passes an
  // already-substituted label through unchanged, which is what makes one
  // function correct for both.
  it('suppresses Create from the cold-cache PickerItem arm too (#4321)', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'F_NULL',
          block_type: 'page',
          content: null,
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    // Cache deliberately left EMPTY, so `allSource` is `matches` (labels),
    // not `pagesListRef.current` (titles).
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('Untitled')
    })

    expect(result.current.pagesListRef.current).toEqual([])
    expect(items.filter((i) => !i.isCreate)).toEqual([
      expect.objectContaining({ id: 'F_NULL', label: t('block.untitled') }),
    ])
    expect(items.find((i) => i.isCreate)).toBeUndefined()
  })

  // ── #4354 — create-suppression compares the FULL TITLE, both arms ─────
  //
  // `makePagePickerItem` runs every title through `formatNamespacedLabel`,
  // which keeps only the LEAF of a namespaced path. The cold-cache arm of
  // `appendCreatePageOptionIfNeeded` used to read that already-rendered
  // `PickerItem.label`, while the warm arm read `pagesListRef`'s raw rows —
  // so for a page titled `Engineering/Platform/Observability` the two arms
  // compared DIFFERENT STRINGS (`Observability` vs. the full path) and the
  // picker answered the same query two different ways depending on nothing
  // but cache timing.
  //
  // The property is symmetric, so all four cells are pinned: {warm, cold} x
  // {query is the leaf, query is the full path}. Pinning only the leaf
  // direction would leave the half that regresses — Create offered for a
  // page that already exists — completely uncovered.
  //
  // A page is identified by its full path, and the create option creates a
  // PAGE, so the full title is the right comparand: a leaf query is NOT
  // satisfied by a page that merely ends that way (Create must be offered),
  // and a full-path query IS (Create must be suppressed).
  const NAMESPACED_TITLE = 'Engineering/Platform/Observability'

  function namespacedFtsPage() {
    return {
      id: 'P_NS',
      block_type: 'page',
      content: NAMESPACED_TITLE,
      parent_id: null,
      position: null,
      deleted_at: null,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
      page_id: null,
    }
  }

  it('WARM cache, LEAF query: offers Create — a namespaced page does not satisfy its own leaf (#4354)', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P_NS', title: NAMESPACED_TITLE }]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('Observability')
    })

    // The page is listed (it matches as a substring) — which is what makes
    // suppressing Create here wrong rather than merely unhelpful: the row
    // offered instead is a DIFFERENT page from the one being named.
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_NS'])
    expect(items.find((i) => i.isCreate)).toEqual({
      id: '__create__',
      label: 'Observability',
      isCreate: true,
    })
  })

  it('WARM cache, FULL-PATH query: suppresses Create — the page already exists (#4354)', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P_NS', title: NAMESPACED_TITLE }]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages(NAMESPACED_TITLE)
    })

    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_NS'])
    expect(items.find((i) => i.isCreate)).toBeUndefined()
  })

  it('COLD cache, LEAF query: still offers Create — the arm compared the namespaced LEAF (#4354)', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [namespacedFtsPage()],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    // Cache deliberately left EMPTY, so the cold arm is the one under test.
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('Observability')
    })

    expect(result.current.pagesListRef.current).toEqual([])
    // The rendered label really is the leaf — the string the arm used to
    // compare, so this is the precondition of the bug, not the assertion.
    expect(items.filter((i) => !i.isCreate)).toEqual([
      expect.objectContaining({ id: 'P_NS', label: 'Observability' }),
    ])
    // Before #4354 the leaf label matched the query exactly and Create was
    // suppressed, leaving the user unable to create the page they named.
    expect(items.find((i) => i.isCreate)).toEqual({
      id: '__create__',
      label: 'Observability',
      isCreate: true,
    })
  })

  it('COLD cache, FULL-PATH query: suppresses Create — same answer the warm arm gives (#4354)', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [namespacedFtsPage()],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages(NAMESPACED_TITLE)
    })

    expect(result.current.pagesListRef.current).toEqual([])
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_NS'])
    // Before #4354 the label compared was only `Observability`, so this
    // offered "Create new page: Engineering/Platform/Observability" for a
    // page that already exists.
    expect(items.find((i) => i.isCreate)).toBeUndefined()
  })

  it('does NOT append "Create new" when query exactly matches (different case)', async () => {
    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P1', title: 'My Page' }]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('my page')
    })

    const createOption = items.find((i) => i.isCreate)
    expect(createOption).toBeUndefined()
  })

  // Unicode-aware fold so the "exact match exists" check
  // folds Turkish / German / accented titles the same way the cache
  // filter does above.  Without this, a page titled `İstanbul` queried
  // as `istanbul` would (incorrectly) trigger "Create new".
  it('does NOT append "Create new" when query exactly matches a Turkish title via fold', async () => {
    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P1', title: 'İstanbul' }]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('istanbul')
    })

    const createOption = items.find((i) => i.isCreate)
    expect(createOption).toBeUndefined()
  })

  it('does NOT append "Create new" when query exactly matches a German title via fold', async () => {
    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P1', title: 'Straße' }]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('strasse')
    })

    const createOption = items.find((i) => i.isCreate)
    expect(createOption).toBeUndefined()
  })

  it('does NOT append "Create new" for empty query', async () => {
    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P1', title: 'Some Page' }]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    const createOption = items.find((i) => i.isCreate)
    expect(createOption).toBeUndefined()
  })

  it('preserves original query trim in "Create new" label (not lowercased)', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('  New Fancy Page  ')
    })

    const createOption = items.find((i) => i.isCreate)
    expect(createOption).toEqual({
      id: '__create__',
      label: 'New Fancy Page',
      isCreate: true,
    })
  })

  it('appends "Create new" for long query when no exact match in FTS results', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'F40',
          block_type: 'page',
          content: 'Weekly Report',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('weekly')
    })

    // "weekly" !== "Weekly Report" so "Create new" should appear
    const createOption = items.find((i) => i.isCreate)
    expect(createOption).toEqual({ id: '__create__', label: 'weekly', isCreate: true })
  })

  it('does NOT append "Create new" when FTS result exactly matches (uses matches as allSource when pagesListRef empty)', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'F50',
          block_type: 'page',
          content: 'Design',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())
    // pagesListRef is empty, so allSource = matches

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('design')
    })

    // "design" matches "Design" case-insensitively via the matches source (label field)
    // allSource = matches (PickerItem[]) → 'label' in p → p.label.toLowerCase() === q
    const createOption = items.find((i) => i.isCreate)
    expect(createOption).toBeUndefined()
  })

  // #4150 review residual — the fold-to-EMPTY gap. #4150 argued the seed
  // change (`'Untitled'` → `''`) could not spuriously suppress Create
  // because "the exact-match check returns early on an empty query". That
  // early return is `if (q.length === 0) return`, which is a check on the
  // RAW query, not the folded one. `foldForSearch` strips
  // `U+0300..U+036F` (src/lib/fold-for-search.ts), so a combining-mark-only
  // query is non-empty (`q.length === 1`, and `.trim()` does not remove a
  // combining mark) yet folds to `''` — which then compares EQUAL to the
  // `''`-seeded title of a NULL-content page, sets `exactMatch`, and
  // suppresses Create. Nothing else matches such a query either, so the
  // picker renders with zero options. Pre-#4150 the seed was `'Untitled'`,
  // whose fold is `'untitled' !== ''`, so this could not happen.
  it('offers "Create new" for a query that folds to empty even when a NULL-content page is cached', async () => {
    // Combining acute accent (U+0301) — `foldForSearch('́') === ''`.
    const COMBINING_ACUTE = '́'

    mockedListAllPagesInSpace.mockResolvedValueOnce([
      {
        id: 'P_NULL',
        content: null,
        todo_state: null,
        priority: null,
        due_date: null,
        scheduled_date: null,
      },
    ])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages(COMBINING_ACUTE)
    })

    // The seed really is the raw `''` (the shape this depends on).
    expect(result.current.pagesListRef.current).toEqual([{ id: 'P_NULL', title: '' }])
    // Nothing matched, so Create is the ONLY thing standing between the
    // user and an empty picker.
    expect(items.filter((i) => !i.isCreate)).toEqual([])
    expect(items.find((i) => i.isCreate)).toEqual({
      id: '__create__',
      label: COMBINING_ACUTE,
      isCreate: true,
    })
  })

  // #4321 moved what the `qFolded !== ''` guard above protects. A blank
  // row's match text is the placeholder now, so a folded-empty query can no
  // longer collide with it — the test above passes for a new reason and no
  // longer covers the guard. The collision it describes is still reachable,
  // just from the other side: a NON-blank title made only of combining
  // marks is `.trim()`-non-empty (so it takes the real-content branch) yet
  // folds to `''` exactly as the query does. Without the guard, `'' === ''`
  // still reads as an exact match and still leaves the picker with nothing
  // but a row nobody can have meant.
  it('offers "Create new" for a query that folds to empty even when a cached TITLE folds to empty too', async () => {
    // Combining acute accent (U+0301) — `foldForSearch('́') === ''`.
    const COMBINING_ACUTE = '́'

    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P_MARKS', title: COMBINING_ACUTE }]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages(COMBINING_ACUTE)
    })

    // The row really is on the real-content branch — it is not blank, so
    // this is the guard's own case, not #4321's.
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_MARKS'])
    expect(items.find((i) => i.isCreate)).toEqual({
      id: '__create__',
      label: COMBINING_ACUTE,
      isCreate: true,
    })
  })
})

describe('searchPages — trailing bracket stripping (#586)', () => {
  it('strips trailing ]] from query so [[text]] resolves to "text"', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'P2',
          block_type: 'page',
          content: 'Text Document',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('text]]')
    })

    // FTS receives "text" (stripped), not "text]]"
    expect(mockedSearchBlocks).toHaveBeenCalledWith('text', null, 20, {
      parentId: null,
      tagIds: [],
      scope: { kind: 'spaces', space_ids: ['SPACE_TEST'] },
      includePageGlobs: [],
      excludePageGlobs: [],
      caseSensitive: false,
      wholeWord: false,
      isRegex: false,
      blockTypeFilter: null,
      stateFilter: [],
      priorityFilter: [],
      dueFilter: null,
      scheduledFilter: null,
      propertyFilters: [],
      excludedPropertyFilters: [],
      excludedStateFilter: [],
      excludedPriorityFilter: [],
    })
    const nonCreate = items.filter((i) => !i.isCreate)
    expect(nonCreate).toEqual([expect.objectContaining({ id: 'P2', label: 'Text Document' })])
  })

  it('strips single trailing ] from query', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'P1',
          block_type: 'page',
          content: 'Test Page',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('test]')
    })

    expect(mockedSearchBlocks).toHaveBeenCalledWith('test', null, 20, {
      parentId: null,
      tagIds: [],
      scope: { kind: 'spaces', space_ids: ['SPACE_TEST'] },
      includePageGlobs: [],
      excludePageGlobs: [],
      caseSensitive: false,
      wholeWord: false,
      isRegex: false,
      blockTypeFilter: null,
      stateFilter: [],
      priorityFilter: [],
      dueFilter: null,
      scheduledFilter: null,
      propertyFilters: [],
      excludedPropertyFilters: [],
      excludedStateFilter: [],
      excludedPriorityFilter: [],
    })
    const nonCreate = items.filter((i) => !i.isCreate)
    expect(nonCreate).toEqual([expect.objectContaining({ id: 'P1', label: 'Test Page' })])
  })

  it('"Create new" label strips trailing ]] too', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('New Page]]')
    })

    const createOption = items.find((i) => i.isCreate)
    expect(createOption).toEqual({
      id: '__create__',
      label: 'New Page',
      isCreate: true,
    })
  })

  it('exact match after stripping ]] suppresses "Create new" option', async () => {
    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P1', title: 'My Page' }]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('My Page]]')
    })

    const createOption = items.find((i) => i.isCreate)
    expect(createOption).toBeUndefined()
  })

  it('works correctly for long queries (>2 chars) with trailing ]]', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'F60',
          block_type: 'page',
          content: 'Meeting Notes',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('meeting]]')
    })

    // FTS receives "meeting" (stripped), returns Meeting Notes
    expect(mockedSearchBlocks).toHaveBeenCalledWith('meeting', null, 20, {
      parentId: null,
      tagIds: [],
      scope: { kind: 'spaces', space_ids: ['SPACE_TEST'] },
      includePageGlobs: [],
      excludePageGlobs: [],
      caseSensitive: false,
      wholeWord: false,
      isRegex: false,
      blockTypeFilter: null,
      stateFilter: [],
      priorityFilter: [],
      dueFilter: null,
      scheduledFilter: null,
      propertyFilters: [],
      excludedPropertyFilters: [],
      excludedStateFilter: [],
      excludedPriorityFilter: [],
    })
    const nonCreate = items.filter((i) => !i.isCreate)
    expect(nonCreate).toEqual([expect.objectContaining({ id: 'F60', label: 'Meeting Notes' })])
  })
})

// ── onCreatePage ────────────────────────────────────────────────────────

describe('onCreatePage', () => {
  it('calls createPageInSpace with content and current space id', async () => {
    mockedCreatePageInSpace.mockResolvedValueOnce('NEW_PAGE_1')

    const { result } = renderHook(() => useBlockResolve())

    let newId = ''
    await act(async () => {
      newId = await result.current.onCreatePage('Brand New Page')
    })

    expect(mockedCreatePageInSpace).toHaveBeenCalledWith(null, 'Brand New Page', 'SPACE_TEST')
    // Phase 2 — the legacy `createBlock({ blockType: 'page' })`
    // path is no longer invoked; the space-aware wrapper replaces it.
    expect(mockedCreateBlock).not.toHaveBeenCalled()
    expect(newId).toBe('NEW_PAGE_1')
  })

  it('updates the resolve store with the new page', async () => {
    mockedCreatePageInSpace.mockResolvedValueOnce('NEW_PAGE_2')

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.onCreatePage('Store Updated Page')
    })

    const cached = useResolveStore.getState().cache.get(keyFor('SPACE_TEST', 'NEW_PAGE_2'))
    expect(cached).toEqual({ title: 'Store Updated Page', deleted: false, resolved: true })
  })

  it('appends the new page to pagesListRef', async () => {
    mockedCreatePageInSpace.mockResolvedValueOnce('NEW_PAGE_3')

    const { result } = renderHook(() => useBlockResolve())

    // Pre-populate pagesListRef
    act(() => {
      result.current.pagesListRef.current = [{ id: 'EXISTING', title: 'Existing Page' }]
    })

    await act(async () => {
      await result.current.onCreatePage('Appended Page')
    })

    expect(result.current.pagesListRef.current).toEqual([
      { id: 'EXISTING', title: 'Existing Page' },
      { id: 'NEW_PAGE_3', title: 'Appended Page' },
    ])
  })

  it('returns the new block id', async () => {
    mockedCreatePageInSpace.mockResolvedValueOnce('RETURNED_ID')

    const { result } = renderHook(() => useBlockResolve())

    let newId = ''
    await act(async () => {
      newId = await result.current.onCreatePage('Test')
    })

    expect(newId).toBe('RETURNED_ID')
  })

  // Phase 2 — defensive guard for the `!isReady` branch.
  it('refuses to create when the space store has not hydrated', async () => {
    useSpaceStore.setState({ currentSpaceId: null, availableSpaces: [], isReady: false })

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await expect(result.current.onCreatePage('New Page')).rejects.toThrow()
    })
    expect(mockedCreatePageInSpace).not.toHaveBeenCalled()
  })
})

// ── Error handling (catch in hook, return []) ─────────────────

describe('error handling', () => {
  it('searchTags returns [] when listAllTagsInSpace rejects', async () => {
    mockedListAllTagsInSpace.mockRejectedValue(new Error('IPC: tags unavailable'))

    const { result } = renderHook(() => useBlockResolve())

    let items: unknown
    await act(async () => {
      items = await result.current.searchTags('test')
    })
    expect(items).toEqual([])
  })

  it('searchPages returns [] when searchBlocks rejects (long query)', async () => {
    mockedSearchBlocks.mockRejectedValue(new Error('FTS index corrupt'))

    const { result } = renderHook(() => useBlockResolve())

    let items: unknown
    await act(async () => {
      items = await result.current.searchPages('long query')
    })
    expect(items).toEqual([])
  })

  it('searchPages returns [] when listAllPagesInSpace rejects (short query, empty cache)', async () => {
    mockedListAllPagesInSpace.mockRejectedValue(new Error('DB connection lost'))

    const { result } = renderHook(() => useBlockResolve())
    // pagesListRef is empty by default, so it will fall back to listAllPagesInSpace

    let items: unknown
    await act(async () => {
      items = await result.current.searchPages('ab')
    })
    expect(items).toEqual([])
  })

  it('onCreatePage propagates createPageInSpace rejection', async () => {
    mockedCreatePageInSpace.mockRejectedValue(new Error('write permission denied'))

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await expect(result.current.onCreatePage('New Page')).rejects.toThrow(
        'write permission denied',
      )
    })
  })
})

// ── pagesListRef ────────────────────────────────────────────────────────

describe('pagesListRef', () => {
  it('is initially an empty array', () => {
    const { result } = renderHook(() => useBlockResolve())
    expect(result.current.pagesListRef.current).toEqual([])
  })

  it('is a mutable ref that can be set externally', () => {
    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'EXT1', title: 'External Page' }]
    })

    expect(result.current.pagesListRef.current).toEqual([{ id: 'EXT1', title: 'External Page' }])
  })
})

// ── pagesListRef space-switch invalidation ───────────────────────
//
// The hook instance survives page-editor→page-editor space switches
// (ViewDispatcher → PageEditor → BlockTree mount without keys), so the
// lazily-filled cache must be dropped when `currentSpaceId` changes —
// otherwise ≤2-char `[[` picker queries keep serving the PREVIOUS
// space's pages.

describe('pagesListRef — space-switch invalidation (#732)', () => {
  function pageRow(id: string, content: string) {
    return {
      id,
      content,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
    }
  }

  it('clears the lazily-filled cache when the active space changes', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([pageRow('PA', 'Alpha')])

    const { result } = renderHook(() => useBlockResolve())

    // Short query lazily fills the cache for SPACE_TEST.
    await act(async () => {
      await result.current.searchPages('al')
    })
    expect(result.current.pagesListRef.current).toEqual([{ id: 'PA', title: 'Alpha' }])

    // Space switch → the cache must be invalidated.
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
    })
    expect(result.current.pagesListRef.current).toEqual([])
  })

  it('refetches from the NEW space on the next short query after a switch', async () => {
    mockedListAllPagesInSpace
      .mockResolvedValueOnce([pageRow('PA', 'Alpha A')])
      .mockResolvedValueOnce([pageRow('PB', 'Alpha B')])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('al')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenLastCalledWith(
      { kind: 'active', space_id: 'SPACE_TEST' },
      null,
    )

    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
    })

    // Cache was cleared, so the next short query falls back to the IPC,
    // scoped to the NEW space — and serves the new space's pages only.
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('al')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenLastCalledWith(
      { kind: 'active', space_id: 'SPACE_B' },
      null,
    )
    const ids = items.filter((i) => !i.isCreate).map((i) => i.id)
    expect(ids).toContain('PB')
    expect(ids).not.toContain('PA')
  })

  it('does not persist a lazy fill that resolves after a mid-flight space switch', async () => {
    let resolveFetch: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    mockedListAllPagesInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    // Start a short-query fill for SPACE_TEST, but don't let it resolve.
    let inFlight: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight = result.current.searchPages('al')
    })

    // Switch spaces while the fetch is in flight…
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
    })

    // …then let the OLD space's response land. It must not re-seed the
    // just-invalidated cache.
    await act(async () => {
      resolveFetch([pageRow('PA', 'Alpha')])
      await inFlight
    })
    expect(result.current.pagesListRef.current).toEqual([])
  })

  it('does NOT clear the cache on unrelated space-store writes', () => {
    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P1', title: 'Kept' }]
      useSpaceStore.setState({
        isReady: true,
        availableSpaces: [
          { id: 'SPACE_TEST', name: 'Test', accent_color: null },
          { id: 'SPACE_B', name: 'B', accent_color: null },
        ],
      })
    })

    expect(result.current.pagesListRef.current).toEqual([{ id: 'P1', title: 'Kept' }])
  })
})

// ── searchTags caching ────────────────────────────────
//
// `searchTags` used to call `listAllTagsInSpace` on EVERY keystroke with no
// client-side cache, unlike the sibling `searchPages` path (which fills
// `pagesListRef` once and filters subsequent keystrokes client-side via
// `matchSorter`). The fix mirrors that pattern with a `tagsListRef`: the
// first call fills the cache (and seeds the resolve store once), subsequent
// calls filter the cached list client-side without another IPC round trip.

describe('searchTags — client-side cache (#3277)', () => {
  function tagRow(id: string, name: string) {
    return { tag_id: id, name, usage_count: 1, updated_at: '2024-01-01' }
  }

  // `mockResolvedValueOnce` queues survive `vi.clearAllMocks()` (which only
  // clears call history, not queued implementations) — an unconsumed queued
  // value here would otherwise leak into a LATER, unrelated test in this
  // file and corrupt its IPC response. Every test below fully resets the
  // mock so its queue can never outlive it.
  afterEach(() => {
    mockedListAllTagsInSpace.mockReset()
  })

  it('does not re-fetch listAllTagsInSpace on a second keystroke — filters the cached list client-side', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      tagRow('T1', 'project'),
      tagRow('T2', 'projection'),
      tagRow('T3', 'zzz-unrelated'),
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchTags('p')
    })
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('pro')
    })

    // Still exactly ONE IPC call across both keystrokes — the second
    // keystroke was served entirely from the client-side cache.
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)
    const tagItems = items.filter((i) => !i.isCreate).map((i) => i.id)
    expect(tagItems).toEqual(expect.arrayContaining(['T1', 'T2']))
    expect(tagItems).not.toContain('T3')
  })

  it('only calls batchSet once (on the fill), not on every subsequent keystroke', async () => {
    // Queue a SECOND, genuinely different response too: if the fix were
    // absent and the hook re-fetched on the second keystroke, that second
    // response would seed the store with NEW rows and bump the spy to 2 —
    // a diffing no-op (like identical repeated data) can't hide behind
    // #753's idempotent-batchSet short-circuit here.
    mockedListAllTagsInSpace
      .mockResolvedValueOnce([tagRow('T10', 'urgent')])
      .mockResolvedValueOnce([tagRow('T10', 'urgent'), tagRow('T11', 'urgent-followup')])
    // Spy directly on the store action so the assertion isn't a proxy
    // measurement — it counts the exact call the "move batchSet behind the
    // fill guard" change targets.
    const batchSetSpy = vi.spyOn(useResolveStore.getState(), 'batchSet')

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchTags('u')
    })
    expect(batchSetSpy).toHaveBeenCalledTimes(1)

    await act(async () => {
      await result.current.searchTags('ur')
    })

    // A second keystroke served from the client-side cache must NOT call
    // batchSet again.
    expect(batchSetSpy).toHaveBeenCalledTimes(1)
    batchSetSpy.mockRestore()
    // Drain the queue in case the fix (correctly) never consumed the
    // second queued value — the shared `afterEach` above resets regardless,
    // this just documents why a leftover queued value here is expected.
  })

  it('refetches from the NEW space on the next query after a space switch', async () => {
    mockedListAllTagsInSpace
      .mockResolvedValueOnce([tagRow('TA', 'alpha-a')])
      .mockResolvedValueOnce([tagRow('TB', 'alpha-b')])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchTags('al')
    })
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)

    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
    })

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('al')
    })

    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(2)
    const ids = items.filter((i) => !i.isCreate).map((i) => i.id)
    expect(ids).toContain('TB')
    expect(ids).not.toContain('TA')
  })
})

// ── resolve-store seeding space guard ────────────────────────────
//
// `populatePageResolveCache` seeds the resolve store, which keys rows by the
// active space at WRITE time (`batchSet` → `activeSpaceId()`). A stale
// in-flight `searchPages` response from the OLD space could still resolve
// after a space switch and seed old-space rows under the NEW space's keys —
// silent cross-space data. The fix captures the active space at request time
// and drops the seed if the space changed (mirrors the captured-space
// guard above, but for the resolve store rather than `pagesListRef`).

describe('searchPages — resolve-store space guard (#853)', () => {
  function ftsPageHit(id: string, content: string) {
    return {
      id,
      block_type: 'page',
      content,
      parent_id: null,
      position: null,
      deleted_at: null,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
      page_id: null,
    }
  }

  function ftsResponse(items: Array<ReturnType<typeof ftsPageHit>>) {
    return { items, next_cursor: null, has_more: false, total_count: null }
  }

  it('does not seed the resolve store for the NEW space with an old-space response', async () => {
    // Resolve store flushes the old space's entries on switch; emulate the
    // post-switch empty bucket for SPACE_B.
    useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })

    let resolveFetch: (resp: ReturnType<typeof ftsResponse>) => void = () => {}
    mockedSearchBlocks.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve as typeof resolveFetch
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    // Start an FTS search (>2 chars) in SPACE_TEST; keep it in flight.
    let inFlight: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight = result.current.searchPages('alpha')
    })

    // Switch to SPACE_B while the SPACE_TEST search is still pending.
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
    })

    // The OLD space's response lands AFTER the switch.
    await act(async () => {
      resolveFetch(ftsResponse([ftsPageHit('PA', 'Alpha (space A page)')]))
      await inFlight
    })

    // The resolve store must NOT have seeded PA under SPACE_B's key — doing so
    // would surface space A's page title while the user is in space B.
    expect(useResolveStore.getState().cache.has(keyFor('SPACE_B', 'PA'))).toBe(false)
  })

  it('still seeds the resolve store when the space is unchanged', async () => {
    useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })
    mockedSearchBlocks.mockResolvedValueOnce(ftsResponse([ftsPageHit('PA', 'Alpha')]))

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('alpha')
    })

    // Same space throughout → the resolve store is seeded under SPACE_TEST.
    expect(useResolveStore.getState().cache.get(keyFor('SPACE_TEST', 'PA'))?.title).toBe('Alpha')
  })
})

// SearchTags and searchBlockRefs seed the SAME shared resolve
// cache as searchPages but, before this fix, neither captured the request
// space nor gated their `batchSet` writeback — the guard existed only
// for `populatePageResolveCache`. Cloned from the searchPages #853 tests
// above.

describe('searchTags — resolve-store space guard (#853)', () => {
  it('does not seed the resolve store for the NEW space with an old-space response', async () => {
    useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })

    let resolveFetch: (
      tags: Array<{
        tag_id: string
        name: string
        usage_count: number
        updated_at: string
      }>,
    ) => void = () => {}
    mockedListAllTagsInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve as typeof resolveFetch
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    // Start a tag search in SPACE_TEST; keep it in flight.
    let inFlight: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight = result.current.searchTags('al')
    })

    // Switch to SPACE_B while the SPACE_TEST fetch is still pending.
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
    })

    // The OLD space's response lands AFTER the switch.
    await act(async () => {
      resolveFetch([{ tag_id: 'TA', name: 'alpha', usage_count: 1, updated_at: '2024-01-01' }])
      await inFlight
    })

    // Must NOT have seeded TA under SPACE_B's key — doing so would surface
    // space A's tag name while the user is in space B.
    expect(useResolveStore.getState().cache.has(keyFor('SPACE_B', 'TA'))).toBe(false)
  })

  it('still seeds the resolve store when the space is unchanged', async () => {
    useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      { tag_id: 'TA', name: 'alpha', usage_count: 1, updated_at: '2024-01-01' },
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchTags('al')
    })

    expect(useResolveStore.getState().cache.get(keyFor('SPACE_TEST', 'TA'))?.title).toBe('alpha')
  })
})

describe('searchBlockRefs — resolve-store space guard (#853)', () => {
  function blockHit(id: string, content: string) {
    return {
      id,
      block_type: 'content' as const,
      content,
      parent_id: null,
      position: 0,
      deleted_at: null,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
      page_id: null,
    }
  }

  function blocksResponse(items: Array<ReturnType<typeof blockHit>>) {
    return { items, next_cursor: null, has_more: false, total_count: null }
  }

  it('labels a row with the text its block shows', async () => {
    const page = '01KP36KDG2ABCDEFGHJKMNPQRS'
    useResolveStore.getState().set(page, 'My Page', false)
    mockedSearchBlocks.mockResolvedValueOnce(
      blocksResponse([blockHit('BR1', `A **bold** [[${page}]]\nmore`)]),
    )

    const { result } = renderHook(() => useBlockResolve())
    await expect(result.current.searchBlockRefs('bold')).resolves.toMatchObject([
      { id: 'BR1', label: 'A bold My Page' },
    ])
  })

  it('does not seed the resolve store for the NEW space with an old-space response', async () => {
    useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })

    let resolveFetch: (resp: ReturnType<typeof blocksResponse>) => void = () => {}
    mockedSearchBlocks.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve as typeof resolveFetch
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    let inFlight: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight = result.current.searchBlockRefs('some block')
    })

    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
    })

    await act(async () => {
      resolveFetch(blocksResponse([blockHit('BRX', 'block from space A')]))
      await inFlight
    })

    expect(useResolveStore.getState().cache.has(keyFor('SPACE_B', 'BRX'))).toBe(false)
  })

  it('still seeds the resolve store when the space is unchanged', async () => {
    useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })
    mockedSearchBlocks.mockResolvedValueOnce(blocksResponse([blockHit('BRX', 'some block')]))

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchBlockRefs('some block')
    })

    expect(useResolveStore.getState().cache.get(keyFor('SPACE_TEST', 'BRX'))?.title).toBe(
      'some block',
    )
  })
})

// ── searchPages alias matching ────────────────────────────────
//
// Replaced the exact-match `resolvePageByAlias` call with the
// prefix-indexed `listPageAliasesByPrefix` so every keystroke after `[[`
// folds matching aliases into the result list. Each row of the returned
// `[pageId, alias, title]` tuple becomes one picker item that carries
// the matched `alias` text on `aliasText` (used by the input-rule's
// exact-match disambiguation).

describe('searchPages — alias prefix matching', () => {
  it('prepends every alias prefix match in returned order', async () => {
    // FTS returns no direct matches
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    // Backend returned two prefix-aliased rows for query "w" — both
    // should surface, in the order the backend chose (shortest-first).
    mockedListPageAliasesByPrefix.mockResolvedValueOnce([
      ['PAGE_A', 'wgm', 'WGM'],
      ['PAGE_B', 'weekly', 'Weekly Review'],
    ])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('weekly-meeting')
    })

    expect(mockedListPageAliasesByPrefix).toHaveBeenCalledWith('weekly-meeting', 50, {
      kind: 'active',
      space_id: 'SPACE_TEST',
    })

    // Both alias matches should be at the top, in the returned order.
    const nonCreate = items.filter((i) => !i.isCreate)
    expect(nonCreate).toHaveLength(2)
    expect(nonCreate[0]).toEqual({
      id: 'PAGE_A',
      label: 'WGM (alias: wgm)',
      title: 'WGM',
      isAlias: true,
      aliasText: 'wgm',
    })
    expect(nonCreate[1]).toEqual({
      id: 'PAGE_B',
      label: 'Weekly Review (alias: weekly)',
      title: 'Weekly Review',
      isAlias: true,
      aliasText: 'weekly',
    })
  })

  it.each([
    ["another page's whole alias, in any case", 'Oporto', false],
    ['only the start of an alias', 'opor', true],
  ])('offers to create a page for %s: %s → %s', async (_what, query, offered) => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedListPageAliasesByPrefix.mockResolvedValueOnce([['PAGE_A', 'oporto', 'Porto']])

    const { result } = renderHook(() => useBlockResolve())
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages(query)
    })

    expect(items.map((i) => i.id)).toEqual(offered ? ['PAGE_A', '__create__'] : ['PAGE_A'])
  })

  it('dedupes alias match when page already present from FTS', async () => {
    // FTS already has the page
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'ALIAS_PAGE_2',
          block_type: 'page',
          content: 'Weekly Review',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    // Alias prefix lookup also returns the same page
    mockedListPageAliasesByPrefix.mockResolvedValueOnce([
      ['ALIAS_PAGE_2', 'weekly', 'Weekly Review'],
    ])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('weekly')
    })

    // The alias match should NOT be duplicated — same-page dedupe.
    const nonCreate = items.filter((i) => !i.isCreate)
    expect(nonCreate).toHaveLength(1)
    expect(nonCreate[0]).toEqual(
      expect.objectContaining({ id: 'ALIAS_PAGE_2', label: 'Weekly Review' }),
    )
    // The single match is the FTS row, not the alias row (which would
    // carry `isAlias: true`).
    expect(nonCreate[0]?.isAlias).toBeUndefined()
  })

  it('alias prefix lookup failure does not abort picker', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    // Alias lookup throws
    mockedListPageAliasesByPrefix.mockRejectedValue(new Error('alias service down'))

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      // Should NOT throw — service failure is logged + swallowed
      items = await result.current.searchPages('broken-alias')
    })

    // Only the create option should be present (no FTS matches in fixture)
    expect(items).toEqual([{ id: '__create__', label: 'broken-alias', isCreate: true }])
  })

  it('handles null alias title as "Untitled"', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    mockedListPageAliasesByPrefix.mockResolvedValueOnce([['ALIAS_PAGE_3', 'mystery', null]])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('mystery')
    })

    const nonCreate = items.find((i) => !i.isCreate)
    expect(nonCreate).toEqual({
      id: 'ALIAS_PAGE_3',
      label: 'Untitled (alias: mystery)',
      title: '',
      isAlias: true,
      aliasText: 'mystery',
    })
  })

  // Same "same class of gap" the issue calls out for this
  // function: it mapped only `null` (`title ?? 'Untitled'`), so a
  // whitespace-only alias title produced a label starting with
  // `" (alias: …)"` instead of the placeholder.
  it('handles a whitespace-only alias title as "Untitled" (#4153)', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    mockedListPageAliasesByPrefix.mockResolvedValueOnce([['ALIAS_PAGE_4', 'blank-page', '   ']])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('blank-page')
    })

    const nonCreate = items.find((i) => !i.isCreate)
    expect(nonCreate).toEqual({
      id: 'ALIAS_PAGE_4',
      label: `${t('block.untitled')} (alias: blank-page)`,
      title: '   ',
      isAlias: true,
      aliasText: 'blank-page',
    })
  })

  it('does not call listPageAliasesByPrefix for empty query', async () => {
    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P1', title: 'Some Page' }]
    })

    await act(async () => {
      await result.current.searchPages('')
    })

    expect(mockedListPageAliasesByPrefix).not.toHaveBeenCalled()
  })
})

// ── Priority ordering ────────────────────────────────────────
//
// After the strategy extraction, the dispatcher runs resolvers in a fixed
// priority order:
//   1. Short/long match strategy (cache vs FTS)
//   2. Resolve-cache population
//   3. Alias match prepended
//   4. "Create new page" appended
// These tests lock the observable order so future refactors can't silently
// reshuffle it.

describe('searchPages — strategy priority ordering', () => {
  it('orders results: alias first, then FTS matches, then create last', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'FTS_HIT_1',
          block_type: 'page',
          content: 'Meeting Notes',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
        {
          id: 'FTS_HIT_2',
          block_type: 'page',
          content: 'Team Meeting',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedListPageAliasesByPrefix.mockResolvedValueOnce([
      ['ALIAS_ONLY', 'meetings', 'Aliased Page'],
    ])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('meeting')
    })

    // Exact order: alias → FTS matches → create
    expect(items).toHaveLength(4)
    expect(items[0]).toEqual({
      id: 'ALIAS_ONLY',
      label: 'Aliased Page (alias: meetings)',
      title: 'Aliased Page',
      isAlias: true,
      aliasText: 'meetings',
    })
    expect(items[1]?.id).toBe('FTS_HIT_1')
    expect(items[2]?.id).toBe('FTS_HIT_2')
    expect(items[3]).toEqual({ id: '__create__', label: 'meeting', isCreate: true })
  })

  it('orders results: alias first, then cache matches, then create last (short query)', async () => {
    mockedListPageAliasesByPrefix.mockResolvedValueOnce([['ALIAS_SHORT', 'abc', 'Alias Target']])

    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [
        { id: 'C1', title: 'abc page' },
        { id: 'C2', title: 'abc other' },
      ]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('ab')
    })

    // Alias prepended, cache matches in order, create appended
    expect(items).toHaveLength(4)
    expect(items[0]?.id).toBe('ALIAS_SHORT')
    expect(items[0]?.isAlias).toBe(true)
    const middleIds = [items[1]?.id, items[2]?.id]
    expect(middleIds).toContain('C1')
    expect(middleIds).toContain('C2')
    expect(items[3]?.id).toBe('__create__')
  })

  it('populates resolve cache for all non-create matches (excluding alias id when already present)', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'CACHE_POP_1',
          block_type: 'page',
          content: 'Sample Page',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedListPageAliasesByPrefix.mockResolvedValueOnce([])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('sample')
    })

    // Cache population happens BEFORE alias lookup and BEFORE create option,
    // so only FTS/cache-strategy matches should be in the resolve store,
    // never the "__create__" synthetic id.
    // Cache is composite-keyed (`${spaceId}::${ulid}`).
    const cache = useResolveStore.getState().cache
    expect(cache.get(keyFor('SPACE_TEST', 'CACHE_POP_1'))).toEqual({
      title: 'Sample Page',
      deleted: false,
      resolved: true,
    })
    expect(cache.get(keyFor('SPACE_TEST', '__create__'))).toBeUndefined()
  })

  it('short-query strategy handles namespaced titles via formatNamespacedLabel', async () => {
    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [
        { id: 'NS_A', title: 'work/projects/alpha' },
        { id: 'NS_B', title: 'beta' },
      ]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    const nsItem = items.find((i) => i.id === 'NS_A')
    expect(nsItem?.label).toBe('alpha')
    expect(nsItem?.breadcrumb).toBe('work / projects')

    const plainItem = items.find((i) => i.id === 'NS_B')
    expect(plainItem?.label).toBe('beta')
    expect(plainItem?.breadcrumb).toBeUndefined()
  })

  it('long-query strategy caps cached and FTS matches together at 20', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: Array.from({ length: 2 }, (_, i) => ({
        id: `FTS_CAP_${i}`,
        block_type: 'page' as const,
        content: `ReportHit ${i}`,
        parent_id: null,
        position: null,
        deleted_at: null,
        todo_state: null,
        priority: null,
        due_date: null,
        scheduled_date: null,
        page_id: null,
      })),
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = Array.from({ length: 30 }, (_, i) => ({
        id: `CACHE_CAP_${i}`,
        title: `reportcache ${i}`,
      }))
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('report')
    })

    const nonCreate = items.filter((i) => !i.isCreate && !i.isAlias)
    expect(nonCreate).toHaveLength(20)
    expect(nonCreate[0]?.id).toBe('CACHE_CAP_0')
  })

  it('preserves alias priority even when FTS strategy runs', async () => {
    // FTS returns a result; alias must still be prepended first
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'FTS_BEHIND',
          block_type: 'page',
          content: 'Some Content',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedListPageAliasesByPrefix.mockResolvedValueOnce([
      ['ALIAS_FIRST', 'content', 'Canonical Page'],
    ])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('content')
    })

    const nonCreate = items.filter((i) => !i.isCreate)
    expect(nonCreate[0]?.id).toBe('ALIAS_FIRST')
    expect(nonCreate[0]?.isAlias).toBe(true)
    expect(nonCreate[1]?.id).toBe('FTS_BEHIND')
  })
})

// ── Icons in picker items ────────────────────────────────────────

describe('searchTags — icons', () => {
  it('includes icon in tag picker items', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      { tag_id: 'T100', name: 'work', usage_count: 1, updated_at: '2024-01-01' },
    ])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('work')
    })

    const tagItem = items.find((i) => i.id === 'T100')
    expect(tagItem).toBeDefined()
    expect(tagItem?.icon).toBeDefined()
  })
})

describe('searchPages — icons and breadcrumbs', () => {
  it('includes icon in page picker items', async () => {
    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P100', title: 'My Page' }]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('my')
    })

    const pageItem = items.find((i) => i.id === 'P100')
    expect(pageItem).toBeDefined()
    expect(pageItem?.icon).toBeDefined()
  })

  it('adds breadcrumb for namespaced page titles', async () => {
    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'NS1', title: 'work/meetings/standup' }]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    const nsItem = items.find((i) => i.id === 'NS1')
    expect(nsItem).toBeDefined()
    expect(nsItem?.label).toBe('standup')
    expect(nsItem?.breadcrumb).toBe('work / meetings')
  })

  it('does not add breadcrumb for non-namespaced pages', async () => {
    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P200', title: 'Simple Page' }]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    const simpleItem = items.find((i) => i.id === 'P200')
    expect(simpleItem).toBeDefined()
    expect(simpleItem?.label).toBe('Simple Page')
    expect(simpleItem?.breadcrumb).toBeUndefined()
  })

  it('adds breadcrumb for namespaced pages via FTS (long query)', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'FNS1',
          block_type: 'page',
          content: 'projects/frontend/react-app',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('react')
    })

    const nsItem = items.find((i) => i.id === 'FNS1')
    expect(nsItem).toBeDefined()
    expect(nsItem?.label).toBe('react-app')
    expect(nsItem?.breadcrumb).toBe('projects / frontend')
  })
})

describe('searchBlockRefs — icons', () => {
  it('includes icon in block ref picker items', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'BR1',
          block_type: 'content',
          content: 'Some block content',
          parent_id: null,
          position: 0,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchBlockRefs>> = []
    await act(async () => {
      items = await result.current.searchBlockRefs('some block')
    })

    expect(items).toHaveLength(1)
    // Not the `#` of a tag.
    expect(items[0]?.icon).toBe(Parentheses)
  })

  it('names a journal day as the rest of the app does, as a row and as the page above one', async () => {
    useResolveStore.getState().set('DAY', '2026-11-04', false)
    const row = { position: 0, deleted_at: null, todo_state: null, priority: null }
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        { ...row, id: 'DAY', block_type: 'page', content: '2026-11-04', parent_id: null },
        { ...row, id: 'B', block_type: 'content', content: '2026-11-04', parent_id: 'DAY' },
        { ...row, id: 'C', block_type: 'content', content: 'Nested', parent_id: 'NOT_CACHED' },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    const { result } = renderHook(() => useBlockResolve())
    let items: Awaited<ReturnType<typeof result.current.searchBlockRefs>> = []
    await act(async () => {
      items = await result.current.searchBlockRefs('2026')
    })
    expect(items.map(({ label, breadcrumb }) => [label, breadcrumb])).toEqual([
      ['Wed, Nov 4, 2026', undefined],
      ['2026-11-04', 'Wed, Nov 4, 2026'],
      // A parent whose title is not known yet leaves the row its text alone.
      ['Nested', ''],
    ])
  })

  it('shows parent page title as breadcrumb when available', async () => {
    // Pre-populate the resolve cache with a parent page
    useResolveStore.getState().set('PARENT_PAGE', 'My Page Title', false)

    mockedSearchBlocks.mockResolvedValueOnce({
      items: [
        {
          id: 'BR2',
          block_type: 'content',
          content: 'A child block',
          parent_id: 'PARENT_PAGE',
          position: 0,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchBlockRefs>> = []
    await act(async () => {
      items = await result.current.searchBlockRefs('child block')
    })

    expect(items).toHaveLength(1)
    expect(items[0]?.breadcrumb).toBe('My Page Title')
  })

  it('resolves per-row parent breadcrumbs across multiple results (#1637)', async () => {
    // The active space is read once before the per-row map; each row
    // must still resolve its own parent against that single space id.
    useResolveStore.getState().set('PARENT_A', 'Page A', false)
    useResolveStore.getState().set('PARENT_B', 'Page B', false)

    const mkItem = (id: string, parent: string | null) => ({
      id,
      block_type: 'content' as const,
      content: `block ${id}`,
      parent_id: parent,
      position: 0,
      deleted_at: null,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
      page_id: null,
      // CreateBlock resolves WithOps<BlockRow>.
      op_refs: [],
    })

    mockedSearchBlocks.mockResolvedValueOnce({
      items: [mkItem('BRA', 'PARENT_A'), mkItem('BRB', 'PARENT_B'), mkItem('BRC', null)],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchBlockRefs>> = []
    await act(async () => {
      items = await result.current.searchBlockRefs('block')
    })

    expect(items).toHaveLength(3)
    expect(items[0]?.breadcrumb).toBe('Page A')
    expect(items[1]?.breadcrumb).toBe('Page B')
    expect(items[2]?.breadcrumb).toBeUndefined()
  })

  // The `((` block-ref picker's own null-content fallback
  // must also route through the live i18n instance, not a hardcoded
  // English literal. Same runtime-override technique as the page-picker
  // proof above: only passes if the production code calls into i18n at
  // call time for this string.
  it('routes null block content through the live i18n instance, not a hardcoded literal (#4153)', async () => {
    const original = i18n.t('block.untitled')
    i18n.addResource('en', 'translation', 'block.untitled', 'UNTITLED_OVERRIDE_4153_BR')
    try {
      mockedSearchBlocks.mockResolvedValueOnce({
        items: [
          {
            id: 'BR3',
            block_type: 'content',
            content: null,
            parent_id: null,
            position: 0,
            deleted_at: null,
            todo_state: null,
            priority: null,
            due_date: null,
            scheduled_date: null,
            page_id: null,
          },
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      })

      const { result } = renderHook(() => useBlockResolve())

      let items: Awaited<ReturnType<typeof result.current.searchBlockRefs>> = []
      await act(async () => {
        items = await result.current.searchBlockRefs('some block')
      })

      expect(items).toEqual([
        expect.objectContaining({ id: 'BR3', label: 'UNTITLED_OVERRIDE_4153_BR' }),
      ])
    } finally {
      i18n.addResource('en', 'translation', 'block.untitled', original)
    }
  })
})

// The block-ref picker's residual of the blank-row bug.
// #4153 fixed the `[[` page picker (a whitespace-only title now renders the
// "Untitled" placeholder instead of a blank row) but deliberately left
// `searchBlockRefs` on the exact-`null` test, since block content is a
// different surface with its own truncation rules (first LINE only). Both
// shapes below produce an unlabelled row via the OLD exact-`null` test:
// whitespace-only content is not `=== null`, and content starting with a
// newline makes `content.split('\n')[0]` empty even though later lines hold
// real text.
describe('searchBlockRefs — untitled placeholder for blank content (#4190)', () => {
  // Every `search_blocks` fixture in this file used to say
  // `block_type: 'block'`, which is OUTSIDE the closed `content | tag | page`
  // domain `0005_block_type_check.sql` enforces. `searchBlockRefs` now gates
  // on that column (`resolveStoreTitle`), so an out-of-domain fixture would
  // take the page/tag arm and quietly stop testing the block path at all —
  // the mirror image of how the ungated seeder originally shipped green.
  const mkBlock = (id: string, content: string | null) => ({
    id,
    block_type: 'content' as const,
    content,
    parent_id: null,
    position: 0,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
    page_id: null,
  })

  it('renders the "Untitled" placeholder for whitespace-only block content, not a blank label', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [mkBlock('BR10', '   ')],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchBlockRefs>> = []
    await act(async () => {
      items = await result.current.searchBlockRefs('some block')
    })

    expect(items).toEqual([expect.objectContaining({ id: 'BR10', label: t('block.untitled') })])
  })

  it('renders the "Untitled" placeholder for newline-leading block content, not a blank label', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [mkBlock('BR11', '\nreal text')],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchBlockRefs>> = []
    await act(async () => {
      items = await result.current.searchBlockRefs('some block')
    })

    expect(items).toEqual([expect.objectContaining({ id: 'BR11', label: t('block.untitled') })])
  })

  // Before this fix, the resolve-store seed for newline-leading
  // content stored the RAW content (`'\nreal text'`) while the picker row
  // above independently derived "Untitled" for display. A block-ref chip
  // reads the STORED title, so it rendered blank even though this exact
  // row read "Untitled". The seed now applies the same normalisation, so
  // the stored title — what the chip actually renders — is non-blank too.
  it('seeds the resolve store with the "Untitled" placeholder for newline-leading content too, not the raw blank-first-line content', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [mkBlock('BR11B', '\nreal text')],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchBlockRefs('some block')
    })

    expect(useResolveStore.getState().cache.get(keyFor('SPACE_TEST', 'BR11B'))).toEqual({
      title: t('block.untitled'),
      deleted: false,
      resolved: true,
    })
  })

  // A genuinely-titled block must keep rendering its real title — a fix that
  // shows the placeholder unconditionally is not a fix.
  it('still renders the real first line for a genuinely-titled block', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [mkBlock('BR12', 'real title\nsecond line')],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchBlockRefs>> = []
    await act(async () => {
      items = await result.current.searchBlockRefs('some block')
    })

    expect(items).toEqual([expect.objectContaining({ id: 'BR12', label: 'real title' })])
  })

  // The resolve-store title seed (consumed by the block-ref chip /
  // block link renderers) gets the same trimmed-empty test as the picker
  // label above, via the shared `normalizeBlockRefTitle` helper
  // (`@/lib/block-title`) — now the SAME first-line-capped shape as the
  // picker label, not the untruncated full content the pre-#4228 seed wrote.
  it('seeds the resolve store with the "Untitled" placeholder for whitespace-only content too', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [mkBlock('BR13', '  \n  ')],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchBlockRefs('some block')
    })

    expect(useResolveStore.getState().cache.get(keyFor('SPACE_TEST', 'BR13'))).toEqual({
      title: t('block.untitled'),
      deleted: false,
      resolved: true,
    })
  })

  // The resolve-store seed is now the FIRST LINE only (capped,
  // Untitled-substituted), same as every other seed call site and both
  // block-ref renderers, which render the stored value verbatim. Storing
  // the full raw content here (the pre-#4228 shape) let this one seed path
  // disagree with the other two and with the chip renderers' own caps.
  it('seeds the resolve store with the first line only for a genuinely-titled multi-line block', async () => {
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [mkBlock('BR14', 'real title\nsecond line')],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchBlockRefs('some block')
    })

    expect(useResolveStore.getState().cache.get(keyFor('SPACE_TEST', 'BR14'))).toEqual({
      title: 'real title',
      deleted: false,
      resolved: true,
    })
  })
})

// ── Fuzzy matching ───────────────────────────────────────────────

describe('searchTags — fuzzy matching', () => {
  it('matches tags via fuzzy matching, not just substring', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      { tag_id: 'TF1', name: 'quick-notes', usage_count: 1, updated_at: '2024-01-01' },
      { tag_id: 'TF2', name: 'quarterly', usage_count: 1, updated_at: '2024-01-01' },
      { tag_id: 'TF3', name: 'unrelated', usage_count: 1, updated_at: '2024-01-01' },
    ])

    const { result } = renderHook(() => useBlockResolve())

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('qn')
    })

    // matchSorter with 'qn' should match 'quick-notes' (q + n)
    const tagIds = items.filter((i) => !i.isCreate).map((i) => i.id)
    expect(tagIds).toContain('TF1')
  })
})

describe('searchPages — fuzzy matching', () => {
  it('matches pages via fuzzy matching for short queries', async () => {
    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [
        { id: 'PF1', title: 'Quick Notes' },
        { id: 'PF2', title: 'Quarterly Report' },
        { id: 'PF3', title: 'Zzz Unrelated' },
      ]
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('qn')
    })

    // matchSorter with 'qn' should match 'Quick Notes' (q + n)
    const pageIds = items.filter((i) => !i.isCreate).map((i) => i.id)
    expect(pageIds).toContain('PF1')
  })
})

// ── Rename / delete invalidation of the picker name caches ──────
//
// `pagesListRef` and `tagsListRef` are filled once per space and filtered
// locally thereafter, and until #4007 a SPACE SWITCH was their only
// invalidation. A page or tag renamed or deleted from any other surface kept
// being offered under its old name for the rest of the session.
//
// Each case below is shaped to be falsifying rather than vacuous: it (a)
// primes the cache with a first picker read, (b) mutates the entity from
// elsewhere, and (c) asserts the SECOND read — the one served from the cache
// — reflects the mutation. The IPC-call-count assertion in every case is the
// other half of the vice: it pins that the cache is still doing its job, so
// "fix" the bug by disabling caching and these tests fail too.

describe('picker name caches — rename & delete invalidation (#4007)', () => {
  function pageRow(id: string, content: string | null) {
    return {
      id,
      content,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
    }
  }

  function tagRow(id: string, name: string) {
    return { tag_id: id, name, usage_count: 1, updated_at: '2024-01-01' }
  }

  afterEach(() => {
    mockedListAllPagesInSpace.mockReset()
    mockedListAllTagsInSpace.mockReset()
  })

  it('a page renamed elsewhere is offered under its NEW title on the next read', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      pageRow('P_REN', 'Old Name'),
      pageRow('P_KEEP', 'Untouched'),
    ])

    const { result } = renderHook(() => useBlockResolve())

    // (a) prime the cache.
    await act(async () => {
      await result.current.searchPages('')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)

    // (b) rename through `@/stores/page-rename` — the documented fan-out
    // entry point every rename surface (PageHeader, undo/redo) goes through.
    act(() => {
      renamePage('P_REN', 'New Name', 'SPACE_TEST')
    })

    // (c) the SECOND read, served from the primed cache.
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    const labels = items.filter((i) => !i.isCreate).map((i) => i.label)
    expect(labels).toContain('New Name')
    expect(labels).not.toContain('Old Name')
    expect(labels).toContain('Untouched')
    // Still exactly ONE IPC: the rename was folded into the cache, not
    // "fixed" by throwing the cache away.
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
  })

  // The cache is served in LIST ORDER — `searchPages('')` slices the first 20
  // rows straight off `pagesListRef`, and the fetch that filled it came back
  // `ORDER BY content COLLATE NOCASE` (see `pages/listing.rs`). A rename
  // patched in place without re-sorting leaves the row parked in its OLD
  // alphabetical slot, which past 20 pages means it is not offered at all.
  it('a renamed page is re-sorted into its new alphabetical slot', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      pageRow('P_A', 'Alpha'),
      pageRow('P_B', 'Beta'),
      pageRow('P_Z', 'Zulu'),
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('')
    })

    act(() => {
      renamePage('P_Z', 'Aardvark', 'SPACE_TEST')
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    expect(items.filter((i) => !i.isCreate).map((i) => i.label)).toEqual([
      'Aardvark',
      'Alpha',
      'Beta',
    ])
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
  })

  it('a renamed tag is re-sorted into its new alphabetical slot', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      tagRow('T_A', 'alpha'),
      tagRow('T_B', 'beta'),
      tagRow('T_Z', 'zulu'),
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchTags('')
    })

    act(() => {
      notifyTagRenamed('T_Z', 'aardvark', 'SPACE_TEST')
    })

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('')
    })

    expect(items.filter((i) => !i.isCreate).map((i) => i.label)).toEqual([
      'aardvark',
      'alpha',
      'beta',
    ])
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)
  })

  // JS `<` compares UTF-16 code units; SQLite's default BINARY
  // collation (the tags `ORDER BY tc.name` query) compares UTF-8 bytes. The
  // two orders disagree specifically when a supplementary-plane character
  // (U+10000+, e.g. an emoji — UTF-16 leading surrogate 0xD800-0xDBFF) is
  // compared against a BMP character whose code point is 0xE000-0xFFFF
  // (e.g. fullwidth Latin 'Ａ', U+FF21): UTF-16 code-unit order places the
  // emoji FIRST (0xD83C < 0xFF21), but UTF-8 byte order places it LAST
  // (its 4-byte encoding leads with 0xF0, which is greater than 'Ａ's
  // 3-byte encoding's 0xEF lead byte). Verified directly:
  //   new TextEncoder().encode('Ａ') → [239, 188, 161]  (leads with 0xEF)
  //   new TextEncoder().encode('🎯') → [240, 159, 142, 175]  (leads with 0xF0)
  // 239 < 240, so BINARY (and the fixed comparator) sorts 'Ａ' before '🎯'.
  it('a tag renamed to a supplementary-plane character sorts by UTF-8 bytes, not UTF-16 code units', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      tagRow('T_BMP', 'Ａ'),
      tagRow('T_EMOJI', 'unrelated'),
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchTags('')
    })

    act(() => {
      notifyTagRenamed('T_EMOJI', '🎯', 'SPACE_TEST')
    })

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('')
    })

    // SQLite BINARY order: 'Ａ' (0xEF...) before '🎯' (0xF0...).
    expect(items.filter((i) => !i.isCreate).map((i) => i.label)).toEqual(['Ａ', '🎯'])
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)
  })

  // `compareUtf8Bytes` must reproduce memcmp-style BINARY ordering
  // for an equal-byte-prefix pair that differs only in length: SQLite sorts
  // the SHORTER string first ('ab' < 'abc'), which is also what the byte
  // loop falls through to (`aBytes.length - bBytes.length`) once every byte
  // up to the shorter length has compared equal.
  it('a tag renamed to an equal-prefix, shorter name sorts before the longer one it prefixes', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      tagRow('T_LONG', 'abc'),
      tagRow('T_SHORT', 'unrelated'),
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchTags('')
    })

    act(() => {
      notifyTagRenamed('T_SHORT', 'ab', 'SPACE_TEST')
    })

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('')
    })

    // SQLite BINARY order: 'ab' (shorter, equal prefix) before 'abc'.
    expect(items.filter((i) => !i.isCreate).map((i) => i.label)).toEqual(['ab', 'abc'])
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)
  })

  // #4131, cause 1 — `NOCASE` folds ASCII `A`-`Z` only; `String.toLowerCase()`
  // folds every cased Unicode character. The Kelvin sign 'K' (U+212A) is not
  // ASCII, so `NOCASE` leaves it untouched and its raw UTF-8 bytes
  // (0xE2 0x84 0xAA) sort AFTER 'z' (0x7A). `toLowerCase()` instead folds it
  // to 'k' (U+006B), which then sorts BEFORE 'z'. Verified directly:
  //   'K'.toLowerCase() === 'k', so 'k' < 'z' (0x6B < 0x7A) — the bug's order
  //   an ASCII-only fold leaves 'K' as U+212A — bytes [0xE2,0x84,0xAA] > 'z's
  //   [0x7A] — the fixed order
  // Both sides of this pair are BMP characters compared one code unit deep,
  // so this isolates the fold divergence from the byte-order one:
  // the pair would sort identically under either compare strategy once
  // folded the same way.
  it('a page renamed to a Kelvin-sign title sorts after z, by ASCII-only fold not Unicode', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      pageRow('P_Z', 'z'),
      pageRow('P_K', 'unrelated'),
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('')
    })

    act(() => {
      renamePage('P_K', 'K', 'SPACE_TEST') // Kelvin sign, NOT ascii 'K'
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    // NOCASE order: 'z' before the Kelvin sign.
    expect(items.filter((i) => !i.isCreate).map((i) => i.label)).toEqual(['z', 'K'])
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
  })

  // #4131, cause 2 — the byte-order divergence, still live for pages
  // before this fix. Neither side of this pair has a case mapping (a
  // Private-Use-Area character and a dart emoji both fold to themselves
  // under BOTH `toLowerCase()` and an ASCII-only fold), so this isolates the
  // byte-order divergence from the fold one above. UTF-16 code-unit order
  // puts the emoji's leading surrogate (0xD83C) below the PUA character's
  // single unit (0xE000); UTF-8 byte order puts the emoji's 4-byte lead
  // (0xF0) above the PUA character's 3-byte lead (0xEE). Verified directly:
  //   bytes(U+E000) = [0xEE,0x80,0x80], bytes('🎯') = [0xF0,0x9F,0x8E,0xAF]
  //   U+E000 < U+1F3AF is false (UTF-16 compare puts the emoji first) — the bug
  //   0xEE < 0xF0 (UTF-8 byte compare puts the PUA char first) — the fix
  // Escaped, not a bare literal. U+E000 is invisible, so an editor or a lint
  // autofix that strips it would silently turn this title into '' — which sorts
  // before the emoji under BOTH the old and the new comparator, leaving a test
  // that passes against fully unfixed code. The escape makes tampering visible.
  const PUA_E000 = '\u{E000}'

  // A LONE (unpaired) surrogate. `TextEncoder` maps EVERY
  // unpaired surrogate to U+FFFD on encode, so these two distinct JS strings
  // (`!==` in JS) encode to IDENTICAL UTF-8 bytes. Verified directly:
  //   '\uD800' !== '\uDFFF'                → true (distinct JS strings)
  //   new TextEncoder().encode('\uD800')   → Uint8Array [239,191,189] (U+FFFD)
  //   new TextEncoder().encode('\uDFFF')   → Uint8Array [239,191,189] (SAME bytes)
  const LONE_HI = '\uD800'
  const LONE_LO = '\uDFFF'

  it('a page renamed to a private-use-area title sorts before a supplementary-plane emoji, by UTF-8 bytes not UTF-16 code units', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      pageRow('P_PUA', PUA_E000),
      pageRow('P_EMOJI', 'unrelated'),
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('')
    })

    act(() => {
      renamePage('P_EMOJI', '🎯', 'SPACE_TEST')
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    // UTF-8 BINARY order: the PUA character (0xEE...) before the emoji (0xF0...).
    expect(items.filter((i) => !i.isCreate).map((i) => i.label)).toEqual([PUA_E000, '🎯'])
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
  })

  // The cache SEED must carry the backend's sort key
  // (`COALESCE(b.content, '') `, i.e. `''` for NULL content), not the
  // `'Untitled'` DISPLAY placeholder. Seeding the placeholder text sorted a
  // NULL-content page under `U` locally, while the backend (and, after the
  // fix, this comparator) sorts it FIRST. Verified directly against the
  // fixed `comparePageRows` (folding is a no-op for both inputs here):
  //   seed 'Untitled' → sorted ids: ['P_A', 'P_NULL', 'P_Z']  (the bug)
  //   seed ''          → sorted ids: ['P_NULL', 'P_A', 'P_Z']  (the fix)
  it('a NULL-content page sorts FIRST after a resort, not alphabetically under "Untitled"', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      pageRow('P_NULL', null),
      pageRow('P_A', 'Apple'),
      pageRow('P_Z', 'unrelated'),
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('')
    })

    // Force a resort of the WHOLE cache via an unrelated rename, same as
    // every other test in this block.
    act(() => {
      renamePage('P_Z', 'Zebra', 'SPACE_TEST')
    })

    expect(result.current.pagesListRef.current.map((p) => p.id)).toEqual(['P_NULL', 'P_A', 'P_Z'])
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
  })

  // The id tiebreak must compare UTF-8 BYTES (matching the
  // backend's `id ASC`, BINARY collation), not UTF-16 code units — the same
  // divergence class #4057/#4131 fixed for titles, one level down at the
  // tiebreak. Two EQUAL titles force the comparator through the tiebreak.
  // Verified directly:
  //   bytes('\u{E000}') = [0xEE,0x80,0x80]     (leads 0xEE)
  //   bytes('🎯')        = [0xF0,0x9F,0x8E,0xAF] (leads 0xF0)
  //   '🎯' < '\u{E000}' (UTF-16 code-unit '<')  → true (0xD83C < 0xE000) — the bug
  //   0xEE < 0xF0 (UTF-8 byte compare)          → PUA id sorts first — the fix
  it('two pages with EQUAL titles tiebreak on id by UTF-8 bytes, not UTF-16 code units', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      pageRow('🎯', 'dup'),
      pageRow(PUA_E000, 'dup'),
      pageRow('P_THIRD', 'unrelated'),
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('')
    })

    act(() => {
      renamePage('P_THIRD', 'zzz-third', 'SPACE_TEST')
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    const dupIds = items.filter((i) => i.label === 'dup').map((i) => i.id)
    expect(dupIds).toEqual([PUA_E000, '🎯'])
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
  })

  // #4138 item 2, tag variant — same shape, `compareTagRows`.
  it('two tags with EQUAL names tiebreak on tag_id by UTF-8 bytes, not UTF-16 code units', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      tagRow('🎯', 'dup'),
      tagRow(PUA_E000, 'dup'),
      tagRow('T_THIRD', 'unrelated'),
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchTags('')
    })

    act(() => {
      notifyTagRenamed('T_THIRD', 'zzz-third', 'SPACE_TEST')
    })

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('')
    })

    const dupIds = items.filter((i) => i.label === 'dup').map((i) => i.id)
    expect(dupIds).toEqual([PUA_E000, '🎯'])
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)
  })

  // The OLD gate compared JS-string equality (`at !== bt`)
  // while the comparison itself compares UTF-8 bytes. Two titles differing
  // ONLY in lone surrogates are `!==` in JS (gate passes) yet encode to
  // IDENTICAL bytes (see `LONE_HI`/`LONE_LO` above), so the old code took
  // the `!==` branch, got `compareUtf8Bytes(...) === 0`, and returned that
  // 0 directly — skipping the id tiebreak entirely and leaving the pair in
  // whatever order `toSorted` (stable) happened to feed it, INSTEAD of the
  // id-decided order. Verified directly against both comparators, id order
  // chosen so old (stable, ties untouched) and new (id-decided) diverge:
  //   OLD: ['P_THIRD', 'P_ZLATE', 'P_AEARLY']  (original order preserved — the bug)
  //   NEW: ['P_THIRD', 'P_AEARLY', 'P_ZLATE']  (id tiebreak swaps them — the fix)
  it('two page titles differing only in lone surrogates fall through to the id tiebreak instead of comparing equal', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      pageRow('P_ZLATE', LONE_LO),
      pageRow('P_AEARLY', LONE_HI),
      pageRow('P_THIRD', 'unrelated'),
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('')
    })

    act(() => {
      renamePage('P_THIRD', 'zzz-third', 'SPACE_TEST')
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual([
      'P_THIRD',
      'P_AEARLY',
      'P_ZLATE',
    ])
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
  })

  // #4138 item 3, tag variant — same shape, `compareTagRows`.
  it('two tag names differing only in lone surrogates fall through to the tag_id tiebreak instead of comparing equal', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      tagRow('T_ZLATE', LONE_LO),
      tagRow('T_AEARLY', LONE_HI),
      tagRow('T_THIRD', 'unrelated'),
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchTags('')
    })

    act(() => {
      notifyTagRenamed('T_THIRD', 'zzz-third', 'SPACE_TEST')
    })

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('')
    })

    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual([
      'T_THIRD',
      'T_AEARLY',
      'T_ZLATE',
    ])
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)
  })

  it('a page deleted elsewhere stops being offered on the next read', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      pageRow('P_DEL', 'Doomed Page'),
      pageRow('P_KEEP2', 'Survivor Page'),
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)

    // The shared page-delete flow (`usePageDeleteAction`) emits this after
    // its `deleteBlock` commits.
    act(() => {
      notifyPageRemoved('P_DEL', 'SPACE_TEST')
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    const ids = items.filter((i) => !i.isCreate).map((i) => i.id)
    expect(ids).not.toContain('P_DEL')
    expect(ids).toContain('P_KEEP2')
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
  })

  it('a tag renamed elsewhere is offered under its NEW name on the next read', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      tagRow('T_REN', 'oldtag'),
      tagRow('T_KEEP', 'othertag'),
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchTags('')
    })
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)

    // The Tags view's rename flow emits this after `editBlock` commits.
    act(() => {
      notifyTagRenamed('T_REN', 'newtag', 'SPACE_TEST')
    })

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('')
    })

    const labels = items.filter((i) => !i.isCreate).map((i) => i.label)
    expect(labels).toContain('newtag')
    expect(labels).not.toContain('oldtag')
    expect(labels).toContain('othertag')
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)
  })

  it('a tag deleted elsewhere stops being offered on the next read', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      tagRow('T_DEL', 'doomedtag'),
      tagRow('T_KEEP2', 'survivortag'),
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchTags('')
    })
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)

    // The Tags view's delete flow emits this after `deleteBlock` + `purgeBlock`.
    act(() => {
      notifyTagRemoved('T_DEL', 'SPACE_TEST')
    })

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('')
    })

    const ids = items.filter((i) => !i.isCreate).map((i) => i.id)
    expect(ids).not.toContain('T_DEL')
    expect(ids).toContain('T_KEEP2')
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)
  })

  it('with nothing changed, both caches still serve the second read without an IPC', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([pageRow('P_C', 'Cached Page')])
    mockedListAllTagsInSpace.mockResolvedValueOnce([tagRow('T_C', 'cachedtag')])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('')
      await result.current.searchTags('')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)

    let pageItems: Awaited<ReturnType<typeof result.current.searchPages>> = []
    let tagItems: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      pageItems = await result.current.searchPages('')
      tagItems = await result.current.searchTags('')
    })

    // This is why the caches exist — an unrelated event must not cost a
    // round trip, and neither must a quiet second keystroke.
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)
    expect(pageItems.map((i) => i.label)).toContain('Cached Page')
    expect(tagItems.map((i) => i.label)).toContain('cachedtag')
  })

  // The `onCreatePage` empty-cache latch. An EMPTY
  // `pagesListRef` means "not fetched for this space yet", so appending the
  // one page just created flips it to "filled" with a single row and
  // `searchPagesViaCache` never re-fetches again: the `[[` picker offers
  // exactly that one page for the rest of the session.
  //
  // The sequence below is the one that makes it reachable in normal use, and
  // it is why this test does NOT prime the cache before creating — a primed
  // cache passes with or without the guard. Before #4007 the cache emptied
  // only on a space switch (which unmounts nothing but does re-fill on the
  // next keystroke); now `invalidateNameCaches()` empties it on every sync,
  // every MCP write, every restore, and any delete that drops the last row,
  // and a >2-char query runs the FTS path, which never fills it back.
  it('a page created while the cache is empty does not latch a one-row space', async () => {
    mockedListAllPagesInSpace
      .mockResolvedValueOnce([pageRow('P_1', 'Alpha'), pageRow('P_2', 'Beta')])
      .mockResolvedValueOnce([
        pageRow('P_1', 'Alpha'),
        pageRow('P_2', 'Beta'),
        pageRow('P_NEW', 'myprojectnotes'),
      ])
    mockedSearchBlocks.mockResolvedValueOnce({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedCreatePageInSpace.mockResolvedValueOnce('P_NEW')

    const { result } = renderHook(() => useBlockResolve())

    // (a) the picker has been used once this session, so the cache is filled.
    await act(async () => {
      await result.current.searchPages('')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)

    // (b) a sync lands — `reloadChangedPageStores` drops both caches.
    act(() => {
      invalidateNameCaches()
    })
    expect(result.current.pagesListRef.current).toEqual([])

    // (c) the user types `[[myprojectnotes`. Over 2 chars, so this is the FTS
    //     path: it reads the cache but never fills it.
    await act(async () => {
      await result.current.searchPages('myprojectnotes')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
    expect(result.current.pagesListRef.current).toEqual([])

    // (d) nothing matched, so they pick "Create new page".
    await act(async () => {
      await result.current.onCreatePage('myprojectnotes')
    })

    // (e) the very next short query must still re-fetch the whole space —
    //     the empty cache still means "not fetched yet".
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(2)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_1', 'P_2', 'P_NEW'])
  })

  // The other arm: skipping the append must not cost the append when the
  // cache IS filled — `onCreatePage`'s original purpose (a page created in
  // this picker session is findable by the same session's picker) still holds,
  // and still without a re-fetch.
  it('a page created while the cache is filled is appended without a re-fetch', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([pageRow('P_1', 'Alpha')])
    mockedCreatePageInSpace.mockResolvedValueOnce('P_NEW2')

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)

    await act(async () => {
      await result.current.onCreatePage('Bravo')
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_1', 'P_NEW2'])
  })

  // `create_page_in_space` RESOLVES an existing title to that page, so
  // "Create new page" on a title the space already holds returns an id the
  // filled cache is carrying; appending it listed that page twice in `[[`.
  it('a create that resolves to a page already cached does not duplicate the row', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([pageRow('P_1', 'Alpha')])
    mockedCreatePageInSpace.mockResolvedValueOnce('P_1')

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('')
    })
    expect(result.current.pagesListRef.current).toHaveLength(1)

    await act(async () => {
      await result.current.onCreatePage('Alpha')
    })

    expect(result.current.pagesListRef.current).toEqual([{ id: 'P_1', title: 'Alpha' }])

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_1'])
  })

  it('a change to an entity this cache never saw leaves the cache intact', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([pageRow('P_ONLY', 'Only Page')])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('')
    })

    act(() => {
      renamePage('P_SOMEWHERE_ELSE', 'Irrelevant', 'SPACE_TEST')
      notifyPageRemoved('P_ALSO_UNKNOWN', 'SPACE_TEST')
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_ONLY'])
  })
})

// ── Space-scoped drop ────────────────────────────────────────────
//
// Every publisher already reads `currentSpaceId`/`activeSpaceId` right
// before its create/rename/remove, and a space switch clears both caches —
// which is why this was safe in practice for as long as it was. But neither
// of those is structural: a create whose captured-space read and emit
// straddle a switch (a paste is the widest window — its created pages are
// reported only when the command replies) can still land, post-switch, on an
// already-re-warmed cache for the NEW space. `NameChange` now carries
// `spaceId`, and the subscriber drops
// any event whose `spaceId` does not match the space it is live-showing,
// before the latch guard.
//
// The drop is scoped to the CACHE MUTATION. The generation bump runs
// first and runs for every event, foreign space or not — see the second test
// below, and the long comment above the bump in
// `src/components/block-tree/use-block-resolve.ts`. Relevance ("should this
// row be shown here") and staleness ("is a snapshot taken before this event
// still trustworthy") are different questions, and an in-flight fill is
// pinned to its CAPTURED space rather than the live one, so they have
// different answers across an A→B→A round trip.
//
// The positive control — a MATCHING space id still applies into a warm
// cache — is not duplicated here: it is every test in the '#4338' bus-added
// describe block above, each of which now passes the space that is ALSO the
// live active space (`'SPACE_TEST'`, this file's default). A subscriber that
// dropped every event, scoped or not, would fail every one of those.
describe('picker name caches — space-scoped drop (#4391)', () => {
  function pageRow(id: string, content: string) {
    return {
      id,
      content,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
    }
  }

  afterEach(() => {
    mockedListAllPagesInSpace.mockReset()
  })

  it("drops an 'added' event whose captured space differs from the live active space, without appending it", async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([pageRow('P_EXISTING', 'Existing Page')])

    const { result } = renderHook(() => useBlockResolve())

    // Warm the cache FIRST — an empty cache would let this test pass for the
    // WRONG reason (the latch guard, not the space check).
    await act(async () => {
      await result.current.searchPages('')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)

    // Prove the event actually reaches the bus, independent of what
    // `useBlockResolve`'s own listener does with it — a dropped-and-never-
    // fired event and a dropped-on-purpose event would otherwise look
    // identical from `pagesListRef` alone.
    const seen: NameChange[] = []
    const unsubscribe = subscribeToNameChanges((c) => seen.push(c))

    // The creating site's own space read (SPACE_B) straddled a switch: the
    // live active space (this file's default, `SPACE_TEST`) is different by
    // the time the event is dispatched.
    act(() => {
      notifyPageAdded('P_FOREIGN', 'Foreign Page', 'SPACE_B')
    })
    unsubscribe()

    expect(seen).toEqual([
      { kind: 'added', entity: 'page', id: 'P_FOREIGN', name: 'Foreign Page', spaceId: 'SPACE_B' },
    ])

    // Not appended — the foreign-space row this issue is about.
    expect(result.current.pagesListRef.current).toEqual([
      { id: 'P_EXISTING', title: 'Existing Page' },
    ])

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).not.toContain('P_FOREIGN')
  })

  // The generation half of the same guard, and the LIMIT of the drop: the
  // space check suppresses the CACHE MUTATION only. The generation bump
  // still runs for a foreign-space event, because the two guards measure
  // different spaces — the check compares the event against the space that is
  // LIVE now, while an in-flight fill is pinned to the space it CAPTURED at
  // dispatch, and an A→B→A round trip makes those diverge (see 'a rename
  // landing while parked on another space still rejects the survivor fetch'
  // in the block below, which is the same hole from the fill's side).
  //
  // This test asserted the OPPOSITE before the review — that a mismatch
  // costs this hook NOTHING, not even a forced re-fetch. That property is not
  // available: buying it means letting a pre-mutation snapshot persist, which
  // is #4007. One wasted refetch is the price, and it is exactly the pre-#4391
  // behaviour.
  it("still bumps the generation for an 'added' event whose captured space differs from the live active space", async () => {
    let resolveFetch: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    mockedListAllPagesInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    // A short-query fill is in flight against an empty cache.
    let inFlight: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight = result.current.searchPages('')
    })

    // A foreign-space create lands mid-flight.
    const seen: NameChange[] = []
    const unsubscribe = subscribeToNameChanges((c) => seen.push(c))
    act(() => {
      notifyPageAdded('P_FOREIGN', 'Foreign Page', 'SPACE_B')
    })
    unsubscribe()
    expect(seen).toHaveLength(1) // proves it fired, same as the test above

    // The fill resolves with a snapshot that predates the (dropped) event.
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      resolveFetch([pageRow('P_PRE_EXISTING', 'Pre-existing Page')])
      items = (await inFlight) as typeof items
    })

    // The write is REJECTED, same as for a matching-space create (see the
    // #4338 test of the same shape): the generation moved under the fill.
    // The cache is left empty — "not fetched for this space yet" — so the
    // next picker read re-fetches rather than latching a snapshot whose
    // freshness nothing vouched for.
    expect(result.current.pagesListRef.current).toEqual([])

    // But the DROP still did its job: the foreign row was never appended, in
    // the rejected snapshot or anywhere else. That is the fix, intact.
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).not.toContain('P_FOREIGN')

    // Self-heals on the very next read.
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      pageRow('P_PRE_EXISTING', 'Pre-existing Page'),
    ])
    await act(async () => {
      items = await result.current.searchPages('')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(2)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_PRE_EXISTING'])
    expect(result.current.pagesListRef.current).toEqual([
      { id: 'P_PRE_EXISTING', title: 'Pre-existing Page' },
    ])
  })

  // Generalizes the guard past 'added': the issue that motivated it treats
  // 'renamed' and 'removed' as the same theoretical exposure ("a partial
  // field is worse than none"), so a foreign-space 'removed' must be dropped
  // too, not just fail to apply by coincidence.
  it("drops a 'removed' event whose captured space differs from the live active space, leaving the row in place", async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      pageRow('P_KEEP', 'Should Survive'),
      pageRow('P_OTHER', 'Other Page'),
    ])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('')
    })

    const seen: NameChange[] = []
    const unsubscribe = subscribeToNameChanges((c) => seen.push(c))
    act(() => {
      notifyPageRemoved('P_KEEP', 'SPACE_B')
    })
    unsubscribe()
    expect(seen).toEqual([{ kind: 'removed', entity: 'page', id: 'P_KEEP', spaceId: 'SPACE_B' }])

    // Still there — a real (matching-space) removal is pinned separately by
    // 'a page deleted elsewhere stops being offered on the next read' above.
    expect(result.current.pagesListRef.current.map((p) => p.id)).toContain('P_KEEP')
  })

  // The guard's own comment ("generalizes the guard past
  // 'added'") claims 'renamed' is covered by the same reasoning as 'removed',
  // but nothing pinned it. `applyPageNameChange`'s 'renamed' arm only touches
  // a row that is ALREADY present (`if (!present) return list`), so a
  // foreign-space rename reaching a cache that DOES hold the id is the one
  // case that actually exercises the space check for this kind — the id
  // being present is what makes "the drop happened" and "the arm no-op'd
  // anyway" distinguishable.
  it("drops a 'renamed' event whose captured space differs from the live active space, leaving the title in place", async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([pageRow('P_KEEP', 'Original Title')])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('')
    })

    const seen: NameChange[] = []
    const unsubscribe = subscribeToNameChanges((c) => seen.push(c))
    act(() => {
      notifyPageRenamed('P_KEEP', 'Foreign Rename', 'SPACE_B')
    })
    unsubscribe()
    expect(seen).toEqual([
      { kind: 'renamed', entity: 'page', id: 'P_KEEP', name: 'Foreign Rename', spaceId: 'SPACE_B' },
    ])

    // Title unchanged — if the space check were skipped, the 'renamed' arm
    // WOULD apply (the id is present), so this is a genuine drop, not a
    // presence no-op.
    expect(result.current.pagesListRef.current).toEqual([{ id: 'P_KEEP', title: 'Original Title' }])
  })
})

// `invalidateNameCaches()`'s exemption from the space
// check is documented as deliberate in three docblocks (the module docblock
// here, `name-change-bus.ts`, and the subscriber's own inline comment), on
// the grounds that an 'invalidated' event carries no `spaceId` to compare in
// the first place. Nothing pinned that the exemption actually holds at every
// active-space value a caller could see it fire against — if it were ever
// folded into the same `change.spaceId !== activeSpaceId` comparison the
// other kinds go through, a sync/MCP write or a restore would silently stop
// invalidating whenever there happened to be a "mismatching" active space
// (or none at all), with nothing to notice.
//
// Both refs are seeded DIRECTLY (bypassing `searchPages`/`searchTags`) so the
// space-switch subscriber — a SEPARATE effect that clears both refs on any
// `currentSpaceId` STORE transition — cannot be the one doing the clearing.
// That subscriber never fires here because `currentSpaceId` is set once,
// before the hook mounts, and never changes again in either test.
describe('invalidateNameCaches() clears both caches regardless of active space (#4462)', () => {
  it('clears both caches when the active space is null', () => {
    useSpaceStore.setState({ currentSpaceId: null })

    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P1', title: 'Page One' }]
      result.current.tagsListRef.current = [
        { tag_id: 'T1', name: 'Tag One', usage_count: 1, updated_at: '2025-01-01T00:00:00Z' },
      ]
    })

    act(() => {
      invalidateNameCaches()
    })

    expect(result.current.pagesListRef.current).toEqual([])
    expect(result.current.tagsListRef.current).toEqual([])
  })

  it('clears both caches when the active space differs from the default test space', () => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })

    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P1', title: 'Page One' }]
      result.current.tagsListRef.current = [
        { tag_id: 'T1', name: 'Tag One', usage_count: 1, updated_at: '2025-01-01T00:00:00Z' },
      ]
    })

    act(() => {
      invalidateNameCaches()
    })

    expect(result.current.pagesListRef.current).toEqual([])
    expect(result.current.tagsListRef.current).toEqual([])
  })
})

// ── In-flight fill vs. mid-flight invalidation ──────────────────
//
// The guard above only compares the ACTIVE SPACE before persisting a
// lazy fill — it has no way to notice a name-change-bus event landing in the
// SAME space while the IPC is in flight. #4042 made that routine:
// `invalidateNameCaches()` now fires on every `sync:complete` /
// `blocks:changed` (`reloadChangedPageStores` in `useSyncEvents.ts`), on
// every restore, and on a large batch trash — so the window is now opened by
// ordinary background sync, not just a user action.
//
// Every case below constructs the interleaving explicitly: start the fill,
// fire the bus event, THEN resolve the deferred IPC promise. Resolving
// before the event proves nothing (that ordering already worked) — the
// deferred-promise pattern here mirrors the mid-flight-space-switch
// test above, but races the name-change bus instead of a space switch.

describe('in-flight fill vs. mid-flight invalidation (#4055)', () => {
  function pageRow(id: string, content: string) {
    return {
      id,
      content,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
    }
  }

  function tagRow(id: string, name: string) {
    return { tag_id: id, name, usage_count: 1, updated_at: '2024-01-01' }
  }

  afterEach(() => {
    mockedListAllPagesInSpace.mockReset()
    mockedListAllTagsInSpace.mockReset()
  })

  it('pagesListRef: does not persist a lazy fill that resolves AFTER an invalidation lands mid-flight', async () => {
    let resolveFetch: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    mockedListAllPagesInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    // Start the short-query fill — the cache is empty, so this dispatches
    // `listAllPagesInSpace` and leaves it in flight.
    let inFlight: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight = result.current.searchPages('')
    })

    // `sync:complete` lands WHILE the fetch is in flight (the real call
    // site is `reloadChangedPageStores`) — the bus subscriber clears the ref.
    act(() => {
      invalidateNameCaches()
    })

    // …THEN the pre-sync response resolves. It must not resurrect the
    // just-cleared cache — that is exactly the stale list #4007 removed.
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      resolveFetch([pageRow('P_STALE', 'Stale Page')])
      items = (await inFlight) as typeof items
    })

    expect(result.current.pagesListRef.current).toEqual([])

    // REVIEW — the generation guard only gated the
    // `pagesListRef.current` WRITE. `searchPagesViaCache`'s local `source`
    // was never reset to reflect the rejection, so the stale row still came
    // back out of THIS call's return value — and, via
    // `populatePageResolveCache`'s ungated-by-generation `batchSet`, still
    // got written into the SHARED resolve store (read by every chip in the
    // app, not just this picker). Both are the same class of bug the
    // generation counter exists to close, just one call wide instead of
    // forever.
    expect(useResolveStore.getState().cache.has(keyFor('SPACE_TEST', 'P_STALE'))).toBe(false)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).not.toContain('P_STALE')
  })

  it('tagsListRef: does not persist a lazy fill that resolves AFTER an invalidation lands mid-flight', async () => {
    let resolveFetch: (rows: Array<ReturnType<typeof tagRow>>) => void = () => {}
    mockedListAllTagsInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    let inFlight: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight = result.current.searchTags('')
    })

    act(() => {
      invalidateNameCaches()
    })

    let racedItems: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      resolveFetch([tagRow('T_STALE', 'stale-tag')])
      racedItems = (await inFlight) as typeof racedItems
    })

    // REVIEW — the generation guard gates the `tagsListRef.current`
    // WRITE; it must also keep THIS racing call from returning the stale
    // tag it just refused to cache (mirrors the `pagesListRef` case above).
    expect(racedItems.filter((i) => !i.isCreate).map((i) => i.id)).not.toContain('T_STALE')

    // `tagsListRef` is on `UseBlockResolveReturn` now, so
    // assert the rejected WRITE directly rather than only inferring it from
    // the next read's IPC count: without the generation guard the ref would
    // hold `[T_STALE]` here.
    expect(result.current.tagsListRef.current).toEqual([])

    // The indirect check is kept as well — it pins the consequence the
    // direct one only implies: a poisoned cache would answer the next read
    // WITHOUT another IPC round trip. A second read must re-fetch, and must
    // not surface the stale entry the discarded fill would have served.
    mockedListAllTagsInSpace.mockResolvedValueOnce([tagRow('T_FRESH', 'fresh-tag')])
    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('')
    })

    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(2)
    const ids = items.filter((i) => !i.isCreate).map((i) => i.id)
    expect(ids).toContain('T_FRESH')
    expect(ids).not.toContain('T_STALE')
  })

  // The `renamed`/`removed` variant has the same shape as `invalidated`
  // above, but through `applyPageNameChange`/`applyTagNameChange`: since the
  // ref is still empty when the event lands (the fill hasn't resolved yet),
  // the patch itself is a no-op — `list.some(...)` is false on `[]` — so the
  // event must ALSO invalidate the pending fetch, not just patch an
  // already-populated list. Otherwise the in-flight response (computed
  // before the rename/removal) gets written wholesale over the ref and the
  // mutation is undone the instant it lands.
  it('pagesListRef: a rename landing mid-flight is undone by the stale snapshot it raced', async () => {
    let resolveFetch: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    mockedListAllPagesInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    let inFlight: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight = result.current.searchPages('')
    })

    // The rename fans out via `@/stores/page-rename`, same as the #4007
    // tests above.
    act(() => {
      renamePage('P_REN', 'New Name', 'SPACE_TEST')
    })

    // The IPC resolves with the PRE-RENAME snapshot — after the rename,
    // not before.
    await act(async () => {
      resolveFetch([pageRow('P_REN', 'Old Name')])
      await inFlight
    })

    expect(result.current.pagesListRef.current).toEqual([])

    // Self-heals on the very next read: re-fetches instead of serving the
    // old title trapped in the discarded snapshot.
    mockedListAllPagesInSpace.mockResolvedValueOnce([pageRow('P_REN', 'New Name')])
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(2)
    const labels = items.filter((i) => !i.isCreate).map((i) => i.label)
    expect(labels).toContain('New Name')
    expect(labels).not.toContain('Old Name')
  })

  it('tagsListRef: a removal landing mid-flight is undone by the stale snapshot it raced', async () => {
    let resolveFetch: (rows: Array<ReturnType<typeof tagRow>>) => void = () => {}
    mockedListAllTagsInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    let inFlight: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight = result.current.searchTags('')
    })

    act(() => {
      notifyTagRemoved('T_DOOMED', 'SPACE_TEST')
    })

    // The IPC resolves with a snapshot from BEFORE the removal — the
    // now-deleted tag is still in it.
    await act(async () => {
      resolveFetch([tagRow('T_DOOMED', 'doomed-tag')])
      await inFlight
    })

    // A poisoned cache would answer the next read without another IPC AND
    // would still offer the deleted tag. Assert both must not happen.
    mockedListAllTagsInSpace.mockResolvedValueOnce([])
    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('')
    })

    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(2)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).not.toContain('T_DOOMED')
  })

  // REVIEW — a space switch that RETURNS to the space the fetch was issued
  // for. The generation counter is never bumped by the space-switch
  // subscriber (only the name-change bus bumps it), so if this in-flight
  // fetch survives to resolve after A→B→A, it is the space check
  // ALONE that decides whether to persist it — the generation check is a
  // no-op here (unchanged since the fetch started). Documenting the actual
  // behaviour: this is not a hole, because nothing about being in A, then
  // B, then A again makes a page-list response fetched FOR A stale — any
  // genuine A-side mutation in that window (rename/remove/sync/restore)
  // still goes through the bus and bumps the generation regardless of
  // which space was active when it fired.
  it('pagesListRef: a fetch survives a space switch that returns to the original space', async () => {
    let resolveFetch: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    mockedListAllPagesInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    let inFlight: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight = result.current.searchPages('')
    })

    // SPACE_TEST → SPACE_B → SPACE_TEST, all before the fetch resolves.
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
    })
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
    })

    await act(async () => {
      resolveFetch([pageRow('P_A', 'Page A')])
      await inFlight
    })

    // Both guards pass (space matches; generation never moved), so the
    // fetch IS persisted. This is correct: it is exactly what a fresh fill
    // issued right now, in SPACE_TEST, would have returned, since nothing
    // A-side changed during the B interlude.
    expect(result.current.pagesListRef.current).toEqual([{ id: 'P_A', title: 'Page A' }])
  })

  // REVIEW — same round trip, but a rename lands on SPACE_TEST WHILE the
  // hook is parked on SPACE_B. This is the case the note above claims is
  // still covered: the bus is global (not space-scoped), so the generation
  // bump happens regardless of which space is active, and the returning
  // fetch must still be rejected.
  //
  // #4391 kept that true on purpose. The space-scoped drop added there
  // suppresses the CACHE MUTATION for a foreign-space event; it deliberately
  // does NOT suppress the generation bump, which runs first. This test is the
  // guard on that ordering — with the drop moved ahead of the bump it goes
  // red, because nothing rejects the survivor fetch: its snapshot predates
  // the rename, every remaining guard passes once the user is back on
  // SPACE_TEST, and it latches into the cache. In production that snapshot
  // carries the renamed page's OLD title, and the `[[` picker keeps offering
  // it for the rest of the session (reopened).
  it('pagesListRef: a rename landing while parked on another space still rejects the survivor fetch', async () => {
    let resolveFetch: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    mockedListAllPagesInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    let inFlight: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight = result.current.searchPages('')
    })

    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
    })
    // A GENUINE SPACE_TEST-side rename fires while SPACE_B is active. This is
    // the whole point of the case, so the space argument must be the ORIGIN
    // space (`'SPACE_TEST'`), NOT the one that is live at emit: a real
    // publisher captures its space at the user's decision and only emits
    // after an await (`performPageUndo` awaits the undo IPC, `load()` and
    // `getBlock`), so the user can be parked on SPACE_B by the time the event
    // lands. Passing `'SPACE_B'` here would make the event MATCH the live
    // space, which is a different scenario entirely — it would pass with or
    // without the generation bump and pin nothing.
    //
    // This is exactly where the space check and the generation
    // bump must part company: the event is IRRELEVANT to SPACE_B's (empty)
    // cache, so the mutation is dropped, but it is precisely what makes the
    // in-flight SPACE_TEST fill STALE, so the generation must still be
    // bumped. Ordering the drop before the bump reopens #4007.
    act(() => {
      renamePage('P_ELSEWHERE', 'Renamed While Away', 'SPACE_TEST')
    })
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
    })

    await act(async () => {
      resolveFetch([pageRow('P_A', 'Page A')])
      await inFlight
    })

    // The space check alone would have passed (back on SPACE_TEST); the
    // generation check must be what rejects it.
    expect(result.current.pagesListRef.current).toEqual([])
  })

  // Two overlapping fills with NO invalidation between them: both
  // capture the SAME generation (nothing bumped it), so the generation guard
  // alone cannot distinguish "older" from "newer" request. This USED TO be
  // last-RESOLVED-wins (the generation counter has no opinion on request
  // order) — the `pagesRequestSeqRef` sequence counter added for #4270
  // closes that: it is bumped at DISPATCH time, so the earlier-started
  // request's write loses to the later-started one regardless of which
  // settles first.
  it('pagesListRef: two concurrent fills — the later-STARTED one wins, even if it resolves first', async () => {
    let resolveFirst: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    let resolveSecond: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    mockedListAllPagesInSpace
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve
          }),
      )

    const { result } = renderHook(() => useBlockResolve())

    // Both `[[` keystrokes land while the cache is still empty — e.g. a
    // fast retype before the first fill has resolved — so BOTH take the
    // lazy-fill branch and dispatch their own `listAllPagesInSpace` call.
    let inFlight1: Promise<unknown> = Promise.resolve()
    let inFlight2: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight1 = result.current.searchPages('')
    })
    act(() => {
      inFlight2 = result.current.searchPages('')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(2)

    // The SECOND (later-started) request resolves FIRST, with the FRESHER
    // data — then the FIRST (earlier-started) request resolves LAST, with
    // OLDER data, and no bus event ever fired to distinguish them.
    await act(async () => {
      resolveSecond([pageRow('P_NEWER', 'Newer Page')])
      await inFlight2
    })
    await act(async () => {
      resolveFirst([pageRow('P_OLDER', 'Older Page')])
      await inFlight1
    })

    // #4270 fix: the earlier-STARTED request (resolved last, with OLDER
    // data) must lose to the later-started one — the sequence counter
    // rejects its write because a newer request was ISSUED after it,
    // regardless of resolution order. The ref is left holding the
    // later-started request's (fresher) rows.
    expect(result.current.pagesListRef.current).toEqual([{ id: 'P_NEWER', title: 'Newer Page' }])
  })

  // The OTHER resolution order of the test above, and the
  // COMMON one: with in-order IPC on a cold cache the EARLIER-issued fill
  // resolves FIRST. It fails the sequence guard (a newer fill has been
  // ISSUED), and the rejection branch used to serve
  // `pagesListRef.current` — which no fill has written yet, because the
  // winner has only been issued, not resolved. So the call returned ZERO
  // pages where its own valid, only-marginally-older snapshot was sitting
  // right there: a flash-of-empty picker on exactly the cold-cache
  // fast-typing path. "Lost the tie-break" means the data must not be
  // PERSISTED; it says nothing about whether it may be RETURNED.
  it('pagesListRef: the #4270 tie-break loser serves its OWN rows when it resolves first (#4344 part 2)', async () => {
    let resolveFirst: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    let resolveSecond: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    mockedListAllPagesInSpace
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve
          }),
      )

    const { result } = renderHook(() => useBlockResolve())

    let inFlight1: Promise<Awaited<ReturnType<typeof result.current.searchPages>>> =
      Promise.resolve([])
    let inFlight2: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight1 = result.current.searchPages('')
    })
    act(() => {
      inFlight2 = result.current.searchPages('')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(2)

    // In-order IPC: the EARLIER-issued fill resolves FIRST, while the
    // later-issued one is still in flight and the ref is still untouched.
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      resolveFirst([pageRow('P_OLDER', 'Older Page')])
      items = await inFlight1
    })

    // #4270 is intact: it lost the tie-break, so it did NOT persist.
    expect(result.current.pagesListRef.current).toEqual([])
    // But it still SERVED its own snapshot. Before the fix
    // this read the untouched ref and returned nothing at all.
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_OLDER'])

    // …and the later-issued fill still wins the cache when it lands.
    await act(async () => {
      resolveSecond([pageRow('P_NEWER', 'Newer Page')])
      await inFlight2
    })
    expect(result.current.pagesListRef.current).toEqual([{ id: 'P_NEWER', title: 'Newer Page' }])
  })

  // The THIRD pairing, and the one no existing test
  // covered: the winner resolves and persists FIRST (as in the very first
  // test in this group), and the loser resolves SECOND — but that first
  // test only ever asserted `pagesListRef.current`, never the LOSER's own
  // resolved value, which is exactly what `searchPages` hands its caller.
  // The middle arm used to read its own already-fetched `source` — an older
  // snapshot — even though `pagesListRef.current` was sitting right there,
  // freshly overwritten with the winner's newer rows. The loser must return
  // those fresher ref rows instead of its own stale ones.
  it('pagesListRef: the #4270 tie-break loser returns the fresher ref rows when the winner already persisted (#4344 part 2)', async () => {
    let resolveFirst: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    let resolveSecond: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    mockedListAllPagesInSpace
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve
          }),
      )

    const { result } = renderHook(() => useBlockResolve())

    let inFlight1: Promise<Awaited<ReturnType<typeof result.current.searchPages>>> =
      Promise.resolve([])
    let inFlight2: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight1 = result.current.searchPages('')
    })
    act(() => {
      inFlight2 = result.current.searchPages('')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(2)

    // The later-issued fill (the winner) resolves FIRST and persists.
    await act(async () => {
      resolveSecond([pageRow('P_NEWER', 'Newer Page')])
      await inFlight2
    })
    expect(result.current.pagesListRef.current).toEqual([{ id: 'P_NEWER', title: 'Newer Page' }])

    // The earlier-issued fill (the tie-break loser) resolves SECOND, with
    // its own OLDER snapshot — but the ref already holds the winner's
    // fresher rows. The loser must hand those back, not its own stale ones.
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      resolveFirst([pageRow('P_OLDER', 'Older Page')])
      items = await inFlight1
    })

    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_NEWER'])
    // Still must not PERSIST over the winner's rows.
    expect(result.current.pagesListRef.current).toEqual([{ id: 'P_NEWER', title: 'Newer Page' }])
  })

  // The line #4344 part 2 must NOT cross. "Lost the tie-break" is a
  // FRESHNESS verdict, so the rows may still be returned; a space switch and
  // a name-change-bus event are CORRECTNESS verdicts, so they may not. These
  // two pin that the relaxation is scoped to the sequence guard alone —
  // without them, "return `source` when the guard rejects" would read as a
  // blanket rule and quietly leak the previous space's pages into the new
  // space's picker.
  it("pagesListRef: a mid-flight SPACE SWITCH still refuses to serve the old space's rows (#4344 part 2)", async () => {
    let resolveFetch: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    mockedListAllPagesInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    let inFlight: Promise<Awaited<ReturnType<typeof result.current.searchPages>>> = Promise.resolve(
      [],
    )
    act(() => {
      inFlight = result.current.searchPages('')
    })

    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      resolveFetch([pageRow('P_OLD_SPACE', 'Old Space Page')])
      items = await inFlight
    })

    expect(result.current.pagesListRef.current).toEqual([])
    expect(items.filter((i) => !i.isCreate)).toEqual([])
  })

  it('pagesListRef: a mid-flight INVALIDATION still refuses to serve the stale rows (#4344 part 2)', async () => {
    let resolveFetch: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    mockedListAllPagesInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    let inFlight: Promise<Awaited<ReturnType<typeof result.current.searchPages>>> = Promise.resolve(
      [],
    )
    act(() => {
      inFlight = result.current.searchPages('')
    })

    // `sync:complete` lands mid-flight — the space is unchanged, so ONLY the
    // generation guard can reject this one.
    act(() => {
      invalidateNameCaches()
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      resolveFetch([pageRow('P_STALE', 'Stale Page')])
      items = await inFlight
    })

    expect(result.current.pagesListRef.current).toEqual([])
    expect(items.filter((i) => !i.isCreate)).toEqual([])
  })

  // PR #4295 review, finding 6 — the test above pins `pagesRequestSeqRef`;
  // `tagsRequestSeqRef` (the mirror-image counter `searchTags` uses to fill
  // `tagsListRef`, per `RequestSeqRef`'s own comment: "a separate one for
  // `tagsListRef` fills") had no equivalent coverage. Same scenario, tags
  // side: two overlapping fills with no invalidation between them, later
  // one resolves first.
  //
  // `tagsListRef` is exposed on `UseBlockResolveReturn`
  // alongside `pagesListRef` now, so the write itself is asserted directly
  // below. The indirect check is kept beside it: a THIRD call must be
  // served from cache (no new IPC call) and must return the later-started
  // fill's rows, which is the consequence the direct assertion only
  // implies.
  it('tagsListRef: two concurrent fills — the later-STARTED one wins, even if it resolves first', async () => {
    // `tagRow` here is this describe block's own helper (defined above,
    // `{ tag_id, name, usage_count: 1, ... }`) — not a redeclaration.
    let resolveFirst: (rows: Array<ReturnType<typeof tagRow>>) => void = () => {}
    let resolveSecond: (rows: Array<ReturnType<typeof tagRow>>) => void = () => {}
    mockedListAllTagsInSpace
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve
          }),
      )

    const { result } = renderHook(() => useBlockResolve())

    // Both `@` keystrokes land while the cache is still empty, so BOTH take
    // the lazy-fill branch and dispatch their own `listAllTagsInSpace` call.
    let inFlight1: Promise<unknown> = Promise.resolve()
    let inFlight2: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight1 = result.current.searchTags('')
    })
    act(() => {
      inFlight2 = result.current.searchTags('')
    })
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(2)

    // The SECOND (later-started) request resolves FIRST, with the FRESHER
    // data — then the FIRST (earlier-started) request resolves LAST, with
    // OLDER data, and no bus event ever fired to distinguish them.
    await act(async () => {
      resolveSecond([tagRow('T_NEWER', 'newer')])
      await inFlight2
    })
    await act(async () => {
      resolveFirst([tagRow('T_OLDER', 'older')])
      await inFlight1
    })

    // The earlier-STARTED fill resolved LAST and must not have won: without
    // the sequence guard the ref would hold `[T_OLDER]` here.
    expect(result.current.tagsListRef.current.map((tg) => tg.tag_id)).toEqual(['T_NEWER'])

    // A third call is served from cache — no new IPC — and must see the
    // later-started fill's rows.
    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('')
    })
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(2)
    const ids = items.filter((i) => !i.isCreate).map((i) => i.id)
    expect(ids).toContain('T_NEWER')
    expect(ids).not.toContain('T_OLDER')
  })

  // #4344 part 2, tags side — the mirror of the three `pagesListRef` tests
  // above, because `searchTags`'s inline fill carried the identical defect.
  // The test just above pins the resolution order where the LATER-issued
  // fill lands first; this one pins the OTHER order, and the COMMON one:
  // with in-order IPC on a cold cache the EARLIER-issued fill resolves
  // FIRST. It fails the sequence guard, and the rejection branch used
  // to serve `tagsListRef.current` — which no fill has written yet, because
  // the winner has only been ISSUED, not resolved. So the call returned
  // ZERO tags where its own valid, only-marginally-older snapshot was
  // sitting right there: a flash-of-empty `#` picker on exactly the
  // cold-cache fast-typing path. "Lost the tie-break" means the data must
  // not be PERSISTED; it says nothing about whether it may be RETURNED.
  it('tagsListRef: the #4270 tie-break loser serves its OWN rows when it resolves first (#4344 part 2)', async () => {
    let resolveFirst: (rows: Array<ReturnType<typeof tagRow>>) => void = () => {}
    let resolveSecond: (rows: Array<ReturnType<typeof tagRow>>) => void = () => {}
    mockedListAllTagsInSpace
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve
          }),
      )

    const { result } = renderHook(() => useBlockResolve())

    let inFlight1: Promise<Awaited<ReturnType<typeof result.current.searchTags>>> = Promise.resolve(
      [],
    )
    let inFlight2: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight1 = result.current.searchTags('')
    })
    act(() => {
      inFlight2 = result.current.searchTags('')
    })
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(2)

    // In-order IPC: the EARLIER-issued fill resolves FIRST, while the
    // later-issued one is still in flight and the ref is still untouched.
    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      resolveFirst([tagRow('T_OLDER', 'older')])
      items = await inFlight1
    })

    // #4270 is intact: it lost the tie-break, so it did NOT persist.
    expect(result.current.tagsListRef.current).toEqual([])
    // But it still SERVED its own snapshot. Before the fix
    // this read the untouched ref and returned nothing at all.
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['T_OLDER'])

    // …and the later-issued fill still wins the cache when it lands.
    await act(async () => {
      resolveSecond([tagRow('T_NEWER', 'newer')])
      await inFlight2
    })
    expect(result.current.tagsListRef.current.map((tg) => tg.tag_id)).toEqual(['T_NEWER'])
  })

  // #4344 part 2 review, tags side — the mirror of the `pagesListRef` test
  // just above: the THIRD pairing, where the winner resolves and persists
  // FIRST and the loser resolves SECOND. The very first test in this group
  // only ever asserted `tagsListRef.current`, never the LOSER's own
  // resolved value, which is exactly what `searchTags` hands its caller.
  // The middle arm used to leave `tags` as its own already-fetched
  // `fetched` — an older snapshot — even though `tagsListRef.current` was
  // sitting right there, freshly overwritten with the winner's newer rows.
  // The loser must return those fresher ref rows instead of its own stale
  // ones.
  it('tagsListRef: the #4270 tie-break loser returns the fresher ref rows when the winner already persisted (#4344 part 2)', async () => {
    let resolveFirst: (rows: Array<ReturnType<typeof tagRow>>) => void = () => {}
    let resolveSecond: (rows: Array<ReturnType<typeof tagRow>>) => void = () => {}
    mockedListAllTagsInSpace
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve
          }),
      )

    const { result } = renderHook(() => useBlockResolve())

    let inFlight1: Promise<Awaited<ReturnType<typeof result.current.searchTags>>> = Promise.resolve(
      [],
    )
    let inFlight2: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight1 = result.current.searchTags('')
    })
    act(() => {
      inFlight2 = result.current.searchTags('')
    })
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(2)

    // The later-issued fill (the winner) resolves FIRST and persists.
    await act(async () => {
      resolveSecond([tagRow('T_NEWER', 'newer')])
      await inFlight2
    })
    expect(result.current.tagsListRef.current.map((tg) => tg.tag_id)).toEqual(['T_NEWER'])

    // The earlier-issued fill (the tie-break loser) resolves SECOND, with
    // its own OLDER snapshot — but the ref already holds the winner's
    // fresher rows. The loser must hand those back, not its own stale ones.
    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      resolveFirst([tagRow('T_OLDER', 'older')])
      items = await inFlight1
    })

    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['T_NEWER'])
    // Still must not PERSIST over the winner's rows.
    expect(result.current.tagsListRef.current.map((tg) => tg.tag_id)).toEqual(['T_NEWER'])
  })

  // #4344 part 2, tags side — the rows the loser SERVES must also be SEEDED.
  //
  // The pages half of this fix gets that for free: `populatePageResolveCache`
  // runs in `searchPages`, OUTSIDE `searchPagesViaCache`'s guard, over
  // whatever the guard returned. The tags half fills inline, and the
  // `batchSet` sits inside the PERSISTING branch — so serving the tie-break
  // loser's rows without seeding them creates a state that could not exist
  // before #4344 part 2: every tag `searchTags` could return used to come
  // from a fill that had both persisted AND seeded.
  //
  // Why that matters: a `tag_ref` chip resolves its name ONLY through the
  // resolve store (`useRichContentCallbacks.resolveTagName`), and there is no
  // lazy per-id fallback for `#[ULID]` the way `fetchAndCacheLinks` provides
  // one for `[[ULID]]`. An unseeded tag picked out of the loser's list
  // renders as `#01ABCDE...` instead of its name.
  //
  // "The winner is in flight and will seed it" is not a guarantee — the
  // second half of this test is the counter-example: the winner is itself
  // rejected by a bus event landing while IT is in flight (the routine
  // `sync:complete` / `blocks:changed` window #4055 exists for), so it takes
  // the correctness branch and seeds nothing. Without the loser's own seed,
  // the tag the user just picked is in NO cache at all.
  it('tagsListRef: the #4270 tie-break loser SEEDS the tags it serves (#4344 part 2)', async () => {
    let resolveFirst: (rows: Array<ReturnType<typeof tagRow>>) => void = () => {}
    let resolveSecond: (rows: Array<ReturnType<typeof tagRow>>) => void = () => {}
    mockedListAllTagsInSpace
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve
          }),
      )

    const { result } = renderHook(() => useBlockResolve())

    let inFlight1: Promise<Awaited<ReturnType<typeof result.current.searchTags>>> = Promise.resolve(
      [],
    )
    let inFlight2: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight1 = result.current.searchTags('')
    })
    act(() => {
      inFlight2 = result.current.searchTags('')
    })

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      resolveFirst([tagRow('T_OLDER', 'older')])
      items = await inFlight1
    })

    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['T_OLDER'])
    // Served ⇒ seeded, under THIS space's key (the loser only reaches this
    // branch while the space it was issued for is still active).
    expect(useResolveStore.getState().cache.get(keyFor('SPACE_TEST', 'T_OLDER'))).toEqual({
      title: 'older',
      deleted: false,
      resolved: true,
    })

    // The winner is rejected in turn: a bus event lands while it is in
    // flight, so it neither persists nor seeds. Nothing else will seed
    // `T_OLDER` — the loser's own seed is the only one there is.
    act(() => {
      invalidateNameCaches()
    })
    await act(async () => {
      resolveSecond([tagRow('T_NEWER', 'newer')])
      await inFlight2
    })
    expect(result.current.tagsListRef.current).toEqual([])
    expect(useResolveStore.getState().cache.get(keyFor('SPACE_TEST', 'T_NEWER'))).toBeUndefined()
    expect(useResolveStore.getState().cache.get(keyFor('SPACE_TEST', 'T_OLDER'))).toEqual({
      title: 'older',
      deleted: false,
      resolved: true,
    })
  })

  // The line #4344 part 2 must NOT cross on the tags side either. "Lost the
  // tie-break" is a FRESHNESS verdict, so the rows may still be returned; a
  // space switch and a name-change-bus event are CORRECTNESS verdicts, so
  // they may not. These two pin that the relaxation is scoped to the
  // sequence guard alone — without them, "return `fetched` when the guard
  // rejects" would read as a blanket rule and quietly leak the previous
  // space's tags into the new space's picker.
  it("tagsListRef: a mid-flight SPACE SWITCH still refuses to serve the old space's rows (#4344 part 2)", async () => {
    let resolveFetch: (rows: Array<ReturnType<typeof tagRow>>) => void = () => {}
    mockedListAllTagsInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    let inFlight: Promise<Awaited<ReturnType<typeof result.current.searchTags>>> = Promise.resolve(
      [],
    )
    act(() => {
      inFlight = result.current.searchTags('')
    })

    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
    })

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      resolveFetch([tagRow('T_OLD_SPACE', 'old-space-tag')])
      items = await inFlight
    })

    expect(result.current.tagsListRef.current).toEqual([])
    expect(items.filter((i) => !i.isCreate)).toEqual([])
  })

  it('tagsListRef: a mid-flight INVALIDATION still refuses to serve the stale rows (#4344 part 2)', async () => {
    let resolveFetch: (rows: Array<ReturnType<typeof tagRow>>) => void = () => {}
    mockedListAllTagsInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    let inFlight: Promise<Awaited<ReturnType<typeof result.current.searchTags>>> = Promise.resolve(
      [],
    )
    act(() => {
      inFlight = result.current.searchTags('')
    })

    // `sync:complete` lands mid-flight — the space is unchanged, so ONLY
    // the generation guard can reject this one.
    act(() => {
      invalidateNameCaches()
    })

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      resolveFetch([tagRow('T_STALE', 'stale-tag')])
      items = await inFlight
    })

    expect(result.current.tagsListRef.current).toEqual([])
    expect(items.filter((i) => !i.isCreate)).toEqual([])
  })
})

// ── onCreatePage/onCreateTag bump the generation counter ──
//
// `onCreatePage` / `onCreateTag` only APPEND into `pagesListRef` /
// `tagsListRef` when the cache is already filled (#4008 review note 1 / 6)
// — an empty cache means "not fetched yet", and appending a single row would
// wrongly latch it as "the whole space". So when a create lands WHILE the
// cache is empty and a fill is already in flight, the create is invisible
// to `pagesListRef`/`tagsListRef` directly; the only way it can still reach
// the picker is if the racing fill's PRE-CREATE snapshot is rejected by the
// generation guard, forcing the next read to re-fetch (and pick up the
// create). That requires the create to bump the generation, same as any
// other name-change-bus event.

describe('onCreatePage / onCreateTag bump the generation counter (#4275 item 1)', () => {
  function pageRow(id: string, content: string) {
    return {
      id,
      content,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
    }
  }

  function tagRow(id: string, name: string) {
    return { tag_id: id, name, usage_count: 0, updated_at: '2024-01-01' }
  }

  function tagBlock(id: string, content: string) {
    return {
      id,
      block_type: 'tag' as const,
      content,
      parent_id: null,
      position: null,
      deleted_at: null,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
      page_id: null,
      // CreateBlock resolves WithOps<BlockRow>.
      op_refs: [],
    }
  }

  afterEach(() => {
    mockedListAllPagesInSpace.mockReset()
    mockedCreatePageInSpace.mockReset()
    mockedListAllTagsInSpace.mockReset()
    mockedCreateBlock.mockReset()
  })

  it('a create landing mid-flight is not lost: the racing fill is rejected and the NEXT read shows the created page', async () => {
    let resolveFetch: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    mockedListAllPagesInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )
    mockedCreatePageInSpace.mockResolvedValueOnce('NEW_PAGE_MIDFLIGHT')

    const { result } = renderHook(() => useBlockResolve())

    // Start the short-query fill — the cache is empty, so this dispatches
    // `listAllPagesInSpace` and leaves it in flight.
    let inFlight: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight = result.current.searchPages('')
    })

    // A page is created WHILE that fill is still in flight — the #4008
    // guard skips the append (pagesListRef is still empty at this point).
    await act(async () => {
      await result.current.onCreatePage('Created Mid-Flight')
    })

    // …THEN the pre-create fetch resolves, with rows that do NOT include
    // the just-created page (it started before the create).
    let staleItems: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      resolveFetch([pageRow('P_PRE_EXISTING', 'Pre-existing Page')])
      staleItems = (await inFlight) as typeof staleItems
    })

    // The generation bump must have rejected this write: the pre-create
    // snapshot is NOT persisted (without the fix, `pagesListRef.current`
    // would now hold `[{ id: 'P_PRE_EXISTING', ... }]`, missing the create).
    expect(result.current.pagesListRef.current).toEqual([])
    // …and the rejected fill's own caller gets the (empty) fallback rather than
    // the stale snapshot. `not.toContain('NEW_PAGE_MIDFLIGHT')` would be trivially
    // true here — the pre-create fetch never held it — so pin the fallback itself.
    expect(staleItems.filter((i) => !i.isCreate).map((i) => i.id)).toEqual([])

    // The picker's NEXT read re-fetches (cache still empty) — the backend
    // has already committed the create, so this response includes it.
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      pageRow('P_PRE_EXISTING', 'Pre-existing Page'),
      pageRow('NEW_PAGE_MIDFLIGHT', 'Created Mid-Flight'),
    ])
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(2)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toContain('NEW_PAGE_MIDFLIGHT')
  })

  // PR #4295 review, finding 6 — this describe block's title names BOTH
  // `onCreatePage` and `onCreateTag`, but only `onCreatePage`'s generation
  // bump had a test above; `onCreateTag`'s (`nameChangeGenerationRef.current
  // += 1` in `onCreateTag`, mirroring `onCreatePage`'s own — see its
  // comment) was unexercised. Same scenario, tags side.
  //
  // `tagsListRef` is exposed now, so this reads the ref
  // directly as well as through `searchTags`'s observable behaviour.
  it('a tag create landing mid-flight is not lost: the racing fill is rejected and the NEXT read shows the created tag', async () => {
    let resolveFetch: (rows: Array<ReturnType<typeof tagRow>>) => void = () => {}
    mockedListAllTagsInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )
    mockedCreateBlock.mockResolvedValueOnce(tagBlock('NEW_TAG_MIDFLIGHT', 'urgent'))

    const { result } = renderHook(() => useBlockResolve())

    // Start the short-query fill — the cache is empty, so this dispatches
    // `listAllTagsInSpace` and leaves it in flight.
    let inFlight: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight = result.current.searchTags('')
    })

    // A tag is created WHILE that fill is still in flight — the #4008
    // review note 6 guard skips the append (tagsListRef is still empty at
    // this point).
    await act(async () => {
      await result.current.onCreateTag('urgent')
    })

    // …THEN the pre-create fetch resolves, with rows that do NOT include
    // the just-created tag (it started before the create).
    let staleItems: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      resolveFetch([tagRow('T_PRE_EXISTING', 'pre-existing')])
      staleItems = (await inFlight) as typeof staleItems
    })

    // The generation bump must have rejected this write — without it the
    // ref would hold the pre-create snapshot `[T_PRE_EXISTING]`, which is
    // the tags-side of the race.
    expect(result.current.tagsListRef.current).toEqual([])
    // …and the racing fill's rejected branch serves `tagsListRef.current`
    // (still empty) instead of the discarded pre-create snapshot, so the
    // caller sees no rows here either.
    expect(staleItems.filter((i) => !i.isCreate).map((i) => i.id)).toEqual([])

    // The picker's NEXT read re-fetches (cache still empty) — the backend
    // has already committed the create, so this response includes it.
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      tagRow('T_PRE_EXISTING', 'pre-existing'),
      tagRow('NEW_TAG_MIDFLIGHT', 'urgent'),
    ])
    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('')
    })

    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(2)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toContain('NEW_TAG_MIDFLIGHT')
  })
})

// ── registerCreatedPage — the third creation site ────────────────
//
// The date picker's `handleDateMode` creates a page too, and for a long
// while it was the one creation site that carried NEITHER of the invariants
// `onCreatePage` / `onCreateTag` had learned: it appended to `pagesListRef`
// unconditionally (no #4008 fill guard) and never bumped the generation (no
// #4275 item 1 protection). Both lines now live in `recordCreatedRow`, and
// the date picker reaches them only through this callback — it is no longer
// handed `pagesListRef` at all, so it has nothing to append to by hand.
//
// These three tests pin the pair itself. The per-site tests that pin each
// caller USING it are: `onCreatePage`'s empty-cache latch test and the
// #4275 mid-flight test above (site 1), the `onCreateTag` cache-staleness
// and mid-flight tests above (site 2), and
// `use-block-date-picker.test.ts`'s "hands the created date page to
// registerCreatedPage" pair (site 3).
//
// What this cannot express as a runtime test: that a FOURTH site must use
// the helper. That is partly compile-time and partly convention, and the
// line between them matters: `recordCreatedRow` is module-private and
// `UseBlockDatePickerParams` no longer carries a ref to the cache, so a
// site handed only `registerCreatedPage` genuinely has nothing else to
// append to. A component that calls `useBlockResolve()` itself is NOT
// barred — `pagesListRef` / `tagsListRef` are on `UseBlockResolveReturn`
// for these tests and `React.RefObject.current` is mutable, so
// `resolve.pagesListRef.current.push(…)` still type-checks. No production
// code does it (`BlockTree` reads neither ref), but that is discipline, not
// the compiler. See `registerCreatedPage`'s docstring.
describe("registerCreatedPage — the date picker's route into the page cache (#4319)", () => {
  function pageRow(id: string, content: string) {
    return {
      id,
      content,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
    }
  }

  afterEach(() => {
    mockedListAllPagesInSpace.mockReset()
  })

  it('appends into an already-filled cache so the created date page is findable without a re-fetch', async () => {
    const { result } = renderHook(() => useBlockResolve())

    act(() => {
      result.current.pagesListRef.current = [{ id: 'P_EXISTING', title: 'Existing Page' }]
    })

    act(() => {
      result.current.registerCreatedPage({ id: 'P_DATE', title: '2025-06-01' })
    })

    expect(result.current.pagesListRef.current).toEqual([
      { id: 'P_EXISTING', title: 'Existing Page' },
      { id: 'P_DATE', title: '2025-06-01' },
    ])

    // …and the picker serves it from that cache, without an IPC round trip.
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })
    expect(mockedListAllPagesInSpace).not.toHaveBeenCalled()
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toContain('P_DATE')
  })

  it('does NOT append into an unfilled cache — an empty pagesListRef still means "not fetched yet"', async () => {
    const { result } = renderHook(() => useBlockResolve())

    // The cache is empty, which is the "not fetched for this space yet"
    // state, not "a space with no pages". The date-picker site used to
    // append here unconditionally, latching this one page as the whole
    // space until something invalidated.
    act(() => {
      result.current.registerCreatedPage({ id: 'P_DATE', title: '2025-06-01' })
    })

    expect(result.current.pagesListRef.current).toEqual([])

    // The next read must therefore still re-fetch — and the backend has
    // already committed the create, so it comes back with everything.
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      pageRow('P_EXISTING', 'Existing Page'),
      pageRow('P_DATE', '2025-06-01'),
    ])
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_EXISTING', 'P_DATE'])
  })

  it('bumps the generation, so a fill issued before the create cannot overwrite the cache with its pre-create snapshot', async () => {
    let resolveFetch: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    mockedListAllPagesInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    // A short-query fill is in flight against an empty cache.
    let inFlight: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight = result.current.searchPages('')
    })

    // The date picker creates its date page WHILE that fill is in flight.
    // The guard skips the append (the cache is still empty), so the
    // bump is the only thing that can keep the racing fill from winning.
    act(() => {
      result.current.registerCreatedPage({ id: 'P_DATE', title: '2025-06-01' })
    })

    // …then the pre-create fetch resolves, with rows that predate the
    // create. Space and #4270 sequence guards both pass — they were
    // captured when the fill was ISSUED and neither knows a page appeared.
    let staleItems: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      resolveFetch([pageRow('P_PRE_EXISTING', 'Pre-existing Page')])
      staleItems = (await inFlight) as typeof staleItems
    })

    // The generation bump must have rejected the write: without it,
    // `pagesListRef.current` would now be the pre-create snapshot
    // `[{ id: 'P_PRE_EXISTING', … }]` and the date page would be absent
    // from the picker until something else invalidated.
    expect(result.current.pagesListRef.current).toEqual([])
    // The rejected fill's own caller is served the (empty) fallback rather
    // than the stale snapshot it just refused to cache.
    expect(staleItems.filter((i) => !i.isCreate).map((i) => i.id)).toEqual([])

    // The picker's NEXT read re-fetches and picks the date page up.
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      pageRow('P_PRE_EXISTING', 'Pre-existing Page'),
      pageRow('P_DATE', '2025-06-01'),
    ])
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(2)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toContain('P_DATE')
  })
})

// ── the bus 'added' event ────────────────────────────────────────
//
// `registerCreatedPage` (the block above) is only reachable by a site that
// holds a `useBlockResolve()` return value — which, in this app, means a
// site inside `BlockTree`. Nine of the ten page-creation sites are not: the
// sidebar, the palette, the `createNewPage` chord, the Pages view form,
// Templates, the journal, a paste and the welcome modal all create
// pages from module scope or from a component with no `BlockTree` under it.
// #4338 gives them the bus instead.
//
// The two halves that make an 'added' event safe are the same two
// `recordCreatedRow` carries, and both are pinned below because either one
// alone is a bug: append into a WARM cache (or the event is pointless), and
// do NOT append into an EMPTY one (or the latch is back — an empty
// cache means "not fetched for this space yet", and one row would stand in
// for the whole space for the rest of the session).

describe("the name-change bus 'added' event (#4338)", () => {
  function pageRow(id: string, content: string) {
    return {
      id,
      content,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
    }
  }

  function tagRow(id: string, name: string) {
    return { tag_id: id, name, usage_count: 1, updated_at: '2024-01-01' }
  }

  afterEach(() => {
    mockedListAllPagesInSpace.mockReset()
    mockedListAllTagsInSpace.mockReset()
  })

  it('appends a page created elsewhere into a WARM cache, without a re-fetch', async () => {
    mockedListAllPagesInSpace.mockResolvedValueOnce([pageRow('P_EXISTING', 'Existing Page')])

    const { result } = renderHook(() => useBlockResolve())

    // The picker has been used once, so `pagesListRef` is filled.
    await act(async () => {
      await result.current.searchPages('')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)

    // A page is created somewhere with no access to this hook — the command
    // palette, say — and publishes on the bus.
    act(() => {
      notifyPageAdded('P_PALETTE', 'Untitled', 'SPACE_TEST')
    })

    expect(result.current.pagesListRef.current).toEqual([
      { id: 'P_EXISTING', title: 'Existing Page' },
      { id: 'P_PALETTE', title: 'Untitled' },
    ])

    // …and the picker offers it straight from that cache. No second IPC:
    // before #4338 the only way to see this page was to wait for an
    // invalidation and pay a full re-fetch.
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toContain('P_PALETTE')
  })

  it('does NOT latch an EMPTY cache: the next short query still re-fetches the whole space', async () => {
    const { result } = renderHook(() => useBlockResolve())

    // Nothing has filled the cache yet — the state that makes the lazy fill
    // re-fetch. This is the case the bus docblock used to cite as the reason
    // an 'added' event could not exist at all.
    expect(result.current.pagesListRef.current).toEqual([])

    act(() => {
      notifyPageAdded('P_PALETTE', 'Untitled', 'SPACE_TEST')
    })

    // Still empty — the row is skipped, not inserted.
    expect(result.current.pagesListRef.current).toEqual([])

    // …so the next read re-fetches, and picks up BOTH the added page and
    // everything else in the space. Without the guard this assertion sees
    // one IPC call and a one-row space.
    mockedListAllPagesInSpace.mockResolvedValueOnce([
      pageRow('P_OTHER', 'Another Page'),
      pageRow('P_PALETTE', 'Untitled'),
    ])
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })

    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_OTHER', 'P_PALETTE'])
  })

  it('does not duplicate a row a racing fill already delivered', async () => {
    // The interleaving: a fill is dispatched, the create commits in the
    // backend, the fill resolves with the new row ALREADY in it, and only
    // THEN does the creating site's `await` return and emit. Nothing orders
    // the fill's resolution against the backend write, so this is ordinary.
    let resolveFetch: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    mockedListAllPagesInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    let inFlight: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight = result.current.searchPages('')
    })

    await act(async () => {
      resolveFetch([pageRow('P_OTHER', 'Another Page'), pageRow('P_PASTED', 'Pasted Page')])
      await inFlight
    })
    expect(result.current.pagesListRef.current.map((p) => p.id)).toEqual(['P_OTHER', 'P_PASTED'])

    // The emit lands after the fill already cached the row.
    act(() => {
      notifyPageAdded('P_PASTED', 'Pasted Page', 'SPACE_TEST')
    })

    // One entry, not two. A duplicate id would be offered twice by the `[[`
    // picker and counted twice by the FTS supplement's `>= 5` cutoff.
    expect(result.current.pagesListRef.current.map((p) => p.id)).toEqual(['P_OTHER', 'P_PASTED'])
  })

  it('bumps the generation, so a fill issued before the create cannot win with its pre-create snapshot', async () => {
    let resolveFetch: (rows: Array<ReturnType<typeof pageRow>>) => void = () => {}
    mockedListAllPagesInSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )

    const { result } = renderHook(() => useBlockResolve())

    // A short-query fill is in flight against an empty cache.
    let inFlight: Promise<unknown> = Promise.resolve()
    act(() => {
      inFlight = result.current.searchPages('')
    })

    // The create lands mid-flight. The cache is empty, so the guard above
    // skips the append — the generation bump the subscriber performs before
    // applying is the ONLY thing that can stop the racing fill from
    // persisting a snapshot that predates the page.
    act(() => {
      notifyPageAdded('P_PASTED', 'Pasted Page', 'SPACE_TEST')
    })

    let staleItems: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      resolveFetch([pageRow('P_PRE_EXISTING', 'Pre-existing Page')])
      staleItems = (await inFlight) as typeof staleItems
    })

    // Without the bump `pagesListRef.current` would now be the pre-create
    // snapshot, and `P_PASTED` would be missing from the picker until
    // something else invalidated.
    expect(result.current.pagesListRef.current).toEqual([])
    expect(staleItems.filter((i) => !i.isCreate).map((i) => i.id)).toEqual([])

    mockedListAllPagesInSpace.mockResolvedValueOnce([
      pageRow('P_PRE_EXISTING', 'Pre-existing Page'),
      pageRow('P_PASTED', 'Pasted Page'),
    ])
    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(2)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toContain('P_PASTED')
  })

  it('reaches EVERY mounted instance, which is what `registerCreatedPage` cannot do', async () => {
    // The journal mounts one `BlockTree` — and so one `useBlockResolve` —
    // per day panel, so several `pagesListRef`s coexist. A hook return value
    // reaches exactly one of them; the bus reaches all of them.
    mockedListAllPagesInSpace
      .mockResolvedValueOnce([pageRow('P_EXISTING', 'Existing Page')])
      .mockResolvedValueOnce([pageRow('P_EXISTING', 'Existing Page')])

    const monday = renderHook(() => useBlockResolve())
    const tuesday = renderHook(() => useBlockResolve())

    await act(async () => {
      await monday.result.current.searchPages('')
      await tuesday.result.current.searchPages('')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(2)

    act(() => {
      notifyPageAdded('P_JOURNAL', '2025-06-01', 'SPACE_TEST')
    })

    expect(monday.result.current.pagesListRef.current.map((p) => p.id)).toContain('P_JOURNAL')
    expect(tuesday.result.current.pagesListRef.current.map((p) => p.id)).toContain('P_JOURNAL')

    monday.unmount()
    tuesday.unmount()
  })

  it('appends a tag created elsewhere into a WARM tagsListRef, without a re-fetch', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([tagRow('T_EXISTING', 'existing')])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchTags('exist')
    })
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)

    // A `#tag` internalized from a paste, say.
    act(() => {
      notifyTagAdded('T_PASTED', 'pastedtag', 'SPACE_TEST')
    })

    // `usage_count: 0` — the tag is not applied to any block yet, exactly
    // like the row `onCreateTag` appends for its own create.
    expect(result.current.tagsListRef.current.map((row) => [row.tag_id, row.usage_count])).toEqual([
      ['T_EXISTING', 1],
      ['T_PASTED', 0],
    ])

    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('pasted')
    })
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toContain('T_PASTED')
  })

  it('does NOT latch an EMPTY tagsListRef: the next searchTags still re-fetches', async () => {
    mockedListAllTagsInSpace.mockResolvedValueOnce([])

    const { result } = renderHook(() => useBlockResolve())

    // An empty first fill leaves the cache in the "not fetched yet" state
    // on purpose (the sibling test in the block pins that).
    await act(async () => {
      await result.current.searchTags('any')
    })
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(1)
    expect(result.current.tagsListRef.current).toEqual([])

    act(() => {
      notifyTagAdded('T_FIRST', 'first', 'SPACE_TEST')
    })
    expect(result.current.tagsListRef.current).toEqual([])

    // A tag created in another window (or by the sync) must still be
    // reachable — which it is only because the cache was never latched.
    mockedListAllTagsInSpace.mockResolvedValueOnce([
      tagRow('T_FIRST', 'first'),
      tagRow('T_ELSEWHERE', 'elsewhere'),
    ])
    let items: Awaited<ReturnType<typeof result.current.searchTags>> = []
    await act(async () => {
      items = await result.current.searchTags('elsewhere')
    })
    expect(mockedListAllTagsInSpace).toHaveBeenCalledTimes(2)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toContain('T_ELSEWHERE')
  })

  it("makes a young page's later RENAME land: 'renamed' alone bails on an id the cache never saw", async () => {
    // The compounding failure #4338 is really about. `applyPageNameChange`'s
    // 'renamed' arm returns the list untouched when the id is absent, so
    // before #4338 the ordinary "New Page → type a heading" flow was dropped
    // TWICE: once as an unpublished create, then again as a rename of an
    // unknown id. The page never entered a warm cache at all.
    mockedListAllPagesInSpace.mockResolvedValueOnce([pageRow('P_EXISTING', 'Existing Page')])

    const { result } = renderHook(() => useBlockResolve())

    await act(async () => {
      await result.current.searchPages('')
    })

    act(() => {
      notifyPageAdded('P_NEW', 'Untitled', 'SPACE_TEST')
    })
    act(() => {
      renamePage('P_NEW', 'Quarterly Review', 'SPACE_TEST')
    })

    expect(result.current.pagesListRef.current).toContainEqual({
      id: 'P_NEW',
      title: 'Quarterly Review',
    })

    let items: Awaited<ReturnType<typeof result.current.searchPages>> = []
    await act(async () => {
      items = await result.current.searchPages('Qu')
    })
    expect(mockedListAllPagesInSpace).toHaveBeenCalledTimes(1)
    expect(items.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(['P_NEW'])
  })
})
