import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { useBlockDialogs } from '@/components/editor/useBlockDialogs'
import { createPageBlockStore } from '@/stores/page-blocks'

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
