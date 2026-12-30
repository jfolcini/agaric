/**
 * The context menu's Delete takes the swipe delete's toast with *Undo*: one rule
 * for every explicit delete of a block.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { stubInvoke } from '@/__tests__/helpers/invoke'
import { TestBlockActionsOverride } from '@/components/__tests__/_test-utils/TestBlockActionsOverride'
import type { BlockActions } from '@/components/block-tree/use-block-actions'
import { SortableBlock } from '@/components/editor/SortableBlock'
import { PageBlockStoreProvider } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

vi.mock('@dnd-kit/sortable', () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}))

vi.mock('@/components/editor/EditableBlock', () => ({
  EditableBlock: (props: { blockId: string }) => <div>{props.blockId}</div>,
}))

/** The action bag SortableBlock hands its context menu. */
const menuActions = vi.hoisted(() => ({ current: null as BlockActions | null }))

vi.mock('@/components/editor/BlockContextMenu', () => ({
  BlockContextMenu: ({ actions }: { actions: BlockActions }) => {
    menuActions.current = actions
    return <div role="menu" aria-label="Block actions" />
  },
}))

function rovingEditor() {
  return {
    editor: null,
    mount: vi.fn(),
    updateListMarker: vi.fn(),
    unmount: vi.fn(() => null),
    activeBlockId: null,
    getMarkdown: vi.fn(() => null),
    splitAtCaret: vi.fn(() => null),
    originalMarkdown: '',
    setOnUpdate: vi.fn(),
    markCommitted: vi.fn(),
    storedMarkdown: '',
    readAsTyped: vi.fn(),
    mountCount: 0,
  }
}

const mockedToast = vi.mocked(toast)
const { takeBack: realTakeBack } = useUndoStore.getState()
const REFS = [{ device_id: 'dev', seq: 7 }]
const deletes = () => vi.fn().mockResolvedValue(REFS)

/** Render one row in page PAGE_1, open its context menu and run the menu's Delete. */
async function deleteFromMenu(
  onDelete: BlockActions['onDelete'],
  content = 'Buy milk\nand bread',
): Promise<HTMLElement> {
  const { container } = render(
    <PageBlockStoreProvider pageId="PAGE_1">
      <TestBlockActionsOverride actions={{ onDelete }}>
        <SortableBlock
          blockId="BLOCK_A"
          content={content}
          isFocused={false}
          rovingEditor={rovingEditor()}
        />
      </TestBlockActionsOverride>
    </PageBlockStoreProvider>,
  )
  fireEvent.contextMenu(screen.getByTestId('sortable-block'), { clientX: 10, clientY: 10 })
  expect(screen.getByRole('menu', { name: 'Block actions' })).toBeInTheDocument()
  await act(async () => {
    await menuActions.current?.onDelete?.('BLOCK_A')
  })
  return container
}

/** The Undo action of the toast the delete raised, saying `said`. */
function undoAction(said: string): () => void {
  expect(mockedToast).toHaveBeenCalledOnce()
  const [message, opts]: unknown[] = mockedToast.mock.calls[0] ?? []
  expect(message).toBe(said)
  return (opts as { action: { onClick: () => void } }).action.onClick
}

beforeEach(() => {
  vi.clearAllMocks()
  // What an undo reads again.
  stubInvoke(vi.mocked(invoke), {
    load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
    batch_resolve: () => [],
    list_all_tags_in_space: () => [],
    list_all_pages_in_space: () => [],
    list_spaces: () => [],
  })
  menuActions.current = null
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
})

afterEach(() => {
  useUndoStore.setState({ takeBack: realTakeBack, pages: new Map() })
})

describe('SortableBlock context-menu Delete (#6547)', () => {
  it('deletes the block and offers an Undo that takes back that delete alone', async () => {
    const onDelete = deletes()
    const takeBack = vi.fn().mockResolvedValue(undefined)
    useUndoStore.setState({ takeBack })

    await deleteFromMenu(onDelete)

    expect(onDelete).toHaveBeenCalledExactlyOnceWith('BLOCK_A')
    await act(async () => {
      undoAction('Deleted “Buy milk”')()
    })
    expect(takeBack).toHaveBeenCalledExactlyOnceWith(REFS)
  })

  it('names nothing for a block without text', async () => {
    await deleteFromMenu(deletes(), '')
    expect(undoAction('Block deleted')).toBeTypeOf('function')
  })

  it('reports a failed Undo instead of dropping it', async () => {
    useUndoStore.setState({ takeBack: vi.fn().mockRejectedValue(new Error('refused')) })

    await deleteFromMenu(deletes())
    await act(async () => {
      undoAction('Deleted “Buy milk”')()
    })

    await waitFor(() => {
      expect(mockedToast.error).toHaveBeenCalledWith('Undo failed')
    })
  })

  it('has no a11y violations with the menu open', async () => {
    const container = await deleteFromMenu(deletes())
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})
