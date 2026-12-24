/**
 * The attached tags of a page's blocks: one read for the page, a chip for each
 * tag the block's text does not show, and what the chip does.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { answerInvokeFromMock, holdInvoke, refuseInvoke } from '@/__tests__/helpers/invoke'
import { toast } from '@/__tests__/mocks/sonner'
import { BlockMetadataRow } from '@/components/editor/BlockInlineControls'
import { tagBlocks } from '@/hooks/block-value-write'
import { BlockTagsContext, useBlockTagChips, usePageBlockTags } from '@/hooks/usePageBlockTags'
import type { BlockRow } from '@/lib/bindings'
import { recordGraphStructureChange } from '@/lib/graph-structure-events'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { useBlockStore } from '@/stores/blocks'
import {
  PageBlockStoreProvider,
  usePageBlockStore,
  usePageBlockStoreApi,
} from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'

const PAGE = SEED_IDS.PAGE_GETTING_STARTED
const [ONE, TWO] = [SEED_IDS.BLOCK_GS_1, SEED_IDS.BLOCK_GS_2]
const { TAG_WORK: WORK, TAG_PERSONAL: PERSONAL } = SEED_IDS

const BOTH = [ONE, TWO]

const noop = () => {}

function Row({ id, readOnly }: { id: string; readOnly: boolean }) {
  const content = usePageBlockStore((s) => s.blocksById.get(id)?.content ?? '')
  return (
    <section aria-label={id}>
      <BlockMetadataRow
        blockId={id}
        tagIds={useBlockTagChips(id, content)}
        filteredProperties={[]}
        attachmentCount={0}
        showAttachments={false}
        onToggleAttachments={noop}
        onEditProp={noop}
        onEditKey={noop}
        readOnly={readOnly}
      />
    </section>
  )
}

function Rows({ readOnly, ids = BOTH }: { readOnly: boolean; ids?: string[] }) {
  const store = usePageBlockStoreApi()
  useEffect(() => void store.getState().load(), [store])
  const blockTags = usePageBlockTags()
  return (
    <BlockTagsContext.Provider value={blockTags}>
      {ids.map((id) => (
        <Row key={id} id={id} readOnly={readOnly} />
      ))}
    </BlockTagsContext.Provider>
  )
}

function renderPage(readOnly = false) {
  return render(
    <PageBlockStoreProvider pageId={PAGE}>
      <Rows readOnly={readOnly} />
    </PageBlockStoreProvider>,
  )
}

const chipsOf = (id: string) =>
  [...screen.getByRole('region', { name: id }).querySelectorAll('[data-variant="tag"]')].map(
    (chip) => chip.textContent,
  )
const tagsOf = (blockId: string) => dispatch('list_tags_for_block', { blockId }) as string[]
const attach = (blockId: string, tagId: string) => dispatch('add_tag', { blockId, tagId })
const reads = () =>
  vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'list_block_tags_in_page')

beforeEach(async () => {
  vi.clearAllMocks()
  queryClient.clear()
  useUndoStore.setState({ pages: new Map() })
  useBlockStore.setState({ selectionFocusId: null })
  await answerInvokeFromMock(vi.mocked(invoke))
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  await useResolveStore.getState().preload(SEED_IDS.SPACE_PERSONAL, true)
})

describe('the tags attached to a page’s blocks', () => {
  it('come in one read for the page and show on their own rows', async () => {
    attach(ONE, WORK)
    attach(TWO, WORK)
    attach(TWO, PERSONAL)
    renderPage()

    await waitFor(() => expect(chipsOf(ONE)).toEqual(['work']))
    expect(chipsOf(TWO).toSorted()).toEqual(['personal', 'work'])
    expect(reads()).toEqual([['list_block_tags_in_page', { pageId: PAGE }]])
  })

  it('leave out a tag the text shows and a tag the block inherits', async () => {
    attach(PAGE, PERSONAL)
    attach(ONE, WORK)
    attach(ONE, PERSONAL)
    dispatch('edit_block', { blockId: ONE, toText: `about #[${WORK}]` })
    renderPage()

    await waitFor(() => expect(chipsOf(ONE)).toEqual(['personal']))
    expect(chipsOf(TWO)).toEqual([])
  })

  it('follow a tag added and one renamed', async () => {
    renderPage()
    await act(() =>
      tagBlocks([dispatch('get_block', { blockId: TWO }) as BlockRow], {
        tag_id: WORK,
        name: 'work',
      }),
    )
    await waitFor(() => expect(chipsOf(TWO)).toEqual(['work']))

    act(() => useResolveStore.getState().set(WORK, 'job', false))
    expect(chipsOf(TWO)).toEqual(['job'])
  })

  it('follow a change that no store wrote, as a sync brings one, and stay meanwhile', async () => {
    attach(ONE, WORK)
    renderPage()
    await waitFor(() => expect(chipsOf(ONE)).toEqual(['work']))

    attach(ONE, PERSONAL)
    const { held } = holdInvoke(vi.mocked(invoke), (cmd) => cmd === 'list_block_tags_in_page')
    act(() => recordGraphStructureChange())
    await waitFor(() => expect(held).toHaveLength(1))
    expect(chipsOf(ONE)).toEqual(['work'])
    await act(async () => held[0]?.())
    await waitFor(() => expect(chipsOf(ONE).toSorted()).toEqual(['personal', 'work']))
  })

  it('follow a tag deleted while the page is open and not loaded again', async () => {
    attach(ONE, WORK)
    renderPage()
    await waitFor(() => expect(chipsOf(ONE)).toEqual(['work']))

    dispatch('delete_block', { blockId: WORK })
    act(() => recordGraphStructureChange())
    await waitFor(() => expect(chipsOf(ONE)).toEqual([]))
  })

  it('show the start of the id of a tag the app does not know yet', async () => {
    attach(ONE, WORK)
    useResolveStore.setState({ cache: new Map() })
    renderPage()
    await waitFor(() => expect(chipsOf(ONE)).toEqual([`${WORK.slice(0, 8)}...`]))
  })

  it('are read again when the page is opened again', async () => {
    const { unmount } = renderPage()
    await waitFor(() => expect(reads()).toHaveLength(1))
    unmount()

    attach(ONE, WORK)
    recordGraphStructureChange()
    renderPage()
    await waitFor(() => expect(chipsOf(ONE)).toEqual(['work']))
  })

  it('are each page’s own where two are on screen, as in Week', async () => {
    attach(ONE, WORK)
    attach(SEED_IDS.BLOCK_QN_1, PERSONAL)
    render(
      <>
        <PageBlockStoreProvider pageId={PAGE}>
          <Rows readOnly={false} />
        </PageBlockStoreProvider>
        <PageBlockStoreProvider pageId={SEED_IDS.PAGE_QUICK_NOTES}>
          <Rows readOnly={false} ids={[SEED_IDS.BLOCK_QN_1]} />
        </PageBlockStoreProvider>
      </>,
    )
    await waitFor(() => expect(chipsOf(ONE)).toEqual(['work']))
    await waitFor(() => expect(chipsOf(SEED_IDS.BLOCK_QN_1)).toEqual(['personal']))
  })

  it('show none, with a warning, when the read fails', async () => {
    attach(ONE, WORK)
    const warn = vi.spyOn(logger, 'warn')
    refuseInvoke(vi.mocked(invoke), ['list_block_tags_in_page'])
    renderPage()
    await waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        'usePageBlockTags',
        expect.any(String),
        { pageId: PAGE },
        expect.anything(),
      ),
    )
    expect(chipsOf(ONE)).toEqual([])
  })
})

describe('a tag chip on a block’s row', () => {
  it('opens its tag', async () => {
    const navigateToPage = vi.fn()
    useTabsStore.setState({ navigateToPage })
    attach(ONE, WORK)
    const { container } = renderPage()

    await userEvent.click(await screen.findByRole('button', { name: 'work' }))
    expect(navigateToPage).toHaveBeenCalledExactlyOnceWith(WORK, 'work')
    expect(tagsOf(ONE)).toEqual([WORK])
    expect(await axe(container)).toHaveNoViolations()
  })

  it.each(['{Enter}', '{Delete}', '{Backspace}'])(
    '%s on its × takes the tag off this block alone, and Undo puts it back',
    async (key) => {
      attach(ONE, WORK)
      attach(TWO, WORK)
      renderPage()
      const remove = t('pageHeader.removeTag', { name: 'work' })
      const [first] = await screen.findAllByRole('button', { name: remove })
      first?.focus()
      await userEvent.keyboard(key)

      await waitFor(() => expect(chipsOf(ONE)).toEqual([]))
      expect([tagsOf(ONE), tagsOf(TWO)]).toEqual([[], [WORK]])
      expect(vi.mocked(toast)).toHaveBeenCalledExactlyOnceWith(
        t('blockContext.untagged', { tag: 'work' }),
        expect.anything(),
      )
      expect([...useUndoStore.getState().pages.keys()]).toEqual([PAGE])

      const [, options] = vi.mocked(toast).mock.calls[0] as unknown as [
        string,
        { action: { onClick: () => void } },
      ]
      act(() => options.action.onClick())
      await waitFor(() => expect(chipsOf(ONE)).toEqual(['work']))
      expect(tagsOf(ONE)).toEqual([WORK])
    },
  )

  it('hands the focus to the next chip, and the last one to the block’s row', async () => {
    attach(ONE, WORK)
    attach(ONE, PERSONAL)
    renderPage()
    await waitFor(() => expect(chipsOf(ONE)).toHaveLength(2))
    const [first = '', second = ''] = chipsOf(ONE)
    const remove = (name: string) =>
      screen.getByRole('button', { name: t('pageHeader.removeTag', { name }) })
    remove(first).focus()

    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(chipsOf(ONE)).toEqual([second]))
    expect(remove(second)).toHaveFocus()
    expect(useBlockStore.getState().selectionFocusId).toBeNull()

    await userEvent.keyboard('{Delete}')
    await waitFor(() => expect(chipsOf(ONE)).toEqual([]))
    expect(useBlockStore.getState().selectionFocusId).toBe(ONE)
  })

  it('leaves the cursor alone when the page closes with the focus on its ×', async () => {
    attach(ONE, WORK)
    const { unmount } = renderPage()
    const name = t('pageHeader.removeTag', { name: 'work' })
    ;(await screen.findByRole('button', { name })).focus()
    unmount()
    expect(useBlockStore.getState().selectionFocusId).toBeNull()
  })

  it('stays, with a toast, when the write is refused', async () => {
    attach(ONE, WORK)
    renderPage()
    refuseInvoke(vi.mocked(invoke), ['remove_tag'])
    await userEvent.click(
      await screen.findByRole('button', { name: t('pageHeader.removeTag', { name: 'work' }) }),
    )
    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledExactlyOnceWith(t('blockContext.untagFailed')),
    )
    expect(chipsOf(ONE)).toEqual(['work'])
  })

  it('leaves the cursor alone when the page closes after a refused removal', async () => {
    attach(ONE, WORK)
    const { unmount } = renderPage()
    refuseInvoke(vi.mocked(invoke), ['remove_tag'])
    const name = t('pageHeader.removeTag', { name: 'work' })
    ;(await screen.findByRole('button', { name })).focus()
    await userEvent.keyboard('{Delete}')
    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledOnce())
    expect(screen.getByRole('button', { name })).toHaveFocus()
    unmount()
    expect(useBlockStore.getState().selectionFocusId).toBeNull()
  })

  it('only opens its tag in an embedded row, and does not click the row', async () => {
    const navigateToPage = vi.fn()
    useTabsStore.setState({ navigateToPage })
    attach(ONE, WORK)
    const clickedRow = vi.fn()
    document.body.addEventListener('click', clickedRow, { once: true })
    const { container } = renderPage(true)

    await userEvent.click(await screen.findByRole('button', { name: 'work' }))
    expect(clickedRow).not.toHaveBeenCalled()
    document.body.removeEventListener('click', clickedRow)
    expect(navigateToPage).toHaveBeenCalledExactlyOnceWith(WORK, 'work')
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(await axe(container)).toHaveNoViolations()
  })

  it.each([false, true])(
    'takes its tag’s colour and the row’s size (embedded: %s)',
    async (embedded) => {
      attach(ONE, WORK)
      renderPage(embedded)
      await waitFor(() => expect(chipsOf(ONE)).toEqual(['work']))
      const chip = () =>
        screen.getByRole('region', { name: ONE }).querySelector<HTMLElement>('[data-variant="tag"]')
      expect(chip()).toHaveClass('h-(--block-chip-height)', 'text-block-chip')
      const plain = chip()?.getAttribute('style')

      act(() => useResolveStore.setState({ tagColors: { [WORK]: 'red' } }))
      const red = chip()?.getAttribute('style')
      act(() => useResolveStore.setState({ tagColors: { [WORK]: 'blue' } }))
      expect(new Set([plain, red, chip()?.getAttribute('style')]).size).toBe(3)
    },
  )

  it('keeps the caret in the block being edited when it or its × is pressed', async () => {
    attach(ONE, WORK)
    renderPage()
    const name = t('pageHeader.removeTag', { name: 'work' })
    for (const button of [
      await screen.findByRole('button', { name: 'work' }),
      screen.getByRole('button', { name }),
    ])
      expect(fireEvent.mouseDown(button)).toBe(false)
  })
})
