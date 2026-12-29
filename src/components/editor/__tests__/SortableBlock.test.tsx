import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Profiler } from 'react'
import { createPortal } from 'react-dom'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

// Mock @dnd-kit/sortable to control sortable state
const mockUseSortable = vi.fn()
vi.mock('@dnd-kit/sortable', () => ({
  useSortable: (...args: unknown[]) => mockUseSortable(...args),
}))

// Mock @dnd-kit/utilities
vi.mock('@dnd-kit/utilities', () => ({
  CSS: {
    Transform: {
      toString: (transform: unknown) => {
        if (!transform) return undefined
        const t = transform as { x: number; y: number; scaleX: number; scaleY: number }
        return `translate3d(${t.x}px, ${t.y}px, 0) scaleX(${t.scaleX}) scaleY(${t.scaleY})`
      },
    },
  },
}))

// Mock EditableBlock to keep tests focused on SortableBlock behavior
vi.mock('@/components/editor/EditableBlock', () => ({
  EditableBlock: (props: { blockId: string; textId?: string }) => (
    <div data-testid={`editable-block-${props.blockId}`}>
      <span id={props.textId} data-testid="block-static">
        EditableBlock
      </span>
    </div>
  ),
}))

// Mock PropertyChip — mirrors the shape: non-button wrapper with a
// single inner key button. `onClick` rides on the wrapper so the existing
// tests that fire `user.click(getByTestId('property-chip-…'))` still trigger
// the value-edit flow without producing a nested `<button>`.
vi.mock('@/components/properties/PropertyChip', () => ({
  PropertyChip: (props: {
    propKey: string
    value: string
    onClick?: () => void
    onKeyClick?: () => void
  }) => (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- test fixture: onClick rides on the group so `user.click(getByTestId('property-chip-…'))` exercises the value-edit path without a nested button
    <div
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- test fixture; group role mirrors PropertyChip
      role="group"
      data-testid={`property-chip-${props.propKey}`}
      className="property-chip"
      onClick={props.onClick}
      onKeyDown={(e: React.KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') props.onClick?.()
      }}
    >
      <button
        data-testid={`property-key-${props.propKey}`}
        type="button"
        onClick={(e: { stopPropagation: () => void }) => {
          e.stopPropagation()
          props.onKeyClick?.()
        }}
      >
        {props.propKey}:
      </button>
      <span>{props.value}</span>
    </div>
  ),
}))

// Mock lucide-react
vi.mock('lucide-react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('lucide-react')>()),
  CalendarClock: (props: { size: number; className?: string }) => (
    <svg
      data-testid="calendar-clock-icon"
      width={props.size}
      height={props.size}
      className={props.className}
    />
  ),
  Flag: (props: { size: number; className?: string }) => (
    <svg
      data-testid="flag-icon"
      width={props.size}
      height={props.size}
      className={props.className}
    />
  ),
  Check: (props: { size: number; className?: string }) => (
    <svg
      data-testid="check-icon"
      width={props.size}
      height={props.size}
      className={props.className}
    />
  ),
  ChevronRight: (props: { size: number; className?: string }) => (
    <svg
      data-testid="chevron-right-icon"
      width={props.size}
      height={props.size}
      className={props.className}
    />
  ),
  // The COLLAPSED chevron renders as a solid caret (lucide `Play`,
  // filled) rather than the outline chevron, so collapsed/expanded is carried
  // by glyph shape instead of the rotation alone. The `data-*` markers
  // ChevronToggle sets are forwarded so tests can assert the swap happened.
  Play: (props: { className?: string; 'data-slot'?: string; 'data-solid'?: string }) => (
    <svg
      data-testid="solid-caret-icon"
      data-slot={props['data-slot']}
      data-solid={props['data-solid']}
      className={props.className}
    />
  ),
  Clock: (props: { size: number; className?: string }) => (
    <svg
      data-testid="clock-icon"
      width={props.size}
      height={props.size}
      className={props.className}
    />
  ),
  GripVertical: (props: { size: number }) => (
    <svg data-testid="grip-vertical-icon" width={props.size} height={props.size} />
  ),
  // BlockGutterControls renders MoreVertical on coarse-pointer
  // devices, so the swipe-cue tests below need this icon mocked too.
  MoreVertical: (props: { size?: number; className?: string }) => (
    <svg
      data-testid="more-vertical-icon"
      width={props.size}
      height={props.size}
      className={props.className}
    />
  ),
  Paperclip: (props: { size: number; className?: string }) => (
    <svg
      data-testid="paperclip-icon"
      width={props.size}
      height={props.size}
      className={props.className}
    />
  ),
  Repeat: (props: { size: number; className?: string }) => (
    <svg
      data-testid="repeat-icon"
      width={props.size}
      height={props.size}
      className={props.className}
    />
  ),
  Trash2: (props: { size: number }) => (
    <svg data-testid="trash-icon" width={props.size} height={props.size} />
  ),
  // Structural-swipe affordance icons.
  IndentIncrease: (props: { className?: string }) => (
    <svg data-testid="indent-increase-icon" className={props.className} />
  ),
  IndentDecrease: (props: { className?: string }) => (
    <svg data-testid="indent-decrease-icon" className={props.className} />
  ),
  FileSearch: () => <svg />,
  Loader2: () => <svg />,
  Plus: () => <svg />,
  X: (props: { size: number; className?: string }) => (
    <svg data-testid="x-icon" width={props.size} height={props.size} className={props.className} />
  ),
}))

// Mock AttachmentList to avoid its own hook/tauri dependencies
vi.mock('@/components/attachments/AttachmentList', () => ({
  AttachmentList: ({ blockId }: { blockId: string }) => (
    <div data-testid={`attachment-list-${blockId}`}>AttachmentList</div>
  ),
}))

// Mock BlockContextMenu to avoid importing all its lucide-react icons; portalled, as the real one is
vi.mock('@/components/editor/BlockContextMenu', () => ({
  BlockContextMenu: ({
    onClose,
    blockId,
    actions,
  }: {
    onClose: () => void
    blockId: string
    actions: BlockActions
    position: { x: number; y: number }
  }) =>
    createPortal(
      <div data-testid="block-context-menu" role="menu" aria-label="Block actions">
        <button type="button" role="menuitem" onClick={onClose} data-testid="close-context-menu">
          Close
        </button>
        <span data-testid="context-menu-block-id">{blockId}</span>
        {actions.onInsertEmoji && (
          <button type="button" role="menuitem" onClick={() => actions.onInsertEmoji?.(blockId)}>
            Insert emoji
          </button>
        )}
      </div>,
      document.body,
    ),
}))

// Mock tauri setProperty, getPropertyDef, listAllPagesInSpace
// SortableBlock no longer calls
// listAttachments — the badge count now flows from BatchAttachmentsProvider
// (`useBatchAttachments()?.getCount(blockId)`). Tests render SortableBlock
// without a provider, so attachmentCount falls back to 0 (no paperclip).
const mockSetProperty = vi.fn().mockResolvedValue({})
// `usePropertyDefForEdit` now calls `getPropertyDef(key)`
// which returns the row directly (or null) instead of paging the entire
// vocabulary. The previous `pageOf([def])` / `pageOf([])` envelope helper
// was retired with the migration.
const mockGetPropertyDef = vi.fn().mockResolvedValue(null)
const mockListAllPages = vi.fn().mockResolvedValue([])
// The key-rename path in `BlockPropertyEditor` now reads the OLD
// key's raw typed row via `getProperties` instead of re-writing the
// flattened display string, so it can carry `value_num`/`value_date`/etc.
// to the new key.
const mockGetProperties = vi.fn().mockResolvedValue([])
// The rename's old-key removal and the emptied-chip clear both go out as
// `delete_property`: an all-null `set_property` is only a legal "clear" for the
// four reserved keys (`validate_set_property`, agaric-store/src/op.rs), so a
// user-defined key has to be deleted.
const mockDeleteProperty = vi.fn().mockResolvedValue({})
// The swipe-delete toast's Undo op-log probing (depth computation,
// reversed-ref verification, mis-undo rollback) moved into the undo store's
// `undoDeleteOf` action (see `src/stores/__tests__/undo.test.ts`); SortableBlock
// now just delegates to it, so it no longer needs `listPageHistory` /
// `redoPageOp` mocked here. `loadPageSubtree` is still needed
// for the `PageBlockStoreProvider` mount below.
const mockLoadPageSubtree = vi.fn().mockResolvedValue({ blocks: [] })
// The real (unmocked) `BlockPropertyEditor` rendered inside
// `SortableBlock` now calls `commands.setProperty` from `@/lib/bindings`
// directly instead of the hand-written wrapper. Route the same spy through
// the bindings surface, wrapped in the `{status:'ok', data}` envelope.
// Same for `usePropertyDefForEdit` (also rendered for real
// here), which now calls `commands.getPropertyDef` / `commands.listAllPagesInSpace`.
// `page-blocks`' `load()` moved to
// `commands.loadPageSubtree` the same way; its wire args are
// `(rootBlockId, scope)`.
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      setProperty: (...args: unknown[]) =>
        mockSetProperty(...args).then((data: unknown) => ({ status: 'ok', data })),
      getProperties: (...args: unknown[]) =>
        mockGetProperties(...args).then((data: unknown) => ({ status: 'ok', data })),
      deleteProperty: (...args: unknown[]) =>
        mockDeleteProperty(...args).then((data: unknown) => ({ status: 'ok', data })),
      getPropertyDef: (...args: unknown[]) =>
        mockGetPropertyDef(...args).then((data: unknown) => ({ status: 'ok', data })),
      listReferenceClasses: () => Promise.resolve({ status: 'ok', data: [] }),
      listAllPagesInSpace: (...args: unknown[]) =>
        mockListAllPages(...args).then((data: unknown) => ({ status: 'ok', data })),
      loadPageSubtree: (...args: unknown[]) =>
        mockLoadPageSubtree(...args).then((data: unknown) => ({ status: 'ok', data })),
      // The chips read the space's definitions to mark a value that doesn't fit.
      listPropertyDefs: () =>
        Promise.resolve({
          status: 'ok',
          data: { items: [], next_cursor: null, has_more: false, total_count: null },
        }),
    },
  }
})

// Mock sonner toast
const mockToastError = vi.fn()
vi.mock('sonner', () => ({
  toast: { error: (...args: unknown[]) => mockToastError(...args) },
}))

// #927 f7: capture the swipe-delete undo toast. `notify` is mocked as a
// callable + method bag so SortableBlock's `handleSwipeDelete` can fire the
// "Block deleted — Undo" toast without reaching the (intentionally partial)
// sonner mock above. `vi.hoisted` keeps the spies available to the hoisted
// `vi.mock` factories below.
const { mockNotify, mockPerformActivePageUndo } = vi.hoisted(() => {
  const notifyFn = Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
    loading: vi.fn(),
    promise: vi.fn(),
    custom: vi.fn(),
    dismiss: vi.fn(),
    retry: vi.fn(),
  })
  return {
    mockNotify: notifyFn,
    mockPerformActivePageUndo: vi.fn(() => Promise.resolve(true)),
  }
})
vi.mock('@/lib/notify', () => ({
  notify: mockNotify,
}))

// #927 f7: stub the shared undo helper so the toast's Undo action is
// observable without standing up the page/tab/undo stores.
vi.mock('@/hooks/useUndoShortcuts', () => ({
  performActivePageUndo: () => mockPerformActivePageUndo(),
  useUndoShortcuts: vi.fn(),
}))

// Controlled mock for the swipe-actions hook. Default mirrors the
// "no swipe in progress" state so existing tests that don't care about the
// swipe overlay render exactly as before. Per-test overrides drive the
// progressive-cue assertions further below.
const mockUseBlockSwipeActions = vi.fn((..._args: unknown[]) => ({
  translateX: 0,
  isRevealed: false,
  thresholdCrossed: false,
  gestureIntent: null as 'indent' | 'outdent' | 'delete' | null,
  handlers: { onTouchStart: vi.fn(), onTouchMove: vi.fn(), onTouchEnd: vi.fn() },
  reset: vi.fn(),
}))
vi.mock('@/components/block-tree/use-block-swipe-actions', () => ({
  useBlockSwipeActions: (...args: unknown[]) => mockUseBlockSwipeActions(...args),
}))

import userEvent from '@testing-library/user-event'

import { TestBlockActionsOverride } from '@/components/__tests__/_test-utils/TestBlockActionsOverride'
import type { BlockActions } from '@/components/block-tree/use-block-actions'
import { BlockResolversProvider } from '@/components/block-tree/use-block-resolvers'
import { RestingDayContext } from '@/components/editor/resting-day'
import { SortableBlock } from '@/components/editor/SortableBlock'
import { unresolvedBlockLabel } from '@/lib/block-title'
import { getTodayString } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import { queryClient } from '@/lib/query-client'
import { useBlockStore } from '@/stores/blocks'
import { PageBlockStoreProvider } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

// Create a minimal mock sortable return value
function makeSortable() {
  return {
    attributes: {},
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    transition: undefined,
    isDragging: false,
  }
}

// Create a minimal mock roving editor handle
function makeRovingEditor() {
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

describe('SortableBlock', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Definitions are per space; the block is in the active one.
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  })

  it('renders EditableBlock inside', () => {
    mockUseSortable.mockReturnValue({
      attributes: {},
      listeners: {},
      setNodeRef: vi.fn(),
      transform: null,
      transition: undefined,
      isDragging: false,
    })

    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    expect(screen.getByTestId('editable-block-BLOCK_1')).toBeInTheDocument()
  })

  it('renders drag handle with GripVertical icon', () => {
    mockUseSortable.mockReturnValue({
      attributes: {},
      listeners: {},
      setNodeRef: vi.fn(),
      transform: null,
      transition: undefined,
      isDragging: false,
    })

    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    // Drag handle button exists
    const handle = screen.getByRole('button', { name: /^move/i })
    expect(handle).toBeInTheDocument()

    // GripVertical icon rendered inside
    expect(screen.getByTestId('grip-vertical-icon')).toBeInTheDocument()
  })

  it('leaves an empty place of its own height during drag', () => {
    mockUseSortable.mockReturnValue({
      attributes: {},
      listeners: {},
      setNodeRef: vi.fn(),
      transform: { x: 0, y: 50, scaleX: 1, scaleY: 1 },
      transition: 'transform 200ms ease',
      isDragging: true,
    })

    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const wrapper = container.firstElementChild as HTMLElement
    expect(wrapper.style.opacity).toBe('0')
    expect(wrapper.className).not.toContain('outline-dashed')
  })

  it('applies opacity: 1 when not dragging', () => {
    mockUseSortable.mockReturnValue({
      attributes: {},
      listeners: {},
      setNodeRef: vi.fn(),
      transform: null,
      transition: undefined,
      isDragging: false,
    })

    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const wrapper = container.firstElementChild as HTMLElement
    expect(wrapper.style.opacity).toBe('1')
  })

  it('applies transform style from useSortable', () => {
    mockUseSortable.mockReturnValue({
      attributes: {},
      listeners: {},
      setNodeRef: vi.fn(),
      transform: { x: 0, y: 100, scaleX: 1, scaleY: 1 },
      transition: 'transform 200ms ease',
      isDragging: false,
    })

    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const wrapper = container.firstElementChild as HTMLElement
    expect(wrapper.style.transform).toContain('translate3d')
    expect(wrapper.style.transition).toBe('transform 200ms ease')
  })

  it('passes blockId to useSortable', () => {
    mockUseSortable.mockReturnValue({
      attributes: {},
      listeners: {},
      setNodeRef: vi.fn(),
      transform: null,
      transition: undefined,
      isDragging: false,
    })

    render(
      <SortableBlock
        blockId="MY_BLOCK_ID"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    expect(mockUseSortable).toHaveBeenCalledWith({ id: 'MY_BLOCK_ID' })
  })

  it('names the drag handle with the block’s text', () => {
    mockUseSortable.mockReturnValue({
      attributes: { role: 'button', tabIndex: 0 },
      listeners: {},
      setNodeRef: vi.fn(),
      transform: null,
      transition: undefined,
      isDragging: false,
    })

    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const handle = screen.getByRole('button', {
      name: 'Move EditableBlock',
    })
    expect(handle).toBeInTheDocument()
    expect(handle.tagName.toLowerCase()).toBe('button')
  })
})

describe('SortableBlock gutter button pointer-events', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
  })

  // The desktop drag handle is hidden at rest (opacity-0 / pointer-events-
  // none from GUTTER_BUTTON_BASE) and revealed only on row hover / focus-within /
  // .block-active — same per-block contract as the other gutter controls. The
  // earlier #217-B2 opacity-30 at-rest tweak made a grip visible on every row at
  // all times, which read as "all blocks hovered"; reverted here.
  it('drag handle is hidden at rest and revealed on row hover (per-block contract)', () => {
    render(
      <SortableBlock
        blockId="BLOCK_PE"
        content="pointer-events test"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const dragHandle = screen.getByTestId('drag-handle')
    expect(dragHandle.className).toContain('opacity-0')
    expect(dragHandle.className).toContain('pointer-events-none')
    expect(dragHandle.className).not.toContain('opacity-30')
    expect(dragHandle.className).toContain('group-hover:opacity-100')
    expect(dragHandle.className).toContain('group-hover:pointer-events-auto')
  })

  it('gutter div has relative z-10 so overflowing buttons paint above siblings', () => {
    render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn(), onShowHistory: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_Z"
          content="z-index test"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    const dragHandle = screen.getByTestId('drag-handle')
    const gutterDiv = dragHandle.parentElement as HTMLElement
    expect(gutterDiv.className).toContain('relative')
    expect(gutterDiv.className).toContain('z-10')
  })
})

describe('SortableBlock collapse/expand chevron', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue({
      attributes: {},
      listeners: {},
      setNodeRef: vi.fn(),
      transform: null,
      transition: undefined,
      isDragging: false,
    })
  })

  it('renders ChevronRight when hasChildren is true', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        hasChildren
      />,
    )

    expect(screen.getByTestId('chevron-right-icon')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /collapse children/i })).toBeInTheDocument()
  })

  it('does not render ChevronRight when hasChildren is false', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        hasChildren={false}
      />,
    )

    expect(screen.queryByTestId('chevron-right-icon')).not.toBeInTheDocument()
  })

  it('reserves the control lane (no placeholder span) on leaves so text stays aligned', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        hasChildren={false}
      />,
    )

    // The old aria-hidden `w-5 h-5` placeholder is gone. Alignment now
    // comes from the lane reserving a fixed 2-slot min-width (desktop), with the
    // hover-revealed drag handle filling the text-adjacent slot via justify-end.
    expect(container.querySelector('span.w-5.h-5[aria-hidden]')).not.toBeInTheDocument()
    const lane = container.querySelector('.block-control-lane')
    expect(lane?.className).toContain('min-w-(--block-lane)')
    expect(lane?.className).toContain('justify-end')
  })

  it('applies rotate-90 class when expanded (not collapsed)', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        hasChildren
        isCollapsed={false}
      />,
    )

    const chevron = screen.getByTestId('chevron-right-icon')
    expect(chevron.getAttribute('class')).toContain('rotate-90')
  })

  // Collapsed swaps the glyph for a solid caret. It must NOT also
  // rotate: rotation is the expanded state's cue, and a state signalled by
  // rotation alone is the thing #216 set out to fix.
  it('renders an unrotated solid caret when collapsed (not the outline chevron)', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        hasChildren
        isCollapsed
      />,
    )

    expect(screen.queryByTestId('chevron-right-icon')).not.toBeInTheDocument()
    const caret = screen.getByTestId('solid-caret-icon')
    expect(caret.getAttribute('class')).toContain('fill-current')
    expect(caret.getAttribute('class')).not.toContain('rotate-90')
  })

  it('shows "Collapse children" aria-label when expanded', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        hasChildren
        isCollapsed={false}
      />,
    )

    expect(screen.getByRole('button', { name: 'Collapse children' })).toBeInTheDocument()
  })

  it('shows "Expand children" aria-label when collapsed', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        hasChildren
        isCollapsed
      />,
    )

    expect(screen.getByRole('button', { name: 'Expand children' })).toBeInTheDocument()
  })

  it('calls onToggleCollapse with blockId when chevron is clicked', async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()

    render(
      <TestBlockActionsOverride actions={{ onToggleCollapse: onToggle }}>
        <SortableBlock
          blockId="BLOCK_42"
          content="hello"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
          hasChildren
        />
      </TestBlockActionsOverride>,
    )

    const collapseBtn = screen.getByRole('button', { name: /collapse children/i })
    await user.click(collapseBtn)

    expect(onToggle).toHaveBeenCalledOnce()
    expect(onToggle).toHaveBeenCalledWith('BLOCK_42')
  })
})

describe('SortableBlock task marker', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue({
      attributes: {},
      listeners: {},
      setNodeRef: vi.fn(),
      transform: null,
      transition: undefined,
      isDragging: false,
    })
  })

  it('a plain line has no checkbox, nor room for one, whether todoState is null or undefined', () => {
    for (const todoState of [null, undefined]) {
      const { container, unmount } = render(
        <SortableBlock
          blockId="BLOCK_1"
          content="hello"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
          todoState={todoState}
        />,
      )
      expect(container.querySelector('.task-marker')).not.toBeInTheDocument()
      expect(container.querySelector('.inline-controls')).not.toBeInTheDocument()
      unmount()
    }
  })

  it('renders unchecked checkbox for TODO state', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="TODO"
      />,
    )

    const todoCheckbox = container.querySelector('.task-checkbox-todo')
    expect(todoCheckbox).toBeInTheDocument()
    expect(container.querySelector('.task-checkbox-doing')).not.toBeInTheDocument()
    expect(container.querySelector('.task-checkbox-done')).not.toBeInTheDocument()
  })

  it('renders indeterminate checkbox for DOING state', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="DOING"
      />,
    )

    const doingCheckbox = container.querySelector('.task-checkbox-doing')
    expect(doingCheckbox).toBeInTheDocument()
    expect(container.querySelector('.task-checkbox-todo')).not.toBeInTheDocument()
    expect(container.querySelector('.task-checkbox-done')).not.toBeInTheDocument()
  })

  it('renders checked checkbox with Check icon for DONE state', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="DONE"
      />,
    )

    const doneCheckbox = container.querySelector('.task-checkbox-done')
    expect(doneCheckbox).toBeInTheDocument()
    expect(screen.getByTestId('check-icon')).toBeInTheDocument()
    expect(container.querySelector('.task-checkbox-todo')).not.toBeInTheDocument()
    expect(container.querySelector('.task-checkbox-doing')).not.toBeInTheDocument()
  })

  it('names the checkbox with its state and the block’s text', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="DOING"
      />,
    )

    expect(screen.getByRole('button', { name: 'EditableBlock In progress' })).toBeInTheDocument()
  })

  it('sets DONE when task marker is clicked', async () => {
    const user = userEvent.setup()
    const onSetTodo = vi.fn()

    render(
      <TestBlockActionsOverride actions={{ onSetTodo }}>
        <SortableBlock
          blockId="BLOCK_42"
          content="hello"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
          todoState="TODO"
        />
      </TestBlockActionsOverride>,
    )

    const marker = screen.getByRole('button', { name: /to do$/i })
    await user.click(marker)

    expect(onSetTodo).toHaveBeenCalledOnce()
    expect(onSetTodo).toHaveBeenCalledWith('BLOCK_42', 'DONE')
  })

  it('does not crash when onSetTodo is not provided', async () => {
    const user = userEvent.setup()

    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="TODO"
      />,
    )

    const marker = screen.getByRole('button', { name: /to do$/i })
    // Should not throw
    await user.click(marker)
  })

  it('applies border-muted-foreground class to TODO checkbox', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="TODO"
      />,
    )

    const checkbox = container.querySelector('.task-checkbox-todo')
    expect(checkbox?.getAttribute('class')).toContain('border-muted-foreground')
  })

  it('applies border-task-doing class to DOING checkbox', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="DOING"
      />,
    )

    const checkbox = container.querySelector('.task-checkbox-doing')
    expect(checkbox?.getAttribute('class')).toContain('border-task-doing')
  })

  it('applies border-task-done and bg-task-done class to DONE checkbox', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="DONE"
      />,
    )

    const checkbox = container.querySelector('.task-checkbox-done')
    expect(checkbox?.getAttribute('class')).toContain('border-task-done')
    expect(checkbox?.getAttribute('class')).toContain('bg-task-done')
  })

  it('applies border-task-cancelled class to CANCELLED checkbox', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="CANCELLED"
      />,
    )

    const checkbox = container.querySelector('.task-checkbox-cancelled')
    expect(checkbox).toBeInTheDocument()
    expect(checkbox?.getAttribute('class')).toContain('border-task-cancelled')
    expect(checkbox?.getAttribute('data-testid')).toBe('task-checkbox-cancelled')
  })

  it('applies line-through and the muted text token to content when CANCELLED', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="CANCELLED"
      />,
    )

    const contentWrapper = container.querySelector('.line-through')
    expect(contentWrapper).toBeInTheDocument()
    expect(contentWrapper?.getAttribute('class')).toContain('text-muted-foreground')
    expect(contentWrapper?.getAttribute('class')).not.toContain('opacity-')
  })

  it('does not apply CANCELLED strikethrough when block is focused', () => {
    render(
      <SortableBlock
        blockId="B1"
        content="cancelled task"
        isFocused
        depth={0}
        rovingEditor={makeRovingEditor()}
        todoState="CANCELLED"
      />,
    )
    const editableBlock = screen.getByTestId('editable-block-B1')
    const contentWrapper = editableBlock.parentElement
    expect(contentWrapper?.className).not.toContain('line-through')
    expect(contentWrapper?.className).not.toContain('text-muted-foreground')
  })

  it('applies line-through and the muted text token to content when DONE', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="DONE"
      />,
    )

    // The content wrapper div should have line-through and the muted token
    const contentWrapper = container.querySelector('.line-through')
    expect(contentWrapper).toBeInTheDocument()
    expect(contentWrapper?.getAttribute('class')).toContain('text-muted-foreground')
    expect(contentWrapper?.getAttribute('class')).not.toContain('opacity-')
  })

  it('applies transition classes to task content wrapper', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="DONE"
      />,
    )

    const contentWrapper = container.querySelector('.line-through')
    expect(contentWrapper).toBeInTheDocument()
    expect(contentWrapper?.className).toContain('transition-')
    expect(contentWrapper?.className).toContain('duration-moderate')
  })

  it('does not apply line-through when todoState is not DONE', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="TODO"
      />,
    )

    expect(container.querySelector('.line-through')).not.toBeInTheDocument()
  })

  it('does not apply DONE strikethrough/muting when block is focused', () => {
    render(
      <SortableBlock
        blockId="B1"
        content="done task"
        isFocused
        depth={0}
        rovingEditor={makeRovingEditor()}
        todoState="DONE"
      />,
    )
    // The content wrapper should NOT have line-through when focused
    const editableBlock = screen.getByTestId('editable-block-B1')
    const contentWrapper = editableBlock.parentElement
    expect(contentWrapper?.className).not.toContain('line-through')
    expect(contentWrapper?.className).not.toContain('text-muted-foreground')
    // Transition classes should still be present
    expect(contentWrapper?.className).toContain('transition-')
    expect(contentWrapper?.className).toContain('duration-moderate')
  })

  it('applies DONE strikethrough/muting when block is not focused', () => {
    render(
      <SortableBlock
        blockId="B1"
        content="done task"
        isFocused={false}
        depth={0}
        rovingEditor={makeRovingEditor()}
        todoState="DONE"
      />,
    )
    const editableBlock = screen.getByTestId('editable-block-B1')
    const contentWrapper = editableBlock.parentElement
    expect(contentWrapper?.className).toContain('line-through')
    expect(contentWrapper?.className).toContain('text-muted-foreground')
    // Transition classes should be present
    expect(contentWrapper?.className).toContain('transition-')
    expect(contentWrapper?.className).toContain('duration-moderate')
  })
})

describe('gutter alignment', () => {
  it('gutter container uses items-center for vertical alignment', () => {
    mockUseSortable.mockReturnValue(makeSortable())
    const { container } = render(
      <SortableBlock
        blockId="B1"
        content="test"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        hasChildren
      />,
    )
    const gutter = container.querySelector('.block-control-lane')
    expect(gutter).toBeInTheDocument()
    expect(gutter?.className).toContain('items-center')
  })

  it('inline-controls container uses items-center for vertical alignment', () => {
    mockUseSortable.mockReturnValue(makeSortable())
    const { container } = render(
      <SortableBlock
        blockId="B1"
        content="test"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="TODO"
      />,
    )
    const inlineControls = container.querySelector('.inline-controls')
    expect(inlineControls?.className).toContain('items-center')
  })

  it('drag handle has p-0.5 for alignment', () => {
    mockUseSortable.mockReturnValue(makeSortable())
    render(
      <SortableBlock
        blockId="B1"
        content="test"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )
    const handle = screen.getByRole('button', { name: /^move/i })
    expect(handle.className).toContain('p-0.5')
    expect(handle.className).not.toContain('mt-1')
  })

  it('due date chip does not have mt-1 (alignment via container pt-1)', () => {
    mockUseSortable.mockReturnValue(makeSortable())
    const { container } = render(
      <SortableBlock
        blockId="B1"
        content="test"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        dueDate="2026-12-25"
      />,
    )
    const chip = container.querySelector('.due-date-chip')
    expect(chip?.className).not.toContain('mt-1')
  })
})

// =========================================================================
// Priority badge tests
// =========================================================================

describe('SortableBlock priority badge', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
  })

  it('displays "P1" for priority 1', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        priority="1"
      />,
    )

    const badge = screen.getByRole('button', { name: /priority P1/i })
    expect(badge).toHaveTextContent('P1')
  })

  it('displays "P2" for priority 2', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        priority="2"
      />,
    )

    const badge = screen.getByRole('button', { name: /priority P2/i })
    expect(badge).toHaveTextContent('P2')
  })

  it('displays "P3" for priority 3', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        priority="3"
      />,
    )

    const badge = screen.getByRole('button', { name: /priority P3/i })
    expect(badge).toHaveTextContent('P3')
  })

  it('does not render priority badge when no priority is set', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        priority={null}
      />,
    )

    expect(container.querySelector('.priority-badge')).not.toBeInTheDocument()
  })

  it('calls onTogglePriority with blockId when clicked', async () => {
    const user = userEvent.setup()
    const onTogglePriority = vi.fn()

    render(
      <TestBlockActionsOverride actions={{ onTogglePriority: onTogglePriority }}>
        <SortableBlock
          blockId="BLOCK_42"
          content="hello"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
          priority="1"
        />
      </TestBlockActionsOverride>,
    )

    const badge = screen.getByRole('button', { name: /priority P1/i })
    await user.click(badge)

    expect(onTogglePriority).toHaveBeenCalledOnce()
    expect(onTogglePriority).toHaveBeenCalledWith('BLOCK_42')
  })

  it('does not crash when onTogglePriority is not provided', async () => {
    const user = userEvent.setup()

    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        priority="1"
      />,
    )

    const badge = screen.getByRole('button', { name: /priority P1/i })
    // Should not throw
    await user.click(badge)
  })

  it('applies red styling for priority 1', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        priority="1"
      />,
    )

    const badge = container.querySelector('.priority-badge > span')
    expect(badge?.className).toContain('bg-priority-urgent')
    expect(badge?.className).toContain('text-priority-urgent-foreground')
  })

  it('applies yellow styling for priority 2', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        priority="2"
      />,
    )

    const badge = container.querySelector('.priority-badge > span')
    expect(badge?.className).toContain('bg-priority-high')
    expect(badge?.className).toContain('text-priority-high-foreground')
  })

  it('applies blue styling for priority 3', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        priority="3"
      />,
    )

    const badge = container.querySelector('.priority-badge > span')
    expect(badge?.className).toContain('bg-priority-normal')
    expect(badge?.className).toContain('text-priority-normal-foreground')
  })

  it('does not render priority badge when priority is null (hidden)', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        priority={null}
      />,
    )

    expect(container.querySelector('.priority-badge')).not.toBeInTheDocument()
  })

  it('renders priority badge when priority is set', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        priority="2"
      />,
    )

    const badge = container.querySelector('.priority-badge')
    expect(badge).toBeInTheDocument()
  })

  it('has proper aria-label with priority level when set', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        priority="2"
      />,
    )

    expect(screen.getByRole('button', { name: 'Priority P2. Click to cycle.' })).toBeInTheDocument()
  })

  it('priority badge has correct aria-label for priority 1', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        priority="1"
      />,
    )

    expect(screen.getByRole('button', { name: /Priority P1.*Click to cycle/i })).toBeInTheDocument()
  })

  it('priority badge has correct aria-label for priority 3', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        priority="3"
      />,
    )

    expect(screen.getByRole('button', { name: /Priority P3.*Click to cycle/i })).toBeInTheDocument()
  })

  it('priority badge does not have mt-1 (alignment via container pt-1)', () => {
    const { container } = render(
      <SortableBlock
        blockId="B1"
        content="test"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        priority="1"
      />,
    )

    const badge = container.querySelector('.priority-badge')
    expect(badge?.className).not.toContain('mt-1')
  })
})

// =========================================================================
// Visibility / hover / focus tests
// =========================================================================

describe('SortableBlock visibility controls', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
  })

  it('applies block-active class when isFocused is true', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused
        rovingEditor={makeRovingEditor()}
      />,
    )

    expect(container.firstElementChild?.className).toContain('block-active')
  })

  it('does not apply block-active class when isFocused is false', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    expect(container.firstElementChild?.className).not.toContain('block-active')
  })

  // Drag handle is hidden at rest (opacity-0), revealed only on row hover /
  // focus — not faintly visible on every row (reverts the #217-B2 opacity-30).
  it('drag handle is hidden at rest (opacity-0), revealed on hover', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const handle = screen.getByRole('button', { name: /^move/i })
    expect(handle.className).toContain('opacity-0')
    expect(handle.className).not.toContain('opacity-30')
    expect(handle.className).toContain('group-hover:opacity-100')
  })

  it('drag handle has group-hover:opacity-100 class for hover reveal', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const handle = screen.getByRole('button', { name: /^move/i })
    expect(handle.className).toContain('group-hover:opacity-100')
  })

  it('drag handle has [.block-active_&]:opacity-100 class for focus reveal', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const handle = screen.getByRole('button', { name: /^move/i })
    expect(handle.className).toContain('[.block-active_&]:opacity-100')
  })

  // `block-active` is the gutter-reveal hook on the row; the frame's editing box is the one
  // highlight, with no red accent bar or tint beside it.
  it('focused block: keeps block-active reveal hook, but no red accent bar / sidebar tint', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused
        rovingEditor={makeRovingEditor()}
      />,
    )
    const row = container.querySelector('.sortable-block') as HTMLElement
    expect(row.className).toContain('block-active')
    expect(container.innerHTML).not.toContain('bg-sidebar-accent')
    expect(container.innerHTML).not.toContain('border-l-primary')
  })

  it('unfocused row has no active-row tint', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )
    const row = container.querySelector('.sortable-block') as HTMLElement
    expect(row.className).not.toContain('block-active')
    expect(row.className).not.toContain('bg-muted/50')
  })

  // An EXPANDED parent hides its chevron at rest (children are already
  // visible below; a persistent caret just floats in the empty left gutter). It
  // reveals on the per-block hover / focus-within / .block-active contract, like
  // the gutter controls and zoom bullet.
  it('expanded parent chevron is hover-revealed (opacity-0 at rest)', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        hasChildren
      />,
    )

    const collapseBtn = screen.getByRole('button', { name: /collapse children/i })
    expect(collapseBtn.className).toContain('opacity-0')
    expect(collapseBtn.className).toContain('group-hover:opacity-100')
    expect(collapseBtn.className).toContain('[.block-active_&]:opacity-100')
  })

  // …but a COLLAPSED block keeps its chevron visible at rest: it is the only
  // affordance to reveal the hidden children and carries the collapsed cue.
  it('collapsed block chevron stays visible at rest (no opacity-0 gate)', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        hasChildren
        isCollapsed
      />,
    )

    const collapseBtn = screen.getByRole('button', { name: /expand children/i })
    expect(collapseBtn.className).not.toContain('opacity-0')
    // Carries the non-rotation collapsed cue — a SOLID caret glyph, not the
    // boxed plate (`ring-1` + `bg-muted/60`) it used to draw around the caret.
    expect(collapseBtn.querySelector('[data-testid="solid-caret-icon"]')).toHaveAttribute(
      'data-solid',
      'true',
    )
    expect(collapseBtn.className).not.toContain('ring-1')
    expect(collapseBtn.className).not.toContain('bg-muted')
  })

  it('drag handle has no per-button coarse-pointer classes for touch devices', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const handle = screen.getByRole('button', { name: /^move/i })
    expect(handle.className).not.toContain('max-sm:hidden')
    expect(handle.className).not.toContain('max-sm:flex')
  })

  it('priority badge is not rendered when no priority is set', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        priority={null}
      />,
    )

    expect(container.querySelector('.priority-badge')).not.toBeInTheDocument()
  })

  it('wrapper has group class for group-hover to work', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    expect(container.firstElementChild?.className).toContain('group')
  })
})

// =========================================================================
// Inline controls container tests
// =========================================================================

describe('SortableBlock inline controls', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
  })

  it('has an inline-controls container', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="TODO"
      />,
    )

    expect(container.querySelector('.inline-controls')).toBeInTheDocument()
  })

  it('chevron sits outside the control lane and the inline-controls, after the grip and before the checkbox (#7040)', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="TODO"
        hasChildren
      />,
    )

    // The chevron sits just left of the first glyph, out of the lane, so
    // the grip, the chevron and the checkbox keep their order for the keyboard.
    const lane = container.querySelector('.block-control-lane') as HTMLElement
    const chevron = container.querySelector('.collapse-toggle') as HTMLElement
    const inlineControls = container.querySelector('.inline-controls') as HTMLElement
    expect(lane.querySelector('.collapse-toggle')).not.toBeInTheDocument()
    expect(inlineControls.querySelector('.collapse-toggle')).not.toBeInTheDocument()
    expect(lane.compareDocumentPosition(chevron) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(chevron.compareDocumentPosition(inlineControls) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
  })

  it('checkbox is inside inline-controls', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="TODO"
      />,
    )

    const inlineControls = container.querySelector('.inline-controls')
    const marker = inlineControls?.querySelector('.task-marker')
    expect(marker).toBeInTheDocument()
  })

  it('priority badge is inside the below-block metadata row when set', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        priority="1"
      />,
    )

    // The priority badge moved out of the leading inline controls into the
    // always-visible metadata row below the block text (2026-06-20).
    const metadataRow = container.querySelector('.block-metadata-row')
    const badge = metadataRow?.querySelector('.priority-badge')
    expect(badge).toBeInTheDocument()
    expect(container.querySelector('.inline-controls .priority-badge')).not.toBeInTheDocument()
  })

  it('gutter width is w-[68px]', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const gutter = container.querySelector('.block-control-lane')
    expect(gutter).toBeInTheDocument()
  })

  it('outer wrapper uses gap-1 for uniform spacing between sections', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const wrapper = container.querySelector('.sortable-block')
    expect(wrapper?.className).toContain('gap-1')
  })

  it('gutter holds only the drag handle (no delete button, no spacer) at rest', () => {
    const { container } = render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_1"
          content="hello"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    const gutter = container.querySelector('.block-control-lane')
    // Delete moved to the context menu; the multi-select checkbox is omitted
    // unless a selection is active. So at rest the gutter has exactly one
    // child: the drag handle button.
    const children = gutter?.children
    expect(children?.length).toBe(1)
    expect(children?.[0]?.tagName).toBe('BUTTON')
    expect(children?.[0]).toHaveAttribute('data-testid', 'drag-handle')
  })

  it('inline controls use gap-1 between items', () => {
    const { container } = render(
      <TestBlockActionsOverride actions={{ onTogglePriority: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_1"
          content="hello"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
          todoState="TODO"
          priority="1"
        />
      </TestBlockActionsOverride>,
    )

    const inlineControls = container.querySelector('.inline-controls')
    expect(inlineControls?.className).toContain('gap-1')
  })

  it('alignment handled by items-center instead of per-element mt-1', () => {
    const { container } = render(
      <TestBlockActionsOverride actions={{ onSetTodo: vi.fn(), onTogglePriority: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_1"
          content="hello"
          isFocused
          rovingEditor={makeRovingEditor()}
          todoState="TODO"
          priority="1"
        />
      </TestBlockActionsOverride>,
    )

    const grip = container.querySelector('.drag-handle')
    const checkbox = container.querySelector('.task-marker')
    const badge = container.querySelector('.priority-badge')

    // Individual elements no longer have mt-1 (delete moved to the context menu)
    expect(grip?.className).not.toContain('mt-1')
    expect(checkbox?.className).not.toContain('mt-1')
    expect(badge?.className).not.toContain('mt-1')

    // Containers use items-center instead
    const inlineControls = container.querySelector('.inline-controls')
    expect(inlineControls?.className).toContain('items-center')
  })
})

// =========================================================================
// A11y enhancements tests
// =========================================================================

describe('SortableBlock a11y enhancements', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
  })

  it('chevron has aria-expanded=true when not collapsed', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        hasChildren
        isCollapsed={false}
      />,
    )

    const collapseBtn = screen.getByRole('button', { name: /collapse children/i })
    expect(collapseBtn).toHaveAttribute('aria-expanded', 'true')
  })

  it('chevron has aria-expanded=false when collapsed', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        hasChildren
        isCollapsed
      />,
    )

    const collapseBtn = screen.getByRole('button', { name: /expand children/i })
    expect(collapseBtn).toHaveAttribute('aria-expanded', 'false')
  })

  it('drag handle has focus-ring-visible class', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const handle = screen.getByRole('button', { name: /^move/i })
    // Migrated from the legacy `focus-ring` to canonical `focus-ring-visible`.
    expect(handle.className).toContain('focus-ring-visible')
  })

  it('chevron has focus-visible ring classes', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        hasChildren
      />,
    )

    const collapseBtn = screen.getByRole('button', { name: /collapse children/i })
    expect(collapseBtn.className).toContain('focus-ring-visible')
  })

  it('checkbox has focus-visible ring classes', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="TODO"
      />,
    )

    const marker = screen.getByRole('button', { name: /to do$/i })
    expect(marker.className).toContain('focus-ring-visible')
  })

  it('all buttons have active:scale-95 class', () => {
    render(
      <TestBlockActionsOverride actions={{ onTogglePriority: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_1"
          content="hello"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
          todoState="TODO"
          hasChildren
          priority="1"
        />
      </TestBlockActionsOverride>,
    )

    const handle = screen.getByRole('button', { name: /^move/i })
    const collapseBtn = screen.getByRole('button', { name: /collapse children/i })
    const marker = screen.getByRole('button', { name: /to do$/i })
    const badge = screen.getByRole('button', { name: /priority P1/i })

    for (const btn of [handle, collapseBtn, marker, badge]) {
      expect(btn.className).toContain('active:scale-95')
    }
  })

  it('drag handle has focus-visible:opacity-100 class', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const handle = screen.getByRole('button', { name: /^move/i })
    expect(handle.className).toContain('focus-visible:opacity-100')
  })

  it('has no a11y violations', async () => {
    mockUseSortable.mockReturnValue(makeSortable())

    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello world"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })
})

// =========================================================================
// Long-press gesture & context menu tests
// =========================================================================

describe('SortableBlock long-press and context menu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('a still hold opens the context menu on release, not at the 400ms mark', () => {
    const { container } = render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_1"
          content="hello"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    const wrapper = container.querySelector('.sortable-block') as HTMLElement
    expect(screen.queryByTestId('block-context-menu')).not.toBeInTheDocument()

    fireEvent.touchStart(wrapper, {
      touches: [{ clientX: 100, clientY: 200 }],
    })

    // The hold is recognised at 400ms (the row lifts), but the finger has not
    // decided yet: no menu while it is still down.
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(screen.queryByTestId('block-context-menu')).not.toBeInTheDocument()

    fireEvent.touchEnd(wrapper)
    expect(screen.getByTestId('block-context-menu')).toBeInTheDocument()
  })

  it('touch move beyond threshold cancels long-press', () => {
    const { container } = render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_1"
          content="hello"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    const wrapper = container.querySelector('.sortable-block') as HTMLElement

    // Start touch at (100, 100)
    fireEvent.touchStart(wrapper, {
      touches: [{ clientX: 100, clientY: 100 }],
    })

    // Move beyond threshold (LONG_PRESS_MOVE_THRESHOLD = 5px)
    fireEvent.touchMove(wrapper, {
      touches: [{ clientX: 115, clientY: 100 }], // 15px away
    })

    // Advance past delay
    act(() => {
      vi.advanceTimersByTime(500)
    })
    fireEvent.touchEnd(wrapper)

    // Context menu should NOT appear (gesture was cancelled)
    expect(screen.queryByTestId('block-context-menu')).not.toBeInTheDocument()
  })

  it('touch end before delay clears the long-press timer', () => {
    const { container } = render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_1"
          content="hello"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    const wrapper = container.querySelector('.sortable-block') as HTMLElement

    // Start touch
    fireEvent.touchStart(wrapper, {
      touches: [{ clientX: 100, clientY: 100 }],
    })

    // End touch before delay fires
    fireEvent.touchEnd(wrapper)

    // Advance past delay
    act(() => {
      vi.advanceTimersByTime(500)
    })

    // Context menu should NOT appear
    expect(screen.queryByTestId('block-context-menu')).not.toBeInTheDocument()
  })

  it('right-click opens context menu', () => {
    const { container } = render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_1"
          content="hello"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    const wrapper = container.querySelector('.sortable-block') as HTMLElement

    fireEvent.contextMenu(wrapper, { clientX: 50, clientY: 75 })

    expect(screen.getByTestId('block-context-menu')).toBeInTheDocument()
  })

  it('context menu receives correct blockId', () => {
    const { container } = render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_42"
          content="hello"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    const wrapper = container.querySelector('.sortable-block') as HTMLElement

    fireEvent.contextMenu(wrapper, { clientX: 50, clientY: 75 })

    expect(screen.getByTestId('context-menu-block-id')).toHaveTextContent('BLOCK_42')
  })

  it.each([
    ['hello', true],
    ['{{query tag:work}}', false],
  ])('its menu on a block reading %j offers an emoji: %s', (content, offered) => {
    const { container } = render(
      <TestBlockActionsOverride actions={{ onInsertEmoji: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_1"
          content={content}
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )
    fireEvent.contextMenu(container.querySelector('.sortable-block') as HTMLElement)
    expect(screen.queryByText('Insert emoji') !== null).toBe(offered)
  })

  it('its menu offers no emoji where nothing inserts one', () => {
    const { container } = render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_1"
          content="plain text"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )
    fireEvent.contextMenu(container.querySelector('.sortable-block') as HTMLElement)
    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(screen.queryByText('Insert emoji')).toBeNull()
  })

  describe('where its menu puts an emoji', () => {
    const openMenu = (content: string, onInsertEmoji: BlockActions['onInsertEmoji']) => (
      <TestBlockActionsOverride actions={{ onInsertEmoji }}>
        <SortableBlock
          blockId="BLOCK_1"
          content={content}
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>
    )
    const insert = () => fireEvent.click(screen.getByRole('menuitem', { name: 'Insert emoji' }))

    beforeEach(() => {
      // The pointer is over the third letter of the text.
      document.caretPositionFromPoint = () =>
        ({
          offsetNode: screen.getByTestId('block-static').firstChild as Node,
          offset: 2,
        }) as CaretPosition
    })
    afterEach(() => {
      Reflect.deleteProperty(document, 'caretPositionFromPoint')
    })

    it('is the clicked place in the text, as it reads now', () => {
      const onInsertEmoji = vi.fn()
      const { rerender } = render(openMenu('old text', onInsertEmoji))
      rerender(openMenu('EditableBlock', onInsertEmoji))
      fireEvent.contextMenu(screen.getByTestId('block-static'), { clientX: 50, clientY: 75 })
      insert()
      expect(onInsertEmoji).toHaveBeenCalledExactlyOnceWith('BLOCK_1', {
        textOffset: 2,
        bias: 'before',
      })
    })

    it('is left to the editor for a click beside the text', () => {
      const onInsertEmoji = vi.fn()
      const { container } = render(openMenu('EditableBlock', onInsertEmoji))
      fireEvent.contextMenu(container.querySelector('.sortable-block') as HTMLElement)
      insert()
      expect(onInsertEmoji).toHaveBeenCalledExactlyOnceWith('BLOCK_1', undefined)
    })
  })

  it('context menu closes when onClose callback is triggered', () => {
    const { container } = render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_1"
          content="hello"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    const wrapper = container.querySelector('.sortable-block') as HTMLElement

    fireEvent.contextMenu(wrapper, { clientX: 50, clientY: 75 })
    expect(screen.getByTestId('block-context-menu')).toBeInTheDocument()

    // Click close button (triggers onClose callback via mock boundary)
    fireEvent.click(screen.getByTestId('close-context-menu'))

    expect(screen.queryByTestId('block-context-menu')).not.toBeInTheDocument()
  })
})

// =========================================================================
// Drag-cancels-long-press tests
// =========================================================================

// One hold, then the finger decides: the dnd drag activates at the same 400ms
// as the hold (the lift), a release without moving opens the menu, a move
// after the hold is the drag and opens nothing.
describe('SortableBlock hold: the finger decides', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function renderRow() {
    const makeUi = () => (
      <TestBlockActionsOverride actions={{ onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_1"
          content="hello"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>
    )
    const view = render(makeUi())
    const wrapper = view.container.querySelector('.sortable-block') as HTMLElement
    return { ...view, makeUi, wrapper }
  }

  it('a hold that lifted into a drag still opens the menu when released without moving', () => {
    mockUseSortable.mockReturnValue({ ...makeSortable(), isDragging: false })
    const { wrapper, rerender, makeUi } = renderRow()

    fireEvent.touchStart(wrapper, {
      touches: [{ clientX: 100, clientY: 200 }],
    })
    act(() => {
      vi.advanceTimersByTime(400)
    })
    // dnd-kit activates the drag at the hold (the lift).
    mockUseSortable.mockReturnValue({ ...makeSortable(), isDragging: true })
    rerender(makeUi())
    expect(screen.queryByTestId('block-context-menu')).not.toBeInTheDocument()

    fireEvent.touchEnd(wrapper)
    expect(screen.getByTestId('block-context-menu')).toBeInTheDocument()
  })

  it('a hold followed by a move is a drag: no menu on release', () => {
    mockUseSortable.mockReturnValue({ ...makeSortable(), isDragging: false })
    const { wrapper, rerender, makeUi } = renderRow()

    fireEvent.touchStart(wrapper, {
      touches: [{ clientX: 100, clientY: 200 }],
    })
    act(() => {
      vi.advanceTimersByTime(400)
    })
    mockUseSortable.mockReturnValue({ ...makeSortable(), isDragging: true })
    rerender(makeUi())

    fireEvent.touchMove(wrapper, {
      touches: [{ clientX: 100, clientY: 240 }],
    })
    fireEvent.touchEnd(wrapper)
    expect(screen.queryByTestId('block-context-menu')).not.toBeInTheDocument()
  })

  it('a hold released without moving opens the menu even if no drag activated', () => {
    mockUseSortable.mockReturnValue({ ...makeSortable(), isDragging: false })
    const { wrapper } = renderRow()

    fireEvent.touchStart(wrapper, {
      touches: [{ clientX: 100, clientY: 200 }],
    })
    act(() => {
      vi.advanceTimersByTime(400)
    })
    fireEvent.touchEnd(wrapper)
    expect(screen.getByTestId('block-context-menu')).toBeInTheDocument()
  })
})

// =========================================================================
// Due date chip tests
// =========================================================================

// =========================================================================
// Touch gesture arbitration (findings 33 / 35): once a dnd drag or a fired
// long-press CLAIMS the in-progress touch, the row must stop feeding the
// swipe recognizer — otherwise releasing a horizontal drag (or a post-menu
// drag) also fires indent/outdent/swipe-delete on the same block.
// =========================================================================

describe('SortableBlock touch gesture arbitration (findings 33/35)', () => {
  const swipeOnTouchStart = vi.fn()
  const swipeOnTouchMove = vi.fn()
  const swipeOnTouchEnd = vi.fn()
  const swipeReset = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    // Stable handler spies (the default mock mints fresh fns per render,
    // which would drop calls across re-renders).
    mockUseBlockSwipeActions.mockImplementation((..._args: unknown[]) => ({
      translateX: 0,
      isRevealed: false,
      thresholdCrossed: false,
      gestureIntent: null as 'indent' | 'outdent' | 'delete' | null,
      handlers: {
        onTouchStart: swipeOnTouchStart,
        onTouchMove: swipeOnTouchMove,
        onTouchEnd: swipeOnTouchEnd,
      },
      reset: swipeReset,
    }))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function renderRow() {
    // Build a FRESH element per (re)render — reusing one element reference
    // would let React bail out before `useSortable` is re-read, so the
    // isDragging flip below would never reach the component.
    const actions = { onDelete: vi.fn(), onIndent: vi.fn(), onDedent: vi.fn() }
    // A fresh rovingEditor per element breaks `React.memo` so the flipped
    // `useSortable` mock is actually re-read on rerender (mirrors the #116
    // drag-cancels-long-press tests).
    const makeUi = () => (
      <TestBlockActionsOverride actions={actions}>
        <SortableBlock
          blockId="BLOCK_G"
          content="gesture test"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>
    )
    const view = render(makeUi())
    const wrapper = view.container.querySelector('.sortable-block') as HTMLElement
    return { ...view, makeUi, wrapper }
  }

  it('feeds the swipe recognizer normally while no drag or long-press has claimed the touch', () => {
    mockUseSortable.mockReturnValue(makeSortable())
    const { wrapper } = renderRow()

    fireEvent.touchStart(wrapper, { touches: [{ clientX: 100, clientY: 100 }] })
    fireEvent.touchMove(wrapper, { touches: [{ clientX: 130, clientY: 100 }] })
    fireEvent.touchEnd(wrapper)

    expect(swipeOnTouchStart).toHaveBeenCalledOnce()
    expect(swipeOnTouchMove).toHaveBeenCalledOnce()
    expect(swipeOnTouchEnd).toHaveBeenCalledOnce()
  })

  it('finding 33: a dnd drag activation disarms the swipe recognizer for the rest of the touch', () => {
    mockUseSortable.mockReturnValue({ ...makeSortable(), isDragging: false })
    const { wrapper, rerender, makeUi } = renderRow()

    // Touch lands on the drag activator and holds 250ms — dnd-kit activates.
    fireEvent.touchStart(wrapper, { touches: [{ clientX: 100, clientY: 100 }] })
    expect(swipeOnTouchStart).toHaveBeenCalledOnce()

    mockUseSortable.mockReturnValue({ ...makeSortable(), isDragging: true })
    rerender(makeUi())

    // The drag claimed the gesture: its visual swipe state is reset …
    expect(swipeReset).toHaveBeenCalled()

    // … and the horizontal drag + release never reach the swipe recognizer,
    // so no indent/outdent/delete can fire on top of the drop.
    fireEvent.touchMove(wrapper, { touches: [{ clientX: 36, clientY: 100 }] })
    fireEvent.touchEnd(wrapper)
    expect(swipeOnTouchMove).not.toHaveBeenCalled()
    expect(swipeOnTouchEnd).not.toHaveBeenCalled()
  })

  it('finding 35: the release that opens the menu claims the gesture — it never reaches the swipe recognizer', () => {
    mockUseSortable.mockReturnValue(makeSortable())
    const { wrapper } = renderRow()

    fireEvent.touchStart(wrapper, { touches: [{ clientX: 100, clientY: 100 }] })
    act(() => {
      vi.advanceTimersByTime(400)
    })
    fireEvent.touchEnd(wrapper)
    // The context menu opened at the finger …
    expect(screen.getByTestId('block-context-menu')).toBeInTheDocument()
    // … and the same release did not dispatch the swipe bands.
    expect(swipeOnTouchEnd).not.toHaveBeenCalled()
  })

  it('a claimed gesture does not poison the NEXT touch — a fresh touch feeds the recognizer again', () => {
    mockUseSortable.mockReturnValue(makeSortable())
    const { wrapper } = renderRow()

    // Gesture 1: long-press fires and claims.
    fireEvent.touchStart(wrapper, { touches: [{ clientX: 100, clientY: 100 }] })
    act(() => {
      vi.advanceTimersByTime(400)
    })
    fireEvent.touchEnd(wrapper)
    swipeOnTouchMove.mockClear()
    swipeOnTouchEnd.mockClear()

    // Gesture 2: a plain swipe must work again.
    fireEvent.touchStart(wrapper, { touches: [{ clientX: 100, clientY: 100 }] })
    fireEvent.touchMove(wrapper, { touches: [{ clientX: 60, clientY: 100 }] })
    fireEvent.touchEnd(wrapper)
    expect(swipeOnTouchMove).toHaveBeenCalledOnce()
    expect(swipeOnTouchEnd).toHaveBeenCalledOnce()
  })

  it.each(['menu', 'cancelled drag'])(
    'a second finger does not hand the touch a %s holds back to the swipe recognizer',
    (holder) => {
      mockUseSortable.mockReturnValue(makeSortable())
      const { wrapper, rerender, makeUi } = renderRow()
      const finger = { clientX: 100, clientY: 100 }
      fireEvent.touchStart(wrapper, { touches: [finger] })
      if (holder === 'menu') {
        // Past the hold's tolerance the platform's own long-press opens it.
        fireEvent.touchMove(wrapper, { touches: [{ clientX: 100, clientY: 108 }] })
        fireEvent.contextMenu(wrapper)
        expect(screen.getByTestId('block-context-menu')).toBeInTheDocument()
      } else {
        // Escape ends the drag with the finger still down.
        for (const isDragging of [true, false]) {
          mockUseSortable.mockReturnValue({ ...makeSortable(), isDragging })
          rerender(makeUi())
        }
      }
      swipeOnTouchMove.mockClear()

      fireEvent.touchStart(wrapper, { touches: [finger, { clientX: 200, clientY: 100 }] })
      fireEvent.touchMove(wrapper, { touches: [{ clientX: 180, clientY: 100 }] })
      fireEvent.touchEnd(wrapper)

      expect(swipeOnTouchMove).not.toHaveBeenCalled()
      expect(swipeOnTouchEnd).not.toHaveBeenCalled()
    },
  )

  /** One finger 100 px to the left, starting on `el`. */
  function swipeFrom(el: Element) {
    fireEvent.touchStart(el, { touches: [{ clientX: 200, clientY: 100 }] })
    fireEvent.touchMove(el, { touches: [{ clientX: 100, clientY: 100 }] })
    fireEvent.touchEnd(el)
  }

  it.each([
    ['a grip', 'style', 'touch-action: none'],
    ['the open editor’s text', 'contenteditable', 'true'],
  ])('a swipe that starts on %s never reaches the swipe recognizer', (_name, attribute, value) => {
    mockUseSortable.mockReturnValue(makeSortable())
    const { wrapper } = renderRow()
    const inRow = document.createElement('span')
    inRow.setAttribute(attribute, value)
    wrapper.append(inRow)

    swipeFrom(inRow)
    expect(swipeOnTouchMove).not.toHaveBeenCalled()
    expect(swipeOnTouchEnd).not.toHaveBeenCalled()
    swipeFrom(wrapper)
    expect(swipeOnTouchMove).toHaveBeenCalledOnce()
  })

  it.each([
    ['in the row', true],
    ['behind the row', false],
  ])('a scroller %s, under what the finger hit, takes the swipe: %s', (_name, inside) => {
    mockUseSortable.mockReturnValue(makeSortable())
    const { wrapper } = renderRow()
    const scroller = document.createElement('div')
    scroller.style.touchAction = 'none'
    ;(inside ? wrapper : document.body).append(scroller)
    onTestFinished(() => scroller.remove())
    const under = vi.spyOn(document, 'elementsFromPoint').mockReturnValue([wrapper, scroller])
    onTestFinished(() => under.mockRestore())

    swipeFrom(wrapper)
    expect(under).toHaveBeenCalledWith(200, 100)
    expect(swipeOnTouchMove).toHaveBeenCalledTimes(inside ? 0 : 1)
  })

  // The full-screen viewer is one too: `e2e/phone-swipes.spec.ts` swipes there.
  it('a finger in an overlay the row opened neither swipes it nor opens its menu', () => {
    mockUseSortable.mockReturnValue(makeSortable())
    const { wrapper } = renderRow()
    fireEvent.contextMenu(wrapper)
    const overlay = screen.getByTestId('block-context-menu')
    expect(wrapper).not.toContainElement(overlay)

    swipeFrom(overlay)
    expect(swipeOnTouchStart).not.toHaveBeenCalled()
    expect(swipeOnTouchMove).not.toHaveBeenCalled()
    // Not prevented: the webview's own menu.
    expect(fireEvent.contextMenu(overlay)).toBe(true)
  })

  it('a touch whose start something in the row kept swipes nothing, after a swipe too', () => {
    mockUseSortable.mockReturnValue(makeSortable())
    const { wrapper } = renderRow()
    for (const end of [fireEvent.touchEnd, fireEvent.touchCancel]) {
      fireEvent.touchStart(wrapper, { touches: [{ clientX: 200, clientY: 100 }] })
      end(wrapper)
      swipeOnTouchMove.mockClear()
      fireEvent.touchMove(wrapper, { touches: [{ clientX: 100, clientY: 100 }] })
      expect(swipeOnTouchMove).not.toHaveBeenCalled()
    }
  })

  it('a touch the system takes away puts the row back and ends the hold', () => {
    mockUseSortable.mockReturnValue(makeSortable())
    const { wrapper } = renderRow()

    fireEvent.touchStart(wrapper, { touches: [{ clientX: 100, clientY: 100 }] })
    fireEvent.touchCancel(wrapper)
    expect(swipeReset).toHaveBeenCalledOnce()

    // The hold is over with the touch: a later context menu is not taken for its own.
    act(() => {
      vi.advanceTimersByTime(400)
    })
    fireEvent.contextMenu(wrapper)
    expect(screen.getByTestId('block-context-menu')).toBeInTheDocument()
    expect(swipeOnTouchEnd).not.toHaveBeenCalled()
  })
})

describe('SortableBlock due date chip', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
  })

  it('does not render due date chip when dueDate is null', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        dueDate={null}
      />,
    )

    expect(container.querySelector('.due-date-chip')).not.toBeInTheDocument()
  })

  it('does not render due date chip when dueDate is undefined', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    expect(container.querySelector('.due-date-chip')).not.toBeInTheDocument()
  })

  it('renders due date chip with the flag icon when dueDate is set', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        dueDate="2025-06-15"
      />,
    )

    expect(container.querySelector('.due-date-chip')).toBeInTheDocument()
    expect(screen.getByTestId('flag-icon')).toBeInTheDocument()
  })

  it("on today's page today's chips show only while the block is edited (#7590)", () => {
    const today = getTodayString()
    const block = (isFocused: boolean, day: string | null = today) => (
      <RestingDayContext value={day}>
        <SortableBlock
          blockId="BLOCK_1"
          content="hello"
          isFocused={isFocused}
          rovingEditor={makeRovingEditor()}
          dueDate={today}
          scheduledDate={today}
        />
      </RestingDayContext>
    )
    const { container, rerender } = render(block(false))
    // Nor a row for them, which would leave a gap under the text.
    expect(container.querySelector('.block-metadata-row')).toBeNull()

    rerender(block(true))
    expect(container.querySelector('.due-date-chip')).toHaveTextContent('Today')
    expect(container.querySelector('.scheduled-chip')).toHaveTextContent('Today')

    // Another day's page.
    rerender(block(false, null))
    expect(container.querySelector('.due-date-chip')).toHaveTextContent('Today')
    expect(container.querySelector('.scheduled-chip')).toHaveTextContent('Today')
  })

  it("the keyboard in a row brings back today's chip, and keeps it while the date picker is open (#7590)", async () => {
    const user = userEvent.setup()
    const today = getTodayString()
    const { container } = render(
      <>
        <RestingDayContext value={today}>
          <SortableBlock
            blockId="BLOCK_1"
            content="hello"
            isFocused={false}
            rovingEditor={makeRovingEditor()}
            todoState="TODO"
            dueDate={today}
          />
        </RestingDayContext>
        <div data-editor-portal="">
          <button type="button">In the picker</button>
        </div>
        <button type="button">Elsewhere</button>
      </>,
    )
    const chip = () => container.querySelector('.due-date-chip')
    const marker = screen.getByTestId('task-marker')
    while (document.activeElement !== marker) await user.tab()
    expect(chip()).toHaveTextContent('Today')

    act(() => screen.getByRole('button', { name: 'In the picker' }).focus())
    expect(chip()).toBeInTheDocument()
    act(() => marker.focus())
    act(() => screen.getByRole('button', { name: 'Elsewhere' }).focus())
    expect(chip()).toBeNull()
  })

  it('formats another year’s date as "Mon DD, YYYY"', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        dueDate="2099-12-25"
      />,
    )

    expect(screen.getByText('Dec 25, 2099')).toBeInTheDocument()
  })

  it('has aria-label with formatted date', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        dueDate="2099-07-04"
      />,
    )

    const chip = screen.getByLabelText(/Due Saturday, July 4, 2099/)
    expect(chip).toBeInTheDocument()
  })

  it('due date chip is inside the below-block metadata row', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        dueDate="2025-06-15"
      />,
    )

    const metadataRow = container.querySelector('.block-metadata-row')
    const chip = metadataRow?.querySelector('.due-date-chip')
    expect(chip).toBeInTheDocument()
  })

  it('applies red styling for overdue dates', () => {
    // Use a date far in the past to ensure it's always overdue
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        dueDate="2020-01-01"
      />,
    )

    const chip = container.querySelector('.due-date-chip')
    expect(chip?.className).toContain('bg-alert-error')
    expect(chip?.className).toContain('text-alert-error-foreground')
  })

  it("does not draw a finished task's past due date as overdue", () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="DONE"
        dueDate="2020-01-01"
      />,
    )
    expect(container.querySelector('.due-date-chip')).toHaveClass('bg-chip')
  })

  it('renders a future due date as a neutral chip', () => {
    // Use a date far in the future
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        dueDate="2099-12-31"
      />,
    )

    const chip = container.querySelector('.due-date-chip')
    expect(chip?.className).toContain('bg-chip')
    expect(chip?.className).toContain('text-chip-foreground')
  })

  it('renders due date chip after priority badge when both are set', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        priority="1"
        dueDate="2025-06-15"
      />,
    )

    const metadataRow = container.querySelector('.block-metadata-row')
    const priorityBadge = metadataRow?.querySelector('.priority-badge')
    const dueChip = metadataRow?.querySelector('.due-date-chip')
    expect(priorityBadge).toBeInTheDocument()
    expect(dueChip).toBeInTheDocument()

    // Priority badge should come before due date chip in DOM order
    const children = Array.from(metadataRow?.children ?? [])
    const priorityIdx = children.indexOf(priorityBadge as Element)
    const dueIdx = children.indexOf(dueChip as Element)
    expect(priorityIdx).toBeLessThan(dueIdx)
  })

  it('renders invalid date string as-is without crashing', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        dueDate="not-a-date"
      />,
    )

    const chip = container.querySelector('.due-date-chip')
    expect(chip).toBeInTheDocument()
    expect(chip?.textContent).toContain('not-a-date')
  })

  it('applies amber styling for today due date', () => {
    const now = new Date()
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`

    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        dueDate={todayStr}
      />,
    )

    const chip = container.querySelector('.due-date-chip')
    expect(chip?.className).toContain('bg-date-due')
    expect(chip?.className).toContain('text-date-due-foreground')
  })

  it('renders all three indicators simultaneously', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="TODO"
        priority="1"
        dueDate="2026-06-15"
      />,
    )

    // Task checkbox is visible
    const todoCheckbox = container.querySelector('.task-checkbox-todo')
    expect(todoCheckbox).toBeInTheDocument()

    // Priority badge is visible
    const priorityBadge = container.querySelector('.priority-badge')
    expect(priorityBadge).toBeInTheDocument()

    // Due date chip is visible
    const dueChip = container.querySelector('.due-date-chip')
    expect(dueChip).toBeInTheDocument()
  })

  it('has no a11y violations with all indicators', async () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="TODO"
        priority="1"
        dueDate="2026-06-15"
      />,
    )

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })
})

// =========================================================================
// Scheduled date chip tests
// =========================================================================

describe('SortableBlock scheduled date chip', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
  })

  it('does not render scheduled chip when scheduledDate is null', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        scheduledDate={null}
      />,
    )

    expect(container.querySelector('.scheduled-chip')).not.toBeInTheDocument()
  })

  it('does not render scheduled chip when scheduledDate is undefined', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    expect(container.querySelector('.scheduled-chip')).not.toBeInTheDocument()
  })

  it('renders scheduled chip with the calendar-clock icon when scheduledDate is set', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        scheduledDate="2025-06-15"
      />,
    )

    expect(container.querySelector('.scheduled-chip')).toBeInTheDocument()
    expect(screen.getByTestId('calendar-clock-icon')).toBeInTheDocument()
  })

  it('shows formatted date text with year for another year', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        scheduledDate="2099-12-25"
      />,
    )

    expect(screen.getByText('Dec 25, 2099')).toBeInTheDocument()
  })

  it('has correct aria-label with formatted date', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        scheduledDate="2099-07-04"
      />,
    )

    const chip = screen.getByLabelText(/Scheduled Saturday, July 4, 2099/)
    expect(chip).toBeInTheDocument()
  })

  it('scheduled chip is inside the below-block metadata row', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        scheduledDate="2025-06-15"
      />,
    )

    const metadataRow = container.querySelector('.block-metadata-row')
    const chip = metadataRow?.querySelector('.scheduled-chip')
    expect(chip).toBeInTheDocument()
  })

  // A scheduled date is neutral on a block, in a row and in Week.
  it('renders the scheduled date neutral', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        scheduledDate="2025-06-15"
      />,
    )

    const chip = container.querySelector('.scheduled-chip')
    expect(chip).toHaveClass('bg-chip', 'text-chip-foreground')
  })

  it('renders both due date and scheduled date chips when both are set', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        dueDate="2025-06-15"
        scheduledDate="2025-06-10"
      />,
    )

    expect(container.querySelector('.due-date-chip')).toBeInTheDocument()
    expect(container.querySelector('.scheduled-chip')).toBeInTheDocument()
  })
})

// =========================================================================
// Property chips tests
// =========================================================================

describe('SortableBlock property chips', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
  })

  it('renders property chips when properties are provided', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[
          { key: 'effort', value: '2h' },
          { key: 'assignee', value: 'Alice' },
        ]}
      />,
    )

    expect(screen.getByTestId('property-chip-effort')).toBeInTheDocument()
    expect(screen.getByTestId('property-chip-assignee')).toBeInTheDocument()
    expect(screen.getByTestId('property-chip-effort')).toHaveTextContent('effort:2h')
    expect(screen.getByTestId('property-chip-assignee')).toHaveTextContent('assignee:Alice')
  })

  // Inside the block tree a title lookup that misses answers
  // `[[xxxxxxxx...]]`, which is what every text and select chip used to show.
  it('shows text and select values as stored inside the block tree resolvers', () => {
    render(
      <BlockResolversProvider
        value={{
          resolveBlockTitle: unresolvedBlockLabel,
          resolveTagName: (id) => id,
          resolveBlockStatus: () => 'active',
          resolveTagStatus: () => 'active',
        }}
      >
        <SortableBlock
          blockId="BLOCK_1"
          content="hello"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
          properties={[
            { key: 'context', value: '@office' },
            { key: 'project', value: 'alpha' },
          ]}
        />
      </BlockResolversProvider>,
    )

    expect(screen.getByTestId('property-chip-context')).toHaveTextContent(/^context:@office$/)
    expect(screen.getByTestId('property-chip-project')).toHaveTextContent(/^project:alpha$/)
  })

  it('does not render property chips when properties is undefined', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    expect(container.querySelector('.property-chip')).not.toBeInTheDocument()
  })

  it('does not render property chips when properties is empty', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[]}
      />,
    )

    expect(container.querySelector('.property-chip')).not.toBeInTheDocument()
  })

  it('shows at most 3 property chips', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[
          { key: 'effort', value: '2h' },
          { key: 'assignee', value: 'Alice' },
          { key: 'location', value: 'Office' },
          { key: 'repeat', value: 'weekly' },
        ]}
      />,
    )

    expect(screen.getByTestId('property-chip-effort')).toBeInTheDocument()
    expect(screen.getByTestId('property-chip-assignee')).toBeInTheDocument()
    expect(screen.getByTestId('property-chip-location')).toBeInTheDocument()
    expect(screen.queryByTestId('property-chip-repeat')).not.toBeInTheDocument()
  })

  it('shows overflow "+N" indicator when more than 3 non-repeat properties', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[
          { key: 'effort', value: '2h' },
          { key: 'assignee', value: 'Alice' },
          { key: 'location', value: 'Office' },
          { key: 'context', value: '@phone' },
        ]}
      />,
    )

    expect(screen.getByText('+1')).toBeInTheDocument()
  })

  it('shows correct overflow count for 5 properties (repeat rendered separately)', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[
          { key: 'effort', value: '2h' },
          { key: 'assignee', value: 'Alice' },
          { key: 'location', value: 'Office' },
          { key: 'repeat', value: 'weekly' },
          { key: 'custom', value: 'test' },
        ]}
      />,
    )

    // repeat is rendered as icon, 4 non-repeat properties: 3 shown + 1 overflow
    expect(screen.getByText('+1')).toBeInTheDocument()
    expect(screen.getByTestId('repeat-icon')).toBeInTheDocument()
  })

  it('does not show overflow indicator when 3 or fewer properties', () => {
    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[
          { key: 'effort', value: '2h' },
          { key: 'assignee', value: 'Alice' },
        ]}
      />,
    )

    expect(screen.queryByText(/^\+\d+$/)).not.toBeInTheDocument()
  })

  it('property chips are inside the below-block metadata row', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'effort', value: '2h' }]}
      />,
    )

    const metadataRow = container.querySelector('.block-metadata-row')
    const chip = metadataRow?.querySelector('.property-chip')
    expect(chip).toBeInTheDocument()
  })

  it('does not render created_at or completed_at as inline property chips', () => {
    render(
      <SortableBlock
        blockId="B1"
        content="test block"
        isFocused={false}
        depth={0}
        rovingEditor={makeRovingEditor()}
        properties={[
          { key: 'created_at', value: '2024-01-01' },
          { key: 'completed_at', value: '2024-01-02' },
          { key: 'effort', value: '2h' },
        ]}
      />,
    )
    // created_at and completed_at should be filtered out
    expect(screen.queryByTestId('property-chip-created_at')).not.toBeInTheDocument()
    expect(screen.queryByTestId('property-chip-completed_at')).not.toBeInTheDocument()
    // Other properties should still render
    expect(screen.getByTestId('property-chip-effort')).toBeInTheDocument()
  })
})

// =========================================================================
// Property chip click-to-edit tests
// =========================================================================

describe('SortableBlock property chip click-to-edit', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
    mockSetProperty.mockResolvedValue({})
  })

  it('clicking a property chip shows edit input', async () => {
    const user = userEvent.setup()

    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'effort', value: '2h' }]}
      />,
    )

    // No input initially
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()

    // Click the property chip
    const chip = screen.getByTestId('property-chip-effort')
    await user.click(chip)

    // Input should now be visible with the property value
    const input = screen.getByRole('textbox')
    expect(input).toBeInTheDocument()
    expect(input).toHaveValue('2h')
  })

  it('clicking a select-type property chip shows options dropdown', async () => {
    const user = userEvent.setup()

    // Mock listPropertyDefs to return a select-type definition for 'status'
    mockGetPropertyDef.mockResolvedValue({
      key: 'status',
      value_type: 'select',
      options: JSON.stringify(['Backlog', 'In Progress', 'Done']),
      created_at: '2025-01-01T00:00:00Z',
    })

    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'status', value: 'Backlog' }]}
      />,
    )

    // No dropdown initially
    expect(screen.queryByTestId('select-options-dropdown')).not.toBeInTheDocument()

    // Click the property chip
    const chip = screen.getByTestId('property-chip-status')
    await user.click(chip)

    // Wait for the select options dropdown to appear
    await waitFor(() => {
      expect(screen.getByTestId('select-options-dropdown')).toBeInTheDocument()
    })

    // Options are listbox `role="option"` (not bare `role="button"`)
    expect(screen.getByRole('option', { name: 'Backlog' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'In Progress' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Done' })).toBeInTheDocument()

    // No text input should be shown
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('clicking a select option calls setProperty and closes dropdown', async () => {
    const user = userEvent.setup()

    mockGetPropertyDef.mockResolvedValue({
      key: 'priority_level',
      value_type: 'select',
      options: JSON.stringify(['Low', 'Medium', 'High']),
      created_at: '2025-01-01T00:00:00Z',
    })

    render(
      <SortableBlock
        blockId="BLOCK_42"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'priority_level', value: 'Low' }]}
      />,
    )

    // Click the property chip to open the dropdown
    const chip = screen.getByTestId('property-chip-priority_level')
    await user.click(chip)

    // Wait for the dropdown
    await waitFor(() => {
      expect(screen.getByTestId('select-options-dropdown')).toBeInTheDocument()
    })

    // Options are listbox `role="option"` (not bare `role="button"`)
    const highOption = screen.getByRole('option', { name: 'High' })
    await user.click(highOption)

    // setProperty should have been called with the selected value
    expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_42', 'priority_level', {
      value_text: 'High',
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    })

    // Dropdown should be closed
    expect(screen.queryByTestId('select-options-dropdown')).not.toBeInTheDocument()
  })

  it('highlights the currently selected option in the dropdown', async () => {
    const user = userEvent.setup()

    mockGetPropertyDef.mockResolvedValue({
      key: 'category',
      value_type: 'select',
      options: JSON.stringify(['Bug', 'Feature', 'Chore']),
      created_at: '2025-01-01T00:00:00Z',
    })

    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'category', value: 'Feature' }]}
      />,
    )

    const chip = screen.getByTestId('property-chip-category')
    await user.click(chip)

    await waitFor(() => {
      expect(screen.getByTestId('select-options-dropdown')).toBeInTheDocument()
    })

    // Options are listbox `role="option"` (not bare `role="button"`)
    const featureBtn = screen.getByRole('option', { name: 'Feature' })
    expect(featureBtn.className).toContain('bg-accent')
    expect(featureBtn.className).toContain('font-medium')

    // Other options should NOT have the highlight classes
    const bugBtn = screen.getByRole('option', { name: 'Bug' })
    expect(bugBtn.className).not.toContain('font-medium')
  })

  it('shows text input for non-select property even when defs exist', async () => {
    const user = userEvent.setup()

    // The hook calls `getPropertyDef('effort')` which has no definition;
    // the existing `status` def in the vocabulary should not influence
    // the editor for an unrelated key.
    mockGetPropertyDef.mockImplementation(async (_spaceId: string, key: string) => {
      if (key === 'status') {
        return {
          key: 'status',
          value_type: 'select',
          options: JSON.stringify(['Backlog', 'Done']),
          created_at: '2025-01-01T00:00:00Z',
        }
      }
      return null
    })

    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'effort', value: '2h' }]}
      />,
    )

    const chip = screen.getByTestId('property-chip-effort')
    await user.click(chip)

    // Should show text input, not dropdown, because 'effort' is not a select-type
    await waitFor(() => {
      expect(screen.getByRole('textbox')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('select-options-dropdown')).not.toBeInTheDocument()
  })

  it('property edit popover has role="dialog" when open', async () => {
    const user = userEvent.setup()

    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'effort', value: '2h' }]}
      />,
    )

    // No dialog initially
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // Click the property chip to open the edit popover
    const chip = screen.getByTestId('property-chip-effort')
    await user.click(chip)

    // The popover should now be visible as a dialog (non-modal — no focus trap)
    const dialog = screen.getByRole('dialog')
    expect(dialog).toBeInTheDocument()
    expect(dialog).not.toHaveAttribute('aria-modal')
    expect(dialog).toHaveAttribute('aria-label', 'Edit property')
  })
})

// =========================================================================
// Inline chip edits must use the REAL property definition
//
// The component-level tests in `BlockPropertyEditor.test.tsx` inject
// `valueType` as a hard-coded prop, so they cannot see whether
// `usePropertyDefForEdit` actually resolves it (a constant
// `setValueType('text')` in the hook left every one of them green). These
// tests drive the real `SortableBlock` → `usePropertyDefForEdit` →
// `BlockPropertyEditor` wiring end to end, so the hook's type resolution is
// load-bearing for at least one test.
// =========================================================================

describe('SortableBlock inline chip typed-column wiring (#3275)', () => {
  const numberDef = {
    key: 'estimate',
    value_type: 'number',
    options: null,
    created_at: '2025-01-01T00:00:00Z',
  }
  const dateDef = {
    key: 'deadline',
    value_type: 'date',
    options: null,
    created_at: '2025-01-01T00:00:00Z',
  }

  beforeEach(() => {
    vi.clearAllMocks()
    // Definitions are per space; the block is in the active one.
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    mockUseSortable.mockReturnValue(makeSortable())
    mockSetProperty.mockResolvedValue({})
  })

  afterEach(() => {
    // These tests install per-key implementations; restore the file-wide
    // "no definition for this key" default so later suites are unaffected.
    mockGetPropertyDef.mockReset()
    mockGetPropertyDef.mockResolvedValue(null)
  })

  it('routes a number-typed chip edit into value_num through the real hook', async () => {
    const user = userEvent.setup()
    mockGetPropertyDef.mockImplementation(async (_spaceId: string, key: string) =>
      key === 'estimate' ? numberDef : null,
    )

    render(
      <SortableBlock
        blockId="BLOCK_42"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'estimate', value: '5' }]}
      />,
    )

    await user.click(screen.getByTestId('property-chip-estimate'))
    const input = await screen.findByRole('textbox')
    await waitFor(() => {
      expect(mockGetPropertyDef).toHaveBeenCalledWith('SPACE_1', 'estimate')
    })
    // Flush the definition lookup so the hook has a type for THIS key.
    await act(async () => {})

    fireEvent.change(input, { target: { value: '8' } })
    await act(async () => {
      fireEvent.blur(input)
    })

    // `value_num: 8` is only reachable if the hook resolved 'number'; a
    // hard-coded 'text' would write `value_text: '8'` and null value_num.
    await waitFor(() => {
      expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_42', 'estimate', {
        value_text: null,
        value_num: 8,
        value_date: null,
        value_ref: null,
        value_bool: null,
      })
    })
  })

  it('routes a date-typed chip edit into value_date through the real hook', async () => {
    const user = userEvent.setup()
    mockGetPropertyDef.mockImplementation(async (_spaceId: string, key: string) =>
      key === 'deadline' ? dateDef : null,
    )

    render(
      <SortableBlock
        blockId="BLOCK_42"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'deadline', value: '2026-08-01' }]}
      />,
    )

    await user.click(screen.getByTestId('property-chip-deadline'))
    const input = await screen.findByRole('textbox', { name: 'Type a date' })
    fireEvent.change(input, { target: { value: '2026-09-15' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => {
      expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_42', 'deadline', {
        value_text: null,
        value_num: null,
        value_date: '2026-09-15',
        value_ref: null,
        value_bool: null,
      })
    })
  })

  // Review finding 1 — the live race. Edit a `date` property, then open a
  // `number` property whose definition lookup has not landed yet: the stale
  // 'date' type wrote the number straight into `value_date`.
  //
  // #4009 extends the same scenario past the abort: while the lookup is in
  // flight NOTHING may be written (the original invariant), and when it
  // finally lands the value must go to the column that key's OWN definition
  // names — the typed text is held, not discarded with a toast.
  it('never commits against the previous chip’s type while the new key’s definition is in flight', async () => {
    const user = userEvent.setup()
    // One shared deferred for `estimate`, so the hook's lookup and the
    // commit's own lookup both hang on the SAME pending definition.
    let resolveEstimate: (def: unknown) => void = () => {}
    const estimatePending = new Promise((resolve) => {
      resolveEstimate = resolve
    })
    mockGetPropertyDef.mockImplementation((_spaceId: string, key: string) =>
      key === 'deadline' ? Promise.resolve(dateDef) : estimatePending,
    )

    render(
      <SortableBlock
        blockId="BLOCK_42"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[
          { key: 'deadline', value: '2026-08-01' },
          { key: 'estimate', value: '5' },
        ]}
      />,
    )

    // 1. Edit the date property — the hook resolves 'date'.
    await user.click(screen.getByTestId('property-chip-deadline'))
    await screen.findByRole('textbox')
    await waitFor(() => {
      expect(mockGetPropertyDef).toHaveBeenCalledWith('SPACE_1', 'deadline')
    })
    await act(async () => {})

    // 2. Switch to the number property while its definition is still in
    //    flight, and commit.
    await user.click(screen.getByTestId('property-chip-estimate'))
    const input = await screen.findByRole('textbox')
    fireEvent.change(input, { target: { value: '8' } })
    await act(async () => {
      fireEvent.blur(input)
    })

    // Nothing may be written: not `value_date: '8'` (the stale-type
    // corruption), not `value_text: '8'` either.
    expect(mockSetProperty).not.toHaveBeenCalled()
    // ...and nothing may be LOST either: no failure toast for what is
    // only a lookup that has not come back yet.
    expect(mockNotify.error).not.toHaveBeenCalled()

    // 3. The definition finally lands — and the value the user typed goes to
    //    `estimate`'s own column, not the previous chip's.
    await act(async () => {
      resolveEstimate(numberDef)
    })
    await waitFor(() => {
      expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_42', 'estimate', {
        value_text: null,
        value_num: 8,
        value_date: null,
        value_ref: null,
        value_bool: null,
      })
    })
    expect(mockNotify.error).not.toHaveBeenCalled()
  })
})

// =========================================================================
// Vertical alignment regression tests (#644 task 0b)
// =========================================================================

describe('SortableBlock vertical alignment', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
  })

  it('sortable-block row has gap-1 for uniform inter-section spacing', () => {
    const { container } = render(
      <SortableBlock
        blockId="B1"
        content="test"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )
    const row = container.querySelector('.sortable-block')
    expect(row?.className).toContain('gap-1')
  })

  it('gutter and inline-controls both use items-center for vertical alignment', () => {
    const { container } = render(
      <SortableBlock
        blockId="B1"
        content="test"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="TODO"
        hasChildren
        priority="1"
        dueDate="2026-06-15"
        scheduledDate="2026-06-10"
      />,
    )

    // Find gutter via w-[68px] class selector
    const gutter = container.querySelector('.block-control-lane')
    expect(gutter?.className).toContain('items-center')

    // inline-controls has items-center
    const inlineControls = container.querySelector('.inline-controls')
    expect(inlineControls?.className).toContain('items-center')
  })

  it('no element inside gutter or inline-controls uses mt-1', () => {
    const { container } = render(
      <SortableBlock
        blockId="B1"
        content="test"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        hasChildren
        todoState="TODO"
        priority="1"
        dueDate="2026-06-15"
        scheduledDate="2026-06-10"
        properties={[
          { key: 'repeat', value: '+1w' },
          { key: 'effort', value: '2h' },
        ]}
      />,
    )

    // Check all elements that previously had mt-1
    const dragHandle = container.querySelector('.drag-handle')
    const collapseToggle = container.querySelector('.collapse-toggle')
    const taskMarker = container.querySelector('.task-marker')
    const priorityBadge = container.querySelector('.priority-badge')
    const dueDateChip = container.querySelector('.due-date-chip')
    const scheduledChip = container.querySelector('.scheduled-chip')
    const repeatIndicator = container.querySelector('.repeat-indicator')

    for (const el of [
      dragHandle,
      collapseToggle,
      taskMarker,
      priorityBadge,
      dueDateChip,
      scheduledChip,
      repeatIndicator,
    ]) {
      expect(el).toBeInTheDocument()
      expect(el?.className).not.toContain('mt-1')
    }
  })

  it('chevron icon uses size 14, filling its box short of the first glyph', () => {
    render(
      <SortableBlock
        blockId="B1"
        content="test"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        hasChildren
      />,
    )

    const chevron = screen.getByTestId('chevron-right-icon')
    expect(chevron.classList.contains('h-3.5')).toBe(true)
    expect(chevron.classList.contains('w-3.5')).toBe(true)
  })

  it('inline-controls set an explicit gap (#1968)', () => {
    const { container } = render(
      <SortableBlock
        blockId="B1"
        content="test"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="TODO"
        priority="1"
      />,
    )

    const inlineControls = container.querySelector('.inline-controls')

    // The inline-controls keep their gap-1 rhythm for the task marker.
    expect(inlineControls?.className).toContain('gap-1')
  })

  it('renders all indicators simultaneously without layout issues', () => {
    const { container } = render(
      <SortableBlock
        blockId="B1"
        content="Full indicators"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        hasChildren
        todoState="DOING"
        priority="2"
        dueDate="2026-06-15"
        scheduledDate="2026-06-10"
        properties={[
          { key: 'repeat', value: '+1w' },
          { key: 'effort', value: '2h' },
        ]}
      />,
    )

    // All indicators are rendered
    expect(container.querySelector('.collapse-toggle')).toBeInTheDocument()
    expect(container.querySelector('.task-checkbox-doing')).toBeInTheDocument()
    expect(container.querySelector('.priority-badge')).toBeInTheDocument()
    expect(container.querySelector('.due-date-chip')).toBeInTheDocument()
    expect(container.querySelector('.scheduled-chip')).toBeInTheDocument()
    expect(container.querySelector('.repeat-indicator')).toBeInTheDocument()
    expect(screen.getByTestId('property-chip-effort')).toBeInTheDocument()

    // inline-controls has correct structure
    const inlineControls = container.querySelector('.inline-controls')
    expect(inlineControls?.className).toContain('flex')
    expect(inlineControls?.className).toContain('items-center')
    expect(inlineControls?.className).toContain('gap-1')
  })

  it('has no a11y violations with all alignment changes', async () => {
    const { container } = render(
      <SortableBlock
        blockId="B1"
        content="a11y check"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        hasChildren
        todoState="TODO"
        priority="1"
        dueDate="2026-06-15"
        scheduledDate="2026-06-10"
      />,
    )

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })
})

// =========================================================================
// Due date chip click-to-edit
// =========================================================================

describe('SortableBlock due date chip click-to-edit', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
  })

  // A chip keeps focus where it was, so it opens the picker for its own block
  // through the row's action, not the focus-keyed command bus.
  it.each([
    ['due', '.due-date-chip', { dueDate: '2026-06-15' }],
    ['schedule', '.scheduled-chip', { scheduledDate: '2026-06-10' }],
  ] as const)(
    'clicking the %s chip opens the picker for its own block',
    async (mode, selector, dates) => {
      const user = userEvent.setup()
      const onOpenDatePicker = vi.fn()

      const { container } = render(
        <TestBlockActionsOverride actions={{ onOpenDatePicker }}>
          <SortableBlock
            blockId="BLOCK_1"
            content="hello"
            isFocused={false}
            rovingEditor={makeRovingEditor()}
            {...dates}
          />
        </TestBlockActionsOverride>,
      )

      const chip = container.querySelector(selector) as HTMLElement
      expect(chip).toBeInTheDocument()
      await user.click(chip)

      expect(onOpenDatePicker).toHaveBeenCalledExactlyOnceWith('BLOCK_1', mode)
    },
  )

  it('due date chip has cursor-pointer class', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        dueDate="2026-06-15"
      />,
    )

    const chip = container.querySelector('.due-date-chip')
    expect(chip?.className).toContain('cursor-pointer')
  })

  it('scheduled date chip has cursor-pointer class', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        scheduledDate="2026-06-10"
      />,
    )

    const chip = container.querySelector('.scheduled-chip')
    expect(chip?.className).toContain('cursor-pointer')
  })
})

// =========================================================================
// Property key rename tests
// =========================================================================

describe('SortableBlock property key rename', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
  })

  it('clicking property key label opens key rename input', async () => {
    const user = userEvent.setup()

    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'effort', value: '2h' }]}
      />,
    )

    const keyLabel = screen.getByTestId('property-key-effort')
    await user.click(keyLabel)

    // Popup is portaled to document.body, not inside `container`.
    const keyEditor = document.querySelector('.property-key-editor input')
    expect(keyEditor).toBeInTheDocument()
  })

  it('renaming a property key creates new key and deletes old key', async () => {
    const user = userEvent.setup()
    mockSetProperty.mockResolvedValue({})
    // The rename now reads the OLD key's raw typed row via
    // `getProperties` instead of re-writing the flattened `p.value` string.
    mockGetProperties.mockResolvedValue([
      {
        key: 'effort',
        value_text: '2h',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    ])

    render(
      <SortableBlock
        blockId="BLOCK_42"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'effort', value: '2h' }]}
      />,
    )

    // Click key label to open rename input
    const keyLabel = screen.getByTestId('property-key-effort')
    await user.click(keyLabel)

    // Popup is portaled to document.body, not inside `container`.
    const input = document.querySelector('.property-key-editor input') as HTMLInputElement
    expect(input).toBeInTheDocument()

    // Clear and type new key name
    await user.clear(input)
    await user.type(input, 'duration')

    // Blur to trigger save
    await act(async () => {
      fireEvent.blur(input)
    })

    // One `setProperty` to create the new key, one `deleteProperty` to remove
    // the old one. This used to expect TWO `setProperty` calls, the second an
    // all-null payload — which `validate_set_property` rejects for any
    // non-reserved key ("found 0"), so the second call could only ever fail in
    // production while this assertion passed against an always-ok mock.
    await waitFor(() => {
      expect(mockSetProperty).toHaveBeenCalledTimes(1)
    })
    expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_42', 'duration', {
      value_text: '2h',
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    })
    expect(mockDeleteProperty).toHaveBeenCalledWith('BLOCK_42', 'effort')
    expect(mockToastError).not.toHaveBeenCalled()
  })
})

// =========================================================================
// Ref property picker tests
// =========================================================================

describe('SortableBlock ref property picker', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    queryClient.clear()
    mockUseSortable.mockReturnValue(makeSortable())
    mockSetProperty.mockResolvedValue({})
    // The ref-page fetch (`usePropertyDefForEdit`) requires an active
    // space and short-circuits to an empty list otherwise; seed one so
    // `listAllPagesInSpace` runs and the page picker populates.
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  })

  it('ref property shows page picker instead of text input', async () => {
    const user = userEvent.setup()

    mockGetPropertyDef.mockResolvedValue({
      key: 'related',
      value_type: 'ref',
      options: null,
      created_at: '2025-01-01T00:00:00Z',
    })
    mockListAllPages.mockResolvedValue([
      { id: 'PAGE_1', content: 'Meeting Notes', block_type: 'page' },
      { id: 'PAGE_2', content: 'Project Plan', block_type: 'page' },
    ])

    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'related', value: 'PAGE_1' }]}
      />,
    )

    // No picker initially
    expect(screen.queryByTestId('ref-picker')).not.toBeInTheDocument()

    // Click the property chip
    const chip = screen.getByTestId('property-chip-related')
    await user.click(chip)

    // Wait for the ref picker to appear
    await waitFor(() => {
      expect(screen.getByTestId('ref-picker')).toBeInTheDocument()
    })

    // Should have search input, not a plain text input
    expect(screen.getByTestId('ref-search-input')).toBeInTheDocument()

    // Should show page list
    expect(await screen.findByRole('button', { name: 'Meeting Notes' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Project Plan' })).toBeInTheDocument()

    // No select-options-dropdown or plain text input
    expect(screen.queryByTestId('select-options-dropdown')).not.toBeInTheDocument()
  })

  it('ref picker search filters pages', async () => {
    const user = userEvent.setup()

    mockGetPropertyDef.mockResolvedValue({
      key: 'parent_page',
      value_type: 'ref',
      options: null,
      created_at: '2025-01-01T00:00:00Z',
    })
    mockListAllPages.mockResolvedValue([
      { id: 'PAGE_A', content: 'Alpha Document', block_type: 'page' },
      { id: 'PAGE_B', content: 'Beta Report', block_type: 'page' },
      { id: 'PAGE_C', content: 'Gamma Analysis', block_type: 'page' },
    ])

    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'parent_page', value: '' }]}
      />,
    )

    // Click the property chip
    const chip = screen.getByTestId('property-chip-parent_page')
    await user.click(chip)

    await waitFor(() => {
      expect(screen.getByTestId('ref-picker')).toBeInTheDocument()
    })

    // All three pages visible initially
    expect(await screen.findByRole('button', { name: 'Alpha Document' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Beta Report' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Gamma Analysis' })).toBeInTheDocument()

    // Type in search
    const searchInput = screen.getByTestId('ref-search-input')
    await user.type(searchInput, 'beta')

    // Only Beta Report should remain
    expect(screen.queryByRole('button', { name: 'Alpha Document' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Beta Report' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Gamma Analysis' })).not.toBeInTheDocument()
  })

  it('ref picker selects page and calls setProperty with valueRef', async () => {
    const user = userEvent.setup()

    mockGetPropertyDef.mockResolvedValue({
      key: 'linked',
      value_type: 'ref',
      options: null,
      created_at: '2025-01-01T00:00:00Z',
    })
    mockListAllPages.mockResolvedValue([
      { id: 'PAGE_X', content: 'Design Doc', block_type: 'page' },
      { id: 'PAGE_Y', content: 'Sprint Retro', block_type: 'page' },
    ])

    render(
      <SortableBlock
        blockId="BLOCK_42"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'linked', value: '' }]}
      />,
    )

    // Click the property chip to open picker
    const chip = screen.getByTestId('property-chip-linked')
    await user.click(chip)

    await waitFor(() => {
      expect(screen.getByTestId('ref-picker')).toBeInTheDocument()
    })

    // Click "Sprint Retro"
    const pageBtn = await screen.findByRole('button', { name: 'Sprint Retro' })
    await user.click(pageBtn)

    // setProperty should have been called with valueRef
    expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_42', 'linked', {
      value_text: null,
      value_num: null,
      value_date: null,
      value_ref: 'PAGE_Y',
      value_bool: null,
    })

    // Picker should be closed
    expect(screen.queryByTestId('ref-picker')).not.toBeInTheDocument()
  })

  it('ref picker closes on Escape', async () => {
    const user = userEvent.setup()

    mockGetPropertyDef.mockResolvedValue({
      key: 'source',
      value_type: 'ref',
      options: null,
      created_at: '2025-01-01T00:00:00Z',
    })
    mockListAllPages.mockResolvedValue([{ id: 'PAGE_1', content: 'Some Page', block_type: 'page' }])

    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'source', value: '' }]}
      />,
    )

    // Click the property chip
    const chip = screen.getByTestId('property-chip-source')
    await user.click(chip)

    await waitFor(() => {
      expect(screen.getByTestId('ref-picker')).toBeInTheDocument()
    })

    // Press Escape in the search input
    const searchInput = screen.getByTestId('ref-search-input')
    await user.type(searchInput, '{Escape}')

    // Picker should be dismissed
    await waitFor(() => {
      expect(screen.queryByTestId('ref-picker')).not.toBeInTheDocument()
    })
  })

  it('ref picker shows "No pages found" when search has no matches', async () => {
    const user = userEvent.setup()

    mockGetPropertyDef.mockResolvedValue({
      key: 'ref_prop',
      value_type: 'ref',
      options: null,
      created_at: '2025-01-01T00:00:00Z',
    })
    mockListAllPages.mockResolvedValue([{ id: 'PAGE_1', content: 'Only Page', block_type: 'page' }])

    render(
      <SortableBlock
        blockId="BLOCK_1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'ref_prop', value: '' }]}
      />,
    )

    const chip = screen.getByTestId('property-chip-ref_prop')
    await user.click(chip)

    await waitFor(() => {
      expect(screen.getByTestId('ref-picker')).toBeInTheDocument()
    })

    // Type something that doesn't match any page
    const searchInput = screen.getByTestId('ref-search-input')
    await user.type(searchInput, 'zzzznonexistent')

    // Should show "No pages found"
    expect(await screen.findByText(t('properties.refPickerEmptyTitle'))).toBeInTheDocument()
  })
})

// =========================================================================
// Heading alignment — gutter/inline padding adjusts for headings
// =========================================================================

describe('SortableBlock heading alignment', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
  })

  it('gutter uses items-center for h1 blocks', () => {
    const { container } = render(
      <SortableBlock
        blockId="B1"
        content="# Heading"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="TODO"
      />,
    )
    const gutter = container.querySelector(`.block-control-lane`)
    expect(gutter?.className).toContain('items-center')

    const inlineControls = container.querySelector('.inline-controls')
    expect(inlineControls?.className).toContain('items-center')
  })

  it('gutter uses items-center for h2 blocks', () => {
    const { container } = render(
      <SortableBlock
        blockId="B1"
        content="## Heading"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="TODO"
      />,
    )
    const gutter = container.querySelector(`.block-control-lane`)
    expect(gutter?.className).toContain('items-center')

    const inlineControls = container.querySelector('.inline-controls')
    expect(inlineControls?.className).toContain('items-center')
  })

  it('gutter uses items-center for non-heading blocks', () => {
    const { container } = render(
      <SortableBlock
        blockId="B1"
        content="normal text"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        todoState="TODO"
      />,
    )
    const gutter = container.querySelector(`.block-control-lane`)
    expect(gutter?.className).toContain('items-center')

    const inlineControls = container.querySelector('.inline-controls')
    expect(inlineControls?.className).toContain('items-center')
  })

  it('gutter uses items-center for h3 blocks', () => {
    const { container } = render(
      <SortableBlock
        blockId="B1"
        content="### Heading 3"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )
    const gutter = container.querySelector(`.block-control-lane`)
    expect(gutter?.className).toContain('items-center')
  })
})

// =========================================================================
// Date pill tooltips — title & aria-label attributes
// =========================================================================

describe('SortableBlock date pill labels', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
  })

  it('due date chip has an aria-label', () => {
    const { container } = render(
      <SortableBlock
        blockId="B1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        dueDate="2099-07-04"
      />,
    )
    const chip = container.querySelector('.due-date-chip')
    expect(chip).toBeInTheDocument()
    expect(chip).toHaveAttribute(
      'aria-label',
      expect.stringContaining('Due Saturday, July 4, 2099'),
    )
  })

  it('scheduled date chip has an aria-label', () => {
    const { container } = render(
      <SortableBlock
        blockId="B1"
        content="hello"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        scheduledDate="2099-08-15"
      />,
    )
    const chip = container.querySelector('.scheduled-chip')
    expect(chip).toBeInTheDocument()
    expect(chip).toHaveAttribute(
      'aria-label',
      expect.stringContaining('Scheduled Saturday, August 15, 2099'),
    )
  })
})

describe('SortableBlock mobile gutter hidden', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
  })

  it('drag handle has no per-button coarse-pointer classes (gutter container handles hiding)', () => {
    render(
      <SortableBlock
        blockId="BLOCK_MOBILE"
        content="mobile test"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const dragHandle = screen.getByTestId('drag-handle')
    expect(dragHandle.className).not.toContain('max-sm:hidden')
    expect(dragHandle.className).not.toContain('max-sm:flex')
    expect(dragHandle.className).not.toContain('max-sm:opacity-100')
    expect(dragHandle.className).not.toContain('max-sm:pointer-events-auto')
  })

  // The old 68px gutter collapsed to 0px below `md` to claw back
  // horizontal space on narrow windows. The redesigned lane is already tight
  // (two control slots), and it now also hosts the collapse chevron — which must
  // NOT be clipped away — so the collapse-to-0 behaviour is gone. The lane keeps
  // a stable reserved width instead.
  it('control lane reserves a tight fixed width and no longer collapses below md', () => {
    render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn(), onShowHistory: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_MOBILE"
          content="mobile test"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    const dragHandle = screen.getByTestId('drag-handle')
    const gutterDiv = dragHandle.parentElement as HTMLElement
    expect(gutterDiv.className).toContain('min-w-(--block-lane)')
    expect(gutterDiv.className).not.toContain('max-md:w-0')
    expect(gutterDiv.className).not.toContain('w-[68px]')
  })

  it('outer wrapper has max-sm:items-start for vertical alignment', () => {
    render(
      <SortableBlock
        blockId="BLOCK_MOBILE"
        content="mobile test"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const wrapper = screen.getByTestId('sortable-block')
    expect(wrapper.className).toContain('max-sm:items-start')
  })

  it('content div retains flex-1 min-w-0', () => {
    render(
      <SortableBlock
        blockId="BLOCK_MOBILE"
        content="mobile test"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const editableBlock = screen.getByTestId('editable-block-BLOCK_MOBILE')
    // The content column is now a vertical stack: `editableBlock.parentElement`
    // is the inner line-through wrapper; the `flex-1 min-w-0 flex flex-col`
    // column is its grandparent (which also holds the below-block metadata row).
    const contentColumn = editableBlock.parentElement?.parentElement as HTMLElement
    expect(contentColumn.className).toContain('flex-1')
    expect(contentColumn.className).toContain('min-w-0')
  })
})

// =========================================================================
// Error path tests — invoke rejections
// =========================================================================

describe('SortableBlock error paths', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
    // Seed an active space so the ref-page fetch actually calls
    // `listAllPagesInSpace` (and can exercise its rejection path).
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  })

  // SortableBlock no longer fires
  // `listAttachments` directly. Without a `BatchAttachmentsProvider` the
  // count falls back to 0, so the paperclip and attachment list never
  // render. The IPC-failure path is exercised by useBatchAttachments.test.tsx.
  it('renders without paperclip when no batch attachment provider wraps the block', () => {
    const { container } = render(
      <SortableBlock
        blockId="BLOCK_ERR_1"
        content="attachment error"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    expect(screen.getByTestId('editable-block-BLOCK_ERR_1')).toBeInTheDocument()
    expect(screen.queryByTestId('paperclip-icon')).not.toBeInTheDocument()
    expect(container.querySelector('[data-testid^="attachment-list-"]')).not.toBeInTheDocument()
  })

  it('listPropertyDefs rejection falls back to text input for property editing', async () => {
    const user = userEvent.setup()

    mockGetPropertyDef.mockRejectedValueOnce(new Error('network timeout'))

    render(
      <SortableBlock
        blockId="BLOCK_ERR_2"
        content="prop defs error"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'status', value: 'open' }]}
      />,
    )

    // Click the property chip to trigger listPropertyDefs
    const chip = screen.getByTestId('property-chip-status')
    await user.click(chip)

    // Wait for the rejection to settle and the fallback to appear
    await waitFor(() => {
      expect(mockGetPropertyDef).toHaveBeenCalled()
    })

    // Should fall back to plain text input (no select dropdown, no ref picker)
    const input = screen.getByRole('textbox')
    expect(input).toBeInTheDocument()
    expect(input).toHaveValue('open')
    expect(screen.queryByTestId('select-options-dropdown')).not.toBeInTheDocument()
    expect(screen.queryByTestId('ref-picker')).not.toBeInTheDocument()
  })

  it('a failed page read for a ref property says so, and its picker offers no new page', async () => {
    const user = userEvent.setup()

    // listPropertyDefs succeeds, returning a ref-type definition
    mockGetPropertyDef.mockResolvedValueOnce({
      key: 'related',
      value_type: 'ref',
      options: null,
      created_at: '2025-01-01T00:00:00Z',
    })
    // listAllPagesInSpace rejects
    mockListAllPages.mockRejectedValue(new Error('backend unavailable'))

    render(
      <SortableBlock
        blockId="BLOCK_ERR_3"
        content="ref error"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[{ key: 'related', value: '' }]}
      />,
    )

    // Click the property chip to trigger the effect chain
    const chip = screen.getByTestId('property-chip-related')
    await user.click(chip)

    // Wait for the ref picker to appear (listPropertyDefs succeeded, isRefProp is set)
    await waitFor(() => {
      expect(screen.getByTestId('ref-picker')).toBeInTheDocument()
    })

    await waitFor(() =>
      expect(mockNotify.error).toHaveBeenCalledWith(t('pageProperty.loadPagesFailed')),
    )
    expect(mockListAllPages).toHaveBeenCalledWith({ kind: 'active', space_id: 'SPACE_1' }, null)
    await user.type(screen.getByRole('textbox', { name: t('block.searchPages') }), 'Meet')
    expect(screen.queryByTestId('ref-picker-create-page')).not.toBeInTheDocument()
  })

  // Replaces the previous `listAttachments rejection does not
  // affect other component functionality` test. Without a batch provider
  // the attachment count is 0 (no paperclip); todo/priority/due-date all
  // continue to render normally.
  it('todo, priority and due-date all render when no batch attachment provider wraps the block', async () => {
    const user = userEvent.setup()
    const onSetTodo = vi.fn()

    const { container } = render(
      <TestBlockActionsOverride actions={{ onSetTodo }}>
        <SortableBlock
          blockId="BLOCK_ERR_4"
          content="still works"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
          todoState="TODO"
          priority="1"
          dueDate="2026-12-25"
        />
      </TestBlockActionsOverride>,
    )

    // Task marker still works
    const marker = screen.getByRole('button', { name: /to do$/i })
    await user.click(marker)
    expect(onSetTodo).toHaveBeenCalledWith('BLOCK_ERR_4', 'DONE')

    // Priority badge still renders
    expect(screen.getByRole('button', { name: /priority P1/i })).toBeInTheDocument()

    // Due date chip still renders
    expect(container.querySelector('.due-date-chip')).toBeInTheDocument()
  })

  it('listPropertyDefs rejection after selecting a select-type prop resets to text input', async () => {
    const user = userEvent.setup()

    // First click: listPropertyDefs succeeds with select type
    mockGetPropertyDef.mockResolvedValueOnce({
      key: 'severity',
      value_type: 'select',
      options: JSON.stringify(['Low', 'Medium', 'High']),
      created_at: '2025-01-01T00:00:00Z',
    })

    render(
      <SortableBlock
        blockId="BLOCK_ERR_5"
        content="flip flop"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
        properties={[
          { key: 'severity', value: 'Low' },
          { key: 'effort', value: '3h' },
        ]}
      />,
    )

    // First: click severity chip — should get select dropdown
    const severityChip = screen.getByTestId('property-chip-severity')
    await user.click(severityChip)

    await waitFor(() => {
      expect(screen.getByTestId('select-options-dropdown')).toBeInTheDocument()
    })

    // Options are listbox `role="option"` (not bare `role="button"`)
    await user.click(screen.getByRole('option', { name: 'High' }))
    expect(screen.queryByTestId('select-options-dropdown')).not.toBeInTheDocument()

    // Second: click effort chip but listPropertyDefs now rejects
    mockGetPropertyDef.mockRejectedValueOnce(new Error('transient failure'))

    const effortChip = screen.getByTestId('property-chip-effort')
    await user.click(effortChip)

    // Should fall back to text input
    await waitFor(() => {
      expect(screen.getByRole('textbox')).toBeInTheDocument()
    })
    expect(screen.getByRole('textbox')).toHaveValue('3h')
    expect(screen.queryByTestId('select-options-dropdown')).not.toBeInTheDocument()
    expect(screen.queryByTestId('ref-picker')).not.toBeInTheDocument()
  })
})

describe('responsive layout', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
  })

  it('outer wrapper does not have overflow-hidden', () => {
    render(
      <SortableBlock
        blockId="BLOCK_RESP"
        content="responsive test"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const wrapper = screen.getByTestId('sortable-block')
    expect(wrapper.className).not.toContain('overflow-hidden')
  })
})

describe(' responsive layout', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
  })

  it('outer sortable-block wrapper has min-w-0 so it can shrink inside a flex parent', () => {
    render(
      <SortableBlock
        blockId="BLOCK_UX230"
        content="ux230"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const wrapper = screen.getByTestId('sortable-block')
    expect(wrapper).toHaveClass('min-w-0')
  })

  it('nested block draws no resting indent guide (#5355)', () => {
    render(
      <SortableBlock
        blockId="BLOCK_NESTED"
        content="nested"
        isFocused={false}
        depth={2}
        rovingEditor={makeRovingEditor()}
      />,
    )

    expect(screen.getByTestId('swipe-content').querySelector('.border-l')).toBeNull()
  })

  it('inner swipe-content wrapper has min-w-0 alongside w-full', () => {
    render(
      <SortableBlock
        blockId="BLOCK_UX230"
        content="ux230"
        isFocused={false}
        rovingEditor={makeRovingEditor()}
      />,
    )

    const swipeContent = screen.getByTestId('swipe-content')
    expect(swipeContent).toHaveClass('min-w-0')
    // w-full must stay so the content column still fills horizontally.
    expect(swipeContent).toHaveClass('w-full')
  })

  it('control lane reserves a tight 2-slot width and never collapses (#1968)', () => {
    render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn(), onShowHistory: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_UX230_G"
          content="ux230 gutter"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    // The lane is the parent of the drag handle. It replaces the fixed
    // 68px gutter (+ its responsive collapse) with a tight reserved min-width
    // and stays put at every breakpoint — the chevron lives here and must not be
    // clipped away.
    const dragHandle = screen.getByTestId('drag-handle')
    const gutter = dragHandle.parentElement as HTMLElement
    expect(gutter.className).toContain('min-w-(--block-lane)')
    expect(gutter.className).not.toContain('w-[68px]')
    expect(gutter.className).not.toContain('max-md:w-0')
    expect(gutter.className).not.toContain('max-sm:w-0')
  })
})

// ── #5332 item 10: touch rows — no control lane, the row is the activator ──
//
// On a coarse pointer there is no leading lane and no drag grip: text starts
// where the row starts, a hold anywhere on the row lifts it (dnd-kit's
// TouchSensor is wired to the row's `touchstart`), and a parent's collapse
// chevron sits just left of its text. These tests force coarse-pointer
// (`matchMedia('(pointer: coarse)')` + `maxTouchPoints`), which drives both
// SortableBlock's `isTouchDevice` gate and `useIsTouch`.
describe('SortableBlock touch rows (#5332 item 10)', () => {
  const originalMatchMedia = window.matchMedia

  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(pointer: coarse)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
    // UseIsTouch() also requires navigator.maxTouchPoints > 0; the
    // coarse-pointer alone (a WebKitGTK mouse) would otherwise resolve to fine.
    Object.defineProperty(navigator, 'maxTouchPoints', {
      value: 5,
      writable: true,
      configurable: true,
    })
  })

  afterEach(() => {
    window.matchMedia = originalMatchMedia
    Object.defineProperty(navigator, 'maxTouchPoints', {
      value: 0,
      writable: true,
      configurable: true,
    })
  })

  function renderTouchRow(props: Partial<React.ComponentProps<typeof SortableBlock>> = {}) {
    return render(
      <TestBlockActionsOverride
        actions={{ onDelete: vi.fn(), onShowHistory: vi.fn(), onToggleCollapse: vi.fn() }}
      >
        <SortableBlock
          blockId="BLOCK_TOUCH"
          content="touch row"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
          {...props}
        />
      </TestBlockActionsOverride>,
    )
  }

  it('renders no control lane and no drag grip at rest', () => {
    const { container } = renderTouchRow()
    expect(container.querySelector('.block-control-lane')).not.toBeInTheDocument()
    expect(screen.queryByTestId('drag-handle')).not.toBeInTheDocument()
    expect(container.querySelector('.block-drag-bullet')).not.toBeInTheDocument()
    // The row opens on its frame, where the text column follows the (empty) inline controls.
    const frame = screen.getByTestId('block-frame')
    expect(screen.getByTestId('swipe-content').children[0]).toBe(frame)
    expect(frame.children[0]?.className).toContain('inline-controls')
    expect(frame.children[1]).toBe(screen.getByTestId('block-content'))
  })

  it('the row carries the TouchSensor activator (touchstart), not dnd-kit attributes or keydown', () => {
    const onTouchStart = vi.fn()
    const onKeyDown = vi.fn()
    mockUseSortable.mockReturnValue({
      ...makeSortable(),
      listeners: { onTouchStart, onKeyDown },
      attributes: { 'data-dnd-activator': 'row', role: 'button', tabIndex: 0 } as never,
    })
    renderTouchRow()

    const row = screen.getByTestId('sortable-block')
    fireEvent.touchStart(row, { touches: [{ clientX: 10, clientY: 10 }] })
    expect(onTouchStart).toHaveBeenCalledTimes(1)

    // A keydown bubbling up from the editor must not start a keyboard drag.
    fireEvent.keyDown(row, { key: ' ' })
    expect(onKeyDown).not.toHaveBeenCalled()
    expect(row).not.toHaveAttribute('data-dnd-activator')
    expect(row).not.toHaveAttribute('role')
    expect(row).not.toHaveAttribute('tabindex')
  })

  // While something is selected a tap ticks the row, whatever it lands on.
  it('a tap anywhere on the row toggles it while blocks are being picked, and only then', () => {
    const onSelect = vi.fn()
    const onTextClick = vi.fn()
    render(
      <TestBlockActionsOverride actions={{ onSelect, onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_TOUCH"
          content="touch row"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )
    const text = screen.getByTestId('editable-block-BLOCK_TOUCH')
    text.addEventListener('click', onTextClick)

    fireEvent.click(text)
    // Selected as `Escape` leaves it: the tap still edits.
    act(() => useBlockStore.getState().setSelected(['OTHER']))
    fireEvent.click(text)
    expect(onSelect).not.toHaveBeenCalled()
    expect(onTextClick).toHaveBeenCalledTimes(2)

    act(() => {
      useBlockStore.getState().clearSelected()
      useBlockStore.getState().toggleSelected('OTHER')
    })
    try {
      const reachedText = fireEvent.click(text)
      expect(reachedText).toBe(false)
      expect(onSelect).toHaveBeenCalledExactlyOnceWith('BLOCK_TOUCH', 'toggle')
      expect(onTextClick).toHaveBeenCalledTimes(2)

      // The block menu is a React child of the row, outside it on the page.
      fireEvent.contextMenu(text)
      fireEvent.click(screen.getByTestId('close-context-menu'))
      expect(onSelect).toHaveBeenCalledTimes(1)
    } finally {
      act(() => useBlockStore.getState().clearSelected())
    }
  })

  it('a touch inside the mounted editor does not reach the activator (native selection owns it)', () => {
    const onTouchStart = vi.fn()
    mockUseSortable.mockReturnValue({ ...makeSortable(), listeners: { onTouchStart } })
    renderTouchRow({ isFocused: true })

    const editor = document.createElement('div')
    editor.className = 'ProseMirror'
    editor.setAttribute('contenteditable', 'true')
    screen.getByTestId('editable-block-BLOCK_TOUCH').append(editor)

    fireEvent.touchStart(editor, { touches: [{ clientX: 10, clientY: 10 }] })
    expect(onTouchStart).not.toHaveBeenCalled()
  })

  // On a phone a hold on a `((ref))` chip is the peek's: no menu, no lift.
  it('on a phone, a hold on a block-ref chip reaches neither the drag nor the menu; on the text it does', () => {
    vi.useFakeTimers()
    const narrow = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(400)
    try {
      const onTouchStart = vi.fn()
      mockUseSortable.mockReturnValue({ ...makeSortable(), listeners: { onTouchStart } })
      renderTouchRow()
      // The read-only chip StaticBlock draws (EditableBlock is stubbed here).
      const text = screen.getByTestId('editable-block-BLOCK_TOUCH')
      const chip = document.createElement('span')
      chip.setAttribute('data-type', 'block-ref')
      chip.setAttribute('data-id', '01ARZ3NDEKTSV4RRFFQ69G5FAV')
      text.append(chip)

      fireEvent.touchStart(chip, { touches: [{ clientX: 10, clientY: 10 }] })
      act(() => {
        vi.advanceTimersByTime(400)
      })
      fireEvent.touchEnd(chip)
      expect(onTouchStart).not.toHaveBeenCalled()
      expect(screen.queryByTestId('block-context-menu')).not.toBeInTheDocument()

      fireEvent.touchStart(text, { touches: [{ clientX: 10, clientY: 10 }] })
      act(() => {
        vi.advanceTimersByTime(400)
      })
      fireEvent.touchEnd(text)
      expect(onTouchStart).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId('block-context-menu')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
      narrow.mockRestore()
    }
  })

  it('a hold on the checkbox neither opens the row’s menu nor lifts it', () => {
    vi.useFakeTimers()
    const onTouchStart = vi.fn()
    mockUseSortable.mockReturnValue({ ...makeSortable(), listeners: { onTouchStart } })
    try {
      renderTouchRow({ todoState: 'TODO' })
      const marker = screen.getByTestId('task-marker')
      fireEvent.touchStart(marker, { touches: [{ clientX: 10, clientY: 10 }] })
      act(() => {
        vi.advanceTimersByTime(400)
      })
      fireEvent.touchEnd(marker)
      expect(onTouchStart).not.toHaveBeenCalled()
      expect(screen.queryByTestId('block-context-menu')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it("a parent's collapse chevron comes before the text column; a leaf has none", () => {
    const { unmount } = renderTouchRow({ hasChildren: true })
    const chevron = screen.getByTestId('collapse-toggle')
    const content = screen.getByTestId('swipe-content')
    const textColumn = screen.getByTestId('block-content')
    expect(content.contains(chevron)).toBe(true)
    expect(chevron.compareDocumentPosition(textColumn) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    // Always visible, a 44px hit area, no drag role.
    expect(chevron.className).toContain('touch-hit-area')
    expect(chevron.className).not.toContain('opacity-0')
    expect(chevron.className).not.toContain('touch-none')
    expect(chevron.className).not.toContain('cursor-grab')
    expect(chevron).toHaveAttribute('aria-expanded', 'true')
    unmount()

    renderTouchRow({ hasChildren: false })
    expect(screen.queryByTestId('collapse-toggle')).not.toBeInTheDocument()
  })

  it("on a phone, a top-level parent's chevron ends the row after its checkbox and text, a 44px box; a nested one comes before the text", () => {
    const narrow = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(400)
    try {
      const { unmount } = renderTouchRow({ hasChildren: true, todoState: 'TODO' })
      let chevron = screen.getByTestId('collapse-toggle')
      const marker = screen.getByTestId('task-marker')
      let textColumn = screen.getByTestId('block-content')
      expect(marker.compareDocumentPosition(chevron) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      )
      expect(textColumn.compareDocumentPosition(chevron) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      )
      expect(chevron.className).toContain('touch-target')
      unmount()

      renderTouchRow({ hasChildren: true, depth: 1 })
      chevron = screen.getByTestId('collapse-toggle')
      textColumn = screen.getByTestId('block-content')
      expect(chevron.compareDocumentPosition(textColumn) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      )
      expect(chevron.className).not.toContain('touch-target')
    } finally {
      narrow.mockRestore()
    }
  })

  it('one tap on the touch chevron toggles collapse', () => {
    const onToggleCollapse = vi.fn()
    render(
      <TestBlockActionsOverride actions={{ onToggleCollapse }}>
        <SortableBlock
          blockId="BLOCK_TOUCH"
          content="touch row"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
          hasChildren
        />
      </TestBlockActionsOverride>,
    )
    fireEvent.click(screen.getByTestId('collapse-toggle'))
    expect(onToggleCollapse).toHaveBeenCalledWith('BLOCK_TOUCH')
  })
})

// ── progressive swipe-to-delete cue ─────────────────────────────
//
// The overlay renders only on coarse-pointer devices and only while a
// swipe is in progress. These tests stub `useBlockSwipeActions` so we
// can exercise the visual states deterministically (the hook itself is
// covered by `useBlockSwipeActions.test.ts`).
describe('SortableBlock swipe-to-delete progressive cue', () => {
  const originalMatchMedia = window.matchMedia
  /** Default mock implementation — re-applied in beforeEach to undo per-test overrides. */
  const defaultSwipeReturn = () => ({
    translateX: 0,
    isRevealed: false,
    thresholdCrossed: false,
    gestureIntent: null as 'indent' | 'outdent' | 'delete' | null,
    handlers: { onTouchStart: vi.fn(), onTouchMove: vi.fn(), onTouchEnd: vi.fn() },
    reset: vi.fn(),
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
    mockUseBlockSwipeActions.mockImplementation(defaultSwipeReturn)
    // Force coarse-pointer for the overlay's JS gate (`matchMedia('(pointer: coarse)')`).
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(pointer: coarse)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
    // UseIsTouch() now also requires navigator.maxTouchPoints > 0.
    Object.defineProperty(navigator, 'maxTouchPoints', {
      value: 5,
      writable: true,
      configurable: true,
    })
  })

  afterEach(() => {
    window.matchMedia = originalMatchMedia
    mockUseBlockSwipeActions.mockImplementation(defaultSwipeReturn)
    // Reset so the simulated touch hardware doesn't leak to later tests.
    Object.defineProperty(navigator, 'maxTouchPoints', {
      value: 0,
      writable: true,
      configurable: true,
    })
  })

  it('renders the muted destructive variant while revealed but below threshold', () => {
    mockUseBlockSwipeActions.mockImplementation(() => ({
      translateX: -80,
      isRevealed: true,
      thresholdCrossed: false,
      gestureIntent: 'delete' as const,
      handlers: { onTouchStart: vi.fn(), onTouchMove: vi.fn(), onTouchEnd: vi.fn() },
      reset: vi.fn(),
    }))

    render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_SWIPE"
          content="swipe test"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    const overlay = screen.getByTestId('swipe-delete-action')
    expect(overlay).toHaveAttribute('data-threshold-crossed', 'false')
    // Muted destructive tint — semantic tokens, no hardcoded colors.
    expect(overlay.className).toContain('bg-destructive/10')
    expect(overlay.className).toContain('text-destructive')
    // No "Release to delete" hint until the threshold is crossed.
    expect(screen.queryByTestId('swipe-release-hint')).not.toBeInTheDocument()
  })

  it('the revealed trash button deletes while another block is selected, and ticks nothing', () => {
    mockUseBlockSwipeActions.mockImplementation(() => ({
      translateX: -80,
      isRevealed: true,
      thresholdCrossed: false,
      gestureIntent: 'delete' as const,
      handlers: { onTouchStart: vi.fn(), onTouchMove: vi.fn(), onTouchEnd: vi.fn() },
      reset: vi.fn(),
    }))
    const [onDelete, onSelect] = [vi.fn(), vi.fn()]
    act(() => useBlockStore.getState().toggleSelected('OTHER'))
    try {
      render(
        <TestBlockActionsOverride actions={{ onDelete, onSelect }}>
          <SortableBlock
            blockId="BLOCK_SWIPE"
            content="swipe test"
            isFocused={false}
            rovingEditor={makeRovingEditor()}
          />
        </TestBlockActionsOverride>,
      )
      fireEvent.click(
        within(screen.getByTestId('swipe-delete-action')).getByRole('button', {
          name: t('block.delete'),
        }),
      )
      expect(onDelete).toHaveBeenCalledExactlyOnceWith('BLOCK_SWIPE')
      expect(onSelect).not.toHaveBeenCalled()
    } finally {
      act(() => useBlockStore.getState().clearSelected())
    }
  })

  it("the revealed trash button deletes with the swipe's Undo toast", () => {
    mockUseBlockSwipeActions.mockImplementation(() => ({
      translateX: -80,
      isRevealed: true,
      thresholdCrossed: false,
      gestureIntent: 'delete' as const,
      handlers: { onTouchStart: vi.fn(), onTouchMove: vi.fn(), onTouchEnd: vi.fn() },
      reset: vi.fn(),
    }))
    const onDelete = vi.fn()

    render(
      <TestBlockActionsOverride actions={{ onDelete }}>
        <SortableBlock
          blockId="BLOCK_SWIPE"
          content="swipe test"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )
    const trash = screen.getByRole('button', { name: 'Delete block' })
    expect(trash).toHaveClass('focus-ring-visible')
    fireEvent.click(trash)

    expect(onDelete).toHaveBeenCalledExactlyOnceWith('BLOCK_SWIPE')
    expect(mockNotify).toHaveBeenCalledOnce()
    expect(mockNotify.mock.calls[0]?.[0]).toBe('Block deleted')
  })

  it('switches to the solid destructive variant once the threshold is crossed', () => {
    mockUseBlockSwipeActions.mockImplementation(() => ({
      translateX: -200,
      isRevealed: true,
      thresholdCrossed: true,
      gestureIntent: 'delete' as const,
      handlers: { onTouchStart: vi.fn(), onTouchMove: vi.fn(), onTouchEnd: vi.fn() },
      reset: vi.fn(),
    }))

    render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_SWIPE"
          content="swipe test"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    const overlay = screen.getByTestId('swipe-delete-action')
    expect(overlay).toHaveAttribute('data-threshold-crossed', 'true')
    expect(overlay.className).toContain('bg-destructive')
    expect(overlay.className).toContain('text-destructive-foreground')
    // The muted variant must no longer apply.
    expect(overlay.className).not.toContain('bg-destructive/10')
  })

  it('renders the "Release to delete" hint once the threshold is crossed', () => {
    mockUseBlockSwipeActions.mockImplementation(() => ({
      translateX: -200,
      isRevealed: true,
      thresholdCrossed: true,
      gestureIntent: 'delete' as const,
      handlers: { onTouchStart: vi.fn(), onTouchMove: vi.fn(), onTouchEnd: vi.fn() },
      reset: vi.fn(),
    }))

    render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_SWIPE"
          content="swipe test"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    const hint = screen.getByTestId('swipe-release-hint')
    expect(hint).toBeInTheDocument()
    expect(hint).toHaveTextContent('Release to delete')
  })

  it('gates the release hint behind the coarse-pointer media query', () => {
    mockUseBlockSwipeActions.mockImplementation(() => ({
      translateX: -200,
      isRevealed: true,
      thresholdCrossed: true,
      gestureIntent: 'delete' as const,
      handlers: { onTouchStart: vi.fn(), onTouchMove: vi.fn(), onTouchEnd: vi.fn() },
      reset: vi.fn(),
    }))

    render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_SWIPE"
          content="swipe test"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    const hint = screen.getByTestId('swipe-release-hint')
    // Hidden by default; only revealed under `coarse:`.
    expect(hint.className).toContain('hidden')
    expect(hint.className).toContain('coarse:inline')
  })

  it('does not render the overlay at all on fine-pointer devices', () => {
    // Override the coarse-pointer matchMedia to fine-pointer.
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
    mockUseBlockSwipeActions.mockImplementation(() => ({
      translateX: -200,
      isRevealed: true,
      thresholdCrossed: true,
      gestureIntent: 'delete' as const,
      handlers: { onTouchStart: vi.fn(), onTouchMove: vi.fn(), onTouchEnd: vi.fn() },
      reset: vi.fn(),
    }))

    render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_SWIPE"
          content="swipe test"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    expect(screen.queryByTestId('swipe-delete-action')).not.toBeInTheDocument()
    expect(screen.queryByTestId('swipe-release-hint')).not.toBeInTheDocument()
  })

  // ── #1732: an outdent-band left swipe must NOT show the delete backdrop ──
  it('does not render the destructive delete backdrop when the gesture is an outdent (#1732)', () => {
    mockUseBlockSwipeActions.mockImplementation(() => ({
      // Short left translate (outdent band) — old code showed the red delete
      // backdrop for ANY negative translate; the intent now gates it.
      translateX: -90,
      isRevealed: false,
      thresholdCrossed: false,
      gestureIntent: 'outdent' as const,
      handlers: { onTouchStart: vi.fn(), onTouchMove: vi.fn(), onTouchEnd: vi.fn() },
      reset: vi.fn(),
    }))

    render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn(), onDedent: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_SWIPE"
          content="swipe test"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    // The destructive backdrop is gone…
    expect(screen.queryByTestId('swipe-delete-action')).not.toBeInTheDocument()
    // …and a neutral outdent affordance takes its place.
    const overlay = screen.getByTestId('swipe-outdent-action')
    expect(overlay.className).toContain('bg-ring/10')
    expect(overlay.className).toContain('text-ring')
    expect(overlay.className).not.toContain('bg-destructive')
    expect(screen.getByTestId('swipe-outdent-hint')).toHaveTextContent('Outdent')
  })

  // ── #1748: a right swipe to indent gets a (neutral) affordance ──────────
  it('renders a neutral indent affordance while a right swipe is armed (#1748)', () => {
    mockUseBlockSwipeActions.mockImplementation(() => ({
      translateX: 60,
      isRevealed: false,
      thresholdCrossed: false,
      gestureIntent: 'indent' as const,
      handlers: { onTouchStart: vi.fn(), onTouchMove: vi.fn(), onTouchEnd: vi.fn() },
      reset: vi.fn(),
    }))

    render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn(), onIndent: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_SWIPE"
          content="swipe test"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    const overlay = screen.getByTestId('swipe-indent-action')
    // Blue gesture backdrop on the left edge — not the destructive delete cue.
    expect(overlay.className).toContain('bg-ring/10')
    expect(overlay.className).toContain('text-ring')
    expect(overlay.className).toContain('left-0')
    expect(screen.getByTestId('swipe-indent-hint')).toHaveTextContent('Indent')
    // The delete backdrop is not rendered for a right (indent) swipe.
    expect(screen.queryByTestId('swipe-delete-action')).not.toBeInTheDocument()
  })

  it('gates the structural-swipe hints behind the coarse-pointer media query', () => {
    mockUseBlockSwipeActions.mockImplementation(() => ({
      translateX: 60,
      isRevealed: false,
      thresholdCrossed: false,
      gestureIntent: 'indent' as const,
      handlers: { onTouchStart: vi.fn(), onTouchMove: vi.fn(), onTouchEnd: vi.fn() },
      reset: vi.fn(),
    }))

    render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn(), onIndent: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_SWIPE"
          content="swipe test"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )

    const hint = screen.getByTestId('swipe-indent-hint')
    expect(hint.className).toContain('hidden')
    expect(hint.className).toContain('coarse:inline')
  })
})

// ── #927 f7: swipe-to-delete shows a recoverable "Undo" toast ───────────
//
// A 200 px left-swipe auto-deletes with no confirm (intentional — a blocking
// dialog is worse on mobile). The safety net is a Gmail-style undo toast whose
// action replays the same page-op undo as Ctrl+Z. `useBlockSwipeActions` is
// mocked, so we capture the `onDelete` callback SortableBlock hands it
// (`handleSwipeDelete`) and invoke it directly — that is the exact code path
// the real hook runs at the auto-delete threshold.
describe('SortableBlock swipe-to-delete undo toast (#927 f7)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
    mockUseBlockSwipeActions.mockImplementation((..._args: unknown[]) => ({
      translateX: 0,
      isRevealed: false,
      thresholdCrossed: false,
      gestureIntent: null as 'indent' | 'outdent' | 'delete' | null,
      handlers: { onTouchStart: vi.fn(), onTouchMove: vi.fn(), onTouchEnd: vi.fn() },
      reset: vi.fn(),
    }))
  })

  /** Render SortableBlock and return the `handleSwipeDelete` it passed to the hook. */
  function renderAndGetSwipeDelete(onDelete: (id: string) => void): () => void {
    render(
      <TestBlockActionsOverride actions={{ onDelete }}>
        <SortableBlock
          blockId="BLOCK_SWIPE"
          content="swipe test"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )
    // The hook is called with `handleSwipeDelete` as its sole argument.
    const lastCall = mockUseBlockSwipeActions.mock.calls.at(-1)
    const swipeDelete = lastCall?.[0]
    expect(typeof swipeDelete).toBe('function')
    return swipeDelete as () => void
  }

  it('deletes the block AND shows a "Block deleted" toast with an Undo action', () => {
    const onDelete = vi.fn()
    const handleSwipeDelete = renderAndGetSwipeDelete(onDelete)

    act(() => {
      handleSwipeDelete()
    })

    // The block is still deleted immediately (no blocking confirm).
    expect(onDelete).toHaveBeenCalledOnce()
    expect(onDelete).toHaveBeenCalledWith('BLOCK_SWIPE')

    // A toast was surfaced with an action button.
    expect(mockNotify).toHaveBeenCalledOnce()
    const [message, opts] = mockNotify.mock.calls[0] as [
      string,
      { action?: { onClick?: () => void } },
    ]
    expect(message).toBe('Block deleted')
    expect(opts?.action).toBeDefined()
    expect(typeof opts.action?.onClick).toBe('function')
  })

  it("the toast's Undo action invokes the shared page-op undo", () => {
    const onDelete = vi.fn()
    const handleSwipeDelete = renderAndGetSwipeDelete(onDelete)

    act(() => {
      handleSwipeDelete()
    })

    const opts = mockNotify.mock.calls[0]?.[1] as { action: { onClick: () => void } }
    expect(mockPerformActivePageUndo).not.toHaveBeenCalled()

    // Simulate the user tapping "Undo".
    act(() => {
      opts.action.onClick()
    })

    expect(mockPerformActivePageUndo).toHaveBeenCalledOnce()
  })

  it('does nothing (no toast, no undo) when onDelete is not provided', () => {
    render(
      <TestBlockActionsOverride actions={{}}>
        <SortableBlock
          blockId="BLOCK_SWIPE"
          content="swipe test"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )
    const swipeDelete = mockUseBlockSwipeActions.mock.calls.at(-1)?.[0] as () => void

    act(() => {
      swipeDelete()
    })

    expect(mockNotify).not.toHaveBeenCalled()
    expect(mockPerformActivePageUndo).not.toHaveBeenCalled()
  })
})

// ── Finding 42 / #2901: the swipe-delete toast Undo must target the DELETE op ─
//
// Tapping the toast first blurs a dirty editor, whose flush lands a fresh
// edit_block op ON TOP of the delete. The old positional depth-0 group undo
// (`performActivePageUndo`) then reversed the user's typed edit (or grouped
// the edit + delete and reverted both). The fix pins the undo to the delete
// op — but #2901 moved that op-log probing (depth computation, reversed-ref
// verification, mis-undo rollback, `onNewAction` bookkeeping) wholesale into
// the undo store's `undoDeleteOf` action (covered directly, with mocked IPC,
// in `src/stores/__tests__/undo.test.ts`). SortableBlock's own contract is now
// just the wiring: WITH a pageId, tapping Undo delegates to
// `useUndoStore.getState().undoDeleteOf(pageId, blockId, reloadPage)` instead
// of the shared positional `performActivePageUndo` (that fallback path is
// covered by the "#927 f7" describe block above, whose no-pageId render still
// asserts it). The third argument is a `reloadPage` callback — `undo.ts`
// deliberately does not import `getPageStore` itself (that would close an
// `undo.ts <-> page-blocks.ts` module cycle), so SortableBlock
// supplies it: `() => getPageStore(pageId)?.getState().load()`.
describe('SortableBlock swipe-delete toast Undo delegates to the undo store (finding 42 / #2901)', () => {
  const originalUndoDeleteOf = useUndoStore.getState().undoDeleteOf

  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
    mockUseBlockSwipeActions.mockImplementation((..._args: unknown[]) => ({
      translateX: 0,
      isRevealed: false,
      thresholdCrossed: false,
      gestureIntent: null as 'indent' | 'outdent' | 'delete' | null,
      handlers: { onTouchStart: vi.fn(), onTouchMove: vi.fn(), onTouchEnd: vi.fn() },
      reset: vi.fn(),
    }))
    mockLoadPageSubtree.mockResolvedValue({ blocks: [] })
  })

  afterEach(() => {
    useUndoStore.setState({ ...useUndoStore.getState(), undoDeleteOf: originalUndoDeleteOf })
  })

  /** Render inside a page store (pageId PAGE_1) and tap the toast's Undo. */
  function renderAndSwipeDelete(): { tapUndo: () => void; onDelete: ReturnType<typeof vi.fn> } {
    const onDelete = vi.fn()
    render(
      <PageBlockStoreProvider pageId="PAGE_1">
        <TestBlockActionsOverride actions={{ onDelete }}>
          <SortableBlock
            blockId="BLOCK_SWIPE"
            content="swipe test"
            isFocused={false}
            rovingEditor={makeRovingEditor()}
          />
        </TestBlockActionsOverride>
      </PageBlockStoreProvider>,
    )
    const swipeDelete = mockUseBlockSwipeActions.mock.calls.at(-1)?.[0] as () => void
    act(() => {
      swipeDelete()
    })
    const opts = mockNotify.mock.calls[0]?.[1] as { action: { onClick: () => void } }
    expect(typeof opts?.action?.onClick).toBe('function')
    return { tapUndo: opts.action.onClick, onDelete }
  }

  it("tapping Undo calls the undo store's undoDeleteOf with the page and block ids", async () => {
    const mockUndoDeleteOf = vi.fn().mockResolvedValue(undefined)
    useUndoStore.setState({ ...useUndoStore.getState(), undoDeleteOf: mockUndoDeleteOf })

    const { tapUndo } = renderAndSwipeDelete()
    await act(async () => {
      tapUndo()
    })

    expect(mockUndoDeleteOf).toHaveBeenCalledExactlyOnceWith(
      'PAGE_1',
      'BLOCK_SWIPE',
      expect.any(Function),
    )
    // The old positional depth-0 group undo must NOT run — the store owns the
    // targeted-undo semantics now.
    expect(mockPerformActivePageUndo).not.toHaveBeenCalled()
  })

  // Proves the `reloadPage` callback SortableBlock supplies is actually wired
  // to the live page store's `load()` — not a stub. `undo.ts` can't call
  // `getPageStore` itself (would close the `undo.ts <-> page-blocks.ts` cycle
  // this refactor exists to avoid), so this is the only place the
  // real wiring is exercised end-to-end.
  it('the reloadPage callback passed to undoDeleteOf reloads the real page store', async () => {
    const mockUndoDeleteOf = vi.fn().mockResolvedValue(undefined)
    useUndoStore.setState({ ...useUndoStore.getState(), undoDeleteOf: mockUndoDeleteOf })

    const { tapUndo } = renderAndSwipeDelete()
    await act(async () => {
      tapUndo()
    })

    const reloadPage = mockUndoDeleteOf.mock.calls[0]?.[2] as () => void | Promise<void>
    expect(typeof reloadPage).toBe('function')
    mockLoadPageSubtree.mockClear()

    await act(async () => {
      await reloadPage()
    })

    expect(mockLoadPageSubtree).toHaveBeenCalledWith('PAGE_1', expect.anything())
  })

  it('does not swallow a rejected undoDeleteOf (the store owns its own error handling)', async () => {
    const mockUndoDeleteOf = vi.fn().mockRejectedValue(new Error('should not happen'))
    useUndoStore.setState({ ...useUndoStore.getState(), undoDeleteOf: mockUndoDeleteOf })

    const { tapUndo } = renderAndSwipeDelete()
    // `handleSwipeDelete`'s onClick fires `void undoDeleteOf(...)` — it must
    // not throw synchronously even if the store's promise later rejects.
    expect(() => {
      act(() => {
        tapUndo()
      })
    }).not.toThrow()

    expect(mockUndoDeleteOf).toHaveBeenCalledExactlyOnceWith(
      'PAGE_1',
      'BLOCK_SWIPE',
      expect.any(Function),
    )
  })
})

// ── #1018: selection toggles must NOT cascade re-renders across rows ────────
//
// Regression guard for the O(N) re-render cascade. Before the fix every
// `SortableBlock` subscribed to the WHOLE `selectedBlockIds` array; because
// each toggle produces a fresh array reference, every row re-rendered on any
// single block's selection toggle. The fix pushes that subscription down into
// `BlockContextMenu` (the sole consumer, mounted only while open), so a row
// only re-renders when ITS OWN inputs change.
describe('SortableBlock selection re-render isolation (#1018)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Reset the global selection store between tests.
    act(() => {
      useBlockStore.getState().clearSelected()
    })
    mockUseSortable.mockReturnValue(makeSortable())
  })

  it('does NOT re-render an unrelated row when another block is toggled into the selection', () => {
    // Pre-seed a selection so the children's `hasSelection = length > 0`
    // boolean (BlockGutterControls / BlockInlineControls subscribe to it) is
    // ALREADY true. This isolates the bug — a fresh `selectedBlockIds`
    // ARRAY reference per toggle cascading to every row — from the legitimate
    // one-time `length > 0` flip on the very first selection.
    act(() => {
      useBlockStore.getState().setSelected(['EXISTING'])
    })

    let rowCommits = 0
    const onRowCommit = () => {
      rowCommits++
    }

    render(
      <TestBlockActionsOverride actions={{}}>
        <Profiler id="row-OTHER" onRender={onRowCommit}>
          <SortableBlock
            blockId="OTHER"
            content="unrelated row"
            isFocused={false}
            rovingEditor={makeRovingEditor()}
          />
        </Profiler>
      </TestBlockActionsOverride>,
    )

    // Initial mount commit(s).
    const commitsAfterMount = rowCommits
    expect(commitsAfterMount).toBeGreaterThan(0)

    // Toggle DIFFERENT blocks in/out of the selection. `length > 0` stays true
    // throughout, so the only thing that changes is the array reference. With
    // the old full-array subscription each toggle re-rendered the "OTHER" row;
    // with the fix it must not. Exercise several toggles — the original cascade
    // scaled with the number of toggles.
    act(() => {
      useBlockStore.getState().toggleSelected('SOMEONE_ELSE')
    })
    expect(useBlockStore.getState().selectedBlockIds).toEqual(['EXISTING', 'SOMEONE_ELSE'])

    act(() => {
      useBlockStore.getState().toggleSelected('YET_ANOTHER')
    })
    expect(useBlockStore.getState().selectedBlockIds).toEqual([
      'EXISTING',
      'SOMEONE_ELSE',
      'YET_ANOTHER',
    ])

    act(() => {
      useBlockStore.getState().toggleSelected('SOMEONE_ELSE')
    })
    expect(useBlockStore.getState().selectedBlockIds).toEqual(['EXISTING', 'YET_ANOTHER'])

    // The unrelated row committed ZERO additional times across all toggles —
    // the array-reference cascade is gone.
    expect(rowCommits).toBe(commitsAfterMount)
  })

  it('exposes a referentially-stable view to a row: toggling others does not change this row’s props', () => {
    // The row's own visual selection arrives via the `isSelected` prop, not a
    // store subscription. Re-rendering with the SAME isSelected after an
    // unrelated toggle must be a no-op for the memoized component — proven by
    // the EditableBlock mock not re-mounting / the testid staying identical.
    const { rerender } = render(
      <TestBlockActionsOverride actions={{}}>
        <SortableBlock
          blockId="ROW_A"
          content="row a"
          isFocused={false}
          isSelected={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )
    expect(screen.getByTestId('editable-block-ROW_A')).toBeInTheDocument()

    act(() => {
      useBlockStore.getState().toggleSelected('ROW_B')
    })

    // Re-render with identical props (parent re-render). Memo holds; no throw.
    rerender(
      <TestBlockActionsOverride actions={{}}>
        <SortableBlock
          blockId="ROW_A"
          content="row a"
          isFocused={false}
          isSelected={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )
    expect(screen.getByTestId('editable-block-ROW_A')).toBeInTheDocument()
  })
})

// ── #1346 / #1347: swipe-row gesture wiring ──────────────────
//
// UseBlockSwipeActions implements swipe-to-indent/outdent but the call
//   site passed no options, so the gestures were dead. Assert the options are
//   now wired to the BlockActions onIndent/onDedent.
// The swipe-slide transition was a hardcoded inline `transform 0.2s`
//   that outranked the prefers-reduced-motion `*` override. Assert it now
//   rides a token-driven CSS class with no inline transition.
describe('SortableBlock swipe-row gestures (#1346/#1347)', () => {
  const originalMatchMedia = window.matchMedia

  function forceTouch() {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(pointer: coarse)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
    Object.defineProperty(navigator, 'maxTouchPoints', {
      value: 5,
      writable: true,
      configurable: true,
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockUseSortable.mockReturnValue(makeSortable())
    mockUseBlockSwipeActions.mockImplementation((..._args: unknown[]) => ({
      translateX: 0,
      isRevealed: false,
      thresholdCrossed: false,
      gestureIntent: null as 'indent' | 'outdent' | 'delete' | null,
      handlers: { onTouchStart: vi.fn(), onTouchMove: vi.fn(), onTouchEnd: vi.fn() },
      reset: vi.fn(),
    }))
  })

  afterEach(() => {
    window.matchMedia = originalMatchMedia
    Object.defineProperty(navigator, 'maxTouchPoints', {
      value: 0,
      writable: true,
      configurable: true,
    })
  })

  /** The options object SortableBlock passes as the hook's 2nd argument. */
  function lastSwipeOptions(): { onIndent?: () => void; onOutdent?: () => void } | undefined {
    return mockUseBlockSwipeActions.mock.calls.at(-1)?.[1] as
      | { onIndent?: () => void; onOutdent?: () => void }
      | undefined
  }

  it('wires onIndent/onOutdent into useBlockSwipeActions, dispatching to the block actions (#1346)', () => {
    const onIndent = vi.fn()
    const onDedent = vi.fn()
    render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn(), onIndent, onDedent }}>
        <SortableBlock
          blockId="BLOCK_GEST"
          content="x"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )
    const opts = lastSwipeOptions()
    expect(typeof opts?.onIndent).toBe('function')
    expect(typeof opts?.onOutdent).toBe('function')

    opts?.onIndent?.()
    expect(onIndent).toHaveBeenCalledWith('BLOCK_GEST')
    opts?.onOutdent?.()
    expect(onDedent).toHaveBeenCalledWith('BLOCK_GEST')
  })

  it('leaves the swipe gestures disabled when the structural block actions are absent (#1346)', () => {
    render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_NOGEST"
          content="x"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )
    const opts = lastSwipeOptions()
    expect(opts?.onIndent).toBeUndefined()
    expect(opts?.onOutdent).toBeUndefined()
  })

  it('drives the swipe-slide transition from a token CSS class, not an inline duration (#1347)', () => {
    forceTouch()
    mockUseBlockSwipeActions.mockImplementation((..._args: unknown[]) => ({
      translateX: -50,
      isRevealed: false,
      thresholdCrossed: false,
      gestureIntent: null as 'indent' | 'outdent' | 'delete' | null,
      handlers: { onTouchStart: vi.fn(), onTouchMove: vi.fn(), onTouchEnd: vi.fn() },
      reset: vi.fn(),
    }))
    render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_RM"
          content="x"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )
    const content = screen.getByTestId('swipe-content')
    expect(content.classList.contains('swipe-content-sliding')).toBe(true)
    // The transform is still inline (dynamic px) but the transition must NOT be:
    // an inline transition shorthand outranks the reduced-motion `*` override.
    expect(content.style.transition).toBe('')
  })

  // A screen reader takes the swipe for itself, and heard this before every row's text.
  it('puts no gesture instruction in the row on touch', () => {
    forceTouch()
    render(
      <TestBlockActionsOverride actions={{ onDelete: vi.fn() }}>
        <SortableBlock
          blockId="BLOCK_DESC"
          content="x"
          isFocused={false}
          rovingEditor={makeRovingEditor()}
        />
      </TestBlockActionsOverride>,
    )
    const row = screen.getByTestId('sortable-block')
    expect(row).toHaveTextContent(/^EditableBlock$/)
    expect(row).not.toHaveAccessibleDescription()
  })
})
