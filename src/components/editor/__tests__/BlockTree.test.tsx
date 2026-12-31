/**
 * Tests for BlockTree picker integration.
 *
 * Validates:
 *  - searchTags callback lists space-scoped tags and maps to PickerItem[]
 *  - searchPages callback calls list_blocks with blockType='page' and filters
 *  - Correct PickerItem mapping (id + label)
 *  - Edge cases: empty results, null content
 *  - a11y compliance
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'
import type { StoreApi } from 'zustand'

import { releaseActiveEmbed, setActiveEmbed } from '@/components/editor/embed/active-embed'
import type { TextPoint } from '@/editor/click-caret'
import { keepHeldBlock } from '@/editor/held-caret'
import type { PickerItem } from '@/editor/SuggestionList'
import { useIsTouch } from '@/hooks/useIsTouch'
import { t } from '@/lib/i18n'
import { PREFERENCES, removePreference } from '@/lib/preferences'
import { RECENT_SLASH_CATEGORY } from '@/lib/slash-commands'
import { dispatchBlockCommand } from '@/stores/block-command-bus'
import { useBlockStore } from '@/stores/blocks'
import { createPageBlockStore, PageBlockContext, type PageBlockState } from '@/stores/page-blocks'
import { addRecentCommand, RECENT_SLASH_PREFIX } from '@/stores/recent-commands'
import { useRecentPagesStore } from '@/stores/recent-pages'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

// Capture the options passed to useRovingEditor so we can call searchTags/searchPages directly.
let capturedSearchTags: ((query: string) => PickerItem[] | Promise<PickerItem[]>) | undefined
let capturedSearchPages: ((query: string) => PickerItem[] | Promise<PickerItem[]>) | undefined
let capturedOnCreatePage: ((label: string) => Promise<string>) | undefined
let capturedOnNavigate: ((id: string) => void) | undefined
let capturedPlaceholder: string | undefined
let capturedSearchSlashCommands:
  | ((query: string) => PickerItem[] | Promise<PickerItem[]>)
  | undefined
let capturedOnSlashCommand: ((item: PickerItem) => void) | undefined

// Mock editor that tracks chain calls for slash command handler tests
const mockInsertContent = vi.fn()
const mockToggleCodeBlock = vi.fn()
const mockRun = vi.fn()
const mockChain = {
  focus: vi.fn(() => mockChain),
  insertContent: vi.fn((content: string) => {
    mockInsertContent(content)
    return mockChain
  }),
  toggleCodeBlock: vi.fn(() => {
    mockToggleCodeBlock()
    return mockChain
  }),
  run: mockRun,
}
/** Set to true to provide a mock editor to useRovingEditor; false returns editor: null. */
let useMockEditor = false
const mockEditor = {
  chain: vi.fn(() => mockChain),
  state: { selection: { $anchor: { pos: 0 } } },
  // #82 — BlockTree subscribes to the editor's `focus` event to publish
  // it to the active-editor registry; mirror TipTap's event API + the
  // isFocused getter so the effect doesn't throw under the mock.
  isFocused: false,
  on: vi.fn(),
  off: vi.fn(),
}
/** Mutable activeBlockId exposed by the mock useRovingEditor. */
let mockActiveBlockId: string | null = null
/** Value that mock unmount() returns (simulates editor content). */
let mockUnmountReturn: string | null = null
/** Value that mock getMarkdown() returns (simulates the live editor doc). */
let mockGetMarkdownReturn: string | null = null
/**
 * Value that mock splitAtCaret() returns. `null` (the default) keeps
 * `handleEnterSave` on its LEGACY flush-and-create-empty-below path, which is
 * what every pre-existing test in this file assumes. Set it to a `{before,
 * after}` pair to drive the caret-split branch.
 */
let mockSplitAtCaretReturn: { before: string; after: string; atStart: boolean } | null = null
/** The text the mock editor's block was mounted with (`originalMarkdown`). */
let mockOriginalMarkdown = ''
/** The text the mock editor's block is stored as (`storedMarkdown`). */
let mockStoredMarkdown: string | undefined
const mockMount = vi.fn()
const mockMarkCommitted = vi.fn()
const mockUnmount = vi.fn(() => mockUnmountReturn)
const mockGetMarkdown = vi.fn(() => mockGetMarkdownReturn)
const mockSplitAtCaret = vi.fn(() => mockSplitAtCaretReturn)

// BlockTree now consumes the roving editor via `useLazyRovingEditor`
// (which lazily loads the real editor and returns a drop-in handle facade plus a
// headless `editorHost` and the `editorSurface` component). SortableBlock is
// mocked in this suite, so the editor UI is never rendered here; return the same
// mock handle as before, with a null host/surface.
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: vi.fn(() => false) }))
vi.mock('@/components/editor/useLazyRovingEditor', () => ({
  useLazyRovingEditor: (opts: {
    searchTags?: (query: string) => PickerItem[] | Promise<PickerItem[]>
    searchPages?: (query: string) => PickerItem[] | Promise<PickerItem[]>
    onCreatePage?: (label: string) => Promise<string>
    onNavigate?: (id: string) => void
    placeholder?: string
    searchSlashCommands?: (query: string) => PickerItem[] | Promise<PickerItem[]>
    onSlashCommand?: (item: PickerItem) => void
  }) => {
    capturedSearchTags = opts.searchTags
    capturedSearchPages = opts.searchPages
    capturedOnCreatePage = opts.onCreatePage
    capturedOnNavigate = opts.onNavigate
    capturedPlaceholder = opts.placeholder
    capturedSearchSlashCommands = opts.searchSlashCommands
    capturedOnSlashCommand = opts.onSlashCommand
    return {
      rovingEditor: {
        editor: useMockEditor ? mockEditor : null,
        mount: mockMount,
        unmount: mockUnmount,
        // What the real handle holds before a mount: the flush classifies
        // `unmount()`'s content against it.
        get originalMarkdown() {
          return mockOriginalMarkdown
        },
        get storedMarkdown() {
          return mockStoredMarkdown
        },
        markCommitted: mockMarkCommitted,
        getMarkdown: mockGetMarkdown,
        splitAtCaret: mockSplitAtCaret,
        get activeBlockId() {
          return mockActiveBlockId
        },
      },
      editorHost: null,
      editorSurface: null,
    }
  },
}))

// The /code slash command and the code-language picker route through
// the dedicated `toggleCodeBlockSafely` helper module. Forward to the
// editor's `chain()` so the mock chain assertions in this test file
// (`mockToggleCodeBlock` etc.) continue to fire just as if
// `editor.chain().focus().toggleCodeBlock(...)` were called directly.
vi.mock('@/editor/toggle-code-block-safely', () => ({
  toggleCodeBlockSafely: (editor: { chain: () => unknown }, attributes?: unknown) => {
    const c = editor.chain() as any
    c.focus().toggleCodeBlock(attributes).focus('end').run()
  },
}))

// Capture useBlockKeyboard callbacks to test focus/delete handlers
let capturedBlockKeyboardOpts:
  | {
      onFocusPrev?: () => void
      onFocusNext?: () => void
      onDeleteBlock?: () => void
      [key: string]: unknown
    }
  | undefined
// The CALLBACKS argument is the structural-chord gate, not the
// editor: BlockTree keeps the keymap attached on a block this tree's store does
// not own and passes the inert set, because the bindings `preventDefault()`
// before calling back. Detaching would only stop the INTERCEPTION, leaving
// ProseMirror to insert a paragraph on Enter.
let capturedBlockKeyboardEditor: unknown

/**
 * Stands in for the real module constant, so identity comparison works here.
 * `vi.hoisted` because the `vi.mock` factory below is lifted above it.
 */
const INERT_SENTINEL = vi.hoisted(() => ({
  onFocusPrev: () => {},
  onFocusNext: () => {},
  onDeleteBlock: () => {},
  onIndent: () => {},
  onDedent: () => {},
  onFlush: () => null,
  onMergeWithPrev: () => {},
  onEnterSave: () => {},
  onEscapeSave: () => {},
}))

vi.mock('@/editor/use-block-keyboard', () => ({
  INERT_BLOCK_KEYBOARD_CALLBACKS: INERT_SENTINEL,
  useBlockKeyboard: (
    editor: unknown,
    opts: {
      onFocusPrev?: () => void
      onFocusNext?: () => void
      onDeleteBlock?: () => void
    },
  ) => {
    capturedBlockKeyboardEditor = editor
    capturedBlockKeyboardOpts = opts
  },
}))

vi.mock('@/hooks/useViewportObserver', () => ({
  useViewportObserver: () => ({
    isOffscreen: () => false,
    createObserveRef: () => vi.fn(),
    getHeight: () => 40,
    subscribe: () => () => {},
    subscribeWindow: () => () => {},
    getWindowVersion: () => 0,
  }),
}))

// Capture the latest `onSelect` identity seen by a rendered row, so a
// test can assert the published callback (the bag memo's key) stays
// referentially stable across an edit that re-allocates `blocks`.
let capturedOnSelect: ((blockId: string, mode: 'toggle' | 'range') => void) | undefined

// Capture the whole actions bag so tests can drive context-menu actions
// (Turn into / Duplicate) exactly as SortableBlock's menu would.
let capturedBlockActions:
  | {
      onTurnInto?: (
        blockId: string,
        blockType: string,
        calloutType?: string,
      ) => void | Promise<void>
      onDuplicate?: (blockId: string) => void
      onDelete?: (blockId: string) => void | Promise<void>
      onInsertEmoji?: (blockId: string, at?: TextPoint) => void
    }
  | undefined

// Minimal mock for SortableBlock — production SortableBlock pulls action
// callbacks from `useBlockActions()`, so the mock does the same to mirror
// The real component's wiring.
vi.mock('@/components/editor/SortableBlock', async () => {
  const { useBlockActions } = await import('@/components/block-tree/use-block-actions')
  return {
    SortableBlock: (props: {
      blockId: string
      hasChildren?: boolean
      isCollapsed?: boolean
      todoState?: string | null
      priority?: string | null
      isSelected?: boolean
    }) => {
      const actions = useBlockActions()
      capturedOnSelect = actions.onSelect
      capturedBlockActions = actions as typeof capturedBlockActions
      const onToggleCollapse = actions.onToggleCollapse
      const onToggleTodo = actions.onToggleTodo
      const onTogglePriority = actions.onTogglePriority
      // Production SortableBlock gates onZoomIn by hasChildren before
      // forwarding to BlockContextMenu — replicate that here so the
      // zoom-in affordance only appears when both ingredients are wired.
      const onZoomIn = props.hasChildren ? actions.onZoomIn : undefined
      const onSelect = actions.onSelect
      return (
        <div
          data-testid={`sortable-block-${props.blockId}`}
          data-has-children={props.hasChildren ?? false}
          data-is-collapsed={props.isCollapsed ?? false}
          data-todo-state={props.todoState ?? ''}
          data-priority={props.priority ?? ''}
          data-selected={props.isSelected ? 'true' : 'false'}
        >
          {props.hasChildren && onToggleCollapse && (
            <button
              data-testid={`toggle-${props.blockId}`}
              onClick={() => onToggleCollapse(props.blockId)}
              type="button"
            >
              Toggle
            </button>
          )}
          {onToggleTodo && (
            <button
              data-testid={`todo-toggle-${props.blockId}`}
              onClick={() => void onToggleTodo(props.blockId)}
              type="button"
            >
              Todo
            </button>
          )}
          {onTogglePriority && (
            <button
              data-testid={`priority-toggle-${props.blockId}`}
              onClick={() => void onTogglePriority(props.blockId)}
              type="button"
            >
              Priority
            </button>
          )}
          {onZoomIn && (
            <button
              data-testid={`zoom-in-${props.blockId}`}
              onClick={() => onZoomIn(props.blockId)}
              type="button"
            >
              Zoom In
            </button>
          )}
          {onSelect && (
            <button
              data-testid={`select-${props.blockId}`}
              onClick={() => onSelect(props.blockId, 'toggle')}
              type="button"
            >
              Select
            </button>
          )}
          {/* #1063 — exercise the Shift+Click range branch of handleSelect. */}
          {onSelect && (
            <button
              data-testid={`select-range-${props.blockId}`}
              onClick={() => onSelect(props.blockId, 'range')}
              type="button"
            >
              Select Range
            </button>
          )}
          SortableBlock
        </div>
      )
    },
    INDENT_WIDTH: 24,
  }
})

vi.mock('@/lib/announcer', () => ({
  announce: vi.fn(),
}))

// Stub the real IPC-backed `setListStyle` write (already
// covered by `list-style.test.ts`) so Turn-into tests can assert the CALL
// without needing to plumb a `delete_property`/`set_property` mock through
// `mockedInvoke`'s many per-test implementations.
vi.mock('@/lib/list-style', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/list-style')>()
  return { ...actual, setListStyle: vi.fn().mockResolvedValue([]) }
})

// Wrap the real QueryBuilderModal so a test can drive its `onSave`
// with controlled timing (re-open the builder for a different block while the
// save promise is still in flight) and read back `open` to assert whether the
// dialog was closed. The real component still renders (existing "Build query"
// tests keep working); we only intercept the props.
let capturedQuerySave: ((expression: string) => void) | undefined
let capturedQueryOpen = false
vi.mock('@/components/dialogs/QueryBuilderModal', async () => {
  const actual = await vi.importActual<typeof import('@/components/dialogs/QueryBuilderModal')>(
    '@/components/dialogs/QueryBuilderModal',
  )
  return {
    ...actual,
    QueryBuilderModal: (props: {
      open: boolean
      onOpenChange: (open: boolean) => void
      onSave: (expression: string) => void
    }) => {
      capturedQuerySave = props.onSave
      capturedQueryOpen = props.open
      // BlockTreeDialogs unmounts the dialog on close instead of
      // re-rendering it with `open={false}`, so record the unmount as closed.
      useEffect(
        () => () => {
          capturedQueryOpen = false
        },
        [],
      )
      return <actual.QueryBuilderModal {...props} />
    },
  }
})

// Mock Calendar to immediately invoke onSelect with a known date when rendered
let mockCalendarOnSelect: ((day: Date | undefined) => void) | undefined
vi.mock('@/components/ui/calendar', () => ({
  Calendar: (props: { onSelect?: (day: Date | undefined) => void }) => {
    mockCalendarOnSelect = props.onSelect
    return <div data-testid="mock-calendar">Calendar</div>
  },
}))

// Minimal mock for @dnd-kit
// Capture the `accessibility` prop (announcements + screenReaderInstructions)
// so tests can call the announcement functions directly and assert they resolve
// human-readable block text instead of raw ULIDs.
let capturedDndAccessibility:
  | {
      announcements: {
        onDragStart: (arg: { active: { id: string } }) => string | undefined
        onDragOver: (arg: {
          active: { id: string }
          over: { id: string } | null
        }) => string | undefined
        onDragEnd: (arg: {
          active: { id: string }
          over: { id: string } | null
        }) => string | undefined
        onDragCancel: (arg: { active: { id: string } }) => string | undefined
      }
      screenReaderInstructions: { draggable: string }
    }
  | undefined
vi.mock('@dnd-kit/core', () => ({
  DndContext: ({
    children,
    accessibility,
  }: {
    children: React.ReactNode
    accessibility?: typeof capturedDndAccessibility
  }) => {
    capturedDndAccessibility = accessibility
    return <div>{children}</div>
  },
  DragOverlay: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  closestCenter: vi.fn(),
  KeyboardCode: {},
  KeyboardSensor: vi.fn(),
  PointerSensor: vi.fn(),
  TouchSensor: vi.fn(),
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

import { emptyPage, makeBlock, makeBlockRow, makePageHeading, withOps } from '@/__tests__/fixtures'
import {
  type CommandReturns,
  deferred,
  deleteResp,
  echoEditBlock,
  moveResp,
  stubInvoke,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import { BlockTree } from '@/components/editor/BlockTree'
import { registerActiveDraftFlush } from '@/lib/active-draft-flush'
import { announce } from '@/lib/announcer'
import type { BlockRow } from '@/lib/bindings'
import { processCheckboxSyntax } from '@/lib/block-utils'
import { guessMimeType } from '@/lib/file-utils'
import { onListStyleShown, setListStyle } from '@/lib/list-style'
import { dropDraft, markUnsaved } from '@/lib/unsaved-edits'

const mockedInvoke = vi.mocked(invoke)

/** The `blockId` an IPC was called with, for an echoing stub. */
const argBlockId = (args: Record<string, unknown>): string =>
  String((args['blockId'] as string | undefined) ?? 'A')

/**
 * Every command a mounted `BlockTree` can fire, answered with the shape the
 * backend really sends. The blanket `mockResolvedValue(null)` / `({})` this
 * replaced answered EVERY command with one literal, so a test could be green
 * against a response no command produces.
 *
 * `load_page_subtree` rejects by default so the mount-time `load()` fails
 * silently (catch branch) and leaves the seeded `pageStore.blocks` untouched;
 * a test that wants a populated load overrides it.
 */
const BLOCK_TREE_DEFAULTS: TypedInvokeHandlers = {
  // The page's reference counts, read with the tree.
  count_backlinks_in_page: () => ({}),
  list_block_tags_in_page: () => [],
  load_page_subtree: () => Promise.reject(new Error('test: load suppressed')),
  list_all_pages_in_space: () => [],
  list_all_tags_in_space: () => [],
  // The query builder's tag list, once it has been open for the search's debounce.
  list_tags_by_prefix: () => [],
  list_blocks: () => emptyPage,
  list_page_aliases_by_prefix: () => [],
  list_attachments: () => [],
  list_attachments_batch: () => ({}),
  get_batch_properties: () => ({}),
  get_properties: () => [],
  list_suggested_properties: () => [],
  list_property_defs: () => emptyPage,
  list_tags_for_block: () => [],
  first_child_for_blocks: () => ({}),
  batch_resolve: () => [],
  search_blocks: () => emptyPage,
  get_backlinks: () => emptyPage,
  query_by_property: () => emptyPage,
  get_block: (args) => makeBlockRow({ id: argBlockId(args) }),
  create_block: (args) =>
    withOps(
      makeBlockRow({
        id: (args['blockId'] as string | null) ?? 'NEW_BLOCK',
        content: (args['content'] as string | null) ?? null,
        parent_id: (args['parentId'] as string | null) ?? null,
      }),
    ),
  create_blocks_batch: () => withOps({ blocks: [] }),
  split_block: (args) => {
    const request = args['request'] as Record<string, string>
    return withOps({
      block: makeBlockRow({ id: String(request['blockId']), content: String(request['before']) }),
      created: makeBlockRow({
        id: String(request['newBlockId']),
        content: String(request['after']),
      }),
    })
  },
  merge_blocks: (args) => {
    const request = args['request'] as Record<string, string>
    return withOps({
      block: makeBlockRow({
        id: String(request['intoId']),
        content: String(request['mergedText']),
      }),
      moves: [],
    })
  },
  edit_block: echoEditBlock,
  delete_block: (args) => deleteResp(argBlockId(args)),
  delete_blocks_by_ids: (args) => ({
    deleted_count: (args['blockIds'] as string[] | undefined)?.length ?? 0,
    affected_page_ids: [],
    deleted_at: 1,
    op_refs: [],
  }),
  delete_draft: () => null,
  move_block: (args) =>
    moveResp(
      argBlockId(args),
      (args['newParentId'] as string | null) ?? null,
      Number(args['newIndex'] ?? 0),
    ),
  move_blocks_batch: () => withOps({ moves: [] }),
  set_property: (args) => withOps(makeBlockRow({ id: argBlockId(args) })),
  delete_property: (args) =>
    withOps({ block_id: argBlockId(args), key: String((args['key'] as string | undefined) ?? '') }),
  set_todo_state: (args) => withOps(makeBlockRow({ id: argBlockId(args) })),
  set_todo_state_batch: (args) =>
    withOps({ updated: (args['blockIds'] as string[] | undefined)?.length ?? 0 }),
  set_priority: (args) => withOps(makeBlockRow({ id: argBlockId(args) })),
  set_due_date: (args) => withOps(makeBlockRow({ id: argBlockId(args) })),
  set_scheduled_date: (args) => withOps(makeBlockRow({ id: argBlockId(args) })),
  create_page_in_space: () => 'NEW_PAGE_ID_00000000000000',
  add_attachment_with_bytes: (args) => ({
    id: 'ATT_1',
    block_id: argBlockId(args),
    filename: String((args['filename'] as string | undefined) ?? 'file.bin'),
    mime_type: String((args['mimeType'] as string | undefined) ?? 'application/octet-stream'),
    size_bytes: atob((args['bytes'] as string | undefined) ?? '').length,
    fs_path: '/files/file.bin',
    created_at: 1_735_689_600_000,
    op_refs: [],
  }),
}

/** A successful, empty `load_page_subtree`. */
const emptySubtree = { blocks: [], truncated: false, total: 0 }

/** A page that holds `id`, before and after the mount-time load: a tree acts
 *  only on a focused block its own store holds. */
function seedPageWith(id: string): void {
  const block = makeBlock({ id, parent_id: 'PAGE_1' })
  pageStore.setState({ blocks: [block], loading: false })
  stubBlockTree({ load_page_subtree: () => ({ blocks: [block], truncated: false, total: 1 }) })
}

/**
 * Install {@link BLOCK_TREE_DEFAULTS} with this test's overrides on top.
 * Overrides ACCUMULATE within a test, so a second call mid-test refines the
 * set rather than dropping what the mount installed.
 */
let blockTreeHandlers: TypedInvokeHandlers = BLOCK_TREE_DEFAULTS

function stubBlockTree(extra: TypedInvokeHandlers = {}): void {
  blockTreeHandlers = { ...blockTreeHandlers, ...extra }
  stubInvoke(mockedInvoke, blockTreeHandlers)
}

/**
 * `handleNavigate` space-scopes its target through `batch_resolve`
 * before caching / navigating; echo the requested ids back as in-space so the
 * same-space navigation assertions still apply.
 */
function stubNavigation(extra: TypedInvokeHandlers = {}): void {
  stubBlockTree({
    batch_resolve: (args) =>
      ((args['ids'] ?? []) as string[]).map((blockId) => ({
        id: blockId,
        title: null,
        block_type: 'content',
        deleted: false,
      })),
    ...extra,
  })
}

let pageStore: StoreApi<PageBlockState>

function renderBlockTree(props: Record<string, unknown> = {}) {
  return render(
    <PageBlockContext.Provider value={pageStore}>
      <BlockTree {...props} />
    </PageBlockContext.Provider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  blockTreeHandlers = BLOCK_TREE_DEFAULTS
  stubBlockTree()
  try {
    // Collapse persistence is scoped per page (`collapsed_ids:<page>`);
    // drop every collapse key (legacy global one included) so a collapse
    // toggled in one test can't leak into the next via the shared jsdom
    // localStorage.
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('collapsed_ids')) localStorage.removeItem(key)
    }
  } catch {
    // jsdom localStorage may not be available
  }
  capturedSearchTags = undefined
  capturedSearchPages = undefined
  capturedOnCreatePage = undefined
  capturedOnNavigate = undefined
  capturedSearchSlashCommands = undefined
  capturedOnSlashCommand = undefined
  capturedBlockKeyboardOpts = undefined
  capturedBlockKeyboardEditor = undefined
  mockOriginalMarkdown = ''
  mockStoredMarkdown = undefined
  capturedOnSelect = undefined
  capturedBlockActions = undefined
  capturedQuerySave = undefined
  capturedQueryOpen = false
  mockCalendarOnSelect = undefined
  capturedDndAccessibility = undefined
  useMockEditor = false
  mockActiveBlockId = null
  mockUnmountReturn = null
  mockGetMarkdownReturn = null
  mockSplitAtCaretReturn = null
  pageStore = createPageBlockStore('PAGE_1')
  pageStore.setState({ blocks: [], loading: false })
  useBlockStore.setState({
    focusedBlockId: null,
    selectedBlockIds: [],
  })
  // Phase 2 — seed the space store so `onCreatePage` inside
  // `useBlockResolve` routes through `createPageInSpace` without hitting
  // the defensive `!isReady` guard. Tests that need to exercise the
  // guard can override this in their own `beforeEach`.
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
  stubMediaRecorder(true)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function stubMediaRecorder(canRecord: boolean): void {
  vi.stubGlobal('MediaRecorder', { isTypeSupported: () => canRecord })
}

it.each([
  ['a desktop', false, 'Type / for commands, [[ to link, @ to tag'],
  ['a touch screen', true, 'Type / for more'],
])('an empty block says in one short line what can be typed, on %s', (_, touch, hint) => {
  vi.mocked(useIsTouch).mockReturnValue(touch)
  onTestFinished(() => void vi.mocked(useIsTouch).mockReturnValue(false))
  stubBlockTree({ load_page_subtree: () => emptySubtree })
  renderBlockTree()

  expect(capturedPlaceholder).toBe(hint)
})

describe('BlockTree picker wiring', () => {
  it('passes searchTags to useRovingEditor', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchTags).toBeDefined()
    })
    expect(typeof capturedSearchTags).toBe('function')
  })

  it('passes searchPages to useRovingEditor', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchPages).toBeDefined()
    })
    expect(typeof capturedSearchPages).toBe('function')
  })

  it('searchTags lists tags via the space-scoped command (#2543)', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchTags).toBeDefined()
    })

    stubBlockTree({
      list_all_tags_in_space: () => [
        { tag_id: 'TAG_01', name: 'important', usage_count: 5, updated_at: '2025-01-01T00:00:00Z' },
        {
          tag_id: 'TAG_02',
          name: 'improvement',
          usage_count: 3,
          updated_at: '2025-01-02T00:00:00Z',
        },
      ],
    })

    const results = await capturedSearchTags?.('imp')

    expect(mockedInvoke).toHaveBeenCalledWith('list_all_tags_in_space', expect.anything())
    expect(results).toEqual([
      expect.objectContaining({ id: 'TAG_01', label: 'important' }),
      expect.objectContaining({ id: 'TAG_02', label: 'improvement' }),
      expect.objectContaining({ id: '__create__', label: 'imp', isCreate: true }),
    ])
  })

  it('searchTags returns "Create new tag" option when no tags match', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchTags).toBeDefined()
    })

    stubBlockTree({ list_all_tags_in_space: () => [] })

    const results = await capturedSearchTags?.('nonexistent')

    expect(results).toEqual([{ id: '__create__', label: 'nonexistent', isCreate: true }])
  })

  it('searchPages uses FTS5 for longer queries and filters to pages', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchPages).toBeDefined()
    })

    // For queries > 2 chars, searchPages uses search_blocks (FTS5)
    const searchResp = {
      items: [
        makeBlockRow({ id: 'P1', block_type: 'page', content: 'Meeting Notes', position: 0 }),
        makeBlockRow({
          id: 'C1',
          content: 'Meeting agenda item',
          parent_id: 'P1',
          position: 0,
        }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubBlockTree({ search_blocks: () => searchResp })

    const results = await capturedSearchPages?.('meet')

    // Should call search_blocks for FTS5
    expect(mockedInvoke).toHaveBeenCalledWith(
      'search_blocks',
      expect.objectContaining({ query: 'meet' }),
    )
    // Should filter to pages only (exclude content blocks)
    expect(results).toEqual([
      expect.objectContaining({ id: 'P1', label: 'Meeting Notes' }),
      expect.objectContaining({ id: '__create__', label: 'meet', isCreate: true }),
    ])
  })

  it('searchPages filters case-insensitively', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchPages).toBeDefined()
    })

    const pagesResp = {
      items: [
        makeBlockRow({ id: 'P1', block_type: 'page', content: 'UPPERCASE PAGE', position: 0 }),
        makeBlockRow({ id: 'P2', block_type: 'page', content: 'lowercase page', position: 1 }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubBlockTree({ search_blocks: () => pagesResp })

    const results = await capturedSearchPages?.('PAGE')

    expect(results).toEqual([
      expect.objectContaining({ id: 'P1', label: 'UPPERCASE PAGE' }),
      expect.objectContaining({ id: 'P2', label: 'lowercase page' }),
      expect.objectContaining({ id: '__create__', label: 'PAGE', isCreate: true }),
    ])
  })

  it('searchPages shows Untitled for pages with null content', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchPages).toBeDefined()
    })

    // limit-clamp-followup — empty query hits the cache path, now
    // backed by `list_all_pages_in_space` (flat `PageHeading[]`).
    stubBlockTree({
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: null })],
    })

    // Empty query matches everything (including null content treated as '')
    const results = await capturedSearchPages?.('')

    expect(results).toEqual([expect.objectContaining({ id: 'P1', label: 'Untitled' })])
  })

  it('searchPages returns create-new item when no pages match query', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchPages).toBeDefined()
    })

    // FTS5 returns no results for this query
    stubBlockTree({ search_blocks: () => emptyPage })

    const results = await capturedSearchPages?.('zzz_no_match')

    expect(results).toEqual([{ id: '__create__', label: 'zzz_no_match', isCreate: true }])
  })

  it('searchPages appends create-new item when query partially matches but no exact match', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchPages).toBeDefined()
    })

    const pagesResp = {
      items: [
        makeBlockRow({ id: 'P1', block_type: 'page', content: 'Meeting Notes', position: 0 }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubBlockTree({ search_blocks: () => pagesResp })

    const results = await capturedSearchPages?.('Meet')

    expect(results).toEqual([
      expect.objectContaining({ id: 'P1', label: 'Meeting Notes' }),
      expect.objectContaining({ id: '__create__', label: 'Meet', isCreate: true }),
    ])
  })

  it('searchPages does NOT append create-new when exact match exists (case-insensitive)', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchPages).toBeDefined()
    })

    const pagesResp = {
      items: [
        makeBlockRow({ id: 'P1', block_type: 'page', content: 'Meeting Notes', position: 0 }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubBlockTree({ search_blocks: () => pagesResp })

    const results = await capturedSearchPages?.('meeting notes')

    expect(results).toEqual([expect.objectContaining({ id: 'P1', label: 'Meeting Notes' })])
  })

  it('searchPages does NOT append create-new for empty query', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchPages).toBeDefined()
    })

    // limit-clamp-followup — empty query hits the cache path, now
    // backed by `list_all_pages_in_space` (flat `PageHeading[]`).
    stubBlockTree({
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Some page' })],
    })

    const results = await capturedSearchPages?.('')

    expect(results).toEqual([expect.objectContaining({ id: 'P1', label: 'Some page' })])
  })

  it('searchPages does NOT append create-new for whitespace-only query', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchPages).toBeDefined()
    })

    // limit-clamp-followup — whitespace-only query also lands in the
    // cache path; mock `list_all_pages_in_space` returns an empty
    // flat array.
    stubBlockTree({ list_all_pages_in_space: () => [] })

    const results = await capturedSearchPages?.('   ')

    expect(results).toEqual([])
  })

  it('passes onCreatePage to useRovingEditor', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnCreatePage).toBeDefined()
    })
    expect(typeof capturedOnCreatePage).toBe('function')
  })

  it('onCreatePage calls create_page_in_space with content and current space id', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnCreatePage).toBeDefined()
    })

    // Phase 2 — `onCreatePage` now routes through the atomic
    // `create_page_in_space` command, which returns the new page's ULID.
    stubBlockTree({ create_page_in_space: () => 'NEW_PAGE_ID_00000000000000' })

    const resultId = await capturedOnCreatePage?.('My New Page')

    expect(resultId).toBe('NEW_PAGE_ID_00000000000000')
    expect(mockedInvoke).toHaveBeenCalledWith('create_page_in_space', {
      content: 'My New Page',
      parentId: null,
      spaceId: 'SPACE_TEST',
    })
  })

  it('renders loading state with skeleton placeholders', () => {
    pageStore.setState({ loading: true })

    const { container } = renderBlockTree()

    const loadingEl = container.querySelector('.block-tree-loading')
    expect(loadingEl).toBeInTheDocument()
    expect(loadingEl).toHaveAttribute('aria-busy', 'true')
    expect(loadingEl).toHaveAttribute('aria-label', 'Loading blocks')

    // Should render 4 skeleton elements
    const skeletons = container.querySelectorAll('[data-slot="skeleton"]')
    expect(skeletons).toHaveLength(4)
  })

  it('renders empty state when no blocks', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree({ autoCreateFirstBlock: false })

    await waitFor(() => {
      expect(pageStore.getState().loading).toBe(false)
    })

    expect(screen.getByText('Creating first block\u2026')).toBeInTheDocument()
  })

  it('has no a11y violations in empty state', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    const { container } = renderBlockTree()

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })
})

// =========================================================================
// #59: Edge-case tests for BlockTree rendering
// =========================================================================

describe('BlockTree rendering edge cases', () => {
  it('renders deeply nested blocks (3+ levels)', async () => {
    // Default fallback for preload + load effects
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    // `PageSubtree.blocks` are `BlockRow`s — the tree derives `depth` from
    // `parent_id`, so the `depth` these literals carried is not a wire field.
    const deepBlocks: BlockRow[] = [
      makeBlockRow({ id: 'ROOT', content: 'Root', parent_id: 'PAGE_1', position: 0 }),
      makeBlockRow({ id: 'L1', content: 'Level 1', parent_id: 'ROOT', position: 0 }),
      makeBlockRow({ id: 'L2', content: 'Level 2', parent_id: 'L1', position: 0 }),
      makeBlockRow({ id: 'L3', content: 'Level 3', parent_id: 'L2', position: 0 }),
    ]

    stubBlockTree({
      load_page_subtree: () => ({ blocks: deepBlocks, truncated: false, total: deepBlocks.length }),
    })

    renderBlockTree({ autoCreateFirstBlock: false })

    // All 4 blocks should be rendered (BlockTree renders flat list)
    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-ROOT')).toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-L1')).toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-L2')).toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-L3')).toBeInTheDocument()
    })

    // Empty state should NOT be shown
    expect(document.querySelector('.block-tree-empty')).not.toBeInTheDocument()
  })

  it('renders empty state when children array is empty', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    pageStore.setState({ blocks: [], loading: false })

    renderBlockTree({ autoCreateFirstBlock: false })

    await waitFor(() => {
      expect(screen.getByText('Creating first block\u2026')).toBeInTheDocument()
    })

    // No sortable blocks should be rendered
    expect(document.querySelector('[data-testid^="sortable-block-"]')).not.toBeInTheDocument()
  })

  it('renders single root block with no children', async () => {
    // Default fallback for preload + load effects
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    const singleBlock: BlockRow[] = [
      makeBlockRow({ id: 'ONLY', content: 'Only block', parent_id: 'PAGE_1', position: 0 }),
    ]

    stubBlockTree({
      load_page_subtree: () => ({
        blocks: singleBlock,
        truncated: false,
        total: singleBlock.length,
      }),
    })

    renderBlockTree({ autoCreateFirstBlock: false })

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-ONLY')).toBeInTheDocument()
    })

    // Empty state should NOT be shown
    expect(document.querySelector('.block-tree-empty')).not.toBeInTheDocument()
  })
})

// =========================================================================
// Collapse / expand tests
// =========================================================================

describe('BlockTree collapse/expand', () => {
  beforeEach(() => {
    // Reset invoke so load() fails and doesn't overwrite store blocks.
    // mockResolvedValue({}) ensures .then() chains work (tauri wrappers
    // are non-async, so invoke must return a Promise).
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  it('passes hasChildren=true for blocks with children', async () => {
    const parentChild = [
      makeBlock({ id: 'A', content: 'Parent' }),
      makeBlock({ id: 'B', parent_id: 'A', depth: 1, content: 'Child' }),
    ]

    pageStore.setState({ blocks: parentChild, loading: false })

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-has-children', 'true')
    })
    expect(screen.getByTestId('sortable-block-B')).toHaveAttribute('data-has-children', 'false')
  })

  it('passes hasChildren=false for leaf blocks', async () => {
    const leaf = [makeBlock({ id: 'LEAF' })]

    pageStore.setState({ blocks: leaf, loading: false })

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-LEAF')).toHaveAttribute(
        'data-has-children',
        'false',
      )
    })
  })

  it('hides children when parent is collapsed via toggle button', async () => {
    const user = userEvent.setup()
    const tree = [
      makeBlock({ id: 'A', content: 'Parent' }),
      makeBlock({ id: 'B', parent_id: 'A', depth: 1, content: 'Child' }),
    ]

    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()

    // Both visible initially
    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-B')).toBeInTheDocument()
    })

    // Click toggle on parent
    await user.click(screen.getByTestId('toggle-A'))

    // Child should be hidden
    expect(screen.queryByTestId('sortable-block-B')).not.toBeInTheDocument()
    // Parent still visible and marked collapsed
    expect(screen.getByTestId('sortable-block-A')).toBeInTheDocument()
    expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-is-collapsed', 'true')
  })

  it('shows children again when parent is expanded', async () => {
    const user = userEvent.setup()
    const tree = [
      makeBlock({ id: 'A', content: 'Parent' }),
      makeBlock({ id: 'B', parent_id: 'A', depth: 1, content: 'Child' }),
    ]

    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-B')).toBeInTheDocument()
    })

    // Collapse
    await user.click(screen.getByTestId('toggle-A'))
    expect(screen.queryByTestId('sortable-block-B')).not.toBeInTheDocument()

    // Expand
    await user.click(screen.getByTestId('toggle-A'))
    expect(screen.getByTestId('sortable-block-B')).toBeInTheDocument()
    expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-is-collapsed', 'false')
  })

  it('hides all descendants when an ancestor is collapsed', async () => {
    const user = userEvent.setup()
    const tree = [
      makeBlock({ id: 'A' }),
      makeBlock({ id: 'B', parent_id: 'A', depth: 1 }),
      makeBlock({ id: 'C', parent_id: 'B', depth: 2 }),
      makeBlock({ id: 'D', parent_id: 'C', depth: 3 }),
    ]

    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-D')).toBeInTheDocument()
    })

    // Collapse root A — all descendants hidden
    await user.click(screen.getByTestId('toggle-A'))

    expect(screen.queryByTestId('sortable-block-B')).not.toBeInTheDocument()
    expect(screen.queryByTestId('sortable-block-C')).not.toBeInTheDocument()
    expect(screen.queryByTestId('sortable-block-D')).not.toBeInTheDocument()
    expect(screen.getByTestId('sortable-block-A')).toBeInTheDocument()
  })

  it('collapsing one sibling does not affect the other', async () => {
    const user = userEvent.setup()
    const tree = [
      makeBlock({ id: 'A' }),
      makeBlock({ id: 'A1', parent_id: 'A', depth: 1 }),
      makeBlock({ id: 'B' }),
      makeBlock({ id: 'B1', parent_id: 'B', depth: 1 }),
    ]

    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A1')).toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-B1')).toBeInTheDocument()
    })

    // Collapse A only
    await user.click(screen.getByTestId('toggle-A'))

    expect(screen.queryByTestId('sortable-block-A1')).not.toBeInTheDocument()
    expect(screen.getByTestId('sortable-block-B1')).toBeInTheDocument()
  })

  it('does not show toggle button for leaf blocks (no children)', async () => {
    const tree = [makeBlock({ id: 'LEAF' })]

    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-LEAF')).toBeInTheDocument()
    })

    expect(screen.queryByTestId('toggle-LEAF')).not.toBeInTheDocument()
  })
})

// =========================================================================
// Task state cycling tests
// =========================================================================

describe('BlockTree task cycling', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    // Echo the seeded `pageStore.blocks` back from `load_page_subtree`
    // so the mount-time `load()` is a no-op.
    stubBlockTree()
  })

  it('passes todoState to SortableBlock from block store field', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Task block', todo_state: 'TODO' })]

    pageStore.setState({ blocks: tree, loading: false })
    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-todo-state', 'TODO')
    })
  })

  it('passes empty todoState when block has no todo_state', async () => {
    const tree = [makeBlock({ id: 'A', content: 'No task' })]

    pageStore.setState({ blocks: tree, loading: false })
    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-todo-state', '')
    })
  })

  it('cycles from none to TODO when todo toggle is clicked', async () => {
    const user = userEvent.setup()
    const tree = [makeBlock({ id: 'A', content: 'Block' })]

    pageStore.setState({ blocks: tree, loading: false })
    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('todo-toggle-A')).toBeInTheDocument()
    })

    await user.click(screen.getByTestId('todo-toggle-A'))

    // Should have called set_todo_state with TODO
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state', {
        blockId: 'A',
        state: 'TODO',
        skipOccurrence: false,
      })
    })

    // State should update to TODO
    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-todo-state', 'TODO')
    })
  })

  it('cycles from TODO to DOING', async () => {
    const user = userEvent.setup()
    const tree = [makeBlock({ id: 'A', content: 'Block', todo_state: 'TODO' })]

    pageStore.setState({ blocks: tree, loading: false })
    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-todo-state', 'TODO')
    })

    await user.click(screen.getByTestId('todo-toggle-A'))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state', {
        blockId: 'A',
        state: 'DOING',
        skipOccurrence: false,
      })
    })

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-todo-state', 'DOING')
    })
  })

  it('cycles from DONE to CANCELLED', async () => {
    const user = userEvent.setup()
    const tree = [makeBlock({ id: 'A', content: 'Block', todo_state: 'DONE' })]

    pageStore.setState({ blocks: tree, loading: false })
    stubBlockTree({ get_property: () => null })

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-todo-state', 'DONE')
    })

    await user.click(screen.getByTestId('todo-toggle-A'))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state', {
        blockId: 'A',
        state: 'CANCELLED',
        skipOccurrence: false,
      })
    })
  })

  it('cycles from CANCELLED to none (clears state)', async () => {
    const user = userEvent.setup()
    const tree = [makeBlock({ id: 'A', content: 'Block', todo_state: 'CANCELLED' })]

    pageStore.setState({ blocks: tree, loading: false })
    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-todo-state', 'CANCELLED')
    })

    await user.click(screen.getByTestId('todo-toggle-A'))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state', {
        blockId: 'A',
        state: null,
        skipOccurrence: false,
      })
    })

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-todo-state', '')
    })
  })

  it('renders todo toggle button for each block', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'First' }),
      makeBlock({ id: 'B', content: 'Second' }),
    ]

    pageStore.setState({ blocks: tree, loading: false })
    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('todo-toggle-A')).toBeInTheDocument()
      expect(screen.getByTestId('todo-toggle-B')).toBeInTheDocument()
    })
  })

  it('Ctrl+Enter cycles task state on focused block', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Focused block' })]

    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })
    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toBeInTheDocument()
    })

    // Fire Ctrl+Enter keydown
    const event = new KeyboardEvent('keydown', {
      key: 'Enter',
      ctrlKey: true,
      bubbles: true,
    })
    document.dispatchEvent(event)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state', {
        blockId: 'A',
        state: 'TODO',
        skipOccurrence: false,
      })
    })
  })

  it('Ctrl+Enter does nothing when no block is focused', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]

    pageStore.setState({ blocks: tree, loading: false })
    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toBeInTheDocument()
    })

    // Fire Ctrl+Enter keydown — handler synchronously short-circuits when
    // no block is focused. Wrap the dispatch in act(async) so React work
    // and any chained microtasks flush deterministically before asserting
    // absence of the negative side effect.
    await act(async () => {
      const event = new KeyboardEvent('keydown', {
        key: 'Enter',
        ctrlKey: true,
        bubbles: true,
      })
      document.dispatchEvent(event)
    })

    expect(mockedInvoke).not.toHaveBeenCalledWith('set_todo_state', expect.anything())
  })
})

// =========================================================================
// Checkbox markdown syntax processing tests
// =========================================================================

describe('processCheckboxSyntax', () => {
  it('detects "- [ ] " prefix and returns TODO state', () => {
    const result = processCheckboxSyntax('- [ ] Buy groceries')
    expect(result).toEqual({ cleanContent: 'Buy groceries', todoState: 'TODO' })
  })

  it('detects "- [x] " prefix (lowercase) and returns DONE state', () => {
    const result = processCheckboxSyntax('- [x] Completed task')
    expect(result).toEqual({ cleanContent: 'Completed task', todoState: 'DONE' })
  })

  it('detects "- [X] " prefix (uppercase) and returns DONE state', () => {
    const result = processCheckboxSyntax('- [X] Completed task')
    expect(result).toEqual({ cleanContent: 'Completed task', todoState: 'DONE' })
  })

  it('returns null todoState for content without checkbox syntax', () => {
    const result = processCheckboxSyntax('Just normal text')
    expect(result).toEqual({ cleanContent: 'Just normal text', todoState: null })
  })

  it('returns null todoState for empty content', () => {
    const result = processCheckboxSyntax('')
    expect(result).toEqual({ cleanContent: '', todoState: null })
  })

  it('does not match "- [ ]" without trailing space', () => {
    const result = processCheckboxSyntax('- [ ]no space')
    expect(result).toEqual({ cleanContent: '- [ ]no space', todoState: null })
  })

  it('does not match "- [x]" without trailing space', () => {
    const result = processCheckboxSyntax('- [x]no space')
    expect(result).toEqual({ cleanContent: '- [x]no space', todoState: null })
  })

  it('does not match checkbox syntax in the middle of content', () => {
    const result = processCheckboxSyntax('Some text - [ ] not at start')
    expect(result).toEqual({ cleanContent: 'Some text - [ ] not at start', todoState: null })
  })

  it('handles "- [ ] " with empty content after prefix', () => {
    const result = processCheckboxSyntax('- [ ] ')
    expect(result).toEqual({ cleanContent: '', todoState: 'TODO' })
  })

  it('handles "- [x] " with empty content after prefix', () => {
    const result = processCheckboxSyntax('- [x] ')
    expect(result).toEqual({ cleanContent: '', todoState: 'DONE' })
  })

  it('preserves content after the 6-character prefix exactly', () => {
    const result = processCheckboxSyntax('- [ ] - [ ] nested checkbox look')
    expect(result).toEqual({ cleanContent: '- [ ] nested checkbox look', todoState: 'TODO' })
  })
})

// =========================================================================
// Slash command tests
// =========================================================================

describe('BlockTree slash command wiring', () => {
  it('passes searchSlashCommands to useRovingEditor', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })
    expect(typeof capturedSearchSlashCommands).toBe('function')
  })

  it('passes onSlashCommand to useRovingEditor', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })
    expect(typeof capturedOnSlashCommand).toBe('function')
  })

  it('searchSlashCommands returns all commands for empty query', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('')

    expect(results).toHaveLength(41)
    expect(results?.map((r) => r.id)).toEqual([
      'todo',
      'doing',
      'cancelled',
      'done',
      'date',
      'due',
      'schedule',
      'h1',
      'h2',
      'h3',
      'link',
      'block-ref',
      'tag',
      'bold',
      'italic',
      'code-mark',
      'strike',
      'highlight',
      'code',
      'effort',
      'assignee',
      'location',
      'repeat',
      'template',
      'quote',
      'callout',
      'table',
      'bullet-list',
      'numbered-list',
      'divider',
      'footnote',
      'turn',
      'duplicate',
      'move',
      'query',
      // `/embed` sits directly below `/query` and mirrors it.
      'embed',
      'attach',
      'voice',
      'meeting',
      'emoji',
      'help',
    ])
  })

  it('searchSlashCommands does not offer /voice where the webview cannot record', async () => {
    stubMediaRecorder(false)
    addRecentCommand('voice', RECENT_SLASH_PREFIX)
    try {
      stubBlockTree({ load_page_subtree: () => emptySubtree })
      renderBlockTree()
      await waitFor(() => {
        expect(capturedSearchSlashCommands).toBeDefined()
      })

      const empty = await capturedSearchSlashCommands?.('')
      const typed = await capturedSearchSlashCommands?.('voice')

      expect(empty?.map((r) => r.id)).not.toContain('voice')
      expect(empty).toHaveLength(40)
      expect(typed?.map((r) => r.id)).not.toContain('voice')
    } finally {
      removePreference(PREFERENCES.recentCommandsSlash, 'SPACE_TEST')
    }
  })

  it('searchSlashCommands leads an empty query with the slash MRU and skips it for a typed query', async () => {
    // BlockTree reads the MRU and hands it to `searchSlashCommands`; the pure
    // function's own tests supply the list themselves and cannot see this seam.
    addRecentCommand('done', RECENT_SLASH_PREFIX)
    addRecentCommand('todo', RECENT_SLASH_PREFIX)
    try {
      stubBlockTree({ load_page_subtree: () => emptySubtree })

      renderBlockTree()

      await waitFor(() => {
        expect(capturedSearchSlashCommands).toBeDefined()
      })

      const empty = await capturedSearchSlashCommands?.('')
      expect(empty?.slice(0, 2)).toMatchObject([
        { id: 'todo', category: RECENT_SLASH_CATEGORY },
        { id: 'done', category: RECENT_SLASH_CATEGORY },
      ])

      const typed = await capturedSearchSlashCommands?.('todo')
      expect(typed?.some((r) => r.category === RECENT_SLASH_CATEGORY)).toBe(false)
    } finally {
      removePreference(PREFERENCES.recentCommandsSlash, 'SPACE_TEST')
    }
  })

  it('searchSlashCommands filters commands by query', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('to-do')

    expect(results).toHaveLength(1)
    expect((results?.[0] as { id: string } | undefined)?.id).toBe('todo')
  })

  it('searchSlashCommands returns empty array when nothing matches', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('zzz_nonexistent')

    expect(results).toEqual([])
  })

  it('searchSlashCommands is case-insensitive', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('DONE')

    expect(results?.length).toBeGreaterThanOrEqual(1)
    expect((results?.[0] as { id: string } | undefined)?.id).toBe('done')
  })

  it('searchSlashCommands returns /link command when query matches "link"', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('link')

    expect(results?.some((r) => r.id === 'link')).toBe(true)
  })

  it('searchSlashCommands returns /tag command when query matches "tag"', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('tag')

    expect(results?.some((r) => r.id === 'tag')).toBe(true)
  })

  it('searchSlashCommands returns /code command when query matches "code"', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('code')

    expect(results?.some((r) => r.id === 'code')).toBe(true)
  })

  it('searchSlashCommands returns /assignee command when query matches "assignee"', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('assignee')

    expect(results?.some((r) => r.id === 'assignee')).toBe(true)
  })

  it('searchSlashCommands returns /location command when query matches "location"', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('location')

    expect(results?.some((r) => r.id === 'location')).toBe(true)
  })

  it('searchSlashCommands returns /query command when query matches "query"', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('query')

    expect(results?.some((r) => r.id === 'query')).toBe(true)
  })

  it('searchSlashCommands returns the table command for a "table" query', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('table')

    expect(results?.some((r) => r.id === 'table')).toBe(true)
  })

  it('/template opens the picker on the templates', async () => {
    seedPageWith('BLOCK_01')

    renderBlockTree({ autoCreateFirstBlock: false })

    useBlockStore.setState({ focusedBlockId: 'BLOCK_01' })

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    // Mock query_by_property → returns one template page
    // Then list_blocks → returns one child (for preview)
    stubBlockTree({
      query_by_property: () => ({
        items: [makeBlockRow({ id: 'TPL_01', block_type: 'page', content: 'My Template' })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      list_blocks: () => ({
        items: [
          makeBlockRow({
            id: 'CHILD_01',
            content: 'Template preview text',
            parent_id: 'TPL_01',
            position: 0,
          }),
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
    })

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'template', label: 'TEMPLATE' })
    })
    const picker = await screen.findByRole('dialog', { name: t('slash.templatePicker') })
    expect(await within(picker).findByRole('option', { name: /My Template/ })).toBeInTheDocument()
  })
})

// =========================================================================
// HandleQuerySave must not act on a stale queryBuilderBlockId
// across the `await pageStore.edit()`.
// =========================================================================

describe('BlockTree query builder save (#1016)', () => {
  /**
   * Open the query builder for `focusedBlockId` via the /query slash command,
   * returning once the modal is reported open and onSave is captured.
   */
  async function openQueryBuilderFor(blockId: string) {
    // Set focus, then let the component re-render so the captured
    // `onSlashCommand` closure (and thus `openQueryBuilder`) sees the new
    // focusedBlockId before we fire the slash command.
    await act(async () => {
      useBlockStore.setState({ focusedBlockId: blockId })
    })
    await act(async () => {
      capturedOnSlashCommand?.({ id: 'query', label: 'QUERY' })
    })
    // openQueryBuilder defers `setQueryBuilderOpen(true)` via startTransition.
    await waitFor(() => expect(capturedQueryOpen).toBe(true))
  }

  // NOTE on scope: under React's closure semantics the issue's
  // re-validation `if (queryBuilderBlockId !== blockId) return` is effectively
  // inert — `blockId` is captured from the SAME render's `queryBuilderBlockId`,
  // so the two are always equal inside one in-flight handler (a later render's
  // state change does not mutate this closure's captured value). The genuinely
  // load-bearing part of the fix is capturing `const blockId` at entry and
  // routing the write through it, which guarantees the query expression is
  // written to the block the dialog was opened for — never to a block that
  // became "current" while the write was awaiting. That data-corruption guard
  // is what this test pins down; the harmless re-check is also exercised.
  it('writes the query to the block the dialog opened for, even if focus moves mid-await', async () => {
    useMockEditor = true
    // Seed two editable blocks so both ids exist for edit().
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'BLOCK_A', content: '{{query status = "open"}}' }),
        makeBlock({ id: 'BLOCK_B' }),
      ],
      loading: false,
    })

    // Capture every edit_block target, and hang the write until we resolve it
    // so we can move focus to a different block while it is in flight.
    const editTargets: Array<{ blockId: string; toText: string }> = []
    const pendingEdit = deferred<CommandReturns['edit_block']>()
    stubBlockTree({
      edit_block: (args) => {
        editTargets.push({
          blockId: args['blockId'] as string,
          toText: args['toText'] as string,
        })
        return pendingEdit.promise
      },
    })

    renderBlockTree({ autoCreateFirstBlock: false })
    await waitFor(() => expect(capturedOnSlashCommand).toBeDefined())

    // Open the builder for BLOCK_A → queryBuilderBlockId === 'BLOCK_A'.
    await openQueryBuilderFor('BLOCK_A')

    // Kick off the save for BLOCK_A — it suspends on the pending edit_block.
    let savePromise: Promise<void> | undefined
    await act(async () => {
      savePromise = (capturedQuerySave as unknown as (e: string) => Promise<void>)?.(
        'status = "done"',
      )
    })

    // Move focus / re-open the builder for a DIFFERENT block mid-flight.
    await openQueryBuilderFor('BLOCK_B')

    // Let the in-flight write resolve (echo the same content we sent so the
    // store's echo-adopt path is a no-op).
    await act(async () => {
      pendingEdit.resolve(
        withOps(makeBlockRow({ id: 'BLOCK_A', content: '{{query status = "done"}}' })),
      )
      await savePromise
    })

    // The write must have targeted the entry block (BLOCK_A), never BLOCK_B —
    // the captured `blockId` is what protects against cross-block corruption.
    expect(editTargets).toHaveLength(1)
    expect(editTargets[0]).toEqual({ blockId: 'BLOCK_A', toText: '{{query status = "done"}}' })
  })

  it.each([
    ['an empty block', '', []],
    ['a block of spaces', '  ', []],
    ['a query', '{{query tag:old}}', []],
    ['a block with text', 'my notes', ['my notes']],
    ['a block whose content is null', null, []],
    ['a block with text before a query', 'see {{query tag:old}}', ['see {{query tag:old}}']],
    ['a block with text after a query', '{{query tag:old}} see', ['{{query tag:old}} see']],
  ])('writes the query built from %s, its text kept', async (_what, content, kept) => {
    const query = '{{query tag:new}}'
    useMockEditor = true
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'BLOCK_A', content, parent_id: 'PAGE_1' }),
        makeBlock({ id: 'CHILD', content: 'child', parent_id: 'BLOCK_A', depth: 1 }),
        makeBlock({ id: 'NEXT', content: 'next', parent_id: 'PAGE_1', position: 1 }),
      ],
      loading: false,
    })
    const created = vi.fn()
    stubBlockTree({
      edit_block: echoEditBlock,
      create_block: (args) => {
        created(args)
        return withOps(
          makeBlockRow({ id: args['blockId'] as string, content: args['content'] as string }),
        )
      },
      // The read after the save answers what the store holds.
      load_page_subtree: () => {
        const { blocks } = pageStore.getState()
        return { blocks, truncated: false, total: blocks.length }
      },
    })
    renderBlockTree({ autoCreateFirstBlock: false })
    await waitFor(() => expect(capturedOnSlashCommand).toBeDefined())
    await openQueryBuilderFor('BLOCK_A')

    await act(async () => {
      await (capturedQuerySave as unknown as (e: string) => Promise<void>)?.('tag:new')
    })

    const texts = pageStore.getState().blocks.map((block) => block.content)
    expect(texts).toEqual(
      kept.length > 0 ? [...kept, 'child', query, 'next'] : [query, 'child', 'next'],
    )
    expect(created).toHaveBeenCalledTimes(kept.length)
    expect(capturedQueryOpen).toBe(false)
  })

  it.each([
    ['unfolds a folded heading to show', '## Tasks', []],
    ['keeps a folded block folded above', 'my notes', ['BLOCK_A']],
  ])('%s the query it puts below', async (_what, content, stillFolded) => {
    useMockEditor = true
    localStorage.setItem('collapsed_ids:PAGE_1', JSON.stringify(['BLOCK_A']))
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'BLOCK_A', content, parent_id: 'PAGE_1' }),
        makeBlock({ id: 'CHILD', content: 'child', parent_id: 'BLOCK_A', depth: 1 }),
      ],
      loading: false,
    })
    stubBlockTree({
      create_block: (args) =>
        withOps(
          makeBlockRow({ id: args['blockId'] as string, content: args['content'] as string }),
        ),
      load_page_subtree: () => {
        const { blocks } = pageStore.getState()
        return { blocks, truncated: false, total: blocks.length }
      },
    })
    renderBlockTree({ autoCreateFirstBlock: false })
    await waitFor(() => expect(capturedOnSlashCommand).toBeDefined())
    expect(screen.queryByTestId('sortable-block-CHILD')).not.toBeInTheDocument()
    await openQueryBuilderFor('BLOCK_A')

    await act(async () => {
      await (capturedQuerySave as unknown as (e: string) => Promise<void>)?.('tag:new')
    })

    const query = pageStore.getState().blocks[2]
    expect(query?.content).toBe('{{query tag:new}}')
    expect(await screen.findByTestId(`sortable-block-${query?.id}`)).toBeInTheDocument()
    expect(JSON.parse(localStorage.getItem('collapsed_ids:PAGE_1') as string)).toEqual(stillFolded)
  })

  it('stays open when the new block cannot be created', async () => {
    useMockEditor = true
    pageStore.setState({
      blocks: [makeBlock({ id: 'BLOCK_A', content: 'my notes' })],
      loading: false,
    })
    stubBlockTree({
      create_block: () => {
        throw new Error('disk full')
      },
    })
    renderBlockTree({ autoCreateFirstBlock: false })
    await waitFor(() => expect(capturedOnSlashCommand).toBeDefined())
    await openQueryBuilderFor('BLOCK_A')

    await act(async () => {
      await (capturedQuerySave as unknown as (e: string) => Promise<void>)?.('tag:new')
    })

    expect(pageStore.getState().blocks.map((block) => block.content)).toEqual(['my notes'])
    expect(capturedQueryOpen).toBe(true)
  })

  it('stays open when its block is gone', async () => {
    useMockEditor = true
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_A' })], loading: false })
    stubBlockTree({
      edit_block: () => {
        throw new Error('not found')
      },
    })
    renderBlockTree({ autoCreateFirstBlock: false })
    await waitFor(() => expect(capturedOnSlashCommand).toBeDefined())
    await openQueryBuilderFor('BLOCK_A')
    act(() => pageStore.setState({ blocks: [] }))

    await act(async () => {
      await (capturedQuerySave as unknown as (e: string) => Promise<void>)?.('tag:new')
    })

    expect(capturedQueryOpen).toBe(true)
  })

  it('closes the dialog and reloads when the target block is unchanged across the await', async () => {
    useMockEditor = true
    pageStore.setState({
      blocks: [makeBlock({ id: 'BLOCK_A', content: '{{query status = "open"}}' })],
      loading: false,
    })

    let loadCalls = 0
    stubBlockTree({
      load_page_subtree: () => {
        loadCalls += 1
        return {
          blocks: [makeBlock({ id: 'BLOCK_A', parent_id: 'PAGE_1' })],
          truncated: false,
          total: 1,
        }
      },
      edit_block: () =>
        withOps(makeBlockRow({ id: 'BLOCK_A', content: '{{query status = "done"}}' })),
    })

    renderBlockTree({ autoCreateFirstBlock: false })
    await waitFor(() => expect(capturedOnSlashCommand).toBeDefined())

    await openQueryBuilderFor('BLOCK_A')

    const loadsBefore = loadCalls
    await act(async () => {
      await (capturedQuerySave as unknown as (e: string) => Promise<void>)?.('status = "done"')
    })

    // Happy path: write landed, block unchanged → dialog closes + reload runs.
    expect(capturedQueryOpen).toBe(false)
    expect(loadCalls).toBeGreaterThan(loadsBefore)
  })
})

// =========================================================================
// Cross-page navigation tests
// =========================================================================

describe('BlockTree cross-page navigation', () => {
  it('accepts onNavigateToPage prop without error', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })
    const onNav = vi.fn()

    renderBlockTree({ onNavigateToPage: onNav })

    await waitFor(() => {
      expect(capturedSearchTags).toBeDefined()
    })
    // No crash — prop is accepted
    expect(onNav).not.toHaveBeenCalled()
  })
})

// =========================================================================
// Resolve cache preload tests
// =========================================================================

describe('BlockTree resolve cache preload', () => {
  it('does NOT fetch pages or tags on mount (App.tsx preloads those)', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchTags).toBeDefined()
    })

    // Pages + tags preload is now done once by App.tsx via
    // useResolveStore.preload(), so BlockTree must NOT duplicate it.
    const pageCalls = mockedInvoke.mock.calls.filter(
      ([cmd, args]) =>
        cmd === 'list_blocks' &&
        (args as Record<string, unknown>)?.['blockType'] === 'page' &&
        (args as Record<string, unknown>)?.['limit'] === 1000,
    )
    expect(pageCalls).toHaveLength(0)

    const tagCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_all_tags_in_space')
    expect(tagCalls).toHaveLength(0)
  })

  it('preload fetches uncached ULIDs found in block content', async () => {
    const CONTENT_ULID = '01TESTUNCACHED0000000BLKX1'
    const blockWithLink = makeBlockRow({
      id: 'B1',
      content: `See [[${CONTENT_ULID}]] here`,
      parent_id: 'PAGE_1',
      position: 0,
    })
    const handleBatchResolve = (args: Record<string, unknown>) => {
      const ids = (args['ids'] ?? []) as string[]
      return ids
        .filter((id: string) => id === CONTENT_ULID)
        .map((id: string) => ({
          id,
          title: 'Referenced block',
          block_type: 'content',
          deleted: false,
        }))
    }
    stubBlockTree({
      load_page_subtree: (args) =>
        args['rootBlockId'] === 'PAGE_1'
          ? { blocks: [blockWithLink], truncated: false, total: 1 }
          : emptySubtree,
      batch_resolve: handleBatchResolve,
    })

    renderBlockTree({ autoCreateFirstBlock: false })

    await waitFor(
      () => {
        // Preload should call batch_resolve for the uncached ULID.
        // + Phase 3 — the wrapper now threads `scope`
        // (a tagged enum) instead of `spaceId`.
        expect(mockedInvoke).toHaveBeenCalledWith('batch_resolve', {
          ids: [CONTENT_ULID],
          scope: expect.anything(),
        })
      },
      { timeout: 3000 },
    )
  })

  it('preload handles API errors gracefully', async () => {
    stubBlockTree({ batch_resolve: () => Promise.reject(new Error('Network failure')) })

    renderBlockTree({ autoCreateFirstBlock: false })

    // Should not crash — component renders empty state
    await waitFor(() => {
      expect(screen.getByText('Creating first block\u2026')).toBeInTheDocument()
    })
  })
})

// =========================================================================
// handleNavigate tests
// =========================================================================

describe('BlockTree handleNavigate', () => {
  it('navigates to page block via onNavigateToPage', async () => {
    const PAGE_ID = '01TESTPAGE00000000000NAV01'
    const onNav = vi.fn()

    stubNavigation({
      get_block: (args) =>
        args['blockId'] === PAGE_ID
          ? makeBlockRow({
              id: PAGE_ID,
              block_type: 'page',
              content: 'Target Page Title',
              position: 0,
            })
          : makeBlockRow({ id: argBlockId(args) }),
    })

    renderBlockTree({ onNavigateToPage: onNav })

    await waitFor(() => {
      expect(capturedOnNavigate).toBeDefined()
    })

    await act(async () => {
      capturedOnNavigate?.(PAGE_ID)
    })

    await waitFor(() => {
      expect(onNav).toHaveBeenCalledWith(PAGE_ID, 'Target Page Title')
    })
  })

  it('navigates to content block in different tree — fetches parent title', async () => {
    const CONTENT_ID = '01TESTCONT00000000000NAV02'
    const PARENT_ID = '01TESTPAGE00000000000NAV03'
    const onNav = vi.fn()

    stubNavigation({
      get_block: (args) =>
        args['blockId'] === PARENT_ID
          ? makeBlockRow({
              id: PARENT_ID,
              block_type: 'page',
              content: 'Parent Page Title',
              position: 0,
            })
          : makeBlockRow({
              id: CONTENT_ID,
              content: 'Some block text',
              parent_id: PARENT_ID,
              page_id: PARENT_ID,
              position: 0,
            }),
    })

    // parentId differs from PARENT_ID so handleNavigate goes cross-page
    renderBlockTree({ parentId: 'DIFFERENT_PARENT', onNavigateToPage: onNav })

    await waitFor(() => {
      expect(capturedOnNavigate).toBeDefined()
    })

    await act(async () => {
      capturedOnNavigate?.(CONTENT_ID)
    })

    await waitFor(() => {
      // Should navigate to parent page with its title, NOT the content block's text
      // Also passes targetId for scroll-to-block
      expect(onNav).toHaveBeenCalledWith(PARENT_ID, 'Parent Page Title', CONTENT_ID)
    })
  })

  it('handles missing/deleted block without crashing', async () => {
    const onNav = vi.fn()

    stubNavigation({ get_block: () => Promise.reject(new Error('Block not found')) })

    renderBlockTree({ onNavigateToPage: onNav })

    await waitFor(() => {
      expect(capturedOnNavigate).toBeDefined()
    })

    // Should not throw
    await act(async () => {
      capturedOnNavigate?.('01NONEXISTENT00000000BLK01')
    })

    // onNavigateToPage should NOT be called for missing blocks
    expect(onNav).not.toHaveBeenCalled()
  })
})

// =========================================================================
// searchPages cache tests
// =========================================================================

describe('BlockTree searchPages caching', () => {
  it('searchPages short-query fallback caches results for subsequent calls', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchPages).toBeDefined()
    })

    // limit-clamp-followup — short query (≤2 chars) uses the cache
    // path that now hydrates from `list_all_pages_in_space` (flat
    // `PageHeading[]`), not the old paginated `list_blocks` shape.
    const pagesResp = [
      {
        id: 'P1',
        content: 'Alpha Page',
        todo_state: null,
        priority: null,
        due_date: null,
        scheduled_date: null,
      },
    ]
    // Route by command name to avoid resolve_page_by_alias consuming the mock
    stubBlockTree({ list_all_pages_in_space: () => pagesResp, resolve_page_by_alias: () => null })
    // Use short query (≤2 chars) to hit the cache path
    const result1 = await capturedSearchPages?.('al')

    expect(result1).toEqual([
      expect.objectContaining({ id: 'P1', label: 'Alpha Page' }),
      expect.objectContaining({ id: '__create__', label: 'al', isCreate: true }),
    ])

    // Second call — should NOT trigger another list_all_pages_in_space
    // call (cached in pagesListRef).  resolve_page_by_alias is still
    // called (not cached).
    const listCallsBefore = mockedInvoke.mock.calls.filter(
      (c) => c[0] === 'list_all_pages_in_space',
    ).length
    const result2 = await capturedSearchPages?.('al')
    const listCallsAfter = mockedInvoke.mock.calls.filter(
      (c) => c[0] === 'list_all_pages_in_space',
    ).length

    expect(listCallsAfter).toBe(listCallsBefore)
    expect(result2).toEqual([
      expect.objectContaining({ id: 'P1', label: 'Alpha Page' }),
      expect.objectContaining({ id: '__create__', label: 'al', isCreate: true }),
    ])
  })

  it('onCreatePage adds new page to search results', async () => {
    stubBlockTree({
      load_page_subtree: () => emptySubtree,
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Alpha Page' })],
      resolve_page_by_alias: () => null,
    })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnCreatePage).toBeDefined()
    })

    // Prime the cache first. `onCreatePage` appends
    // only into an ALREADY-FILLED `pagesListRef`: an empty one means "not
    // fetched for this space yet", and appending there would latch the one
    // created page as the whole space (the picker would then offer nothing
    // else for the rest of the session). This test asserts the intent that
    // survives the guard — a page created during a picker session that HAS a
    // filled cache is findable by that same session, without a re-fetch.
    await capturedSearchPages?.('al')

    // Phase 2 — onCreatePage routes through create_page_in_space,
    // which returns the new page's ULID (a plain string).
    stubBlockTree({ create_page_in_space: () => 'NEW_PAGE_ID' })

    await capturedOnCreatePage?.('Freshly Created')

    // The new page should appear in searchPages
    const results = await capturedSearchPages?.('freshly')
    const ids = results?.map((r) => r.id) ?? []
    expect(ids).toContain('NEW_PAGE_ID')
  })
})

// =========================================================================
// Priority slash commands tests
// =========================================================================

describe('BlockTree priority slash commands', () => {
  it('searchSlashCommands returns priority commands when query matches "priority"', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('priority')

    expect(results).toBeDefined()
    const ids = results?.map((r) => r.id) ?? []
    expect(ids).toContain('priority-high')
    expect(ids).toContain('priority-medium')
    expect(ids).toContain('priority-low')
  })

  it('priority commands have "PRIORITY 1/2/3" labels', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('priority')

    const rows = results?.map((r) => [r.label, r.description]) ?? []
    expect(rows).toContainEqual(['PRIORITY 1', 'Set high priority'])
    expect(rows).toContainEqual(['PRIORITY 2', 'Set medium priority'])
    expect(rows).toContainEqual(['PRIORITY 3', 'Set low priority'])
  })

  it('priority commands are not shown for empty query', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('')

    const ids = results?.map((r) => r.id) ?? []
    expect(ids).not.toContain('priority-high')
    expect(ids).not.toContain('priority-medium')
    expect(ids).not.toContain('priority-low')
  })

  it('onSlashCommand sets priority 1 for priority-high', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    stubBlockTree()

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'priority-high', label: 'PRIORITY 1 — Set high priority' })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'set_property',
        expect.objectContaining({
          blockId: 'A',
          key: 'priority',
          value: expect.objectContaining({ value_text: '1' }),
        }),
      )
    })
  })

  it('onSlashCommand sets priority 2 for priority-medium', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    stubBlockTree()

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'priority-medium', label: 'PRIORITY 2 — Set medium priority' })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'set_property',
        expect.objectContaining({
          blockId: 'A',
          key: 'priority',
          value: expect.objectContaining({ value_text: '2' }),
        }),
      )
    })
  })

  it('onSlashCommand sets priority 3 for priority-low', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    stubBlockTree()

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'priority-low', label: 'PRIORITY 3 — Set low priority' })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'set_property',
        expect.objectContaining({
          blockId: 'A',
          key: 'priority',
          value: expect.objectContaining({ value_text: '3' }),
        }),
      )
    })
  })

  it('passes priority prop to SortableBlock from block store field', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Priority block', priority: '2' })]

    pageStore.setState({ blocks: tree, loading: false })
    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-priority', '2')
    })
  })

  it('renders priority toggle button for each block', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'First' }),
      makeBlock({ id: 'B', content: 'Second' }),
    ]

    pageStore.setState({ blocks: tree, loading: false })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('priority-toggle-A')).toBeInTheDocument()
      expect(screen.getByTestId('priority-toggle-B')).toBeInTheDocument()
    })
  })

  it('priority toggle cycles priority via handleTogglePriority', async () => {
    const user = userEvent.setup()
    const tree = [makeBlock({ id: 'A', content: 'Block' })]

    pageStore.setState({ blocks: tree, loading: false })
    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('priority-toggle-A')).toBeInTheDocument()
    })

    await user.click(screen.getByTestId('priority-toggle-A'))

    // Should have called set_priority with 1 (cycling from none)
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_priority', {
        blockId: 'A',
        level: '1',
      })
    })

    // State should update to 1
    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-priority', '1')
    })
  })
})

// =========================================================================
// Repeat slash commands tests
// =========================================================================

describe('BlockTree repeat slash commands', () => {
  it('searchSlashCommands returns repeat preset commands when query matches "repeat"', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('repeat')

    expect(results).toBeDefined()
    const ids = results?.map((r) => r.id) ?? []
    expect(ids).toContain('repeat-daily')
    expect(ids).toContain('repeat-weekly')
    expect(ids).toContain('repeat-monthly')
    expect(ids).toContain('repeat-yearly')
  })

  it('repeat preset commands have correct labels', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('repeat')

    const rows = results?.map((r) => [r.label, r.description]) ?? []
    expect(rows).toContainEqual(['REPEAT DAILY', 'Every day'])
    expect(rows).toContainEqual(['REPEAT WEEKLY', 'Every week'])
    expect(rows).toContainEqual(['REPEAT MONTHLY', 'Every month'])
    expect(rows).toContainEqual(['REPEAT YEARLY', 'Every year'])
  })

  it('repeat preset commands are not shown for empty query', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('')

    const ids = results?.map((r) => r.id) ?? []
    expect(ids).not.toContain('repeat-daily')
    expect(ids).not.toContain('repeat-weekly')
    expect(ids).not.toContain('repeat-monthly')
    expect(ids).not.toContain('repeat-yearly')
  })

  it('onSlashCommand sets repeat property to weekly for repeat-weekly', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    stubBlockTree()

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'repeat-weekly', label: 'REPEAT WEEKLY — Every week' })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'A',
        key: 'repeat',
        value: {
          value_text: 'weekly',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
    })
  })

  it('onSlashCommand sets repeat property to daily for repeat-daily', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    stubBlockTree()

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'repeat-daily', label: 'REPEAT DAILY — Every day' })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'A',
        key: 'repeat',
        value: {
          value_text: 'daily',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
    })
  })

  it('onSlashCommand sets repeat property to monthly for repeat-monthly', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    stubBlockTree()

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'repeat-monthly', label: 'REPEAT MONTHLY — Every month' })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'A',
        key: 'repeat',
        value: {
          value_text: 'monthly',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
    })
  })

  it('onSlashCommand sets repeat property to yearly for repeat-yearly', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    stubBlockTree()

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'repeat-yearly', label: 'REPEAT YEARLY — Every year' })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'A',
        key: 'repeat',
        value: {
          value_text: 'yearly',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
    })
  })
})

// =========================================================================
// Repeat mode variants and end-condition tests (Tasks 6 & 7)
// =========================================================================

describe('BlockTree repeat mode variants', () => {
  it('searchSlashCommands returns .+ and ++ mode variants for repeat query', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('repeat')

    expect(results).toBeDefined()
    const ids = results?.map((r) => r.id) ?? []
    expect(ids).toContain('repeat-.+daily')
    expect(ids).toContain('repeat-.+weekly')
    expect(ids).toContain('repeat-.+monthly')
    expect(ids).toContain('repeat-++daily')
    expect(ids).toContain('repeat-++weekly')
    expect(ids).toContain('repeat-++monthly')
  })

  it('onSlashCommand sets repeat property with .+ prefix for from-completion mode', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    stubBlockTree()

    await act(async () => {
      capturedOnSlashCommand?.({
        id: 'repeat-.+weekly',
        label: 'REPEAT WEEKLY (from completion) — Weeks from when done',
      })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'A',
        key: 'repeat',
        value: {
          value_text: '.+weekly',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
    })
  })

  it('onSlashCommand sets repeat property with ++ prefix for catch-up mode', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    stubBlockTree()

    await act(async () => {
      capturedOnSlashCommand?.({
        id: 'repeat-++daily',
        label: 'REPEAT DAILY (catch-up) — Advance to next future date',
      })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'A',
        key: 'repeat',
        value: {
          value_text: '++daily',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
    })
  })

  it('repeat-remove deletes the repeat property', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    stubBlockTree()

    await act(async () => {
      capturedOnSlashCommand?.({
        id: 'repeat-remove',
        label: 'REPEAT REMOVE — Clear recurrence',
      })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
        blockId: 'A',
        key: 'repeat',
      })
    })
  })
})

describe('BlockTree repeat end-condition commands', () => {
  it('searchSlashCommands returns end-condition commands for repeat query', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('repeat')

    expect(results).toBeDefined()
    const ids = results?.map((r) => r.id) ?? []
    expect(ids).toContain('repeat-until')
    expect(ids).toContain('repeat-limit-5')
    expect(ids).toContain('repeat-limit-10')
    expect(ids).toContain('repeat-limit-20')
    expect(ids).toContain('repeat-limit-remove')
  })

  it('repeat-until opens date picker with repeat-until mode', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })
    useMockEditor = true

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    await act(async () => {
      capturedOnSlashCommand?.({
        id: 'repeat-until',
        label: 'REPEAT UNTIL — Stop repeating after a date',
      })
    })

    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Repeat until' })).toBeInTheDocument()
    })
  })

  it('handleDatePick sets repeat-until property when date is selected', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })
    useMockEditor = true

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    // Open the date picker in repeat-until mode
    await act(async () => {
      capturedOnSlashCommand?.({
        id: 'repeat-until',
        label: 'REPEAT UNTIL — Stop repeating after a date',
      })
    })

    await waitFor(() => {
      expect(mockCalendarOnSelect).toBeDefined()
    })

    // Simulate selecting June 30, 2026 from the calendar
    await act(async () => {
      mockCalendarOnSelect?.(new Date(2026, 5, 30))
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'A',
        key: 'repeat-until',
        value: {
          value_text: null,
          value_num: null,
          value_date: '2026-06-30',
          value_ref: null,
          value_bool: null,
        },
      })
    })
  })

  it('repeat-limit sets repeat-count property', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    stubBlockTree()

    await act(async () => {
      capturedOnSlashCommand?.({
        id: 'repeat-limit-10',
        label: 'REPEAT LIMIT 10 — Stop after 10 occurrences',
      })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'A',
        key: 'repeat-count',
        value: {
          value_text: null,
          value_num: 10,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
    })
  })

  it('repeat-limit-remove deletes end condition properties', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    stubBlockTree()

    await act(async () => {
      capturedOnSlashCommand?.({
        id: 'repeat-limit-remove',
        label: 'REPEAT LIMIT REMOVE — Clear end condition',
      })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
        blockId: 'A',
        key: 'repeat-count',
      })
      expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
        blockId: 'A',
        key: 'repeat-until',
      })
    })
  })
})

// =========================================================================
// Effort slash commands tests
// =========================================================================

describe('BlockTree effort slash commands', () => {
  it('searchSlashCommands returns effort presets when query matches "effort"', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('effort')

    expect(results).toBeDefined()
    const ids = results?.map((r) => r.id) ?? []
    expect(ids).toContain('effort-15m')
    expect(ids).toContain('effort-30m')
    expect(ids).toContain('effort-1h')
    expect(ids).toContain('effort-2h')
    expect(ids).toContain('effort-4h')
    expect(ids).toContain('effort-1d')
  })

  it('effort-1h preset sets effort property to "1h"', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    stubBlockTree()

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'effort-1h', label: 'EFFORT 1h — 1 hour' })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'A',
        key: 'effort',
        value: {
          value_text: '1h',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
    })
  })
})

// =========================================================================
// Due date slash command tests
// =========================================================================

describe('BlockTree due slash command', () => {
  it('searchSlashCommands returns due command when query matches "due"', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('due')

    expect(results).toBeDefined()
    const ids = results?.map((r) => r.id) ?? []
    expect(ids).toContain('due')
  })

  it('due command has correct label', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('due')

    const dueItem = results?.find((r) => r.id === 'due')
    expect(dueItem).toBeDefined()
    expect(dueItem?.label).toContain('DUE')
  })

  it('due command is not returned for non-matching query', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('zzz_nothing')
    const ids = results?.map((r) => r.id) ?? []
    expect(ids).not.toContain('due')
  })
})

// =========================================================================
// Scheduled date slash command tests
// =========================================================================

describe('BlockTree schedule slash command', () => {
  it('searchSlashCommands returns schedule command when query matches "schedule"', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('schedule')

    expect(results).toBeDefined()
    const ids = results?.map((r) => r.id) ?? []
    expect(ids).toContain('schedule')
  })

  it('schedule command has correct label', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('schedule')

    const scheduleItem = results?.find((r) => r.id === 'schedule')
    expect(scheduleItem).toBeDefined()
    expect(scheduleItem?.label).toContain('SCHEDULED')
  })

  it('schedule command is not returned for non-matching query', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('zzz_nothing')
    const ids = results?.map((r) => r.id) ?? []
    expect(ids).not.toContain('schedule')
  })

  it('sets scheduled date on block when /schedule command is executed', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Some block', parent_id: 'PAGE_1' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    // Return block A for list_blocks so load() doesn't wipe the store
    stubBlockTree({
      list_blocks: (args) =>
        args['parentId'] === 'PAGE_1'
          ? { items: tree.slice(0, 1), next_cursor: null, has_more: false, total_count: null }
          : emptyPage,
    })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    // Trigger the /schedule command to open the date picker in schedule mode
    await act(async () => {
      capturedOnSlashCommand?.({ id: 'schedule', label: 'SCHEDULED — Set scheduled date on block' })
    })

    // The date picker should now be open
    await waitFor(() => {
      expect(mockCalendarOnSelect).toBeDefined()
    })

    stubBlockTree({
      set_scheduled_date: () =>
        withOps(
          makeBlockRow({
            id: 'A',
            content: 'Some block',
            position: 0,
            scheduled_date: '2025-03-15',
          }),
        ),
    })

    // Simulate selecting March 15, 2025 from the calendar
    await act(async () => {
      mockCalendarOnSelect?.(new Date(2025, 2, 15))
    })

    // Verify set_scheduled_date was called
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_scheduled_date', {
        blockId: 'A',
        date: '2025-03-15',
      })
    })

    // Verify block store was updated optimistically
    await waitFor(() => {
      const block = pageStore.getState().blocks.find((b) => b.id === 'A')
      expect((block as unknown as Record<string, unknown>)?.['scheduled_date']).toBe('2025-03-15')
    })

    // Verify it did NOT call create_block (no date page created)
    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'create_block',
      expect.objectContaining({ content: '2025-03-15' }),
    )
  })
})

// =========================================================================
// Heading slash command execution tests
// =========================================================================

describe('BlockTree heading slash command execution', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  it('when /h1 is selected, block content gets "# " prefix', async () => {
    const tree = [makeBlock({ id: 'A', content: 'My heading text' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    // Mock edit_block call — #2468: resolves a WithOps envelope (op_refs).
    // `edit_block` resolves a `WithOps<BlockRow>` envelope.
    stubBlockTree({
      edit_block: (args) => ({
        ...makeBlockRow({ id: 'A', content: args['toText'] as string }),
        op_refs: [{ device_id: 'dev1', seq: 3 }],
      }),
    })

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'h1', label: 'Heading 1 — Large heading' })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
        blockId: 'A',
        toText: '# My heading text',
        baseText: 'My heading text',
      })
    })

    // Store should reflect the new content
    await waitFor(() => {
      const block = pageStore.getState().blocks.find((b) => b.id === 'A')
      expect(block?.content).toBe('# My heading text')
    })
  })

  it('when /h3 is selected, block content gets "### " prefix', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Small heading' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    // `edit_block` resolves a `WithOps<BlockRow>` envelope.
    stubBlockTree({
      edit_block: (args) => ({
        ...makeBlockRow({ id: 'A', content: args['toText'] as string }),
        op_refs: [{ device_id: 'dev1', seq: 3 }],
      }),
    })

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'h3', label: 'Heading 3 — Small heading' })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
        blockId: 'A',
        toText: '### Small heading',
        baseText: 'Small heading',
      })
    })

    await waitFor(() => {
      const block = pageStore.getState().blocks.find((b) => b.id === 'A')
      expect(block?.content).toBe('### Small heading')
    })
  })

  it('when /h2 is selected, block content gets "## " prefix', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Medium' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    // `edit_block` resolves a `WithOps<BlockRow>` envelope.
    stubBlockTree({
      edit_block: (args) => ({
        ...makeBlockRow({ id: 'A', content: args['toText'] as string }),
        op_refs: [{ device_id: 'dev1', seq: 3 }],
      }),
    })

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'h2', label: 'Heading 2 — Medium heading' })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
        blockId: 'A',
        toText: '## Medium',
        baseText: 'Medium',
      })
    })
  })

  it('heading commands appear in searchSlashCommands when query matches', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('heading')

    expect(results).toBeDefined()
    const ids = results?.map((r) => r.id) ?? []
    expect(ids).toContain('h1')
    expect(ids).toContain('h2')
    expect(ids).toContain('h3')
  })
})

// =========================================================================
// Aria-live announcements (#41, #47, #48)
// =========================================================================

const mockedAnnounce = vi.mocked(announce)

describe('BlockTree aria-live announcements', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  // ── #41 — Focus change announcements ──────────────────────────────

  it('announces block content when navigating to previous block', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'First block' }),
      makeBlock({ id: 'B', content: 'Second block' }),
    ]

    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'B' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.onFocusPrev).toBeDefined()
    })

    act(() => {
      capturedBlockKeyboardOpts?.onFocusPrev?.()
    })

    expect(mockedAnnounce).toHaveBeenCalledWith('Editing block: First block')
  })

  it('announces block content when navigating to next block', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'First block' }),
      makeBlock({ id: 'B', content: 'Second block' }),
    ]

    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.onFocusNext).toBeDefined()
    })

    act(() => {
      capturedBlockKeyboardOpts?.onFocusNext?.()
    })

    expect(mockedAnnounce).toHaveBeenCalledWith('Editing block: Second block')
  })

  it('announces "empty block" when navigating to a block with no content', async () => {
    const tree = [
      makeBlock({ id: 'A', content: '' }),
      makeBlock({ id: 'B', content: 'Has content' }),
    ]

    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'B' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.onFocusPrev).toBeDefined()
    })

    act(() => {
      capturedBlockKeyboardOpts?.onFocusPrev?.()
    })

    expect(mockedAnnounce).toHaveBeenCalledWith('Editing block: empty block')
  })

  it('truncates long content to 50 characters in focus announcement', async () => {
    const longContent = 'A'.repeat(80)
    const tree = [
      makeBlock({ id: 'A', content: longContent }),
      makeBlock({ id: 'B', content: 'Short' }),
    ]

    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'B' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.onFocusPrev).toBeDefined()
    })

    act(() => {
      capturedBlockKeyboardOpts?.onFocusPrev?.()
    })

    expect(mockedAnnounce).toHaveBeenCalledWith(`Editing block: ${'A'.repeat(50)}`)
  })

  // ── #48 — Delete block announcement ───────────────────────────────

  it('announces "Block deleted" when a block is deleted', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'First' }),
      makeBlock({ id: 'B', content: 'Second' }),
    ]

    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'B' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.onDeleteBlock).toBeDefined()
    })

    act(() => {
      capturedBlockKeyboardOpts?.onDeleteBlock?.()
    })

    expect(mockedAnnounce).toHaveBeenCalledWith('Block deleted')
  })

  // ── #47 — Task state change announcement ──────────────────────────

  it('announces task state when cycling from none to TODO via button click', async () => {
    const user = userEvent.setup()
    const tree = [makeBlock({ id: 'A', content: 'Task block' })]

    pageStore.setState({ blocks: tree, loading: false })
    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('todo-toggle-A')).toBeInTheDocument()
    })

    await user.click(screen.getByTestId('todo-toggle-A'))

    await waitFor(() => {
      expect(mockedAnnounce).toHaveBeenCalledWith('Task state: To do')
    })
  })

  it('announces task state when cycling from TODO to DOING', async () => {
    const user = userEvent.setup()
    const tree = [makeBlock({ id: 'A', content: 'Task block', todo_state: 'TODO' })]

    pageStore.setState({ blocks: tree, loading: false })
    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-todo-state', 'TODO')
    })

    await user.click(screen.getByTestId('todo-toggle-A'))

    await waitFor(() => {
      expect(mockedAnnounce).toHaveBeenCalledWith('Task state: In progress')
    })
  })

  it('announces "Task state: Cancelled" when cycling from DONE to CANCELLED', async () => {
    const user = userEvent.setup()
    const tree = [makeBlock({ id: 'A', content: 'Task block', todo_state: 'DONE' })]

    pageStore.setState({ blocks: tree, loading: false })
    stubBlockTree({ get_property: () => null })

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-todo-state', 'DONE')
    })

    await user.click(screen.getByTestId('todo-toggle-A'))

    await waitFor(() => {
      expect(mockedAnnounce).toHaveBeenCalledWith('Task state: Cancelled')
    })
  })

  it('announces "Task state: none" when cycling from CANCELLED to none', async () => {
    const user = userEvent.setup()
    const tree = [makeBlock({ id: 'A', content: 'Task block', todo_state: 'CANCELLED' })]

    pageStore.setState({ blocks: tree, loading: false })
    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-todo-state', 'CANCELLED')
    })

    await user.click(screen.getByTestId('todo-toggle-A'))

    await waitFor(() => {
      expect(mockedAnnounce).toHaveBeenCalledWith('Task state: none')
    })
  })
})

// =========================================================================
// handleNavigate — same-tree local navigation
// =========================================================================

describe('BlockTree handleNavigate — same-tree navigation', () => {
  it('same-tree navigation focuses the target block without calling onNavigateToPage', async () => {
    const BLOCK_ID = '01TESTLOCAL0000000000NAV01'
    const onNav = vi.fn()

    stubNavigation({
      get_block: () => makeBlockRow({ id: BLOCK_ID, content: 'Local block text', position: 0 }),
    })

    renderBlockTree({ onNavigateToPage: onNav })

    await waitFor(() => {
      expect(capturedOnNavigate).toBeDefined()
    })

    await act(async () => {
      capturedOnNavigate?.(BLOCK_ID)
    })

    // Same-tree: should NOT call onNavigateToPage
    expect(onNav).not.toHaveBeenCalled()
    // Should set focus to the target block
    await waitFor(() => {
      expect(useBlockStore.getState().focusedBlockId).toBe(BLOCK_ID)
    })
  })

  it('navigates to parent page with fallback Untitled when parent fetch fails', async () => {
    const CONTENT_ID = '01TESTCONT00000000000NAV04'
    const PARENT_ID = '01TESTPAGE00000000000NAV05'
    const onNav = vi.fn()

    stubNavigation({
      get_block: (args) => {
        // The parent fetch fails; the content block itself resolves.
        if (args['blockId'] === PARENT_ID) return Promise.reject(new Error('Parent not found'))
        return makeBlockRow({
          id: CONTENT_ID,
          content: 'Cross-page block',
          parent_id: PARENT_ID,
          page_id: PARENT_ID,
          position: 0,
        })
      },
    })

    renderBlockTree({ parentId: 'DIFFERENT_ROOT', onNavigateToPage: onNav })

    await waitFor(() => {
      expect(capturedOnNavigate).toBeDefined()
    })

    await act(async () => {
      capturedOnNavigate?.(CONTENT_ID)
    })

    // Should navigate to parent page with fallback title
    await waitFor(() => {
      expect(onNav).toHaveBeenCalledWith(PARENT_ID, 'Untitled', CONTENT_ID)
    })
  })
})

// =========================================================================
// handleDeleteBlock
// =========================================================================

describe('BlockTree handleDeleteBlock', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  it('deleting a block calls delete_block via invoke', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'First' }),
      makeBlock({ id: 'B', content: 'Second' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'B' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.onDeleteBlock).toBeDefined()
    })

    act(() => {
      capturedBlockKeyboardOpts?.onDeleteBlock?.()
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('delete_block', { blockId: 'B' })
    })
  })

  it('deleting the only block in the tree is prevented (#75)', async () => {
    const tree = [makeBlock({ id: 'ONLY', content: 'The only block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'ONLY' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.onDeleteBlock).toBeDefined()
    })

    act(() => {
      capturedBlockKeyboardOpts?.onDeleteBlock?.()
    })

    // Block should NOT be deleted — guard prevents it
    expect(pageStore.getState().blocks).toHaveLength(1)
    expect(useBlockStore.getState().focusedBlockId).toBe('ONLY')
    expect(toast.error).toHaveBeenCalledWith('Cannot delete the last block on a page')
  })

  it('deleting a focused block moves focus to the previous block', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'First' }),
      makeBlock({ id: 'B', content: 'Second' }),
      makeBlock({ id: 'C', content: 'Third' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'B' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.onDeleteBlock).toBeDefined()
    })

    act(() => {
      capturedBlockKeyboardOpts?.onDeleteBlock?.()
    })

    // Focus should move to previous block A
    await waitFor(() => {
      expect(useBlockStore.getState().focusedBlockId).toBe('A')
    })
  })

  it('deleting the first block moves focus to the next block', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'First' }),
      makeBlock({ id: 'B', content: 'Second' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.onDeleteBlock).toBeDefined()
    })

    act(() => {
      capturedBlockKeyboardOpts?.onDeleteBlock?.()
    })

    // Since A is the first block (idx=0), focus moves to the next block B
    await waitFor(() => {
      expect(useBlockStore.getState().focusedBlockId).toBe('B')
    })
  })
})

// =========================================================================
// handleMergeWithPrev (Backspace at start merges with previous block)
// =========================================================================

describe('BlockTree handleMergeWithPrev', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  /** Press Backspace-at-start on the focused block and wait for the merge to settle. */
  async function mergeWithPrev(): Promise<void> {
    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.['onMergeWithPrev']).toBeDefined()
    })
    await act(async () => {
      await (
        capturedBlockKeyboardOpts as { onMergeWithPrev: () => Promise<void> }
      ).onMergeWithPrev()
    })
  }

  /** The old multi-command merge, which #6531 replaced with one `merge_blocks`. */
  function expectNoPiecewiseMerge(): void {
    expect(mockedInvoke).not.toHaveBeenCalledWith('edit_block', expect.anything())
    expect(mockedInvoke).not.toHaveBeenCalledWith('move_blocks_batch', expect.anything())
    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', expect.anything())
  }

  it('merge concatenates previous block content with current and removes current', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'Hello ' }),
      makeBlock({ id: 'B', content: 'World' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'B' })

    stubBlockTree()

    renderBlockTree()
    await mergeWithPrev()

    // One `merge_blocks` joins the text into A and deletes B …
    expect(mockedInvoke).toHaveBeenCalledWith('merge_blocks', {
      request: { blockId: 'B', intoId: 'A', mergedText: 'Hello World', baseText: 'Hello ' },
    })
    expectNoPiecewiseMerge()
    // … and the store keeps the merge once the backend has answered.
    expect(pageStore.getState().blocksById.get('A')?.content).toBe('Hello World')
    expect(pageStore.getState().blocksById.has('B')).toBe(false)
    // Focus should move to previous block
    expect(useBlockStore.getState().focusedBlockId).toBe('A')
  })

  // Merging away a block that HAS CHILDREN keeps the children: the
  // backend moves them onto the merge target inside `merge_blocks`, so
  // its delete cannot cascade onto them. These exercise the REAL page store.
  it('moves the merged-away block’s children onto the target with the merge (#1342)', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'Alpha', parent_id: 'PAGE_1', position: 0 }),
      makeBlock({ id: 'B', content: 'Beta', parent_id: 'PAGE_1', position: 1 }),
      makeBlock({ id: 'B1', content: 'B-one', parent_id: 'B', position: 0, depth: 1 }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'B' })

    // The MOUNT load reflects the pre-merge tree (B1 still under B).
    stubBlockTree({
      merge_blocks: () =>
        withOps({
          block: makeBlockRow({ id: 'A', content: 'AlphaBeta', parent_id: 'PAGE_1', position: 0 }),
          moves: [{ block_id: 'B1', new_parent_id: 'A', new_position: 0 }],
        }),
      load_page_subtree: () => ({
        blocks: [
          { ...makeBlock(tree[0]), parent_id: 'PAGE_1', position: 0 },
          { ...makeBlock(tree[1]), parent_id: 'PAGE_1', position: 1 },
          { ...makeBlock(tree[2]), parent_id: 'B', position: 0 },
        ],
        truncated: false,
        total: 3,
      }),
    })

    renderBlockTree()
    await mergeWithPrev()

    expect(mockedInvoke).toHaveBeenCalledWith('merge_blocks', {
      request: { blockId: 'B', intoId: 'A', mergedText: 'AlphaBeta', baseText: 'Alpha' },
    })
    expectNoPiecewiseMerge()
    const after = pageStore.getState().blocksById
    expect(after.get('A')?.content).toBe('AlphaBeta')
    expect(after.has('B')).toBe(false)
    expect(after.get('B1')?.parent_id).toBe('A')
  })

  it('keeps the source block and its children when merge_blocks is refused (#1342)', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'Alpha', parent_id: 'PAGE_1', position: 0 }),
      makeBlock({ id: 'B', content: 'Beta', parent_id: 'PAGE_1', position: 1 }),
      makeBlock({ id: 'B1', content: 'B-one', parent_id: 'B', position: 0, depth: 1 }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'B' })

    stubBlockTree({
      merge_blocks: () => Promise.reject(new Error('test: merge_blocks rejected')),
      load_page_subtree: () => ({
        blocks: [
          { ...makeBlock(tree[0]), parent_id: 'PAGE_1', position: 0 },
          { ...makeBlock(tree[1]), parent_id: 'PAGE_1', position: 1 },
          { ...makeBlock(tree[2]), parent_id: 'B', position: 0 },
        ],
        truncated: false,
        total: 3,
      }),
    })

    renderBlockTree()
    await mergeWithPrev()

    // CRITICAL: nothing else was sent — the child subtree is not lost — and
    // the store is back to the pre-merge tree.
    expectNoPiecewiseMerge()
    const after = pageStore.getState().blocksById
    expect(after.get('A')?.content).toBe('Alpha')
    expect(after.get('B')?.content).toBe('Beta')
    expect(after.get('B1')?.parent_id).toBe('B')
  })

  it('gives the source block back, with one toast, when merge_blocks is refused', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Alpha' }), makeBlock({ id: 'B', content: 'Beta' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'B' })

    stubBlockTree({ merge_blocks: () => Promise.reject(new Error('test: merge_blocks rejected')) })

    renderBlockTree()
    await mergeWithPrev()

    // Both blocks are back as they were, and nothing was written to undo it.
    expect(pageStore.getState().blocksById.get('A')?.content).toBe('Alpha')
    expect(pageStore.getState().blocksById.get('B')?.content).toBe('Beta')
    expectNoPiecewiseMerge()
    // No merge success: focus is back on the block the user merged away.
    expect(useBlockStore.getState().focusedBlockId).toBe('B')
    // The store toasts; the hook does not add a second one. (The suppressed
    // mount-time load toasts too, under its own message.)
    const mergeToasts = vi
      .mocked(toast.error)
      .mock.calls.filter(([message]) => message === 'Failed to merge blocks')
    expect(mergeToasts).toHaveLength(1)
  })

  it('merge on first block is a no-op', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Only block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      const handler = capturedBlockKeyboardOpts?.['onMergeWithPrev']
      expect(handler).toBeDefined()
    })

    // Handler short-circuits sync on first block. Wrap in act(async) so
    // any chained microtask settles before asserting absence of the IPC
    // calls.
    await act(async () => {
      ;(capturedBlockKeyboardOpts?.['onMergeWithPrev'] as () => void)?.()
    })

    expect(mockedInvoke).not.toHaveBeenCalledWith('merge_blocks', expect.anything())
    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', expect.anything())
  })
})

// =========================================================================
// Turn-into / Duplicate on a DIRTY focused block — the context menu opens
// without flushing (its data-editor-portal suppresses the blur persist), so
// the store content lags live typing. Both actions must flush the mounted
// editor before reading store content; Turn-into must also remount so the
// conversion is visible and the next blur can't silently overwrite it.
// =========================================================================

describe('BlockTree Turn-into / Duplicate flush the dirty focused editor', () => {
  const originalOnNewAction = useUndoStore.getState().onNewAction

  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  afterEach(() => {
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction: originalOnNewAction })
  })

  it('Turn into converts the LIVE editor content and remounts with the converted content', async () => {
    // Store lags: persisted 'hello', live editor holds 'hello world'.
    pageStore.setState({ blocks: [makeBlock({ id: 'b1', content: 'hello' })], loading: false })
    useBlockStore.setState({ focusedBlockId: 'b1' })
    mockActiveBlockId = 'b1'
    mockUnmountReturn = 'hello world' // flush captures the live doc

    renderBlockTree()
    await waitFor(() => {
      expect(capturedBlockActions?.onTurnInto).toBeDefined()
    })

    await act(async () => {
      await capturedBlockActions?.onTurnInto?.('b1', 'h1')
    })

    // The conversion is computed from the flushed LIVE text, not the stale
    // store snapshot ('# hello').
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
        blockId: 'b1',
        toText: '# hello world',
        baseText: 'hello world',
      })
    })
    // The editor is remounted with the converted content so the conversion is
    // visible and its blur baseline can't re-persist the pre-conversion doc.
    expect(mockMount).toHaveBeenCalledWith('b1', '# hello world')
  })

  it('Turn into on a non-focused block keeps the store read (no flush, no remount)', async () => {
    pageStore.setState({
      blocks: [makeBlock({ id: 'b1', content: 'hello' }), makeBlock({ id: 'b2', content: 'x' })],
      loading: false,
    })
    useBlockStore.setState({ focusedBlockId: 'b2' })
    mockActiveBlockId = 'b2'

    renderBlockTree()
    await waitFor(() => {
      expect(capturedBlockActions?.onTurnInto).toBeDefined()
    })

    await act(async () => {
      await capturedBlockActions?.onTurnInto?.('b1', 'h1')
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
        blockId: 'b1',
        toText: '# hello',
        baseText: 'hello',
      })
    })
    // The mounted editor (on b2) is untouched.
    expect(mockUnmount).not.toHaveBeenCalled()
    expect(mockMount).not.toHaveBeenCalledWith('b1', expect.anything())
  })

  // The context-menu Turn-into path additionally writes the
  // `listStyle` property `blockType` implies, alongside its content edit
  // (bare — no `1. ` marker; see `block-type-convert.ts`).
  it('Turn into numbered-list writes content bare AND sets listStyle=ordered', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'b1', content: 'hello' })], loading: false })
    useBlockStore.setState({ focusedBlockId: 'b1' })
    mockActiveBlockId = 'b1'
    mockUnmountReturn = 'hello'

    renderBlockTree()
    await waitFor(() => {
      expect(capturedBlockActions?.onTurnInto).toBeDefined()
    })

    await act(async () => {
      await capturedBlockActions?.onTurnInto?.('b1', 'numbered-list')
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
        blockId: 'b1',
        toText: 'hello',
        baseText: null,
      })
    })
    expect(vi.mocked(setListStyle)).toHaveBeenCalledWith('b1', 'ordered')
  })

  it.each([
    ['is written', false],
    ['is refused', true],
  ])(
    'Turn into numbered-list shows the number before its edit, which %s, answers',
    async (_, refused) => {
      pageStore.setState({ blocks: [makeBlock({ id: 'b1', content: '# hello' })], loading: false })
      useBlockStore.setState({ focusedBlockId: 'b2' })
      mockActiveBlockId = 'b2'
      const seen: unknown[] = []
      const stopViewing = onListStyleShown((blockId, style) => {
        seen.push([blockId, style])
        return (written) => seen.push(written)
      })
      onTestFinished(stopViewing)

      renderBlockTree()
      await waitFor(() => {
        expect(capturedBlockActions?.onTurnInto).toBeDefined()
      })
      let shownAtEdit: unknown[] = []
      stubBlockTree({
        edit_block: (args) => {
          shownAtEdit = [...seen]
          if (refused) throw new Error('refused')
          return echoEditBlock(args)
        },
      })
      await act(async () => {
        await capturedBlockActions?.onTurnInto?.('b1', 'numbered-list')
      })

      expect(shownAtEdit).toEqual([['b1', 'ordered']])
      expect(seen).toEqual([['b1', 'ordered'], !refused])
    },
  )

  it('Turn into → Callout → Warning writes a warning callout', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'b1', content: 'hello' })], loading: false })
    useBlockStore.setState({ focusedBlockId: 'b2' })
    mockActiveBlockId = 'b2'

    renderBlockTree()
    await waitFor(() => {
      expect(capturedBlockActions?.onTurnInto).toBeDefined()
    })

    await act(async () => {
      await capturedBlockActions?.onTurnInto?.('b1', 'callout', 'warning')
    })

    await waitFor(() => {
      expect(pageStore.getState().blocksById.get('b1')?.content).toBe('> [!WARNING] hello')
    })
  })

  it('Turn into a non-list type (h1) clears listStyle (setListStyle none)', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'b1', content: 'hello' })], loading: false })
    useBlockStore.setState({ focusedBlockId: 'b1' })
    mockActiveBlockId = 'b1'
    mockUnmountReturn = 'hello'

    renderBlockTree()
    await waitFor(() => {
      expect(capturedBlockActions?.onTurnInto).toBeDefined()
    })

    await act(async () => {
      await capturedBlockActions?.onTurnInto?.('b1', 'h1')
    })

    await waitFor(() => {
      expect(vi.mocked(setListStyle)).toHaveBeenCalledWith('b1', 'none')
    })
  })

  // The style write joins the conversion's undo entry.
  it('Turn into a bullet list records its style write in the undo entry', async () => {
    const styleRef = { device_id: 'dev1', seq: 9 }
    vi.mocked(setListStyle).mockResolvedValueOnce([styleRef])
    useUndoStore.setState({ pages: new Map() })
    pageStore.setState({ blocks: [makeBlock({ id: 'b1', content: 'hello' })], loading: false })
    useBlockStore.setState({ focusedBlockId: 'b2' })
    mockActiveBlockId = 'b2'

    renderBlockTree()
    await waitFor(() => {
      expect(capturedBlockActions?.onTurnInto).toBeDefined()
    })

    await act(async () => {
      await capturedBlockActions?.onTurnInto?.('b1', 'bullet-list')
    })

    expect(
      useUndoStore
        .getState()
        .pages.get('PAGE_1')
        ?.undoStack.map((e) => e.refs),
    ).toEqual([[styleRef]])
  })

  it('an undo pressed before Turn into has written the list style takes back both writes', async () => {
    const editRef = { device_id: 'dev1', seq: 8 }
    const styleRef = { device_id: 'dev1', seq: 9 }
    const style = deferred<(typeof styleRef)[]>()
    vi.mocked(setListStyle).mockReturnValueOnce(style.promise)
    const undone = vi.fn()
    stubBlockTree({
      edit_block: (args) => ({
        ...makeBlockRow({ id: 'b1', content: args['toText'] as string }),
        op_refs: [editRef],
      }),
      undo_ops: (args) => {
        undone(args['ops'])
        return (args['ops'] as (typeof editRef)[]).map((ref) => ({
          reversed_op: ref,
          reversed_op_type: 'edit_block',
          block_id: 'b1',
          property_key: null,
          new_op_ref: { ...ref, seq: ref.seq + 10 },
          new_op_type: 'edit_block',
          is_redo: false,
        }))
      },
    })
    useUndoStore.setState({ pages: new Map() })
    pageStore.setState({ blocks: [makeBlock({ id: 'b1', content: 'hello' })], loading: false })
    useBlockStore.setState({ focusedBlockId: 'b2' })
    mockActiveBlockId = 'b2'
    renderBlockTree()
    await waitFor(() => {
      expect(capturedBlockActions?.onTurnInto).toBeDefined()
    })

    await act(async () => {
      const turned = capturedBlockActions?.onTurnInto?.('b1', 'h1')
      await vi.waitFor(() => expect(setListStyle).toHaveBeenCalledWith('b1', 'none'))
      const undo = useUndoStore.getState().undo('PAGE_1')
      style.resolve([styleRef])
      await Promise.all([turned, undo])
    })

    expect(undone).toHaveBeenCalledExactlyOnceWith([styleRef, editRef])
  })

  // Turn into must notify the undo store the same way every other
  // content-edit mutation does. `pageStore.edit()` funnels every successful
  // write through `notifyUndoNewAction` (page-blocks-reducers.ts), which
  // resets the page's redo stack (`reanchorAfterRemoteOps` in undo.ts, the note on why
  // unaccounted-for ops shift the positional indexing). Pre-fix,
  // `handleTurnInto` wrote via a raw `editBlock` IPC call that never touched
  // the undo store, so a conversion left a stale redo entry that could later
  // clobber the converted content (see useBlockSlashCommands/helpers.ts's
  // `notifyUndo`, fixed for the identical gap in slash commands).
  it('Turn into notifies the undo store (onNewAction) so the redo stack resets', async () => {
    const onNewAction = vi.fn()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })

    pageStore.setState({ blocks: [makeBlock({ id: 'b1', content: 'hello' })], loading: false })
    useBlockStore.setState({ focusedBlockId: 'b1' })
    mockActiveBlockId = 'b1'
    mockUnmountReturn = 'hello world'

    renderBlockTree()
    await waitFor(() => {
      expect(capturedBlockActions?.onTurnInto).toBeDefined()
    })

    await act(async () => {
      await capturedBlockActions?.onTurnInto?.('b1', 'h1')
    })

    // `pageStore.getState().rootParentId` is this page's id ('PAGE_1', see
    // the top-level `beforeEach`'s `createPageBlockStore('PAGE_1')`).
    //
    // The refs arm, not the bare-pageId one: `edit_block` answers a
    // `WithOps<BlockRow>`, so `op_refs` is always present and
    // `notifyUndoNewAction` forwards it with the content-edit coalesce key
    // (`edit` in page-blocks-reducers.ts). The single-argument shape was reachable
    // only through a stub the backend could not have produced.
    await waitFor(() => {
      expect(onNewAction).toHaveBeenCalledWith('PAGE_1', [], 'edit:b1')
    })
  })

  // The conversion's write fails. `failFlush` fails the flush of the typed text
  // before it too, as a backend that is down does.
  async function turnIntoAndFail({
    failFlush = false,
    whileWriting = () => {},
    typed = 'hello world',
    editing = 'b1',
  }: {
    failFlush?: boolean
    whileWriting?: () => void
    typed?: string
    editing?: string
  } = {}): Promise<void> {
    stubBlockTree({
      edit_block: async (args) => {
        const { toText } = args as { toText: string }
        if (toText.startsWith('# ')) {
          whileWriting()
          throw new Error('backend rejected the write')
        }
        if (failFlush) throw new Error('backend rejected the write')
        return { ...makeBlockRow({ id: 'b1', content: toText }), op_refs: [] }
      },
      set_todo_state: () => {
        throw new Error('backend rejected the write')
      },
      // The tree's unmount leave keeps the failed text as a draft.
      save_draft: () => null,
    })
    pageStore.setState({ blocks: [makeBlock({ id: 'b1', content: 'hello' })], loading: false })
    useBlockStore.setState({ focusedBlockId: 'b1' })
    mockActiveBlockId = editing
    mockUnmountReturn = typed
    mockStoredMarkdown = 'hello'
    mockGetMarkdownReturn = '# hello world'

    renderBlockTree()
    await waitFor(() => {
      expect(capturedBlockActions?.onTurnInto).toBeDefined()
    })
    mockMount.mockClear()
    mockMarkCommitted.mockClear()
    await act(async () => {
      await capturedBlockActions?.onTurnInto?.('b1', 'h1')
    })
  }

  it('Turn into gives the editor its text back when the write fails', async () => {
    await turnIntoAndFail()

    expect(pageStore.getState().blocksById.get('b1')?.content).toBe('hello world')
    expect(mockMount).toHaveBeenLastCalledWith('b1', 'hello world')
    // The flush saved that text.
    expect(mockMarkCommitted).toHaveBeenLastCalledWith('hello world')
  })

  it('Turn into keeps the typed text unsaved in the editor when its flush fails too', async () => {
    // The flush writes the text without its marker first; the editor gets both back.
    await turnIntoAndFail({ failFlush: true, typed: '- [ ] hello world' })

    expect(mockMount).toHaveBeenLastCalledWith('b1', '- [ ] hello world')
    // Against the text the backend holds, so the next leave writes all of it.
    expect(mockMarkCommitted).toHaveBeenLastCalledWith('hello')
  })

  it('a failed Turn into gives back text the serializer writes in another form', async () => {
    await turnIntoAndFail({
      typed: 'hello _world_',
      whileWriting: () => {
        mockGetMarkdownReturn = '# hello *world*'
      },
    })

    expect(mockMount).toHaveBeenLastCalledWith('b1', 'hello _world_')
  })

  it('a failed Turn into keeps what was typed on top of the converted text', async () => {
    await turnIntoAndFail({
      whileWriting: () => {
        mockGetMarkdownReturn = '# hello world, more'
      },
    })

    expect(mockMount.mock.calls).toEqual([['b1', '# hello world']])
    expect(mockMarkCommitted).toHaveBeenLastCalledWith('hello world')
  })

  it('Turn into mounts nothing over a block the editor moved to meanwhile', async () => {
    await turnIntoAndFail({
      whileWriting: () => {
        mockActiveBlockId = 'b2'
      },
    })

    expect(mockMount.mock.calls).toEqual([['b1', '# hello world']])
    expect(mockMarkCommitted).not.toHaveBeenCalled()
  })

  it('a failed Turn into puts the text back in an editor that moved onto the block meanwhile', async () => {
    await turnIntoAndFail({
      editing: 'b2',
      whileWriting: () => {
        mockActiveBlockId = 'b1'
        mockGetMarkdownReturn = '# hello'
      },
    })

    expect(mockUnmount).not.toHaveBeenCalled()
    expect(mockMount.mock.calls).toEqual([['b1', 'hello']])
    expect(mockMarkCommitted).toHaveBeenLastCalledWith('hello')
  })

  // The texts Turn into writes, on a tree that loaded `content` and holds `typed`.
  async function textsWritten(content: string | null, typed: string | null, turned = 'b1') {
    const written: string[] = []
    stubBlockTree({
      edit_block: async (args) => {
        const { toText } = args as { toText: string }
        written.push(toText)
        return { ...makeBlockRow({ id: 'b1', content: toText }), op_refs: [] }
      },
    })
    pageStore.setState({ blocks: [makeBlock({ id: 'b1', content })], loading: false })
    useBlockStore.setState({ focusedBlockId: 'b1' })
    mockActiveBlockId = 'b1'
    mockOriginalMarkdown = content ?? ''
    mockStoredMarkdown = content ?? ''
    mockUnmountReturn = typed

    const view = renderBlockTree()
    await waitFor(() => {
      expect(capturedBlockActions?.onTurnInto).toBeDefined()
    })
    await act(async () => {
      await capturedBlockActions?.onTurnInto?.(turned, 'h1')
    })
    return { written, view }
  }

  it.each([
    ['bullet-list', null],
    ['h1', 'TODO'],
  ])('Turn into %s leaves a task with the state %s', async (blockType, state) => {
    pageStore.setState({
      blocks: [makeBlock({ id: 'b1', content: 'hello', todo_state: 'TODO' })],
      loading: false,
    })
    renderBlockTree()
    await waitFor(() => expect(capturedBlockActions?.onTurnInto).toBeDefined())
    await act(async () => {
      await capturedBlockActions?.onTurnInto?.('b1', blockType)
    })
    expect(pageStore.getState().blocksById.get('b1')?.todo_state).toBe(state)
  })

  it('Turn into says so and reads the page again when the list style is not written', async () => {
    vi.mocked(setListStyle).mockRejectedValueOnce(new Error('backend rejected the write'))
    pageStore.setState({ blocks: [makeBlock({ id: 'b1', content: 'hello' })], loading: false })
    renderBlockTree()
    await waitFor(() => expect(capturedBlockActions?.onTurnInto).toBeDefined())
    const stored = makeBlock({ id: 'b1', content: 'as stored', parent_id: 'PAGE_1' })
    stubBlockTree({ load_page_subtree: () => ({ blocks: [stored], truncated: false, total: 1 }) })
    await act(async () => {
      await capturedBlockActions?.onTurnInto?.('b1', 'bullet-list')
    })
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('slash.turnIntoFailed'))
    expect(pageStore.getState().blocksById.get('b1')?.content).toBe('as stored')
  })

  it('Turn into keeps a property line the block was loaded with as text', async () => {
    const { written } = await textsWritten('hello\nmood:: calm', 'hello world\nmood:: calm')
    expect(written).toEqual(['hello world\nmood:: calm', '# hello world\nmood:: calm'])
  })

  it('Turn into converts a block with no content', async () => {
    const { written } = await textsWritten(null, null)
    expect(written).toEqual(['# '])
  })

  it('Turn into writes nothing for a block the tree no longer has', async () => {
    const { written } = await textsWritten('hello', null, 'gone')
    expect(written).toEqual([])
  })

  it('Turn into reads the page the tree shows now', async () => {
    const { written, view } = await textsWritten('hello', null)
    const nextPage = createPageBlockStore('PAGE_2')
    nextPage.setState({ blocks: [makeBlock({ id: 'n1', content: 'next' })], loading: false })
    view.rerender(
      <PageBlockContext.Provider value={nextPage}>
        <BlockTree />
      </PageBlockContext.Provider>,
    )
    await act(async () => {
      await capturedBlockActions?.onTurnInto?.('n1', 'h1')
    })
    expect(written).toEqual(['# hello', '# next'])
  })

  it('a Turn into that lands leaves the block the editor moved to meanwhile alone', async () => {
    const landed = deferred<void>()
    stubBlockTree({
      edit_block: async (args) => {
        const { toText } = args as { toText: string }
        await landed.promise
        return { ...makeBlockRow({ id: 'b1', content: toText }), op_refs: [] }
      },
    })
    pageStore.setState({ blocks: [makeBlock({ id: 'b1', content: 'hello' })], loading: false })
    useBlockStore.setState({ focusedBlockId: 'b1' })
    mockActiveBlockId = 'b1'
    mockUnmountReturn = null

    renderBlockTree()
    await waitFor(() => {
      expect(capturedBlockActions?.onTurnInto).toBeDefined()
    })
    let turned: void | Promise<void>
    act(() => {
      turned = capturedBlockActions?.onTurnInto?.('b1', 'h1')
    })
    mockMount.mockClear()
    mockActiveBlockId = 'b2'
    await act(async () => {
      landed.resolve()
      await turned
    })

    expect(mockMount).not.toHaveBeenCalled()
  })

  // The backend copies the STORED rows, so the pending editor
  // commit must land before `duplicate_block` runs. The stubbed backend copies
  // whatever `edit_block` last stored, and that write is held open.
  it('Duplicate lands the pending editor commit before duplicate_block copies the stored block', async () => {
    const original = makeBlockRow({ id: 'b1', content: 'draft', parent_id: 'PAGE_1', position: 1 })
    pageStore.setState({ blocks: [makeBlock({ ...original })], loading: false })
    useBlockStore.setState({ focusedBlockId: 'b1' })
    mockActiveBlockId = 'b1'
    let stored = 'draft'
    let copy: BlockRow | null = null
    const editLanded = deferred<void>()
    stubBlockTree({
      edit_block: async (args) => {
        await editLanded.promise
        stored = args['toText'] as string
        return echoEditBlock(args)
      },
      duplicate_block: () => {
        copy = makeBlockRow({ id: 'b1-copy', content: stored, parent_id: 'PAGE_1', position: 2 })
        return withOps({ blocks: [copy] })
      },
      load_page_subtree: () => {
        const rows = [{ ...original, content: stored }, ...(copy ? [copy] : [])]
        return { blocks: rows, truncated: false, total: rows.length }
      },
    })
    // Stands in for `useDebouncedContentCommit`'s registration: the live
    // editor holds 'draft v2', the store still 'draft'.
    const unregister = registerActiveDraftFlush('b1', async () => {
      await pageStore.getState().edit('b1', 'draft v2')
    })
    try {
      renderBlockTree()
      await waitFor(() => {
        expect(capturedBlockActions?.onDuplicate).toBeDefined()
      })

      act(() => {
        capturedBlockActions?.onDuplicate?.('b1')
      })
      await waitFor(() => {
        expect(mockedInvoke.mock.calls.map((c) => c[0])).toContain('edit_block')
      })
      expect(mockedInvoke.mock.calls.map((c) => c[0])).not.toContain('duplicate_block')

      await act(async () => {
        editLanded.resolve()
      })

      await waitFor(() => {
        expect(pageStore.getState().blocksById.get('b1-copy')?.content).toBe('draft v2')
      })
      expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(['b1', 'b1-copy'])
    } finally {
      unregister()
    }
  })
})

describe('BlockTree moves over a folded heading (#7040)', () => {
  it('announces a failed move when the batch move past a folded section fails', async () => {
    const tree = [
      makeBlock({ id: 'H', content: '## H' }),
      makeBlock({ id: 'S', content: 'in h' }),
      makeBlock({ id: 'N', content: '## N' }),
    ]
    localStorage.setItem('collapsed_ids:PAGE_1', JSON.stringify(['H']))
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'N' })
    stubBlockTree({ move_blocks_batch: () => Promise.reject(new Error('move failed')) })

    renderBlockTree({ rootParentId: 'PAGE_1' })

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.['onMoveUp']).toBeDefined()
    })
    act(() => {
      ;(capturedBlockKeyboardOpts?.['onMoveUp'] as () => void)?.()
    })

    await waitFor(() => {
      expect(mockedAnnounce).toHaveBeenCalledWith('Move failed')
    })
    expect(mockedAnnounce).not.toHaveBeenCalledWith('Block moved up')
    expect(mockedInvoke).toHaveBeenCalledWith(
      'move_blocks_batch',
      expect.objectContaining({ blockIds: ['N'], newIndex: 0 }),
    )
  })
})

// =========================================================================
// handleIndent / handleDedent
// =========================================================================

describe('BlockTree handleIndent / handleDedent', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  it('indent calls move_block with previous sibling as new parent', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'First' }),
      makeBlock({ id: 'B', content: 'Second' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'B' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      const handler = capturedBlockKeyboardOpts?.['onIndent']
      expect(handler).toBeDefined()
    })

    act(() => {
      ;(capturedBlockKeyboardOpts?.['onIndent'] as () => void)?.()
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('move_block', {
        blockId: 'B',
        newParentId: 'A',
        newIndex: 0, // #400: indent appends as first child of A (no children)
      })
    })
  })

  it('dedent calls move_block with grandparent as new parent', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'Parent' }),
      makeBlock({ id: 'B', parent_id: 'A', depth: 1, content: 'Child' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'B' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      const handler = capturedBlockKeyboardOpts?.['onDedent']
      expect(handler).toBeDefined()
    })

    act(() => {
      ;(capturedBlockKeyboardOpts?.['onDedent'] as () => void)?.()
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('move_block', {
        blockId: 'B',
        newParentId: null,
        newIndex: 1, // #400: dedent slot = parent A's sibling slot (0) + 1
      })
    })
  })

  it('indent on the first block is a no-op', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Only block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      const handler = capturedBlockKeyboardOpts?.['onIndent']
      expect(handler).toBeDefined()
    })

    // Indent on first block is a sync no-op. Wrap in act(async) so any
    // chained microtask settles before asserting move_block was not
    // dispatched.
    await act(async () => {
      ;(capturedBlockKeyboardOpts?.['onIndent'] as () => void)?.()
    })

    expect(mockedInvoke).not.toHaveBeenCalledWith('move_block', expect.anything())
  })

  it('dedent on a root-level block is a no-op', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Root block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      const handler = capturedBlockKeyboardOpts?.['onDedent']
      expect(handler).toBeDefined()
    })

    // Dedent on a root-level block is a sync no-op (already at root).
    // Wrap in act(async) so any chained microtask settles before asserting
    // move_block was not dispatched.
    await act(async () => {
      ;(capturedBlockKeyboardOpts?.['onDedent'] as () => void)?.()
    })

    expect(mockedInvoke).not.toHaveBeenCalledWith('move_block', expect.anything())
  })
})

// =========================================================================
// Priority keyboard shortcuts (Mod+Shift+1/2/3)
// =========================================================================

describe('BlockTree priority keyboard shortcuts', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  it('set-priority-1 event sets priority 1 on focused block', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toBeInTheDocument()
    })

    act(() => {
      // Route through the producer path (focus-keyed command bus).
      dispatchBlockCommand('SET_PRIORITY_1')
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_priority', {
        blockId: 'A',
        level: '1',
      })
    })

    // Priority should update in UI
    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-priority', '1')
    })
  })

  it('set-priority-2 event sets priority 2 on focused block', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toBeInTheDocument()
    })

    act(() => {
      dispatchBlockCommand('SET_PRIORITY_2')
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_priority', {
        blockId: 'A',
        level: '2',
      })
    })

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-priority', '2')
    })
  })

  it('set-priority-3 event sets priority 3 on focused block', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toBeInTheDocument()
    })

    act(() => {
      dispatchBlockCommand('SET_PRIORITY_3')
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_priority', {
        blockId: 'A',
        level: '3',
      })
    })

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-priority', '3')
    })
  })

  it('priority event does nothing when no block is focused', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toBeInTheDocument()
    })

    // The focus-keyed command bus is a no-op when no block is
    // focused. Wrap in act(async) so any chained microtask settles before
    // asserting set_priority was not invoked.
    await act(async () => {
      dispatchBlockCommand('SET_PRIORITY_1')
    })

    expect(mockedInvoke).not.toHaveBeenCalledWith('set_priority', expect.anything())
  })
})

// =========================================================================
// HandleDatePick creates date pages in YYYY-MM-DD format
// =========================================================================

describe('BlockTree handleDatePick date format', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  it('creates date page in YYYY-MM-DD format (not DD/MM/YYYY)', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Some block', parent_id: 'PAGE_1' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    // Default response for load/preload/batch-resolve effects
    stubBlockTree({
      list_blocks: (args) =>
        args['parentId'] === 'PAGE_1'
          ? { items: tree, next_cursor: null, has_more: false, total_count: null }
          : emptyPage,
    })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    // Trigger the /date command to open the date picker
    await act(async () => {
      capturedOnSlashCommand?.({ id: 'date', label: 'DATE — Link to a date page' })
    })

    // The date picker should now be open, and mockCalendarOnSelect captured
    await waitFor(() => {
      expect(mockCalendarOnSelect).toBeDefined()
    })

    // `handleDateMode` looks the day up by its journal date, then by
    // its legacy title; neither finds a page here.
    stubBlockTree({
      get_journal_page_by_date: () => null,
      resolve_page_title: (args) => ({ title: args['title'] as string, page_id: null }),
      // Date pages route through `createPageInSpace` so they own a
      // `space` property and surface in PageBrowser.
      create_page_in_space: () => 'DATE_PAGE_1',
    })

    // Simulate selecting March 15, 2025 from the calendar
    await act(async () => {
      mockCalendarOnSelect?.(new Date(2025, 2, 15)) // month is 0-indexed
    })

    // Verify the new IPC was called with YYYY-MM-DD format + the active space.
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('create_page_in_space', {
        content: '2025-03-15',
        parentId: null,
        spaceId: 'SPACE_TEST',
      })
    })

    // Ensure it was NOT called with the old DD/MM/YYYY format.
    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'create_page_in_space',
      expect.objectContaining({ content: '15/03/2025' }),
    )
    // And ensure the legacy bypass path is NOT taken.
    const legacyCalls = mockedInvoke.mock.calls.filter(
      ([cmd, args]) =>
        cmd === 'create_block' &&
        (args as { blockType?: string } | undefined)?.blockType === 'page',
    )
    expect(legacyCalls).toHaveLength(0)
  })

  it('finds existing date page by YYYY-MM-DD format', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Some block', parent_id: 'PAGE_1' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree({
      list_blocks: (args) =>
        args['parentId'] === 'PAGE_1'
          ? { items: tree, next_cursor: null, has_more: false, total_count: null }
          : emptyPage,
    })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'date', label: 'DATE — Link to a date page' })
    })

    await waitFor(() => {
      expect(mockCalendarOnSelect).toBeDefined()
    })

    // `handleDateMode` looks the day up by its journal date.
    stubBlockTree({
      get_journal_page_by_date: () =>
        makeBlockRow({ id: 'EXISTING_DATE_PAGE', block_type: 'page', content: '2025-03-15' }),
    })

    await act(async () => {
      mockCalendarOnSelect?.(new Date(2025, 2, 15))
    })

    // Positive signal: handleDateMode awaits `get_journal_page_by_date`
    // (page lookup) before deciding whether to create. Wait for it,
    // then assert the create_block path was NOT taken because the page
    // already exists.
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'get_journal_page_by_date',
        expect.objectContaining({ scope: { kind: 'active', space_id: 'SPACE_TEST' } }),
      )
    })

    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'create_block',
      expect.objectContaining({ content: '2025-03-15' }),
    )
  })

  it('sets due date on block when /due command is executed', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Some block', parent_id: 'PAGE_1' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    // Return block A for list_blocks so load() doesn't wipe the store
    stubBlockTree({
      list_blocks: (args) =>
        args['parentId'] === 'PAGE_1'
          ? { items: tree.slice(0, 1), next_cursor: null, has_more: false, total_count: null }
          : emptyPage,
    })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    // Trigger the /due command to open the date picker in due-date mode
    await act(async () => {
      capturedOnSlashCommand?.({ id: 'due', label: 'DUE — Set due date on block' })
    })

    // The date picker should now be open
    await waitFor(() => {
      expect(mockCalendarOnSelect).toBeDefined()
    })

    stubBlockTree({
      set_due_date: () =>
        withOps(
          makeBlockRow({ id: 'A', content: 'Some block', position: 0, due_date: '2025-03-15' }),
        ),
    })

    // Simulate selecting March 15, 2025 from the calendar
    await act(async () => {
      mockCalendarOnSelect?.(new Date(2025, 2, 15))
    })

    // Verify set_due_date was called (not create_block for a date page)
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_due_date', {
        blockId: 'A',
        date: '2025-03-15',
      })
    })

    // Verify block store was updated optimistically
    await waitFor(() => {
      const block = pageStore.getState().blocks.find((b) => b.id === 'A')
      expect(block?.due_date).toBe('2025-03-15')
    })

    // Verify it did NOT call create_block (no date page created)
    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'create_block',
      expect.objectContaining({ content: '2025-03-15' }),
    )
  })
})

// =========================================================================
// Link / Tag / Code slash command handler tests
// =========================================================================

describe('BlockTree link/tag/code slash commands', () => {
  it('onSlashCommand for /link inserts [[ via editor chain', async () => {
    useMockEditor = true
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'link', label: 'LINK — Insert page link' })
    })

    expect(mockInsertContent).toHaveBeenCalledWith('[[')
  })

  it('onSlashCommand for /tag inserts @ via editor chain', async () => {
    useMockEditor = true
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'tag', label: 'TAG — Insert tag reference' })
    })

    expect(mockInsertContent).toHaveBeenCalledWith('@')
  })

  it('onSlashCommand for /code calls toggleCodeBlock via editor chain', async () => {
    useMockEditor = true
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'code', label: 'CODE — Insert code block' })
    })

    expect(mockToggleCodeBlock).toHaveBeenCalled()
  })

  it('onSlashCommand for /query opens the visual builder instead of inserting raw syntax (#215)', async () => {
    useMockEditor = true
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'query', label: 'QUERY — Insert embedded query block' })
    })

    // The builder opens (deferred a tick); it no longer dumps raw
    // `{{query …}}` into the editor. Full flow is covered in query-blocks.spec.ts.
    await waitFor(() => {
      expect(screen.getByText('Build query')).toBeInTheDocument()
    })
    expect(mockInsertContent).not.toHaveBeenCalled()
  })
})

// =========================================================================
// Attach slash command tests
// =========================================================================

describe('BlockTree /attach slash command', () => {
  /** Captures the hidden file `<input>` `/attach` creates; the getter throws until it exists. */
  function interceptFileInput(): () => HTMLInputElement {
    let captured: HTMLInputElement | null = null
    const origCreateElement = (
      document as { createElement(tag: string, options?: ElementCreationOptions): HTMLElement }
    ).createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(
      (tag: string, options?: ElementCreationOptions) => {
        const el = origCreateElement(tag, options)
        if (tag === 'input') {
          captured = el as HTMLInputElement
          vi.spyOn(captured, 'click').mockImplementation(() => {})
        }
        return el
      },
    )
    return () => {
      if (!captured) throw new Error('/attach created no file input')
      return captured
    }
  }

  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
    useMockEditor = false
  })

  it('/attach appears in the slash command list', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('attach')
    expect(results?.length).toBeGreaterThanOrEqual(1)
    expect(results?.find((r) => r.id === 'attach')).toBeDefined()
  })

  it('/attach creates a hidden file input and clicks it', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    // Spy on document.createElement to intercept the file input
    const clickSpy = vi.fn()
    const origCreateElement = (
      document as { createElement(tag: string, options?: ElementCreationOptions): HTMLElement }
    ).createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(
      (tag: string, options?: ElementCreationOptions) => {
        const el = origCreateElement(tag, options)
        if (tag === 'input') {
          vi.spyOn(el as HTMLInputElement, 'click').mockImplementation(clickSpy)
        }
        return el
      },
    )

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'attach', label: 'ATTACH — Attach file to block' })
    })

    expect(clickSpy).toHaveBeenCalled()

    vi.restoreAllMocks()
  })

  it('/attach calls add_attachment_with_bytes on file selection', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree({
      add_attachment_with_bytes: () => ({
        id: 'att-1',
        block_id: 'A',
        filename: 'test.pdf',
        mime_type: 'application/pdf',
        size_bytes: 1024,
        fs_path: 'attachments/att-1',
        // Epoch-ms since migration 0081, not the ISO string this stub had.
        created_at: 1_735_689_600_000,
        op_refs: [],
      }),
    })

    // Capture the file input so we can simulate file selection
    const capturedInput = interceptFileInput()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'attach', label: 'ATTACH — Attach file to block' })
    })

    // The upload path now reads the file to bytes and ships them
    // over IPC; the browser file's absolute path is no longer used.
    const mockFile = new File([new Uint8Array([1, 2, 3, 4])], 'test.pdf', {
      type: 'application/pdf',
    })
    Object.defineProperty(capturedInput(), 'files', { value: [mockFile] })

    await act(async () => {
      capturedInput().dispatchEvent(new Event('change'))
    })

    // The file is encoded on a task `act` does not flush.
    await waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith('add_attachment_with_bytes', {
        blockId: 'A',
        filename: 'test.pdf',
        mimeType: 'application/pdf',
        bytes: 'AQIDBA==',
      }),
    )

    vi.restoreAllMocks()
  })

  it('/attach rejects a disallowed file type without calling the add IPC', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    const capturedInput = interceptFileInput()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'attach', label: 'ATTACH — Attach file to block' })
    })

    // Disallowed MIME type (not on the backend allow-list).
    const mockFile = new File([new Uint8Array([0, 1])], 'evil.exe', {
      type: 'application/x-msdownload',
    })
    Object.defineProperty(capturedInput(), 'files', { value: [mockFile] })

    const fileRead = vi.spyOn(FileReader.prototype, 'readAsDataURL')
    await act(async () => {
      capturedInput().dispatchEvent(new Event('change'))
    })

    // The upload itself runs past this point; the refusal shows in the file never being read.
    expect(fileRead).not.toHaveBeenCalled()

    vi.restoreAllMocks()
  })

  it('/attach uses guessMimeType when file.type is empty', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree({
      add_attachment_with_bytes: () => ({
        id: 'att-2',
        block_id: 'A',
        filename: 'photo.png',
        mime_type: 'image/png',
        size_bytes: 2048,
        fs_path: '/tmp/photo.png',
        created_at: 1_735_689_600_000,
        op_refs: [],
      }),
    })

    const capturedInput = interceptFileInput()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'attach', label: 'ATTACH — Attach file to block' })
    })

    // File with no type — guessMimeType should be used
    const mockFile = new File([new Uint8Array([9, 9, 9, 9])], 'photo.png', { type: '' })
    Object.defineProperty(capturedInput(), 'files', { value: [mockFile] })

    await act(async () => {
      capturedInput().dispatchEvent(new Event('change'))
    })

    // The file is encoded on a task `act` does not flush.
    await waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith('add_attachment_with_bytes', {
        blockId: 'A',
        filename: 'photo.png',
        mimeType: 'image/png',
        bytes: 'CQkJCQ==',
      }),
    )

    vi.restoreAllMocks()
  })
})

// =========================================================================
// guessMimeType unit tests
// =========================================================================

describe('guessMimeType', () => {
  it('returns correct MIME for common image extensions', () => {
    expect(guessMimeType('photo.jpg')).toBe('image/jpeg')
    expect(guessMimeType('photo.jpeg')).toBe('image/jpeg')
    expect(guessMimeType('photo.png')).toBe('image/png')
    expect(guessMimeType('photo.gif')).toBe('image/gif')
    expect(guessMimeType('icon.svg')).toBe('image/svg+xml')
    expect(guessMimeType('image.webp')).toBe('image/webp')
  })

  it('returns correct MIME for document extensions', () => {
    expect(guessMimeType('doc.pdf')).toBe('application/pdf')
    expect(guessMimeType('notes.txt')).toBe('text/plain')
    expect(guessMimeType('README.md')).toBe('text/markdown')
    expect(guessMimeType('data.json')).toBe('application/json')
  })

  it('returns correct MIME for archive extensions', () => {
    expect(guessMimeType('archive.zip')).toBe('application/zip')
    expect(guessMimeType('backup.tar')).toBe('application/x-tar')
  })

  it('returns application/octet-stream for unknown extensions', () => {
    expect(guessMimeType('file.xyz')).toBe('application/octet-stream')
    expect(guessMimeType('file.rar')).toBe('application/octet-stream')
  })

  it('handles files with no extension', () => {
    expect(guessMimeType('Makefile')).toBe('application/octet-stream')
  })

  it('is case-insensitive for extension matching', () => {
    expect(guessMimeType('PHOTO.JPG')).toBe('image/jpeg')
    expect(guessMimeType('Doc.PDF')).toBe('application/pdf')
  })
})

// =========================================================================
// Date picker text input integration tests
// =========================================================================

describe('DatePickerOverlay text input', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  it('date picker shows text input field', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Some block', parent_id: 'PAGE_1' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree({
      list_blocks: (args) =>
        args['parentId'] === 'PAGE_1'
          ? { items: tree, next_cursor: null, has_more: false, total_count: null }
          : emptyPage,
    })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    // Open the date picker via /date slash command
    await act(async () => {
      capturedOnSlashCommand?.({ id: 'date', label: 'DATE — Link to a date page' })
    })

    // Verify the text input is rendered inside the date picker
    const input = await screen.findByLabelText('Type a date')
    expect(input).toBeInTheDocument()
    expect(input).toHaveAttribute('type', 'text')
    expect(input).toHaveAttribute('placeholder', 'today, fri, 3d, Apr 15')

    // Calendar should also be present
    expect(screen.getByTestId('mock-calendar')).toBeInTheDocument()
  })

  it("typing 'tomorrow' shows parsed preview", async () => {
    const user = userEvent.setup()
    const tree = [makeBlock({ id: 'A', content: 'Some block', parent_id: 'PAGE_1' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree({
      list_blocks: (args) =>
        args['parentId'] === 'PAGE_1'
          ? { items: tree, next_cursor: null, has_more: false, total_count: null }
          : emptyPage,
    })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    // Open the date picker
    await act(async () => {
      capturedOnSlashCommand?.({ id: 'date', label: 'DATE — Link to a date page' })
    })

    const input = await screen.findByLabelText('Type a date')

    // Type 'tomorrow'
    await user.type(input, 'tomorrow')

    // The preview should show the day it reads
    expect(screen.getByText(/, \d{4} · Enter$/)).toBeInTheDocument()

    // Should NOT show the error message
    expect(screen.queryByText('Could not parse date')).not.toBeInTheDocument()
  })

  it('typing an invalid date shows error message', async () => {
    const user = userEvent.setup()
    const tree = [makeBlock({ id: 'A', content: 'Some block', parent_id: 'PAGE_1' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree({
      list_blocks: (args) =>
        args['parentId'] === 'PAGE_1'
          ? { items: tree, next_cursor: null, has_more: false, total_count: null }
          : emptyPage,
    })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    // Open the date picker
    await act(async () => {
      capturedOnSlashCommand?.({ id: 'date', label: 'DATE — Link to a date page' })
    })

    const input = await screen.findByLabelText('Type a date')

    // Type something unparseable
    await user.type(input, 'notadate')

    // Should show the error message
    expect(await screen.findByText('Could not parse date')).toBeInTheDocument()
    expect(screen.queryByText(/· Enter$/)).not.toBeInTheDocument()
  })

  it('pressing Enter with valid date applies it via the date handler', async () => {
    const user = userEvent.setup()
    const tree = [makeBlock({ id: 'A', content: 'Some block', parent_id: 'PAGE_1' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    // Use mockImplementation to handle set_due_date specifically
    stubBlockTree({
      list_blocks: (args) =>
        args['parentId'] === 'PAGE_1'
          ? { items: tree.slice(0, 1), next_cursor: null, has_more: false, total_count: null }
          : emptyPage,
      set_due_date: () =>
        withOps(
          makeBlockRow({
            id: 'A',
            content: 'Some block',
            parent_id: 'PAGE_1',
            position: 0,
            due_date: '2025-04-15',
          }),
        ),
    })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    // Open the date picker in due-date mode so we can verify set_due_date is called
    await act(async () => {
      capturedOnSlashCommand?.({ id: 'due', label: 'DUE — Set due date on block' })
    })

    const input = await screen.findByLabelText('Type a date')

    // Type a specific date and press Enter
    await user.type(input, '2025-04-15{Enter}')

    // Verify set_due_date was called with the parsed date
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_due_date', {
        blockId: 'A',
        date: '2025-04-15',
      })
    })

    // Verify block store was updated
    await waitFor(() => {
      const block = pageStore.getState().blocks.find((b) => b.id === 'A')
      expect(block?.due_date).toBe('2025-04-15')
    })
  })
})

// =========================================================================
// Enter creates new sibling block + empty-block cleanup
// =========================================================================

describe('BlockTree Enter creates new sibling block', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  it('Enter creates a new sibling block below and focuses it', async () => {
    const tree = [makeBlock({ id: 'A', content: 'First block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    // Mock create_block to return a new block.  Throw from
    // load_page_subtree so load() falls into its catch branch and the
    // seeded tree survives.
    stubBlockTree({
      create_block: (args) =>
        withOps(
          makeBlockRow({
            id: 'NEW_BLOCK_01',
            content: '',
            parent_id: (args['parentId'] as string | null) ?? null,
          }),
        ),
    })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.['onEnterSave']).toBeDefined()
    })

    await act(async () => {
      ;(capturedBlockKeyboardOpts as { onEnterSave: () => void }).onEnterSave()
    })

    // CreateBelow mints the id CLIENT-side and the new block keeps
    // that client ULID (the mock's server 'NEW_BLOCK_01' is ignored). Capture
    // the id from the store rather than expecting the server id.
    await waitFor(() => {
      expect(pageStore.getState().blocks).toHaveLength(2)
    })
    const newId = pageStore.getState().blocks.find((b) => b.id !== 'A')?.id
    expect(newId).toBeDefined()

    // Verify create_block was called with the client id
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'create_block',
        expect.objectContaining({
          blockType: 'content',
          content: '',
          parentId: null,
          // CreateBelow inserts at afterBlock's slot (0) + 1.
          index: 1,
          scope: { kind: 'active', space_id: 'SPACE_TEST' },
          blockId: newId,
        }),
      )
    })

    // Verify focus moved to the new (client-id) block
    await waitFor(() => {
      expect(useBlockStore.getState().focusedBlockId).toBe(newId)
    })

    // Verify the new block exists in the store
    const newBlock = pageStore.getState().blocks.find((b) => b.id === newId)
    expect(newBlock).toBeDefined()
  })

  // Enter focuses the new block before `create_block` answers; when it
  // refuses, the row goes, and the user is back in the block Enter left.
  it('a refused create removes the new row and gives the block Enter left back, text intact', async () => {
    const tree = [makeBlock({ id: 'A', content: 'First block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })
    mockGetMarkdownReturn = 'First block'
    const createAnswer = deferred<void>()
    stubBlockTree({
      create_block: async () => {
        await createAnswer.promise
        throw new Error('create refused')
      },
    })

    renderBlockTree()
    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.['onEnterSave']).toBeDefined()
    })
    act(() => {
      ;(capturedBlockKeyboardOpts as { onEnterSave: () => void }).onEnterSave()
    })

    const newId = pageStore.getState().blocks.find((b) => b.id !== 'A')?.id
    expect(newId).toBeDefined()
    expect(useBlockStore.getState().focusedBlockId).toBe(newId)

    await act(async () => {
      createAnswer.resolve()
    })

    await waitFor(() => {
      expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(['A'])
    })
    expect(useBlockStore.getState().focusedBlockId).toBe('A')
    expect(mockMount).toHaveBeenLastCalledWith('A', 'First block')
    expect(pageStore.getState().blocksById.get('A')?.content).toBe('First block')
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Failed to create block')
  })

  // Backspace on the new block before its create answers: the delete
  // waits for the create, and focus has already left the block, so the
  // focus-leave cleanup must not send a second `delete_block` for it.
  it('Backspace before the create answers deletes the new block once, without a toast', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'A', content: 'First block' })], loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })
    const createAnswer = deferred<void>()
    const deleted = new Set<string>()
    stubBlockTree({
      create_block: async (args) => {
        await createAnswer.promise
        return withOps(makeBlockRow({ id: argBlockId(args), content: '' }))
      },
      // As the backend does: a second delete of the same block is refused.
      delete_block: (args) => {
        const id = argBlockId(args)
        if (deleted.has(id)) throw new Error(`block ${id} is already deleted`)
        deleted.add(id)
        return deleteResp(id)
      },
    })

    renderBlockTree()
    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.['onEnterSave']).toBeDefined()
    })
    act(() => {
      ;(capturedBlockKeyboardOpts as { onEnterSave: () => void }).onEnterSave()
    })
    const newId = pageStore.getState().blocks.find((b) => b.id !== 'A')?.id as string
    expect(useBlockStore.getState().focusedBlockId).toBe(newId)
    // The editor is on it by then.
    mockActiveBlockId = newId

    act(() => {
      ;(capturedBlockKeyboardOpts as { onDeleteBlock: () => void }).onDeleteBlock()
    })
    expect(useBlockStore.getState().focusedBlockId).toBe('A')
    // Let the cleanup's probes answer while the create is still in flight.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await act(async () => {
      createAnswer.resolve()
    })

    await waitFor(() => {
      expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(['A'])
    })
    await waitFor(() => {
      expect(deleted).toEqual(new Set([newId]))
    })
    expect(
      mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'delete_block').map(([, args]) => args),
    ).toEqual([{ blockId: newId }])
    expect(vi.mocked(toast.error)).not.toHaveBeenCalledWith('Failed to delete block')
  })

  it('empty just-created block is deleted when focus changes', async () => {
    const tree = [makeBlock({ id: 'A', content: 'First block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree({
      create_block: (args) =>
        withOps(
          makeBlockRow({
            id: 'NEW_EMPTY',
            content: '',
            parent_id: (args['parentId'] as string | null) ?? null,
          }),
        ),
      // The focus-leave cleanup probes for inbound references before
      // deleting; `get_backlinks` returns a PageResponse, not a bare array.
      get_backlinks: () => emptyPage,
    })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.['onEnterSave']).toBeDefined()
    })

    // Create new block via Enter
    await act(async () => {
      ;(capturedBlockKeyboardOpts as { onEnterSave: () => void }).onEnterSave()
    })

    // Verify the new block was created and focused. The new block
    // carries the CLIENT id (the mock's server 'NEW_EMPTY' is ignored); capture
    // it from the store.
    await waitFor(() => {
      expect(pageStore.getState().blocks).toHaveLength(2)
    })
    const newId = pageStore.getState().blocks.find((b) => b.id !== 'A')?.id
    expect(newId).toBeDefined()
    await waitFor(() => {
      expect(useBlockStore.getState().focusedBlockId).toBe(newId)
    })

    // Now change focus away from the empty just-created block
    act(() => {
      useBlockStore.setState({ focusedBlockId: 'A' })
    })

    // Verify delete_block was called to clean up the empty block
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('delete_block', { blockId: newId })
    })
  })

  it('non-empty just-created block is NOT deleted when focus changes', async () => {
    const tree = [makeBlock({ id: 'A', content: 'First block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree({
      create_block: (args) =>
        withOps(
          makeBlockRow({
            id: 'NEW_WITH_CONTENT',
            content: '',
            parent_id: (args['parentId'] as string | null) ?? null,
          }),
        ),
      edit_block: echoEditBlock,
      get_backlinks: () => emptyPage,
    })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.['onEnterSave']).toBeDefined()
    })

    // Create new block via Enter
    await act(async () => {
      ;(capturedBlockKeyboardOpts as { onEnterSave: () => void }).onEnterSave()
    })

    // Verify the new block was created and focused. The new block
    // carries the CLIENT id (the mock's server 'NEW_WITH_CONTENT' is ignored);
    // capture it from the store.
    await waitFor(() => {
      expect(pageStore.getState().blocks).toHaveLength(2)
    })
    const newId = pageStore.getState().blocks.find((b) => b.id !== 'A')?.id
    expect(newId).toBeDefined()
    await waitFor(() => {
      expect(useBlockStore.getState().focusedBlockId).toBe(newId)
    })

    // Simulate the user typing content into the new block (update store state)
    act(() => {
      pageStore.setState((s) => ({
        blocks: s.blocks.map((b) =>
          b.id === newId ? { ...b, content: 'User typed something' } : b,
        ),
      }))
    })

    // Clear the mock to track only future calls
    mockedInvoke.mockClear()

    // Now change focus away from the non-empty just-created block. The
    // cleanup useEffect runs synchronously after commit; wrap the focus
    // change in act(async) so React commits + chained microtasks settle
    // deterministically before asserting absence of delete_block.
    await act(async () => {
      useBlockStore.setState({ focusedBlockId: 'A' })
    })

    // Verify delete_block was NOT called (block has content)
    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', {
      blockId: newId,
    })
  })
})

// =========================================================================
// Leaked-empty-block cleanup on focus-leave
// =========================================================================

describe('BlockTree leaked-empty-block cleanup', () => {
  /** Backend that answers the cleanup's probes with "carries nothing". */
  function mockBareBackend(overrides: TypedInvokeHandlers = {}) {
    stubBlockTree({ get_backlinks: () => emptyPage, ...overrides })
  }

  beforeEach(() => {
    mockedInvoke.mockReset()
    mockBareBackend()
  })

  // Escape on a new block whose only text is a `key:: value` line
  // takes the property branch of the flush, which stores the property (or
  // writes the refused line back) only after `set_property` answers; the
  // cleanup used to see a blank block with no property in that window and
  // delete it.
  describe('a new block holding only a `key:: value` line, left with Escape (#5448)', () => {
    function arrange(answer: 'accept' | 'refuse') {
      const answered = deferred<undefined>()
      let stored: CommandReturns['get_properties'] = []
      mockBareBackend({
        get_property_def: () => ({
          key: 'context',
          value_type: 'text',
          options: null,
          created_at: '0',
          builtin: false,
        }),
        set_property: async (args) => {
          await answered.promise
          if (answer === 'refuse') throw new Error('refused')
          stored = [
            {
              key: 'context',
              value_text: 'home',
              value_num: null,
              value_date: null,
              value_ref: null,
              value_bool: null,
            },
          ]
          return withOps(makeBlockRow({ id: argBlockId(args) }))
        },
        get_properties: () => stored,
      })
      pageStore.setState({
        blocks: [
          makeBlock({ id: 'A', content: 'before', position: 0 }),
          makeBlock({ id: 'NEW', content: '', position: 1 }),
        ],
        loading: false,
      })
      useBlockStore.setState({ focusedBlockId: 'NEW' })
      mockActiveBlockId = 'NEW'
      mockGetMarkdownReturn = 'context:: home'
      mockUnmountReturn = 'context:: home'
      renderBlockTree()
      return answered
    }

    async function pressEscape(): Promise<void> {
      await waitFor(() => {
        expect(capturedBlockKeyboardOpts?.['onEscapeSave']).toBeDefined()
      })
      await act(async () => {
        ;(capturedBlockKeyboardOpts as { onEscapeSave: () => void }).onEscapeSave()
      })
    }

    /** The cleanup's probe and the commit's write, in the order `invoke` saw them. */
    function order(): { probe: number; write: number } {
      const names = mockedInvoke.mock.calls.map(([cmd]) => cmd)
      return { probe: names.indexOf('get_properties'), write: names.indexOf('set_property') }
    }

    it('keeps the block and stores the accepted value', async () => {
      const answered = arrange('accept')
      await pressEscape()
      expect(useBlockStore.getState().focusedBlockId).toBeNull()
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['NEW'])

      await act(async () => {
        answered.resolve(undefined)
      })
      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
          blockId: 'NEW',
          toText: '',
          baseText: null,
        })
      })
      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('get_properties', { blockId: 'NEW' })
      })
      await act(async () => {})

      // The probe ran once the property was stored, so it found it.
      const { probe, write } = order()
      expect(write).toBeGreaterThanOrEqual(0)
      expect(probe).toBeGreaterThan(write)
      expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', { blockId: 'NEW' })
      expect(pageStore.getState().blocksById.get('NEW')?.content).toBe('')
    })

    it('keeps the block with the refused line as its text', async () => {
      const answered = arrange('refuse')
      await pressEscape()

      await act(async () => {
        answered.resolve(undefined)
      })
      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
          blockId: 'NEW',
          toText: 'context:: home',
          baseText: '',
        })
      })
      await act(async () => {})

      expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', { blockId: 'NEW' })
      expect(pageStore.getState().blocksById.get('NEW')?.content).toBe('context:: home')
    })
  })

  it('deletes a pre-existing empty block stranded mid-page when focus leaves it', async () => {
    // NOT a just-created block — this is the leak class the old cleanup could
    // never see: 106 of the vault's empties have real content on both sides.
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'A', content: 'before', position: 0 }),
        makeBlock({ id: 'STRANDED', content: '', position: 1 }),
        makeBlock({ id: 'B', content: 'after', position: 2 }),
      ],
      loading: false,
    })
    useBlockStore.setState({ focusedBlockId: 'STRANDED' })

    renderBlockTree()

    await act(async () => {
      useBlockStore.setState({ focusedBlockId: 'A' })
    })

    // The delete goes through the store's `remove` action, whose IPC is
    // `delete_block` — the op-emitting path, not a store poke.
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('delete_block', { blockId: 'STRANDED' })
    })
    await waitFor(() => {
      expect(pageStore.getState().blocksById.has('STRANDED')).toBe(false)
    })
  })

  // A sync reload kept A's pre-sync text while A held focus. Leaving A
  // without typing must show the synced text, or the next edit of A mounts
  // the old text and its save reverts the peer's edit.
  describe('a block a reload kept stale', () => {
    function arrange(storeContent: string) {
      // The mount-time load stays suppressed; only a reload sees the peer's text.
      let mounted = false
      mockBareBackend({
        load_page_subtree: () =>
          mounted
            ? {
                blocks: [
                  makeBlock({ id: 'A', parent_id: 'PAGE_1', content: 'peer text', position: 0 }),
                  makeBlock({ id: 'B', parent_id: 'PAGE_1', content: 'other', position: 1 }),
                ],
                truncated: false,
                total: 2,
              }
            : Promise.reject(new Error('test: load suppressed')),
      })
      pageStore.setState({
        blocks: [
          makeBlock({ id: 'A', content: storeContent, position: 0 }),
          makeBlock({ id: 'B', content: 'other', position: 1 }),
        ],
        loading: false,
        staleFocusedBlock: { id: 'A', content: 'old text' },
      })
      useBlockStore.setState({ focusedBlockId: 'A' })
      renderBlockTree()
      mounted = true
    }

    it('reloads it once focus leaves with nothing typed', async () => {
      arrange('old text')

      await act(async () => {
        useBlockStore.setState({ focusedBlockId: 'B' })
      })

      await waitFor(() => {
        expect(pageStore.getState().blocksById.get('A')?.content).toBe('peer text')
      })
    })

    it('keeps what the user typed', async () => {
      arrange('typed over it')

      await act(async () => {
        useBlockStore.setState({ focusedBlockId: 'B' })
      })
      await act(async () => {})

      expect(pageStore.getState().blocksById.get('A')?.content).toBe('typed over it')
    })
  })

  it('leaves the newly focused block untouched when it deletes the one just left', async () => {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'STRANDED', content: '', position: 0 }),
        makeBlock({ id: 'NEXT', content: 'clicked into this one', position: 1 }),
      ],
      loading: false,
    })
    useBlockStore.setState({ focusedBlockId: 'STRANDED' })

    renderBlockTree()

    await act(async () => {
      useBlockStore.setState({ focusedBlockId: 'NEXT' })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('delete_block', { blockId: 'STRANDED' })
    })
    // Focus stays where the user put it, and the surviving block is not
    // re-created, re-edited or re-positioned by the cleanup.
    expect(useBlockStore.getState().focusedBlockId).toBe('NEXT')
    expect(pageStore.getState().blocksById.get('NEXT')?.content).toBe('clicked into this one')
    expect(mockedInvoke).not.toHaveBeenCalledWith('move_block', expect.anything())
    expect(mockedInvoke).not.toHaveBeenCalledWith('edit_block', expect.anything())
  })

  it('keeps the last remaining block of a page', async () => {
    pageStore.setState({
      blocks: [makeBlock({ id: 'ONLY', content: '' })],
      loading: false,
    })
    useBlockStore.setState({ focusedBlockId: 'ONLY' })

    renderBlockTree()

    await act(async () => {
      useBlockStore.setState({ focusedBlockId: null })
    })

    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', { blockId: 'ONLY' })
    expect(pageStore.getState().blocksById.has('ONLY')).toBe(true)
  })

  it('keeps a block that another block references', async () => {
    mockBareBackend({
      get_backlinks: () => ({
        items: [makeBlock({ id: 'SOURCE', content: 'see ((STRANDED))' })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
    })
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'A', content: 'before', position: 0 }),
        makeBlock({ id: 'STRANDED', content: '', position: 1 }),
      ],
      loading: false,
    })
    useBlockStore.setState({ focusedBlockId: 'STRANDED' })

    renderBlockTree()

    await act(async () => {
      useBlockStore.setState({ focusedBlockId: 'A' })
    })

    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', { blockId: 'STRANDED' })
  })

  /** The block Enter made, as the store holds it. */
  function madeBlock() {
    return pageStore.getState().blocks.find((b) => b.id !== 'SRC' && b.id !== 'OTHER')
  }

  it('keeps the blank line Enter makes above a line it is pressed at the START of', async () => {
    pageStore.setState({
      blocks: [makeBlock({ id: 'SRC', content: 'the whole line', position: 0 })],
      loading: false,
    })
    useBlockStore.setState({ focusedBlockId: 'SRC' })
    mockActiveBlockId = 'SRC'
    mockGetMarkdownReturn = 'the whole line'
    mockSplitAtCaretReturn = { before: '', after: 'the whole line', atStart: true }

    renderBlockTree()

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.['onEnterSave']).toBeDefined()
    })

    await act(async () => {
      await (capturedBlockKeyboardOpts as { onEnterSave: () => Promise<void> }).onEnterSave()
    })

    // The caret stays in the line, which nothing rewrote, under the blank one.
    await act(async () => {})
    expect(useBlockStore.getState().focusedBlockId).toBe('SRC')
    expect(pageStore.getState().blocks.map((b) => b.content)).toEqual(['', 'the whole line'])
    expect(mockedInvoke).toHaveBeenCalledWith(
      'create_block',
      expect.objectContaining({ blockId: madeBlock()?.id, content: '', index: 0 }),
    )
    expect(mockedInvoke).not.toHaveBeenCalledWith('split_block', expect.anything())
    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', expect.anything())
  })

  it('keeps a line Enter emptied when focus leaves it DURING the create round trip', async () => {
    // Enter with all the text selected leaves the line blank over the new one,
    // and focus leaves it before `create_block` answers: the exemption must be
    // registered by then, or the cleanup takes the line, and an undo of the
    // emptying would have nothing to give the text back to.
    const createGate = deferred<void>()
    mockBareBackend({
      create_block: async (args) => {
        await createGate.promise
        return withOps(makeBlockRow({ id: args['blockId'] as string, content: '' }))
      },
    })
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'SRC', content: 'the whole line', position: 0 }),
        makeBlock({ id: 'OTHER', content: 'elsewhere on the page', position: 1 }),
      ],
      loading: false,
    })
    useBlockStore.setState({ focusedBlockId: 'SRC' })
    mockActiveBlockId = 'SRC'
    mockGetMarkdownReturn = 'the whole line'
    mockUnmountReturn = ''
    mockSplitAtCaretReturn = { before: '', after: '', atStart: true }

    renderBlockTree()

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.['onEnterSave']).toBeDefined()
    })

    let enter!: Promise<void>
    await act(async () => {
      enter = (capturedBlockKeyboardOpts as { onEnterSave: () => Promise<void> }).onEnterSave()
    })
    await act(async () => {
      useBlockStore.setState({ focusedBlockId: 'OTHER' })
    })
    await act(async () => {
      createGate.resolve()
      await enter
    })
    await act(async () => {})

    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', { blockId: 'SRC' })
    expect(pageStore.getState().blocksById.get('SRC')?.content).toBe('')
  })

  // ── Dialogs that empty the block and then write back into it ──
  // The `{{` picker / `/query` slash command DELETE the trigger text and then
  // open a modal, so the block is blank at the moment the modal's focus trap
  // blurs the editor. Deleting it there strands the modal's write-back — the
  // e2e "typing {{ opens the visual builder and inserts a query on save"
  // failed exactly this way. Same shape for the other block-targeting
  // dialogs a slash command can open. `data-editor-portal` is what spares the
  // date/template/context-menu overlays and the emoji picker (their blur never
  // fires); these three deliberately do NOT carry it, which is why they need
  // the exemption.

  it('keeps the block the visual query builder was opened for, and saves into it', async () => {
    mockBareBackend({ edit_block: echoEditBlock })
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'A', content: 'before', position: 0 }),
        // Blank because the picker consumed the `{{` the user typed.
        makeBlock({ id: 'TARGET', content: '', position: 1 }),
      ],
      loading: false,
    })
    useBlockStore.setState({ focusedBlockId: 'TARGET' })

    renderBlockTree()
    await waitFor(() => expect(capturedOnSlashCommand).toBeDefined())

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'query', label: 'QUERY' })
    })
    await waitFor(() => expect(capturedQueryOpen).toBe(true))

    // The modal's focus trap blurs the editor, which clears the store focus.
    await act(async () => {
      useBlockStore.setState({ focusedBlockId: null })
    })
    await act(async () => {})

    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', { blockId: 'TARGET' })
    expect(pageStore.getState().blocksById.has('TARGET')).toBe(true)

    // … so "Insert query" still has a block to write the expression into.
    await act(async () => {
      await (capturedQuerySave as unknown as (e: string) => Promise<void>)?.('todo')
    })
    expect(mockedInvoke).toHaveBeenCalledWith(
      'edit_block',
      expect.objectContaining({ blockId: 'TARGET', toText: '{{query todo}}' }),
    )
  })

  it('does not exempt the block the emoji picker was opened for', async () => {
    // The picker keeps the editor mounted, so the block keeps focus while it is
    // open. Left blank once it closes (Escape, no pick), the next focus-leave
    // is a genuine one, and a stale exemption would leak the blank block.
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'A', content: 'before', position: 0 }),
        makeBlock({ id: 'TARGET', content: '', position: 1 }),
      ],
      loading: false,
    })
    useBlockStore.setState({ focusedBlockId: 'TARGET' })

    renderBlockTree()
    await waitFor(() => expect(capturedOnSlashCommand).toBeDefined())

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'emoji', label: 'EMOJI' })
    })
    await act(async () => {
      useBlockStore.setState({ focusedBlockId: 'A' })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('delete_block', { blockId: 'TARGET' })
    })
  })

  it('opens the voice-note recorder and keeps the block it will attach to', async () => {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'A', content: 'before', position: 0 }),
        makeBlock({ id: 'TARGET', content: '', position: 1 }),
      ],
      loading: false,
    })
    useBlockStore.setState({ focusedBlockId: 'TARGET' })

    renderBlockTree()
    await waitFor(() => expect(capturedOnSlashCommand).toBeDefined())

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'voice', label: 'VOICE' })
    })
    expect(await screen.findByTestId('voice-note-dialog')).toBeInTheDocument()
    await act(async () => {
      useBlockStore.setState({ focusedBlockId: null })
    })
    await act(async () => {})

    // The recording is saved onto TARGET after the dialog took focus.
    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', { blockId: 'TARGET' })
    expect(pageStore.getState().blocksById.has('TARGET')).toBe(true)
  })

  it('keeps the block the property drawer was opened for by /assignee', async () => {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'A', content: 'before', position: 0 }),
        makeBlock({ id: 'TARGET', content: '', position: 1 }),
      ],
      loading: false,
    })
    useBlockStore.setState({ focusedBlockId: 'TARGET' })

    renderBlockTree()
    await waitFor(() => expect(capturedOnSlashCommand).toBeDefined())

    // The bare `/assignee` collects its free-text value in the
    // property drawer, which then writes the property back to this block.
    await act(async () => {
      capturedOnSlashCommand?.({ id: 'assignee', label: 'ASSIGNEE' })
    })
    await act(async () => {
      useBlockStore.setState({ focusedBlockId: null })
    })
    await act(async () => {})

    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', { blockId: 'TARGET' })
    expect(pageStore.getState().blocksById.has('TARGET')).toBe(true)
  })

  describe('a blank block left for a layer that holds its caret', () => {
    let letGo: () => void
    async function leaveForLayer(truncatedTotal: number | null = null) {
      pageStore.setState({
        blocks: [
          makeBlock({ id: 'A', content: 'anchor', position: 0 }),
          makeBlock({ id: 'B', content: '', position: 1 }),
        ],
        loading: false,
        truncatedTotal,
      })
      useBlockStore.setState({ focusedBlockId: 'B' })
      const { unmount } = renderBlockTree()
      await act(async () => {
        letGo = keepHeldBlock('B')
        useBlockStore.setState({ focusedBlockId: null })
      })
      expect(mockedInvoke).not.toHaveBeenCalledWith('get_properties', { blockId: 'B' })
      return unmount
    }
    const closeLayer = () => act(async () => letGo())

    it('is deleted once the layer closes', async () => {
      await leaveForLayer()
      await closeLayer()
      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('delete_block', { blockId: 'B' })
      })
    })

    it('is deleted when the layer opened another page, which unmounts this one first', async () => {
      const unmount = await leaveForLayer()
      unmount()
      await closeLayer()
      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('delete_block', { blockId: 'B' })
      })
    })

    it('stays when the layer puts the caret back in it', async () => {
      await leaveForLayer()
      await act(async () => useBlockStore.setState({ focusedBlockId: 'B' }))
      await closeLayer()
      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('get_properties', { blockId: 'B' })
      })
      await act(async () => {})
      expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', { blockId: 'B' })
    })

    it('stays on a page too long to show whole', async () => {
      await leaveForLayer(12_345)
      await closeLayer()
      expect(mockedInvoke).not.toHaveBeenCalledWith('get_properties', { blockId: 'B' })
      expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', { blockId: 'B' })
    })
  })

  it('still deletes a leaked empty block when NO dialog was opened for it', async () => {
    // The negative half: the exemption is registered per open, not a blanket
    // stand-down. Opening the builder for A must not spare a blank B.
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'A', content: 'anchor', position: 0 }),
        makeBlock({ id: 'B', content: '', position: 1 }),
      ],
      loading: false,
    })
    useBlockStore.setState({ focusedBlockId: 'A' })

    renderBlockTree()
    await waitFor(() => expect(capturedOnSlashCommand).toBeDefined())

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'query', label: 'QUERY' })
    })
    await waitFor(() => expect(capturedQueryOpen).toBe(true))

    await act(async () => {
      useBlockStore.setState({ focusedBlockId: 'B' })
    })
    await act(async () => {
      useBlockStore.setState({ focusedBlockId: 'A' })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('delete_block', { blockId: 'B' })
    })
  })

  // A press on the sidebar takes the focus from the line only once the tree is gone.
  describe('a blank block with the caret, on a page left for another view', () => {
    async function leaveView(content: string): Promise<void> {
      pageStore.setState({
        blocks: [
          makeBlock({ id: 'A', content: 'anchor', position: 0 }),
          makeBlock({ id: 'B', content, position: 1 }),
        ],
        loading: false,
      })
      useBlockStore.setState({ focusedBlockId: 'B' })
      mockActiveBlockId = 'B'
      mockUnmountReturn = null
      const { unmount } = renderBlockTree()
      await act(async () => {
        unmount()
        useBlockStore.setState({ focusedBlockId: null })
      })
    }

    it('is deleted', async () => {
      await leaveView('')
      expect(mockedInvoke).toHaveBeenCalledWith('delete_block', { blockId: 'B' })
      expect(pageStore.getState().blocksById.has('B')).toBe(false)
    })

    it('stays with text in it', async () => {
      await leaveView('kept')
      expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', { blockId: 'B' })
    })
  })

  it('does not delete on a window blur (alt-tab / tab switch)', async () => {
    const spy = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    try {
      pageStore.setState({
        blocks: [
          makeBlock({ id: 'A', content: 'before', position: 0 }),
          makeBlock({ id: 'STRANDED', content: '', position: 1 }),
        ],
        loading: false,
      })
      useBlockStore.setState({ focusedBlockId: 'STRANDED' })

      renderBlockTree()

      await act(async () => {
        useBlockStore.setState({ focusedBlockId: null })
      })

      expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', { blockId: 'STRANDED' })
    } finally {
      spy.mockRestore()
    }
  })
})

// =========================================================================
// Zoom-in to block with breadcrumb trail
// =========================================================================

describe('BlockTree zoom-in', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  it('zoom filters blocks to descendants only', async () => {
    const user = userEvent.setup()
    const tree = [
      makeBlock({ id: 'A', content: 'Parent A' }),
      makeBlock({ id: 'B', parent_id: 'A', depth: 1, content: 'Child B' }),
      makeBlock({ id: 'D', parent_id: 'B', depth: 2, content: 'Grandchild D' }),
      makeBlock({ id: 'C', parent_id: 'A', depth: 1, content: 'Child C' }),
    ]

    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()

    // All blocks visible initially
    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-B')).toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-C')).toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-D')).toBeInTheDocument()
    })

    // Block A has children, so it should have a zoom-in button
    expect(screen.getByTestId('zoom-in-A')).toBeInTheDocument()

    // Zoom into A
    await user.click(screen.getByTestId('zoom-in-A'))

    // After zooming into A, only descendants (B, C, D) should be visible; A itself should not
    await waitFor(() => {
      expect(screen.queryByTestId('sortable-block-A')).not.toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-B')).toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-C')).toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-D')).toBeInTheDocument()
    })
  })

  it('offers the way out of a block with nothing left in it that no line can be added to', async () => {
    const user = userEvent.setup()
    stubBlockTree({ create_block: () => Promise.reject(new Error('disk full')) })
    const parent = makeBlock({ id: 'A', content: 'Parent A' })
    pageStore.setState({
      blocks: [parent, makeBlock({ id: 'B', parent_id: 'A', depth: 1, content: 'Child B' })],
      loading: false,
    })
    renderBlockTree()
    await user.click(await screen.findByTestId('zoom-in-A'))
    act(() => pageStore.setState({ blocks: [parent] }))

    expect(await screen.findByText(t('blockTree.emptyZoom'))).toBeInTheDocument()
  })

  it('expands and persists a collapsed zoom target before showing its descendants', async () => {
    const user = userEvent.setup()
    const tree = [
      makeBlock({ id: 'A', content: 'Collapsed parent', depth: 0 }),
      makeBlock({ id: 'B', parent_id: 'A', depth: 1, content: 'Child B' }),
      makeBlock({ id: 'SIBLING', content: 'Outside zoom', depth: 0 }),
    ]
    localStorage.setItem('collapsed_ids:PAGE_1', JSON.stringify(['A']))
    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-is-collapsed', 'true')
    })
    expect(screen.queryByTestId('sortable-block-B')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('zoom-in-A'))

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-B')).toBeInTheDocument()
      expect(screen.queryByTestId('sortable-block-A')).not.toBeInTheDocument()
      expect(screen.queryByTestId('sortable-block-SIBLING')).not.toBeInTheDocument()
    })
    expect(JSON.parse(localStorage.getItem('collapsed_ids:PAGE_1') as string)).toEqual([])
    expect(screen.queryByText(t('blockTree.emptyZoom'))).not.toBeInTheDocument()
  })

  it('Ctrl+A at the page root keeps the full-page scope, including collapsed descendants', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'Collapsed parent', depth: 0 }),
      makeBlock({ id: 'B', parent_id: 'A', depth: 1, content: 'Hidden child' }),
      makeBlock({ id: 'SIBLING', content: 'Visible sibling', depth: 0 }),
    ]
    localStorage.setItem('collapsed_ids:PAGE_1', JSON.stringify(['A']))
    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()
    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toBeInTheDocument()
      expect(screen.queryByTestId('sortable-block-B')).not.toBeInTheDocument()
    })

    fireEvent.keyDown(document, { key: 'a', ctrlKey: true })

    await waitFor(() => {
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['A', 'B', 'SIBLING'])
    })
  })

  it('Ctrl+A selects the complete uncapped zoom scope and excludes page siblings', async () => {
    const user = userEvent.setup()
    const childIds = Array.from({ length: 510 }, (_, index) => `CHILD_${index}`)
    const tree = [
      makeBlock({ id: 'ZOOM_ROOT', content: 'Large project', depth: 0, position: 0 }),
      ...childIds.map((id, index) =>
        makeBlock({ id, parent_id: 'ZOOM_ROOT', depth: 1, position: index }),
      ),
      makeBlock({ id: 'OUTSIDE', content: 'Outside zoom', depth: 0, position: 1 }),
    ]
    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()
    await user.click(await screen.findByTestId('zoom-in-ZOOM_ROOT'))

    await waitFor(() => {
      expect(screen.getByTestId('block-tree-mount-boundary')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('sortable-block-CHILD_509')).not.toBeInTheDocument()

    fireEvent.keyDown(document, { key: 'a', ctrlKey: true })

    await waitFor(() => {
      expect(useBlockStore.getState().selectedBlockIds).toHaveLength(510)
    })
    expect(useBlockStore.getState().selectedBlockIds).toEqual(childIds)
    expect(useBlockStore.getState().selectedBlockIds).not.toContain('ZOOM_ROOT')
    expect(useBlockStore.getState().selectedBlockIds).not.toContain('OUTSIDE')
  })

  it('does not render the zoom-in affordance for leaf blocks', async () => {
    // Regression guard for the prop-drill → context migration: SortableBlock
    // gates onZoomIn by hasChildren before forwarding it to the context
    // menu. A leaf block must NOT expose the zoom-in button, even though
    // BlockActionsProvider publishes the callback to every descendant.
    const tree = [
      makeBlock({ id: 'PARENT', content: 'Parent' }),
      makeBlock({ id: 'CHILD', parent_id: 'PARENT', depth: 1, content: 'Child leaf' }),
      makeBlock({ id: 'STANDALONE', content: 'Standalone leaf' }),
    ]

    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-PARENT')).toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-CHILD')).toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-STANDALONE')).toBeInTheDocument()
    })

    // PARENT has descendants → zoom button present.
    expect(screen.getByTestId('zoom-in-PARENT')).toBeInTheDocument()
    // Leaves stay off, regardless of provider wiring.
    expect(screen.queryByTestId('zoom-in-CHILD')).not.toBeInTheDocument()
    expect(screen.queryByTestId('zoom-in-STANDALONE')).not.toBeInTheDocument()
  })

  it('breadcrumb renders when zoomed', async () => {
    const user = userEvent.setup()
    const tree = [
      makeBlock({ id: 'A', content: 'Root A' }),
      makeBlock({ id: 'B', parent_id: 'A', depth: 1, content: 'Child B' }),
      makeBlock({ id: 'C', parent_id: 'B', depth: 2, content: 'Grandchild C' }),
    ]

    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-B')).toBeInTheDocument()
    })

    // No breadcrumb initially
    expect(screen.queryByRole('toolbar', { name: 'Zoom breadcrumbs' })).not.toBeInTheDocument()

    // Zoom into B (which has children)
    await user.click(screen.getByTestId('zoom-in-B'))

    // Breadcrumb should appear
    await waitFor(() => {
      expect(screen.getByRole('toolbar', { name: 'Zoom breadcrumbs' })).toBeInTheDocument()
    })

    // Breadcrumb should contain the ancestor trail: A → B
    expect(screen.getByText('Root A')).toBeInTheDocument()
    expect(screen.getByText('Child B')).toBeInTheDocument()
  })

  it('clicking home button in breadcrumb resets zoom', async () => {
    const user = userEvent.setup()
    const tree = [
      makeBlock({ id: 'A', content: 'Root A' }),
      makeBlock({ id: 'B', parent_id: 'A', depth: 1, content: 'Child B' }),
      makeBlock({ id: 'C', parent_id: 'B', depth: 2, content: 'Grandchild C' }),
    ]

    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toBeInTheDocument()
    })

    // Zoom into A
    await user.click(screen.getByTestId('zoom-in-A'))

    // Verify zoom is active (A is hidden, descendants visible)
    await waitFor(() => {
      expect(screen.queryByTestId('sortable-block-A')).not.toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-B')).toBeInTheDocument()
    })

    // Breadcrumb should be visible
    const nav = screen.getByRole('toolbar', { name: 'Zoom breadcrumbs' })
    expect(nav).toBeInTheDocument()

    // Click the home button (first button inside the nav)
    const homeButton = nav.querySelector('button')
    expect(homeButton).not.toBeNull()
    await user.click(homeButton as HTMLElement)

    // All blocks should be visible again
    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-A')).toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-B')).toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-C')).toBeInTheDocument()
    })

    // Breadcrumb should be gone
    expect(screen.queryByRole('toolbar', { name: 'Zoom breadcrumbs' })).not.toBeInTheDocument()
  })
})

// =========================================================================
// Template slash command tests
// =========================================================================

describe('BlockTree /template slash command', () => {
  it('searchSlashCommands returns /template command when query matches "template"', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('template')

    expect(results?.some((r) => r.id === 'template')).toBe(true)
  })

  it('searchSlashCommands includes template in full command list', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('')

    expect(results?.some((r) => r.id === 'template')).toBe(true)
  })
})

// =========================================================================
// Keyboard shortcut wiring: Ctrl+Shift+P → onShowProperties
// =========================================================================

describe('BlockTree Ctrl+Shift+P keyboard shortcut', () => {
  it('passes onShowProperties to useBlockKeyboard', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts).toBeDefined()
    })

    expect(typeof capturedBlockKeyboardOpts?.['onShowProperties']).toBe('function')
  })
})

// =========================================================================
// Assignee slash command presets
// =========================================================================

describe('BlockTree assignee slash command presets', () => {
  it('searchSlashCommands returns assignee presets when query matches "assignee"', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('assignee')

    expect(results).toBeDefined()
    const ids = results?.map((r) => r.id) ?? []
    expect(ids).toContain('assignee')
    expect(ids).toContain('assignee-me')
    expect(ids).toContain('assignee-custom')
  })

  it('assignee-me preset sets assignee property to "Me"', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    stubBlockTree()

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'assignee-me', label: 'ASSIGNEE Me — Assign to me' })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'A',
        key: 'assignee',
        value: {
          value_text: 'Me',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
    })
  })

  // Assignee-custom opens the property drawer for value entry instead
  // of persisting an empty `value_text` the real backend rejects.
  it('assignee-custom preset opens the property drawer (no empty set_property)', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    stubBlockTree()

    await act(async () => {
      capturedOnSlashCommand?.({
        id: 'assignee-custom',
        label: 'ASSIGNEE Custom... — Enter custom assignee',
      })
    })

    // The property drawer opens for value entry…
    await waitFor(() => {
      expect(screen.getByText(t('property.drawerTitle'))).toBeInTheDocument()
    })
    // …and NO empty-value set_property was fired (the old bug).
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
  })
})

// =========================================================================
// Location slash command presets
// =========================================================================

describe('BlockTree location slash command presets', () => {
  it('searchSlashCommands returns location presets when query matches "location"', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    await waitFor(() => {
      expect(capturedSearchSlashCommands).toBeDefined()
    })

    const results = await capturedSearchSlashCommands?.('location')

    expect(results).toBeDefined()
    const ids = results?.map((r) => r.id) ?? []
    expect(ids).toContain('location')
    expect(ids).toContain('location-office')
    expect(ids).toContain('location-home')
    expect(ids).toContain('location-remote')
    expect(ids).toContain('location-custom')
  })

  it('location-office preset sets location property to "Office"', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    stubBlockTree()

    await act(async () => {
      capturedOnSlashCommand?.({ id: 'location-office', label: 'LOCATION Office — Office' })
    })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'A',
        key: 'location',
        value: {
          value_text: 'Office',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
    })
  })

  // Location-custom opens the property drawer for value entry instead
  // of persisting an empty `value_text` the real backend rejects.
  it('location-custom preset opens the property drawer (no empty set_property)', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: 'A' })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })

    stubBlockTree()

    await act(async () => {
      capturedOnSlashCommand?.({
        id: 'location-custom',
        label: 'LOCATION Custom... — Enter custom location',
      })
    })

    await waitFor(() => {
      expect(screen.getByText(t('property.drawerTitle'))).toBeInTheDocument()
    })
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
  })
})

// =========================================================================
// Multi-selection tests
// =========================================================================

describe('BlockTree multi-selection (#657)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  it('Ctrl+Click toggles block selection via onSelect', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'Alpha' }),
      makeBlock({ id: 'B', depth: 1, content: 'Beta' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: [],
    })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    const selectA = screen.getByTestId('select-A')
    await userEvent.setup().click(selectA)

    expect(useBlockStore.getState().selectedBlockIds).toContain('A')
  })

  // Shift+Click range-select must slice the RENDERED rows only.
  // Doc order here is A, B (child of A), C. Collapsing A hides B, so the
  // visible rows are [A, C]. A Shift+Click range from A (pre-selected anchor)
  // to C must select ONLY [A, C] — never the hidden B between them in full
  // doc order (the old bug fed the unfiltered block list to rangeSelect,
  // silently pulling collapsed/zoomed-out blocks into the batch).
  it('Shift+Click range-select excludes collapsed (hidden) blocks between the endpoints', async () => {
    const user = userEvent.setup()
    const tree = [
      makeBlock({ id: 'A', content: 'Alpha (parent)' }),
      makeBlock({ id: 'B', parent_id: 'A', depth: 1, content: 'Beta (hidden child)' }),
      makeBlock({ id: 'C', content: 'Gamma' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: null, selectedBlockIds: [] })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    // Collapse A so its child B is no longer rendered.
    await user.click(screen.getByTestId('toggle-A'))
    expect(screen.queryByTestId('sortable-block-B')).not.toBeInTheDocument()
    expect(screen.getByTestId('sortable-block-A')).toHaveAttribute('data-is-collapsed', 'true')

    // First click selects the anchor A (the "last selected" range anchor).
    await user.click(screen.getByTestId('select-A'))
    expect(useBlockStore.getState().selectedBlockIds).toContain('A')

    // Shift+Click C → range-select from A to C.
    await user.click(screen.getByTestId('select-range-C'))

    // Only the two VISIBLE rows are selected; the hidden B is excluded even
    // though it sits between A and C in full document order.
    const selected = useBlockStore.getState().selectedBlockIds
    expect(new Set(selected)).toEqual(new Set(['A', 'C']))
    expect(selected).not.toContain('B')
  })

  // Perf regression guard. `handleSelect` is published as the
  // `onSelect` callback of the `blockActions` context bag, whose identity the
  // bag memo is keyed on. The per-page `edit` reducer re-allocates
  // `state.blocks` (via `.map`) on every flush, which re-derives
  // `visibleIds`/`zoomedVisible`. If `handleSelect` closed over `visibleIds`
  // it would get a new identity per edit → bust the bag → re-render EVERY
  // memoized row (O(N) cascade on the hottest path). `handleSelect` now reads
  // the current visible ids from a render-synced ref instead, so its identity
  // (and the whole bag) must stay STABLE across a `blocks` re-allocation.
  it('blockActions bag (onSelect) identity is stable across an edit that re-allocates blocks', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'Alpha' }),
      makeBlock({ id: 'B', content: 'Beta' }),
      makeBlock({ id: 'C', content: 'Gamma' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: null, selectedBlockIds: [] })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    const onSelectBefore = capturedOnSelect
    expect(onSelectBefore).toBeDefined()

    // Simulate the `edit` reducer: a NEW `blocks` array (and new block
    // objects) on flush. This re-derives `visibleIds`/`zoomedVisible`, exactly
    // the per-edit identity churn that used to bust the bag.
    act(() => {
      pageStore.setState((s) => ({
        blocks: s.blocks.map((b) =>
          b.id === 'A' ? { ...b, content: 'Alpha (edited)' } : { ...b },
        ),
      }))
    })

    await waitFor(() => {
      expect(pageStore.getState().blocks[0]?.content).toBe('Alpha (edited)')
    })

    // The re-allocation produced a brand-new `blocks` reference (the precondition
    // that used to bust the bag via the `onSelect` closure dependency)…
    expect(pageStore.getState().blocks).not.toBe(tree)
    // …yet the published `onSelect` identity is unchanged. This is the #1066
    // lever: before the fix `handleSelect` closed over `visibleIds` (re-derived
    // from `blocks` every edit) and got a new identity per edit.
    expect(capturedOnSelect).toBe(onSelectBefore)
  })

  // The stable `handleSelect` must still read the CURRENT
  // visible ids at call time (not a stale snapshot from when it was created).
  // After re-allocating `blocks` to add a new visible row D, a Shift+Click
  // range from A to D must include D — proving the range branch sees the
  // freshly-derived visible set despite handleSelect's stable identity.
  it('range-select reads current visible ids after a blocks re-allocation (stable handler, fresh data)', async () => {
    const user = userEvent.setup()
    const tree = [makeBlock({ id: 'A', content: 'Alpha' }), makeBlock({ id: 'B', content: 'Beta' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({ focusedBlockId: null, selectedBlockIds: [] })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    const onSelectBefore = capturedOnSelect

    // Add a third visible row D via a fresh `blocks` array.
    act(() => {
      pageStore.setState((s) => ({
        blocks: [...s.blocks.map((b) => ({ ...b })), makeBlock({ id: 'D', content: 'Delta' })],
      }))
    })
    await screen.findByTestId('sortable-block-D')
    // Identity stayed stable across the re-allocation…
    expect(capturedOnSelect).toBe(onSelectBefore)

    // …but the range branch picks up the newly-added D.
    await user.click(screen.getByTestId('select-A'))
    await user.click(screen.getByTestId('select-range-D'))

    const selected = new Set(useBlockStore.getState().selectedBlockIds)
    expect(selected).toEqual(new Set(['A', 'B', 'D']))
  })

  it('isSelected prop is passed to SortableBlock', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Alpha' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: ['A'],
    })

    renderBlockTree()
    const block = await screen.findByTestId('sortable-block-A')
    expect(block.dataset['selected']).toBe('true')
  })

  it('unselected block has data-selected=false', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Alpha' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: [],
    })

    renderBlockTree()
    const block = await screen.findByTestId('sortable-block-A')
    expect(block.dataset['selected']).toBe('false')
  })

  it('Escape clears selection when not editing', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Alpha' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: ['A'],
    })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    await userEvent.setup().keyboard('{Escape}')

    expect(useBlockStore.getState().selectedBlockIds).toEqual([])
  })

  it('selection is cleared when entering edit mode (setFocused)', () => {
    const tree = [makeBlock({ id: 'A', content: 'Alpha' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: ['A'],
    })

    useBlockStore.getState().setFocused('A')
    expect(useBlockStore.getState().selectedBlockIds).toEqual([])
  })
})

// =========================================================================
// Batch toolbar
// =========================================================================

describe('BlockTree batch toolbar (#657)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  it('shows batch toolbar when blocks are selected', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'Alpha' }),
      makeBlock({ id: 'B', depth: 1, content: 'Beta' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: ['A', 'B'],
    })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    expect(screen.getByText('2 selected')).toBeInTheDocument()
  })

  // The block Escape selects acts through its menu and keys.
  it('shows no batch toolbar for one selected block', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'A', content: 'Alpha' })], loading: false })
    useBlockStore.setState({ focusedBlockId: null, selectedBlockIds: ['A'] })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    expect(screen.queryByTestId('batch-toolbar')).not.toBeInTheDocument()
  })

  it('batch toolbar hidden when no selection', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Alpha' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: [],
    })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    expect(screen.queryByText(/selected/)).not.toBeInTheDocument()
  })

  // A selection left over from another journal day or space.
  it('counts only the selected blocks this tree holds', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'Alpha' }),
      makeBlock({ id: 'B', depth: 1, content: 'Beta' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: ['OTHER_DAY_1', 'A', 'OTHER_DAY_2', 'B'],
    })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    expect(screen.getByText('2 selected')).toBeInTheDocument()
  })

  it('batch delete sends only the selected blocks this tree holds', async () => {
    const user = userEvent.setup()
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'A', content: 'Alpha' }),
        makeBlock({ id: 'B', depth: 1, content: 'Beta' }),
      ],
      loading: false,
    })
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: ['OTHER_DAY_1', 'A', 'OTHER_DAY_2', 'B'],
    })
    stubBlockTree({
      delete_blocks_by_ids: () => ({
        deleted_count: 2,
        affected_page_ids: [],
        deleted_at: 1,
        op_refs: [],
      }),
    })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    await user.click(screen.getByRole('button', { name: /Delete/i }))
    await user.click(screen.getByRole('button', { name: 'Move to Trash' }))

    // Only the roots: B, under A, goes with it.
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('delete_blocks_by_ids', { blockIds: ['A'] })
    })
  })

  it('hides the batch toolbar when no selected block is in this tree', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Alpha' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: ['OTHER_DAY_1', 'OTHER_DAY_2'],
    })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    expect(screen.queryByTestId('batch-toolbar')).not.toBeInTheDocument()
  })

  it('batch delete shows confirmation dialog', async () => {
    const user = userEvent.setup()
    const tree = [
      makeBlock({ id: 'A', content: 'Alpha' }),
      makeBlock({ id: 'B', depth: 1, content: 'Beta' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: ['A', 'B'],
    })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    const deleteBtn = screen.getByRole('button', { name: /Delete/i })
    await user.click(deleteBtn)

    expect(screen.getByText('Move 2 blocks to the Trash?')).toBeInTheDocument()
  })

  it('batch delete sends a single delete_blocks_by_ids IPC for the whole selection', async () => {
    const user = userEvent.setup()
    const tree = [
      makeBlock({ id: 'A', content: 'Alpha' }),
      makeBlock({ id: 'B', depth: 1, content: 'Beta' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: ['A', 'B'],
    })

    // `BatchDeleteResponse`, not a bare count.
    stubBlockTree({
      delete_blocks_by_ids: () => ({
        deleted_count: 2,
        affected_page_ids: [],
        deleted_at: 1,
        op_refs: [],
      }),
    })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    // Click Delete, then confirm
    await user.click(screen.getByRole('button', { name: /Delete/i }))
    await user.click(screen.getByRole('button', { name: 'Move to Trash' }))

    await waitFor(() => {
      const batchCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'delete_blocks_by_ids')
      expect(batchCalls.length).toBe(1)
    })
    // The legacy per-row IPC must NOT fire under batch
    // collapsed N IMMEDIATE txs into a single one.
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'delete_block')).toHaveLength(0)

    // Selection should be cleared
    expect(useBlockStore.getState().selectedBlockIds).toEqual([])
  })

  it('batch set todo state sends a single set_todo_state_batch IPC for the whole selection', async () => {
    const user = userEvent.setup()
    const tree = [
      makeBlock({ id: 'A', content: 'Alpha' }),
      makeBlock({ id: 'B', depth: 1, content: 'Beta' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: ['A', 'B'],
    })

    stubBlockTree({ set_todo_state_batch: () => withOps({ updated: 2 }) })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    await user.click(screen.getByRole('button', { name: 'State' }))
    await user.click(screen.getByRole('button', { name: 'TODO' }))

    await waitFor(() => {
      const batchCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'set_todo_state_batch')
      expect(batchCalls.length).toBe(1)
    })
    // Legacy per-row IPC must NOT fire under batch.
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'set_todo_state')).toHaveLength(0)

    // It stays, for the next change.
    expect(useBlockStore.getState().selectedBlockIds).toEqual(['A', 'B'])
  })

  it('clear selection button clears selectedBlockIds', async () => {
    const user = userEvent.setup()
    const tree = [makeBlock({ id: 'A', content: 'Alpha' }), makeBlock({ id: 'B', content: 'Beta' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: ['A', 'B'],
    })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    await user.click(screen.getByRole('button', { name: /Clear selection/i }))

    expect(useBlockStore.getState().selectedBlockIds).toEqual([])
    expect(screen.queryByText(/selected/)).not.toBeInTheDocument()
  })

  it('Delete is disabled during a batch', async () => {
    const pendingBatch = deferred<CommandReturns['set_todo_state_batch']>()
    const tree = [
      makeBlock({ id: 'A', content: 'Alpha' }),
      makeBlock({ id: 'B', depth: 1, content: 'Beta' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: ['A', 'B'],
    })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    // Mock set_todo_state_batch to block, after initial render is done.
    // The batch IPC replaces the per-row set_todo_state loop.
    stubBlockTree({ set_todo_state_batch: () => pendingBatch.promise })

    await userEvent.click(screen.getByRole('button', { name: 'State' }))
    await userEvent.click(screen.getByRole('button', { name: 'TODO' }))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Delete/i })).toBeDisabled()
    })

    // Resolve the pending invoke call (returns the affected count) to clean up.
    pendingBatch.resolve(withOps({ updated: 2 }))
  })
})

// =========================================================================
// Escape closes unfocused editor
// =========================================================================

describe('BlockTree unfocused-Escape handler', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  it('Escape on unfocused editor closes editor and saves content', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Alpha' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: 'A',
      selectedBlockIds: [],
    })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    // No .ProseMirror in the DOM → editor is "unfocused"
    fireEvent.keyDown(document, { key: 'Escape' })

    expect(useBlockStore.getState().focusedBlockId).toBeNull()
  })

  it('Escape on focused editor is handled by use-block-keyboard (no double-fire)', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Alpha' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: 'A',
      selectedBlockIds: [],
    })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    // Create a fake .ProseMirror element that "contains" the active element
    const fakePM = document.createElement('div')
    fakePM.classList.add('ProseMirror')
    const fakeInput = document.createElement('input')
    fakePM.append(fakeInput)
    document.body.append(fakePM)
    fakeInput.focus()

    fireEvent.keyDown(document, { key: 'Escape' })

    // The document-level handler should NOT have cleared focusedBlockId
    // because the editor DOM still has focus (use-block-keyboard handles it).
    expect(useBlockStore.getState().focusedBlockId).toBe('A')

    // Cleanup
    document.body.removeChild(fakePM)
  })

  it('Escape does nothing when no editor is mounted', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Alpha' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: [],
    })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    fireEvent.keyDown(document, { key: 'Escape' })

    expect(useBlockStore.getState().focusedBlockId).toBeNull()
  })
})

// =========================================================================
// Container mousedown closes editor
// =========================================================================

describe('BlockTree container mousedown', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  it('pointerdown on whitespace within block tree closes active editor', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Alpha' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: 'A',
      selectedBlockIds: [],
    })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    // The .block-tree div is the container with the onPointerDown handler.
    // Clicking it directly (target === currentTarget) triggers the handler.
    const container = document.querySelector('.block-tree') as HTMLElement
    fireEvent.pointerDown(container)

    expect(useBlockStore.getState().focusedBlockId).toBeNull()
  })

  it('pointerdown on child element does not close editor', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Alpha' })]
    pageStore.setState({ blocks: tree, loading: false })
    useBlockStore.setState({
      focusedBlockId: 'A',
      selectedBlockIds: [],
    })

    renderBlockTree()
    const block = await screen.findByTestId('sortable-block-A')

    // Clicking on a child element (block) should NOT close the editor
    fireEvent.pointerDown(block)

    expect(useBlockStore.getState().focusedBlockId).toBe('A')
  })
})

// ── Auto-create first block on empty pages ───────────────────────

describe('auto-create first block on empty page', () => {
  it('calls create_block when page loads with zero blocks', async () => {
    const newBlock = makeBlock({
      id: 'NEW_BLOCK_1',
      content: '',
      parent_id: 'PAGE_1',
    })
    stubBlockTree({ create_block: () => withOps(newBlock) })

    renderBlockTree({ parentId: 'PAGE_1' })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('create_block', {
        blockType: 'content',
        content: '',
        parentId: 'PAGE_1',
        index: null,
        scope: { kind: 'active', space_id: 'SPACE_TEST' },
        // Auto-create supplies no client id (null).
        blockId: null,
      })
    })
  })

  it('sets the new block in the store and focuses it', async () => {
    const newBlock = makeBlock({
      id: 'NEW_BLOCK_1',
      content: '',
      parent_id: 'PAGE_1',
    })

    // The store now starts with loading: true, so the auto-create
    // effect waits for load() to finish. Return the newBlock from
    // list_blocks so both paths converge on the same final state.
    stubBlockTree({
      create_block: () => withOps(newBlock),
      list_blocks: (args) =>
        args['parentId'] === 'PAGE_1'
          ? { items: [newBlock], next_cursor: null, has_more: false, total_count: null }
          : emptyPage,
    })

    await act(async () => {
      renderBlockTree({ parentId: 'PAGE_1' })
    })

    // Wait for the create_block .then chain to commit the new block into
    // the store and focus it (positive observable end state).
    await waitFor(() => {
      expect(pageStore.getState().blocks).toHaveLength(1)
      expect(useBlockStore.getState().focusedBlockId).toBe('NEW_BLOCK_1')
    })

    expect(pageStore.getState().blocks[0]?.id).toBe('NEW_BLOCK_1')
  })

  it('does not auto-create when blocks already exist', async () => {
    const existing = makeBlock({ id: 'EXISTING', content: 'Hello', parent_id: 'PAGE_1' })
    // Pre-set blocks so the initial render sees blocks.length > 0,
    // preventing auto-create from firing before load() completes.
    pageStore.setState({ blocks: [existing], loading: false })
    stubBlockTree({
      list_blocks: (args) =>
        args['parentId'] === 'PAGE_1'
          ? { items: [existing], next_cursor: null, has_more: false, total_count: null }
          : emptyPage,
    })

    renderBlockTree({ parentId: 'PAGE_1' })

    // Wait for load to complete
    await waitFor(() => {
      expect(pageStore.getState().blocks.length).toBeGreaterThan(0)
    })

    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'create_block',
      expect.objectContaining({ content: '' }),
    )
  })

  it('does not auto-create while loading', async () => {
    // Pre-set loading=true so the initial render's auto-create guard fires
    pageStore.setState({ loading: true })
    // A parked `load_page_subtree` keeps loading=true.
    const pendingLoad = deferred<CommandReturns['load_page_subtree']>()
    stubBlockTree({ load_page_subtree: () => pendingLoad.promise })

    renderBlockTree({ parentId: 'PAGE_1' })

    // Positive signal: the page-load effect kicks off `load_page_subtree`
    // immediately on mount.  Once that has fired we know the
    // auto-create effect has had a chance to evaluate its guard and
    // short-circuit on `loading=true` — at which point we can safely
    // assert that `create_block` was NOT dispatched.
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('load_page_subtree', expect.anything())
    })

    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'create_block',
      expect.objectContaining({ content: '' }),
    )
  })

  it('does not auto-create when rootParentId is null', async () => {
    // Set rootParentId to null to test the guard condition
    pageStore.setState({ rootParentId: null })
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree()

    // Positive signal: the empty state renders once the load
    // effect has settled (load() short-circuits when rootParentId is
    // null, leaving `loading: false` and `blocks: []`).
    await waitFor(() => {
      expect(screen.getByText(t('blockTree.noBlocks'))).toBeInTheDocument()
    })

    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'create_block',
      expect.objectContaining({ content: '' }),
    )
  })

  it('shows toast on create_block failure', async () => {
    const mockedToastError = vi.mocked(toast.error)
    stubBlockTree({ create_block: () => Promise.reject(new Error('DB error')) })

    renderBlockTree({ parentId: 'PAGE_1' })

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('Failed to create first block')
    })
  })

  it('does not auto-create when autoCreateFirstBlock is false', async () => {
    stubBlockTree({ load_page_subtree: () => emptySubtree })

    renderBlockTree({ parentId: 'PAGE_1', autoCreateFirstBlock: false })

    // Positive signal: wait for load to complete (loading=false). After
    // the load effect commits, the auto-create effect's deps update and
    // it re-runs synchronously — so once `loading=false` is observed and
    // microtasks have been flushed via act(async), any auto-create call
    // would already have been dispatched. Then assert absence of the
    // negative side effect.
    await waitFor(() => {
      expect(pageStore.getState().loading).toBe(false)
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'create_block',
      expect.objectContaining({ content: '' }),
    )
  })

  it('auto-creates when autoCreateFirstBlock is true (default)', async () => {
    const newBlock = makeBlock({
      id: 'AUTO_BLOCK_1',
      content: '',
      parent_id: 'PAGE_1',
    })
    stubBlockTree({ create_block: () => withOps(newBlock) })

    renderBlockTree({ parentId: 'PAGE_1', autoCreateFirstBlock: true })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('create_block', {
        blockType: 'content',
        content: '',
        parentId: 'PAGE_1',
        index: null,
        scope: { kind: 'active', space_id: 'SPACE_TEST' },
        // Auto-create supplies no client id (null).
        blockId: null,
      })
    })
  })

  it('does not double-fire auto-creation for the same page', async () => {
    const newBlock = makeBlock({
      id: 'AUTO_BLOCK_2',
      content: '',
      parent_id: 'PAGE_1',
    })
    stubBlockTree({ create_block: () => withOps(newBlock) })

    renderBlockTree({ parentId: 'PAGE_1' })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('create_block', {
        blockType: 'content',
        content: '',
        parentId: 'PAGE_1',
        index: null,
        scope: { kind: 'active', space_id: 'SPACE_TEST' },
        // Auto-create supplies no client id (null).
        blockId: null,
      })
    })

    // Count how many create_block calls were made
    const createCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_block')
    expect(createCalls).toHaveLength(1)
  })
})

// =========================================================================
// Whitespace click saves edits when editor is DOM-unfocused
// =========================================================================

describe('whitespace click saves edits when DOM-unfocused', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  it('calls handleFlush (edit) instead of discarding when editor is mounted but DOM-unfocused', async () => {
    const tree = [makeBlock({ id: 'A', content: 'original' })]
    pageStore.setState({ blocks: tree, loading: false })
    // Editor mounted on block A with pending edits
    mockActiveBlockId = 'A'
    mockUnmountReturn = 'edited content'
    useBlockStore.setState({ focusedBlockId: 'A', selectedBlockIds: [] })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    // The .block-tree div is the container with the onPointerDown handler.
    // ProseMirror is NOT in document.activeElement (DOM-unfocused).
    const container = document.querySelector('.block-tree') as HTMLElement
    fireEvent.pointerDown(container)

    // unmount should have been called (by handleFlush internally)
    expect(mockUnmount).toHaveBeenCalled()

    // edit_block should be called with the content from unmount, proving content was saved
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
        blockId: 'A',
        toText: 'edited content',
        baseText: null,
      })
    })

    // Focus should be cleared
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
  })
})

// =========================================================================
// Unfocused-Escape saves edits instead of discarding
// =========================================================================

describe('unfocused Escape saves edits', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  it('saves content via handleFlush when Escape is pressed with editor DOM-unfocused', async () => {
    const tree = [makeBlock({ id: 'A', content: 'original' })]
    pageStore.setState({ blocks: tree, loading: false })
    // Editor mounted on block A with pending edits
    mockActiveBlockId = 'A'
    mockUnmountReturn = 'unsaved edits'
    useBlockStore.setState({ focusedBlockId: 'A', selectedBlockIds: [] })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    // Press Escape at the document level (ProseMirror is NOT focused)
    fireEvent.keyDown(document, { key: 'Escape' })

    // unmount should have been called (by handleFlush internally)
    expect(mockUnmount).toHaveBeenCalled()

    // edit_block should be called, proving content was persisted
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
        blockId: 'A',
        toText: 'unsaved edits',
        baseText: null,
      })
    })

    // Focus should be cleared
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
  })
})

// =========================================================================
// Zoom clears focus on block outside visible subtree
// =========================================================================

describe('zoom clears focus on invisible block', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  it('clears focus when zoomed block does not contain the focused block', async () => {
    const user = userEvent.setup()
    // Tree: A (with child B) and C (sibling at depth 0)
    const tree = [
      makeBlock({ id: 'A', content: 'Parent A' }),
      makeBlock({ id: 'B', parent_id: 'A', depth: 1, content: 'Child B' }),
      makeBlock({ id: 'C', content: 'Sibling C' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    // Focus on C (which is NOT a descendant of A)
    mockActiveBlockId = 'C'
    mockUnmountReturn = 'pending C edits'
    useBlockStore.setState({ focusedBlockId: 'C', selectedBlockIds: [] })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    // Zoom into A — C is outside A's subtree
    await user.click(screen.getByTestId('zoom-in-A'))

    // Focus should be cleared because C is not a descendant of A
    await waitFor(() => {
      expect(useBlockStore.getState().focusedBlockId).toBeNull()
    })

    // Content should have been saved (handleFlush called)
    expect(mockUnmount).toHaveBeenCalled()
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
        blockId: 'C',
        toText: 'pending C edits',
        baseText: null,
      })
    })
  })

  it('does NOT clear focus when focused block is inside the zoomed subtree', async () => {
    const user = userEvent.setup()
    // Tree: A (with child B)
    const tree = [
      makeBlock({ id: 'A', content: 'Parent A' }),
      makeBlock({ id: 'B', parent_id: 'A', depth: 1, content: 'Child B' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    // Focus on B (which IS a descendant of A)
    useBlockStore.setState({ focusedBlockId: 'B', selectedBlockIds: [] })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    // Zoom into A — B is inside A's subtree
    await user.click(screen.getByTestId('zoom-in-A'))

    // Focus should remain on B
    await waitFor(() => {
      expect(useBlockStore.getState().focusedBlockId).toBe('B')
    })
  })
})

// Page-subtree truncation notice. The backend caps a page at
// PAGE_SUBTREE_MAX_BLOCKS and (before this) dropped the excess silently.
// `load()` records the true total in `truncatedTotal` (null when not
// truncated); BlockTree renders a non-blocking notice keyed off it.
describe('#1258: page truncation notice', () => {
  it('shows a non-blocking notice when the page was truncated', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block A' })]
    // truncatedTotal != null => the backend reported the page hit the cap;
    // `blocks` is the capped (displayed) set, `truncatedTotal` the true total.
    pageStore.setState({ blocks: tree, loading: false, truncatedTotal: 12_345 })

    renderBlockTree()

    const notice = await screen.findByTestId('page-truncated-notice')
    expect(notice).toBeInTheDocument()
    // Live-region role so the partial-display state is announced.
    expect(notice).toHaveRole('status')
    expect(notice).toHaveTextContent(
      t('blockTree.truncatedNotice', { shown: tree.length, total: 12_345 }),
    )
  })

  it('does not show the notice when the page was fully loaded', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block A' })]
    pageStore.setState({ blocks: tree, loading: false, truncatedTotal: null })

    renderBlockTree()

    await screen.findByTestId('sortable-block-A')
    expect(screen.queryByTestId('page-truncated-notice')).not.toBeInTheDocument()
  })

  it('has no a11y violations with the notice present', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Block A' })]
    pageStore.setState({ blocks: tree, loading: false, truncatedTotal: 12_345 })

    const { container } = renderBlockTree()
    await screen.findByTestId('page-truncated-notice')

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})

describe('#2943: DnD screen-reader announcements resolve block text, not ULIDs', () => {
  it('wires an `accessibility` prop with announcements + screenReaderInstructions onto DndContext', async () => {
    const tree = [makeBlock({ id: 'BLK_ULID_LOOKING_01J8', content: 'Buy milk' })]
    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()
    await screen.findByTestId('sortable-block-BLK_ULID_LOOKING_01J8')

    expect(capturedDndAccessibility).toBeDefined()
    expect(capturedDndAccessibility?.screenReaderInstructions.draggable).toBe(
      t('dnd.screenReaderInstructions'),
    )
  })

  it("onDragStart announces the dragged block's text, not its id", async () => {
    const tree = [makeBlock({ id: 'BLK_ULID_LOOKING_01J8', content: 'Buy milk' })]
    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()
    await screen.findByTestId('sortable-block-BLK_ULID_LOOKING_01J8')

    const message = capturedDndAccessibility?.announcements.onDragStart({
      active: { id: 'BLK_ULID_LOOKING_01J8' },
    })
    expect(message).toBe(t('dnd.pickedUp', { block: 'Buy milk' }))
    expect(message).not.toContain('BLK_ULID_LOOKING_01J8')
  })

  it('onDragOver announces both the dragged and over block text', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'Buy milk' }),
      makeBlock({ id: 'B', content: 'Walk the dog' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    const message = capturedDndAccessibility?.announcements.onDragOver({
      active: { id: 'A' },
      over: { id: 'B' },
    })
    expect(message).toBe(t('dnd.movedOver', { block: 'Buy milk', target: 'Walk the dog' }))
  })

  it('names a block as it reads on screen, and says nothing over its own place', async () => {
    const A = 'A'
    useResolveStore.getState().set('01ARZ3NDEKTSV4RRFFQ69G5FAV', 'Porto', false)
    const tree = [
      makeBlock({ id: A, content: '- [ ] **Ask** [[01ARZ3NDEKTSV4RRFFQ69G5FAV]]' }),
      makeBlock({ id: 'B', content: 'Walk the dog' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })
    renderBlockTree()
    await screen.findByTestId('sortable-block-A')
    const say = capturedDndAccessibility?.announcements
    const message = say?.onDragOver({ active: { id: A }, over: { id: 'B' } })
    expect(message).toBe(t('dnd.movedOver', { block: 'Ask Porto', target: 'Walk the dog' }))
    expect(say?.onDragOver({ active: { id: A }, over: { id: A } })).toBeUndefined()
  })

  it('onDragOver falls back to the "no target" announcement when over is null', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Buy milk' })]
    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    const message = capturedDndAccessibility?.announcements.onDragOver({
      active: { id: 'A' },
      over: null,
    })
    expect(message).toBe(t('dnd.movedOutside', { block: 'Buy milk' }))
  })

  it('onDragEnd announces the drop target text', async () => {
    const tree = [
      makeBlock({ id: 'A', content: 'Buy milk' }),
      makeBlock({ id: 'B', content: 'Walk the dog' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    const message = capturedDndAccessibility?.announcements.onDragEnd({
      active: { id: 'A' },
      over: { id: 'B' },
    })
    expect(message).toBe(t('dnd.dropped', { block: 'Buy milk', target: 'Walk the dog' }))
  })

  it('onDragCancel announces the dragged block text', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Buy milk' })]
    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    const message = capturedDndAccessibility?.announcements.onDragCancel({ active: { id: 'A' } })
    expect(message).toBe(t('dnd.cancelled', { block: 'Buy milk' }))
  })

  it('falls back to a generic "block" label — never the raw id — when content is empty', async () => {
    const tree = [makeBlock({ id: 'BLK_EMPTY_01J9', content: '' })]
    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()
    await screen.findByTestId('sortable-block-BLK_EMPTY_01J9')

    const message = capturedDndAccessibility?.announcements.onDragStart({
      active: { id: 'BLK_EMPTY_01J9' },
    })
    expect(message).toBe(t('dnd.pickedUp', { block: t('dnd.genericBlock') }))
    expect(message).not.toContain('BLK_EMPTY_01J9')
  })

  it('falls back to the generic "block" label for an unresolvable id (e.g. the drop sentinel)', async () => {
    const tree = [makeBlock({ id: 'A', content: 'Buy milk' })]
    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()
    await screen.findByTestId('sortable-block-A')

    const message = capturedDndAccessibility?.announcements.onDragEnd({
      active: { id: 'A' },
      over: { id: '__sentinel__' },
    })
    expect(message).toBe(t('dnd.dropped', { block: 'Buy milk', target: t('dnd.genericBlock') }))
  })
})

// =========================================================================
// Arrow-key navigation must stay inside the zoomed subtree
// =========================================================================
//
// `useBlockActionOrchestration`'s document-order neighbour lookups
// (`handleFocusPrev`/`handleFocusNext`) previously received the page-wide
// `collapsedVisible` list instead of the zoom-scoped `zoomedVisible` that
// `useBlockDnD` and the keyboard range-select `visibleIds`
// already use. Stepping off either end of the zoomed subtree therefore
// landed focus (and mounted the roving editor) on a row `BlockListRenderer`
// never renders: the zoom root itself on ArrowUp from the first zoomed
// child, or the zoom root's next page-level sibling on ArrowDown from the
// last one.
//
// These tests drive the REAL `useBlockActionOrchestration` (only
// `use-block-keyboard` is mocked, purely to capture the handlers BlockTree
// wires to it) and the REAL `useBlockZoom`, via the same zoom-in button the
// production UI exposes — see the `BlockTree zoom-in` suite above.
describe('BlockTree zoom × keyboard focus navigation (#3251)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  // No axe assertion in this suite: SortableBlock is stubbed to a
  // plain <div>/<button> shell (see the mock above), so an audit here would
  // only ever check that shell, not real row markup. Row a11y is covered by
  // the dedicated a11y suites (BlockTree.a11y.test.tsx).

  it('ArrowUp at the first zoomed row does not focus the (unrendered) zoom root', async () => {
    const user = userEvent.setup()
    const tree = [
      makeBlock({ id: 'Z', content: 'Zoom root Z' }),
      makeBlock({ id: 'C1', parent_id: 'Z', depth: 1, content: 'Child C1' }),
      makeBlock({ id: 'C2', parent_id: 'Z', depth: 1, content: 'Child C2' }),
      makeBlock({ id: 'C3', parent_id: 'Z', depth: 1, content: 'Child C3' }),
      // A page-level sibling of Z — outside the zoom scope either way, but
      // needed so `collapsedVisible` (the un-zoomed list) actually differs
      // from `zoomedVisible` (otherwise this test would pass vacuously).
      makeBlock({ id: 'S', content: 'Sibling S' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('zoom-in-Z')).toBeInTheDocument()
    })

    // Zoom into Z: only C1/C2/C3 render; Z and S do not.
    await user.click(screen.getByTestId('zoom-in-Z'))
    await waitFor(() => {
      expect(screen.queryByTestId('sortable-block-Z')).not.toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-C1')).toBeInTheDocument()
      expect(screen.queryByTestId('sortable-block-S')).not.toBeInTheDocument()
    })

    // Focus the FIRST rendered (zoomed) row, then press ArrowUp.
    act(() => {
      useBlockStore.setState({ focusedBlockId: 'C1' })
    })

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.onFocusPrev).toBeDefined()
    })

    act(() => {
      capturedBlockKeyboardOpts?.onFocusPrev?.()
    })

    // Pre-fix: `handleFocusPrev` indexed the un-zoomed list [Z, C1, C2, C3,
    // S], found C1 at index 1, and focused `collapsedVisible[0]` — the
    // zoom root Z, a row BlockListRenderer never mounts. Post-fix, C1 is
    // index 0 of the zoomed list and the boundary guard (`idx > 0`) no-ops.
    expect(useBlockStore.getState().focusedBlockId).toBe('C1')
  })

  it('ArrowDown at the last zoomed row does not focus the zoom root’s next sibling', async () => {
    const user = userEvent.setup()
    const tree = [
      makeBlock({ id: 'Z', content: 'Zoom root Z' }),
      makeBlock({ id: 'C1', parent_id: 'Z', depth: 1, content: 'Child C1' }),
      makeBlock({ id: 'C2', parent_id: 'Z', depth: 1, content: 'Child C2' }),
      makeBlock({ id: 'C3', parent_id: 'Z', depth: 1, content: 'Child C3' }),
      makeBlock({ id: 'S', content: 'Sibling S' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('zoom-in-Z')).toBeInTheDocument()
    })

    await user.click(screen.getByTestId('zoom-in-Z'))
    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-C3')).toBeInTheDocument()
      expect(screen.queryByTestId('sortable-block-S')).not.toBeInTheDocument()
    })

    // Focus the LAST rendered (zoomed) row, then press ArrowDown.
    act(() => {
      useBlockStore.setState({ focusedBlockId: 'C3' })
    })

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.onFocusNext).toBeDefined()
    })

    act(() => {
      capturedBlockKeyboardOpts?.onFocusNext?.()
    })

    // Pre-fix: `handleFocusNext` indexed the un-zoomed list [Z, C1, C2, C3,
    // S], found C3 at index 3 (< length - 1 = 4), and focused
    // `collapsedVisible[4]` — sibling S, a row outside the zoomed subtree
    // that is never rendered while zoomed. Post-fix, C3 is the last index
    // of the zoomed list and the boundary guard no-ops.
    expect(useBlockStore.getState().focusedBlockId).toBe('C3')
  })

  // `handleDeleteBlock`'s last-block guard and post-delete
  // refocus share the SAME `collapsedVisible` binding as the arrow-key
  // handlers above, but were not independently asserted. Cover the delete
  // path too, since a future refactor could regress it without tripping
  // the arrow-key tests.
  it('deleting the first zoomed row moves focus to the next zoomed row, not the (unrendered) zoom root', async () => {
    const user = userEvent.setup()
    const tree = [
      makeBlock({ id: 'Z', content: 'Zoom root Z' }),
      makeBlock({ id: 'C1', parent_id: 'Z', depth: 1, content: 'Child C1' }),
      makeBlock({ id: 'C2', parent_id: 'Z', depth: 1, content: 'Child C2' }),
      makeBlock({ id: 'C3', parent_id: 'Z', depth: 1, content: 'Child C3' }),
      makeBlock({ id: 'S', content: 'Sibling S' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('zoom-in-Z')).toBeInTheDocument()
    })

    await user.click(screen.getByTestId('zoom-in-Z'))
    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-C1')).toBeInTheDocument()
    })

    act(() => {
      useBlockStore.setState({ focusedBlockId: 'C1' })
    })

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.onDeleteBlock).toBeDefined()
    })

    act(() => {
      capturedBlockKeyboardOpts?.onDeleteBlock?.()
    })

    // Pre-fix: `collapsedVisible` was the un-zoomed [Z, C1, C2, C3, S]; C1
    // sat at idx 1 (> 0), so the `idx > 0` branch focused
    // `collapsedVisible[0]` — the zoom root Z, a row `BlockListRenderer`
    // never mounts (empirically this leaves `focusedBlockId` stranded at
    // `null` once the store's post-delete reload settles, since Z is never
    // reprojected into a rendered row either). Post-fix, C1 is idx 0 of the
    // zoomed list, so the `else` branch focuses the NEXT zoomed row, C2.
    await waitFor(() => {
      expect(useBlockStore.getState().focusedBlockId).toBe('C2')
    })
    expect(mockedInvoke).toHaveBeenCalledWith('delete_block', { blockId: 'C1' })
  })

  // `handleMergeWithPrev`'s merge-target lookup shares the
  // same binding. Cover the merge boundary guard: Backspace at the start of
  // the first zoomed row must no-op, not merge into the unrendered zoom root.
  it('Backspace-merge at the first zoomed row does not merge into the (unrendered) zoom root', async () => {
    const user = userEvent.setup()
    const tree = [
      makeBlock({ id: 'Z', content: 'Zoom root Z' }),
      makeBlock({ id: 'C1', parent_id: 'Z', depth: 1, content: 'Child C1' }),
      makeBlock({ id: 'C2', parent_id: 'Z', depth: 1, content: 'Child C2' }),
      makeBlock({ id: 'C3', parent_id: 'Z', depth: 1, content: 'Child C3' }),
      makeBlock({ id: 'S', content: 'Sibling S' }),
    ]
    pageStore.setState({ blocks: tree, loading: false })

    stubBlockTree()

    renderBlockTree()

    await waitFor(() => {
      expect(screen.getByTestId('zoom-in-Z')).toBeInTheDocument()
    })

    await user.click(screen.getByTestId('zoom-in-Z'))
    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-C1')).toBeInTheDocument()
    })

    act(() => {
      useBlockStore.setState({ focusedBlockId: 'C1' })
    })

    await waitFor(() => {
      expect(capturedBlockKeyboardOpts?.['onMergeWithPrev']).toBeDefined()
    })

    act(() => {
      ;(capturedBlockKeyboardOpts?.['onMergeWithPrev'] as () => void)?.()
    })

    // Pre-fix: `collapsedVisible` was the un-zoomed [Z, C1, C2, C3, S]; C1
    // sat at idx 1 (> 0), so the merge target resolved to
    // `collapsedVisible[0]` — the zoom root Z — and C1's text was appended
    // to Z's content and C1 removed, though Z has no rendered row. Post-fix,
    // C1 is idx 0 of the zoomed list, so the `idx <= 0` guard no-ops the
    // merge entirely: no edit, no delete, focus unchanged.
    await waitFor(() => {
      expect(useBlockStore.getState().focusedBlockId).toBe('C1')
    })
    expect(mockedInvoke).not.toHaveBeenCalledWith('edit_block', expect.anything())
    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', expect.anything())
  })
})

// =========================================================================
// The zoomed selection is what batch actions act on
// =========================================================================
//
// The structural half of this issue is the `ZoomedIds` brand (see
// `use-block-zoom.ts`), which makes "hand a command path the un-zoomed page
// list" a compile error. This suite is the behavioural half: it drives the
// WHOLE chain a user drives — real `useBlockZoom`, real Ctrl+A through
// `useBlockTreeKeyboardShortcuts`, real batch toolbar, real
// `useBlockMultiSelect` — and pins the IPC payload that finally leaves the
// app. Nothing here seeds `selectedBlockIds`: the selection under assertion
// is the one the shortcut actually produced.
//
// Both batch arms are covered. They consume the same selection, but delete
// and set-TODO are separate handlers (`handleBatchDelete` /
// `handleBatchSetTodo`) with separate IPCs, and only delete is behind a
// confirmation dialog — a scope leak into the un-dialogued one is the worse
// of the two, so neither arm is left untested.
describe('BlockTree zoom × Ctrl+A × batch actions (#3344)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    stubBlockTree()
  })

  /**
   * Z holds C1/C2; S and its child S1 sit outside the zoom. S1 matters: it
   * makes the page list strictly larger than the zoom projection at BOTH
   * depths, so a leak cannot hide behind "the page happens to equal the
   * subtree".
   */
  function zoomFixture() {
    return [
      makeBlock({ id: 'Z', content: 'Zoom root Z', depth: 0, position: 0 }),
      makeBlock({ id: 'C1', parent_id: 'Z', depth: 1, position: 0, content: 'Child C1' }),
      makeBlock({ id: 'C2', parent_id: 'Z', depth: 1, position: 1, content: 'Child C2' }),
      makeBlock({ id: 'S', content: 'Sibling S', depth: 0, position: 1 }),
      makeBlock({ id: 'S1', parent_id: 'S', depth: 1, position: 0, content: 'Sibling child S1' }),
    ]
  }

  /** Zoom into Z via the production affordance and wait for the pane to settle. */
  async function zoomIntoZ(user: ReturnType<typeof userEvent.setup>) {
    pageStore.setState({ blocks: zoomFixture(), loading: false })
    renderBlockTree()

    await user.click(await screen.findByTestId('zoom-in-Z'))
    await waitFor(() => {
      expect(screen.getByTestId('sortable-block-C1')).toBeInTheDocument()
      expect(screen.getByTestId('sortable-block-C2')).toBeInTheDocument()
    })
    // The rows outside the zoom are genuinely unrendered — otherwise the
    // assertions below would hold for a reason other than scoping.
    expect(screen.queryByTestId('sortable-block-Z')).not.toBeInTheDocument()
    expect(screen.queryByTestId('sortable-block-S')).not.toBeInTheDocument()
    expect(screen.queryByTestId('sortable-block-S1')).not.toBeInTheDocument()
  }

  it.each(['ticked', 'being written'])(
    'the key zooms into a line and not into a heading whose section is beside it: %s',
    async (how) => {
      const line = makeBlock({ id: 'S1', position: 1, content: 'In the section' })
      pageStore.setState({
        blocks: [makeBlock({ id: 'H', content: '## Plan' }), line],
        loading: false,
      })
      renderBlockTree()
      await screen.findByTestId('sortable-block-H')
      const zoom = async (id: string) => {
        mockActiveBlockId = how === 'ticked' ? null : id
        act(() => {
          const { setSelected, setFocused } = useBlockStore.getState()
          if (how === 'ticked') setSelected([id])
          else setFocused(id)
        })
        await act(async () => void fireEvent.keyDown(document.body, { key: '.', altKey: true }))
      }
      mockUnmount.mockClear()
      await zoom('H')
      expect(screen.getByTestId('sortable-block-S1')).toBeInTheDocument()
      // The editor stays in the heading being written.
      expect(mockUnmount).not.toHaveBeenCalled()
      await zoom('S1')
      expect(screen.queryByTestId('sortable-block-H')).not.toBeInTheDocument()
    },
  )

  it('Ctrl+A then batch delete removes only the zoomed blocks', async () => {
    const user = userEvent.setup()
    await zoomIntoZ(user)

    fireEvent.keyDown(document, { key: 'a', ctrlKey: true })

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Delete/i })).toBeInTheDocument()
    })
    await user.click(screen.getByRole('button', { name: /Delete/i }))
    await user.click(await screen.findByRole('button', { name: 'Move to Trash' }))

    await waitFor(() => {
      expect(
        mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'delete_blocks_by_ids'),
      ).toHaveLength(1)
    })

    // Pre-#3252 the shortcut selected the whole page, so this payload carried
    // Z, S and S1 — three rows the zoomed pane never rendered, one of them the
    // zoom root itself (whose delete cascades over C1/C2 too).
    expect(mockedInvoke).toHaveBeenCalledWith('delete_blocks_by_ids', { blockIds: ['C1', 'C2'] })
  })

  it('Ctrl+A then batch set-TODO marks only the zoomed blocks', async () => {
    const user = userEvent.setup()
    await zoomIntoZ(user)

    fireEvent.keyDown(document, { key: 'a', ctrlKey: true })

    // No confirmation dialog on this arm: the IPC fires on the first click.
    await user.click(await screen.findByRole('button', { name: 'State' }))
    await user.click(screen.getByRole('button', { name: 'TODO' }))

    await waitFor(() => {
      expect(
        mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'set_todo_state_batch'),
      ).toHaveLength(1)
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state_batch', {
      blockIds: ['C1', 'C2'],
      state: 'TODO',
    })
  })

  it('the same page, NOT zoomed, batch deletes every row — the scoping is the zoom', async () => {
    const user = userEvent.setup()
    pageStore.setState({ blocks: zoomFixture(), loading: false })
    renderBlockTree()
    await screen.findByTestId('sortable-block-Z')

    fireEvent.keyDown(document, { key: 'a', ctrlKey: true })

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Delete/i })).toBeInTheDocument()
    })
    await user.click(screen.getByRole('button', { name: /Delete/i }))
    await user.click(await screen.findByRole('button', { name: 'Move to Trash' }))

    await waitFor(() => {
      expect(
        mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'delete_blocks_by_ids'),
      ).toHaveLength(1)
    })

    // The control arm. Ctrl+A at the page root is DOCUMENTED to take the whole
    // page, so a fix that simply narrowed select-all everywhere would pass the
    // two tests above while silently breaking this. Together the three pin the
    // real contract: the selection tracks the ACTIVE projection, whatever it is.
    // The delete sends its roots, which take their children with them.
    expect(mockedInvoke).toHaveBeenCalledWith('delete_blocks_by_ids', { blockIds: ['Z', 'S'] })
  })

  // The branch where `selectAllIds` diverges MOST from what is
  // rendered. At the page root Ctrl+A is page-wide, so it includes rows the
  // collapse filter kept out of the mounted tree entirely. That divergence is
  // why the brand needed a discriminant kind rather than one "derived here"
  // bit: the same list would be flatly wrong for Shift+Arrow extend, whose
  // contract is the rendered rows. Intentional semantics with no test are the
  // ones that get "simplified" away later, so pin it.
  it('Ctrl+A at the page root includes collapse-hidden rows', async () => {
    const user = userEvent.setup()
    pageStore.setState({ blocks: zoomFixture(), loading: false })
    renderBlockTree()
    await screen.findByTestId('sortable-block-S')

    // Collapse S through the production affordance; S1 leaves the mounted tree.
    await user.click(screen.getByTestId('toggle-S'))
    await waitFor(() => {
      expect(screen.queryByTestId('sortable-block-S1')).not.toBeInTheDocument()
    })
    expect(screen.getByTestId('sortable-block-S')).toHaveAttribute('data-is-collapsed', 'true')

    fireEvent.keyDown(document, { key: 'a', ctrlKey: true })

    await user.click(await screen.findByRole('button', { name: 'State' }))
    // Set TODO sends every selected id; a delete sends only the roots, S without S1.
    await user.click(screen.getByRole('button', { name: 'TODO' }))

    await waitFor(() => {
      expect(
        mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'set_todo_state_batch'),
      ).toHaveLength(1)
    })

    // S1 is in the payload despite never having been rendered — narrowing
    // page-root select-all to the rendered list would drop it here.
    expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state_batch', {
      blockIds: ['Z', 'C1', 'C2', 'S', 'S1'],
      state: 'TODO',
    })
  })
})

// An unlocked embed roves THIS tree's single editor onto a
// block that lives on another page (invariant 4: there is no second editor to
// give it). Every callback BlockTree wires into `useBlockKeyboard` acts through
// THIS page's store, so Enter would split, Backspace merge and Tab indent
// against a store that does not hold the block: the optimistic write no-ops
// while the IPC lands, and `createBelow` puts the new sibling on the wrong
// page. Handing `useBlockKeyboard` a null editor detaches every one of those
// listeners — which is exactly the phase-2 contract, text edits inside an
// embed and restructuring only on the source page.
describe('BlockTree structural chords are confined to owned blocks (#4550)', () => {
  beforeEach(() => {
    useMockEditor = true
  })
  afterEach(() => {
    useMockEditor = false
    releaseActiveEmbed('TEST_EMBED')
  })

  /**
   * Model the production condition, which is BOTH halves: an embed is hosting
   * the roving row AND the focused block belongs to another page's store.
   * `storeOwnsBlock` alone would also be false for a focused id this store has
   * simply not loaded yet — an ordinary state during an async page load, where
   * disarming the page's own chords would be a bug of its own.
   */
  function focusForeignBlockInAnEmbed(blockId: string) {
    act(() => {
      setActiveEmbed('TEST_EMBED')
      useBlockStore.setState({ focusedBlockId: blockId })
    })
  }

  it('keeps the keymap ATTACHED but inert while the focused block is not this page’s', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'B1', content: 'mine' })], loading: false })
    renderBlockTree()

    // Owned: the chords are live. Without this half the assertion below could
    // pass because the callbacks were inert in every case.
    act(() => {
      useBlockStore.setState({ focusedBlockId: 'B1' })
    })
    await waitFor(() => {
      expect(capturedBlockKeyboardEditor).not.toBeNull()
    })
    expect(capturedBlockKeyboardOpts).not.toBe(INERT_SENTINEL)

    // Focus inside an unlocked embed: the id is real, it is just not on this
    // page. The editor must STAY attached — handing `null` here was the bug.
    // Without the keymap, ProseMirror handles Enter itself and inserts a
    // paragraph, which `runUnmountFlush`'s `shouldSplitOnBlur` then turns into
    // a real split of the SOURCE block. Attached-and-inert swallows the chord,
    // which is what the embed header's "text edits only" promises.
    focusForeignBlockInAnEmbed('EMBEDDED')
    await waitFor(() => {
      expect(capturedBlockKeyboardOpts).toBe(INERT_SENTINEL)
    })
    expect(capturedBlockKeyboardEditor).not.toBeNull()
  })

  it('drops a slash command aimed at a block this page does not own, and says why', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'B1', content: 'mine' })], loading: false })
    renderBlockTree({ autoCreateFirstBlock: false })

    // Owned: the command runs. Without this half the assertion below could
    // pass because `/link` never worked in this harness at all.
    act(() => {
      useBlockStore.setState({ focusedBlockId: 'B1' })
    })
    await waitFor(() => {
      expect(capturedOnSlashCommand).toBeDefined()
    })
    await act(async () => {
      capturedOnSlashCommand?.({ id: 'link', label: 'LINK — Insert page link' })
    })
    expect(mockInsertContent).toHaveBeenCalledTimes(1)

    // Focused inside an unlocked embed. Every slash command writes through
    // THIS page's store, so on a foreign block the IPC would commit while the
    // optimistic update no-ops — a write with no UI trace until a reload — and
    // `notifyUndo(rootParentId)` would file the undo entry under this page.
    mockInsertContent.mockClear()
    focusForeignBlockInAnEmbed('EMBEDDED')
    await act(async () => {
      capturedOnSlashCommand?.({ id: 'link', label: 'LINK — Insert page link' })
    })
    expect(mockInsertContent).not.toHaveBeenCalled()
    expect(toast.info).toHaveBeenCalledWith('Text edits only — open the source to restructure')
  })
})

describe('a row deleted on its own', () => {
  beforeEach(() => {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'A' }),
        makeBlock({ id: 'A_CHILD', parent_id: 'A', depth: 1 }),
        makeBlock({ id: 'B' }),
      ],
      loading: false,
    })
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: ['A', 'A_CHILD', 'B', 'ON_ANOTHER_DAY'],
    })
  })

  it('leaves the selection, its children with it', async () => {
    renderBlockTree()
    await waitFor(() => expect(capturedBlockActions?.onDelete).toBeDefined())
    await act(async () => capturedBlockActions?.onDelete?.('A'))
    expect(useBlockStore.getState().selectedBlockIds).toEqual(['B', 'ON_ANOTHER_DAY'])
  })

  it('stays selected, the cursor where it was, when the delete is refused', async () => {
    useBlockStore.setState({ selectionFocusId: 'A' })
    stubBlockTree({ delete_block: () => Promise.reject(new Error('locked')) })
    renderBlockTree()
    await waitFor(() => expect(capturedBlockActions?.onDelete).toBeDefined())
    await act(async () => capturedBlockActions?.onDelete?.('A'))
    expect(useBlockStore.getState().selectedBlockIds).toEqual([
      'A',
      'A_CHILD',
      'B',
      'ON_ANOTHER_DAY',
    ])
    expect(useBlockStore.getState().selectionFocusId).toBe('A')
  })

  it('leaves the selection on the page the tree shows now', async () => {
    const view = renderBlockTree()
    const nextPage = createPageBlockStore('PAGE_2')
    nextPage.setState({ blocks: [makeBlock({ id: 'N' }), makeBlock({ id: 'O' })], loading: false })
    view.rerender(
      <PageBlockContext.Provider value={nextPage}>
        <BlockTree />
      </PageBlockContext.Provider>,
    )
    act(() => useBlockStore.setState({ selectedBlockIds: ['N', 'O'] }))
    await act(async () => capturedBlockActions?.onDelete?.('N'))
    expect(useBlockStore.getState().selectedBlockIds).toEqual(['O'])
  })
})

describe('an emoji put in a block from its menu', () => {
  const POINT: TextPoint = { textOffset: 2, bias: 'after' }
  const written: unknown[] = []

  beforeEach(() => {
    written.length = 0
    stubBlockTree({
      edit_block: (args) => {
        written.push([args['blockId'], args['toText']])
        return echoEditBlock(args)
      },
    })
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'b1', content: 'hello' }),
        makeBlock({ id: 'b2', content: 'x' }),
        makeBlock({ id: 'EMPTY', content: null }),
      ],
      loading: false,
    })
    useBlockStore.setState({ focusedBlockId: 'b2' })
    mockActiveBlockId = 'b2'
    mockOriginalMarkdown = 'x'
    mockStoredMarkdown = 'x'
    mockUnmountReturn = 'x typed'
  })

  async function insertInto(blockId: string, at?: TextPoint) {
    const view = renderBlockTree()
    await waitFor(() => expect(capturedBlockActions?.onInsertEmoji).toBeDefined())
    mockMount.mockClear()
    await act(async () => capturedBlockActions?.onInsertEmoji?.(blockId, at))
    return view
  }

  it.each([
    ['at the clicked place', 'b1', POINT, 'hello', POINT],
    ['at the end without one', 'b1', undefined, 'hello', 'end'],
    ['in a block with no text', 'EMPTY', undefined, '', 'end'],
  ] as const)(
    'opens the block %s, and the picker',
    async (_name, id, at, text, cursorPlacement) => {
      await insertInto(id, at)
      expect(mockMount.mock.calls).toEqual([[id, text, { cursorPlacement }]])
      expect(useBlockStore.getState().focusedBlockId).toBe(id)
      expect(
        await screen.findByRole('dialog', { name: t('emojiPicker.title') }),
      ).toBeInTheDocument()
    },
  )

  it('saves what was typed in the block it leaves', async () => {
    await insertInto('b1')
    expect(written).toEqual([['b2', 'x typed']])
  })

  it('leaves the caret of the block being edited alone', async () => {
    await insertInto('b2', POINT)
    expect(mockUnmount).not.toHaveBeenCalled()
    expect(mockMount).not.toHaveBeenCalled()
    expect(await screen.findByRole('dialog', { name: t('emojiPicker.title') })).toBeInTheDocument()
  })

  it('reads the block of the page the tree shows now', async () => {
    const view = await insertInto('b2')
    const nextPage = createPageBlockStore('PAGE_2')
    nextPage.setState({ blocks: [makeBlock({ id: 'n1', content: 'next' })], loading: false })
    view.rerender(
      <PageBlockContext.Provider value={nextPage}>
        <BlockTree />
      </PageBlockContext.Provider>,
    )
    mockMount.mockClear()
    await act(async () => capturedBlockActions?.onInsertEmoji?.('n1'))
    expect(mockMount.mock.calls).toEqual([['n1', 'next', { cursorPlacement: 'end' }]])
  })
})

describe('a page left with a block open', () => {
  const written: unknown[] = []

  beforeEach(() => {
    written.length = 0
    stubBlockTree({
      edit_block: (args) => {
        written.push([args['blockId'], args['toText']])
        return echoEditBlock(args)
      },
      save_draft: () => null,
    })
    pageStore.setState({ blocks: [makeBlock({ id: 'b1', content: 'hello' })], loading: false })
    mockOriginalMarkdown = 'hello'
    mockStoredMarkdown = 'hello'
    mockUnmountReturn = 'hello world'
  })

  it.each([
    ['saves what was typed', 'b1', 'b1', [['b1', 'hello world']]],
    ['writes nothing over a block already left', 'b1', null, []],
    ['leaves a block of another page to its own save', 'FOREIGN', 'FOREIGN', []],
    ['has nothing to save without an editor on a block', null, null, []],
  ])('%s', async (_name, activeBlockId, focusedBlockId, saved) => {
    const { unmount } = renderBlockTree()
    await act(async () => {
      mockActiveBlockId = activeBlockId
      useBlockStore.setState({ focusedBlockId })
    })
    mockUnmount.mockClear()
    await act(async () => unmount())
    expect(written).toEqual(saved)
    expect(mockUnmount).toHaveBeenCalledTimes(saved.length)
  })

  it('sends again the text of a block that could not be saved', async () => {
    const { unmount } = renderBlockTree()
    await act(() => markUnsaved('b1', 'not saved yet', 'hello'))
    onTestFinished(() => dropDraft('b1'))
    await act(async () => unmount())
    expect(written).toEqual([['b1', 'not saved yet']])
  })
})

describe('the bar of several selected blocks', () => {
  beforeEach(() => {
    pageStore.setState({
      blocks: [makeBlock({ id: 'A' }), makeBlock({ id: 'B' })],
      loading: false,
    })
    useBlockStore.setState({ selectedBlockIds: ['A', 'B'] })
  })

  it('moves the selected blocks to a page', async () => {
    renderBlockTree()
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: t('contextMenu.moveToPage') }))
    expect(await screen.findByRole('dialog', { name: t('moveToPage.title') })).toBeInTheDocument()
  })

  it('moves the other days’ blocks when the first day’s move is refused, and keeps that day’s selected', async () => {
    const nextDay = createPageBlockStore('PAGE_2')
    nextDay.setState({ blocks: [makeBlock({ id: 'N' })], loading: false })
    useBlockStore.setState({ selectedBlockIds: ['A', 'B', 'N'] })
    const space = useSpaceStore.getState().currentSpaceId as string
    useRecentPagesStore.setState({
      recentPagesBySpace: { [space]: [{ pageId: 'TARGET', title: 'Target' }] },
    })
    onTestFinished(() => void useRecentPagesStore.setState({ recentPagesBySpace: {} }))
    const asked: unknown[] = []
    stubBlockTree({
      list_spaces: () => useSpaceStore.getState().availableSpaces,
      move_blocks_batch: (args) => {
        const ids = args['blockIds'] as string[]
        asked.push(ids)
        if (ids.includes('A')) throw new Error('locked')
        return { moves: [], op_refs: [] }
      },
    })
    render(
      <>
        <PageBlockContext.Provider value={pageStore}>
          <BlockTree />
        </PageBlockContext.Provider>
        <PageBlockContext.Provider value={nextDay}>
          <BlockTree />
        </PageBlockContext.Provider>
      </>,
    )
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: t('contextMenu.moveToPage') }))
    await user.click(await screen.findByRole('option', { name: 'Target' }))
    await waitFor(() => expect(asked).toEqual([['A', 'B'], ['N']]))
    await waitFor(() => expect(useBlockStore.getState().selectedBlockIds).toEqual(['A', 'B']))
  })
})
