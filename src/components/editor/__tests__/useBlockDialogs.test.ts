import { invoke } from '@tauri-apps/api/core'
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { answerInvokeFromMock, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { useBlockDialogs, writeBuiltQuery } from '@/components/editor/useBlockDialogs'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { createPageBlockStore } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

const renderDialogs = () =>
  renderHook(() =>
    useBlockDialogs({
      focusedBlockId: 'A',
      pageStore: createPageBlockStore('PAGE'),
      load: vi.fn(),
      preserveEmptyBlockIds: { current: new Set() },
      unfoldHeading: vi.fn(),
    }),
  ).result

it('opens the properties of a block on the field asked for, and on none the next time', () => {
  const dialogs = renderDialogs()
  act(() => dialogs.current.handleShowProperties('A', 'location'))
  expect([dialogs.current.propertyDrawerBlockId, dialogs.current.propertyDrawerKey]).toEqual([
    'A',
    'location',
  ])
  act(() => dialogs.current.handleShowProperties('B'))
  expect([dialogs.current.propertyDrawerBlockId, dialogs.current.propertyDrawerKey]).toEqual([
    'B',
    undefined,
  ])
})

it('asks where to move every block it is given', () => {
  const dialogs = renderDialogs()
  expect(dialogs.current.movingIds).toBeNull()
  act(() => dialogs.current.openMoveToPage(['A', 'B']))
  expect(dialogs.current.movingIds).toEqual(['A', 'B'])
})

const blockId = SEED_IDS.BLOCK_GS_1

/** The store of the page `blockId` is on, the block holding `content`. */
async function pageHolding(content: string) {
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  await answerInvokeFromMock(vi.mocked(invoke))
  dispatch('edit_block', { blockId, toText: content })
  const pageStore = createPageBlockStore(SEED_IDS.PAGE_GETTING_STARTED)
  await pageStore.getState().load()
  return pageStore
}

it('keeps what another device wrote in the block while its query was edited', async () => {
  const pageStore = await pageHolding('{{query state:TODO}}')
  dispatch('edit_block', { blockId, toText: '{{query state:TODO table:true}}' })

  expect(await writeBuiltQuery(pageStore, blockId, 'state:DONE', vi.fn())).toBe(true)

  expect(dispatch('get_block', { blockId })).toEqual(
    expect.objectContaining({ content: '{{query state:DONE table:true}}' }),
  )
})

it('puts the query below a block that holds text', async () => {
  const pageStore = await pageHolding('some text')

  expect(await writeBuiltQuery(pageStore, blockId, 'state:DONE', vi.fn())).toBe(true)

  await pageStore.getState().load()
  const { blocks } = pageStore.getState()
  const at = blocks.findIndex((b) => b.id === blockId)
  expect(blocks.slice(at, at + 2).map((b) => b.content)).toEqual([
    'some text',
    '{{query state:DONE}}',
  ])
})

it('shows the old query again when the write fails', async () => {
  const pageStore = await pageHolding('{{query state:TODO}}')
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands({
      edit_block: () => {
        throw new Error('disk full')
      },
    }),
  )

  expect(await writeBuiltQuery(pageStore, blockId, 'state:DONE', vi.fn())).toBe(false)

  expect(pageStore.getState().blocksById.get(blockId)?.content).toBe('{{query state:TODO}}')
})

it('fails for a block deleted while its query was built', async () => {
  const pageStore = await pageHolding('')
  dispatch('delete_block', { blockId })
  await pageStore.getState().load()

  expect(await writeBuiltQuery(pageStore, blockId, 'state:DONE', vi.fn())).toBe(false)
})
