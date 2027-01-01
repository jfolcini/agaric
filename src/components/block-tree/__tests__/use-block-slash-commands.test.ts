import { invoke } from '@tauri-apps/api/core'
import { act, renderHook } from '@testing-library/react'
import type { TFunction } from 'i18next'
import { createElement, type ReactNode } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { makeBlock, makeBlockRow } from '@/__tests__/fixtures'
import { stubInvoke, type TypedInvokeHandlers } from '@/__tests__/helpers/invoke'
import {
  mergeSlashHandlerTables,
  searchSlashMenu,
  useBlockSlashCommands,
} from '@/components/block-tree/use-block-slash-commands'
import { useSlashCommandDate } from '@/components/block-tree/use-block-slash-commands/useSlashCommandDate'
import { useSlashCommandMarks } from '@/components/block-tree/use-block-slash-commands/useSlashCommandMarks'
import { useSlashCommandProperty } from '@/components/block-tree/use-block-slash-commands/useSlashCommandProperty'
import { useSlashCommandStructural } from '@/components/block-tree/use-block-slash-commands/useSlashCommandStructural'
import { useSlashCommandTemplate } from '@/components/block-tree/use-block-slash-commands/useSlashCommandTemplate'
import { logger } from '@/lib/logger'
import { _resetPropertyKeysCacheForTest } from '@/lib/property-keys-cache'
import {
  RECENT_SLASH_CATEGORY,
  SLASH_COMMANDS,
  searchPropertyKeys,
  searchSlashCommands,
} from '@/lib/slash-commands'
import { insertTemplateBlocks } from '@/lib/template-utils'
import { detectTouch } from '@/lib/touch'
import { useBlockStore } from '@/stores/blocks'
import { createPageBlockStore, PageBlockContext, type PageBlockState } from '@/stores/page-blocks'
import { addRecentCommand, getRecentCommands, RECENT_SLASH_PREFIX } from '@/stores/recent-commands'
import { useUndoStore } from '@/stores/undo'
import { allUndoHolds } from '@/stores/undo-holds'

vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))
vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))
vi.mock('@/editor/markdown-serializer', () => ({
  serialize: vi.fn(() => 'content'),
}))
vi.mock('@/lib/repeat-utils', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/repeat-utils')>()),
  formatRepeatLabel: vi.fn((v: string) => v),
}))
vi.mock('@/lib/touch', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/touch')>()),
  detectTouch: vi.fn(() => false),
}))
vi.mock('@/lib/template-utils', () => ({
  insertTemplateBlocks: vi.fn(async () => ['NEW_1']),
  loadTemplatePagesWithPreview: vi.fn(async () => []),
}))
vi.mock('@/components/editor/BlockTree', () => ({
  guessMimeType: vi.fn(() => 'application/octet-stream'),
}))

const mockedInvoke = vi.mocked(invoke)

let pageStore: StoreApi<PageBlockState>
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(PageBlockContext.Provider, { value: pageStore }, children)

const originalOnNewAction = useUndoStore.getState().onNewAction
afterEach(() => {
  useUndoStore.setState({
    ...useUndoStore.getState(),
    onNewAction: originalOnNewAction,
    pages: new Map(),
  })
})

function makeDefaultParams(overrides?: Partial<Parameters<typeof useBlockSlashCommands>[0]>) {
  return {
    focusedBlockId: 'BLOCK_1' as string | null,
    rootParentId: 'PAGE_1' as string | null,
    pageStore,
    rovingEditor: {
      editor: null,
      mount: vi.fn() as unknown as (blockId: string, markdown: string) => void,
      activeBlockId: 'BLOCK_1' as string | null,
      storedMarkdown: 'hello',
    },
    datePickerCursorPos: { current: undefined as number | undefined },
    setDatePickerMode: vi.fn(),
    setDatePickerOpen: vi.fn(),
    load: vi.fn(async () => {}),
    t: vi.fn((key: string) => key) as unknown as TFunction,
    openQueryBuilder: vi.fn(),
    openEmojiPicker: vi.fn(),
    openPropertyDrawer: vi.fn(),
    openVoiceNoteRecorder: vi.fn(),
    openMeetingDialog: vi.fn(),
    openMoveToPage: vi.fn(),
    ...overrides,
  }
}

/**
 * The commands the slash handlers can reach, each answering what its binding
 * declares; a test overrides the one it is about, and anything else fails by
 * name.
 *
 * The migrated mutations resolve `WithOps` envelopes, so the undo-ref
 * capture has real `op_refs` to forward (the seq values are what the
 * `onNewAction` assertions below pin).
 */
function stubSlashInvoke(overrides: TypedInvokeHandlers = {}): void {
  stubInvoke(mockedInvoke, {
    edit_block: (args) => ({
      op_refs: [{ device_id: 'dev1', seq: 3 }],
      ...makeBlockRow({ id: args['blockId'] as string, content: args['toText'] as string }),
    }),
    set_property: (args) => ({
      op_refs: [{ device_id: 'dev1', seq: 1 }],
      ...makeBlockRow({ id: args['blockId'] as string }),
    }),
    delete_property: (args) => ({
      op_refs: [{ device_id: 'dev1', seq: 2 }],
      block_id: args['blockId'] as string,
      key: args['key'] as string,
    }),
    set_priority: (args) => ({
      op_refs: [{ device_id: 'dev1', seq: 3 }],
      ...makeBlockRow({
        id: args['blockId'] as string,
        priority: args['level'] as string | null,
      }),
    }),
    set_todo_state: (args) => ({
      op_refs: [{ device_id: 'dev1', seq: 4 }],
      ...makeBlockRow({
        id: args['blockId'] as string,
        todo_state: args['state'] as string | null,
      }),
    }),
    list_property_keys: () => [],
    // The `blocked_by` dependency warning probe that fires when a checkbox lands on DONE;
    // the old catch-all absorbed it silently.
    get_property: () => null,
    get_batch_properties: () => ({}),
    ...overrides,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  // The slash MRU is localStorage-backed; clear it so the
  // empty-query test sees an empty recents band and cross-test recents
  // never leak.
  localStorage.clear()
  stubSlashInvoke()
  pageStore = createPageBlockStore('PAGE_1')
  pageStore.setState({
    blocks: [makeBlock({ id: 'BLOCK_1', content: 'hello', parent_id: 'PAGE_1' })],
  })
})

describe('SLASH_COMMANDS', () => {
  it('contains expected base commands', () => {
    const ids = SLASH_COMMANDS.map((c) => c.id)
    expect(ids).toContain('todo')
    expect(ids).toContain('done')
    expect(ids).toContain('date')
    expect(ids).toContain('template')
    expect(ids).toContain('attach')
  })

  it('all commands have category and icon metadata', () => {
    for (const cmd of SLASH_COMMANDS) {
      expect(cmd.category).toBeTruthy()
      expect(cmd.icon).toBeTruthy()
    }
  })
})

describe('searchSlashCommands', () => {
  it('returns all base commands for empty query (no recents recorded)', () => {
    // With an empty MRU the band is omitted, so empty `/` still
    // yields exactly the full base catalog (re-export shares the lib MRU,
    // localStorage is cleared in beforeEach).
    const results = searchSlashCommands('', getRecentCommands(RECENT_SLASH_PREFIX))
    expect(results.length).toBe(SLASH_COMMANDS.length)
  })

  it('prepends a Recent band of most-recently-run commands on empty query (#1105)', () => {
    // Record two slash runs into the slash MRU (most-recent first).
    addRecentCommand('done', RECENT_SLASH_PREFIX)
    addRecentCommand('todo', RECENT_SLASH_PREFIX)

    const results = searchSlashCommands('', getRecentCommands(RECENT_SLASH_PREFIX))

    // Band first, tagged with the synthetic Recent category, MRU order.
    expect(results[0]).toMatchObject({ id: 'todo', category: RECENT_SLASH_CATEGORY })
    expect(results[1]).toMatchObject({ id: 'done', category: RECENT_SLASH_CATEGORY })
    // Full base catalog still follows (everything stays reachable).
    expect(results.length).toBe(SLASH_COMMANDS.length + 2)
    const tail = results.slice(2)
    expect(tail.map((r) => r.id)).toEqual(SLASH_COMMANDS.map((c) => c.id))
  })

  it('skips stale recent ids absent from the base catalog (#1105)', () => {
    addRecentCommand('todo', RECENT_SLASH_PREFIX)
    // `table:3:3` is the removed table size suffix, not a base SLASH_COMMANDS id.
    addRecentCommand('table:3:3', RECENT_SLASH_PREFIX)

    const results = searchSlashCommands('', getRecentCommands(RECENT_SLASH_PREFIX))

    // Only the base id surfaces in the band; the stale id is dropped.
    expect(results[0]).toMatchObject({ id: 'todo', category: RECENT_SLASH_CATEGORY })
    expect(results.length).toBe(SLASH_COMMANDS.length + 1)
  })

  it('omits the Recent band for a typed query (#1105)', () => {
    addRecentCommand('done', RECENT_SLASH_PREFIX)

    const results = searchSlashCommands('todo', getRecentCommands(RECENT_SLASH_PREFIX))

    // Normal filtered list; no Recent-category rows injected.
    expect(results.some((r) => r.category === RECENT_SLASH_CATEGORY)).toBe(false)
    expect(results[0]?.id).toBe('todo')
  })

  it('filters by query string', () => {
    const results = searchSlashCommands('todo', [])
    expect(results.some((r) => r.id === 'todo')).toBe(true)
    // With fuzzy matching, top results should include 'todo'
    expect(results[0]?.id).toBe('todo')
  })

  it('includes priority commands when query matches', () => {
    const results = searchSlashCommands('priority', [])
    expect(results.some((r) => r.id === 'priority-high')).toBe(true)
    expect(results.some((r) => r.id === 'priority-medium')).toBe(true)
    expect(results.some((r) => r.id === 'priority-low')).toBe(true)
  })

  it('includes heading commands when query matches', () => {
    const results = searchSlashCommands('heading', [])
    expect(results.some((r) => r.id === 'h1')).toBe(true)
    expect(results.some((r) => r.id === 'h6')).toBe(true)
  })

  it('includes repeat commands when query matches', () => {
    const results = searchSlashCommands('repeat', [])
    expect(results.some((r) => r.id === 'repeat-daily')).toBe(true)
    expect(results.some((r) => r.id === 'repeat-remove')).toBe(true)
  })

  it('includes effort commands when query matches', () => {
    const results = searchSlashCommands('effort', [])
    expect(results.some((r) => r.id === 'effort-1h')).toBe(true)
  })

  it('includes assignee commands when query matches', () => {
    const results = searchSlashCommands('assignee', [])
    expect(results.some((r) => r.id === 'assignee-me')).toBe(true)
  })

  it('includes location commands when query matches', () => {
    const results = searchSlashCommands('location', [])
    expect(results.some((r) => r.id === 'location-office')).toBe(true)
  })

  it('returns empty array-like for non-matching query', () => {
    const results = searchSlashCommands('zzzzzzzznonexistent', [])
    expect(results.length).toBe(0)
  })

  it('filtered results preserve category and icon metadata', () => {
    const results = searchSlashCommands('todo', [])
    const todoItem = results.find((r) => r.id === 'todo')
    expect(todoItem).toBeDefined()
    expect(todoItem?.category).toBe('slashCommand.categories.tasks')
    expect(todoItem?.icon).toBeTruthy()
  })

  // -- Fuzzy matching --------------------------------------------------

  it('fuzzy matches non-substring queries', () => {
    // "tdo" is not a substring of "TODO — Mark as to-do" but fuzzy should match
    const results = searchSlashCommands('tdo', [])
    expect(results.some((r) => r.id === 'todo')).toBe(true)
  })
})

// The menu shows a command's name, and what it does apart from it.
describe('searchSlashMenu', () => {
  it('splits a command into its name and its description', () => {
    const todo = searchSlashMenu('todo').find((r) => r.id === 'todo')
    expect(todo).toMatchObject({ label: 'TODO', description: 'Mark as to-do' })
  })

  it('leaves a command with no description as it is', () => {
    const h4 = searchSlashMenu('heading 4').find((r) => r.id === 'h4')
    expect(h4?.label).toBe('Heading 4')
    expect(h4).not.toHaveProperty('description')
  })
})

describe('searchPropertyKeys', () => {
  // `searchPropertyKeys` now reads through the
  // shared module-level cache in `src/lib/property-keys-cache.ts`. Each
  // test below provides a different mocked IPC payload, so the cache
  // must be reset between tests to force a fresh fetch.
  beforeEach(() => {
    _resetPropertyKeysCacheForTest()
  })
  afterEach(() => {
    _resetPropertyKeysCacheForTest()
  })

  it('returns matching property keys', async () => {
    stubSlashInvoke({ list_property_keys: () => ['effort', 'assignee', 'location'] })
    const results = await searchPropertyKeys('eff', 'SPACE_A')
    expect(results).toEqual([{ id: 'effort', label: 'effort' }])
  })

  it('returns all keys for empty query', async () => {
    stubSlashInvoke({ list_property_keys: () => ['effort', 'assignee'] })
    const results = await searchPropertyKeys('', 'SPACE_A')
    expect(results).toHaveLength(2)
  })

  it('returns empty array on error', async () => {
    stubSlashInvoke({
      list_property_keys: () => {
        throw new Error('fail')
      },
    })
    const results = await searchPropertyKeys('x', 'SPACE_A')
    expect(results).toEqual([])
  })
})

describe('useBlockSlashCommands handleSlashCommand', () => {
  it('sets todo state for /TODO command', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'todo', label: 'TODO' })
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state', {
      blockId: 'BLOCK_1',
      state: 'TODO',
      skipOccurrence: false,
    })
  })

  it('sets priority for /priority-high command', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'priority-high', label: 'PRIORITY 1' })
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_priority', { blockId: 'BLOCK_1', level: '1' })
  })

  it('records the run into the slash MRU (#1105)', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    expect(getRecentCommands(RECENT_SLASH_PREFIX)).toHaveLength(0)

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'todo', label: 'TODO' })
    })

    const recents = getRecentCommands(RECENT_SLASH_PREFIX)
    expect(recents[0]?.id).toBe('todo')
  })

  it('records a base command but not its sub-options, which the Recent band never shows', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'todo', label: 'TODO' })
      await result.current.handleSlashCommand({ id: 'priority-high', label: 'PRIORITY 1' })
      await result.current.handleSlashCommand({ id: 'turn-h1', label: 'TURN INTO Heading 1' })
    })

    expect(getRecentCommands(RECENT_SLASH_PREFIX).map((c) => c.id)).toEqual(['todo'])
  })

  it('does not record into the MRU when focusedBlockId is null (#1105)', async () => {
    const params = makeDefaultParams({ focusedBlockId: null })
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'todo', label: 'TODO' })
    })

    expect(getRecentCommands(RECENT_SLASH_PREFIX)).toHaveLength(0)
  })

  it('opens date picker for /date command', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'date', label: 'DATE' })
    })

    expect(params.setDatePickerMode).toHaveBeenCalledWith('date')
    expect(params.setDatePickerOpen).toHaveBeenCalledWith(true, undefined)
  })

  it('puts a 3 by 3 table in at once for /table on touch', async () => {
    vi.mocked(detectTouch).mockReturnValueOnce(true)
    const insertTable = vi.fn()
    const chain = {
      focus: () => chain,
      insertTable: (size: unknown) => (insertTable(size), chain),
      run: () => true,
    }
    const params = makeDefaultParams()
    params.rovingEditor.editor = { chain: () => chain } as never
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'table', label: 'TABLE' })
    })

    expect(insertTable).toHaveBeenCalledExactlyOnceWith({ rows: 3, cols: 3, withHeaderRow: true })
    expect(result.current.tablePickerOpen).toBe(false)
  })

  it('opens the table size grid for /table', async () => {
    const { result } = renderHook(() => useBlockSlashCommands(makeDefaultParams()), { wrapper })
    expect(result.current.tablePickerOpen).toBe(false)

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'table', label: 'TABLE' })
    })

    expect(result.current.tablePickerOpen).toBe(true)
  })

  it('opens date picker for /due command', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'due', label: 'DUE' })
    })

    expect(params.setDatePickerMode).toHaveBeenCalledWith('due')
    expect(params.setDatePickerOpen).toHaveBeenCalledWith(true, undefined)
  })

  it('opens date picker for /schedule command', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'schedule', label: 'SCHEDULED' })
    })

    expect(params.setDatePickerMode).toHaveBeenCalledWith('schedule')
    expect(params.setDatePickerOpen).toHaveBeenCalledWith(true, undefined)
  })

  it('does nothing when focusedBlockId is null', async () => {
    const params = makeDefaultParams({ focusedBlockId: null })
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'todo', label: 'TODO' })
    })

    expect(mockedInvoke).not.toHaveBeenCalled()
  })

  it('shows error toast on set_todo_state failure', async () => {
    stubSlashInvoke({
      set_todo_state: () => {
        throw new Error('fail')
      },
    })
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'todo', label: 'TODO' })
    })

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.setTaskStateFailed')
  })

  it('sets effort property for /effort command', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'effort-1h', label: 'EFFORT 1h' })
    })

    expect(mockedInvoke).toHaveBeenCalledWith(
      'set_property',
      expect.objectContaining({
        blockId: 'BLOCK_1',
        key: 'effort',
        value: expect.objectContaining({ value_text: '1h' }),
      }),
    )
  })

  it('sets repeat property for /repeat command', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'repeat-daily', label: 'REPEAT DAILY' })
    })

    expect(mockedInvoke).toHaveBeenCalledWith(
      'set_property',
      expect.objectContaining({
        blockId: 'BLOCK_1',
        key: 'repeat',
        value: expect.objectContaining({ value_text: 'daily' }),
      }),
    )
  })

  it('removes repeat for repeat-remove command', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'repeat-remove', label: 'REPEAT REMOVE' })
    })

    expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
      blockId: 'BLOCK_1',
      key: 'repeat',
    })
  })

  it('opens repeat-until date picker', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'repeat-until', label: 'REPEAT UNTIL' })
    })

    expect(params.setDatePickerMode).toHaveBeenCalledWith('repeat-until')
    expect(params.setDatePickerOpen).toHaveBeenCalledWith(true, undefined)
  })

  it('sets repeat limit for repeat-limit-5 command', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'repeat-limit-5', label: 'REPEAT LIMIT 5' })
    })

    expect(mockedInvoke).toHaveBeenCalledWith(
      'set_property',
      expect.objectContaining({
        blockId: 'BLOCK_1',
        key: 'repeat-count',
        value: expect.objectContaining({ value_num: 5 }),
      }),
    )
  })

  it('removes repeat limit for repeat-limit-remove', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({
        id: 'repeat-limit-remove',
        label: 'REPEAT LIMIT REMOVE',
      })
    })

    expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
      blockId: 'BLOCK_1',
      key: 'repeat-count',
    })
  })

  // HandleAttach wraps `input.click()` in try/catch so that platforms
  // where the synthetic click is rejected (lost user gesture, blocked
  // programmatic file dialog, etc.) surface a toast + logger.warn instead of
  // letting the exception bubble out as an unhandled rejection.
  it('surfaces toast + logger.warn when input.click() throws', async () => {
    const clickMock = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {
      throw new Error('mock click')
    })

    try {
      const params = makeDefaultParams()
      const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

      await act(async () => {
        await result.current.handleSlashCommand({ id: 'attach', label: 'ATTACH' })
      })

      expect(clickMock).toHaveBeenCalled()
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith('attachments.openFileDialogFailed')
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
        'useBlockSlashCommands',
        'input.click failed',
        undefined,
        expect.any(Error),
      )
    } finally {
      clickMock.mockRestore()
    }
  })
})

describe('useBlockSlashCommands handleCheckboxSyntax', () => {
  it('sets TODO state optimistically', () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    act(() => {
      result.current.handleCheckboxSyntax('TODO')
    })

    const block = pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')
    expect(block?.todo_state).toBe('TODO')
  })

  it('sets DONE state optimistically', () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    act(() => {
      result.current.handleCheckboxSyntax('DONE')
    })

    const block = pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')
    expect(block?.todo_state).toBe('DONE')
  })

  it('does nothing when focusedBlockId is null', () => {
    const params = makeDefaultParams({ focusedBlockId: null })
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    act(() => {
      result.current.handleCheckboxSyntax('TODO')
    })

    expect(mockedInvoke).not.toHaveBeenCalled()
  })
})

describe('useBlockSlashCommands handleTemplateSelect', () => {
  it('closes template picker on select', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleTemplateSelect('TEMPLATE_1')
    })

    expect(result.current.TemplatePicker).toBeNull()
  })

  it('does nothing when focusedBlockId is null', async () => {
    const params = makeDefaultParams({ focusedBlockId: null })
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleTemplateSelect('TEMPLATE_1')
    })

    expect(params.load).not.toHaveBeenCalled()
  })

  it.each([
    ['a blank block gives the caret to the first inserted line', '', 'NEW_1'],
    ['one holding only spaces does too', '  ', 'NEW_1'],
    ['one with no content at all does too', null, 'NEW_1'],
    ['a block with text keeps it', 'hello', 'BLOCK_1'],
  ])('inserts right after the current block; %s', async (_name, content, caret) => {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'BLOCK_0', parent_id: 'PAGE_1' }),
        makeBlock({ id: 'BLOCK_1', content, parent_id: 'PAGE_1' }),
        makeBlock({ id: 'CHILD', parent_id: 'BLOCK_1', depth: 1 }),
        makeBlock({ id: 'BLOCK_2', parent_id: 'PAGE_1' }),
      ],
    })
    useBlockStore.setState({ focusedBlockId: 'BLOCK_1' })
    const { result } = renderHook(() => useBlockSlashCommands(makeDefaultParams()), { wrapper })

    await act(async () => {
      await result.current.handleTemplateSelect('TEMPLATE_1')
    })

    expect(vi.mocked(insertTemplateBlocks).mock.lastCall?.[1]).toBe('PAGE_1')
    // After BLOCK_0 and BLOCK_1, before BLOCK_2.
    expect(vi.mocked(insertTemplateBlocks).mock.lastCall?.[3]).toMatchObject({ slot: 2 })
    expect(useBlockStore.getState().focusedBlockId).toBe(caret)
    // The lines are in sight, so no message says they are in.
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('an undo pressed before the template is in waits for it', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', parent_id: 'PAGE_1' })] })
    let holds = 0
    vi.mocked(insertTemplateBlocks).mockImplementationOnce(async () => {
      holds = allUndoHolds().length
      return ['NEW_1']
    })
    const { result } = renderHook(() => useBlockSlashCommands(makeDefaultParams()), { wrapper })
    await act(() => result.current.handleTemplateSelect('TEMPLATE_1'))
    expect(holds).toBe(1)
    expect(allUndoHolds()).toEqual([])
  })

  it('inserts at the block the caret is in now, not where it was', async () => {
    pageStore.setState({
      blocks: ['BLOCK_1', 'BLOCK_2'].map((id) => makeBlock({ id, parent_id: 'PAGE_1' })),
    })
    const { result, rerender } = renderHook(
      ({ focusedBlockId }) => useBlockSlashCommands(makeDefaultParams({ focusedBlockId })),
      { wrapper, initialProps: { focusedBlockId: 'BLOCK_1' } },
    )
    rerender({ focusedBlockId: 'BLOCK_2' })
    await act(async () => {
      await result.current.handleTemplateSelect('TEMPLATE_1')
    })
    expect(vi.mocked(insertTemplateBlocks).mock.lastCall?.[3]).toMatchObject({ slot: 2 })
  })

  it('inserts nothing, and reports nothing, once the block is gone', async () => {
    pageStore.setState({ blocks: [] })
    const { result } = renderHook(() => useBlockSlashCommands(makeDefaultParams()), { wrapper })
    vi.mocked(insertTemplateBlocks).mockClear()
    await act(async () => {
      await result.current.handleTemplateSelect('TEMPLATE_1')
    })
    expect(insertTemplateBlocks).not.toHaveBeenCalled()
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
  })

  // The insert is one transaction: a failure leaves nothing to show.
  it('reports a failed insert without reloading the page', async () => {
    vi.mocked(insertTemplateBlocks).mockRejectedValueOnce(new Error('insert refused'))
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleTemplateSelect('TEMPLATE_1')
    })

    expect(params.load).not.toHaveBeenCalled()
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('slash.templateInsertFailed')
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
      'useTemplateSelection',
      'template insert failed',
      { templatePageId: 'TEMPLATE_1' },
      expect.any(Error),
    )
  })
})

describe('useBlockSlashCommands undo notifications', () => {
  const onNewActionSpy = vi.fn()

  beforeEach(() => {
    onNewActionSpy.mockClear()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction: onNewActionSpy })
  })

  it('calls onNewAction after successful todo state set', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'todo', label: 'TODO' })
    })

    expect(onNewActionSpy).toHaveBeenCalledWith(
      'PAGE_1',
      [{ device_id: 'dev1', seq: 4 }],
      undefined,
      { opens: true },
    )
  })

  it('does not call onNewAction when rootParentId is null', async () => {
    const params = makeDefaultParams({ rootParentId: null })
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'todo', label: 'TODO' })
    })

    expect(onNewActionSpy).not.toHaveBeenCalled()
  })

  // Regression: pre-fix, applyContentEdit (used by heading /
  // callout / divider slash commands) reached `pageStore`
  // directly without firing notifyUndo, so the redo stack stayed
  // uncleared and Cmd+Shift+Z after a heading slash command would
  // resurrect the wrong content. Each of these slash commands routes
  // through the same applyContentEdit helper; one assertion per command
  // family pins the contract. Divider is intentionally NOT tested
  // separately — it also routes through applyContentEdit with identical
  // redo-stack semantics, but its handler replaces the entire content
  // with '---' rather than editing it, so the contract proven by the 2
  // tests below applies transitively to divider.
  it('heading slash command calls onNewAction (clears redo stack)', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'h1', label: 'Heading 1' })
    })

    // EditBlock-backed commands forward the edit's op_refs.
    expect(onNewActionSpy).toHaveBeenCalledWith(
      'PAGE_1',
      [{ device_id: 'dev1', seq: 3 }],
      undefined,
      { opens: true },
    )
  })

  it('callout slash command calls onNewAction (clears redo stack)', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'callout-info', label: 'Info callout' })
    })

    expect(onNewActionSpy).toHaveBeenCalledWith(
      'PAGE_1',
      [{ device_id: 'dev1', seq: 3 }],
      undefined,
      { opens: true },
    )
  })

  // #4552 slice 2 — `numbered-list` calls `setListStyle` (a property write)
  // instead of editing `blocks.content`. That write is the block's
  // kind change, so it is an undo step of its own: its op refs are recorded.
  it('numbered-list slash command records its property write for undo', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockSlashCommands(params), { wrapper })

    await act(async () => {
      await result.current.handleSlashCommand({ id: 'numbered-list', label: 'Numbered list' })
    })

    expect(onNewActionSpy.mock.calls).toEqual([
      ['PAGE_1', [{ device_id: 'dev1', seq: 1 }], undefined, { opens: true }],
    ])
  })
})

describe('useBlockSlashCommands handleSlashCommand stability (#)', () => {
  it('keeps handleSlashCommand identity stable when rootParentId/t/rovingEditor change', () => {
    // rootParentId, t, rovingEditor are all accessed via refs inside the callback
    // (not listed in deps). Changing these props must NOT rebuild the callback.
    const params1 = makeDefaultParams({ rootParentId: 'PAGE_1' })
    const { result, rerender } = renderHook(
      ({ params }: { params: ReturnType<typeof makeDefaultParams> }) =>
        useBlockSlashCommands(params),
      { wrapper, initialProps: { params: params1 } },
    )
    const firstRef = result.current.handleSlashCommand

    // Change rootParentId (via ref)
    const params2 = makeDefaultParams({ rootParentId: 'PAGE_2' })
    rerender({ params: params2 })
    expect(result.current.handleSlashCommand).toBe(firstRef)

    // Change t (via ref)
    const params3 = makeDefaultParams({
      rootParentId: 'PAGE_2',
      t: vi.fn((k: string) => k) as unknown as TFunction,
    })
    rerender({ params: params3 })
    expect(result.current.handleSlashCommand).toBe(firstRef)

    // Change rovingEditor (via ref)
    const params4 = makeDefaultParams({
      rootParentId: 'PAGE_2',
      rovingEditor: {
        editor: null,
        mount: vi.fn() as unknown as (blockId: string, markdown: string) => void,
        activeBlockId: 'BLOCK_1',
        storedMarkdown: 'hello',
      },
    })
    rerender({ params: params4 })
    expect(result.current.handleSlashCommand).toBe(firstRef)
  })

  it('rebuilds handleSlashCommand only when focusedBlockId changes (the real dep)', () => {
    const params1 = makeDefaultParams({ focusedBlockId: 'BLOCK_A' })
    const { result, rerender } = renderHook(
      ({ params }: { params: ReturnType<typeof makeDefaultParams> }) =>
        useBlockSlashCommands(params),
      { wrapper, initialProps: { params: params1 } },
    )
    const firstRef = result.current.handleSlashCommand

    const params2 = makeDefaultParams({ focusedBlockId: 'BLOCK_B' })
    rerender({ params: params2 })
    expect(result.current.handleSlashCommand).not.toBe(firstRef)
  })

  it('reads the latest rootParentId via ref even though it is not in deps', async () => {
    // onNewAction is called with the latest rootParentId, proving the ref
    // captures the current value without rebuilding the callback.
    const onNewActionSpy = vi.fn()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction: onNewActionSpy })

    const params1 = makeDefaultParams({ rootParentId: 'PAGE_INITIAL' })
    const { result, rerender } = renderHook(
      ({ params }: { params: ReturnType<typeof makeDefaultParams> }) =>
        useBlockSlashCommands(params),
      { wrapper, initialProps: { params: params1 } },
    )
    const callbackRef = result.current.handleSlashCommand

    // Update rootParentId — callback identity should be stable.
    const params2 = makeDefaultParams({ rootParentId: 'PAGE_UPDATED' })
    rerender({ params: params2 })
    expect(result.current.handleSlashCommand).toBe(callbackRef)

    // Invoking the callback should use the LATEST rootParentId (via ref).
    await act(async () => {
      await result.current.handleSlashCommand({ id: 'todo', label: 'TODO' })
    })
    expect(onNewActionSpy).toHaveBeenCalledWith(
      'PAGE_UPDATED',
      [{ device_id: 'dev1', seq: 4 }],
      undefined,
      { opens: true },
    )
  })
})

// Dispatcher regression test. Asserts that every PickerItem id
// produced by `SLASH_COMMANDS` (plus the `h1..h6` heading family) resolves to
// exactly one handler in the merged dispatch table — no missing kinds, no
// exact-key collisions across sub-hooks, no prefix double-routing. Pins the
// cross-sub-hook contract that the four category hooks together cover the
// full command catalog.
describe('useBlockSlashCommands dispatcher coverage', () => {
  function getMergedTables() {
    const { result } = renderHook(
      () => {
        const template = useSlashCommandTemplate({
          focusedBlockId: 'BLOCK_1',
          rootParentId: 'PAGE_1',
          pageStore,
          load: async () => {},
          t: ((k: string) => k) as unknown as TFunction,
        })
        const date = useSlashCommandDate()
        const property = useSlashCommandProperty()
        const structural = useSlashCommandStructural()
        const marks = useSlashCommandMarks()
        return mergeSlashHandlerTables(template.tables, date, property, structural, marks)
      },
      { wrapper },
    )
    return result.current
  }

  it('every SLASH_COMMANDS id resolves to a handler', () => {
    const tables = getMergedTables()
    // `effort` and `repeat` are intentional menu-expand markers in
    // `SLASH_COMMANDS` — picking them surfaces the sub-options
    // (`effort-15m`, `repeat-daily`, …) via `searchSlashCommands`. The
    // bare ids carry no direct handler, mirroring the pre-split dispatch
    // table. Excluded from the coverage assertion below.
    const MENU_EXPAND_IDS = new Set(['effort', 'repeat'])
    for (const cmd of SLASH_COMMANDS) {
      if (MENU_EXPAND_IDS.has(cmd.id)) continue
      const exactHit = tables.exact[cmd.id]
      const prefixHit = tables.prefix.find(([p]) => cmd.id.startsWith(p))
      expect(Boolean(exactHit) || Boolean(prefixHit), `no handler for /${cmd.id}`).toBe(true)
    }
  })

  it('h1..h6 are all registered as exact handlers', () => {
    const tables = getMergedTables()
    for (let n = 1; n <= 6; n++) {
      expect(tables.exact[`h${n}`], `missing h${n}`).toBeDefined()
    }
  })

  it('exact handlers are disjoint across sub-hooks (no double-registered kind)', () => {
    // Re-merging the same tables would throw via mergeSlashHandlerTables's
    // duplicate-key guard, but we also assert it directly so the test
    // narrates the contract.
    const seen = new Set<string>()
    const { result } = renderHook(
      () => ({
        template: useSlashCommandTemplate({
          focusedBlockId: 'BLOCK_1',
          rootParentId: 'PAGE_1',
          pageStore,
          load: async () => {},
          t: ((k: string) => k) as unknown as TFunction,
        }).tables,
        date: useSlashCommandDate(),
        property: useSlashCommandProperty(),
        structural: useSlashCommandStructural(),
        marks: useSlashCommandMarks(),
      }),
      { wrapper },
    )
    for (const tbl of [
      result.current.template,
      result.current.date,
      result.current.property,
      result.current.structural,
      result.current.marks,
    ]) {
      for (const key of Object.keys(tbl.exact)) {
        expect(seen.has(key), `duplicate exact handler for /${key}`).toBe(false)
        seen.add(key)
      }
    }
  })

  it('mergeSlashHandlerTables throws on duplicate exact keys', () => {
    expect(() =>
      mergeSlashHandlerTables(
        { exact: { todo: () => undefined }, prefix: [] },
        { exact: { todo: () => undefined }, prefix: [] },
      ),
    ).toThrow(/duplicate exact handler/)
  })

  it('prefix order is preserved in the merge (specificity wins)', () => {
    // `repeat-limit-` must be matched before the broader `repeat-` prefix.
    const tables = getMergedTables()
    const repeatLimitIdx = tables.prefix.findIndex(([p]) => p === 'repeat-limit-')
    const repeatIdx = tables.prefix.findIndex(([p]) => p === 'repeat-')
    expect(repeatLimitIdx).toBeGreaterThanOrEqual(0)
    expect(repeatIdx).toBeGreaterThanOrEqual(0)
    expect(repeatLimitIdx).toBeLessThan(repeatIdx)
  })
})
