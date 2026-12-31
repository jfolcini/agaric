import { invoke } from '@tauri-apps/api/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { answerNestedRename } from '@/__tests__/helpers/nested-rename'
import { logger } from '@/lib/logger'
import { type NameChange, subscribeToNameChanges } from '@/lib/name-change-bus'
import { notify } from '@/lib/notify'
import { renameNested } from '@/stores/nested-rename'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'
import { undoHolds } from '@/stores/undo-holds'

vi.mock('@/lib/notify', () => ({
  notify: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}))

const SPACE = 'SPACE_TEST'
type Handlers = Parameters<typeof mockInvokeCommands>[0]

const page = (id: string, content: string | null) => ({ id, content }) as never
const tag = (tag_id: string, name: string) => ({ tag_id, name, usage_count: 0, updated_at: '' })
const written = (skipped: string[] = []) => ({
  skipped,
  op_refs: [{ device_id: 'dev1', seq: 11 }],
})

/** Answer the commands, and return the edits each batch was given. */
function backend(handlers: Handlers): unknown[] {
  const batches: unknown[] = []
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands({
      edit_blocks_batch: ({ edits }) => {
        batches.push(edits)
        return written() as never
      },
      ...handlers,
    }),
  )
  return batches
}

const health = { blockType: 'page', from: 'Health', to: 'Wellness', spaceId: SPACE }

beforeEach(() => {
  vi.mocked(notify.success).mockClear()
  vi.mocked(notify.error).mockClear()
  vi.mocked(notify.info).mockClear()
  useSpaceStore.setState({ currentSpaceId: SPACE })
  useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })
  useUndoStore.setState({ pages: new Map() })
})

afterEach(() => vi.restoreAllMocks())

describe('renameNested', () => {
  it('renames the pages under a renamed page, in its undo entry', async () => {
    const batches = backend({
      list_all_pages_in_space: () => [
        page('P0', 'Wellness'),
        page('P1', 'Health/Meal plan'),
        page('P2', null),
        page('P3', 'Health/Sleep/Naps'),
      ],
    })
    const undo = { pageId: 'P0', coalesceKey: 'rename:9' }
    useUndoStore.getState().onNewAction('P0', [{ device_id: 'dev1', seq: 9 }], 'rename:9')

    const done = renameNested({ ...health, undo })
    await answerNestedRename(true)
    await done

    expect(batches).toEqual([
      [
        { blockId: 'P1', expected: 'Health/Meal plan', toText: 'Wellness/Meal plan' },
        { blockId: 'P3', expected: 'Health/Sleep/Naps', toText: 'Wellness/Sleep/Naps' },
      ].toReversed(),
    ])
    const { resolveTitle } = useResolveStore.getState()
    expect([resolveTitle('P1'), resolveTitle('P3')]).toEqual([
      'Wellness/Meal plan',
      'Wellness/Sleep/Naps',
    ])
    expect(notify.success).toHaveBeenCalledWith('3 pages renamed')
    expect(
      useUndoStore
        .getState()
        .pages.get('P0')
        ?.undoStack.map((e) => e.refs),
    ).toEqual([
      [
        { device_id: 'dev1', seq: 9 },
        { device_id: 'dev1', seq: 11 },
      ],
    ])
    expect(undoHolds('P0')).toEqual([])
  })

  it('writes the shortest title first when the names get shorter', async () => {
    const pages = [page('P1', 'Health/Old/A/A'), page('P2', 'Health/Old/A')]
    const batches = backend({ list_all_pages_in_space: () => pages })

    const done = renameNested({ ...health, from: 'Health/Old', to: 'Health' })
    await answerNestedRename(true)
    await done

    expect(batches).toEqual([
      [
        { blockId: 'P2', expected: 'Health/Old/A', toText: 'Health/A' },
        { blockId: 'P1', expected: 'Health/Old/A/A', toText: 'Health/A/A' },
      ],
    ])
  })

  it('makes an undo of the page wait until the others are written', async () => {
    let land = (): void => undefined
    backend({
      list_all_pages_in_space: () => [page('P1', 'Health/A')],
      edit_blocks_batch: () =>
        new Promise((resolve) => {
          land = () => resolve(written())
        }) as never,
    })

    const done = renameNested({ ...health, undo: { pageId: 'P0', coalesceKey: 'rename:9' } })
    await answerNestedRename(true)

    await vi.waitFor(() => expect(undoHolds('P0')).toHaveLength(1))
    land()
    await done
    expect(undoHolds('P0')).toHaveLength(0)
  })

  it('writes nothing when the answer is no', async () => {
    const batches = backend({ list_all_pages_in_space: () => [page('P1', 'Health/A')] })
    const done = renameNested(health)
    await answerNestedRename(false)
    await done
    expect(batches).toEqual([])
    expect(notify.success).not.toHaveBeenCalled()
  })

  it('says that a page whose title changed meanwhile was left out, and does not retitle it', async () => {
    backend({
      list_all_pages_in_space: () => [page('P1', 'Health/A'), page('P2', 'Health/B')],
      edit_blocks_batch: () => written(['P1']) as never,
    })
    const done = renameNested(health)
    await answerNestedRename(true)
    await done
    expect(notify.success).toHaveBeenCalledWith(
      '2 pages renamed. Not renamed: 1, changed in the meantime',
    )
    expect(useResolveStore.getState().cache.size).toBe(1)
  })

  it('asks nothing without pages under it, or without a space', async () => {
    const warn = vi.spyOn(logger, 'warn')
    const pages = vi.fn(() => [page('P1', 'Healthy')])
    backend({ list_all_pages_in_space: pages })
    await renameNested(health)
    await renameNested({ ...health, spaceId: null })
    expect(pages).toHaveBeenCalledOnce()
    expect(notify.info).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('says so instead of asking when every new title is taken', async () => {
    backend({
      list_all_pages_in_space: () => [page('P1', 'Health/A'), page('P2', 'Wellness/A')],
    })
    await renameNested(health)
    expect(notify.info).toHaveBeenCalledWith(
      'The pages under it keep their names: one of the new titles is taken',
    )
  })

  it.each([
    [
      'taken',
      { kind: 'validation', message: 'taken', code: 'DuplicatePageTitle' },
      'The pages under it keep their names: one of the new titles is taken',
    ],
    [
      "taken by a tag's page",
      { kind: 'validation', message: 'taken', code: 'TagPageTitleTaken' },
      'The pages under it keep their names: one of the new titles is taken',
    ],
    ['else', { kind: 'database', message: 'x' }, 'The pages under it could not be renamed'],
  ])('says the others keep their names when the batch is refused: %s', async (_n, err, toast) => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    vi.spyOn(logger, 'error').mockImplementation(() => undefined)
    backend({
      list_all_pages_in_space: () => [page('P1', 'Health/A')],
      edit_blocks_batch: () => Promise.reject(err) as never,
    })
    const done = renameNested({ ...health, undo: { pageId: 'P0', coalesceKey: 'rename:9' } })
    await answerNestedRename(true)
    await done
    expect(vi.mocked(notify.error).mock.calls).toEqual([[toast]])
    expect(notify.success).not.toHaveBeenCalled()
    expect(undoHolds('P0')).toHaveLength(0)
  })

  it('only logs when the pages cannot be listed', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    backend({ list_all_pages_in_space: () => Promise.reject(new Error('gone')) as never })
    await renameNested(health)
    expect(warn).toHaveBeenCalledOnce()
    expect(notify.error).not.toHaveBeenCalled()
  })

  describe('of a tag', () => {
    it.each([
      ['from the tag', { blockType: 'tag', from: 'book', to: 'read' }],
      ['from its notes page', { blockType: 'page', from: 'Tag/book', to: 'Tag/read' }],
    ])('renames the tags under it, and their notes pages follow: %s', async (_name, rename) => {
      const batches = backend({
        list_all_tags_in_space: () => [tag('T0', 'book'), tag('T1', 'Book/novel')],
        resolve_page_title: ({ title }) => ({ page_id: 'N1', title }) as never,
      })
      const seen: NameChange[] = []
      const stop = subscribeToNameChanges((change) => seen.push(change))

      const done = renameNested({ ...rename, spaceId: SPACE })
      await answerNestedRename(true)
      await done

      expect(batches).toEqual([[{ blockId: 'T1', expected: 'Book/novel', toText: 'read/novel' }]])
      expect(notify.success).toHaveBeenCalledWith('2 tags renamed')
      expect(seen).toContainEqual({
        kind: 'renamed',
        entity: 'tag',
        id: 'T1',
        name: 'read/novel',
        spaceId: SPACE,
      })
      await vi.waitFor(() =>
        expect(useResolveStore.getState().resolveTitle('N1')).toBe('Tag/read/novel'),
      )
      stop()
    })

    it('says so instead of asking when a space in the names keeps them all', async () => {
      backend({ list_all_tags_in_space: () => [tag('T1', 'work/my site')] })
      await renameNested({ blockType: 'tag', from: 'work', to: 'jobs', spaceId: SPACE })
      expect(notify.info).toHaveBeenCalledWith(
        "The tags under it keep their names: a new tag name can't contain spaces",
      )
    })

    it("leaves a tag's page out of the pages under a page", async () => {
      const batches = backend({
        list_all_pages_in_space: () => [page('P1', 'Tag/book'), page('P2', 'Tag/book/novel')],
      })
      await renameNested({ blockType: 'page', from: 'Tag', to: 'Label', spaceId: SPACE })
      expect(batches).toEqual([])
    })
  })
})
