/**
 * `moveToPage` against the tauri-mock backend, with both pages' stores mounted as
 * a provider registers them: a move, its undo and its redo each leave both right
 * with no reload of the test's own, and one undo entry holds the move and its link.
 */

import { invoke } from '@tauri-apps/api/core'
import { render, waitFor } from '@testing-library/react'
import { createElement, Fragment } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { moveToPage } from '@/components/block-tree/move-to-page'
import { performPageRedo, performPageUndo } from '@/hooks/useUndoShortcuts'
import { t } from '@/lib/i18n'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { getPageStore, PageBlockStoreProvider, type PageBlockState } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'

const mockedInvoke = vi.mocked(invoke)
const { PAGE_GETTING_STARTED: SOURCE, PAGE_QUICK_NOTES: OTHER } = SEED_IDS
const TARGET = { id: OTHER, title: 'Quick Notes' }

// PageBlockStoreProvider declares `children` as required; the cast keeps the
// createElement call free of an explicit children prop.
const Provider = PageBlockStoreProvider as unknown as (props: {
  pageId: string
}) => React.ReactElement

interface ToastOptions {
  action?: { label: string; onClick: () => void }
  cancel: { label: string; onClick: () => void }
}

let source: StoreApi<PageBlockState>
let other: StoreApi<PageBlockState>
let unmount: () => void

/** What `store` shows: each block's text under its depth, in order. */
const shown = (store: StoreApi<PageBlockState>): string[] =>
  store.getState().blocks.map((b) => `${'  '.repeat(b.depth)}${b.content}`)

const idOf = (text: string): string => {
  const block = source.getState().blocks.find((b) => b.content === text)
  if (block === undefined) throw new Error(`no block says ${text}`)
  return block.id
}

const add = (parentId: string, content: string): string =>
  (
    dispatch('create_block', {
      blockType: 'content',
      content,
      parentId,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    }) as { id: string }
  ).id

const move = (texts: string[], leaveLink: boolean) =>
  moveToPage({
    pageStore: source,
    ids: texts.map(idOf),
    count: texts.length,
    target: TARGET,
    leaveLink,
  })

/** The options of the one toast that says where the blocks went. */
function movedToast(): ToastOptions {
  const calls = vi.mocked(toast).mock.calls
  expect(calls).toHaveLength(1)
  return calls[0]?.[1] as ToastOptions
}

/** Answer every command from the mock, but those `handlers` names. */
const answer = (handlers: Parameters<typeof mockInvokeCommands>[0] = {}) =>
  mockedInvoke.mockImplementation(
    mockInvokeCommands(handlers, { fallback: async (cmd, args) => dispatch(cmd, args) }),
  )

describe('moveToPage', () => {
  beforeEach(async () => {
    seedBlocks()
    vi.clearAllMocks()
    useUndoStore.setState({ pages: new Map() })
    useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
    answer()
    for (const pageId of [SOURCE, OTHER]) {
      const rows = dispatch('list_blocks', {
        request: { parentId: pageId, limit: 100 },
        scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      }) as { items: { id: string }[] }
      for (const row of rows.items) dispatch('delete_block', { blockId: row.id })
    }
    add(SOURCE, 'one')
    add(add(SOURCE, 'two'), 'under two')
    add(SOURCE, 'three')
    add(SOURCE, 'four')
    add(OTHER, 'already there')
    unmount = render(
      createElement(
        Fragment,
        null,
        createElement(Provider, { pageId: SOURCE }),
        createElement(Provider, { pageId: OTHER }),
      ),
    ).unmount
    source = getPageStore(SOURCE) as StoreApi<PageBlockState>
    other = getPageStore(OTHER) as StoreApi<PageBlockState>
    await source.getState().load()
    await other.getState().load()
  })

  afterEach(() => {
    unmount()
  })

  const BEFORE = ['one', 'two', '  under two', 'three', 'four']
  const link = `[[${OTHER}]]`

  it('leaves both open pages right after the move, its undo and its redo', async () => {
    expect(await move(['two', 'four'], true)).toBe(true)
    const moved = ['already there', 'two', '  under two', 'four']
    expect(shown(source)).toEqual(['one', link, 'three'])
    await waitFor(() => expect(shown(other)).toEqual(moved))

    expect(await performPageUndo(SOURCE)).toBe(true)
    expect(shown(source)).toEqual(BEFORE)
    expect(shown(other)).toEqual(['already there'])

    expect(await performPageRedo(SOURCE)).toBe(true)
    expect(shown(source)).toEqual(['one', link, 'three'])
    expect(shown(other)).toEqual(moved)
  })

  it('writes no link unless asked', async () => {
    await move(['two'], false)
    expect(shown(source)).toEqual(['one', 'three', 'four'])
  })

  it('puts the link where the first block stood, whatever is nested before it', async () => {
    await move(['three'], true)
    expect(shown(source)).toEqual(['one', 'two', '  under two', link, 'four'])
  })

  it('puts the link among the siblings of a nested block', async () => {
    await move(['under two'], true)
    expect(shown(source)).toEqual(['one', 'two', `  ${link}`, 'three', 'four'])
  })

  it('keeps the typing saved just before the move out of its undo', async () => {
    await source.getState().edit(idOf('one'), 'one, edited')
    await move(['two'], true)
    await performPageUndo(SOURCE)
    expect(shown(source)).toEqual(['one, edited', 'two', '  under two', 'three', 'four'])
  })

  it('makes an undo pressed while the move is on its way take back the move', async () => {
    const moving = move(['two'], true)
    const undoing = performPageUndo(SOURCE)
    await moving
    expect(await undoing).toBe(true)
    expect(shown(source)).toEqual(BEFORE)
  })

  it('says where the blocks went, and opens that page', async () => {
    await move(['two', 'four'], false)
    expect(vi.mocked(toast).mock.calls[0]?.[0]).toBe(
      t('moveToPage.moved', { count: 2, title: 'Quick Notes' }),
    )
    const navigateToPage = vi.spyOn(useTabsStore.getState(), 'navigateToPage')
    const { cancel } = movedToast()
    expect(cancel.label).toBe(t('moveToPage.openPage'))
    cancel.onClick()
    expect(navigateToPage).toHaveBeenCalledExactlyOnceWith(OTHER, 'Quick Notes')
  })

  it('names a journal day as the pages list does', async () => {
    await moveToPage({
      pageStore: source,
      ids: [idOf('two')],
      count: 1,
      target: { id: OTHER, title: '2026-01-05' },
      leaveLink: false,
    })
    expect(vi.mocked(toast).mock.calls[0]?.[0]).toBe('Moved to Mon, Jan 5, 2026')
  })

  it('takes the move back from its toast', async () => {
    await move(['two'], true)
    movedToast().action?.onClick()
    await waitFor(() => expect(shown(source)).toEqual(BEFORE))
  })

  it('takes back nothing once the page changed since', async () => {
    await move(['two'], false)
    const { action } = movedToast()
    await source.getState().edit(idOf('one'), 'one, edited', { merge: false })
    vi.mocked(toast).mockClear()
    action?.onClick()
    await waitFor(() => expect(toast).toHaveBeenCalledWith(t('moveToPage.undoStale')))
    expect(shown(source)).toEqual(['one, edited', 'three', 'four'])
  })

  it('keeps the move and says the link is missing when only the link fails', async () => {
    answer({ create_block: () => Promise.reject({ kind: 'database', message: 'disk I/O error' }) })
    expect(await move(['two'], true)).toBe(true)
    expect(shown(source)).toEqual(['one', 'three', 'four'])
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(t('moveToPage.linkFailed'))
    movedToast().action?.onClick()
    await waitFor(() => expect(shown(source)).toEqual(BEFORE))
  })

  it.each([
    ['MoveUnderItself', 'errorCode.moveUnderItself'],
    ['MoveTooDeep', 'errorCode.moveTooDeep'],
  ])('says why a move refused as %s moved nothing', async (code, key) => {
    answer({
      move_blocks_batch: () => Promise.reject({ kind: 'validation', code, message: 'refused' }),
    })
    expect(await move(['two'], true)).toBe(false)
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(t(key))
    expect(toast).not.toHaveBeenCalled()
    await source.getState().load()
    expect(shown(source)).toEqual(BEFORE)
    expect(useUndoStore.getState().pages.get(SOURCE)?.undoStack ?? []).toHaveLength(0)
  })

  it('shows its own words for a failure with no code', async () => {
    answer({
      move_blocks_batch: () => Promise.reject({ kind: 'database', message: 'disk I/O error' }),
    })
    expect(await move(['two'], true)).toBe(false)
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(t('error.moveBlockFailed'))
  })
})
