/**
 * Tests for PageEditor component.
 *
 * Validates:
 *  - Renders PageHeader with correct props
 *  - Renders BlockTree with correct parentId
 *  - Add block button creates a new block, or focuses an unfocused blank tail
 *  - a11y compliance
 *  - Reloads blocks when pageId prop changes
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Ref } from 'react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { uncaughtErrors } from '@/__tests__/helpers/uncaught-errors'
import type { HeldZoom } from '@/components/block-tree/use-block-zoom'

// ── Mock BlockTree ──────────────────────────────────────────────────
// BlockTree is heavy (DnD, TipTap, viewport observer). Mock it to a
// simple div that exposes the parentId prop for verification.
//
// Also captures `onRevealSettled` so tests can call it directly to
// simulate BlockTree's real reveal effect reporting its outcome, instead of
// simulating the OLD frame-polling mechanism PageEditor no longer has.
let capturedParentId: string | undefined
let capturedAutoCreateFirstBlock: boolean | undefined
let capturedOnRevealSettled: ((blockId: string, found: boolean) => void) | undefined
// Also captures the re-arm token, so a test can prove
// PageEditor asks BlockTree for a fresh report rather than depending on
// `setFocused` having changed something.
let capturedRevealNonce: number | undefined
// The zoom PageEditor keeps on the tab and hands BlockTree; the same
// value retargets the linked-references panel.
let capturedHeldZoom: HeldZoom | undefined
let capturedZoomOnMount: string | null | undefined
vi.mock('@/components/editor/BlockTree', () => ({
  BlockTree: (props: {
    parentId?: string
    autoCreateFirstBlock?: boolean
    onRevealSettled?: (blockId: string, found: boolean) => void
    revealNonce?: number
    heldZoom?: HeldZoom
    zoomOnMount?: string | null
  }) => {
    capturedParentId = props.parentId
    capturedAutoCreateFirstBlock = props.autoCreateFirstBlock
    capturedOnRevealSettled = props.onRevealSettled
    capturedRevealNonce = props.revealNonce
    capturedHeldZoom = props.heldZoom
    capturedZoomOnMount = props.zoomOnMount
    return (
      <div
        data-testid="block-tree"
        data-parent-id={props.parentId ?? ''}
        data-auto-create={props.autoCreateFirstBlock ?? true}
        className="block-tree"
      />
    )
  },
}))

// ── Mock PageHeader ─────────────────────────────────────────────────
interface CapturedPageHeaderProps {
  pageId: string
  title: string
  isTagPage?: boolean
  onEditSource?: () => void
  kebabRef?: Ref<HTMLButtonElement>
  editMode?: 'blocks' | 'page'
  onEditModeChange?: (mode: 'blocks' | 'page') => void
  editModeBlocked?: string | null
  onWriteInText?: () => boolean | Promise<boolean>
}
let capturedPageHeaderProps: CapturedPageHeaderProps | null = null
vi.mock('@/components/pages/PageHeader', () => ({
  PageHeader: (props: CapturedPageHeaderProps) => {
    capturedPageHeaderProps = props
    return (
      <div data-testid="page-header" data-page-id={props.pageId} data-title={props.title}>
        <button type="button" ref={props.kebabRef}>
          Page actions
        </button>
      </div>
    )
  },
}))

// ── Mock PageSourceEditor ───────────────────────────────────
vi.mock('@/components/pages/PageSourceEditor', () => ({
  PageSourceEditor: (props: {
    pageId: string
    onClose: () => void
    onSwitchToPage: () => void
  }) => (
    <div data-testid="page-source-mode" data-page-id={props.pageId}>
      <button type="button" onClick={props.onSwitchToPage}>
        page mode
      </button>
      <button type="button" onClick={props.onClose}>
        close source
      </button>
    </div>
  ),
}))

// ── Mock page mode's slot: the editor itself is tested on its own ──
const pageModeFlush = vi.fn(() => Promise.resolve(true))
const pageModeWriteAtEnd = vi.fn()
const pageModeCursor = vi.fn((): { blockId: string; pos: number } | null => null)
vi.mock('@/editor/page-mode/PageModeSlot', async () => {
  const { useImperativeHandle } = await import('react')
  const { PAGE_MODE_BLOCK_CAP } = await import('@/editor/page-mode/page-mode-fit')
  interface Handle {
    flush: () => Promise<boolean>
    cursor: () => { blockId: string; pos: number } | null
    writeAtEnd: () => void
  }
  interface Blocker {
    kind: 'overCap'
    count: number
  }
  return {
    loadPageMode: async () => {},
    PageModeSlot: (props: {
      pageId: string
      ready: boolean
      onBlocked: (blocker: Blocker) => void
      editorRef: Ref<Handle>
      onOpenReferences: (blockId: string) => void
      opening: { cursor: { blockId: string; pos: number } | null } | null
    }) => {
      useImperativeHandle<Handle | null, Handle | null>(
        props.editorRef,
        // No editor before the page is ready.
        () =>
          props.ready
            ? { flush: pageModeFlush, cursor: pageModeCursor, writeAtEnd: pageModeWriteAtEnd }
            : null,
        [props.ready],
      )
      return (
        <div
          data-testid="page-mode"
          data-page-id={props.pageId}
          data-ready={String(props.ready)}
          data-cursor={props.opening?.cursor?.blockId ?? ''}
        >
          <button
            type="button"
            onClick={() => props.onBlocked({ kind: 'overCap', count: PAGE_MODE_BLOCK_CAP + 1 })}
          >
            over the cap
          </button>
          <button type="button" onClick={() => props.onOpenReferences('BLOCK_9')}>
            references of a block
          </button>
        </div>
      )
    },
  }
})

// ── Mock panel components ───────────────────────────────────────────
let capturedLinkedRefsPageId: string | undefined
vi.mock('@/components/backlinks/LinkedReferences', () => ({
  LinkedReferences: (props: { targetId: string; onNavigateToPage?: unknown }) => {
    capturedLinkedRefsPageId = props.targetId
    return <div data-testid="linked-references" data-page-id={props.targetId} />
  },
}))

let capturedPagesTreeSectionProps: { pageId: string; pageTitle: string } | undefined
vi.mock('@/components/pages/PagesTreeSection', () => ({
  PagesTreeSection: (props: { pageId: string; pageTitle: string; onNavigateToPage?: unknown }) => {
    capturedPagesTreeSectionProps = { pageId: props.pageId, pageTitle: props.pageTitle }
    return (
      <div
        data-testid="pages-tree-section"
        data-page-id={props.pageId}
        data-page-title={props.pageTitle}
      />
    )
  },
}))

vi.mock('@/components/pages/TagPropertiesSection', () => ({
  TagPropertiesSection: () => <div data-testid="tag-properties" />,
}))

vi.mock('@/components/pages/TagNotesSection', () => ({
  TagNotesSection: (props: { tagId: string; tagName: string }) => (
    <div data-testid="tag-notes" data-tag-id={props.tagId} data-tag-name={props.tagName} />
  ),
}))

vi.mock('@/components/pages/TagPageLink', () => ({
  TagPageLink: (props: { pageTitle: string }) => (
    <div data-testid="tag-page-link" data-page-title={props.pageTitle} />
  ),
}))

vi.mock('@/components/pages/TaggedItemsSection', () => ({
  TaggedItemsSection: (props: { tagId: string }) => (
    <div data-testid="tagged-items" data-tag-id={props.tagId} />
  ),
}))

let capturedUnlinkedRefsProps: { pageId: string; pageTitle: string } | undefined
vi.mock('@/components/backlinks/UnlinkedReferences', () => ({
  UnlinkedReferences: (props: {
    pageId: string
    pageTitle: string
    onNavigateToPage?: unknown
  }) => {
    capturedUnlinkedRefsProps = { pageId: props.pageId, pageTitle: props.pageTitle }
    return (
      <div
        data-testid="unlinked-references"
        data-page-id={props.pageId}
        data-page-title={props.pageTitle}
      />
    )
  },
}))

vi.mock('@/components/pages/ReferencingSections', () => ({
  ReferencingSections: (props: { pageId: string }) => (
    <div data-testid="referencing-sections" data-page-id={props.pageId} />
  ),
}))

vi.mock('@/components/backlinks/OutgoingLinks', () => ({
  OutgoingLinks: (props: { pageId: string; pageTitle: string; onNavigateToPage?: unknown }) => (
    <div
      data-testid="outgoing-links"
      data-page-id={props.pageId}
      data-page-title={props.pageTitle}
    />
  ),
}))

let capturedDuePanelDate: string | undefined
let capturedDuePanelExcludePageId: string | undefined
vi.mock('@/components/agenda/DuePanel', () => ({
  DuePanel: (props: { date: string; onNavigateToPage?: unknown; excludePageId?: string }) => {
    capturedDuePanelDate = props.date
    capturedDuePanelExcludePageId = props.excludePageId
    return <div data-testid="due-panel" data-date={props.date} data-exclude={props.excludePageId} />
  },
}))

let capturedDonePanelDate: string | undefined
let capturedDonePanelExcludePageId: string | undefined
vi.mock('@/components/agenda/DonePanel', () => ({
  DonePanel: (props: { date: string; onNavigateToPage?: unknown; excludePageId?: string }) => {
    capturedDonePanelDate = props.date
    capturedDonePanelExcludePageId = props.excludePageId
    return (
      <div data-testid="done-panel" data-date={props.date} data-exclude={props.excludePageId} />
    )
  },
}))

// ── Mock PageMetadataBar ────────────────────────────────────────────
vi.mock('@/components/pages/PageMetadataBar', () => ({
  PageMetadataBar: (props: { blocks: unknown[]; pageId: string }) => (
    <div data-testid="page-metadata-bar" data-page-id={props.pageId} />
  ),
}))

// ── Mock lucide-react ───────────────────────────────────────────────
// Partial: #4551 pulled `RichContentRenderer` into PageEditor's import graph
// (the block-ref peek renders the target's content), and its callout config
// reads icons at module scope, so an exhaustive hand-written mock would have
// to track that file.
vi.mock('lucide-react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('lucide-react')>()),
  ArrowLeft: () => <svg data-testid="arrow-left-icon" />,
  Plus: () => <svg data-testid="plus-icon" />,
}))

import { toast } from 'sonner'

import { makeBlock, makeBlockRow, makePage, withOps } from '@/__tests__/fixtures'
import type { TypedInvokeHandlers } from '@/__tests__/helpers/invoke'
import { deferred, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { PageEditor } from '@/components/pages/PageEditor'
import { PAGE_MODE_BLOCK_CAP } from '@/editor/page-mode/page-mode-fit'
import { switchedTo } from '@/editor/page-mode/use-page-mode'
import { t } from '@/lib/i18n'
import { PREFERENCES, readPreference, removePreference, writePreference } from '@/lib/preferences'
import { useBlockStore } from '@/stores/blocks'
import { useNavigationStore } from '@/stores/navigation'
import { getPageStore } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'
import { useInPageFindStore } from '@/stores/useInPageFindStore'

const TEST_SPACE_ID = '01TESTSPACE0000000000000XX'

const mockedInvoke = vi.mocked(invoke)
const mockedToastError = vi.mocked(toast.error)

/**
 * `mockInvokeCommands` plus the reads every PageEditor mount issues: `get_block` and the
 * page's properties, where its canvas marker is.
 */
function stubInvoke(handlers: Readonly<TypedInvokeHandlers> = {}): void {
  mockedInvoke.mockImplementation(
    mockInvokeCommands({
      get_block: (args) => makePage({ id: args['blockId'] as string }),
      get_properties: () => [],
      ...handlers,
    }),
  )
}

/** The outline reveals no block until the page's canvas marker is read: wait for that. */
const markerRead = () => waitFor(() => expect(capturedAutoCreateFirstBlock).toBe(true))

beforeEach(() => {
  vi.clearAllMocks()
  capturedParentId = undefined
  capturedAutoCreateFirstBlock = undefined
  capturedOnRevealSettled = undefined
  capturedRevealNonce = undefined
  capturedHeldZoom = undefined
  capturedLinkedRefsPageId = undefined
  capturedPagesTreeSectionProps = undefined
  capturedUnlinkedRefsProps = undefined
  capturedPageHeaderProps = null
  capturedDuePanelDate = undefined
  capturedDonePanelDate = undefined
  capturedDuePanelExcludePageId = undefined
  capturedDonePanelExcludePageId = undefined
  // Reset the Zustand stores to a clean state before each test
  useBlockStore.setState({
    focusedBlockId: null,
    selectedBlockIds: [],
  })
  // Page-store slots self-clean when their provider unmounts; RTL's
  // afterEach `cleanup()` unmounts every rendered tree between tests, so no
  // explicit registry reset is needed.
  useUndoStore.setState({ pages: new Map() })
  useNavigationStore.setState({
    currentView: 'page-editor',
    selectedBlockId: null,
  })
  // Page-blocks `load()` early-returns without a space. Set before the tabs: a
  // change of space brings in that space's own.
  useSpaceStore.setState({ currentSpaceId: TEST_SPACE_ID })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [{ pageId: 'PAGE_1', title: 'My Page' }], label: 'My Page' }],
    activeTabIndex: 0,
  })
  stubInvoke()
})

describe('PageEditor', () => {
  it('passes correct props to PageHeader', () => {
    render(<PageEditor pageId="PAGE_1" title="My Test Page" />)

    expect(capturedPageHeaderProps).not.toBeNull()
    expect(capturedPageHeaderProps?.pageId).toBe('PAGE_1')
    expect(capturedPageHeaderProps?.title).toBe('My Test Page')
  })

  it('renders PageHeader component', () => {
    render(<PageEditor pageId="PAGE_1" title="My Test Page" />)

    const header = screen.getByTestId('page-header')
    expect(header).toBeInTheDocument()
    expect(header).toHaveAttribute('data-page-id', 'PAGE_1')
    expect(header).toHaveAttribute('data-title', 'My Test Page')
  })

  it('renders BlockTree with correct parentId', () => {
    render(<PageEditor pageId="PAGE_123" title="Test" />)

    const blockTree = screen.getByTestId('block-tree')
    expect(blockTree).toBeInTheDocument()
    expect(blockTree).toHaveAttribute('data-parent-id', 'PAGE_123')
    expect(capturedParentId).toBe('PAGE_123')
  })

  it('targets LinkedReferences at the page while nothing is zoomed', () => {
    render(<PageEditor pageId="PAGE_123" title="Test" />)

    const linkedRefs = screen.getByTestId('linked-references')
    expect(linkedRefs).toBeInTheDocument()
    expect(linkedRefs).toHaveAttribute('data-page-id', 'PAGE_123')
    expect(capturedLinkedRefsPageId).toBe('PAGE_123')
  })

  // The retarget, at the wiring layer the e2e spec exercises
  // end-to-end: the tree zooms through the held zoom, PageEditor points the
  // panel at the zoomed block, and zooming back out restores the page.
  /** The active tab showing `pageId`, as the page editor is opened on it. */
  function openTab(pageId: string): void {
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [{ pageId, title: pageId }], label: pageId }],
      activeTabIndex: 0,
    })
  }

  /** The page's loaded blocks, so a zoom into one of them takes effect. */
  function loadBlocks(pageId: string, ids: string[]): void {
    act(() => {
      getPageStore(pageId)?.setState({
        blocks: ids.map((id, position) => makeBlock({ id, parent_id: pageId, position })),
      })
    })
  }

  it('retargets LinkedReferences at the zoomed block and back', () => {
    openTab('PAGE_123')
    render(<PageEditor pageId="PAGE_123" title="Test" />)
    loadBlocks('PAGE_123', ['BLOCK_9'])
    expect(capturedLinkedRefsPageId).toBe('PAGE_123')

    act(() => {
      capturedHeldZoom?.setZoomedBlockId('BLOCK_9')
    })
    expect(capturedLinkedRefsPageId).toBe('BLOCK_9')
    expect(screen.getByTestId('linked-references')).toHaveAttribute('data-page-id', 'BLOCK_9')

    act(() => {
      capturedHeldZoom?.setZoomedBlockId(null)
    })
    expect(capturedLinkedRefsPageId).toBe('PAGE_123')
  })

  // The zoom lives on the tab's page entry, so it is history.
  it('keeps the zoom on the tab, and opens zoomed from it', () => {
    openTab('PAGE_123')
    render(<PageEditor pageId="PAGE_123" title="Test" />)
    loadBlocks('PAGE_123', ['BLOCK_9'])

    act(() => {
      capturedHeldZoom?.setZoomedBlockId('BLOCK_9')
    })
    expect(useTabsStore.getState().tabs[0]?.pageStack.at(-1)?.zoomedBlockId).toBe('BLOCK_9')
    expect(capturedHeldZoom?.zoomedBlockId).toBe('BLOCK_9')
  })

  // A tab can hold a zoom on a block deleted since (Forward to it, a reopened
  // tab, a restart): the page opens at its root, with nothing pointed at it.
  it('opens at the page root when the held zoom is on a block the page no longer has', () => {
    useTabsStore.setState({
      tabs: [
        {
          id: '0',
          pageStack: [{ pageId: 'PAGE_123', title: 'Test', zoomedBlockId: 'GONE' }],
          label: 'Test',
        },
      ],
      activeTabIndex: 0,
    })
    render(<PageEditor pageId="PAGE_123" title="Test" />)
    loadBlocks('PAGE_123', ['BLOCK_1'])

    expect(capturedHeldZoom?.zoomedBlockId).toBeNull()
    expect(capturedLinkedRefsPageId).toBe('PAGE_123')
  })

  // #4945 review note — navigating away WHILE zoomed. Nothing ordered the zoom
  // reset against the `pageId` change, so the panel could stay pointed at the
  // old page's block on the new page.
  it('retargets LinkedReferences at the new page when pageId changes while zoomed', () => {
    openTab('PAGE_A')
    const { rerender } = render(<PageEditor pageId="PAGE_A" title="Page A" />)
    loadBlocks('PAGE_A', ['BLOCK_9'])

    act(() => {
      capturedHeldZoom?.setZoomedBlockId('BLOCK_9')
    })
    expect(capturedLinkedRefsPageId).toBe('BLOCK_9')

    rerender(<PageEditor pageId="PAGE_B" title="Page B" />)

    expect(capturedLinkedRefsPageId).toBe('PAGE_B')
    expect(screen.getByTestId('linked-references')).toHaveAttribute('data-page-id', 'PAGE_B')
  })

  // A `key={pageId}` remount would also reset the zoom, but its unmount cleanup
  // runs in the passive flush AFTER the new page's ref has registered, and
  // last write wins: Ctrl+F on the new page would walk nothing.
  it('keeps the in-page-find container registered across a pageId change', () => {
    const { rerender } = render(<PageEditor pageId="PAGE_A" title="Page A" />)
    expect(useInPageFindStore.getState().container).not.toBeNull()

    rerender(<PageEditor pageId="PAGE_B" title="Page B" />)

    expect(useInPageFindStore.getState().container).not.toBeNull()
  })

  it('renders UnlinkedReferences with correct pageId and pageTitle', () => {
    render(<PageEditor pageId="PAGE_123" title="Test Title" />)

    const unlinkedRefs = screen.getByTestId('unlinked-references')
    expect(unlinkedRefs).toBeInTheDocument()
    expect(unlinkedRefs).toHaveAttribute('data-page-id', 'PAGE_123')
    expect(unlinkedRefs).toHaveAttribute('data-page-title', 'Test Title')
    expect(capturedUnlinkedRefsProps).toEqual({
      pageId: 'PAGE_123',
      pageTitle: 'Test Title',
    })
  })

  it('groups the references under a rule and a References label, then ends on the metadata line', () => {
    render(<PageEditor pageId="PAGE_123" title="Test Title" />)

    const heading = screen.getByRole('heading', { name: t('references.panelLabel'), level: 2 })
    const group = heading.closest('.page-references') as HTMLElement
    expect(group).not.toBeNull()
    expect(group.querySelector('[data-slot="separator"]')).toBeInTheDocument()
    // In order: what holds the page under a property, Incoming links, Incoming
    // mentions, Outgoing links.
    const sections = [
      'referencing-sections',
      'linked-references',
      'unlinked-references',
      'outgoing-links',
    ].map((id) => within(group).getByTestId(id))
    expect(sections[0]?.compareDocumentPosition(sections[1] as Node)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(sections[1]?.compareDocumentPosition(sections[2] as Node)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(sections[2]?.compareDocumentPosition(sections[3] as Node)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(screen.getByTestId('outgoing-links')).toHaveAttribute('data-page-id', 'PAGE_123')
    expect(screen.getByTestId('referencing-sections')).toHaveAttribute('data-page-id', 'PAGE_123')
    // The page's own content comes first, the metadata line last.
    expect(screen.getByTestId('pages-tree-section').compareDocumentPosition(group)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    const metadata = screen.getByTestId('page-metadata-bar')
    expect(group.compareDocumentPosition(metadata)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(metadata.parentElement?.lastElementChild).toBe(metadata)
  })

  it('renders PagesTreeSection with correct pageId and pageTitle', () => {
    render(<PageEditor pageId="PAGE_123" title="Test Title" />)

    const pagesTree = screen.getByTestId('pages-tree-section')
    expect(pagesTree).toBeInTheDocument()
    expect(pagesTree).toHaveAttribute('data-page-id', 'PAGE_123')
    expect(pagesTree).toHaveAttribute('data-page-title', 'Test Title')
    expect(capturedPagesTreeSectionProps).toEqual({
      pageId: 'PAGE_123',
      pageTitle: 'Test Title',
    })
  })

  it('updates BlockTree parentId when pageId prop changes', () => {
    const { rerender } = render(<PageEditor pageId="PAGE_A" title="Page A" />)

    expect(capturedParentId).toBe('PAGE_A')

    rerender(<PageEditor pageId="PAGE_B" title="Page B" />)

    expect(capturedParentId).toBe('PAGE_B')
    const blockTree = screen.getByTestId('block-tree')
    expect(blockTree).toHaveAttribute('data-parent-id', 'PAGE_B')
  })

  it('renders Add block button', () => {
    render(<PageEditor pageId="PAGE_1" title="My Page" />)

    const addBtn = screen.getByRole('button', { name: /add block/i })
    expect(addBtn).toBeInTheDocument()
  })

  it('Add block button creates a new block when blocks exist', async () => {
    const user = userEvent.setup()

    // Mock createBlock response for the new block
    stubInvoke({
      create_block: () =>
        withOps(
          makeBlockRow({
            id: 'B2',
            content: '',
            parent_id: 'PAGE_1',
            position: 1,
          }),
        ),
    })

    render(<PageEditor pageId="PAGE_1" title="My Page" />)

    // Pre-populate per-page store with a block (via registry after mount)
    act(() => {
      getPageStore('PAGE_1')?.setState({
        blocks: [makeBlock({ id: 'B1', content: 'First block', parent_id: 'PAGE_1', position: 0 })],
      })
    })

    const addBtn = screen.getByRole('button', { name: /add block/i })
    await user.click(addBtn)

    // "Add block" with blocks present routes through createBelow,
    // which mints the id CLIENT-side and passes it as `blockId`; the new block
    // carries that client ULID (the mock's server id is ignored). Capture it
    // from the store rather than expecting the server-minted 'B2'.
    await waitFor(() => {
      expect(getPageStore('PAGE_1')?.getState().blocks).toHaveLength(2)
    })
    const newId = getPageStore('PAGE_1')
      ?.getState()
      .blocks.find((b) => b.id !== 'B1')?.id
    expect(newId).toBeDefined()

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'create_block',
        expect.objectContaining({
          blockType: 'content',
          content: '',
          parentId: 'PAGE_1',
          index: 1,
          scope: { kind: 'active', space_id: TEST_SPACE_ID },
          blockId: newId,
        }),
      )
    })

    // Should focus the new (client-id) block
    await waitFor(() => {
      const state = useBlockStore.getState()
      expect(state.focusedBlockId).toBe(newId)
    })
  })

  it('Add block button creates first block when no blocks exist (splice, no re-list)', async () => {
    const user = userEvent.setup()

    // Store starts empty (per-page store is fresh)

    // Mock createBlock response for the new block. —
    // there is no longer a follow-up list_blocks IPC; the row is spliced
    // into the local store via pageStore.appendBlock(row).
    stubInvoke({
      create_block: () =>
        withOps(
          makeBlockRow({
            id: 'B1',
            content: '',
            parent_id: 'PAGE_1',
            position: 0,
          }),
        ),
    })

    render(<PageEditor pageId="PAGE_1" title="My Page" />)

    const addBtn = screen.getByRole('button', { name: /add block/i })
    await user.click(addBtn)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('create_block', {
        blockType: 'content',
        content: '',
        parentId: 'PAGE_1',
        index: null,
        scope: { kind: 'active', space_id: TEST_SPACE_ID },
        // The empty-page path calls createBlock directly with no
        // client id (createBelow needs an anchor), so the binding sends null.
        blockId: null,
      })
    })

    // Tier 4.2 — empty-page first-block-create must NOT re-fetch the page.
    expect(mockedInvoke).not.toHaveBeenCalledWith('list_blocks', expect.anything())

    // The new block is spliced into the local store and surfaces via the
    // registered store. focused id is set to the new block.
    await waitFor(() => {
      expect(useBlockStore.getState().focusedBlockId).toBe('B1')
    })
    const stored = getPageStore('PAGE_1')?.getState().blocks ?? []
    expect(stored.map((b) => b.id)).toEqual(['B1'])
  })

  it('Enter on an emptied page writes in the blank line on its way, and makes no second one', async () => {
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    const store = getPageStore('PAGE_1')
    if (!store) throw new Error('page store not registered')
    let answer = (_id: string): void => undefined
    act(() => {
      store.setState({
        loading: false,
        blocks: [],
        seeding: new Promise((resolve) => {
          answer = resolve
        }),
      })
    })
    // Heard once the page is known to be no tag's.
    await waitFor(() => expect(fireEvent.keyDown(document.body, { key: 'Enter' })).toBe(false))
    await act(async () => answer('SEEDED'))

    expect(useBlockStore.getState().focusedBlockId).toBe('SEEDED')
    expect(mockedInvoke).not.toHaveBeenCalledWith('create_block', expect.anything())
  })

  // A load that read the page before the create answered must not drop the new block.
  it('Add block on a page still loading keeps its block when the older snapshot lands', async () => {
    const user = userEvent.setup()
    const page = (blocks: ReturnType<typeof makeBlock>[]) => ({
      blocks,
      truncated: false,
      total: blocks.length,
    })
    const created = { id: 'B1', content: '', parent_id: 'PAGE_1', position: 0 }
    let answerFirstLoad: (answer: ReturnType<typeof page>) => void = () => undefined
    let loads = 0
    stubInvoke({
      create_block: () => withOps(makeBlockRow(created)),
      load_page_subtree: () => {
        loads++
        if (loads > 1) return page([makeBlock(created)])
        return new Promise((resolve) => {
          answerFirstLoad = resolve
        })
      },
    })
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    const store = getPageStore('PAGE_1')
    if (!store) throw new Error('page store not registered')
    let loaded: Promise<void> = Promise.resolve()
    act(() => {
      loaded = store.getState().load()
    })

    await user.click(screen.getByRole('button', { name: /add block/i }))
    await waitFor(() => {
      expect(useBlockStore.getState().focusedBlockId).toBe('B1')
    })
    await act(async () => {
      answerFirstLoad(page([]))
      await loaded
    })

    expect(store.getState().blocks.map((b) => b.id)).toEqual(['B1'])
  })

  it('Add block button creates top-level block when page has nested blocks', async () => {
    const user = userEvent.setup()

    // Mock createBlock response — the new block should be under PAGE_1
    stubInvoke({
      create_block: () =>
        withOps(
          makeBlockRow({
            id: 'B4',
            content: '',
            parent_id: 'PAGE_1',
            position: 1,
          }),
        ),
    })

    render(<PageEditor pageId="PAGE_1" title="My Page" />)

    // Pre-populate per-page store with a nested block tree:
    //   B1 (depth 0, parent PAGE_1)
    //     B2 (depth 1, parent B1)
    //       B3 (depth 2, parent B2)
    // The last entry in the flat tree is B3 (deeply nested).
    // "Add block" must create a top-level sibling of B1, NOT a sibling of B3.
    act(() => {
      getPageStore('PAGE_1')?.setState({
        blocks: [
          makeBlock({
            id: 'B1',
            content: 'Top-level block',
            parent_id: 'PAGE_1',
            position: 0,
            depth: 0,
          }),
          makeBlock({ id: 'B2', content: 'Nested child', parent_id: 'B1', position: 0, depth: 1 }),
          makeBlock({ id: 'B3', content: 'Deeply nested', parent_id: 'B2', position: 0, depth: 2 }),
        ],
      })
    })

    const addBtn = screen.getByRole('button', { name: /add block/i })
    await user.click(addBtn)

    // createBelow mints the id CLIENT-side; capture the new block
    // (the one that isn't a pre-seeded B1/B2/B3) rather than expecting 'B4'.
    await waitFor(() => {
      expect(getPageStore('PAGE_1')?.getState().blocks).toHaveLength(4)
    })
    const seeded = new Set(['B1', 'B2', 'B3'])
    const newId = getPageStore('PAGE_1')
      ?.getState()
      .blocks.find((b) => !seeded.has(b.id))?.id
    expect(newId).toBeDefined()

    await waitFor(() => {
      // Must create under PAGE_1 (top-level), not under B2 (nested parent)
      expect(mockedInvoke).toHaveBeenCalledWith(
        'create_block',
        expect.objectContaining({
          blockType: 'content',
          content: '',
          parentId: 'PAGE_1',
          index: 1,
          scope: { kind: 'active', space_id: TEST_SPACE_ID },
          blockId: newId,
        }),
      )
    })

    // Should focus the new (client-id) block
    await waitFor(() => {
      expect(useBlockStore.getState().focusedBlockId).toBe(newId)
    })
  })

  it('Add block focuses an unfocused blank last block instead of creating another', async () => {
    const user = userEvent.setup()
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    act(() => {
      getPageStore('PAGE_1')?.setState({
        blocks: [makeBlock({ id: 'BLANK', content: '', parent_id: 'PAGE_1', position: 0 })],
      })
    })

    await user.click(screen.getByRole('button', { name: /add block/i }))

    expect(useBlockStore.getState().focusedBlockId).toBe('BLANK')
    expect(
      getPageStore('PAGE_1')
        ?.getState()
        .blocks.map((b) => b.id),
    ).toEqual(['BLANK'])
  })

  it('Add block creates a block when the blank last block is the focused one', async () => {
    const user = userEvent.setup()
    stubInvoke({
      create_block: () =>
        withOps(makeBlockRow({ id: 'B2', content: '', parent_id: 'PAGE_1', position: 1 })),
    })
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    act(() => {
      getPageStore('PAGE_1')?.setState({
        blocks: [makeBlock({ id: 'BLANK', content: '', parent_id: 'PAGE_1', position: 0 })],
      })
      useBlockStore.getState().setFocused('BLANK')
    })

    await user.click(screen.getByRole('button', { name: /add block/i }))

    await waitFor(() => {
      expect(getPageStore('PAGE_1')?.getState().blocks).toHaveLength(2)
    })
    const newId = getPageStore('PAGE_1')
      ?.getState()
      .blocks.find((b) => b.id !== 'BLANK')?.id
    expect(useBlockStore.getState().focusedBlockId).toBe(newId)
  })

  it('Add block focuses the new block before the create answers', async () => {
    const user = userEvent.setup()
    // Never answers: keys typed meanwhile go to the focused block.
    stubInvoke({ create_block: () => new Promise(() => undefined) })
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    act(() => {
      getPageStore('PAGE_1')?.setState({
        blocks: [makeBlock({ id: 'B1', content: 'First block', parent_id: 'PAGE_1', position: 0 })],
      })
      useBlockStore.getState().setFocused('B1')
    })

    await user.click(screen.getByRole('button', { name: /add block/i }))

    const newId = getPageStore('PAGE_1')
      ?.getState()
      .blocks.find((b) => b.id !== 'B1')?.id
    expect(newId).toBeDefined()
    expect(useBlockStore.getState().focusedBlockId).toBe(newId)
  })

  it('Add block returns focus to the block being edited when the create fails', async () => {
    const user = userEvent.setup()
    stubInvoke({ create_block: () => Promise.reject(new Error('backend error')) })
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    act(() => {
      getPageStore('PAGE_1')?.setState({
        blocks: [makeBlock({ id: 'B1', content: 'First block', parent_id: 'PAGE_1', position: 0 })],
      })
      useBlockStore.getState().setFocused('B1')
    })

    await user.click(screen.getByRole('button', { name: /add block/i }))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('Failed to create block')
    })
    expect(
      getPageStore('PAGE_1')
        ?.getState()
        .blocks.map((b) => b.id),
    ).toEqual(['B1'])
    await waitFor(() => {
      expect(useBlockStore.getState().focusedBlockId).toBe('B1')
    })
  })

  it('Add block button shows toast on failure when no blocks exist', async () => {
    const user = userEvent.setup()

    // Per-page store starts empty

    stubInvoke({ create_block: () => Promise.reject(new Error('backend error')) })

    render(<PageEditor pageId="PAGE_1" title="My Page" />)

    const addBtn = screen.getByRole('button', { name: /add block/i })
    await user.click(addBtn)

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('Failed to create block')
    })
  })

  it('has no a11y violations', async () => {
    const { container } = render(<PageEditor pageId="PAGE_1" title="Accessible Page" />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations without back button', async () => {
    const { container } = render(<PageEditor pageId="PAGE_1" title="No Back Page" />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })
})

describe('PageEditor undo/redo integration', () => {
  it('clears undo state for the page on unmount', () => {
    // Seed undo state for the page
    const pages = new Map()
    pages.set('PAGE_1', { undoStack: [], redoStack: [] })
    useUndoStore.setState({ pages })

    const { unmount } = render(<PageEditor pageId="PAGE_1" title="My Page" />)

    // Undo state exists before unmount
    expect(useUndoStore.getState().pages.has('PAGE_1')).toBe(true)

    unmount()

    // After unmount, clearPage should have removed the entry
    expect(useUndoStore.getState().pages.has('PAGE_1')).toBe(false)
  })

  it('clears undo state for the old page when pageId changes', () => {
    // Seed undo state for both pages
    const pages = new Map()
    pages.set('PAGE_A', { undoStack: [], redoStack: [] })
    pages.set('PAGE_B', { undoStack: [], redoStack: [] })
    useUndoStore.setState({ pages })

    const { rerender } = render(<PageEditor pageId="PAGE_A" title="Page A" />)

    // PAGE_A state exists
    expect(useUndoStore.getState().pages.has('PAGE_A')).toBe(true)

    // Navigate to PAGE_B — cleanup effect runs for PAGE_A
    rerender(<PageEditor pageId="PAGE_B" title="Page B" />)

    // PAGE_A should be cleared, PAGE_B should still exist
    expect(useUndoStore.getState().pages.has('PAGE_A')).toBe(false)
    expect(useUndoStore.getState().pages.has('PAGE_B')).toBe(true)
  })
})

describe('PageEditor background pointerdown', () => {
  it('pointerdown on page background closes active editor', () => {
    useBlockStore.setState({
      focusedBlockId: 'B1',
    })

    render(<PageEditor pageId="PAGE_1" title="My Page" />)

    // The outer container has class "page-editor"
    const container = document.querySelector('.page-editor') as HTMLElement
    fireEvent.pointerDown(container)

    expect(useBlockStore.getState().focusedBlockId).toBeNull()
  })

  it('pointerdown on child element does not close editor', () => {
    useBlockStore.setState({
      focusedBlockId: 'B1',
    })

    render(<PageEditor pageId="PAGE_1" title="My Page" />)

    // Click on a child (e.g. the block-tree mock div)
    const child = screen.getByTestId('block-tree')
    fireEvent.pointerDown(child)

    // Should NOT close the editor since target !== currentTarget
    expect(useBlockStore.getState().focusedBlockId).toBe('B1')
  })
})

describe('PageEditor BlockTree auto-creation prop', () => {
  it('withholds auto-creation until the page block type is known, then enables it', async () => {
    render(<PageEditor pageId="PAGE_1" title="My Page" />)

    const blockTree = screen.getByTestId('block-tree')
    expect(blockTree).toBeInTheDocument()
    // The type is unknown on the first commit, and a tag must never be
    // seeded with a first block, so auto-creation waits for the verdict.
    expect(capturedAutoCreateFirstBlock).toBe(false)

    await waitFor(() => {
      expect(capturedAutoCreateFirstBlock).toBe(true)
    })
  })

  it('manual add block works when page is empty and creates block directly', async () => {
    const user = userEvent.setup()

    // Per-page store starts empty

    // Mock createBlock only — splices the returned row
    // into the per-page store instead of triggering a follow-up list_blocks.
    stubInvoke({
      create_block: () =>
        withOps(
          makeBlockRow({
            id: 'FIRST_BLOCK',
            content: '',
            parent_id: 'PAGE_1',
            position: 0,
          }),
        ),
    })

    render(<PageEditor pageId="PAGE_1" title="My Page" />)

    const addBtn = screen.getByRole('button', { name: /add block/i })
    await user.click(addBtn)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('create_block', {
        blockType: 'content',
        content: '',
        parentId: 'PAGE_1',
        index: null,
        scope: { kind: 'active', space_id: TEST_SPACE_ID },
        // The empty-page path calls createBlock directly with no
        // client id (createBelow needs an anchor), so the binding sends null.
        blockId: null,
      })
    })

    // Tier 4.2 — no re-list IPC.
    expect(mockedInvoke).not.toHaveBeenCalledWith('list_blocks', expect.anything())

    // Should focus the new block
    await waitFor(() => {
      expect(useBlockStore.getState().focusedBlockId).toBe('FIRST_BLOCK')
    })
  })
})

describe('PageEditor, writing in the text from the title (#8039)', () => {
  const A = makeBlock({ id: 'A', content: 'roses', parent_id: 'PAGE_1' })

  /** What `onWriteInText` answers on a page whose first block, if drawn, is on the screen. */
  async function write(
    page: { loading?: boolean; loadFailed?: boolean; blocks: (typeof A)[] },
    drawn = page.blocks.length > 0,
  ) {
    stubInvoke({ create_block: () => withOps(makeBlockRow({ id: 'NEW', parent_id: 'PAGE_1' })) })
    render(
      <main id="main-content">
        <PageEditor pageId="PAGE_1" title="My Page" />
        {drawn && <li data-block-id="A" />}
      </main>,
    )
    await markerRead()
    getPageStore('PAGE_1')?.setState({ loading: false, loadFailed: false, ...page })
    let wrote: boolean | Promise<boolean> | undefined
    await act(async () => {
      wrote = capturedPageHeaderProps?.onWriteInText?.()
    })
    return { wrote }
  }
  const onScreen = (bottom: number) =>
    vi
      .spyOn(HTMLLIElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ top: 0, bottom } as DOMRect)

  it.each([
    ['a page at rest', false],
    ['a page that reloads', true],
  ])('goes into the first block on the screen of %s', async (_, loading) => {
    onScreen(20)
    expect(await (await write({ loading, blocks: [A] })).wrote).toBe(true)
    expect(useBlockStore.getState().focusedBlockId).toBe('A')
  })

  it('waits for a page that still loads', async () => {
    onScreen(20)
    const { wrote } = await write({ loading: true, blocks: [] })
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    act(() => getPageStore('PAGE_1')?.setState({ loading: false, blocks: [] }))
    expect(await wrote).toBe(true)
    await waitFor(() => expect(useBlockStore.getState().focusedBlockId).toBe('NEW'))
  })

  it('waits for blocks not drawn yet, whatever a side pane shows', async () => {
    const pane = document.createElement('li')
    pane.dataset['blockId'] = 'PANE'
    document.body.append(pane)
    onTestFinished(() => pane.remove())
    const { wrote } = await write({ blocks: [A] }, false)
    expect(wrote).toBeInstanceOf(Promise)
    act(() => getPageStore('PAGE_1')?.setState({ blocks: [] }))
    expect(await wrote).toBe(true)
  })

  it('leaves a page that still loads to whoever went on elsewhere', async () => {
    const { wrote } = await write({ loading: true, blocks: [] })
    const elsewhere = document.createElement('input')
    document.body.append(elsewhere)
    onTestFinished(() => elsewhere.remove())
    elsewhere.focus()
    act(() => getPageStore('PAGE_1')?.setState({ loading: false }))
    expect(await wrote).toBe(false)
  })

  it('makes a block on an empty page', async () => {
    expect(await (await write({ blocks: [] })).wrote).toBe(true)
    await waitFor(() => expect(useBlockStore.getState().focusedBlockId).toBe('NEW'))
  })

  it.each([
    ['failed to load', { loadFailed: true, blocks: [] }],
    ['is scrolled past its text', { blocks: [A] }],
  ])('writes nothing on a page that %s', async (_, page) => {
    onScreen(0)
    expect(await (await write(page)).wrote).toBe(false)
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    expect(mockedInvoke).not.toHaveBeenCalledWith('create_block', expect.anything())
  })
})

describe('PageEditor tag page (#4725, #6755)', () => {
  /** `get_block` answering "this page is a tag block". */
  function stubTagPage(): void {
    stubInvoke({
      get_block: (args) =>
        makePage({ id: args['blockId'] as string, block_type: 'tag', content: 'urgent' }),
    })
  }

  it("renders no block tree and no add-block button of the tag's own", async () => {
    stubTagPage()

    render(<PageEditor pageId="TAG_1" title="urgent" />)

    await waitFor(() => {
      expect(screen.queryByTestId('block-tree')).not.toBeInTheDocument()
    })
    expect(screen.queryByRole('button', { name: /add block/i })).not.toBeInTheDocument()
  })

  it('lists what the tag is on', async () => {
    stubTagPage()

    render(<PageEditor pageId="TAG_1" title="urgent" />)

    expect(await screen.findByTestId('tagged-items')).toHaveAttribute('data-tag-id', 'TAG_1')
    // Its menu offers no template.
    expect(capturedPageHeaderProps?.isTagPage).toBe(true)
  })

  it("mounts the tag's notes, then what it is on, then its fields", async () => {
    stubTagPage()

    render(<PageEditor pageId="TAG_1" title="urgent" />)

    const notes = await screen.findByTestId('tag-notes')
    expect(notes).toHaveAttribute('data-tag-id', 'TAG_1')
    expect(notes).toHaveAttribute('data-tag-name', 'urgent')
    const items = screen.getByTestId('tagged-items')
    expect(notes.compareDocumentPosition(items)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(items.compareDocumentPosition(screen.getByTestId('tag-properties'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(screen.queryByTestId('tag-page-link')).not.toBeInTheDocument()
  })

  it('links a page under a tag path to its tag, and no other page', async () => {
    const { rerender } = render(<PageEditor pageId="PAGE_1" title="Tag/urgent" />)

    expect(await screen.findByTestId('tag-page-link')).toHaveAttribute(
      'data-page-title',
      'Tag/urgent',
    )
    expect(screen.queryByTestId('tag-notes')).not.toBeInTheDocument()

    rerender(<PageEditor pageId="PAGE_1" title="Tag" />)
    expect(screen.queryByTestId('tag-page-link')).not.toBeInTheDocument()
  })

  it('lists nothing tagged on a plain page', async () => {
    render(<PageEditor pageId="PAGE_1" title="My Page" />)

    await waitFor(() => {
      expect(capturedAutoCreateFirstBlock).toBe(true)
    })
    expect(screen.queryByTestId('tagged-items')).not.toBeInTheDocument()
  })

  it('has no a11y violations', async () => {
    stubTagPage()

    const { container } = render(<PageEditor pageId="TAG_1" title="urgent" />)

    await waitFor(() => {
      expect(screen.queryByTestId('block-tree')).not.toBeInTheDocument()
    })
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})

describe('PageEditor source mode (#5140)', () => {
  /** Waits for `get_block` to settle the page type, which gates the entry point. */
  async function editSourceHandler(): Promise<() => void> {
    await waitFor(() => {
      expect(capturedPageHeaderProps?.onEditSource).toBeTypeOf('function')
    })
    return capturedPageHeaderProps?.onEditSource as () => void
  }

  it('swaps the block tree and add-block button for the source editor, clearing focus first', async () => {
    useBlockStore.setState({ focusedBlockId: 'BLOCK_1' })
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    const editSource = await editSourceHandler()

    act(() => editSource())

    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    expect(screen.getByTestId('page-source-mode')).toHaveAttribute('data-page-id', 'PAGE_1')
    expect(screen.queryByTestId('block-tree')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /add block/i })).not.toBeInTheDocument()
    expect(screen.getByTestId('linked-references')).toBeInTheDocument()
    expect(capturedPageHeaderProps?.onEditSource).toBeUndefined()
  })

  it('closing the source editor brings the block tree back', async () => {
    const user = userEvent.setup()
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    const editSource = await editSourceHandler()
    act(() => editSource())

    await user.click(screen.getByRole('button', { name: 'close source' }))

    expect(screen.queryByTestId('page-source-mode')).not.toBeInTheDocument()
    expect(screen.getByTestId('block-tree')).toHaveAttribute('data-parent-id', 'PAGE_1')
    expect(capturedPageHeaderProps?.onEditSource).toBeTypeOf('function')
  })

  // A save may have changed the page's properties, aliases and
  // tags, which the header reads once per mount.
  it('closing the source editor remounts the header and focuses its kebab', async () => {
    const user = userEvent.setup()
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    const editSource = await editSourceHandler()
    act(() => editSource())
    const header = screen.getByTestId('page-header')

    await user.click(screen.getByRole('button', { name: 'close source' }))

    expect(screen.getByTestId('page-header')).not.toBe(header)
    expect(screen.getByRole('button', { name: 'Page actions' })).toHaveFocus()
  })

  it('navigating to another page ends source mode, also after coming back', async () => {
    const { rerender } = render(<PageEditor pageId="PAGE_1" title="My Page" />)
    const editSource = await editSourceHandler()
    act(() => editSource())

    rerender(<PageEditor pageId="PAGE_2" title="Other" />)

    // Once PAGE_2's type has settled, so a source mode still on would show.
    await waitFor(() => {
      expect(capturedPageHeaderProps?.pageId).toBe('PAGE_2')
      expect(capturedPageHeaderProps?.onEditSource).toBeTypeOf('function')
    })
    expect(screen.getByTestId('block-tree')).toHaveAttribute('data-parent-id', 'PAGE_2')
    expect(screen.queryByTestId('page-source-mode')).not.toBeInTheDocument()

    rerender(<PageEditor pageId="PAGE_1" title="My Page" />)

    // Back on the page it was opened on, the blocks show, not the old buffer.
    await waitFor(() => {
      expect(capturedPageHeaderProps?.pageId).toBe('PAGE_1')
      expect(capturedPageHeaderProps?.onEditSource).toBeTypeOf('function')
    })
    expect(screen.getByTestId('block-tree')).toHaveAttribute('data-parent-id', 'PAGE_1')
    expect(screen.queryByTestId('page-source-mode')).not.toBeInTheDocument()
  })

  it('offers no source mode on a tag page', async () => {
    stubInvoke({
      get_block: (args) =>
        makePage({ id: args['blockId'] as string, block_type: 'tag', content: 'urgent' }),
    })

    render(<PageEditor pageId="TAG_1" title="urgent" />)

    await waitFor(() => {
      expect(screen.queryByTestId('block-tree')).not.toBeInTheDocument()
    })
    expect(capturedPageHeaderProps?.onEditSource).toBeUndefined()
  })

  it('has no a11y violations in source mode', async () => {
    const { container } = render(<PageEditor pageId="PAGE_1" title="My Page" />)
    const editSource = await editSourceHandler()
    act(() => editSource())

    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})

describe('PageEditor date-page panels', () => {
  it('renders DuePanel and DonePanel for date-formatted page title', () => {
    render(<PageEditor pageId="PAGE_DATE" title="2026-04-06" />)

    expect(screen.getByTestId('due-panel')).toBeInTheDocument()
    expect(screen.getByTestId('due-panel')).toHaveAttribute('data-date', '2026-04-06')
    expect(screen.getByTestId('done-panel')).toBeInTheDocument()
    expect(screen.getByTestId('done-panel')).toHaveAttribute('data-date', '2026-04-06')
    expect(capturedDuePanelDate).toBe('2026-04-06')
    expect(capturedDonePanelDate).toBe('2026-04-06')
  })

  // Both panels must receive excludePageId={pageId} so the current
  // date page's own items are filtered out of its Due/Done lists. Previously
  // DuePanel omitted the prop while DonePanel passed it.
  it('passes excludePageId to both DuePanel and DonePanel', () => {
    render(<PageEditor pageId="PAGE_DATE" title="2026-04-06" />)

    expect(screen.getByTestId('due-panel')).toHaveAttribute('data-exclude', 'PAGE_DATE')
    expect(screen.getByTestId('done-panel')).toHaveAttribute('data-exclude', 'PAGE_DATE')
    expect(capturedDuePanelExcludePageId).toBe('PAGE_DATE')
    expect(capturedDonePanelExcludePageId).toBe('PAGE_DATE')
  })

  it('does not render DuePanel/DonePanel for non-date page title', () => {
    render(<PageEditor pageId="PAGE_1" title="My Notes" />)

    expect(screen.queryByTestId('due-panel')).not.toBeInTheDocument()
    expect(screen.queryByTestId('done-panel')).not.toBeInTheDocument()
  })

  it('does not render DuePanel/DonePanel for partial date title', () => {
    render(<PageEditor pageId="PAGE_1" title="2026-04" />)

    expect(screen.queryByTestId('due-panel')).not.toBeInTheDocument()
    expect(screen.queryByTestId('done-panel')).not.toBeInTheDocument()
  })
})

// Navigating to a block hidden under a collapsed ancestor or past the
// mount cap used to be a silent no-op: `target` (the store row) is truthy,
// but `document.querySelector('[data-block-id=...]')` returns null because
// BlockTree never mounted the row, and `clearSelection()` ran anyway —
// burning the one-shot navigation intent with no scroll, no highlight, no
// message.
//
// BlockTree is mocked in this file to a plain div (see top of file),
// so these tests drive its `onRevealSettled` callback directly (captured as
// `capturedOnRevealSettled`) instead of simulating DOM mutation across
// animation frames: that IS the real BlockTree's reveal effect reporting its
// outcome, and PageEditor's whole reaction to a slow reveal now runs through
// that one callback.
describe('PageEditor navigation to a block that never mounts (#3276/#4011)', () => {
  it('does not silently drop the navigation intent — surfaces a visible notice when BlockTree reports the target unreachable', async () => {
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    await markerRead()

    act(() => {
      getPageStore('PAGE_1')?.setState({
        blocks: [
          makeBlock({ id: 'B1', content: 'Target block', parent_id: 'PAGE_1', position: 0 }),
        ],
      })
    })
    act(() => {
      useNavigationStore.setState({ selectedBlockId: 'B1' })
    })

    // Confirms the premise: no row for B1 ever appeared (BlockTree is
    // mocked), so this is genuinely the "never mounts" scenario.
    expect(document.querySelector('[data-block-id="B1"]')).toBeNull()
    // No notice yet — BlockTree has not reported anything.
    expect(mockedToastError).not.toHaveBeenCalled()

    // BlockTree's real reveal effect has determined it cannot show B1 at all
    // (outside the active zoom pane) and reports so.
    act(() => {
      capturedOnRevealSettled?.('B1', false)
    })

    // The important assertion: the app must not just silently clear the
    // intent — it must tell the user. A test that only asserted "does not
    // throw" would pass whether or not this fix exists; this asserts the NEW
    // behavior.
    expect(mockedToastError).toHaveBeenCalledWith(t('error.blockNotFound'))
    // The one-shot intent is cleared alongside the notice, so a stale
    // selectedBlockId can't leak into the next navigation.
    expect(useNavigationStore.getState().selectedBlockId).toBeNull()
  })

  it('still focuses the block in the store even though the DOM row never mounts', async () => {
    render(<PageEditor pageId="PAGE_1" title="My Page" />)

    act(() => {
      getPageStore('PAGE_1')?.setState({
        blocks: [
          makeBlock({ id: 'B1', content: 'Target block', parent_id: 'PAGE_1', position: 0 }),
        ],
      })
    })
    act(() => {
      useNavigationStore.setState({ selectedBlockId: 'B1' })
    })

    await waitFor(() => {
      expect(useBlockStore.getState().focusedBlockId).toBe('B1')
    })
  })

  // A report for an id OTHER than the one currently pending (stale — the
  // navigation intent has since moved on, or already settled) must be
  // ignored: no scroll, no error, no clearing of the CURRENT selection.
  it('ignores an onRevealSettled report for an id that is not the pending reveal', async () => {
    render(<PageEditor pageId="PAGE_1" title="My Page" />)

    act(() => {
      getPageStore('PAGE_1')?.setState({
        blocks: [
          makeBlock({ id: 'B1', content: 'Target block', parent_id: 'PAGE_1', position: 0 }),
        ],
      })
    })
    act(() => {
      useNavigationStore.setState({ selectedBlockId: 'B1' })
    })

    act(() => {
      capturedOnRevealSettled?.('SOME_OTHER_ID', false)
    })

    expect(mockedToastError).not.toHaveBeenCalled()
    // B1's reveal is still pending — untouched by the unrelated report.
    expect(useNavigationStore.getState().selectedBlockId).toBe('B1')
  })

  // #4012 review note 1 — `found: true` is BlockTree's statement about its
  // OWN state (the row is in `mountedVisible`). If the DOM row still is not
  // there, the reveal is not finished; consuming the one-shot intent then
  // would clear the selection with no scroll and no notice — the silent
  // no-op #3276 exists to prevent, and the one thing the old poll never did.
  it('treats a found report with no DOM row yet as not-settled, and finishes when it appears', async () => {
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    await markerRead()

    act(() => {
      getPageStore('PAGE_1')?.setState({
        blocks: [
          makeBlock({ id: 'B1', content: 'Target block', parent_id: 'PAGE_1', position: 0 }),
        ],
      })
    })
    act(() => {
      useNavigationStore.setState({ selectedBlockId: 'B1' })
    })

    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView')
    // Reported found, but the row is not in the document.
    expect(document.querySelector('[data-block-id="B1"]')).toBeNull()
    act(() => {
      capturedOnRevealSettled?.('B1', true)
    })

    // Nothing was done, and nothing was thrown away: no scroll, no error, and
    // the navigation intent is still live.
    expect(scrollSpy).not.toHaveBeenCalled()
    expect(mockedToastError).not.toHaveBeenCalled()
    expect(useNavigationStore.getState().selectedBlockId).toBe('B1')

    // The row lands; the next report finishes the navigation properly.
    const target = document.createElement('div')
    target.setAttribute('data-block-id', 'B1')
    document.body.append(target)
    act(() => {
      capturedOnRevealSettled?.('B1', true)
    })

    expect(scrollSpy).toHaveBeenCalled()
    expect(mockedToastError).not.toHaveBeenCalled()
    expect(useNavigationStore.getState().selectedBlockId).toBeNull()

    scrollSpy.mockRestore()
    target.remove()
  })

  // The hang the frame-count removal introduced. When
  // the navigation target is ALREADY the focused block, `setFocused` changes
  // nothing, so BlockTree's reveal effect never re-runs and never reports:
  // with no bound left, the navigation would wait forever — no scroll, no
  // error, selection never cleared. PageEditor therefore re-arms explicitly.
  it('re-arms BlockTree when entering the slow path for an already-focused block', async () => {
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    await markerRead()

    act(() => {
      getPageStore('PAGE_1')?.setState({
        blocks: [
          makeBlock({ id: 'B1', content: 'Target block', parent_id: 'PAGE_1', position: 0 }),
        ],
      })
    })
    // The premise: B1 is already focused before the navigation starts, so
    // `setFocused('B1')` in the slow path is a no-op.
    act(() => {
      useBlockStore.setState({ focusedBlockId: 'B1' })
    })
    const nonceBefore = capturedRevealNonce
    act(() => {
      useNavigationStore.setState({ selectedBlockId: 'B1' })
    })

    await waitFor(() => {
      expect(capturedRevealNonce).not.toBe(nonceBefore)
    })
    // Still pending, as it must be — the point is that a report is now
    // guaranteed to come, not that one already has.
    expect(mockedToastError).not.toHaveBeenCalled()
    expect(useNavigationStore.getState().selectedBlockId).toBe('B1')

    // And the report that the re-arm produces settles it normally.
    act(() => {
      capturedOnRevealSettled?.('B1', false)
    })
    expect(mockedToastError).toHaveBeenCalledWith(t('error.blockNotFound'))
    expect(useNavigationStore.getState().selectedBlockId).toBeNull()
  })
})

// The old fixed `MAX_REVEAL_ATTEMPTS = 40` frame cap (and the
// stall-count bound that replaced it) could false-negative a reveal that is
// slow but still legitimately making progress (e.g. a large page whose mount
// cap has to jump hundreds of rows). PageEditor no longer times a reveal out
// at all: it waits for BlockTree's `onRevealSettled` callback, however long
// that takes, and only reacts to what it reports.
describe('PageEditor navigation to a block that mounts late, but legitimately (#3276/#3881/#4011)', () => {
  it('does not report blockNotFound while the reveal is still pending, however many renders that takes', async () => {
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    await markerRead()

    act(() => {
      getPageStore('PAGE_1')?.setState({
        blocks: [
          makeBlock({ id: 'B1', content: 'Target block', parent_id: 'PAGE_1', position: 0 }),
        ],
      })
    })
    act(() => {
      useNavigationStore.setState({ selectedBlockId: 'B1' })
    })

    // Simulate BlockTree taking several renders/commits to converge before
    // the target settles.
    //
    // Two iterations, not the 200 this started as.
    // While PageEditor still counted frames, a large N was the assertion:
    // it had to exceed the bound to prove the bound was wrong. There is no
    // bound left to exceed, so what is under test now is "a commit that is
    // not a report changes nothing" — a property the second iteration
    // already demonstrates and the two-hundredth restates at 100x the render
    // cost. The unbounded half of the contract is carried by the absence of
    // any timer in the production code, not by counting to 200 here.
    for (let i = 0; i < 2; i++) {
      act(() => {
        getPageStore('PAGE_1')?.setState({
          blocks: [
            makeBlock({ id: 'B1', content: 'Target block', parent_id: 'PAGE_1', position: 0 }),
            makeBlock({
              id: `FILLER_${i}`,
              content: 'filler',
              parent_id: 'PAGE_1',
              position: i + 1,
            }),
          ],
        })
      })
    }
    expect(mockedToastError).not.toHaveBeenCalled()
    expect(useNavigationStore.getState().selectedBlockId).toBe('B1')

    // The target row finally mounts and BlockTree reports success.
    const target = document.createElement('div')
    target.setAttribute('data-block-id', 'B1')
    document.body.append(target)
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView')
    act(() => {
      capturedOnRevealSettled?.('B1', true)
    })

    expect(mockedToastError).not.toHaveBeenCalled()
    expect(scrollSpy).toHaveBeenCalled()
    expect(useNavigationStore.getState().selectedBlockId).toBeNull()

    scrollSpy.mockRestore()
    target.remove()
  })

  // The other half of the same contract: a reveal BlockTree has genuinely
  // determined it cannot complete must still surface the notice — waiting
  // forever is not a fix for guessing wrong.
  it('reports blockNotFound once BlockTree confirms the target is unreachable', async () => {
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    await markerRead()

    act(() => {
      getPageStore('PAGE_1')?.setState({
        blocks: [
          makeBlock({ id: 'B1', content: 'Target block', parent_id: 'PAGE_1', position: 0 }),
        ],
      })
    })
    act(() => {
      useNavigationStore.setState({ selectedBlockId: 'B1' })
    })

    act(() => {
      capturedOnRevealSettled?.('B1', false)
    })

    expect(mockedToastError).toHaveBeenCalledWith(t('error.blockNotFound'))
    expect(useNavigationStore.getState().selectedBlockId).toBeNull()
  })
})

describe(' responsive layout', () => {
  it('page-editor root has min-w-0 so it can shrink inside a flex parent', () => {
    const { container } = render(<PageEditor pageId="PAGE_1" title="My Page" />)

    const root = container.querySelector('.page-editor') as HTMLElement | null
    expect(root).not.toBeNull()
    expect(root).toHaveClass('min-w-0')
    // Preserve the existing flex-column layout so narrow-viewport behaviour
    // doesn't accidentally change the vertical stacking of children.
    expect(root).toHaveClass('flex')
    expect(root).toHaveClass('flex-col')
  })
})

describe('PageEditor page mode (#5691)', () => {
  beforeEach(() => {
    removePreference(PREFERENCES.editMode)
    switchedTo.clear()
    pageModeCursor.mockReturnValue(null)
    pageModeFlush.mockResolvedValue(true)
  })

  /** Waits for `get_block` to settle the page type, which gates the switch. */
  async function modeSwitch(): Promise<(mode: 'blocks' | 'page') => void> {
    await waitFor(() => {
      expect(capturedPageHeaderProps?.onEditModeChange).toBeTypeOf('function')
    })
    return capturedPageHeaderProps?.onEditModeChange as (mode: 'blocks' | 'page') => void
  }

  /** Load the page's store, as the block tree mocked here would. */
  async function loadPage(pageId = 'PAGE_1'): Promise<void> {
    await act(async () => {
      await getPageStore(pageId)?.getState().load()
    })
  }

  it('with the setting on Blocks, shows the block tree and a switch on Blocks', async () => {
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    await modeSwitch()

    expect(capturedPageHeaderProps?.editMode).toBe('blocks')
    expect(capturedPageHeaderProps?.editModeBlocked).toBeNull()
    expect(screen.getByTestId('block-tree')).toBeInTheDocument()
    expect(screen.queryByTestId('page-mode')).not.toBeInTheDocument()
  })

  it('opens page mode only once it knows the page is no tag', async () => {
    writePreference(PREFERENCES.editMode, 'page')
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    expect(screen.getByTestId('page-mode')).toHaveAttribute('data-ready', 'false')
    await waitFor(() =>
      expect(screen.getByTestId('page-mode')).toHaveAttribute('data-ready', 'true'),
    )
  })

  it('shows a block’s references from page mode in Blocks, zoomed into it', async () => {
    stubInvoke({ load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }) })
    writePreference(PREFERENCES.editMode, 'page')
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    await modeSwitch()
    fireEvent.click(screen.getByRole('button', { name: 'references of a block' }))
    expect(await screen.findByTestId('block-tree')).toBeInTheDocument()
    expect(capturedZoomOnMount).toBe('BLOCK_9')
  })

  describe('a click on the empty part of the view below the notes', () => {
    /** `mode`, in the app's scroller; every box is at the top of it, so all of it is below. */
    const renderInView = (mode: 'blocks' | 'page') => {
      writePreference(PREFERENCES.editMode, mode)
      return render(
        <main id="main-content" data-testid="view">
          <PageEditor pageId="PAGE_1" title="My Page" />
        </main>,
      )
    }
    const clickBelow = () => {
      fireEvent.pointerDown(screen.getByTestId('view'), { button: 0 })
      fireEvent.click(screen.getByTestId('view'))
    }

    it('writes at the end of a page in page mode, once its editor is there', async () => {
      const errors = uncaughtErrors()
      renderInView('page')
      clickBelow()
      expect(errors).toEqual([])
      expect(pageModeWriteAtEnd).not.toHaveBeenCalled()
      await waitFor(() =>
        expect(screen.getByTestId('page-mode')).toHaveAttribute('data-ready', 'true'),
      )
      clickBelow()
      expect(pageModeWriteAtEnd).toHaveBeenCalledTimes(1)
    })

    it('adds a block in Blocks, but not while the end of the page is zoomed away', async () => {
      stubInvoke({
        create_block: () =>
          withOps(makeBlockRow({ id: 'NEW', content: '', parent_id: 'PAGE_1', position: 0 })),
      })
      renderInView('blocks')
      await markerRead()
      const ids = () =>
        getPageStore('PAGE_1')
          ?.getState()
          .blocks.map((b) => b.id)
      act(() => {
        getPageStore('PAGE_1')?.setState({
          blocks: [makeBlock({ id: 'B9', content: 'last', parent_id: 'PAGE_1' })],
        })
      })
      act(() => capturedHeldZoom?.setZoomedBlockId('B9'))
      clickBelow()
      expect(mockedInvoke).not.toHaveBeenCalledWith('create_block', expect.anything())
      act(() => capturedHeldZoom?.setZoomedBlockId(null))
      clickBelow()
      await waitFor(() => expect(ids()).toHaveLength(2))
    })
  })

  it('with the setting on Page, opens the page in page mode', async () => {
    writePreference(PREFERENCES.editMode, 'page')
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    await modeSwitch()

    expect(capturedPageHeaderProps?.editMode).toBe('page')
    expect(await screen.findByTestId('page-mode')).toHaveAttribute('data-ready', 'true')
    expect(screen.queryByTestId('block-tree')).not.toBeInTheDocument()
  })

  it.each([
    ['blocks', 'page'],
    ['page', 'blocks'],
  ] as const)(
    'with the setting on %s, a page switched to %s opens in it again, until the setting is changed',
    async (setting, other) => {
      stubInvoke({ load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }) })
      writePreference(PREFERENCES.editMode, setting)
      const page = <PageEditor pageId="PAGE_1" title="My Page" />
      const opened = async () => {
        const { unmount } = render(page)
        const switchMode = await modeSwitch()
        return { unmount, switchMode, mode: capturedPageHeaderProps?.editMode }
      }
      const first = await opened()
      await act(async () => first.switchMode(other))
      first.unmount()

      const second = await opened()
      expect(second.mode).toBe(other)
      // Switched there and back: it is on the setting again, as a page never switched.
      await act(async () => second.switchMode(setting))
      second.unmount()

      writePreference(PREFERENCES.editMode, other)
      expect((await opened()).mode).toBe(other)
    },
  )

  it('the switch changes this page only: the setting stays, and the next page opens by it', async () => {
    useBlockStore.setState({ focusedBlockId: 'BLOCK_1' })
    const { rerender } = render(<PageEditor pageId="PAGE_1" title="My Page" />)
    const switchMode = await modeSwitch()

    await act(async () => switchMode('page'))

    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    expect(screen.getByTestId('page-mode')).toHaveAttribute('data-cursor', 'BLOCK_1')
    expect(screen.queryByRole('button', { name: /add block/i })).not.toBeInTheDocument()
    expect(readPreference(PREFERENCES.editMode)).toBe('blocks')

    rerender(<PageEditor pageId="PAGE_2" title="Other" />)
    await waitFor(() => {
      expect(screen.getByTestId('block-tree')).toBeInTheDocument()
    })
    expect(capturedPageHeaderProps?.editMode).toBe('blocks')
  })

  it('switching back saves page mode’s text, reloads, shows the blocks, the cursor’s block focused', async () => {
    writePreference(PREFERENCES.editMode, 'page')
    pageModeCursor.mockReturnValue({ blockId: 'BLOCK_2', pos: 3 })
    const order: string[] = []
    pageModeFlush.mockImplementationOnce(() => {
      order.push('flush')
      return Promise.resolve(true)
    })
    stubInvoke({
      load_page_subtree: () => {
        order.push('load')
        return { blocks: [], truncated: false, total: 0 }
      },
    })
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    const switchMode = await modeSwitch()
    expect(await screen.findByTestId('page-mode')).toBeInTheDocument()

    act(() => switchMode('blocks'))

    await waitFor(() => {
      expect(screen.getByTestId('block-tree')).toBeInTheDocument()
    })
    expect(order.slice(0, 2)).toEqual(['flush', 'load'])
    expect(useBlockStore.getState().focusedBlockId).toBe('BLOCK_2')
    expect(readPreference(PREFERENCES.editMode)).toBe('page')
  })

  const overCapPage = () => ({
    blocks: Array.from({ length: PAGE_MODE_BLOCK_CAP + 1 }, (_, i) =>
      makeBlock({ id: `B${i}`, content: `block ${i}`, parent_id: 'PAGE_1', position: i }),
    ),
    truncated: false,
    total: PAGE_MODE_BLOCK_CAP + 1,
  })
  const overCap = t('pageMode.blocked.overCap', {
    cap: PAGE_MODE_BLOCK_CAP,
    blocks: PAGE_MODE_BLOCK_CAP + 1,
  })

  it('a page over the cap: Page is blocked with the reason, and choosing it says why', async () => {
    stubInvoke({ load_page_subtree: overCapPage })
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    await modeSwitch()
    await loadPage()
    await waitFor(() => {
      expect(capturedPageHeaderProps?.editModeBlocked).toBe(overCap)
    })

    act(() => capturedPageHeaderProps?.onEditModeChange?.('page'))

    expect(vi.mocked(toast.info)).toHaveBeenCalledWith(overCap)
    expect(screen.getByTestId('block-tree')).toBeInTheDocument()
    expect(capturedPageHeaderProps?.editMode).toBe('blocks')
  })

  it('page mode finding the page over the cap saves, reloads, says so, and the switch says why', async () => {
    const user = userEvent.setup()
    writePreference(PREFERENCES.editMode, 'page')
    const order: string[] = []
    pageModeFlush.mockImplementationOnce(() => {
      order.push('flush')
      return Promise.resolve(true)
    })
    stubInvoke({
      load_page_subtree: () => {
        order.push('load')
        return overCapPage()
      },
    })
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    await modeSwitch()

    await user.click(await screen.findByRole('button', { name: 'over the cap' }))

    await waitFor(() => {
      expect(screen.getByTestId('block-tree')).toBeInTheDocument()
    })
    expect(order).toEqual(['flush', 'load'])
    expect(vi.mocked(toast.info)).toHaveBeenCalledWith(
      t('pageMode.switchedToBlocks', { reason: overCap }),
    )
    expect(capturedPageHeaderProps?.editMode).toBe('blocks')
    expect(capturedPageHeaderProps?.editModeBlocked).toBe(overCap)
  })

  it('page mode back by itself once deletes in block mode fit the page opens on the block being edited', async () => {
    const user = userEvent.setup()
    let page = overCapPage()
    stubInvoke({ load_page_subtree: () => page })
    useBlockStore.setState({ focusedBlockId: 'B0' })
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    const switchMode = await modeSwitch()
    page = { blocks: page.blocks.slice(0, 2), truncated: false, total: 2 }
    await loadPage()
    await act(async () => switchMode('page'))
    expect(screen.getByTestId('page-mode')).toHaveAttribute('data-cursor', 'B0')

    // The page grows past the cap: block mode, where B0 and others are deleted, B1 being edited.
    page = overCapPage()
    await user.click(screen.getByRole('button', { name: 'over the cap' }))
    await waitFor(() => {
      expect(screen.getByTestId('block-tree')).toBeInTheDocument()
    })
    useBlockStore.setState({ focusedBlockId: 'B1' })
    page = { blocks: page.blocks.slice(1, 3), truncated: false, total: 2 }
    await loadPage()

    expect(await screen.findByTestId('page-mode')).toHaveAttribute('data-cursor', 'B1')
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
  })

  it('a switch back, or Edit as Markdown, whose save failed stays in page mode', async () => {
    writePreference(PREFERENCES.editMode, 'page')
    pageModeFlush.mockResolvedValue(false)
    stubInvoke({ load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }) })
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    const switchMode = await modeSwitch()
    await screen.findByTestId('page-mode')

    await act(async () => switchMode('blocks'))
    expect(capturedPageHeaderProps?.editMode).toBe('page')
    expect(screen.getByTestId('page-mode')).toBeInTheDocument()

    await act(async () => capturedPageHeaderProps?.onEditSource?.())
    expect(screen.queryByTestId('page-source-mode')).not.toBeInTheDocument()
    expect(screen.getByTestId('page-mode')).toBeInTheDocument()
    expect(pageModeFlush).toHaveBeenCalledTimes(2)

    // Saved on a later try, the switch goes ahead: the failure did not leave it stuck mid-switch.
    pageModeFlush.mockResolvedValue(true)
    act(() => switchMode('blocks'))
    expect(await screen.findByTestId('block-tree')).toBeInTheDocument()
  })

  it('saves page mode’s text before Edit as Markdown loads the page', async () => {
    stubInvoke({ load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }) })
    writePreference(PREFERENCES.editMode, 'page')
    render(<PageEditor pageId="PAGE_1" title="My Page" />)
    await modeSwitch()
    await screen.findByTestId('page-mode')

    act(() => capturedPageHeaderProps?.onEditSource?.())

    expect(pageModeFlush).toHaveBeenCalledTimes(1)
    expect(await screen.findByTestId('page-source-mode')).toBeInTheDocument()
  })

  it.each(['Edit as Markdown', 'page mode'])(
    '%s asked for on a page left before it was read leaves the caret on the next page',
    async (asked) => {
      const user = userEvent.setup()
      let read = Promise.resolve()
      stubInvoke({
        load_page_subtree: async () => {
          await read
          return { blocks: [], truncated: false, total: 0 }
        },
      })
      if (asked === 'Edit as Markdown') writePreference(PREFERENCES.editMode, 'page')
      const { rerender } = render(<PageEditor pageId="PAGE_1" title="My Page" />)
      await modeSwitch()
      if (asked === 'Edit as Markdown') await screen.findByTestId('page-mode')
      else act(() => capturedPageHeaderProps?.onEditSource?.())

      const answer = deferred<void>()
      read = answer.promise
      if (asked === 'page mode') await user.click(screen.getByRole('button', { name: asked }))
      else await act(async () => capturedPageHeaderProps?.onEditSource?.())
      rerender(<PageEditor pageId="PAGE_2" title="Next" />)
      useBlockStore.setState({ focusedBlockId: 'ON_THE_NEXT_PAGE' })
      await act(async () => answer.resolve())

      expect(useBlockStore.getState().focusedBlockId).toBe('ON_THE_NEXT_PAGE')
    },
  )

  it('offers no switch on a tag page', async () => {
    stubInvoke({
      get_block: (args) =>
        makePage({ id: args['blockId'] as string, block_type: 'tag', content: 'urgent' }),
    })
    render(<PageEditor pageId="TAG_1" title="urgent" />)

    await waitFor(() => {
      expect(screen.queryByTestId('block-tree')).not.toBeInTheDocument()
    })
    expect(capturedPageHeaderProps?.onEditModeChange).toBeUndefined()
  })

  it('offers the switch on touch too, and a page there opens in page mode', async () => {
    writePreference(PREFERENCES.editMode, 'page')
    const matchMedia = vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: query === '(pointer: coarse)',
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    )
    const touchPoints = vi.spyOn(navigator, 'maxTouchPoints', 'get').mockReturnValue(5)
    try {
      render(<PageEditor pageId="PAGE_1" title="My Page" />)

      await waitFor(() => {
        expect(capturedPageHeaderProps?.onEditSource).toBeTypeOf('function')
      })
      expect(capturedPageHeaderProps?.onEditModeChange).toBeTypeOf('function')
      expect(await screen.findByTestId('page-mode')).toBeInTheDocument()
      expect(screen.queryByTestId('block-tree')).not.toBeInTheDocument()
    } finally {
      matchMedia.mockRestore()
      touchPoints.mockRestore()
    }
  })
})
