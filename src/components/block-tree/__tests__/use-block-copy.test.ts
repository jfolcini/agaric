/** What each copy takes. Where a cut leaves the caret is `e2e/copy-blocks.spec.ts`'s. */

import { invoke } from '@tauri-apps/api/core'
import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { useBlockCopy } from '@/components/block-tree/use-block-copy'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import type { MountedIds } from '@/lib/zoom-scope'
import { useBlockStore } from '@/stores/blocks'
import { createPageBlockStore } from '@/stores/page-blocks'

type PageStore = ReturnType<typeof createPageBlockStore>
const mounted = vi.hoisted(() => [] as PageStore[])
vi.mock('@/stores/page-blocks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/page-blocks')>()),
  forEachPageStore: (fn: (pageId: string, store: PageStore) => void) =>
    mounted.forEach((store, i) => fn(`DAY_${i}`, store)),
}))
const writeCopy = vi.hoisted(() => vi.fn((_copy: { documentText: string }) => Promise.resolve()))
vi.mock('@/lib/clipboard', () => ({ writeCopy, writeText: vi.fn() }))

const asked: unknown[] = []

function dayOf(pageId: string, ...ids: string[]): PageStore {
  const store = createPageBlockStore(pageId)
  store.setState({ blocks: ids.map((id) => makeBlock({ id, depth: 0 })) })
  mounted.push(store)
  return store
}

function setup(pageStore: PageStore, focusedBlockId: string | null = null, isEmpty = false) {
  const editor = { editor: { isEmpty }, unmount: vi.fn(), mount: vi.fn() }
  const clearSelected = vi.fn()
  useBlockStore.setState({ focusedBlockId })
  const { result } = renderHook(() =>
    useBlockCopy({
      pageStore,
      visibleIds: pageStore.getState().blocks.map((b) => b.id) as unknown as MountedIds,
      rovingEditorRef: { current: editor as unknown as RovingEditorHandle },
      setFocused: vi.fn(),
      clearSelected,
    }),
  )
  return { ...result.current, clearSelected }
}

beforeEach(() => {
  mounted.length = 0
  asked.length = 0
  writeCopy.mockClear()
  useBlockStore.setState({ selectedBlockIds: [] })
  stubInvoke(vi.mocked(invoke), {
    get_blocks_source: (args) => {
      asked.push(args['blockIds'])
      return (args['blockIds'] as string[]).map((id) => `- ${id}\n`).join('')
    },
  })
})

describe('useBlockCopy', () => {
  it('a selected block goes with the whole selection, over the days it spans', async () => {
    const day1 = dayOf('DAY_0', 'A', 'B')
    dayOf('DAY_1', 'C')
    useBlockStore.setState({ selectedBlockIds: ['A', 'C'] })

    expect(await setup(day1).copy(['A'], false)).toBe(true)

    expect(asked).toEqual([['A'], ['C']])
  })

  it('a block that is not selected goes alone', async () => {
    const day = dayOf('DAY_0', 'A', 'B')
    useBlockStore.setState({ selectedBlockIds: ['A'] })
    await setup(day).copy(['B'], false)
    expect(asked).toEqual([['B']])
    expect(writeCopy.mock.calls[0]?.[0].documentText).toBe('- B\n')
  })

  it('with nothing to copy it leaves the clipboard, and a cut leaves the block', async () => {
    const day = dayOf('DAY_0', 'A')
    stubInvoke(vi.mocked(invoke), { get_blocks_source: () => '\n' })
    const { copy, clearSelected } = setup(day)
    expect(await copy(['A'], false)).toBe(false)
    expect(await copy(['A'], true)).toBe(false)
    expect(writeCopy).not.toHaveBeenCalled()
    expect(clearSelected).not.toHaveBeenCalled()
    expect(day.getState().blocks).toHaveLength(1)
  })

  it('at the caret it takes the key, but not on a blank block', async () => {
    const day = dayOf('DAY_0', 'A')
    expect(setup(day, 'A', true).copyAtCaret(false)).toBe(false)
    expect(setup(day, null).copyAtCaret(false)).toBe(false)
    expect(setup(day, 'A').copyAtCaret(false)).toBe(true)
    await vi.waitFor(() => expect(writeCopy).toHaveBeenCalledTimes(1))
  })
})
