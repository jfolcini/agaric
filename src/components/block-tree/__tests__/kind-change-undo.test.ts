/**
 * An edit that changes a block's kind is one undo step with the list style or
 * task state it takes off (#6156): each path records ONE entry on the page's
 * undo stack holding the op refs of every write the action made, the task
 * state's set or clear (`set_todo_state`, `set_todo_state_batch`) among them.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { TFunction } from 'i18next'
import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { makeBlock, makeBlockRow, makePropertyRow } from '@/__tests__/fixtures'
import { stubInvoke, type TypedInvokeHandlers } from '@/__tests__/helpers/invoke'
import { setTodoStateOnBlocks } from '@/components/block-tree/use-block-multi-select'
import { useBlockProperties } from '@/components/block-tree/use-block-properties'
import { makeSyntheticCtx } from '@/components/block-tree/use-block-slash-commands/__tests__/test-utils'
import { useSlashCommandProperty } from '@/components/block-tree/use-block-slash-commands/useSlashCommandProperty'
import { useSlashCommandStructural } from '@/components/block-tree/use-block-slash-commands/useSlashCommandStructural'
import { useBlockTreeEventListeners } from '@/components/block-tree/use-block-tree-event-listeners'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { useCheckboxSyntax } from '@/hooks/useCheckboxSyntax'
import { useListStyleSyntax } from '@/hooks/useListStyleSyntax'
import { registerActiveDraftFlush } from '@/lib/active-draft-flush'
import type { OpRef } from '@/lib/bindings'
import { LIST_STYLE_KEY, setListStyle } from '@/lib/list-style'
import { __resetBlockCommandBus, dispatchBlockCommand } from '@/stores/block-command-bus'
import { useBlockStore } from '@/stores/blocks'
import { bumpFlushSeq, commitCheckboxState } from '@/stores/inline-property-commit'
import {
  clearTaskStates,
  createPageBlockStore,
  PageBlockContext,
  type PageBlockState,
} from '@/stores/page-blocks'
import { useUndoStore } from '@/stores/undo'

vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))

const mockedInvoke = vi.mocked(invoke)
const t = ((key: string) => key) as unknown as TFunction

const EDIT: OpRef = { device_id: 'dev1', seq: 1 }
const SET: OpRef = { device_id: 'dev1', seq: 2 }
const DELETE: OpRef = { device_id: 'dev1', seq: 3 }
const BATCH: OpRef = { device_id: 'dev1', seq: 4 }
const STATE: OpRef = { device_id: 'dev1', seq: 7 }

/** Every command these paths reach, each answering with the op refs it appended. */
function stub(overrides: TypedInvokeHandlers = {}): void {
  stubInvoke(mockedInvoke, {
    edit_block: (args) => ({
      op_refs: [EDIT],
      ...makeBlockRow({ id: args['blockId'] as string, content: args['toText'] as string }),
    }),
    set_property: (args) => ({
      op_refs: [SET],
      ...makeBlockRow({ id: args['blockId'] as string }),
    }),
    delete_property: (args) => ({
      op_refs: [DELETE],
      block_id: args['blockId'] as string,
      key: args['key'] as string,
    }),
    set_todo_state: (args) => ({
      op_refs: [STATE],
      ...makeBlockRow({
        id: args['blockId'] as string,
        todo_state: args['state'] as string | null,
      }),
    }),
    set_todo_state_batch: (args) => ({
      op_refs: [BATCH],
      updated: (args['blockIds'] as string[]).length,
    }),
    ...overrides,
  })
}

/** The refs of each entry on page `PAGE_1`'s undo stack, newest first; `null` is positional. */
const entries = () =>
  useUndoStore
    .getState()
    .pages.get('PAGE_1')
    ?.undoStack.map((e) => e.refs)

/** Give block `id` of `store` task state `state`. */
function setTodo(store: StoreApi<PageBlockState>, state: string | null, id = 'BLOCK_1'): void {
  store.setState({
    blocks: store
      .getState()
      .blocks.map((b) => (b.id === id ? Object.assign({}, b, { todo_state: state }) : b)),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  stub()
  useUndoStore.setState({ pages: new Map() })
})

describe('setListStyle', () => {
  it('resolves the refs of the write it made, for the caller’s undo entry', async () => {
    await expect(setListStyle('BLOCK_1', 'bullet')).resolves.toEqual([SET])
    await expect(setListStyle('BLOCK_1', 'none')).resolves.toEqual([DELETE])
    expect(mockedInvoke.mock.calls.map(([name, args]) => [name, args])).toEqual([
      [
        'set_property',
        {
          blockId: 'BLOCK_1',
          key: LIST_STYLE_KEY,
          value: {
            value_text: 'bullet',
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        },
      ],
      ['delete_property', { blockId: 'BLOCK_1', key: LIST_STYLE_KEY }],
    ])
  })
})

describe('clearTaskStates', () => {
  it('joins the entry recorded just before, so one undo takes back the style and the task', async () => {
    const pageStore = createPageBlockStore('PAGE_1')
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'TODO' })] })
    useUndoStore.getState().onNewAction('PAGE_1', [SET])

    await clearTaskStates(pageStore, ['BLOCK_1'])

    expect(entries()).toEqual([[SET, BATCH]])
  })

  it('records nothing when no block is a task, or when the write is refused', async () => {
    const pageStore = createPageBlockStore('PAGE_1')
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1' }), makeBlock({ id: 'BLOCK_2' })] })
    setTodo(pageStore, 'TODO', 'BLOCK_2')
    useUndoStore.getState().onNewAction('PAGE_1', [SET])
    stub({ set_todo_state_batch: () => Promise.reject(new Error('refused')) })

    await clearTaskStates(pageStore, ['BLOCK_1'])
    await clearTaskStates(pageStore, ['BLOCK_2'])

    expect(entries()).toEqual([[SET]])
  })
})

describe('setTodoStateOnBlocks', () => {
  it('bullets made tasks: the batch and the styles it clears are one entry', async () => {
    const pageStore = createPageBlockStore('PAGE_1')
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1' }), makeBlock({ id: 'BLOCK_2' })] })
    const bullet = [makePropertyRow({ key: LIST_STYLE_KEY, value_text: 'bullet' })]
    const styleClear = (id: string): OpRef => ({ device_id: 'dev1', seq: id === 'BLOCK_1' ? 5 : 6 })
    stub({
      get_batch_properties: () => ({ BLOCK_1: bullet, BLOCK_2: bullet }),
      delete_property: (args) => ({
        op_refs: [styleClear(args['blockId'] as string)],
        block_id: args['blockId'] as string,
        key: args['key'] as string,
      }),
    })

    await setTodoStateOnBlocks(pageStore, 'PAGE_1', ['BLOCK_1', 'BLOCK_2'], 'TODO', t)

    expect(entries()).toEqual([[BATCH, styleClear('BLOCK_1'), styleClear('BLOCK_2')]])
  })
})

describe('a task state set on one block', () => {
  /** The read that finds `BLOCK_1` bulleted, as `clearListStyles` makes it. */
  const bulleted = (): TypedInvokeHandlers => ({
    get_batch_properties: () => ({
      BLOCK_1: [makePropertyRow({ key: LIST_STYLE_KEY, value_text: 'bullet' })],
    }),
  })
  const newStore = (): StoreApi<PageBlockState> => {
    const pageStore = createPageBlockStore('PAGE_1')
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', content: 'hello' })] })
    return pageStore
  }
  const slash = (id: 'todo' | 'doing', ctx: ReturnType<typeof makeSyntheticCtx>['ctx']) =>
    renderHook(() => useSlashCommandProperty()).result.current.exact[id]?.(ctx, { id, label: id })

  it('/todo on a bulleted block: the state and the style it clears are one entry', async () => {
    stub(bulleted())

    await slash('todo', makeSyntheticCtx().ctx)

    expect(entries()).toEqual([[STATE, DELETE]])
  })

  it('/todo in page mode: the entry holds the state’s refs, the clear it asks for joins by its own', async () => {
    const clearListStyle = vi.fn()

    await slash('todo', { ...makeSyntheticCtx().ctx, clearListStyle })

    expect(clearListStyle).toHaveBeenCalledTimes(1)
    expect(entries()).toEqual([[STATE]])
  })

  it('/doing on a task: the state alone is the entry', async () => {
    const { ctx, pageStore } = makeSyntheticCtx()
    setTodo(pageStore, 'TODO')
    stub(bulleted())

    await slash('doing', ctx)

    expect(entries()).toEqual([[STATE]])
    expect(mockedInvoke.mock.calls.map(([name]) => name)).toEqual(['set_todo_state'])
  })

  describe('the cycle (Ctrl+Enter)', () => {
    const toggle = async (pageStore: StoreApi<PageBlockState>, clearLists?: () => OpRef[]) => {
      const wrapper = ({ children }: { children: ReactNode }) =>
        createElement(PageBlockContext.Provider, { value: pageStore }, children)
      const { result } = renderHook(() => useBlockProperties(clearLists), { wrapper })
      await act(async () => {
        await result.current.handleToggleTodo('BLOCK_1')
      })
    }

    it('makes a bullet a task: the state and the style it clears are one entry', async () => {
      stub(bulleted())

      await toggle(newStore())

      expect(entries()).toEqual([[STATE, DELETE]])
    })

    it('in page mode: the entry holds the state’s refs, the clear page mode makes joins by its own', async () => {
      await toggle(newStore(), () => [])

      expect(entries()).toEqual([[STATE]])
    })

    it('a task cycled on: the state alone is the entry', async () => {
      const pageStore = newStore()
      setTodo(pageStore, 'TODO')

      await toggle(pageStore)

      expect(entries()).toEqual([[STATE]])
    })
  })

  it('`[ ] ` typed on a bulleted block: the state and the style it clears are one entry', async () => {
    stub(bulleted())
    const { result } = renderHook(() =>
      useCheckboxSyntax({
        focusedBlockId: 'BLOCK_1',
        rootParentId: 'PAGE_1',
        pageStore: newStore(),
        t,
      }),
    )

    act(() => result.current('TODO'))

    await waitFor(() => expect(entries()).toEqual([[STATE, DELETE]]))
  })

  it('a `[ ] ` left in the text and committed: the state, the style it clears and the text are one entry', async () => {
    stub(bulleted())
    const pageStore = newStore()

    await commitCheckboxState({
      blockId: 'BLOCK_1',
      content: '[ ] hello',
      cleanContent: 'hello',
      todoState: 'TODO',
      mySeq: bumpFlushSeq('BLOCK_1'),
      edit: (id, content) => pageStore.getState().edit(id, content),
      pageStore,
      rootParentId: 'PAGE_1',
    })

    expect(entries()).toEqual([[STATE, DELETE, EDIT]])
  })
})

describe('slash commands', () => {
  const structural = () => renderHook(() => useSlashCommandStructural()).result.current

  it('/h2 on a bulleted block: the edit and the style it clears are one entry', async () => {
    const { ctx } = makeSyntheticCtx()

    await structural().exact['h2']?.(ctx, { id: 'h2', label: 'Heading 2' })

    expect(entries()).toEqual([[EDIT, DELETE]])
  })

  it('Turn into a heading: the edit and the style it clears are one entry', async () => {
    const { ctx } = makeSyntheticCtx()
    const turnInto = structural().prefix.find(([p]) => p === 'turn-')?.[1]

    await turnInto?.(ctx, { id: 'turn-h1', label: 'Heading 1' })

    expect(entries()).toEqual([[EDIT, DELETE]])
  })

  it('/bullet-list on a heading: the edit and the style it writes are one entry', async () => {
    const { ctx } = makeSyntheticCtx({
      blocks: [{ id: 'BLOCK_1', content: '# hello', parent_id: 'PAGE_1' }],
    })

    await structural().exact['bullet-list']?.(ctx, { id: 'bullet-list', label: 'Bullet' })

    expect(entries()).toEqual([[EDIT, SET]])
  })

  it('/bullet-list records its style write; on a task, the task clear joins it', async () => {
    const plain = makeSyntheticCtx()
    await structural().exact['bullet-list']?.(plain.ctx, { id: 'bullet-list', label: 'Bullet' })
    expect(entries()).toEqual([[SET]])

    useUndoStore.setState({ pages: new Map() })
    const task = makeSyntheticCtx()
    setTodo(task.pageStore, 'TODO')
    await structural().exact['bullet-list']?.(task.ctx, { id: 'bullet-list', label: 'Bullet' })
    expect(entries()).toEqual([[SET, BATCH]])
  })
})

describe('a typed list marker', () => {
  it('records its style write; on a task, the task clear joins it', async () => {
    const pageStore = createPageBlockStore('PAGE_1')
    pageStore.setState({
      blocks: [makeBlock({ id: 'BLOCK_1' }), makeBlock({ id: 'BLOCK_2', todo_state: 'TODO' })],
    })
    const typed = (focusedBlockId: string) =>
      renderHook(() =>
        useListStyleSyntax({
          focusedBlockId,
          t,
          pageStore,
          rovingEditor: {
            activeBlockId: null,
            listMarker: () => ({ style: 'none', ordinal: undefined }),
            updateListMarker: vi.fn(),
          },
        }),
      ).result.current

    const onPlain = typed('BLOCK_1')
    act(() => onPlain('bullet'))
    await waitFor(() => expect(entries()).toEqual([[SET]]))

    useUndoStore.setState({ pages: new Map() })
    const onTask = typed('BLOCK_2')
    act(() => onTask('ordered'))
    await waitFor(() =>
      expect(pageStore.getState().blocksById.get('BLOCK_2')?.todo_state).toBe(null),
    )
    expect(entries()).toEqual([[SET, BATCH]])
  })
})

describe('the page store’s edit', () => {
  it('a list block whose text stops opening with a paragraph: the edit and the clear are one entry', async () => {
    const pageStore = createPageBlockStore('PAGE_1')
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', content: 'one' })] })

    await pageStore.getState().edit('BLOCK_1', '# one')

    expect(useUndoStore.getState().pages.get('PAGE_1')?.undoStack).toEqual([
      { refs: [EDIT, DELETE], at: expect.any(Number), coalesceKey: 'edit:BLOCK_1' },
    ])
  })
})

describe('the toolbar’s Turn into and callout', () => {
  afterEach(() => {
    __resetBlockCommandBus()
    useBlockStore.setState({ focusedBlockId: null })
  })

  it.each([
    ['TURN_INTO_BLOCK', { type: 'h1' }],
    ['INSERT_CALLOUT', { type: 'tip' }],
  ] as const)('%s: the edit and the style it clears are one entry', async (event, detail) => {
    __resetBlockCommandBus()
    useBlockStore.setState({ focusedBlockId: 'BLOCK_1' })
    const pageStore = createPageBlockStore('PAGE_1')
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', content: 'hello' })] })
    renderHook(() =>
      useBlockTreeEventListeners({
        focusedBlockId: 'BLOCK_1',
        rootParentId: 'PAGE_1',
        handleToggleTodo: vi.fn(),
        handleTogglePriority: vi.fn(),
        handleShowProperties: vi.fn(),
        handleOpenQueryBuilder: vi.fn(),
        handleOpenEmojiPicker: vi.fn(),
        rovingEditor: { editor: null, mount: vi.fn() } as unknown as RovingEditorHandle,
        datePickerCursorPos: { current: undefined },
        setDatePickerMode: vi.fn(),
        setDatePickerOpen: vi.fn(),
        pageStore,
        t,
      }),
    )

    dispatchBlockCommand(event, detail)

    await waitFor(() => expect(entries()).toEqual([[EDIT, DELETE]]))
  })
})

describe('the block editor’s undo of a change that cleared the style (RESTORE_LIST_STYLE)', () => {
  afterEach(() => {
    __resetBlockCommandBus()
    useBlockStore.setState({ focusedBlockId: null })
  })

  /** A tree whose block `BLOCK_1` the store holds as `content`, and whose editor holds `one`. */
  function listen(content: string): StoreApi<PageBlockState> {
    __resetBlockCommandBus()
    useBlockStore.setState({ focusedBlockId: 'BLOCK_1' })
    const pageStore = createPageBlockStore('PAGE_1')
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', content })] })
    // The editor's pending commit of the text its undo gave back.
    const unregister = registerActiveDraftFlush('BLOCK_1', async () => {
      await pageStore.getState().edit('BLOCK_1', 'one')
    })
    onTestFinished(unregister)
    renderHook(() =>
      useBlockTreeEventListeners({
        focusedBlockId: 'BLOCK_1',
        rootParentId: 'PAGE_1',
        handleToggleTodo: vi.fn(),
        handleTogglePriority: vi.fn(),
        handleShowProperties: vi.fn(),
        handleOpenQueryBuilder: vi.fn(),
        handleOpenEmojiPicker: vi.fn(),
        rovingEditor: { editor: null, mount: vi.fn() } as unknown as RovingEditorHandle,
        datePickerCursorPos: { current: undefined },
        setDatePickerMode: vi.fn(),
        setDatePickerOpen: vi.fn(),
        pageStore,
        t,
      }),
    )
    return pageStore
  }

  const calls = (name: string) => mockedInvoke.mock.calls.filter(([n]) => n === name)

  it('saves the text the undo gave back, then writes the style, in one entry', async () => {
    listen('# one')

    dispatchBlockCommand('RESTORE_LIST_STYLE', { style: 'bullet' })

    await waitFor(() => expect(entries()).toEqual([[EDIT, SET]]))
    expect(calls('set_property').map(([, args]) => args)).toEqual([
      {
        blockId: 'BLOCK_1',
        key: LIST_STYLE_KEY,
        value: expect.objectContaining({ value_text: 'bullet' }),
      },
    ])
  })

  it('writes nothing while the change is not saved: its save has not cleared the style', async () => {
    const pageStore = listen('one')

    dispatchBlockCommand('RESTORE_LIST_STYLE', { style: 'bullet' })
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', content: '# one' })] })
    dispatchBlockCommand('RESTORE_LIST_STYLE', { style: 'ordered' })

    await waitFor(() => expect(entries()).toEqual([[EDIT, SET]]))
    expect(calls('set_property').map(([, args]) => args)).toEqual([
      {
        blockId: 'BLOCK_1',
        key: LIST_STYLE_KEY,
        value: expect.objectContaining({ value_text: 'ordered' }),
      },
    ])
  })

  it('writes nothing on a block made a task since: a task shows no list style', async () => {
    const pageStore = listen('# one')

    setTodo(pageStore, 'TODO')
    dispatchBlockCommand('RESTORE_LIST_STYLE', { style: 'bullet' })
    setTodo(pageStore, null)
    dispatchBlockCommand('RESTORE_LIST_STYLE', { style: 'ordered' })

    await waitFor(() => expect(entries()).toEqual([[EDIT, SET]]))
    expect(calls('set_property').map(([, args]) => args)).toEqual([
      {
        blockId: 'BLOCK_1',
        key: LIST_STYLE_KEY,
        value: expect.objectContaining({ value_text: 'ordered' }),
      },
    ])
  })
})
