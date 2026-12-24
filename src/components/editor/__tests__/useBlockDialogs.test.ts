import { invoke } from '@tauri-apps/api/core'
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { answerInvokeFromMock } from '@/__tests__/helpers/invoke'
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

it('keeps what another device wrote in the block while its query was edited', async () => {
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  await answerInvokeFromMock(vi.mocked(invoke))
  const blockId = SEED_IDS.BLOCK_GS_1
  dispatch('edit_block', { blockId, toText: '{{query state:TODO}}' })
  const pageStore = createPageBlockStore(SEED_IDS.PAGE_GETTING_STARTED)
  await pageStore.getState().load()
  dispatch('edit_block', { blockId, toText: '{{query state:TODO table:true}}' })

  expect(await writeBuiltQuery(pageStore, blockId, 'state:DONE', vi.fn())).toBe(true)

  expect(dispatch('get_block', { blockId })).toEqual(
    expect.objectContaining({ content: '{{query state:DONE table:true}}' }),
  )
})
