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
import { moveToPage, moveToPickedPage, turnIntoPage } from '@/components/block-tree/move-to-page'
import { performPageRedo, performPageUndo } from '@/hooks/useUndoShortcuts'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { getPageStore, PageBlockStoreProvider, type PageBlockState } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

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

  it('writes no link unless asked, and reads the page left only once', async () => {
    const load = vi.spyOn(source.getState(), 'load')
    await move(['two'], false)
    expect(shown(source)).toEqual(['one', 'three', 'four'])
    expect(load).toHaveBeenCalledOnce()
  })

  it('puts the link where the first block stood, whatever is nested before it', async () => {
    await move(['three'], true)
    expect(shown(source)).toEqual(['one', 'two', '  under two', link, 'four'])
  })

  it('puts the link among the siblings of a nested block', async () => {
    await move(['under two'], true)
    expect(shown(source)).toEqual(['one', 'two', `  ${link}`, 'three', 'four'])
    expect(source.getState().blocksById.get(idOf(link))?.block_type).toBe('content')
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

  it.each([true, false])('takes the move back from its toast, link left: %s', async (leaveLink) => {
    await move(['two'], leaveLink)
    expect(movedToast().action?.label).toBe(t('action.undo'))
    movedToast().action?.onClick()
    await waitFor(() => expect(shown(source)).toEqual(BEFORE))
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('offers no Undo while another change of the page is on its way', async () => {
    const recorded = holdUndo(SOURCE)
    try {
      await move(['two'], false)
      expect(movedToast().action).toBeUndefined()
      expect(movedToast().cancel.label).toBe(t('moveToPage.openPage'))
    } finally {
      recorded()
    }
  })

  it("keeps the other page's own redo", async () => {
    const there = other.getState().blocks[0]?.id ?? ''
    await other.getState().edit(there, 'edited there')
    await performPageUndo(OTHER)
    await move(['two'], false)
    await waitFor(() => expect(shown(other)).toEqual(['already there', 'two', '  under two']))
    expect(await performPageRedo(OTHER)).toBe(true)
    expect(shown(other)).toEqual(['edited there', 'two', '  under two'])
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

  describe('to the page picked', () => {
    const pick = (texts: string[], over: Partial<Parameters<typeof moveToPickedPage>[0]> = {}) =>
      moveToPickedPage({
        pageStore: source,
        ids: texts.map(idOf),
        carried: texts.map(idOf),
        pick: TARGET,
        leaveLink: false,
        onCreatePage: () => Promise.reject(new Error('no page to make')),
        ...over,
      })

    it('takes what a fold carries, and counts what was chosen', async () => {
      const carried = ['two', 'under two', 'three'].map(idOf)
      expect(await pick(['two', 'under two'], { carried })).toBe(true)
      expect(shown(source)).toEqual(['one', 'four'])
      await waitFor(() =>
        expect(shown(other)).toEqual(['already there', 'two', '  under two', 'three']),
      )
      expect(vi.mocked(toast).mock.calls[0]?.[0]).toBe(
        t('moveToPage.moved', { count: 1, title: 'Quick Notes' }),
      )
    })

    it('makes a new page first, and names it', async () => {
      const onCreatePage = vi.fn(() => Promise.resolve(OTHER))
      expect(await pick(['two'], { pick: { create: 'Plans' }, onCreatePage })).toBe(true)
      expect(onCreatePage).toHaveBeenCalledExactlyOnceWith('Plans')
      expect(vi.mocked(toast).mock.calls[0]?.[0]).toBe(
        t('moveToPage.moved', { count: 1, title: 'Plans' }),
      )
      await waitFor(() => expect(shown(other)).toEqual(['already there', 'two', '  under two']))
    })

    it('moves nothing when the page cannot be made', async () => {
      expect(await pick(['two'], { pick: { create: 'Plans' } })).toBe(false)
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(t('error.createPageFailed'))
      expect(shown(source)).toEqual(BEFORE)
    })

    it('says nothing when the blocks are gone by the time a page is picked', async () => {
      const ids = [idOf('four')]
      dispatch('delete_block', { blockId: ids[0] })
      await source.getState().load()
      mockedInvoke.mockClear()
      expect(await pick([], { ids, carried: ids })).toBe(false)
      expect(mockedInvoke).not.toHaveBeenCalled()
      expect(toast.error).not.toHaveBeenCalled()
    })
  })

  describe('Turn into › Page', () => {
    const made = vi.fn((): Promise<string> => Promise.resolve(OTHER))
    const turn = (content: string) => turnIntoPage(source, idOf(content), made, [])
    const rewrite = async (text: string, toText: string) => {
      dispatch('edit_block', { blockId: idOf(text), toText, baseText: null })
      await source.getState().load()
    }

    it('gives the page the line for a title and what is under it, leaves a link, and undoes in one step', async () => {
      await turn('two')
      expect(made).toHaveBeenCalledExactlyOnceWith('two')
      expect(shown(source)).toEqual(['one', link, 'three', 'four'])
      await waitFor(() => expect(shown(other)).toEqual(['already there', 'under two']))
      expect(vi.mocked(toast).mock.calls[0]?.[0]).toBe(t('turnIntoPage.done', { title: 'two' }))

      movedToast().action?.onClick()
      await waitFor(() => expect(shown(source)).toEqual(BEFORE))
      await waitFor(() => expect(shown(other)).toEqual(['already there']))
    })

    it('keeps what a title cannot hold as a line of the page, and the block’s other lines in place', async () => {
      await rewrite('three', '## See **the** [map](https://example.com)\nand more')
      await turn('## See **the** [map](https://example.com)\nand more')
      expect(made).toHaveBeenCalledExactlyOnceWith('See the map')
      expect(shown(source)[3]).toBe(`## ${link}\nand more`)
      await waitFor(() =>
        expect(shown(other)).toEqual(['already there', 'See **the** [map](https://example.com)']),
      )
      expect(other.getState().blocks[1]?.block_type).toBe('content')

      await performPageUndo(SOURCE)
      await waitFor(() => expect(shown(other)).toEqual(['already there']))
      expect(shown(source)[3]).toBe('## See **the** [map](https://example.com)\nand more')
    })

    it('gives the page a title without the spaces around it, and no line for them', async () => {
      await rewrite('three', 'Plans  ')
      await turn('Plans  ')
      expect(made).toHaveBeenCalledExactlyOnceWith('Plans')
      expect(shown(source)[3]).toBe(link)
      await waitFor(() => expect(toast).toHaveBeenCalledOnce())
      expect(shown(other)).toEqual(['already there'])
    })

    it('keeps what another device wrote in the block meanwhile', async () => {
      await rewrite('three', 'three\nbelow')
      made.mockImplementationOnce(async () => {
        dispatch('edit_block', {
          blockId: idOf('three\nbelow'),
          toText: 'three\nbelow, from the phone',
          baseText: null,
        })
        return OTHER
      })
      await turn('three\nbelow')
      expect(shown(source)[3]).toBe(`${link}\nbelow, from the phone`)
    })

    it('leaves the typing saved just before it out of its undo', async () => {
      await source.getState().edit(idOf('two'), 'two, edited')
      await turn('two, edited')
      await performPageUndo(SOURCE)
      expect(shown(source)).toEqual(['one', 'two, edited', '  under two', 'three', 'four'])
    })

    it('does nothing before a space is chosen', async () => {
      useSpaceStore.setState({ currentSpaceId: null })
      await turn('two')
      expect(made).not.toHaveBeenCalled()
      expect(toast.error).not.toHaveBeenCalled()
    })

    it('makes no page of a block deleted meanwhile', async () => {
      await turnIntoPage(source, 'GONE', made, [])
      expect(made).not.toHaveBeenCalled()
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(t('turnIntoPage.noTitle'))
    })

    it.each([
      '',
      '```\ncode\n```',
      '| a | b |\n| --- | --- |\n| 1 | 2 |',
      '---',
      '{{query tag:x}}',
      '$$\nE = mc^2\n$$',
      '$$E = mc^2$$',
      '> ![pic](https://example.com/p.png)',
      `- [[${OTHER}]]`,
      `[[${OTHER}]] ((${OTHER})) #[${OTHER}]`,
    ])('makes no page of %j', async (content) => {
      await rewrite('three', content)
      await turn(content)
      expect(made).not.toHaveBeenCalled()
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(t('turnIntoPage.noTitle'))
      expect(shown(source)[3]).toBe(content)
    })

    it('takes what a folded heading hides beside it', async () => {
      await turnIntoPage(source, idOf('two'), made, [idOf('three')])
      expect(shown(source)).toEqual(['one', link, 'four'])
      await waitFor(() => expect(shown(other)).toEqual(['already there', 'under two', 'three']))
    })

    it.each([
      '$$E$$ is energy',
      'Open {{query tag:x}}',
      'See ![pic](https://example.com/p.png)',
      `Ask [[${OTHER}]]`,
    ])('takes a line that has words beside something else: %j', async (content) => {
      await rewrite('three', content)
      await turn(content)
      expect(made).toHaveBeenCalledOnce()
    })

    it('leaves a line with the name of the page it is on', async () => {
      made.mockResolvedValueOnce(SOURCE)
      await turn('two')
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        t('turnIntoPage.isThisPage', { title: 'two' }),
      )
      expect(shown(source)).toEqual(BEFORE)
    })

    it('says why the name is refused, as one that is an alias of a page is', async () => {
      const refusal = { kind: 'validation', message: 'taken', code: 'DuplicatePageTitle' }
      made.mockRejectedValueOnce(refusal)
      await source.getState().edit(idOf('one'), 'one, edited')
      await performPageUndo(SOURCE)
      await turn('two')
      expect(toast.error).not.toHaveBeenCalledWith(t('slash.turnIntoFailed'))
      expect(toast.error).toHaveBeenCalledTimes(1)
      expect(shown(source)).toEqual(BEFORE)
      // Nothing was written, so what was undone before can still be redone.
      expect(await performPageRedo(SOURCE)).toBe(true)
      expect(shown(source)[0]).toBe('one, edited')
    })

    it('can be undone as far as it came when the link is refused', async () => {
      const error = vi.spyOn(logger, 'error')
      const failure = { kind: 'database', message: 'disk I/O error' }
      answer({ edit_block: () => Promise.reject(failure) })
      const blockId = idOf('two')
      await turn('two')
      expect(error).toHaveBeenCalledExactlyOnceWith(
        'move-to-page',
        'Failed to turn a block into a page',
        { blockId },
        expect.objectContaining(failure),
      )
      error.mockRestore()
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(t('slash.turnIntoFailed'))
      expect(shown(source)).toEqual(['one', 'two', 'three', 'four'])
      answer()
      expect(await performPageUndo(SOURCE)).toBe(true)
      expect(shown(source)).toEqual(BEFORE)
    })
  })
})
