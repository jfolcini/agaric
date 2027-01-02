/**
 * JournalPage / BlockTree integration tests —.
 *
 * These tests intentionally exercise the REAL `BlockTree` component
 * (specifically its `autoCreateFirstBlock` effect), which is mocked
 * Out in `JournalPage.test.tsx`. The race fixed by only
 * surfaces when both `useJournalBlockCreation.handleAddBlock` and
 * `BlockTree.autoCreateFirstBlock` are alive at the same time —
 * mocking either side hides it.
 *
 * Heavy editor / DnD dependencies (TipTap via `useRovingEditor`,
 * `@dnd-kit`, viewport observers, the SortableBlock renderer) are
 * stubbed because they have nothing to do with the auto-create race
 * and would otherwise pull in a TipTap instance per render in jsdom.
 * The `autoCreateFirstBlock` useEffect itself is untouched and runs
 * end-to-end against the mocked Tauri IPC — that is the surface under
 * test.
 *
 * This file deliberately lives next to `JournalPage.test.tsx` rather
 * than reusing it: a separate file signals "integration-level
 * regression" and avoids the `vi.unmock('@/components/editor/BlockTree')` +
 * `vi.resetModules()` mock-juggling fragility.
 */

import { invoke } from '@tauri-apps/api/core'
import type { InvokeArgs } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/core'
import { format } from 'date-fns'
import type React from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { emptyPage, makeBlock } from '@/__tests__/fixtures'
import { EnteringIntersectionObserver } from '@/__tests__/helpers/viewport-observer-mocks'

// ── BlockTree-internal mocks ────────────────────────────────────────
// These mirror `BlockTree.test.tsx` and stub the editor + DnD layers
// without touching BlockTree itself, so the `autoCreateFirstBlock`
// effect still runs end-to-end. We do NOT mock `../BlockTree`.

// BlockTree consumes the roving editor via the lazy `useLazyRovingEditor`
// facade; return a stub handle with a null host/surface (no real editor mounts).
vi.mock('@/components/editor/useLazyRovingEditor', () => ({
  scheduleIdle: () => () => {},
  useLazyRovingEditor: () => ({
    rovingEditor: {
      editor: null,
      mount: vi.fn(),
      unmount: vi.fn(() => null),
      activeBlockId: null,
    },
    editorHost: null,
    editorSurface: null,
  }),
}))

vi.mock('@/editor/use-block-keyboard', async (importActual) => ({
  ...(await importActual<typeof import('@/editor/use-block-keyboard')>()),
  useBlockKeyboard: () => {},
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

vi.mock('@/components/editor/SortableBlock', () => ({
  SortableBlock: (props: { blockId: string }) => (
    <div data-testid={`sortable-block-${props.blockId}`}>SortableBlock</div>
  ),
  INDENT_WIDTH: 24,
}))

vi.mock('@dnd-kit/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@dnd-kit/core')>()),
  DndContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DragOverlay: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  closestCenter: vi.fn(),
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

// ── JournalPage sibling-component mocks ─────────────────────────────
// These mirror the (non-BlockTree) mocks in `JournalPage.test.tsx`. We
// deliberately do NOT import that file's setup — the mock layer is
// vitest-module-scoped and we want this file's intent ("the real
// BlockTree, please") to be self-contained.

vi.mock('@/components/agenda/DuePanel', () => ({
  DuePanel: () => <div data-testid="due-panel" />,
}))

vi.mock('@/components/agenda/DonePanel', () => ({
  DonePanel: () => <div data-testid="done-panel" />,
}))

vi.mock('@/components/backlinks/LinkedReferences', () => ({
  LinkedReferences: () => <div data-testid="linked-references" />,
}))

import { JournalControls, JournalPage } from '@/components/JournalPage'
import { editorIn } from '@/editor/page-mode/__tests__/page-node-view-fixtures'
import { invalidateDomains } from '@/hooks/derived-caches'
import { __resetCalendarPageDatesForTests } from '@/hooks/useCalendarPageDates'
import { DEFAULT_JOURNAL_DATE_FORMAT } from '@/hooks/useJournalDateFormat'
import { reloadChangedPageStores } from '@/hooks/useSyncEvents'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { formatJournalTitle } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import { PREFERENCES, removePreference, writePreference } from '@/lib/preferences'
import { _resetPrefetchPageSubtreeForTest } from '@/lib/prefetch-page-subtree'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { useBlockStore } from '@/stores/blocks'
import { type JournalMode, useJournalStore } from '@/stores/journal'
import { getPageStore } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

const mockedInvoke = vi.mocked(invoke)

/** Format a Date as YYYY-MM-DD (mirrors the component's formatDate). */
function formatDate(d: Date): string {
  return format(d, 'yyyy-MM-dd')
}

if (!HTMLElement.prototype.scrollIntoView) {
  HTMLElement.prototype.scrollIntoView = vi.fn()
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetCalendarPageDatesForTests()
  _resetPrefetchPageSubtreeForTest()
  useBlockStore.setState({ focusedBlockId: null, selectedBlockIds: [] })
  useJournalStore.setState({
    mode: 'daily',
    currentDate: new Date(),
    currentDateBySpace: {},
    modeBySpace: {},
    scrollToDate: null,
    scrollToPanel: null,
  })
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
})

function renderJournal() {
  return render(
    <>
      <JournalControls />
      <JournalPage />
    </>,
  )
}

describe('JournalPage / BlockTree integration — auto-create race', () => {
  it('creates exactly one content block when auto-creating a fresh daily page', async () => {
    const todayStr = formatDate(new Date())

    // Track every `create_block` call so we can both (a) count them and
    // (b) capture the id returned to BlockTree.autoCreateFirstBlock for
    // the focus assertion below.
    const createdBlockIds: string[] = []
    let counter = 0

    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      // The auto-create probe and calendar fetch route through
      // these new commands now. Default both to "no page exists" so the
      // hook progresses to creating the daily page.
      if (cmd === 'get_journal_page_by_date') return null
      if (cmd === 'list_journal_pages_in_range') return []
      if (cmd === 'create_page_in_space') return 'DP_NEW'
      if (cmd === 'create_block') {
        const params = args as { blockType?: string; content?: string; parentId?: string }
        // Use distinct ids so a duplicate fire is observable in the
        // failing assertion message rather than masquerading as a
        // single call returning the same row twice.
        const id = `BLK_NEW_${counter++}`
        createdBlockIds.push(id)
        return makeBlock({
          id,
          block_type: params.blockType ?? 'content',
          content: params.content ?? '',
          parent_id: params.parentId ?? 'DP_NEW',
        })
      }
      // `get_properties` returns a flat array (not a paginated page);
      // returning emptyPage here would break callers that
      // `.find(...)` / `.filter(...)` on the result.
      if (cmd === 'get_properties') return []
      // `get_batch_properties` returns a `Record<blockId, PropertyRow[]>`
      // — give it an empty record so BlockTree's `useExtraBlockProperties`
      // doesn't log "Cannot read properties of null (reading 'filter')".
      if (cmd === 'get_batch_properties') return {}
      if (cmd === 'list_referencing_keys') return []
      // Catch-all empty pagination response covers `list_blocks`,
      // `query_by_property`, and the various agenda/source counters
      // JournalPage fires on mount.
      return emptyPage
    })

    renderJournal()

    // Wait for `useJournalAutoCreate` to have routed through
    // `handleAddBlock` and produced the new daily page.
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('create_page_in_space', {
        parentId: null,
        content: todayStr,
        spaceId: 'SPACE_TEST',
      })
    })

    // Flush all pending microtasks so both auto-creators
    // (useJournalBlockCreation + BlockTree.autoCreateFirstBlock) have
    // had a chance to settle. Two ticks: one for the page-create
    // promise chain, one for the BlockTree mount + create_block
    // promise chain that runs after the React re-render triggered by
    // `setCreated`.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })

    // The whole point of exactly ONE create_block call.
    // Before the fix this received 2 (one from the no-template
    // fallback in `useJournalBlockCreation.handleAddBlock`, one from
    // `BlockTree.autoCreateFirstBlock` racing it).
    const createBlockCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_block')
    expect(createBlockCalls).toHaveLength(1)

    // The single `create_block` must have been parented to the new
    // daily page — this guards against a future regression where the
    // surviving auto-creator targets the wrong parent.
    expect(createBlockCalls[0]?.[1]).toMatchObject({ parentId: 'DP_NEW' })

    // Exactly one page; the page map this mount fetched answered
    // the `get_journal_page_by_date` probe, and the page created this
    // instant was not re-read before its first block was created.
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_page_in_space')).toHaveLength(
      1,
    )
    expect(
      mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_journal_page_by_date'),
    ).toHaveLength(0)
    expect(
      mockedInvoke.mock.calls.filter(
        ([cmd, args]) =>
          cmd === 'load_page_subtree' &&
          (args as { rootBlockId?: string } | undefined)?.rootBlockId === 'DP_NEW',
      ),
    ).toHaveLength(0)

    // Focus lands on the block created by the surviving auto-creator
    // (BlockTree.autoCreateFirstBlock under Option 1a).
    expect(createdBlockIds).toHaveLength(1)
    expect(useBlockStore.getState().focusedBlockId).toBe(createdBlockIds[0])
  })

  // Required by `src/__tests__/AGENTS.md` — every component test file
  // under `src/components/__tests__/` ships at least one axe audit.
  // The auto-create flow above is the same render path; we simply
  // re-render and snapshot accessibility once both auto-creators have
  // settled to the post-fix state.
  it('has no a11y violations after the auto-create race settles', async () => {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      // See sibling test for rationale.
      if (cmd === 'get_journal_page_by_date') return null
      if (cmd === 'list_journal_pages_in_range') return []
      if (cmd === 'create_page_in_space') return 'DP_NEW'
      if (cmd === 'create_block') {
        return makeBlock({ id: 'BLK_A11Y', block_type: 'content', parent_id: 'DP_NEW' })
      }
      if (cmd === 'get_properties') return []
      if (cmd === 'get_batch_properties') return {}
      if (cmd === 'list_referencing_keys') return []
      return emptyPage
    })

    const { container } = renderJournal()

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('create_page_in_space', expect.any(Object))
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })

    // A crash outside `act` empties the page without failing the test.
    expect(container).not.toBeEmptyDOMElement()
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})

const PERSONAL = SEED_IDS.SPACE_PERSONAL
const todayStr = formatDate(new Date())

/** The views that show a day's blocks. */
type DayView = 'daily' | 'weekly' | 'stream'

/** The seeded tauri-mock in place of the canned replies. */
function seedMock(): void {
  seedBlocks()
  useSpaceStore.setState({
    currentSpaceId: PERSONAL,
    availableSpaces: [{ id: PERSONAL, name: 'Personal', accent_color: null }],
    isReady: true,
  })
  mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
}

function todaySection(): HTMLElement {
  const section = document.getElementById(`journal-${todayStr}`)
  if (!section) throw new Error(`no day section for ${todayStr}`)
  return section
}

/** Open today, which has no page, in `mode`, and have the journal create it. */
async function createToday(
  user: ReturnType<typeof userEvent.setup>,
  mode: DayView,
): Promise<HTMLElement> {
  unwrap(await commands.deleteBlock(SEED_IDS.PAGE_DAILY))
  useJournalStore.setState({ mode })
  renderJournal()
  const day = await waitFor(todaySection)
  if (mode === 'daily') {
    // Today's page is auto-created on arrival, seeded with one block.
    await waitFor(() => {
      expect(day.querySelector('[data-testid^="sortable-block-"]')).not.toBeNull()
    })
  } else {
    await user.click(await within(day).findByRole('button', { name: t('agenda.day.addBlock') }))
    // The editor is mocked, so no line takes the caret, which would end the wait for it: a key
    // pressed elsewhere does.
    await user.tab()
    await user.keyboard('{Shift}')
  }
  return day
}

// The day header's Move to Trash soft-deleted the page, but the day kept
// rendering its blocks until a reload. Driven through the tauri-mock, so the
// delete cascade and every re-read are its real handlers.
describe('JournalPage — Move to Trash empties the day (#5358)', () => {
  beforeEach(seedMock)

  async function deleteTodayPage(
    user: ReturnType<typeof userEvent.setup>,
    mode: DayView = 'daily',
  ): Promise<void> {
    // The day view's delete is in its title row's Page actions menu;
    // the multi-day views have it in the ⋮ on the day's heading.
    const day = within(todaySection())
    if (mode === 'daily') {
      await user.click(await day.findByRole('button', { name: t('pageHeader.pageActions') }))
      await user.click(await screen.findByRole('menuitem', { name: t('pageHeader.deletePage') }))
    } else {
      const actions = new RegExp(t('journal.dayActions', { date: '' }))
      await user.click(await day.findByRole('button', { name: actions }))
      await user.click(await screen.findByRole('menuitem', { name: t('journal.dayMoveToTrash') }))
    }
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: t('action.moveToTrash') }))
    // The mock sends no change feed: once the delete commits, send the `names`
    // event a delete's feed carries, which drops the journal's page map.
    await waitFor(async () => {
      expect(
        unwrap(
          await commands.getJournalPageByDate(todayStr, { kind: 'active', space_id: PERSONAL }),
        ),
      ).toBeNull()
    })
    act(() => invalidateDomains(['names']))
  }

  async function expectTodayEmpty(mode: JournalMode): Promise<void> {
    const date = formatJournalTitle(todayStr, DEFAULT_JOURNAL_DATE_FORMAT)
    const emptyMessage = t(mode === 'daily' ? 'journal.noBlocks' : 'agenda.day.empty', { date })
    expect(await within(todaySection()).findByText(emptyMessage)).toBeInTheDocument()
    // Let anything the empty day sets off (the arrival auto-create) settle
    // before checking that the empty state is what stayed.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    const day = todaySection()
    expect(within(day).getByText(emptyMessage)).toBeInTheDocument()
    expect(day.querySelector('[data-testid^="sortable-block-"]')).toBeNull()
    expect(day.querySelector('[data-testid="day-section-lazy-placeholder"]')).toBeNull()
    const livePage = unwrap(
      await commands.getJournalPageByDate(todayStr, { kind: 'active', space_id: PERSONAL }),
    )
    expect(livePage).toBeNull()
  }

  it('empties a day whose page existed before the journal opened', async () => {
    const user = userEvent.setup()
    renderJournal()
    expect(
      await within(await waitFor(todaySection)).findByTestId(
        `sortable-block-${SEED_IDS.BLOCK_DAILY_1}`,
      ),
    ).toBeInTheDocument()

    await deleteTodayPage(user)

    await expectTodayEmpty('daily')
  })

  it.each<DayView>(['daily', 'weekly', 'stream'])(
    'empties a day whose page the %s view created this session',
    async (mode) => {
      const user = userEvent.setup()
      await createToday(user, mode)

      await deleteTodayPage(user, mode)

      await expectTodayEmpty(mode)
    },
  )

  it('lets the create shortcut start the day again after its auto-created page is deleted', async () => {
    const user = userEvent.setup()
    await createToday(user, 'daily')
    await deleteTodayPage(user)
    await expectTodayEmpty('daily')

    await user.keyboard('n')

    await waitFor(async () => {
      const livePage = unwrap(
        await commands.getJournalPageByDate(todayStr, { kind: 'active', space_id: PERSONAL }),
      )
      expect(livePage).not.toBeNull()
    })
  })
})

// Two devices that each made today's page before they paired: the sync merges
// the younger page onto the older one and trashes it.
describe('JournalPage — a sync merges the day page this journal created', () => {
  beforeEach(seedMock)

  const scope = { kind: 'active', space_id: PERSONAL } as const

  it.each<DayView>(['daily', 'weekly', 'stream'])(
    'the %s view moves to the surviving page with the blocks of both',
    async (mode) => {
      const user = userEvent.setup()
      const day = await createToday(user, mode)
      const own = unwrap(await commands.getJournalPageByDate(todayStr, scope))?.id ?? ''
      const written = unwrap(await commands.createBlock('content', 'mine', own, null, scope, null))

      // What the merge leaves: the other device's page for today, older than any the
      // journal makes, holds both. The block waits on another page meanwhile, as no
      // command puts two pages of one title side by side.
      unwrap(await commands.moveBlock(written.id, SEED_IDS.PAGE_PROJECTS, 0))
      unwrap(await commands.deleteBlock(own))
      unwrap(await commands.restoreBlocksByIds([SEED_IDS.PAGE_DAILY]))
      unwrap(await commands.moveBlock(written.id, SEED_IDS.PAGE_DAILY, 0))
      act(() => reloadChangedPageStores())

      expect(
        await within(day).findByTestId(`sortable-block-${SEED_IDS.BLOCK_DAILY_1}`),
      ).toBeInTheDocument()
      expect(await within(day).findByTestId(`sortable-block-${written.id}`)).toBeInTheDocument()
    },
  )

  describe('in page mode', () => {
    beforeEach(() => {
      writePreference(PREFERENCES.editMode, 'page')
      vi.stubGlobal('IntersectionObserver', EnteringIntersectionObserver)
    })
    afterEach(() => {
      removePreference(PREFERENCES.editMode)
      vi.unstubAllGlobals()
    })

    /** Today, as the journal made it, in page mode, its text focused. */
    async function openToday(): Promise<{ editor: Editor; own: string }> {
      unwrap(await commands.deleteBlock(SEED_IDS.PAGE_DAILY))
      renderJournal()
      const editor = await editorIn(await waitFor(todaySection))
      const own = unwrap(await commands.getJournalPageByDate(todayStr, scope))?.id ?? ''
      act(() => {
        editor.view.focus()
      })
      return { editor, own }
    }

    /** What the merge leaves in the backend: the older page, with `own`'s blocks after its own. */
    async function merge(own: string): Promise<void> {
      const mine = unwrap(await commands.loadPageSubtree(own, scope)).blocks
      for (const { id } of mine) unwrap(await commands.moveBlock(id, SEED_IDS.PAGE_PROJECTS, 0))
      unwrap(await commands.deleteBlock(own))
      unwrap(await commands.restoreBlocksByIds([SEED_IDS.PAGE_DAILY]))
      for (const { id } of mine) unwrap(await commands.moveBlock(id, SEED_IDS.PAGE_DAILY, 9))
    }

    /** The day's next editor, once the sync's reload has moved the view. */
    async function moved(from: Editor): Promise<Editor> {
      act(() => reloadChangedPageStores())
      await waitFor(() => expect(from.isDestroyed).toBe(true))
      const editor = await editorIn(todaySection())
      await waitFor(() => expect(editor.view.hasFocus()).toBe(true))
      return editor
    }

    function type(editor: Editor, text: string): void {
      act(() => {
        editor.view.dispatch(editor.state.tr.insertText(text))
      })
    }

    /** Leaving the text saves it at once, where a pause in the typing takes its time. */
    function typeAndLeave(editor: Editor, text: string): void {
      type(editor, text)
      act(() => {
        editor.view.dom.blur()
      })
    }

    async function stored(): Promise<Array<string | null>> {
      const { blocks } = unwrap(await commands.loadPageSubtree(SEED_IDS.PAGE_DAILY, scope))
      return blocks.map(({ content }) => content)
    }

    let peers: Array<string | null> = []
    beforeEach(async () => {
      peers = await stored()
    })

    it('stores the new line being typed on the surviving page, once, and goes on in it', async () => {
      const { editor, own } = await openToday()
      type(editor, 'my li')
      await merge(own)

      const next = await moved(editor)
      typeAndLeave(next, 'ne')

      await waitFor(async () => expect(await stored()).toEqual([...peers, 'my line']))
      expect(toast.error).not.toHaveBeenCalled()
    })

    it('goes on in the new line when the surviving page was read before it was stored', async () => {
      const { editor, own } = await openToday()
      type(editor, 'my li')
      await merge(own)
      let store: () => void = () => {}
      const held = new Promise<void>((resolve) => {
        store = resolve
      })
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
        if (cmd === 'create_block') await held
        return dispatch(cmd, args)
      })

      act(() => reloadChangedPageStores())
      await waitFor(() => expect(getPageStore(SEED_IDS.PAGE_DAILY)).toBeDefined())
      await act(async () => getPageStore(SEED_IDS.PAGE_DAILY)?.getState().load())
      act(() => store())

      const next = await editorIn(todaySection())
      expect(next.view.hasFocus()).toBe(true)
      typeAndLeave(next, 'ne')
      await waitFor(async () => expect(await stored()).toEqual([...peers, 'my line']))
    })

    it('offers the text to copy when the surviving page refuses it too, and leaves the rest', async () => {
      const { editor, own } = await openToday()
      type(editor, 'my line')
      await merge(own)
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
        if (cmd.startsWith('create_block'))
          throw Object.assign(new Error('refused'), { kind: 'not_found' })
        return dispatch(cmd, args)
      })
      const saving = vi.mocked(toast.error).mock.calls

      // A save the leave overtakes, and the leave's own.
      act(() => {
        editor.view.dom.blur()
        editor.view.focus()
        reloadChangedPageStores()
      })
      await waitFor(() => expect(editor.isDestroyed).toBe(true))
      await waitFor(() => expect(saving).toHaveLength(2))

      expect(saving.map(([message]) => message)).toEqual([
        t('pageMode.saveFailedCopyNow'),
        t('pageMode.saveFailedCopyNow'),
      ])
      expect(await stored()).toEqual(peers)
    })

    it('takes the new line back with an undo after the move', async () => {
      const { editor, own } = await openToday()
      type(editor, 'my line')
      await merge(own)
      await moved(editor)
      expect(await stored()).toEqual([...peers, 'my line'])
      expect(useUndoStore.getState().pages.get(SEED_IDS.PAGE_DAILY)?.undoStack).toHaveLength(1)

      await act(() => useUndoStore.getState().undo(SEED_IDS.PAGE_DAILY))

      expect(await stored()).toEqual(peers)
    })

    it.each([
      ['with its save still running', []],
      ['with its save done', ['first']],
    ])('goes on in the empty line an Enter made just before the move, %s', async (_, saved) => {
      const { editor, own } = await openToday()
      type(editor, 'first')
      await merge(own)
      act(() => {
        editor.commands.keyboardShortcut('Enter')
      })
      if (saved.length > 0)
        await waitFor(async () => expect(await stored()).toEqual([...peers, ...saved]))

      const next = await moved(editor)
      typeAndLeave(next, 'second')

      await waitFor(async () => expect(await stored()).toEqual([...peers, 'first', 'second']))
      expect(toast.error).not.toHaveBeenCalled()
    })

    it.each(['list_journal_pages_in_range', 'load_page_subtree'])(
      'goes on in the empty line of an Enter when the view moves as the save waits for %s',
      async (read) => {
        const { editor, own } = await openToday()
        type(editor, 'first')
        await merge(own)
        act(() => {
          editor.commands.keyboardShortcut('Enter')
        })
        let answer: () => void = () => {}
        const held = new Promise<void>((resolve) => {
          answer = resolve
        })
        let asked = false
        mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
          // The first is the save's; the view's own reads go on.
          if (cmd === read && !asked) {
            asked = true
            await held
          }
          return dispatch(cmd, args)
        })
        act(() => {
          editor.view.dom.blur()
          editor.view.focus()
        })
        await waitFor(() => expect(asked).toBe(true))

        act(() => reloadChangedPageStores())
        await waitFor(() => expect(editor.isDestroyed).toBe(true))
        act(() => answer())
        const next = await editorIn(todaySection())
        await waitFor(() => expect(next.view.hasFocus()).toBe(true))
        typeAndLeave(next, 'second')

        await waitFor(async () => expect(await stored()).toEqual([...peers, 'first', 'second']))
      },
    )

    it('stores a line its pause saves before the view has moved', async () => {
      const { editor, own } = await openToday()
      type(editor, 'my line')
      await merge(own)

      act(() => {
        editor.view.dom.blur()
      })

      await waitFor(async () => expect(await stored()).toEqual([...peers, 'my line']))
      expect(toast.error).not.toHaveBeenCalled()
      act(() => {
        editor.view.focus()
      })
      const next = await moved(editor)
      typeAndLeave(next, ' more')
      await waitFor(async () => expect(await stored()).toEqual([...peers, 'my line more']))
    })

    it('goes on in a block already stored', async () => {
      const { editor, own } = await openToday()
      type(editor, 'stored')
      act(() => {
        editor.view.dom.blur()
      })
      await waitFor(async () => {
        const { blocks } = unwrap(await commands.loadPageSubtree(own, scope))
        expect(blocks.map(({ content }) => content)).toEqual(['stored'])
      })
      act(() => {
        editor.view.focus()
      })
      type(editor, ' and')
      await merge(own)

      const next = await moved(editor)
      typeAndLeave(next, ' more')

      await waitFor(async () => expect(await stored()).toEqual([...peers, 'stored and more']))
      expect(toast.error).not.toHaveBeenCalled()
    })

    it('writes each block of a selection typed over once', async () => {
      const { editor, own } = await openToday()
      type(editor, 'one')
      act(() => {
        editor.commands.keyboardShortcut('Enter')
      })
      type(editor, 'two')
      act(() => {
        editor.view.dom.blur()
      })
      await waitFor(async () => {
        const { blocks } = unwrap(await commands.loadPageSubtree(own, scope))
        expect(blocks.map(({ content }) => content)).toEqual(['one', 'two'])
      })
      await merge(own)
      act(() => {
        editor.view.focus()
        editor.commands.selectAll()
      })
      type(editor, 'over')

      const next = await moved(editor)
      typeAndLeave(next, ' both')

      await waitFor(async () => expect(await stored()).toEqual([...peers, 'over both']))
      expect(toast.error).not.toHaveBeenCalled()
    })

    it('leaves the focus where it is when the text did not have it', async () => {
      const { editor, own } = await openToday()
      type(editor, 'my line')
      await merge(own)
      act(() => {
        editor.view.dom.blur()
      })

      act(() => reloadChangedPageStores())
      await waitFor(() => expect(editor.isDestroyed).toBe(true))
      const next = await editorIn(todaySection())
      await waitFor(async () => expect(await stored()).toEqual([...peers, 'my line']))

      expect(next.view.hasFocus()).toBe(false)
    })

    it('stays in the mode the switch chose for the day', async () => {
      const user = userEvent.setup()
      removePreference(PREFERENCES.editMode)
      const day = await createToday(user, 'daily')
      await user.click(screen.getByRole('radio', { name: t('pageMode.page') }))
      const editor = await editorIn(day)
      const own = unwrap(await commands.getJournalPageByDate(todayStr, scope))?.id ?? ''
      act(() => {
        editor.view.focus()
      })
      type(editor, 'my line')
      await merge(own)

      const next = await moved(editor)
      typeAndLeave(next, ' more')

      await waitFor(async () => expect(await stored()).toEqual([...peers, 'my line more']))
    })
  })

  it('keeps the day created while a fetch that cannot know it was out', async () => {
    const user = userEvent.setup()
    unwrap(await commands.deleteBlock(SEED_IDS.PAGE_DAILY))
    useJournalStore.setState({ mode: 'weekly' })
    renderJournal()
    const day = await waitFor(todaySection)
    const addBlock = await within(day).findByRole('button', { name: t('agenda.day.addBlock') })
    let land: () => void = () => {}
    const held = new Promise<void>((resolve) => {
      land = resolve
    })
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      const answer = dispatch(cmd, args)
      if (cmd === 'list_journal_pages_in_range') await held
      return answer
    })
    act(() => invalidateDomains(['names']))
    await user.click(addBlock)
    const first = await within(day).findByTestId(/^sortable-block-/)

    await act(async () => {
      land()
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(day).toContainElement(first)
  })
})
