/**
 * BlockTree × zoom × DnD wiring.
 *
 * `useBlockZoom.zoomedVisible` rebases `depth` to 0 at the zoomed block's
 * children but keeps real `parent_id`s. `getProjection` resolves any depth-0
 * drop to the root it is given, so BlockTree MUST pass the zoomed block id
 * (not the page root) as the DnD drop root while a zoom is active — otherwise
 * every in-place reorder inside the zoom looks like a reparent to the page
 * root and the block is ejected out of the zoomed subtree.
 *
 * The drop-math itself is covered by `src/lib/__tests__/dnd-pipeline.test.ts`
 * ("zoomed view"); this file pins the wiring: the `rootParentId` that
 * BlockTree hands to `useBlockDnD` is `zoomedBlockId ?? rootParentId`.
 */

import { invoke } from '@tauri-apps/api/core'
import { render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { t } from '@/lib/i18n'
import { notify } from '@/lib/notify'
import type { FlatBlock } from '@/lib/tree-utils'
import { createPageBlockStore, PageBlockContext, type PageBlockState } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { undoHolds } from '@/stores/undo-holds'

// ── Capture useBlockDnD params (stable return identities — BlockTree's
// effects list them as deps, fresh fns each render would loop) ────────────
interface DnDParams {
  rootParentId: string | null
  collapsedVisible: FlatBlock[]
  moveToDay: (ids: string[], day: string) => void
}
let capturedDnDParams: DnDParams | undefined

const stableDnDReturn = {
  activeId: null,
  overId: null,
  projected: null,
  liftedTasks: [],
  visibleItems: [] as FlatBlock[],
  sensors: [],
  handleDragStart: vi.fn(),
  handleDragMove: vi.fn(),
  handleDragOver: vi.fn(),
  handleDragEnd: vi.fn(),
  handleDragCancel: vi.fn(),
}

vi.mock('@/components/block-tree/use-block-dnd', () => ({
  useBlockDnD: (params: DnDParams) => {
    capturedDnDParams = params
    return { ...stableDnDReturn, visibleItems: params.collapsedVisible }
  },
}))

// ── Controllable zoom state (stable callbacks for the same reason) ────────
let mockZoomedBlockId: string | null = null

const stableZoomIn = vi.fn()
const stableZoomOut = vi.fn()
const stableZoomToRoot = vi.fn()

vi.mock('@/components/block-tree/use-block-zoom', () => ({
  useBlockZoom: (_blocks: FlatBlock[], collapseVisible: FlatBlock[]) => ({
    zoomedBlockId: mockZoomedBlockId,
    zoomIn: stableZoomIn,
    zoomOut: stableZoomOut,
    zoomToRoot: stableZoomToRoot,
    breadcrumbs: [],
    zoomedVisible: collapseVisible,
    // The real hook derives Ctrl/Cmd+A's scope; mirror it so the
    // stubbed zoom does not hand BlockTree an undefined select-all list.
    selectAllIds: collapseVisible.map((b) => b.id),
  }),
}))

// ── Editor + dnd-kit stubs (same shape as BlockTree.test.tsx) ─────────────
vi.mock('@/editor/use-roving-editor', () => ({
  useRovingEditor: () => ({
    editor: null,
    mount: vi.fn(),
    unmount: vi.fn(() => null),
    activeBlockId: null,
  }),
}))

vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DragOverlay: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  closestCenter: vi.fn(),
  KeyboardCode: {},
  KeyboardSensor: vi.fn(),
  PointerSensor: vi.fn(),
  useSensor: vi.fn(),
  useSensors: vi.fn(() => []),
  MeasuringStrategy: { Always: 'always' },
  useDroppable: vi.fn(() => ({ setNodeRef: vi.fn() })),
}))

vi.mock('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  sortableKeyboardCoordinates: vi.fn(),
  verticalListSortingStrategy: vi.fn(),
}))

vi.mock('@/components/editor/SortableBlock', () => ({
  SortableBlock: ({ blockId }: { blockId: string }) => <div data-testid={`row-${blockId}`} />,
  INDENT_WIDTH: 24,
}))

import { emptyPage } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { BlockTree } from '@/components/editor/BlockTree'

const mockedInvoke = vi.mocked(invoke)

let pageStore: StoreApi<PageBlockState>

function renderBlockTree() {
  return render(
    <PageBlockContext.Provider value={pageStore}>
      <BlockTree autoCreateFirstBlock={false} />
    </PageBlockContext.Provider>,
  )
}

/** `read` answers for the day a line is dropped on. */
function onDayRead(read: () => Promise<never>): void {
  mockedInvoke.mockImplementation(mockInvokeCommands({ get_journal_page_by_date: read }))
}

beforeEach(() => {
  capturedDnDParams = undefined
  mockZoomedBlockId = null
  mockedInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'load_page_subtree') throw new Error('test: load suppressed')
    if (cmd === 'list_all_pages_in_space') return []
    return emptyPage
  })
  pageStore = createPageBlockStore('PAGE_1')
  pageStore.setState({ blocks: [], loading: false })
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
})

describe('BlockTree zoom × DnD drop-root wiring (#712)', () => {
  it('passes the page rootParentId as the drop root when not zoomed', () => {
    renderBlockTree()
    expect(capturedDnDParams).toBeDefined()
    expect(capturedDnDParams?.rootParentId).toBe('PAGE_1')
  })

  it('passes the ZOOMED block id as the drop root when a zoom is active', () => {
    mockZoomedBlockId = 'ZOOMED_BLOCK'
    renderBlockTree()
    expect(capturedDnDParams).toBeDefined()
    // Pre-#712 this was the page root ('PAGE_1'), which made getProjection
    // resolve every depth-0 drop inside the zoom to the page root → ejection.
    expect(capturedDnDParams?.rootParentId).toBe('ZOOMED_BLOCK')
  })

  it('says so when a line dropped on another day could not be moved', async () => {
    const said = vi.spyOn(notify, 'error')
    renderBlockTree()
    onDayRead(() => Promise.reject(new Error('the day could not be read')))
    capturedDnDParams?.moveToDay(['LINE'], '2026-09-24')
    await waitFor(() => expect(said).toHaveBeenCalledWith(t('error.moveBlockFailed')))
    said.mockRestore()
  })

  it('holds Ctrl+Z from the drop on another day until the line is there', async () => {
    renderBlockTree()
    let fail = (_why: Error): void => {}
    onDayRead(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject
        }),
    )
    capturedDnDParams?.moveToDay(['LINE'], '2026-09-24')
    expect(undoHolds('PAGE_1')).toHaveLength(1)
    fail(new Error('over'))
    await waitFor(() => expect(undoHolds('PAGE_1')).toHaveLength(0))
  })

  // No axe assertion here — this suite stubs SortableBlock to empty
  // <div>s, so an axe audit of the rendered container would be tautological
  // (it never sees the real row markup). Row a11y is covered by a real-row
  // audit in BlockTree.a11y.test.tsx (real SortableBlock + EditableBlock).
})
