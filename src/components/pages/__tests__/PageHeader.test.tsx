/**
 * Tests for PageHeader component.
 *
 * Validates:
 *  - Renders page title
 *  - Renders no back arrow of its own
 *  - Renders tag badges for applied tags
 *  - Title editing: blur, empty revert, Enter key
 *  - Tag management: add, remove, create, search, create option
 *  - Integration: badges update after add/remove
 *  - Edge cases: no tags, title edit error
 *  - Accessibility compliance
 */

import { invoke } from '@tauri-apps/api/core'
import type { InvokeArgs } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type React from 'react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'
import type { StoreApi } from 'zustand'

import { makeBlock, makePageHeading, withOps } from '@/__tests__/fixtures'
import { bookmarkInvokeHandlers, seedBookmarks } from '@/__tests__/helpers/bookmarks'
import { deferred, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { answerNestedRename } from '@/__tests__/helpers/nested-rename'
import {
  HeaderBarSlot,
  ViewHeaderOutletProvider,
  ViewHeaderOutletSlot,
} from '@/components/layout/ViewHeaderOutlet'
import { PageHeader } from '@/components/pages/PageHeader'
import { TooltipProvider } from '@/components/ui/tooltip'
import { invalidateDomains } from '@/hooks/derived-caches'
import { useIsTouch } from '@/hooks/useIsTouch'
import type { AppError } from '@/lib/app-error'
import type { BlockRow } from '@/lib/bindings'
import { writeText } from '@/lib/clipboard'
import { i18n, t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { type NameChange, subscribeToNameChanges } from '@/lib/name-change-bus'
import {
  FOLD_HEADINGS_EVENT,
  type FoldHeadingsRequest,
  type PageAction,
  requestPageAction,
  TOGGLE_PAGE_MODE_EVENT,
} from '@/lib/overlay-events'
import { PREFERENCES, readPreference } from '@/lib/preferences'
import { pagePropertiesQueryKey } from '@/lib/property-caches'
import { propertyKeysQueryKey } from '@/lib/property-keys-cache'
import { queryClient } from '@/lib/query-client'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { blocks, blockTags, SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { useNavigationStore } from '@/stores/navigation'
import { createPageBlockStore, PageBlockContext, type PageBlockState } from '@/stores/page-blocks'
import { selectPageFiltersForSpace, usePageBrowserFiltersStore } from '@/stores/pageBrowserFilters'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'
import { useSearchSheetStore } from '@/stores/useSearchSheetStore'

// Mock `@/lib/clipboard` directly (rather than relying on the
// global `@tauri-apps/plugin-clipboard-manager` stub in test-setup.ts) so
// the export tests below can assert on the EXACT copied string, verifying
// `attachment:<ULID>` refs never reach the clipboard.
vi.mock('@/lib/clipboard', () => ({
  writeText: vi.fn().mockResolvedValue(undefined),
}))

// Mocked so the ordering tests below can observe whether/when it
// fires relative to `export_page_markdown`. Every other test gets a no-op
// resolved flush (reset in `beforeEach`), matching the real module's
// behavior when nothing is registered.
vi.mock('@/lib/active-draft-flush', () => ({
  flushActiveDraft: vi.fn(),
}))

vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: vi.fn(() => false) }))

import { flushActiveDraft } from '@/lib/active-draft-flush'

const mockedInvoke = vi.mocked(invoke)
const mockedWriteText = vi.mocked(writeText)
const mockedFlushActiveDraft = vi.mocked(flushActiveDraft)
const emptyPage = { items: [], next_cursor: null, has_more: false, total_count: null }

/**
 * A successful `delete_block` reply — `WithOps<DeleteResponse>` (#2468's
 * flattened `op_refs`, #4523's `affected_page_ids`). Every delete flow in this
 * file targets the lone `PAGE_1`, whose cascade is exactly itself.
 */
const DELETE_BLOCK_OK = {
  block_id: 'PAGE_1',
  deleted_at: 1_700_000_000_000,
  descendants_affected: 1,
  affected_page_ids: ['PAGE_1'],
  op_refs: [],
}
let pageStore: StoreApi<PageBlockState>

// Mock lucide-react
vi.mock('lucide-react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('lucide-react')>()),
  AlertTriangle: () => <svg data-testid="alert-triangle-icon" />,
  ArrowLeft: () => <svg data-testid="arrow-left-icon" />,
  BookTemplate: () => <svg data-testid="book-template-icon" />,
  Flag: () => <svg data-testid="flag-icon" />,
  CalendarClock: () => <svg data-testid="calendar-clock-icon" />,
  CalendarPlus: () => <svg data-testid="calendar-plus-icon" />,
  CheckCircle2: () => <svg data-testid="check-circle2-icon" />,
  ChevronDown: () => <svg data-testid="chevron-down" />,
  ChevronLeft: () => <svg data-testid="chevron-left" />,
  ChevronRight: (props: Record<string, unknown>) => <svg data-testid="chevron-right" {...props} />,
  Clock: () => <svg data-testid="clock-icon" />,
  Copy: () => <svg data-testid="copy-icon" />,
  Download: () => <svg data-testid="download-icon" />,
  Printer: () => <svg data-testid="printer-icon" />,
  Search: () => <svg data-testid="search-icon" />,
  ExternalLink: () => <svg data-testid="external-link-icon" />,
  FileCode: () => <svg data-testid="file-code-icon" />,
  FileOutput: () => <svg data-testid="file-output-icon" />,
  FileText: () => <svg data-testid="file-text-icon" />,
  FolderOutput: () => <svg data-testid="folder-output-icon" />,
  Info: () => <svg data-testid="info-icon" />,
  LayoutTemplate: (props: Record<string, unknown>) => (
    <svg data-testid="layout-template-icon" {...props} />
  ),
  Lightbulb: () => <svg data-testid="lightbulb-icon" />,
  Link: () => <svg data-testid="link-icon" />,
  List: (props: Record<string, unknown>) => <svg data-testid="list-icon" {...props} />,
  // Loader2 is consumed by the shared `Spinner` primitive, which the merged
  // ConfirmDialog renders while an async `onAction` is in-flight (the
  // delete-page flow returns a Promise so the spinner appears between
  // click and IPC resolution).
  Loader2: (props: Record<string, unknown>) => <svg data-testid="loader2-icon" {...props} />,
  MapPin: () => <svg data-testid="map-pin-icon" />,
  MoreVertical: () => <svg data-testid="more-vertical-icon" />,
  Network: () => <svg data-testid="network-icon" />,
  Pencil: (props: Record<string, unknown>) => <svg data-testid="pencil-icon" {...props} />,
  Plus: () => <svg data-testid="plus-icon" />,
  Redo2: () => <svg data-testid="redo2-icon" />,
  Repeat: () => <svg data-testid="repeat-icon" />,
  Rows3: () => <svg data-testid="rows3-icon" />,
  Settings2: () => <svg data-testid="settings2-icon" />,
  Smile: (props: Record<string, unknown>) => <svg data-testid="smile-icon" {...props} />,
  Bookmark: (props: Record<string, unknown>) => <svg data-testid="star-icon" {...props} />,
  StickyNote: () => <svg data-testid="sticky-note-icon" />,
  Tag: () => <svg data-testid="tag-icon" />,
  Trash2: () => <svg data-testid="trash2-icon" />,
  Undo2: () => <svg data-testid="undo2-icon" />,
  User: () => <svg data-testid="user-icon" />,
  X: () => <svg data-testid="x-icon" />,
  XCircle: () => <svg data-testid="x-circle-icon" />,
  XIcon: (props: Record<string, unknown>) => <svg data-testid="x-icon" {...props} />,
}))

// Mock announcer — track screen-reader announcements per outcome
vi.mock('@/lib/announcer', () => ({
  announce: vi.fn(),
}))

import { toast } from 'sonner'

import { announce } from '@/lib/announcer'

const mockedToastError = vi.mocked(toast.error)
const mockedToastSuccess = vi.mocked(toast.success)
const mockedAnnounce = vi.mocked(announce)

beforeEach(() => {
  vi.clearAllMocks()
  mockedFlushActiveDraft.mockResolvedValue(undefined)
  pageStore = createPageBlockStore('PAGE_1')
  useNavigationStore.setState({
    currentView: 'page-editor',
    selectedBlockId: null,
  })
  // seed two spaces so the "Move to space" sub-menu
  // (which filters out the current space) has a non-empty target list.
  // Before the tabs: a switch of space brings that space's own.
  useSpaceStore.setState({
    currentSpaceId: SEED_IDS.SPACE_PERSONAL,
    availableSpaces: [
      { id: SEED_IDS.SPACE_PERSONAL, name: 'Personal', accent_color: null },
      { id: SEED_IDS.SPACE_WORK, name: 'Work', accent_color: null },
    ],
    isReady: true,
  })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [{ pageId: 'PAGE_1', title: 'My Page' }], label: 'My Page' }],
    activeTabIndex: 0,
  })
  useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })
  useUndoStore.setState({ pages: new Map() })
  // Default: no tags exist, no tags applied
  mockedInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'list_blocks') return emptyPage
    if (cmd === 'list_all_tags_in_space') return []
    if (cmd === 'list_tags_for_block') return []
    if (cmd === 'get_properties') return []
    if (cmd === 'list_property_defs')
      return { items: [], next_cursor: null, has_more: false, total_count: null }
    if (cmd === 'get_page_aliases') return []
    // The space's bookmarks and page icons: none.
    if (cmd === 'query_by_property') return emptyPage
    // `delete_block` used to fall through to `null` here, which was
    // enough while `usePageDeleteAction` discarded the reply. It now READS the
    // reply (`affected_page_ids`, the cascade's page membership), so the stub
    // has to be the real `WithOps<DeleteResponse>` shape. `affected_page_ids`
    // is `['PAGE_1']` — a lone page with no nested pages cascades to itself.
    if (cmd === 'delete_block') return DELETE_BLOCK_OK
    return null
  })
})

function tagRow(tagId: string, name: string) {
  return { tag_id: tagId, name, usage_count: 0, updated_at: '2025-01-15T00:00:00Z' }
}

/** Helper to set up invoke mock with tags */
function setupTagMock(appliedIds: string[] = ['TAG_1'], aliases: string[] = []) {
  mockedInvoke.mockImplementation(async (cmd: string, args?: any) => {
    if (cmd === 'list_blocks') return emptyPage
    if (cmd === 'list_all_tags_in_space')
      return [tagRow('TAG_1', 'urgent'), tagRow('TAG_2', 'review')]
    if (cmd === 'list_tags_for_block') return appliedIds
    // WithOps<TagResponse>: op_refs carries the appended op ref so
    // the hook's ref-addressed undo capture path is exercised.
    if (cmd === 'add_tag') {
      return {
        block_id: args?.block_id,
        tag_id: args?.tag_id,
        op_refs: [{ device_id: 'dev1', seq: 7 }],
      }
    }
    if (cmd === 'remove_tag') {
      return {
        block_id: args?.block_id,
        tag_id: args?.tag_id,
        op_refs: [{ device_id: 'dev1', seq: 8 }],
      }
    }
    if (cmd === 'create_block')
      return {
        id: 'TAG_NEW',
        block_type: 'tag',
        content: args?.content,
        parent_id: null,
        position: null,
        deleted_at: null,
      }
    if (cmd === 'edit_block')
      return {
        id: args?.blockId,
        block_type: 'page',
        content: args?.toText,
        parent_id: null,
        position: null,
        op_refs: [{ device_id: 'dev1', seq: 9 }],
      }
    if (cmd === 'get_properties') return []
    if (cmd === 'list_property_defs')
      return { items: [], next_cursor: null, has_more: false, total_count: null }
    if (cmd === 'get_page_aliases') return aliases
    if (cmd === 'set_page_aliases') return { aliases: args?.aliases ?? [], op_refs: [] }
    return null
  })
}

/** Wrap PageHeader with PageBlockStoreProvider so usePageBlockStoreApi() resolves */
function renderPageHeader(el: React.ReactElement) {
  return render(
    <TooltipProvider>
      <PageBlockContext.Provider value={pageStore}>{el}</PageBlockContext.Provider>
    </TooltipProvider>,
  )
}

/** Open the page-actions menu and pick one of its items. */
async function choosePageAction(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  await user.click(screen.getByRole('button', { name: /page actions/i }))
  await user.click(await screen.findByRole('menuitem', { name }))
}

describe('PageHeader rendering', () => {
  it('renders title', () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Test Page" />)

    const titleEl = screen.getByRole('textbox', { name: /page title/i })
    expect(titleEl).toBeInTheDocument()
    expect(titleEl).toHaveTextContent('My Test Page')
  })

  // The app header's Back / Forward replaced the page's own back arrow.
  it('renders no back arrow of its own', () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    expect(screen.queryByRole('button', { name: /back/i })).not.toBeInTheDocument()
  })

  it('renders tag badges for applied tags', async () => {
    setupTagMock(['TAG_1'])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Wait for tags to load
    await waitFor(() => {
      expect(screen.getByText('urgent')).toBeInTheDocument()
    })

    // TAG_2 (review) should not be in badges since it's not applied
    expect(screen.queryByText('review')).not.toBeInTheDocument()
  })
})

describe('PageHeader title editing', () => {
  it('updates title on blur after editing', async () => {
    const user = userEvent.setup()
    setupTagMock([])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Old Title" />)

    const titleEl = screen.getByRole('textbox', { name: /page title/i })

    await user.clear(titleEl)
    await user.type(titleEl, 'New Title')
    await user.tab()

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
        blockId: 'PAGE_1',
        toText: 'New Title',
        baseText: null,
      })
    })
  })

  it('holds an undo pressed before the rename answered until its entry is pushed', async () => {
    const user = userEvent.setup()
    setupTagMock([])
    const answer = mockedInvoke.getMockImplementation() as typeof invoke
    const gate = deferred<void>()
    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'edit_block') await gate.promise
      if (cmd !== 'undo_op') return answer(cmd, args)
      const { opRef } = args as { opRef: { device_id: string; seq: number } }
      return {
        reversed_op: opRef,
        reversed_op_type: 'edit_block',
        block_id: 'PAGE_1',
        new_op_ref: { device_id: 'dev1', seq: 99 },
        new_op_type: 'edit_block',
        is_redo: false,
      }
    })
    const undos = () => mockedInvoke.mock.calls.filter(([cmd]) => cmd.startsWith('undo_'))

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Old Title" />)
    await user.type(screen.getByRole('textbox', { name: /page title/i }), ' 2')
    await user.tab()
    const undone = useUndoStore.getState().undo('PAGE_1')
    expect(undos()).toEqual([])

    gate.resolve()
    await act(async () => {
      await undone
    })
    expect(undos()).toHaveLength(1)
  })

  it('reverts empty title on blur', async () => {
    const user = userEvent.setup()

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Original Title" />)

    const titleEl = screen.getByRole('textbox', { name: /page title/i })

    await user.clear(titleEl)
    await user.tab()

    // Should revert to original title
    expect(titleEl).toHaveTextContent('Original Title')
    // Should NOT have called editBlock
    expect(mockedInvoke).not.toHaveBeenCalledWith('edit_block', expect.anything())
  })

  it('blur on Enter key', async () => {
    const user = userEvent.setup()
    setupTagMock([])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Old Title" />)

    const titleEl = screen.getByRole('textbox', { name: /page title/i })

    await user.clear(titleEl)
    await user.type(titleEl, 'Entered Title')
    await user.keyboard('{Enter}')

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
        blockId: 'PAGE_1',
        toText: 'Entered Title',
        baseText: null,
      })
    })
  })

  // Successful rename surfaces a toast, which sonner's live region also voices,
  // so no separate announcement repeats it.
  it('fires toast.success with localised text on successful rename', async () => {
    const user = userEvent.setup()
    setupTagMock([])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Old Title" />)

    const titleEl = screen.getByRole('textbox', { name: /page title/i })

    await user.clear(titleEl)
    await user.type(titleEl, 'Renamed Title')
    await user.tab()

    await waitFor(() => {
      expect(mockedToastSuccess).toHaveBeenCalledWith('Page renamed')
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()
  })

  // A no-change blur (title unchanged) must be silent.
  it('does not fire toast.success when blur leaves the title unchanged', async () => {
    const user = userEvent.setup()
    setupTagMock([])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Same Title" />)

    const titleEl = screen.getByRole('textbox', { name: /page title/i })

    // Focus and blur without changing anything.
    titleEl.focus()
    await user.tab()

    expect(mockedToastSuccess).not.toHaveBeenCalled()
    expect(mockedInvoke).not.toHaveBeenCalledWith('edit_block', expect.anything())
  })

  // A failed rename must not surface a spurious success toast;
  // the existing error path (toast.error) is exercised separately.
  it('does not fire toast.success when the rename IPC rejects', async () => {
    const logged = vi.spyOn(logger, 'error').mockImplementation(() => {})
    const user = userEvent.setup()

    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'edit_block') throw new Error('backend error')
      if (cmd === 'get_page_aliases') return []
      return null
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Original Title" />)

    const titleEl = screen.getByRole('textbox', { name: /page title/i })

    await user.clear(titleEl)
    await user.type(titleEl, 'Doomed Title')
    await user.tab()

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(
        'Failed to rename page',
        expect.objectContaining({ action: expect.objectContaining({ label: 'Retry' }) }),
      )
    })
    expect(mockedToastSuccess).not.toHaveBeenCalled()
    expect(logged).toHaveBeenCalledWith(
      'PageHeader',
      'Failed to rename page',
      { pageId: 'PAGE_1' },
      expect.anything(),
    )
    logged.mockRestore()
  })
})

/** `ui` as `renderPageHeader` wraps it, for a rerender of the same header. */
function wrapped(ui: React.ReactElement) {
  return (
    <TooltipProvider>
      <PageBlockContext.Provider value={pageStore}>{ui}</PageBlockContext.Provider>
    </TooltipProvider>
  )
}

const editBlockCalls = () =>
  mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'edit_block').map(([, args]) => args)

const titleField = () => screen.getByRole('textbox', { name: /page title/i })

/** Types `text` over the title and leaves the field focused. */
async function retypeTitle(text: string) {
  const user = userEvent.setup()
  await user.clear(titleField())
  await user.type(titleField(), text)
  return user
}

/** Leaves every rename unanswered until the returned gate resolves. */
function holdRenames() {
  const gate = deferred<void>()
  const answer = mockedInvoke.getMockImplementation() as typeof invoke
  mockedInvoke.mockImplementation(async (cmd, args) => {
    if (cmd === 'edit_block') await gate.promise
    return answer(cmd, args)
  })
  return gate
}

describe('PageHeader, from the title into the text', () => {
  it.each(['Enter', 'ArrowDown'])('%s saves the title, then writes in the text', async (key) => {
    setupTagMock([])
    const onWriteInText = vi.fn(() => true)
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" onWriteInText={onWriteInText} />)
    const user = await retypeTitle('New')
    const gate = holdRenames()
    await user.keyboard(`{${key}}`)
    expect(titleField()).not.toHaveFocus()
    expect(onWriteInText).not.toHaveBeenCalled()
    await act(async () => gate.resolve())
    await waitFor(() => expect(onWriteInText).toHaveBeenCalledTimes(1))
    expect(editBlockCalls()).toHaveLength(1)
  })

  it('stays in the title with a modifier on the arrow', async () => {
    setupTagMock([])
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    const user = await retypeTitle('New')
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}')
    expect(titleField()).toHaveFocus()
  })

  it('Escape takes back what was typed and leaves, saving nothing', async () => {
    setupTagMock([])
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    const user = await retypeTitle('New')
    await user.keyboard('{Escape}')
    expect(titleField()).toHaveTextContent(/^Old$/)
    expect(titleField()).not.toHaveFocus()
    expect(editBlockCalls()).toEqual([])
  })
})

describe('PageHeader title left while it is edited', () => {
  beforeEach(() => setupTagMock([]))

  it('saves the typed title to its own page when another page takes the header', async () => {
    const { rerender } = renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    await retypeTitle('Typed')

    rerender(wrapped(<PageHeader pageId="PAGE_2" title="Second" />))

    await waitFor(() => expect(mockedToastSuccess).toHaveBeenCalledWith('Page renamed'))
    expect(editBlockCalls()).toEqual([{ blockId: 'PAGE_1', toText: 'Typed', baseText: null }])
    expect(titleField()).toHaveTextContent(/^Second$/)

    fireEvent.blur(titleField())
    expect(editBlockCalls()).toHaveLength(1)
  })

  it("shows the next page's title over the typed one when the two pages share a title", async () => {
    const { rerender } = renderPageHeader(<PageHeader pageId="PAGE_1" title="Same" />)
    await retypeTitle('Typed')

    rerender(wrapped(<PageHeader pageId="PAGE_2" title="Same" />))

    expect(titleField()).toHaveTextContent(/^Same$/)
    await waitFor(() => expect(editBlockCalls()).toHaveLength(1))
  })

  it('saves the typed title when the header unmounts', async () => {
    const { unmount } = renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    await retypeTitle('Typed')

    unmount()

    expect(editBlockCalls()).toEqual([{ blockId: 'PAGE_1', toText: 'Typed', baseText: null }])
  })

  it('saves the typed title when the app ends', async () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    await retypeTitle('Typed')

    window.dispatchEvent(new Event('pagehide'))

    expect(editBlockCalls()).toEqual([{ blockId: 'PAGE_1', toText: 'Typed', baseText: null }])
  })

  it('announces the rename in the space the title was typed in', async () => {
    const changes: NameChange[] = []
    const unsubscribe = subscribeToNameChanges((change) => changes.push(change))
    const { unmount } = renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    await retypeTitle('Typed')

    act(() => {
      useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_WORK })
    })
    unmount()

    await waitFor(() => expect(changes).toHaveLength(1))
    expect(changes[0]).toMatchObject({ spaceId: SEED_IDS.SPACE_PERSONAL })
    unsubscribe()
  })

  it('saves once when the page changes before a blur is answered', async () => {
    const { rerender } = renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    const user = await retypeTitle('Typed')

    await user.tab()
    rerender(wrapped(<PageHeader pageId="PAGE_2" title="Second" />))

    await waitFor(() => expect(mockedToastSuccess).toHaveBeenCalledWith('Page renamed'))
    expect(editBlockCalls()).toHaveLength(1)
  })

  it('writes nothing when the page changes with the title untouched', () => {
    const { rerender } = renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    titleField().focus()

    rerender(wrapped(<PageHeader pageId="PAGE_2" title="Second" />))

    expect(editBlockCalls()).toEqual([])
  })

  it('saves the title trimmed, as one undoable change', async () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Tag/old" />)
    mockedInvoke.mockImplementation(async (cmd) =>
      cmd === 'edit_block'
        ? { block_type: 'page', op_refs: [{ device_id: 'dev1', seq: 9 }] }
        : null,
    )
    const user = await retypeTitle('Tag/new ')
    const tagLookups = () =>
      mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_all_tags_in_space').length
    const lookupsBefore = tagLookups()

    await user.tab()
    await waitFor(() => expect(mockedToastSuccess).toHaveBeenCalledWith('Page renamed'))

    expect(editBlockCalls()).toEqual([{ blockId: 'PAGE_1', toText: 'Tag/new', baseText: null }])
    expect(useUndoStore.getState().pages.get('PAGE_1')?.undoStack).toHaveLength(1)
    // One op: no tag was renamed with the page, so only the look for tags under it reads them.
    expect(tagLookups()).toBe(lookupsBefore + 1)
  })

  it('asks whether the pages under it follow, and one undo entry holds them all', async () => {
    const { unmount } = renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    mockedInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'edit_block')
        return { block_type: 'page', op_refs: [{ device_id: 'dev1', seq: 9 }] }
      if (cmd === 'edit_blocks_batch')
        return { skipped: [], op_refs: [{ device_id: 'dev1', seq: 10 }] }
      return cmd === 'list_all_pages_in_space' ? [{ id: 'PAGE_2', content: 'Old/Sub' }] : null
    })
    await retypeTitle('New')
    unmount()

    expect((await answerNestedRename(true)).renames).toEqual([
      { id: 'PAGE_2', from: 'Old/Sub', to: 'New/Sub' },
    ])

    await waitFor(() => expect(mockedToastSuccess).toHaveBeenCalledWith('2 pages renamed'))
    expect(
      useUndoStore
        .getState()
        .pages.get('PAGE_1')
        ?.undoStack.map((entry) => entry.refs?.map((ref) => ref.seq)),
    ).toEqual([[9, 10]])
  })

  it('keeps two renames of a page two undo steps', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => void vi.useRealTimers())
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    let seq = 0
    mockedInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'edit_block')
        return { block_type: 'page', op_refs: [{ device_id: 'dev1', seq: ++seq }] }
      return cmd === 'list_all_pages_in_space' ? [] : null
    })
    for (const title of ['New', 'Newer']) {
      vi.setSystemTime(Date.now() + 60_000)
      await (await retypeTitle(title)).tab()
      await waitFor(() => expect(editBlockCalls().at(-1)).toMatchObject({ toText: title }))
      await act(async () => {})
    }
    expect(useUndoStore.getState().pages.get('PAGE_1')?.undoStack).toHaveLength(2)
  })

  it('leaves a title typed back as it was alone, so the caret stays', async () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    const user = await retypeTitle('Old')
    const typedNode = titleField().firstChild

    await user.tab()
    await act(async () => {})

    expect(titleField().firstChild).toBe(typedNode)
    expect(editBlockCalls()).toEqual([])
  })

  it('names the result in the language the app is in now', async () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    const field = titleField()
    const { language } = i18n
    onTestFinished(async () => {
      await i18n.changeLanguage(language)
    })
    // i18next's own test language: every string is its key.
    await act(async () => {
      await i18n.changeLanguage('cimode')
    })
    field.textContent = 'Typed'
    fireEvent.input(field)

    fireEvent.blur(field)

    await waitFor(() => expect(mockedToastSuccess).toHaveBeenCalledWith('pageHeader.pageRenamed'))
  })

  it('keeps the typed title until its save answers', async () => {
    const gate = holdRenames()
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    const user = await retypeTitle('Typed')

    await user.tab()
    expect(titleField()).toHaveTextContent(/^Typed$/)

    // Typed on before the answer: the answer to the first save leaves it be.
    await retypeTitle('Typed more')
    await act(async () => gate.resolve())
    expect(titleField()).toHaveTextContent(/^Typed more$/)
  })

  it.each([
    { what: 'saves the old title typed back', next: 'Old', saves: ['Typed', 'Old'] },
    { what: 'does not save the new title again', next: 'Typed', saves: ['Typed'] },
  ])('$what while the save of the new one is out', async ({ next, saves }) => {
    const gate = holdRenames()
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    const user = await retypeTitle('Typed ')
    await user.tab()

    await retypeTitle(next)
    await user.tab()

    expect(editBlockCalls()).toEqual(
      saves.map((toText) => ({ blockId: 'PAGE_1', toText, baseText: null })),
    )
    // An unanswered rename would hold the undos of the tests after this one.
    await act(async () => gate.resolve())
  })
})

describe('PageHeader rename from elsewhere while the title is edited', () => {
  beforeEach(() => setupTagMock([]))

  // A title with a `[[` renders as chips, in another element than the field.
  it.each(['Peer', 'Peer [[01ARZ3NDEKTSV4RRFFQ69G5FAV]]'])(
    'keeps the typed title over %s, and saves it on blur',
    async (peerTitle) => {
      const { rerender } = renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
      const user = await retypeTitle('Typed')

      rerender(wrapped(<PageHeader pageId="PAGE_1" title={peerTitle} />))
      expect(titleField()).toHaveTextContent(/^Typed$/)
      expect(titleField()).toHaveFocus()

      await user.tab()
      await waitFor(() =>
        expect(editBlockCalls()).toEqual([{ blockId: 'PAGE_1', toText: 'Typed', baseText: null }]),
      )
    },
  )

  it('shows the new title when nothing is typed, and on leaving a field emptied or typed back', async () => {
    const { rerender } = renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    titleField().focus()
    rerender(wrapped(<PageHeader pageId="PAGE_1" title="Peer" />))
    expect(titleField()).toHaveTextContent(/^Peer$/)

    const user = await retypeTitle('Peer')
    rerender(wrapped(<PageHeader pageId="PAGE_1" title="Peer again" />))
    await user.tab()
    expect(titleField()).toHaveTextContent(/^Peer again$/)

    await user.clear(titleField())
    await user.tab()
    expect(titleField()).toHaveTextContent(/^Peer again$/)
    expect(editBlockCalls()).toEqual([])
  })
})

describe('PageHeader Enter during an IME composition', () => {
  // WebKit reports the confirming Enter after `compositionend`, marked only by keyCode 229.
  it.each([{ isComposing: true }, { isComposing: false, keyCode: 229 }])(
    'leaves the field open on %o',
    async (init) => {
      setupTagMock([])
      renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
      await retypeTitle('Typed')

      fireEvent.keyDown(titleField(), { key: 'Enter', ...init })

      expect(titleField()).toHaveFocus()
      expect(editBlockCalls()).toEqual([])
    },
  )
})

describe('PageHeader duplicate-title rename (#4723)', () => {
  // The backend refuses a rename to a title another live page in the same
  // space carries, with the structured `DuplicatePageTitle` code. The header
  // must name the clash (not the generic failure) and keep the typed title.
  it('shows the duplicate-title toast and keeps the typed title, marked invalid', async () => {
    const user = userEvent.setup()

    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'edit_block') {
        const rejection: AppError = {
          kind: 'validation',
          code: 'DuplicatePageTitle',
          message: "a page titled 'Taken' already exists in this space",
        }
        throw rejection
      }
      if (cmd === 'get_page_aliases') return []
      return null
    })

    const { container } = renderPageHeader(<PageHeader pageId="PAGE_1" title="Original Title" />)

    const titleEl = screen.getByRole('textbox', { name: /page title/i })
    await user.clear(titleEl)
    await user.type(titleEl, 'Taken')
    await user.tab()

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(
        'A page with this title already exists in this space',
      )
    })
    expect(mockedToastError).not.toHaveBeenCalledWith('Failed to rename page')
    expect(mockedToastSuccess).not.toHaveBeenCalled()
    expect(mockedAnnounce).not.toHaveBeenCalled()
    expect(titleEl).toHaveTextContent('Taken')
    expect(titleEl).toBeInvalid()
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('PageHeader, a title that could not be saved', () => {
  beforeEach(() => {
    mockedToastError.mockClear()
    mockedToastSuccess.mockClear()
  })

  const TAKEN: AppError = { kind: 'validation', code: 'DuplicatePageTitle', message: 'taken' }

  /** Every rename but the ones to `saved` rejects with `error`. */
  function refuseRenames(error: unknown, ...saved: string[]) {
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block' || cmd === 'get_page_aliases') return []
      if (cmd !== 'edit_block') return null
      const { blockId, toText } = args as { blockId: string; toText: string }
      if (!saved.includes(toText)) throw error
      return { id: blockId, block_type: 'page', content: toText, op_refs: [] }
    })
  }
  const saves = () => editBlockCalls().map((call) => (call as { toText: string }).toText)
  /** The caret, as an offset in the title. */
  const caret = () => window.getSelection()?.getRangeAt(0).startOffset

  it.each(['Old', 'Old [[01ARZ3NDEKTSV4RRFFQ69G5FAV]]'])(
    'over %s has the caret behind it again after Enter, and is saved once it is changed',
    async (title) => {
      refuseRenames(TAKEN, 'Taken 2')
      renderPageHeader(<PageHeader pageId="PAGE_1" title={title} />)
      // Chips give way to the field a frame after they take the focus.
      act(() => titleField().focus())
      await waitFor(() => expect(titleField()).toHaveAttribute('contenteditable'))
      const user = await retypeTitle('Taken')
      await user.keyboard('{Enter}')
      await waitFor(() => expect(titleField()).toBeInvalid())
      expect(titleField()).toHaveFocus()
      expect(caret()).toBe(titleField().childNodes.length)

      await user.type(titleField(), ' 2', { skipClick: true })
      expect(titleField()).toHaveTextContent(/^Taken 2$/)
      expect(titleField()).toBeValid()
      await user.keyboard('{Enter}')
      await waitFor(() => expect(mockedToastSuccess).toHaveBeenCalledWith('Page renamed'))
      expect(saves()).toEqual(['Taken', 'Taken 2'])
    },
  )

  it('leaves the focus where the user went meanwhile', async () => {
    refuseRenames(TAKEN)
    const gate = holdRenames()
    renderPageHeader(
      <>
        <PageHeader pageId="PAGE_1" title="Old" />
        <input aria-label="elsewhere" />
      </>,
    )
    const user = await retypeTitle('Taken')
    await user.keyboard('{Enter}')
    act(() => screen.getByLabelText('elsewhere').focus())
    await act(async () => gate.resolve())
    await waitFor(() => expect(titleField()).toBeInvalid())
    expect(screen.getByLabelText('elsewhere')).toHaveFocus()
  })

  it('is not saved again by leaving it, is by Enter, and Escape gives the old title back', async () => {
    refuseRenames(TAKEN)
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    const user = await retypeTitle('Taken')
    await user.tab()
    await waitFor(() => expect(titleField()).toBeInvalid())
    act(() => titleField().focus())
    await user.tab()
    expect(saves()).toEqual(['Taken'])

    act(() => titleField().focus())
    await user.keyboard('{Enter}')
    await waitFor(() => expect(titleField()).toHaveFocus())
    expect(saves()).toEqual(['Taken', 'Taken'])

    await user.keyboard('{Escape}')
    expect(titleField()).toHaveTextContent(/^Old$/)
    expect(titleField()).toBeValid()
  })

  it('changed since, still gives way to the old title at Escape, and is not saved', async () => {
    refuseRenames(TAKEN)
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    const user = await retypeTitle('Taken')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(titleField()).toBeInvalid())
    await user.type(titleField(), '!', { skipClick: true })
    expect(titleField()).toHaveTextContent(/^Taken!$/)

    await user.keyboard('{Escape}')
    expect(titleField()).toHaveTextContent(/^Old$/)
    await user.tab()
    expect(saves()).toEqual(['Taken'])
  })

  it('typed back to the old title is not saved', async () => {
    refuseRenames(TAKEN)
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    const user = await retypeTitle('Taken')
    await user.tab()
    await waitFor(() => expect(titleField()).toBeInvalid())
    await retypeTitle('Old')
    await user.tab()
    expect(titleField()).toHaveTextContent(/^Old$/)
    expect(saves()).toEqual(['Taken'])
  })

  it.each(['before', 'after'])('is dropped with its page, left %s the refusal', async (when) => {
    refuseRenames(TAKEN)
    const gate = holdRenames()
    const { rerender } = renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    const user = await retypeTitle('Taken')
    await user.tab()
    if (when === 'after') {
      await act(async () => gate.resolve())
      expect(titleField()).toBeInvalid()
    }
    rerender(wrapped(<PageHeader pageId="PAGE_2" title="Second" />))
    expect(titleField()).toHaveTextContent(/^Second$/)
    await act(async () => gate.resolve())
    expect(mockedToastError).toHaveBeenCalledWith(t('pageHeader.renameDuplicateTitle'))

    rerender(wrapped(<PageHeader pageId="PAGE_1" title="Old" />))
    expect(titleField()).toHaveTextContent(/^Old$/)
    expect(titleField()).toBeValid()
  })

  it('is saved by the Retry of a failure that was no refusal', async () => {
    refuseRenames(new Error('database is locked'))
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Old" />)
    const user = await retypeTitle('New')
    await user.tab()
    await waitFor(() => expect(titleField()).toBeInvalid())

    refuseRenames(TAKEN, 'New')
    const action = mockedToastError.mock.lastCall?.[1]?.action as unknown as {
      onClick: () => void
    }
    act(() => action.onClick())
    await waitFor(() => expect(mockedToastSuccess).toHaveBeenCalledWith('Page renamed'))
    expect(titleField()).toBeValid()
    expect(saves()).toEqual(['New', 'New'])
  })
})

describe("PageHeader rename across a tag's path (#6755)", () => {
  // A page is not renamed into `Tag/`, and a tag is not renamed while its
  // page cannot follow: each refusal is coded and names what to do.
  it.each([
    ['ReservedTagPageTitle', 'tags.pageTitleReserved'],
    ['TagPageTitleTaken', 'tags.pageTitleTaken'],
  ] as const)('shows the %s toast and keeps the typed title', async (code, key) => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'edit_block') {
        const rejection: AppError = { kind: 'validation', code, message: 'refused' }
        throw rejection
      }
      if (cmd === 'get_page_aliases') return []
      return null
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Plain" />)

    const titleEl = screen.getByRole('textbox', { name: /page title/i })
    await user.clear(titleEl)
    await user.type(titleEl, 'Tag/plain')
    await user.tab()

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t(key))
    })
    expect(mockedToastError).not.toHaveBeenCalledWith(t('pageHeader.renameFailed'))
    expect(titleEl).toHaveTextContent('Tag/plain')
  })
})

describe('PageHeader tag rename holding whitespace (#6278 I4)', () => {
  // A tag opens as a page, its name the title; a name holding whitespace is
  // refused coded, and the toast says to use `-`.
  it('shows the use-a-dash toast and keeps the typed name', async () => {
    const user = userEvent.setup()

    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'edit_block') {
        const rejection: AppError = {
          kind: 'validation',
          code: 'TagNameWhitespace',
          message: "the tag name 'deep work' holds whitespace; use '-' instead",
        }
        throw rejection
      }
      if (cmd === 'get_page_aliases') return []
      return null
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="deep-work" />)

    const titleEl = screen.getByRole('textbox', { name: /page title/i })
    await user.clear(titleEl)
    await user.type(titleEl, 'deep work')
    await user.tab()

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t('tags.nameHasWhitespace'))
    })
    expect(mockedToastError).not.toHaveBeenCalledWith(t('pageHeader.renameFailed'))
    expect(titleEl).toHaveTextContent('deep work')
  })
})

describe('PageHeader tag management', () => {
  it('add tag via picker', async () => {
    const user = userEvent.setup()
    setupTagMock(['TAG_1'])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Wait for tags to load
    await waitFor(() => {
      expect(screen.getByText('urgent')).toBeInTheDocument()
    })

    // Open tag picker
    const addBtn = screen.getByRole('button', { name: /add tag/i })
    await user.click(addBtn)

    // Wait for picker to open and click "review" tag
    await waitFor(() => {
      expect(screen.getByText('review')).toBeInTheDocument()
    })
    await user.click(screen.getByText('review'))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('add_tag', {
        blockId: 'PAGE_1',
        tagId: 'TAG_2',
      })
    })
  })

  // Unicode-aware fold: tag picker filter matches Turkish /
  // German / accented tag names via `matchesSearchFolded`.
  it('tag picker search matches accented tag when query is ASCII', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string, _args?: any) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_all_tags_in_space')
        return [tagRow('TAG_CAFE', 'café'), tagRow('TAG_PRIO', 'priority')]
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      return null
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // No tags applied → inline "add tag" button is hidden,
    // so open the picker via the kebab menu instead.
    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText('Add tag'))

    await waitFor(() => {
      expect(screen.getByText('café')).toBeInTheDocument()
      expect(screen.getByText('priority')).toBeInTheDocument()
    })

    const searchInput = screen.getByPlaceholderText('Search or create tag...')
    await user.type(searchInput, 'cafe')

    await waitFor(() => {
      expect(screen.getByText('café')).toBeInTheDocument()
      expect(screen.queryByText('priority')).not.toBeInTheDocument()
    })
  })

  it('remove tag via badge X button', async () => {
    const user = userEvent.setup()
    setupTagMock(['TAG_1'])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Wait for the tag badge to appear
    await waitFor(() => {
      expect(screen.getByText('urgent')).toBeInTheDocument()
    })

    // Click remove button
    const removeBtn = screen.getByRole('button', { name: /remove tag urgent/i })
    await user.click(removeBtn)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('remove_tag', {
        blockId: 'PAGE_1',
        tagId: 'TAG_1',
      })
    })
  })

  it('create new tag', async () => {
    const user = userEvent.setup()
    setupTagMock([])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Open kebab menu and click "Add tag"
    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText('Add tag'))

    // Wait for picker to open
    await waitFor(() => {
      expect(screen.getByLabelText('Search tags')).toBeInTheDocument()
    })

    // Type a new tag name
    const searchInput = screen.getByLabelText('Search tags')
    await user.type(searchInput, 'newtag')

    // Click Create button
    await waitFor(() => {
      expect(screen.getByText(/Create "newtag"/)).toBeInTheDocument()
    })
    await user.click(screen.getByText(/Create "newtag"/))

    await waitFor(() => {
      // onCreateTag threads the active spaceId so the tag is created
      // atomically space-scoped (backend stamps `blocks.space_id` in-tx); no
      // separate best-effort `set_property(space)` follow-up.
      expect(mockedInvoke).toHaveBeenCalledWith('create_block', {
        blockType: 'tag',
        content: 'newtag',
        parentId: null,
        index: null,
        scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
        // Tag creation supplies no client id; the binding sends null.
        blockId: null,
      })
    })
  })

  // Typing `deep work` offers `Create "deep-work"`, and that is the
  // tag created, not one the backend would refuse.
  it('creates the dashed tag for a name typed with a space', async () => {
    const user = userEvent.setup()
    setupTagMock([])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText('Add tag'))
    await user.type(await screen.findByLabelText('Search tags'), 'deep work')

    await user.click(await screen.findByText('Create "deep-work"'))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('create_block', {
        blockType: 'tag',
        content: 'deep-work',
        parentId: null,
        index: null,
        scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
        blockId: null,
      })
    })
    expect(mockedToastError).not.toHaveBeenCalledWith(t('tags.nameHasWhitespace'))
    expect(mockedToastError).not.toHaveBeenCalledWith(t('tags.createFailed'))
  })

  it('search filters available tags', async () => {
    const user = userEvent.setup()
    setupTagMock([])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Open kebab menu and click "Add tag"
    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText('Add tag'))

    // Wait for tags to show
    await waitFor(() => {
      expect(screen.getByText('urgent')).toBeInTheDocument()
      expect(screen.getByText('review')).toBeInTheDocument()
    })

    // Type search filter
    const searchInput = screen.getByLabelText('Search tags')
    await user.type(searchInput, 'urg')

    // "urgent" should still be visible, "review" should not
    await waitFor(() => {
      expect(screen.getByText('urgent')).toBeInTheDocument()
      expect(screen.queryByText('review')).not.toBeInTheDocument()
    })
  })

  it('picker shows "Create" option for new tag name', async () => {
    const user = userEvent.setup()
    setupTagMock([])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Open kebab menu and click "Add tag"
    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText('Add tag'))

    await waitFor(() => {
      expect(screen.getByLabelText('Search tags')).toBeInTheDocument()
    })

    // Type a name that doesn't match any tag
    const searchInput = screen.getByLabelText('Search tags')
    await user.type(searchInput, 'brandnew')

    await waitFor(() => {
      expect(screen.getByText(/Create "brandnew"/)).toBeInTheDocument()
    })
  })
})

describe('PageHeader integration', () => {
  it('tag badges update after adding a tag', async () => {
    const user = userEvent.setup()
    setupTagMock(['TAG_1'])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Wait for initial badge
    await waitFor(() => {
      expect(screen.getByText('urgent')).toBeInTheDocument()
    })

    // "review" should not be a badge yet
    expect(screen.queryByRole('button', { name: /remove tag review/i })).not.toBeInTheDocument()

    // Open picker and add "review"
    const addBtn = screen.getByRole('button', { name: /add tag/i })
    await user.click(addBtn)

    await waitFor(() => {
      expect(screen.getByText('review')).toBeInTheDocument()
    })
    await user.click(screen.getByText('review'))

    // After adding, "review" should appear as a badge
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /remove tag review/i })).toBeInTheDocument()
    })
  })

  it('tag badges update after removing a tag', async () => {
    const user = userEvent.setup()
    setupTagMock(['TAG_1', 'TAG_2'])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Wait for both badges
    await waitFor(() => {
      expect(screen.getByText('urgent')).toBeInTheDocument()
      expect(screen.getByText('review')).toBeInTheDocument()
    })

    // Remove "urgent"
    const removeBtn = screen.getByRole('button', { name: /remove tag urgent/i })
    await user.click(removeBtn)

    // "urgent" badge should disappear
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /remove tag urgent/i })).not.toBeInTheDocument()
    })

    // "review" should still be there
    expect(screen.getByText('review')).toBeInTheDocument()
  })
})

describe('PageHeader edge cases', () => {
  it('no tags hides tag section in header', () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Tag section should not be visible when no tags applied
    expect(screen.queryByRole('button', { name: /add tag/i })).not.toBeInTheDocument()
  })

  it('handles title edit error gracefully', async () => {
    const user = userEvent.setup()

    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'edit_block') throw new Error('backend error')
      if (cmd === 'get_page_aliases') return []
      return null
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Original Title" />)

    const titleEl = screen.getByRole('textbox', { name: /page title/i })

    await user.clear(titleEl)
    await user.type(titleEl, 'Bad Title')
    await user.tab()

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(
        'Failed to rename page',
        expect.objectContaining({ action: expect.objectContaining({ label: 'Retry' }) }),
      )
    })

    // The typed title stays, to be saved again.
    expect(titleEl).toHaveTextContent('Bad Title')
  })
})

describe('PageHeader accessibility', () => {
  it('has no a11y violations', async () => {
    const { container } = renderPageHeader(<PageHeader pageId="PAGE_1" title="Accessible Page" />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations with tag picker open', async () => {
    const user = userEvent.setup()
    setupTagMock([])

    const { container } = renderPageHeader(<PageHeader pageId="PAGE_1" title="A11y Page" />)

    // Open kebab menu and click "Add tag" to show tag picker
    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText('Add tag'))

    await waitFor(() => {
      expect(screen.getByLabelText('Tag picker')).toBeInTheDocument()
    })

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })
})

describe('PageHeader editing-mode switch (#5691)', () => {
  it('shows no switch when the page offers no mode to switch to', () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    expect(
      screen.queryByRole('radiogroup', { name: t('pageMode.switchLabel') }),
    ).not.toBeInTheDocument()
  })

  it('marks the current mode and reports the other when it is chosen', async () => {
    const user = userEvent.setup()
    const onEditModeChange = vi.fn()
    renderPageHeader(
      <PageHeader
        pageId="PAGE_1"
        title="My Page"
        editMode="blocks"
        onEditModeChange={onEditModeChange}
      />,
    )
    const group = screen.getByRole('radiogroup', { name: t('pageMode.switchLabel') })
    const blocksItem = within(group).getByRole('radio', { name: t('pageMode.blocks') })
    expect(blocksItem).toHaveAttribute('aria-checked', 'true')

    // The mode already on reports nothing: Radix would report it as ''.
    await user.click(blocksItem)
    await user.click(within(group).getByRole('radio', { name: t('pageMode.page') }))

    expect(onEditModeChange).toHaveBeenCalledTimes(1)
    expect(onEditModeChange).toHaveBeenCalledWith('page')
  })

  it('shows a page given no mode as in Blocks', () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" onEditModeChange={vi.fn()} />)
    expect(screen.getByRole('radio', { name: t('pageMode.blocks') })).toBeChecked()
  })

  it('Ctrl+Shift+M switches the page’s mode, as the switch does', () => {
    const onEditModeChange = vi.fn()
    const asBlocks = renderPageHeader(
      <PageHeader
        pageId="PAGE_1"
        title="My Page"
        editMode="blocks"
        onEditModeChange={onEditModeChange}
      />,
    )
    fireEvent.keyDown(document, { key: 'M', ctrlKey: true, shiftKey: true })
    asBlocks.unmount()
    renderPageHeader(
      <PageHeader
        pageId="PAGE_1"
        title="My Page"
        editMode="page"
        onEditModeChange={onEditModeChange}
      />,
    )
    fireEvent.keyDown(document, { key: 'M', ctrlKey: true, shiftKey: true })

    expect(onEditModeChange.mock.calls).toEqual([['page'], ['blocks']])
  })

  it('Ctrl+E switches the mode too, from inside the editor, closing the palette over it, and the palette’s command does', () => {
    const onEditModeChange = vi.fn()
    renderPageHeader(
      <PageHeader
        pageId="PAGE_1"
        title="My Page"
        editMode="blocks"
        onEditModeChange={onEditModeChange}
      />,
    )
    const pm = document.createElement('div')
    pm.className = 'ProseMirror'
    pm.setAttribute('contenteditable', 'true')
    document.body.append(pm)
    useCommandPaletteStore.getState().open$()
    try {
      fireEvent.keyDown(pm, { key: 'e', ctrlKey: true })
    } finally {
      pm.remove()
    }
    expect(useCommandPaletteStore.getState().open).toBe(false)
    window.dispatchEvent(new CustomEvent(TOGGLE_PAGE_MODE_EVENT))

    expect(onEditModeChange.mock.calls).toEqual([['page'], ['page']])
  })

  it.each([
    ['Ctrl+E', { key: 'e' }],
    ['Ctrl+Shift+G', { key: 'G', shiftKey: true }],
  ])('%s saves a value half typed on the page, and waits under a window', (_chord, key) => {
    const onEditModeChange = vi.fn()
    useNavigationStore.setState({ currentView: 'page-editor' })
    renderPageHeader(
      <PageHeader
        pageId="PAGE_1"
        title="My Page"
        editMode="blocks"
        onEditModeChange={onEditModeChange}
      />,
    )
    const field = document.createElement('input')
    field.dataset['unsaved'] = 'true'
    const saved = vi.fn()
    field.addEventListener('blur', saved)
    const overlay = document.createElement('div')
    overlay.dataset['slot'] = 'alert-dialog-overlay'
    overlay.dataset['state'] = 'open'
    document.body.append(field, overlay)
    const acted = () =>
      onEditModeChange.mock.calls.length > 0 ||
      useNavigationStore.getState().currentView === 'graph'
    try {
      field.focus()
      fireEvent.keyDown(field, { ...key, ctrlKey: true })
      expect(acted()).toBe(false)
      expect(saved).not.toHaveBeenCalled()

      overlay.remove()
      fireEvent.keyDown(field, { ...key, ctrlKey: true })
      expect(acted()).toBe(true)
      expect(saved).toHaveBeenCalledTimes(1)
    } finally {
      field.remove()
      overlay.remove()
    }
  })

  it('Ctrl+E does nothing where the switch is not offered (touch, Edit as Markdown)', () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)
    const e = new KeyboardEvent('keydown', { key: 'e', ctrlKey: true, cancelable: true })
    document.dispatchEvent(e)
    expect(e.defaultPrevented).toBe(false)
  })

  it('passes a blocked page’s reason to the switch', () => {
    renderPageHeader(
      <PageHeader
        pageId="PAGE_1"
        title="My Page"
        editMode="blocks"
        onEditModeChange={() => {}}
        editModeBlocked="Page mode can’t show tasks yet."
      />,
    )

    expect(screen.getByRole('radio', { name: t('pageMode.page') })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
  })

  it('has no a11y violations with the switch', async () => {
    const { container } = renderPageHeader(
      <PageHeader pageId="PAGE_1" title="My Page" editMode="page" onEditModeChange={() => {}} />,
    )

    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})

// On a touch phone the switch would push the star and the kebab to a second row.
describe('PageHeader editing mode on a phone (#5691)', () => {
  const desktopWidth = window.innerWidth
  const setDevice = (touch: boolean, width: number): void => {
    vi.mocked(useIsTouch).mockReturnValue(touch)
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  }
  beforeEach(() => setDevice(true, 390))
  afterEach(() => setDevice(false, desktopWidth))

  const modeSwitch = () => screen.queryByRole('radiogroup', { name: t('pageMode.switchLabel') })
  const openPageActions = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: t('pageHeader.pageActions') }))
    return screen.findByRole('menu', { name: t('pageHeader.pageActions') })
  }

  it('offers no template in the menu of a tag’s page', async () => {
    const user = userEvent.setup()
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" isTagPage />)
    const menu = await openPageActions(user)
    expect(
      within(menu).queryByRole('menuitem', { name: t('pageHeader.saveAsTemplate') }),
    ).toBeNull()
  })

  it('puts the bookmark and the menu in the top bar, once each, and the title in the page', () => {
    renderPageHeader(
      <ViewHeaderOutletProvider>
        <header data-testid="bar">
          <HeaderBarSlot />
        </header>
        <main>
          <ViewHeaderOutletSlot insideScroller />
        </main>
        <PageHeader pageId="PAGE_1" title="My Page" />
      </ViewHeaderOutletProvider>,
    )
    const bar = screen.getByTestId('bar')
    expect(bar).toContainElement(screen.getByRole('button', { name: t('pageHeader.addBookmark') }))
    expect(bar).toContainElement(screen.getByRole('button', { name: t('pageHeader.pageActions') }))
    expect(bar).not.toContainElement(
      screen.getByRole('textbox', { name: t('pageHeader.pageTitle') }),
    )
  })

  it('the header has no switch; Page actions names the other mode and switches to it', async () => {
    const user = userEvent.setup()
    const onEditModeChange = vi.fn()
    const asBlocks = renderPageHeader(
      <PageHeader
        pageId="PAGE_1"
        title="My Page"
        editMode="blocks"
        onEditModeChange={onEditModeChange}
      />,
    )
    expect(modeSwitch()).not.toBeInTheDocument()

    const menu = await openPageActions(user)
    await user.click(within(menu).getByRole('menuitem', { name: t('pageMode.editAsPage') }))
    expect(onEditModeChange.mock.calls).toEqual([['page']])
    await waitFor(() => {
      expect(screen.queryByRole('menu', { name: t('pageHeader.pageActions') })).toBeNull()
    })
    asBlocks.unmount()

    renderPageHeader(
      <PageHeader
        pageId="PAGE_1"
        title="My Page"
        editMode="page"
        onEditModeChange={onEditModeChange}
      />,
    )
    const inPage = await openPageActions(user)
    expect(
      within(inPage).queryByRole('menuitem', { name: t('pageMode.editAsPage') }),
    ).not.toBeInTheDocument()
    await user.click(within(inPage).getByRole('menuitem', { name: t('pageMode.editAsBlocks') }))
    expect(onEditModeChange.mock.calls).toEqual([['page'], ['blocks']])
  })

  it.each([
    ['a touch phone', true, 390, 1],
    ['a narrow mouse window', false, 390, 0],
    ['a tablet', true, 900, 0],
  ])('on %s Page actions has its Find in page row %#', async (_, touch, width, rows) => {
    setDevice(touch, width)
    useSearchSheetStore.setState({ open: false, mode: 'all-pages' })
    const user = userEvent.setup()
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)
    const menu = await openPageActions(user)
    const find = within(menu).queryAllByRole('menuitem', { name: t('findInPage.toolbarLabel') })
    expect(find).toHaveLength(rows)
    if (find[0] === undefined) return

    await user.click(find[0])
    expect(useSearchSheetStore.getState()).toMatchObject({ open: true, mode: 'in-page' })
    await waitFor(() => {
      expect(screen.queryByRole('menu', { name: t('pageHeader.pageActions') })).toBeNull()
    })
  })

  it('Ctrl+Shift+M and the palette’s command still switch the mode', () => {
    const onEditModeChange = vi.fn()
    renderPageHeader(
      <PageHeader
        pageId="PAGE_1"
        title="My Page"
        editMode="blocks"
        onEditModeChange={onEditModeChange}
      />,
    )
    fireEvent.keyDown(document, { key: 'M', ctrlKey: true, shiftKey: true })
    window.dispatchEvent(new CustomEvent(TOGGLE_PAGE_MODE_EVENT))

    expect(onEditModeChange.mock.calls).toEqual([['page'], ['page']])
  })

  it('a blocked page’s item says why, to a screen reader too, and does nothing', async () => {
    const user = userEvent.setup()
    const onEditModeChange = vi.fn()
    const why = 'Page mode can’t show tasks yet.'
    renderPageHeader(
      <PageHeader
        pageId="PAGE_1"
        title="My Page"
        editMode="blocks"
        onEditModeChange={onEditModeChange}
        editModeBlocked={why}
      />,
    )
    const menu = await openPageActions(user)
    const item = within(menu).getByRole('menuitem', { name: t('pageMode.editAsPage') })

    expect(item).toHaveAttribute('aria-disabled', 'true')
    expect(item).toHaveAccessibleDescription(why)
    expect(item).toHaveTextContent(why)
    await user.click(item)
    expect(onEditModeChange).not.toHaveBeenCalled()
    expect(await axe(menu)).toHaveNoViolations()
  })

  // A mouse at phone width, or a touch tablet, has room for the switch.
  it.each([
    [false, 390],
    [true, 1024],
  ])('touch %s at %s px keeps the switch in the header, not in the menu', async (touch, width) => {
    setDevice(touch, width)
    const user = userEvent.setup()
    renderPageHeader(
      <PageHeader pageId="PAGE_1" title="My Page" editMode="blocks" onEditModeChange={() => {}} />,
    )
    expect(modeSwitch()).toBeInTheDocument()

    const menu = await openPageActions(user)
    expect(within(menu).getByRole('menuitem', { name: /Add alias/ })).toBeInTheDocument()
    expect(
      within(menu).queryByRole('menuitem', { name: t('pageMode.editAsPage') }),
    ).not.toBeInTheDocument()
  })
})

// ── Alias display & editing ───────────────────────────────────────────────

describe('PageHeader alias display', () => {
  it('fetches and displays aliases on mount', async () => {
    setupTagMock([], ['daily-note', 'DN'])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    await waitFor(() => {
      expect(screen.getByText('Also known as:')).toBeInTheDocument()
      expect(screen.getByText('daily-note')).toBeInTheDocument()
      expect(screen.getByText('DN')).toBeInTheDocument()
    })

    // Verify get_page_aliases was called
    expect(mockedInvoke).toHaveBeenCalledWith('get_page_aliases', { pageId: 'PAGE_1' })
  })

  it('hides alias section when no aliases', async () => {
    setupTagMock([])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Alias section should not be visible when no aliases exist
    await waitFor(() => {
      expect(screen.queryByText('Also known as:')).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /\+ add alias/i })).not.toBeInTheDocument()
    })
  })

  it('clicking Edit enables alias editing mode', async () => {
    const user = userEvent.setup()
    setupTagMock([], ['my-alias'])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Wait for aliases to render
    await waitFor(() => {
      expect(screen.getByText('my-alias')).toBeInTheDocument()
    })

    // Click the Edit button
    const editBtn = screen.getByRole('button', { name: /edit/i })
    await user.click(editBtn)

    // Should now show the alias input form
    await waitFor(() => {
      expect(screen.getByLabelText('New alias input')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /done/i })).toBeInTheDocument()
    })

    // Should show remove button on existing alias
    expect(screen.getByRole('button', { name: /remove alias my-alias/i })).toBeInTheDocument()
  })

  it('adding an alias calls setPageAliases', async () => {
    const user = userEvent.setup()
    setupTagMock([], ['existing-alias'])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Wait for aliases to render, then enter edit mode
    await waitFor(() => {
      expect(screen.getByText('existing-alias')).toBeInTheDocument()
    })

    const editBtn = screen.getByRole('button', { name: /edit/i })
    await user.click(editBtn)

    // Type a new alias and submit
    const aliasInput = screen.getByLabelText('New alias input')
    await user.type(aliasInput, 'new-alias')
    await user.click(screen.getByRole('button', { name: /^add$/i }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_page_aliases', {
        pageId: 'PAGE_1',
        aliases: ['existing-alias', 'new-alias'],
      })
    })

    // The new alias should appear in the UI
    expect(screen.getByText('new-alias')).toBeInTheDocument()
  })

  it('removing an alias calls setPageAliases', async () => {
    const user = userEvent.setup()
    setupTagMock([], ['alias-a', 'alias-b'])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Wait for aliases to render
    await waitFor(() => {
      expect(screen.getByText('alias-a')).toBeInTheDocument()
      expect(screen.getByText('alias-b')).toBeInTheDocument()
    })

    // Enter edit mode
    const editBtn = screen.getByRole('button', { name: /edit/i })
    await user.click(editBtn)

    // Remove alias-a
    const removeBtn = screen.getByRole('button', { name: /remove alias alias-a/i })
    await user.click(removeBtn)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_page_aliases', {
        pageId: 'PAGE_1',
        aliases: ['alias-b'],
      })
    })
  })

  it('"Add alias" available in kebab menu when no aliases exist', async () => {
    const user = userEvent.setup()
    setupTagMock([])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Open kebab menu
    await user.click(screen.getByRole('button', { name: /page actions/i }))

    // "Add alias" should be in the kebab menu
    expect(await screen.findByText('Add alias')).toBeInTheDocument()
  })

  it('shows "Edit" button (not "Add Alias") when aliases exist', async () => {
    setupTagMock([], ['my-alias'])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    await waitFor(() => {
      expect(screen.getByText('my-alias')).toBeInTheDocument()
    })

    expect(screen.getByRole('button', { name: /edit/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /add alias/i })).not.toBeInTheDocument()
  })

  it('alias section not rendered when no aliases and not editing', async () => {
    setupTagMock([], [])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // No alias editing UI should be visible
    await waitFor(() => {
      expect(screen.queryByLabelText('New alias input')).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /\+ add alias/i })).not.toBeInTheDocument()
    })
  })

  it('does not show Plus icon when aliases exist', async () => {
    setupTagMock([], ['some-alias'])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    await waitFor(() => {
      expect(screen.getByText('some-alias')).toBeInTheDocument()
    })

    // The Edit button should NOT contain a Plus icon
    const editButton = screen.getByRole('button', { name: /edit/i })
    expect(editButton.querySelector('[data-testid="plus-icon"]')).toBeNull()
  })

  // A chip says what it is by its shape: a tag is tinted, an alias,
  // a value of the page, is outlined as a property is.
  it('an alias badge and a tag badge are different chips', async () => {
    setupTagMock(['TAG_1'], ['alias-1'])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test" />)

    // Wait for both alias and tag badges to render
    await waitFor(() => {
      expect(screen.getByText('alias-1')).toBeInTheDocument()
      expect(screen.getByText('urgent')).toBeInTheDocument()
    })

    const aliasBadge = screen.getByText('alias-1').closest('[data-slot="badge"]')
    const tagBadge = screen.getByText('urgent').closest('[data-slot="filter-pill"]')
    expect(aliasBadge).toHaveAttribute('data-variant', 'property')
    expect(tagBadge).toHaveAttribute('data-variant', 'tag')
  })
})

// ── Page-level undo / redo buttons ────────────────────────────────────────

describe('PageHeader page-level undo/redo', () => {
  it('offers undo and redo in the page-actions menu, not the title row', async () => {
    const user = userEvent.setup()
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    expect(screen.queryByRole('button', { name: /undo last page action/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /redo last page action/i })).toBeNull()
    await user.click(screen.getByRole('button', { name: /page actions/i }))
    expect(
      await screen.findByRole('menuitem', { name: /undo last page action/i }),
    ).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /redo last page action/i })).toBeInTheDocument()
  })

  it('undo item issues one undo_page_group IPC (#2190) and marks the property lists stale (#5296)', async () => {
    const user = userEvent.setup()
    const keys = propertyKeysQueryKey('SPACE_TEST')
    queryClient.setQueryData(keys, ['status'])

    // Set up invoke mock so undo_page_group returns a one-op group
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      if (cmd === 'undo_page_group')
        return [
          {
            reversed_op: { device_id: 'dev1', seq: 1 },
            reversed_op_type: 'edit_block',
            new_op_ref: { device_id: 'dev1', seq: 2 },
            new_op_type: 'reverse',
            is_redo: false,
          },
        ]
      if (cmd === 'get_block')
        return {
          id: 'PAGE_1',
          block_type: 'page',
          content: 'My Page',
          parent_id: null,
          position: null,
          deleted_at: null,
        }
      return null
    })

    useUndoStore.getState().beginVisit('PAGE_1')
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    await choosePageAction(user, /undo last page action/i)

    await waitFor(() => {
      expect(screen.queryByRole('menu', { name: /page actions/i })).toBeNull()
    })
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('undo_page_group', {
        pageId: 'PAGE_1',
        since: expect.any(Number),
        windowMs: expect.any(Number),
      })
    })
    await waitFor(() => {
      expect(queryClient.getQueryState(keys)?.isInvalidated).toBe(true)
    })
  })

  it('says when nothing is left to undo from this visit, as Ctrl+Z does (#7599)', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        get_properties: () => [],
        get_page_aliases: () => [],
        list_property_defs: () => emptyPage,
        list_tags_for_block: () => [],
        list_inherited_tags_for_block: () => [],
        list_all_tags_in_space: () => [],
        query_by_property: () => emptyPage,
        undo_page_group: () => [],
      }),
    )
    useUndoStore.getState().beginVisit('PAGE_1')
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    await choosePageAction(user, /undo last page action/i)

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(
        'Nothing left to undo from this visit.',
        expect.objectContaining({ action: expect.objectContaining({ label: 'Open history' }) }),
      )
    })
  })
})

// ── Breadcrumb navigation for namespaced pages ──────────────────

describe('PageHeader breadcrumb', () => {
  it('shows breadcrumb for namespaced page title', () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="work/project-alpha/tasks" />)

    const nav = screen.getByRole('navigation', { name: /page breadcrumb/i })
    expect(nav).toBeInTheDocument()

    // The page's own part would lead nowhere new.
    const parts = within(nav).getAllByRole('button')
    expect(parts.map((part) => part.textContent)).toEqual(['work', 'project-alpha'])
    expect(nav).toHaveTextContent('workproject-alpha')
    expect(nav.querySelector('[aria-current="page"]')).toBeNull()
  })

  it('opens the page a crumb stands for in a tab behind, by the middle button and with Ctrl', async () => {
    const pages = [makePageHeading({ id: 'PAGE_WORK', content: 'work' })]
    const answer = mockedInvoke.getMockImplementation()
    mockedInvoke.mockImplementation(async (cmd, args) =>
      cmd === 'list_all_pages_in_space' ? pages : answer?.(cmd, args),
    )
    const user = userEvent.setup()
    renderPageHeader(<PageHeader pageId="PAGE_1" title="work/alpha/tasks" />)
    const openInBackgroundTab = vi.fn()
    act(() => {
      useTabsStore.setState({ openInBackgroundTab })
    })
    const crumb = (name: string) => screen.getByRole('button', { name })

    fireEvent(crumb('work'), new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    await waitFor(() => expect(openInBackgroundTab).toHaveBeenCalledTimes(1))
    await user.keyboard('{Control>}')
    await user.click(crumb('work'))
    await waitFor(() => expect(openInBackgroundTab).toHaveBeenCalledTimes(2))
    expect(openInBackgroundTab.mock.calls.map(([id]) => id)).toEqual(['PAGE_WORK', 'PAGE_WORK'])
  })

  it('leaves bold, italic and underline out of the title', () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)
    const title = screen.getByRole('textbox', { name: t('pageHeader.pageTitle') })
    for (const key of ['b', 'i', 'U']) {
      expect(fireEvent.keyDown(title, { key, ctrlKey: true })).toBe(false)
      expect(fireEvent.keyDown(title, { key, metaKey: true })).toBe(false)
      expect(fireEvent.keyDown(title, { key })).toBe(true)
    }
    // The B key of a Russian keyboard.
    expect(fireEvent.keyDown(title, { key: 'и', code: 'KeyB', ctrlKey: true })).toBe(false)
    expect(fireEvent.keyDown(title, { key: 'z', ctrlKey: true })).toBe(true)
  })

  // Slashes are replaced with the canonical chevron separator from
  // the shared Breadcrumb primitive. Verify the chevron is present and no
  // visible `/` glyph remains in the bar.
  it('uses chevron separators between segments (not slashes)', () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="work/project-alpha/tasks" />)
    const nav = screen.getByRole('navigation', { name: /page breadcrumb/i })

    const seps = nav.querySelectorAll('[data-slot="breadcrumb-separator"]')
    // Between the two folders the page is in (no home in PageHeader).
    expect(seps.length).toBe(1)

    // Each separator is the mocked ChevronRight stub (svg with the testid).
    for (const sep of seps) {
      expect(sep.getAttribute('data-testid')).toBe('chevron-right')
    }

    // The bar must not render `/` as a visible separator.
    expect(nav.textContent ?? '').not.toContain('/')
  })

  it.each(['Simple Page', 'https://example.com'])('does not show one for %s', (title) => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title={title} />)

    expect(screen.queryByRole('navigation', { name: /page breadcrumb/i })).not.toBeInTheDocument()
  })

  it('follows the title', () => {
    const header = (title: string) => (
      <TooltipProvider>
        <PageBlockContext.Provider value={pageStore}>
          <PageHeader pageId="PAGE_1" title={title} />
        </PageBlockContext.Provider>
      </TooltipProvider>
    )
    const { rerender } = render(header('work/tasks'))
    rerender(header('home/chores'))
    expect(screen.getByRole('button', { name: 'home' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'work' })).toBeNull()
  })

  it('stands above the title', () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="work/tasks" />)

    const nav = screen.getByRole('navigation', { name: /page breadcrumb/i })
    const title = screen.getByRole('textbox', { name: t('pageHeader.pageTitle') })
    expect(nav.compareDocumentPosition(title)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('opens the folder a crumb stands for, by its whole path', async () => {
    const user = userEvent.setup()
    renderPageHeader(<PageHeader pageId="PAGE_1" title="work/project-alpha/tasks" />)

    await user.click(screen.getByRole('button', { name: 'project-alpha' }))

    await waitFor(() => expect(useNavigationStore.getState().currentView).toBe('pages'))
    expect(
      selectPageFiltersForSpace(
        usePageBrowserFiltersStore.getState(),
        useSpaceStore.getState().currentSpaceId,
      ),
    ).toContainEqual(expect.objectContaining({ pattern: 'work/project-alpha/*' }))
  })

  it('opens a folder behind the … of a deep path', async () => {
    const user = userEvent.setup()
    renderPageHeader(<PageHeader pageId="PAGE_1" title="a/b/c/d/e/f/g" />)

    await user.click(screen.getByRole('button', { name: t('breadcrumb.showHidden') }))
    await user.click(await screen.findByRole('menuitem', { name: 'b' }))

    await waitFor(() => expect(useNavigationStore.getState().currentView).toBe('pages'))
    expect(
      selectPageFiltersForSpace(
        usePageBrowserFiltersStore.getState(),
        useSpaceStore.getState().currentSpaceId,
      ),
    ).toContainEqual(expect.objectContaining({ pattern: 'a/b/*' }))
  })

  it('a11y: no violations with breadcrumb', async () => {
    const { container } = renderPageHeader(
      <PageHeader pageId="PAGE_1" title="work/project-alpha/tasks" />,
    )

    await waitFor(
      async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })
})

// ── Kebab menu ─────────────────────────────────────────────────────

describe('PageHeader kebab menu (#639)', () => {
  it('ends in how long the page is', async () => {
    const user = userEvent.setup()
    pageStore.setState({
      blocks: [makeBlock({ id: 'A', content: 'one two' }), makeBlock({ id: 'B', content: '- x' })],
    })
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)
    await user.click(screen.getByRole('button', { name: t('pageHeader.pageActions') }))
    const menu = await screen.findByRole('menu', { name: t('pageHeader.pageActions') })
    expect(menu).toHaveTextContent(/3 words · 2 blocks$/)
  })

  it('Open outline opens the outline sheet, and closing it returns focus to the kebab', async () => {
    const user = userEvent.setup()
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    await choosePageAction(user, /open outline/i)
    expect(await screen.findByRole('dialog', { name: t('outline.title') })).toBeInTheDocument()

    await user.keyboard('{Escape}')

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: t('outline.title') })).toBeNull()
    })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /page actions/i })).toHaveFocus()
    })
  })

  it('renders page actions menu button', async () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /page actions/i })).toBeInTheDocument()
    })
  })

  it('shows "Use as template" when page is not a template', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      return null
    })
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))

    expect(await screen.findByText(/Use as template/i)).toBeInTheDocument()
  })

  it('shows "Stop using as template" when page is a template', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties')
        return [
          {
            key: 'template',
            value_text: 'true',
            value_num: null,
            value_date: null,
            value_ref: null,
          },
        ]
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      return null
    })
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))

    expect(await screen.findByText(/Stop using as template/i)).toBeInTheDocument()
    // With no tag and no property to show, the row under the title is there for this.
    expect(screen.getByText(t('templates.pageIndicator'))).toBeInTheDocument()
  })

  it('shows "Set as journal template" when page is not a journal template', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      return null
    })
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))

    expect(await screen.findByText(/Set as journal template/i)).toBeInTheDocument()
  })

  it('shows "Remove journal template" when page is a journal template', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties')
        return [
          {
            key: 'journal-template',
            value_text: 'true',
            value_num: null,
            value_date: null,
            value_ref: null,
          },
        ]
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      return null
    })
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))

    expect(await screen.findByText(/Remove journal template/i)).toBeInTheDocument()
  })

  it('toggles template property on click', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      if (cmd === 'set_property') return null
      return null
    })
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText(/Use as template/i))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'PAGE_1',
        key: 'template',
        value: {
          value_text: 'true',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
    })
  })

  it('shows Copy as Markdown option', async () => {
    const user = userEvent.setup()
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByRole('menuitem', { name: t('pageHeader.exportMenu') }))

    expect(await screen.findByText(/Copy as Markdown/i)).toBeInTheDocument()
  })

  it('shows the Move to Trash option', async () => {
    const user = userEvent.setup()
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))

    expect(await screen.findByText(/^Move to Trash$/)).toBeInTheDocument()
  })
})

// ── Kebab menu reorganization ─────────────────────────

describe('PageHeader kebab menu reorganization (/H12)', () => {
  it('alias section hidden when no aliases exist', async () => {
    setupTagMock([])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    await waitFor(() => {
      expect(screen.queryByText('Also known as:')).not.toBeInTheDocument()
    })
  })

  it('tag section hidden when no tags exist', () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    expect(screen.queryByRole('button', { name: /add tag/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /remove tag/i })).not.toBeInTheDocument()
  })

  it('kebab menu shows "Add alias", "Add tag", "Properties…" items', async () => {
    const user = userEvent.setup()
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))

    expect(await screen.findByText('Add alias')).toBeInTheDocument()
    expect(screen.getByText('Add tag')).toBeInTheDocument()
    expect(screen.getByText('Properties…')).toBeInTheDocument()
  })

  it('clicking kebab "Add alias" shows alias editor', async () => {
    const user = userEvent.setup()
    setupTagMock([])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Open kebab and click "Add alias"
    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText('Add alias'))

    // Alias editing form should appear
    await waitFor(() => {
      expect(screen.getByLabelText('New alias input')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /done/i })).toBeInTheDocument()
    })
  })

  it('clicking kebab "Add tag" shows tag picker', async () => {
    const user = userEvent.setup()
    setupTagMock([])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Open kebab and click "Add tag"
    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText('Add tag'))

    // Tag picker should appear
    await waitFor(() => {
      expect(screen.getByLabelText('Tag picker')).toBeInTheDocument()
    })
  })

  it.each([
    ['shows the tags, scrolled away, for the picker beside them', false, 0],
    ['leaves the page where it is on a phone, whose picker is a sheet', true, 300],
  ])('"Add tag" %s', async (_what, phone, scrollTop) => {
    const width = window.innerWidth
    vi.mocked(useIsTouch).mockReturnValue(phone)
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: phone ? 390 : width })
    onTestFinished(() => {
      vi.mocked(useIsTouch).mockReturnValue(false)
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    })
    const user = userEvent.setup()
    setupTagMock([])
    renderPageHeader(
      <ViewHeaderOutletProvider>
        <HeaderBarSlot />
        <main id="main-content">
          <ViewHeaderOutletSlot insideScroller />
        </main>
        <PageHeader pageId="PAGE_1" title="My Page" />
      </ViewHeaderOutletProvider>,
    )
    const view = document.getElementById('main-content') as HTMLElement
    view.scrollTop = 300
    await choosePageAction(user, /^add tag$/i)
    expect(await screen.findByLabelText('Tag picker')).toBeInTheDocument()
    expect(view.scrollTop).toBe(scrollTop)
  })

  it('"Add tag" goes by the layout there is now, after a phone’s became a desktop’s', async () => {
    const width = window.innerWidth
    const layout = (phone: boolean) => {
      vi.mocked(useIsTouch).mockReturnValue(phone)
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: phone ? 390 : width,
      })
    }
    onTestFinished(() => {
      layout(false)
    })
    const user = userEvent.setup()
    setupTagMock([])
    const page = (title: string) => (
      <TooltipProvider>
        <PageBlockContext.Provider value={pageStore}>
          <ViewHeaderOutletProvider>
            <HeaderBarSlot />
            <main id="main-content">
              <ViewHeaderOutletSlot insideScroller />
            </main>
            <PageHeader pageId="PAGE_1" title={title} />
          </ViewHeaderOutletProvider>
        </PageBlockContext.Provider>
      </TooltipProvider>
    )
    layout(true)
    const { rerender } = render(page('My Page'))
    layout(false)
    act(() => void window.dispatchEvent(new Event('resize')))
    rerender(page('My page'))
    const view = document.getElementById('main-content') as HTMLElement
    view.scrollTop = 300
    await choosePageAction(user, /^add tag$/i)
    expect(await screen.findByLabelText('Tag picker')).toBeInTheDocument()
    expect(view.scrollTop).toBe(0)
  })

  it('an open menu holds the actions beside the title until it closes', async () => {
    let titleShown = (_shown: boolean): void => {}
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: IntersectionObserverCallback) {
          titleShown = (isIntersecting) =>
            act(() => callback([{ isIntersecting } as IntersectionObserverEntry], this as never))
        }
        observe() {}
        disconnect() {}
      },
    )
    onTestFinished(() => {
      vi.unstubAllGlobals()
      focusVisible.mockRestore()
    })
    // As a click leaves the menu's button in a browser; a focus that shows would hold them too.
    const focusVisible = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
      this: Element,
      selector,
    ) {
      return selector !== ':focus-visible' && this.closest(selector) === this
    })
    const user = userEvent.setup()
    renderPageHeader(
      <ViewHeaderOutletProvider>
        <header data-testid="bar">
          <HeaderBarSlot />
        </header>
        <ViewHeaderOutletSlot insideScroller />
        <input aria-label="Elsewhere" />
        <PageHeader
          pageId="PAGE_1"
          title="My Page"
          onEditSource={() =>
            void Promise.resolve().then(() => screen.getByLabelText('Elsewhere').focus())
          }
        />
      </ViewHeaderOutletProvider>,
    )
    const inBar = () =>
      screen.getByTestId('bar').contains(document.querySelector('[data-testid="star-icon"]'))
    await user.click(screen.getByRole('button', { name: /page actions/i }))
    expect(await screen.findByRole('menu', { name: /page actions/i })).toBeInTheDocument()
    titleShown(false)
    expect(inBar()).toBe(false)
    // A row that takes the focus elsewhere: back on the menu's button, the keyboard would hold them.
    await user.click(screen.getByRole('menuitem', { name: t('pageSource.edit') }))
    await waitFor(() => expect(inBar()).toBe(true))
  })

  it.each([
    ['ends with its button beside the title, at the window’s right', true, 'end'],
    ['starts with its button in the bar', false, 'start'],
  ])('the menu %s', async (_what, shown, align) => {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        readonly callback: IntersectionObserverCallback
        constructor(callback: IntersectionObserverCallback) {
          this.callback = callback
        }
        observe() {
          this.callback([{ isIntersecting: shown } as IntersectionObserverEntry], this as never)
        }
        disconnect() {}
      },
    )
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    const user = userEvent.setup()
    renderPageHeader(
      <ViewHeaderOutletProvider>
        <HeaderBarSlot />
        <ViewHeaderOutletSlot insideScroller />
        <PageHeader pageId="PAGE_1" title="My Page" />
      </ViewHeaderOutletProvider>,
    )
    await user.click(screen.getByRole('button', { name: /page actions/i }))
    const menu = await screen.findByRole('menu', { name: /page actions/i })
    expect(menu.closest('[data-align]')).toHaveAttribute('data-align', align)
  })

  // ⋮ › Properties… opens the page's properties whether or not it has any.
  it('kebab "Properties…" opens the properties dialog on a page with none, which shows no chip', async () => {
    const user = userEvent.setup()
    setupTagMock(['TAG_1'])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)
    await screen.findByText('urgent')
    expect(screen.queryByRole('button', { name: /^Properties/ })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText('Properties…'))

    const dialog = await screen.findByRole('dialog', { name: 'Properties' })
    expect(within(dialog).getByRole('button', { name: 'Add property' })).toBeInTheDocument()
  })

  // The collapsible under the tags is gone: a chip ends the tags row.
  it('a page with properties ends its tags row with a "Properties N" chip that opens the dialog', async () => {
    const user = userEvent.setup()
    setupTagMock([])
    const tagMock = mockedInvoke.getMockImplementation()
    mockedInvoke.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'get_properties')
        return [
          {
            key: 'status',
            value_text: 'active',
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        ]
      return tagMock?.(cmd, args)
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    const chip = await screen.findByRole('button', { name: 'Properties 1' })
    const addTag = screen.getByRole('button', { name: /add tag/i })
    expect(addTag.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.querySelector('.page-property-table')).not.toBeInTheDocument()

    await user.click(chip)

    const dialog = await screen.findByRole('dialog', { name: 'Properties' })
    expect(
      within(dialog).getByLabelText(t('pageProperty.valueLabel', { key: 'Status' })),
    ).toHaveValue('active')
  })

  it.each([
    { held: ['bookmark'], chip: null },
    { held: ['bookmark', 'status'], chip: 'Properties 1' },
  ])('counts none of the keys the app keeps: $held', async ({ held, chip }) => {
    setupTagMock(['TAG_1'])
    const tagMock = mockedInvoke.getMockImplementation()
    mockedInvoke.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'get_properties')
        return held.map((key) => ({
          key,
          value_text: null,
          value_num: 1,
          value_date: null,
          value_ref: null,
          value_bool: null,
        }))
      return tagMock?.(cmd, args)
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)
    await screen.findByText('urgent')
    await waitFor(() =>
      expect(queryClient.getQueryData(pagePropertiesQueryKey('PAGE_1'))).toHaveLength(held.length),
    )

    const chips = screen.queryAllByRole('button', { name: /^Properties/ })
    expect(chips.map((c) => c.textContent)).toEqual(chip === null ? [] : [expect.anything()])
    if (chip !== null) expect(chips[0]).toHaveAccessibleName(chip)
  })

  it('aliases shown when aliases exist', async () => {
    setupTagMock([], ['my-alias'])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    await waitFor(() => {
      expect(screen.getByText('Also known as:')).toBeInTheDocument()
      expect(screen.getByText('my-alias')).toBeInTheDocument()
    })
  })

  it('tags shown when tags exist', async () => {
    setupTagMock(['TAG_1'])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    await waitFor(() => {
      expect(screen.getByText('urgent')).toBeInTheDocument()
    })
  })
})

// ── Error path tests ──────────────────────────────────────────────────────

describe('PageHeader error paths', () => {
  it('undo_page_group rejection is handled gracefully (no crash, nothing to redo)', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      if (cmd === 'undo_page_group') throw new Error('backend undo failed')
      return null
    })

    useUndoStore.getState().beginVisit('PAGE_1')
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)
    await choosePageAction(user, /undo last page action/i)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('undo_page_group', {
        pageId: 'PAGE_1',
        since: expect.any(Number),
        windowMs: expect.any(Number),
      })
    })

    // Nothing was undone, so there is nothing to redo.
    expect(useUndoStore.getState().canRedo('PAGE_1')).toBe(false)
  })

  it('redo_page_op rejection is handled gracefully (redo stack restored)', async () => {
    const user = userEvent.setup()

    // Set up redo stack so redo is available
    useUndoStore.setState({
      pages: new Map([
        [
          'PAGE_1',
          {
            undoStack: [],
            redoStack: [{ device_id: 'dev1', seq: 1 }],
            redoGroupSizes: [1],
          },
        ],
      ]),
    })

    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      if (cmd === 'redo_page_op') throw new Error('backend redo failed')
      return null
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)
    await choosePageAction(user, /redo last page action/i)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('redo_page_op', {
        undoDeviceId: 'dev1',
        undoSeq: 1,
      })
    })

    // Store catches error and rolls back — redo stack should be restored
    const pageState = useUndoStore.getState().pages.get('PAGE_1')
    expect(pageState?.redoStack).toHaveLength(1)
  })

  it('toggle template on rejection shows error toast', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      if (cmd === 'set_property') throw new Error('backend error')
      return null
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText(/Use as template/i))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('Failed to update template status')
    })
  })

  it('toggle template off rejection shows error toast', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties')
        return [
          {
            key: 'template',
            value_text: 'true',
            value_num: null,
            value_date: null,
            value_ref: null,
          },
        ]
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      if (cmd === 'delete_property') throw new Error('backend error')
      return null
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText(/Stop using as template/i))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('Failed to update template status')
    })
  })

  it('toggle journal template rejection shows error toast', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      if (cmd === 'set_property') throw new Error('backend error')
      return null
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText(/Set as journal template/i))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('Failed to update journal template')
    })
  })

  it('Copy as Markdown shows the copied toast', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      if (cmd === 'export_page_markdown') return '# Test\n'
      return null
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByRole('menuitem', { name: t('pageHeader.exportMenu') }))
    await user.click(await screen.findByText(/Copy as Markdown/i))

    await waitFor(() => {
      expect(mockedToastSuccess).toHaveBeenCalledWith('Markdown copied to clipboard')
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()
  })

  it('export_page_markdown rejection shows error toast', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      if (cmd === 'export_page_markdown') throw new Error('backend error')
      return null
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByRole('menuitem', { name: t('pageHeader.exportMenu') }))
    await user.click(await screen.findByText(/Copy as Markdown/i))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('Export failed')
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()
  })

  it('delete_block rejection shows error toast and leaves the tabs alone', async () => {
    const user = userEvent.setup()
    const tabsBefore = useTabsStore.getState().tabs

    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      if (cmd === 'delete_block') throw new Error('backend error')
      return null
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    // Open kebab, click "Move to Trash" to open confirmation dialog
    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText(/^Move to Trash$/))

    // Confirm in the alert dialog
    const confirmBtn = await screen.findByRole('button', { name: 'Move to Trash' })
    await user.click(confirmBtn)

    // Part A — the delete flow now routes through
    // `usePageDeleteAction`, which surfaces a Retry action on failure.
    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(
        'Could not move the page to Trash',
        expect.objectContaining({
          action: expect.objectContaining({ label: 'Retry' }),
        }),
      )
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()
    expect(useTabsStore.getState().tabs).toBe(tabsBefore)
  })

  it('get_page_aliases rejection on mount shows error toast', async () => {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') throw new Error('backend error')
      return null
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('Failed to load aliases')
    })
  })

  it('set_page_aliases rejection when adding alias shows error toast', async () => {
    const user = userEvent.setup()
    setupTagMock([], ['existing-alias'])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Wait for aliases to render, then enter edit mode
    await waitFor(() => {
      expect(screen.getByText('existing-alias')).toBeInTheDocument()
    })
    await user.click(screen.getByRole('button', { name: /edit/i }))

    // Override mock to reject set_page_aliases while keeping others working
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'set_page_aliases') throw new Error('backend error')
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return ['existing-alias']
      return null
    })

    // Type a new alias and submit
    const aliasInput = screen.getByLabelText('New alias input')
    await user.type(aliasInput, 'new-alias')
    await user.click(screen.getByRole('button', { name: /^add$/i }))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('Failed to update aliases')
    })
  })

  it('set_page_aliases rejection when removing alias shows error toast', async () => {
    const user = userEvent.setup()
    setupTagMock([], ['alias-a', 'alias-b'])

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    // Wait for aliases to render
    await waitFor(() => {
      expect(screen.getByText('alias-a')).toBeInTheDocument()
    })

    // Enter edit mode
    await user.click(screen.getByRole('button', { name: /edit/i }))

    // Override mock to reject set_page_aliases
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'set_page_aliases') throw new Error('backend error')
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return ['alias-a', 'alias-b']
      return null
    })

    // Remove alias-a
    await user.click(screen.getByRole('button', { name: /remove alias alias-a/i }))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('Failed to update aliases')
    })
  })
})

// ── Keyboard shortcut for export ────────────────────────────────

describe('PageHeader export keyboard shortcut', () => {
  it('Ctrl+Shift+E triggers export', async () => {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      if (cmd === 'export_page_markdown') return '# My Page\n\nSome content'
      return null
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    useCommandPaletteStore.getState().open$()
    // Simulate Ctrl+Shift+E
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'E',
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    )

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('export_page_markdown', {
        pageId: 'PAGE_1',
      })
    })
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })
})

// ── Show in graph ────────────────────────────────────────

describe('PageHeader show in graph', () => {
  beforeEach(() => {
    localStorage.removeItem('agaric:graph-local:SPACE_PERSONAL')
    // The outer beforeEach seeds the tab before switching space, and the first
    // switch swaps in that space's (empty) tabs: re-seed so the page is open.
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [{ pageId: 'PAGE_1', title: 'My Page' }], label: 'My Page' }],
      activeTabIndex: 0,
    })
  })

  it('the page-actions item opens the graph in local mode for the active space', async () => {
    const user = userEvent.setup()
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    await choosePageAction(user, /^show in graph/i)

    expect(useNavigationStore.getState().currentView).toBe('graph')
    expect(readPreference(PREFERENCES.graphLocal, SEED_IDS.SPACE_PERSONAL).active).toBe(true)
  })

  it('Ctrl+Shift+G does the same from anywhere on the page, and closes the palette over it', () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)
    useCommandPaletteStore.getState().open$()

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'G', ctrlKey: true, shiftKey: true, bubbles: true }),
    )

    expect(useNavigationStore.getState().currentView).toBe('graph')
    expect(readPreference(PREFERENCES.graphLocal, SEED_IDS.SPACE_PERSONAL).active).toBe(true)
    expect(useCommandPaletteStore.getState().open).toBe(false)
  })
})

// ── Export rewrites attachment refs before copying ────────

describe('PageHeader export rewrites attachment refs before copying', () => {
  const attId = '01HZX9P3QABCDEF0123456789'
  const rawMarkdown = `![shot](attachment:${attId})`

  function mockInvokeWithAttachment() {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      if (cmd === 'export_page_markdown') return rawMarkdown
      if (cmd === 'read_attachment_meta') {
        return {
          id: attId,
          block_id: 'B1',
          filename: 'shot.png',
          mime_type: 'image/png',
          size_bytes: 3,
          fs_path: 'x',
          created_at: 0,
          content_hash: null,
        }
      }
      return null
    })
  }

  it('kebab menu "Copy as Markdown" copies markdown with no dead attachment: refs', async () => {
    const user = userEvent.setup()
    mockInvokeWithAttachment()

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByRole('menuitem', { name: t('pageHeader.exportMenu') }))
    await user.click(await screen.findByText(/Copy as Markdown/i))

    await waitFor(() => {
      expect(mockedWriteText).toHaveBeenCalledWith('![shot](shot.png)')
    })
    const copied = mockedWriteText.mock.calls[0]?.[0]
    expect(copied).not.toContain('attachment:')
  })

  it('Ctrl+Shift+E shortcut copies markdown with no dead attachment: refs', async () => {
    mockInvokeWithAttachment()

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'E',
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    )

    await waitFor(() => {
      expect(mockedWriteText).toHaveBeenCalledWith('![shot](shot.png)')
    })
    const copied = mockedWriteText.mock.calls[0]?.[0]
    expect(copied).not.toContain('attachment:')
  })
})

// ── Export flushes a pending draft before reading content ──

describe('PageHeader export flushes the active draft first (#2969)', () => {
  function mockInvokeForExport(markdown: string) {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      if (cmd === 'export_page_markdown') return markdown
      return null
    })
  }

  it('awaits flushActiveDraft before reading page markdown via the kebab menu export', async () => {
    const user = userEvent.setup()
    const order: string[] = []
    mockedFlushActiveDraft.mockImplementation(async () => {
      order.push('flush')
    })
    mockInvokeForExport('# fresh content')
    // Wrap the already-mocked `export_page_markdown` to also record order,
    // without disturbing the other command branches set up above.
    const baseImpl = mockedInvoke.getMockImplementation()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'export_page_markdown') order.push('export')
      return baseImpl?.(cmd, args)
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByRole('menuitem', { name: t('pageHeader.exportMenu') }))
    await user.click(await screen.findByText(/Copy as Markdown/i))

    await waitFor(() => {
      expect(mockedWriteText).toHaveBeenCalledWith('# fresh content')
    })
    expect(mockedFlushActiveDraft).toHaveBeenCalled()
    expect(order).toEqual(['flush', 'export'])
  })

  it('awaits flushActiveDraft before reading page markdown via the Ctrl+Shift+E shortcut', async () => {
    const order: string[] = []
    mockedFlushActiveDraft.mockImplementation(async () => {
      order.push('flush')
    })
    mockInvokeForExport('# fresh content')
    const baseImpl = mockedInvoke.getMockImplementation()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'export_page_markdown') order.push('export')
      return baseImpl?.(cmd, args)
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'E',
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    )

    await waitFor(() => {
      expect(mockedWriteText).toHaveBeenCalledWith('# fresh content')
    })
    expect(mockedFlushActiveDraft).toHaveBeenCalled()
    expect(order).toEqual(['flush', 'export'])
  })
})

// ── Edit as Markdown ───────────────────────────────────────

describe('PageHeader Edit as Markdown', () => {
  it('the kebab row calls onEditSource and closes the menu', async () => {
    const user = userEvent.setup()
    const onEditSource = vi.fn()

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" onEditSource={onEditSource} />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByRole('menuitem', { name: t('pageSource.edit') }))

    expect(onEditSource).toHaveBeenCalledOnce()
    await waitFor(() => {
      expect(screen.queryByRole('menu', { name: /page actions/i })).toBeNull()
    })
  })

  // The source editor focuses its textarea once its load resolves, after the
  // menu has started closing.
  it('closing the menu leaves focus where the row put it', async () => {
    const user = userEvent.setup()
    const elsewhere = document.createElement('textarea')
    document.body.append(elsewhere)
    const focusElsewhereLater = () => {
      void Promise.resolve().then(() => elsewhere.focus())
    }
    try {
      renderPageHeader(
        <PageHeader pageId="PAGE_1" title="Test Page" onEditSource={focusElsewhereLater} />,
      )

      await user.click(screen.getByRole('button', { name: /page actions/i }))
      await user.click(await screen.findByRole('menuitem', { name: t('pageSource.edit') }))
      await waitFor(() => {
        expect(screen.queryByRole('menu', { name: /page actions/i })).toBeNull()
      })
      // Radix hands focus back on a zero-delay timer once the menu unmounts.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

      expect(elsewhere).toHaveFocus()
    } finally {
      elsewhere.remove()
    }
  })

  it('closing the menu with Escape returns focus to the kebab', async () => {
    const user = userEvent.setup()
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" onEditSource={vi.fn()} />)
    const kebab = screen.getByRole('button', { name: /page actions/i })

    await user.click(kebab)
    const menu = await screen.findByRole('menu', { name: /page actions/i })
    await waitFor(() => {
      expect(within(menu).getAllByRole('menuitem')[0]).toHaveFocus()
    })
    await user.keyboard('{Escape}')

    await waitFor(() => {
      expect(kebab).toHaveFocus()
    })
  })

  it('offers no "Edit as Markdown" row without onEditSource', async () => {
    const user = userEvent.setup()

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test Page" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    const menu = await screen.findByRole('menu', { name: /page actions/i })
    expect(within(menu).queryByRole('menuitem', { name: t('pageSource.edit') })).toBeNull()
  })
})

// ── Star / favourite button ──────────────────────────────────────

describe('PageHeader star button', () => {
  it('renders star button', () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    const starBtn = screen.getByRole('button', { name: /bookmark this page/i })
    expect(starBtn).toBeInTheDocument()
  })

  it('toggles star on click', async () => {
    const user = userEvent.setup()
    const held = new Map<string, number>()
    const headerDefaults = mockedInvoke.getMockImplementation()
    mockedInvoke.mockImplementation(
      mockInvokeCommands(bookmarkInvokeHandlers(held), {
        fallback: async (cmd, args) => headerDefaults?.(cmd, args as InvokeArgs),
      }),
    )

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    const starBtn = screen.getByRole('button', { name: /bookmark this page/i })
    await user.click(starBtn)

    // `useStarredPages` writes the page's `bookmark` property.
    await waitFor(() => expect([...held]).toEqual([['PAGE_1', 1]]))
  })

  it('shows filled star when page is starred', async () => {
    seedBookmarks(SEED_IDS.SPACE_PERSONAL, new Map([['PAGE_1', 1]]))

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    const starBtn = await screen.findByRole('button', { name: /remove this page from bookmarks/i })
    expect(starBtn).toBeInTheDocument()

    const starIcon = screen.getByTestId('star-icon')
    expect(starIcon).toHaveAttribute('fill', 'currentColor')
  })
})

// ── Rich title rendering ──────────────────────────────────────────

describe('PageHeader rich title rendering', () => {
  const BLOCK_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV'

  it('plain text title renders as contentEditable', () => {
    setupTagMock([])
    renderPageHeader(<PageHeader pageId="PAGE_1" title="Plain Title" />)

    const titleEl = screen.getByRole('textbox', { name: /page title/i })
    expect(titleEl).toHaveAttribute('contenteditable')
    expect(titleEl).toHaveTextContent('Plain Title')
  })

  it('title with [[ULID]] renders without contentEditable in display mode', () => {
    setupTagMock([])
    useResolveStore.setState({
      cache: new Map([[BLOCK_ID, { title: 'Linked Page', deleted: false, resolved: true }]]),
      version: 1,
      _preloaded: false,
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title={`See [[${BLOCK_ID}]]`} />)

    const titleEl = screen.getByRole('textbox', { name: /page title/i })
    expect(titleEl).not.toHaveAttribute('contenteditable')
  })

  it('clicking rich display transitions to edit mode', async () => {
    const user = userEvent.setup()
    setupTagMock([])
    useResolveStore.setState({
      cache: new Map([[BLOCK_ID, { title: 'Linked Page', deleted: false, resolved: true }]]),
      version: 1,
      _preloaded: false,
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title={`See [[${BLOCK_ID}]]`} />)

    const titleEl = screen.getByRole('textbox', { name: /page title/i })
    expect(titleEl).not.toHaveAttribute('contenteditable')

    await user.click(titleEl)

    await waitFor(() => {
      const editEl = screen.getByRole('textbox', { name: /page title/i })
      expect(editEl).toHaveAttribute('contenteditable')
    })
  })

  it('a11y: no violations with rich title display', async () => {
    setupTagMock([])
    useResolveStore.setState({
      cache: new Map([[BLOCK_ID, { title: 'Linked Page', deleted: false, resolved: true }]]),
      version: 1,
      _preloaded: false,
    })

    const { container } = renderPageHeader(
      <PageHeader pageId="PAGE_1" title={`See [[${BLOCK_ID}]]`} />,
    )

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })
})

// PageHeader used to render its content inside a `sticky top-0`
// wrapper div. It's now hoisted to the App-level outlet via <ViewHeader>.
// The header's children (title editor, star button, etc.) must still render
// (via ViewHeader's inline fallback) but the stale sticky classes must be
// gone from the component's subtree.
describe('PageHeader  header outlet migration', () => {
  it('no sticky top-0 wrapper but header content still renders', () => {
    const { container } = renderPageHeader(<PageHeader pageId="PAGE_1" title="Hoist test" />)
    // The title editor (inside the old header wrapper) still renders.
    expect(screen.getByRole('textbox', { name: /page title/i })).toBeInTheDocument()
    // The old sticky wrapper is gone.
    const sticky = container.querySelector('.sticky.top-0')
    expect(sticky).toBeNull()
  })
})

// ── Move to space ──────────────────────────────────────
//
// The kebab menu learns a new entry that reveals a sub-menu of every
// space except the current one. Selecting a target previews the move and
// calls `moveBlocksToSpace` (#5841 S0.6) and fires a success toast. The
// entry is hidden when the page itself is a space block (spaces can't
// be nested inside other spaces).

describe('PageHeader, asked by the command palette', () => {
  const BLOCK_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
  const ask = (action: PageAction) => act(async () => requestPageAction(action))
  beforeEach(() => setupTagMock([]))

  it.each(['Roadmap', `See [[${BLOCK_ID}]]`])('puts the caret in the title %j', async (title) => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title={title} />)
    await ask('rename')
    await waitFor(() => {
      const field = screen.getByRole('textbox', { name: 'Page title' })
      expect(field).toHaveAttribute('contenteditable')
      expect(field).toHaveFocus()
    })
  })

  it.each([
    ['add-alias', () => screen.findByLabelText('New alias input')],
    ['add-tag', () => screen.findByPlaceholderText('Search or create tag...')],
    ['properties', () => screen.findByRole('dialog', { name: 'Properties' })],
    ['set-icon', () => screen.findByRole('dialog', { name: 'Page icon' })],
    ['outline', () => screen.findByRole('dialog', { name: 'Outline' })],
    ['delete', () => screen.findByRole('alertdialog')],
  ] as const)('opens what the menu row opens for %s', async (action, shown) => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)
    await ask(action)
    expect(await shown()).toBeInTheDocument()
  })

  it('folds and unfolds the headings, on a page that has some', async () => {
    const asked = vi.fn((e: Event) => (e as CustomEvent<FoldHeadingsRequest>).detail)
    window.addEventListener(FOLD_HEADINGS_EVENT, asked)
    onTestFinished(() => window.removeEventListener(FOLD_HEADINGS_EVENT, asked))
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)
    // What the palette offers the two rows by.
    expect(document.querySelector('[data-folds-headings="true"]')).toBeNull()
    await ask('fold-headings')
    expect(asked).not.toHaveBeenCalled()

    act(() => pageStore.setState({ blocks: [makeBlock({ id: 'H', content: '# Head' })] }))
    expect(document.querySelector('[data-folds-headings="true"]')).toBeInTheDocument()
    await ask('fold-headings')
    await ask('unfold-headings')
    expect(asked.mock.results.map(({ value }) => value)).toEqual([
      { pageId: 'PAGE_1', fold: true },
      { pageId: 'PAGE_1', fold: false },
    ])
  })

  it('copies the app link', async () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)
    await ask('copy-app-link')
    expect(mockedWriteText).toHaveBeenCalledExactlyOnceWith('agaric://page/PAGE_1')
  })

  it('opens the history of the page', async () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)
    await ask('history')
    expect(useNavigationStore.getState()).toMatchObject({
      currentView: 'history',
      pendingHistoryPage: { id: 'PAGE_1', title: 'My Page' },
    })
  })
})

describe('PageHeader Move to space (Phase 2)', () => {
  /**
   * Install an invoke mock for a page of the current space. Like the backend
   * since #533, `get_properties` carries no `space` row.
   */
  function setupPage(opts: { isSpace?: boolean } = {}): typeof mockedInvoke {
    interface PropertyRow {
      key: string
      value_text: string | null
      value_num: number | null
      value_date: string | null
      value_ref: string | null
    }
    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_all_tags_in_space') return []
      if (cmd === 'list_tags_for_block') return []
      // useBlockTags also fetches inherited tags in parallel; leaving this
      // command unhandled (falls through to the default `return null` below)
      // makes `unwrap()` throw, which the hook logs as "Failed to load tags"
      // — a pre-existing gap in this fixture that #2785's new test below
      // would otherwise misattribute to the move-to-space fix.
      if (cmd === 'list_inherited_tags_for_block') return []
      if (cmd === 'get_properties') {
        const props: PropertyRow[] = []
        if (opts.isSpace) {
          props.push({
            key: 'is_space',
            value_text: 'true',
            value_num: null,
            value_date: null,
            value_ref: null,
          })
        }
        return props
      }
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      if (cmd === 'preview_space_move') return []
      if (cmd === 'move_blocks_to_space') {
        const record = args as Record<string, unknown> | undefined
        return withOps({ moved: (record?.['blockIds'] as string[] | undefined)?.length ?? 0 })
      }
      return null
    })
    return mockedInvoke
  }

  it('renders the "Move to space" menu item when the page is a regular page', async () => {
    const user = userEvent.setup()
    setupPage()

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))

    expect(await screen.findByText(/Move to space/i)).toBeInTheDocument()
  })

  it('hides "Move to space" when the page is itself a space block', async () => {
    const user = userEvent.setup()
    setupPage({ isSpace: true })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Personal" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    // The Export entry is always shown so waiting for it proves the menu
    // rendered to completion before asserting on absence.
    await screen.findByRole('menuitem', { name: t('pageHeader.exportMenu') })

    expect(screen.queryByText(/Move to space/i)).not.toBeInTheDocument()
  })

  // The current space comes from the space store, not a `space`
  // property row the backend no longer returns.
  it('sub-menu lists every space except the current one', async () => {
    const user = userEvent.setup()
    setupPage()

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText(/Move to space/i))

    const submenu = await screen.findByRole('group', { name: /Move to space/i })
    const targets = within(submenu).getAllByRole('menuitem')
    expect(targets.map((item) => item.textContent)).toEqual(['Work'])
  })

  it('hides "Move to space" when the current space is the only one', async () => {
    const user = userEvent.setup()
    setupPage()
    useSpaceStore.setState({
      availableSpaces: [{ id: SEED_IDS.SPACE_PERSONAL, name: 'Personal', accent_color: null }],
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await screen.findByRole('menuitem', { name: t('pageHeader.exportMenu') })

    expect(screen.queryByText(/Move to space/i)).not.toBeInTheDocument()
  })

  // The move is `move_blocks_to_space`, which a lossless move
  // reaches straight after its preview, with no acknowledgement.
  it('click on a target fires move_blocks_to_space and shows the success toast', async () => {
    const user = userEvent.setup()
    setupPage()

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText(/Move to space/i))
    await user.click(await screen.findByRole('menuitem', { name: 'Work' }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('move_blocks_to_space', {
        blockIds: ['PAGE_1'],
        spaceId: SEED_IDS.SPACE_WORK,
        acknowledgedLoss: null,
      })
    })
    await waitFor(() => {
      expect(mockedToastSuccess.mock.calls.map(([message]) => message)).toEqual([
        'Page moved to Work',
      ])
    })
    expect(mockedToastSuccess.mock.calls[0]?.[1]).toHaveProperty('action.label', t('action.undo'))
    expect(mockedAnnounce).not.toHaveBeenCalled()
  })

  it('moves to the space the command palette names', async () => {
    setupPage()
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)
    act(() => requestPageAction('move', SEED_IDS.SPACE_WORK))
    await waitFor(() => {
      expect(mockedToastSuccess.mock.calls.map(([message]) => message)).toEqual([
        'Page moved to Work',
      ])
    })
  })

  // Moving the CURRENTLY-VIEWED page used to reload the
  // per-page block store via `pageStore.getState().load()`, which
  // scopes to the OLD (still-current) space. The backend membership
  // check rejects that stale scope, producing a spurious "Failed to
  // load blocks" error toast on top of the (correct) success toast,
  // and leaving the stale view on screen. The fix closes the page in
  // every tab (as the delete-page flow does) instead of reloading a store
  // scoped to a space the page no longer belongs to.
  it('does not fire "Failed to load blocks" and closes the moved page in every tab (#2785)', async () => {
    const user = userEvent.setup()
    setupPage()
    // Open in two tabs, under another page in the first: popping only the
    // active tab would land on the other one, still showing the moved page.
    useTabsStore.setState({
      tabs: [
        {
          id: '0',
          pageStack: [
            { pageId: 'OTHER', title: 'Other' },
            { pageId: 'PAGE_1', title: 'Test' },
          ],
          label: 'Test',
        },
        { id: '1', pageStack: [{ pageId: 'PAGE_1', title: 'Test' }], label: 'Test' },
      ],
      activeTabIndex: 1,
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText(/Move to space/i))
    await user.click(await screen.findByRole('menuitem', { name: 'Work' }))

    await waitFor(() => {
      expect(mockedToastSuccess.mock.calls.map(([message]) => message)).toEqual([
        'Page moved to Work',
      ])
    })

    // Consistent end state: the page is gone from every tab, the editor
    // shows the page underneath, and no "Failed to load blocks" (or any
    // other) error toast ever fires for this flow.
    expect(useTabsStore.getState().tabs).toEqual([
      { id: '0', pageStack: [{ pageId: 'OTHER', title: 'Other' }], label: 'Other' },
    ])
    expect(useNavigationStore.getState().currentView).toBe('page-editor')
    expect(mockedToastError).not.toHaveBeenCalled()
  })

  // The origin space must stop offering the page under `[[` and
  // render its chips to it broken, without waiting for a space switch.
  it('drops the moved page from the origin picker and renders its chips broken', async () => {
    const user = userEvent.setup()
    setupPage()
    useResolveStore.getState().set('PAGE_1', 'Test', false)
    const changes: NameChange[] = []
    const unsubscribe = subscribeToNameChanges((change) => changes.push(change))
    try {
      renderPageHeader(<PageHeader pageId="PAGE_1" title="Test" />)

      await user.click(screen.getByRole('button', { name: /page actions/i }))
      await user.click(await screen.findByText(/Move to space/i))
      await user.click(await screen.findByRole('menuitem', { name: 'Work' }))

      await waitFor(() => {
        expect(useResolveStore.getState().resolveStatus('PAGE_1')).toBe('deleted')
      })
      expect(changes).toContainEqual({
        kind: 'removed',
        entity: 'page',
        id: 'PAGE_1',
        spaceId: SEED_IDS.SPACE_PERSONAL,
      })
    } finally {
      unsubscribe()
    }
  })

  it('shows error toast when move_blocks_to_space rejects', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      if (cmd === 'preview_space_move') return []
      if (cmd === 'move_blocks_to_space') throw new Error('write failed')
      return null
    })
    useResolveStore.getState().set('PAGE_1', 'Test', false)

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText(/Move to space/i))
    await user.click(await screen.findByRole('menuitem', { name: 'Work' }))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(expect.stringMatching(/Failed to move page/i))
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()
    // Nothing moved, so its chips stay live.
    expect(useResolveStore.getState().resolveStatus('PAGE_1')).toBe('active')
  })

  // The target space already has a page titled alike.
  it('names the clash when the target space holds the title', async () => {
    const user = userEvent.setup()
    const taken = "a page titled 'Test' already exists in this space"
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_blocks') return emptyPage
      if (cmd === 'list_tags_for_block') return []
      if (cmd === 'get_properties') return []
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'get_page_aliases') return []
      if (cmd === 'preview_space_move') return []
      if (cmd === 'move_blocks_to_space') {
        const rejection: AppError = {
          kind: 'validation',
          code: 'DuplicatePageTitle',
          message: taken,
        }
        throw rejection
      }
      return null
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="Test" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText(/Move to space/i))
    await user.click(await screen.findByRole('menuitem', { name: 'Work' }))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(taken)
    })
  })

  it('has no a11y violations with the Move to space sub-menu expanded', async () => {
    const user = userEvent.setup()
    setupPage()

    const { container } = renderPageHeader(<PageHeader pageId="PAGE_1" title="Test" />)

    await user.click(screen.getByRole('button', { name: /page actions/i }))
    await user.click(await screen.findByText(/Move to space/i))
    await screen.findByRole('group', { name: /Move to space/i })

    await waitFor(
      async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })
})

// ── Part A — dedicated delete button + Undo toast ──────────
describe('PageHeader delete from the page-actions menu', () => {
  it('keeps Delete out of the title row: the star is the only inline page action', () => {
    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    expect(screen.getByRole('button', { name: /bookmark this page/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Move to Trash$/ })).toBeNull()
  })

  it('the menu item opens the confirm dialog (one dialog only)', async () => {
    const user = userEvent.setup()

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    await choosePageAction(user, /^Move to Trash$/)

    const headings = await screen.findAllByRole('heading', { name: 'Move “My Page” to the Trash?' })
    expect(headings).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Move to Trash' })).not.toHaveClass('bg-destructive')
  })

  it('cancelling the confirm dialog returns focus to the page-actions kebab', async () => {
    const user = userEvent.setup()

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    await choosePageAction(user, /^Move to Trash$/)
    await user.click(await screen.findByRole('button', { name: /^cancel$/i }))

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull()
    })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /page actions/i })).toHaveFocus()
    })
  })

  it('confirms delete, fires the success toast with an Undo action, and closes the page in every tab', async () => {
    const user = userEvent.setup()
    // Open in two tabs, under another page in the first.
    useTabsStore.setState({
      tabs: [
        {
          id: '0',
          pageStack: [
            { pageId: 'OTHER', title: 'Other' },
            { pageId: 'PAGE_1', title: 'My Page' },
          ],
          label: 'My Page',
        },
        { id: '1', pageStack: [{ pageId: 'PAGE_1', title: 'My Page' }], label: 'My Page' },
      ],
      activeTabIndex: 1,
    })

    renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

    await choosePageAction(user, /^Move to Trash$/)
    const confirmBtn = await screen.findByRole('button', { name: 'Move to Trash' })
    await user.click(confirmBtn)

    // IPC reached the backend with the expected shape.
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('delete_block', { blockId: 'PAGE_1' })
    })

    // Success toast carries an Undo action.
    await waitFor(() => {
      expect(mockedToastSuccess).toHaveBeenCalledWith(
        'Moved “My Page” to Trash',
        expect.objectContaining({
          action: expect.objectContaining({ label: 'Undo' }),
        }),
      )
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()

    expect(useTabsStore.getState().tabs).toEqual([
      { id: '0', pageStack: [{ pageId: 'OTHER', title: 'Other' }], label: 'Other' },
    ])
    expect(useNavigationStore.getState().currentView).toBe('page-editor')
  })

  // The reported bug, end to end: "when deleting a page you should be
  // redirected to the previous route you were in". Assert the view the user
  // actually lands on. Before the fix every one of these landed on `pages`,
  // whatever route the page was opened from.
  it.each(['journal', 'search', 'tags'] as const)(
    'deleting a page opened from %s returns to that view, not the pages list',
    async (origin) => {
      const user = userEvent.setup()

      // Open the page the way the app does: from `origin`, via navigateToPage.
      useTabsStore.setState({ tabs: [{ id: '0', pageStack: [], label: '' }], activeTabIndex: 0 })
      useNavigationStore.setState({ currentView: origin })
      useTabsStore.getState().navigateToPage('PAGE_1', 'My Page')
      expect(useNavigationStore.getState().currentView).toBe('page-editor')

      renderPageHeader(<PageHeader pageId="PAGE_1" title="My Page" />)

      await choosePageAction(user, /^Move to Trash$/)
      await user.click(await screen.findByRole('button', { name: 'Move to Trash' }))

      await waitFor(() => {
        expect(useNavigationStore.getState().currentView).toBe(origin)
      })
    },
  )
})

// The header stays mounted across page navigation, so a change made
// on another page, or by the header's own Undo, has to reach its tag chips.
// The mock sends no change feed, so `invalidateDomains(['names'])` stands in for
// the `names` event a tag's rename or delete sends.
describe('PageHeader tag chips against the real tauri-mock (#5287)', () => {
  const PAGE = SEED_IDS.PAGE_PROJECTS

  beforeEach(() => {
    seedBlocks()
    blockTags.set(PAGE, new Set([SEED_IDS.TAG_WORK]))
    pageStore = createPageBlockStore(PAGE)
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  })

  function headerFor(pageId: string, title: string): React.ReactElement {
    return (
      <TooltipProvider>
        <PageBlockContext.Provider value={pageStore}>
          <PageHeader pageId={pageId} title={title} />
        </PageBlockContext.Provider>
      </TooltipProvider>
    )
  }

  it('deletes the page from the page-actions menu', async () => {
    const user = userEvent.setup()
    render(headerFor(PAGE, 'Projects'))

    await choosePageAction(user, /^Move to Trash$/)
    await user.click(await screen.findByRole('button', { name: 'Move to Trash' }))

    // Soft-deleted (in the trash), not purged, and gone from every active read.
    await waitFor(() => {
      expect(blocks.get(PAGE)?.['deleted_at']).toBeTruthy()
    })
    await expect(async () => dispatch('get_block', { blockId: PAGE })).rejects.toThrow(/not found/)
  })

  it("shows a tag's new name after it is renamed on its own page", async () => {
    const user = userEvent.setup()
    const { rerender } = render(headerFor(PAGE, 'Projects'))
    expect(await screen.findByText('work')).toBeInTheDocument()

    rerender(headerFor(SEED_IDS.TAG_WORK, 'work'))
    const titleEl = screen.getByRole('textbox', { name: /page title/i })
    await user.clear(titleEl)
    await user.type(titleEl, 'project')
    await user.tab()
    await waitFor(() => {
      expect(blocks.get(SEED_IDS.TAG_WORK)?.['content']).toBe('project')
    })
    act(() => invalidateDomains(['names']))

    rerender(headerFor(PAGE, 'Projects'))
    expect(await screen.findByText('project')).toBeInTheDocument()
    expect(screen.queryByText('work')).not.toBeInTheDocument()
  })

  // A tag and its notes page `Tag/<tag>` are renamed together.
  it("carries a rename of a tag's notes page to the tag's name everywhere", async () => {
    const user = userEvent.setup()
    useSpaceStore.setState({
      currentSpaceId: blocks.get(SEED_IDS.TAG_WORK)?.['space_id'] as string,
    })
    const notes = (await dispatch('create_tag_page', { tagId: SEED_IDS.TAG_WORK })) as BlockRow
    render(headerFor(notes.id, 'Tag/work'))

    const titleEl = screen.getByRole('textbox', { name: /page title/i })
    await user.clear(titleEl)
    await user.type(titleEl, 'Tag/project')
    await user.tab()

    await waitFor(() => {
      expect(useResolveStore.getState().resolveTitle(SEED_IDS.TAG_WORK)).toBe('project')
    })
    expect(blocks.get(SEED_IDS.TAG_WORK)?.['content']).toBe('project')
  })

  it('stops offering a tag deleted on its own page', async () => {
    const user = userEvent.setup()
    const { rerender } = render(headerFor(PAGE, 'Projects'))
    expect(await screen.findByText('work')).toBeInTheDocument()

    rerender(headerFor(SEED_IDS.TAG_IDEA, 'idea'))
    await choosePageAction(user, /^Move to Trash$/)
    await user.click(await screen.findByRole('button', { name: 'Move to Trash' }))
    await waitFor(() => {
      expect(blocks.get(SEED_IDS.TAG_IDEA)?.['deleted_at']).toBeTruthy()
    })
    act(() => invalidateDomains(['names']))

    rerender(headerFor(PAGE, 'Projects'))
    await user.click(await screen.findByRole('button', { name: /add tag/i }))
    expect(await screen.findByText('personal')).toBeInTheDocument()
    expect(screen.queryByText('idea')).not.toBeInTheDocument()
  })

  it('drops the chip of a tag the header Undo took back', async () => {
    const user = userEvent.setup()
    render(headerFor(PAGE, 'Projects'))
    expect(await screen.findByText('work')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /add tag/i }))
    await user.click(await screen.findByText('idea'))
    await waitFor(() => {
      expect(blockTags.get(PAGE)?.has(SEED_IDS.TAG_IDEA)).toBe(true)
    })
    expect(await screen.findByText('idea')).toBeInTheDocument()

    await choosePageAction(user, /undo last page action/i)

    await waitFor(() => {
      expect(blockTags.get(PAGE)?.has(SEED_IDS.TAG_IDEA)).toBe(false)
    })
    await waitFor(() => {
      expect(screen.queryByText('idea')).not.toBeInTheDocument()
    })
  })
})
