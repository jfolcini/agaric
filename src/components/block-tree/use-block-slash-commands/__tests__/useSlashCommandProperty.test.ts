/**
 * Property-related slash commands: TODO state, priority, assignee/location
 * (exact + presets), effort, repeat, repeat-limit, attach, voice.
 */

import { invoke } from '@tauri-apps/api/core'
import { renderHook, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest'

import { makeBlockRow, makePropertyRow } from '@/__tests__/fixtures'
import {
  type CommandReturns,
  stubInvoke,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import { answerRepeatCancel } from '@/__tests__/helpers/repeat-cancel'
import { makeSyntheticCtx } from '@/components/block-tree/use-block-slash-commands/__tests__/test-utils'
import { useSlashCommandProperty } from '@/components/block-tree/use-block-slash-commands/useSlashCommandProperty'
import { registerActiveDraftFlush } from '@/lib/active-draft-flush'
import type { OpRef } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/repeat-utils', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/repeat-utils')>()),
  formatRepeatLabel: vi.fn((v: string) => v),
}))

const mockedInvoke = vi.mocked(invoke)
const originalOnNewAction = useUndoStore.getState().onNewAction

afterEach(() => {
  useUndoStore.setState({
    ...useUndoStore.getState(),
    onNewAction: originalOnNewAction,
    pages: new Map(),
  })
})

/**
 * The commands this module's handlers can reach, each answering what its
 * binding declares; a test overrides the one it is about, and anything else
 * fails by name.
 *
 * The migrated property mutations resolve `WithOps` envelopes
 * (`op_refs` carries the appended op-log refs), so the undo-ref capture path
 * is exercised with the seq values the assertions below pin.
 */
function stubPropertySlashInvoke(overrides: TypedInvokeHandlers = {}): void {
  stubInvoke(mockedInvoke, {
    set_property: (args) => ({
      op_refs: [{ device_id: 'dev1', seq: 1 }],
      ...makeBlockRow({ id: args['blockId'] as string }),
    }),
    delete_property: (args) => ({
      op_refs: [{ device_id: 'dev1', seq: 2 }],
      block_id: args['blockId'] as string,
      key: args['key'] as string,
    }),
    set_todo_state: (args) => ({
      op_refs: [{ device_id: 'dev1', seq: 3 }],
      ...makeBlockRow({
        id: args['blockId'] as string,
        todo_state: args['state'] as string | null,
      }),
    }),
    set_priority: (args) => ({
      op_refs: [{ device_id: 'dev1', seq: 4 }],
      ...makeBlockRow({
        id: args['blockId'] as string,
        priority: args['level'] as string | null,
      }),
    }),
    // The `blocked_by` probe /done fires; "no such property" by default.
    get_property: () => null,
    get_batch_properties: () => ({}),
    ...overrides,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  stubPropertySlashInvoke()
})

describe('useSlashCommandProperty — TODO state', () => {
  it('sets TODO state and notifies undo', async () => {
    const onNewAction = vi.fn()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx, pageStore } = makeSyntheticCtx()

    await result.current.exact['todo']?.(ctx, { id: 'todo', label: 'TODO' })

    expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state', {
      blockId: 'BLOCK_1',
      state: 'TODO',
      skipOccurrence: false,
    })
    expect(onNewAction).toHaveBeenCalledWith('PAGE_1', [{ device_id: 'dev1', seq: 3 }], undefined, {
      opens: true,
    })
    expect(pageStore.getState().blocks[0]?.todo_state).toBe('TODO')
  })

  it.each(['doing', 'cancelled', 'done'] as const)('sets %s state', async (id) => {
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx } = makeSyntheticCtx()
    await result.current.exact[id]?.(ctx, { id, label: id.toUpperCase() })
    expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state', {
      blockId: 'BLOCK_1',
      state: id.toUpperCase(),
      skipOccurrence: false,
    })
  })

  it.each([
    ['skip_occurrence', 'CANCELLED', 1],
    [null, 'TODO', 0],
  ] as const)(
    '/cancelled on a repeating task answered %s leaves it %s',
    async (answer, state, writes) => {
      stubPropertySlashInvoke({
        get_property: ({ key }) =>
          key === 'repeat' ? makePropertyRow({ key: 'repeat', value_text: 'weekly' }) : null,
        get_block: () => makeBlockRow({ id: 'BLOCK_1', todo_state: 'TODO' }),
      })
      const onNewAction = vi.fn()
      useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })
      const { result } = renderHook(() => useSlashCommandProperty())
      const { ctx, pageStore } = makeSyntheticCtx()
      pageStore.setState({ load: vi.fn(async () => {}) })
      await result.current.exact['todo']?.(ctx, { id: 'todo', label: 'TODO' })
      onNewAction.mockClear()

      const cancelled = result.current.exact['cancelled']?.(ctx, { id: 'cancelled', label: 'X' })
      await answerRepeatCancel(answer)
      await cancelled

      expect(pageStore.getState().blocks[0]?.todo_state).toBe(state)
      expect(pageStore.getState().load).toHaveBeenCalledTimes(writes)
      expect(onNewAction).toHaveBeenCalledTimes(writes)
      expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
    },
  )

  it('toasts on TODO failure', async () => {
    stubPropertySlashInvoke({
      set_todo_state: () => {
        throw new Error('fail')
      },
    })
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx } = makeSyntheticCtx()

    await result.current.exact['todo']?.(ctx, { id: 'todo', label: 'TODO' })

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.setTaskStateFailed')
  })
})

describe('useSlashCommandProperty — /done on a repeating task (#5285)', () => {
  const REPEAT = makePropertyRow({ key: 'repeat', value_text: '+1w' })

  /** The page as the backend holds it after the DONE: the block and its next occurrence. */
  function stubCompletedRepeat(
    repeat: CommandReturns['get_property'],
    overrides: TypedInvokeHandlers = {},
  ): void {
    stubPropertySlashInvoke({
      get_property: (args) => (args['key'] === 'repeat' ? repeat : null),
      load_page_subtree: () => ({
        blocks: [
          makeBlockRow({ id: 'BLOCK_1', parent_id: 'PAGE_1', todo_state: 'DONE' }),
          makeBlockRow({ id: 'BLOCK_NEXT', parent_id: 'PAGE_1', todo_state: 'TODO', position: 2 }),
        ],
        truncated: false,
        total: 2,
      }),
      ...overrides,
    })
  }

  beforeEach(() => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  })

  afterEach(() => {
    useSpaceStore.setState({ currentSpaceId: null })
  })

  it.each([
    ['shows the next occurrence of a repeating task', REPEAT, ['BLOCK_1', 'BLOCK_NEXT']],
    ['does not reload for a task without repeat', null, ['BLOCK_1']],
  ])('/done %s', async (_name, repeat, ids) => {
    stubCompletedRepeat(repeat)
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx, pageStore } = makeSyntheticCtx()

    await result.current.exact['done']?.(ctx, { id: 'done', label: 'DONE' })

    expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(ids)
  })

  it('does not reload when set_todo_state fails', async () => {
    stubCompletedRepeat(REPEAT, {
      set_todo_state: () => {
        throw new Error('fail')
      },
    })
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx, pageStore } = makeSyntheticCtx()

    await result.current.exact['done']?.(ctx, { id: 'done', label: 'DONE' })

    expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(['BLOCK_1'])
  })
})

describe('useSlashCommandProperty — priority', () => {
  it.each([
    ['priority-high', '1'],
    ['priority-medium', '2'],
    ['priority-low', '3'],
  ] as const)('%s sets level %s and notifies undo', async (id, level) => {
    const onNewAction = vi.fn()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx } = makeSyntheticCtx()
    await result.current.exact[id]?.(ctx, { id, label: id })
    expect(mockedInvoke).toHaveBeenCalledWith('set_priority', { blockId: 'BLOCK_1', level })
    expect(onNewAction).toHaveBeenCalledWith('PAGE_1', [{ device_id: 'dev1', seq: 4 }], undefined, {
      opens: true,
    })
  })

  it('toasts on priority failure', async () => {
    stubPropertySlashInvoke({
      set_priority: () => {
        throw new Error('fail')
      },
    })
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx } = makeSyntheticCtx()
    await result.current.exact['priority-high']?.(ctx, { id: 'priority-high', label: 'PRIORITY' })
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.setPriorityFailed')
  })
})

describe('useSlashCommandProperty — assignee + location', () => {
  // The bare `/assignee` · `/location` commands open the property
  // drawer for value entry instead of persisting an empty `value_text` the
  // real backend rejects.
  it('/assignee opens the property drawer on its field (no empty set_property)', async () => {
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx, openPropertyDrawer } = makeSyntheticCtx()
    await result.current.exact['assignee']?.(ctx, {
      id: 'assignee',
      label: 'ASSIGNEE — Set assignee',
    })
    expect(openPropertyDrawer).toHaveBeenCalledWith('BLOCK_1', 'assignee')
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
  })

  it('/location opens the property drawer on its field (no empty set_property)', async () => {
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx, openPropertyDrawer } = makeSyntheticCtx()
    await result.current.exact['location']?.(ctx, {
      id: 'location',
      label: 'LOCATION — Set location',
    })
    expect(openPropertyDrawer).toHaveBeenCalledWith('BLOCK_1', 'location')
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
  })

  it('assignee-* preset extracts value from label and sets it', async () => {
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx } = makeSyntheticCtx()
    const handler = result.current.prefix.find(([p]) => p === 'assignee-')?.[1]
    expect(handler).toBeDefined()
    await handler?.(ctx, { id: 'assignee-me', label: 'ASSIGNEE me — Set me as assignee' })
    expect(mockedInvoke).toHaveBeenCalledWith(
      'set_property',
      expect.objectContaining({
        blockId: 'BLOCK_1',
        key: 'assignee',
        value: expect.objectContaining({ value_text: 'me' }),
      }),
    )
  })

  it('assignee-custom opens the property drawer on its field (no empty set_property)', async () => {
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx, openPropertyDrawer } = makeSyntheticCtx()
    const handler = result.current.prefix.find(([p]) => p === 'assignee-')?.[1]
    await handler?.(ctx, { id: 'assignee-custom', label: 'ASSIGNEE custom' })
    expect(openPropertyDrawer).toHaveBeenCalledWith('BLOCK_1', 'assignee')
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
  })

  it.each([
    ['location-office', 'office'],
    ['location-home', 'home'],
    ['location-remote', 'remote'],
  ] as const)('%s preset extracts value from label and sets it', async (id, value) => {
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx } = makeSyntheticCtx()
    const handler = result.current.prefix.find(([p]) => p === 'location-')?.[1]
    expect(handler).toBeDefined()
    await handler?.(ctx, { id, label: `LOCATION ${value} — At the ${value}` })
    expect(mockedInvoke).toHaveBeenCalledWith(
      'set_property',
      expect.objectContaining({
        blockId: 'BLOCK_1',
        key: 'location',
        value: expect.objectContaining({ value_text: value }),
      }),
    )
  })

  it('location-custom opens the property drawer on its field (no empty set_property)', async () => {
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx, openPropertyDrawer } = makeSyntheticCtx()
    const handler = result.current.prefix.find(([p]) => p === 'location-')?.[1]
    await handler?.(ctx, { id: 'location-custom', label: 'LOCATION custom' })
    expect(openPropertyDrawer).toHaveBeenCalledWith('BLOCK_1', 'location')
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
  })
})

describe('useSlashCommandProperty — effort', () => {
  it.each(['15m', '30m', '1h', '2h', '4h', '1d'] as const)(
    'effort-%s sets value_text=%s',
    async (preset) => {
      const { result } = renderHook(() => useSlashCommandProperty())
      const { ctx } = makeSyntheticCtx()
      const handler = result.current.prefix.find(([p]) => p === 'effort-')?.[1]
      expect(handler).toBeDefined()
      await handler?.(ctx, { id: `effort-${preset}`, label: `EFFORT ${preset}` })
      expect(mockedInvoke).toHaveBeenCalledWith(
        'set_property',
        expect.objectContaining({
          blockId: 'BLOCK_1',
          key: 'effort',
          value: expect.objectContaining({ value_text: preset }),
        }),
      )
    },
  )

  // `effort-custom` was removed from EFFORT_COMMANDS: effort is a
  // fixed-option SELECT, so a free-text custom value can never persist. Only
  // the fixed buckets remain (covered by the it.each above).

  // The PAIR; `useSlashCommandStructural.handleListStyle`'s docblock
  // is the defect, which every handler in this module shares.
  //
  // Both halves have to be asserted together: asserting only `set_property`
  // passes on the broken code, and asserting only the content passes on a
  // handler that flushed and then forgot to write the property. `/effort`
  // stands in for the whole module — the flush is one line at the top of each
  // handler's `try`, so a per-handler copy would pin nine copies of one
  // decision. The registration below stands in for
  // `useDebouncedContentCommit`'s (the synthetic ctx has no live TipTap
  // instance): it is the same `registerActiveDraftFlush` bridge, committing
  // through the page store's `edit` as the real one does.
  it('flushes the pending in-editor content before writing the property (#4577)', async () => {
    stubPropertySlashInvoke({
      edit_block: (args) => ({
        op_refs: [{ device_id: 'dev1', seq: 4 }],
        ...makeBlockRow({ id: args['blockId'] as string, content: args['toText'] as string }),
      }),
      set_property: (args) => ({
        op_refs: [{ device_id: 'dev1', seq: 5 }],
        ...makeBlockRow({ id: args['blockId'] as string }),
      }),
    })
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx, pageStore } = makeSyntheticCtx()
    const unregister = registerActiveDraftFlush('BLOCK_1', async () => {
      await pageStore.getState().edit('BLOCK_1', 'buy milk')
    })
    try {
      const handler = result.current.prefix.find(([p]) => p === 'effort-')?.[1]
      expect(handler).toBeDefined()
      await handler?.(ctx, { id: 'effort-1h', label: 'EFFORT 1h' })
    } finally {
      unregister()
    }

    // Re-read the store rather than asserting the call shape: this is the
    // content a subsequent Escape would leave behind.
    expect(pageStore.getState().blocksById.get('BLOCK_1')?.content).toBe('buy milk')
    expect(mockedInvoke).toHaveBeenCalledWith(
      'set_property',
      expect.objectContaining({
        blockId: 'BLOCK_1',
        key: 'effort',
        value: expect.objectContaining({ value_text: '1h' }),
      }),
    )
  })

  it('toasts on effort failure', async () => {
    stubPropertySlashInvoke({
      set_property: () => {
        throw new Error('fail')
      },
    })
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx } = makeSyntheticCtx()
    const handler = result.current.prefix.find(([p]) => p === 'effort-')?.[1]
    await handler?.(ctx, { id: 'effort-2h', label: 'EFFORT 2h' })
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('slash.effortFailed')
  })
})

describe('useSlashCommandProperty — repeat / repeat-limit', () => {
  it.each([
    // Plain cadences.
    ['repeat-daily', 'daily'],
    ['repeat-weekly', 'weekly'],
    ['repeat-monthly', 'monthly'],
    ['repeat-yearly', 'yearly'],
    // From-completion anchoring (`.+` passthrough).
    ['repeat-.+daily', '.+daily'],
    ['repeat-.+weekly', '.+weekly'],
    ['repeat-.+monthly', '.+monthly'],
    // Catch-up anchoring (`++` passthrough).
    ['repeat-++daily', '++daily'],
    ['repeat-++weekly', '++weekly'],
    ['repeat-++monthly', '++monthly'],
  ] as const)('%s sets value_text=%s', async (id, value) => {
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx } = makeSyntheticCtx()
    const handler = result.current.prefix.find(([p]) => p === 'repeat-')?.[1]
    expect(handler).toBeDefined()
    await handler?.(ctx, { id, label: id })
    expect(mockedInvoke).toHaveBeenCalledWith(
      'set_property',
      expect.objectContaining({
        blockId: 'BLOCK_1',
        key: 'repeat',
        value: expect.objectContaining({ value_text: value }),
      }),
    )
  })

  it('repeat-remove deletes the property', async () => {
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx } = makeSyntheticCtx()
    const handler = result.current.prefix.find(([p]) => p === 'repeat-')?.[1]
    await handler?.(ctx, { id: 'repeat-remove', label: 'REPEAT REMOVE' })
    expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
      blockId: 'BLOCK_1',
      key: 'repeat',
    })
  })

  it.each([5, 10, 20] as const)('repeat-limit-%i sets repeat-count=%i', async (count) => {
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx } = makeSyntheticCtx()
    const handler = result.current.prefix.find(([p]) => p === 'repeat-limit-')?.[1]
    expect(handler).toBeDefined()
    await handler?.(ctx, { id: `repeat-limit-${count}`, label: `REPEAT LIMIT ${count}` })
    expect(mockedInvoke).toHaveBeenCalledWith(
      'set_property',
      expect.objectContaining({
        blockId: 'BLOCK_1',
        key: 'repeat-count',
        value: expect.objectContaining({ value_num: count }),
      }),
    )
  })

  it('repeat-limit-remove deletes both repeat-count and repeat-until', async () => {
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx } = makeSyntheticCtx()
    const handler = result.current.prefix.find(([p]) => p === 'repeat-limit-')?.[1]
    await handler?.(ctx, { id: 'repeat-limit-remove', label: 'REPEAT LIMIT REMOVE' })
    expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
      blockId: 'BLOCK_1',
      key: 'repeat-count',
    })
    expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
      blockId: 'BLOCK_1',
      key: 'repeat-until',
    })
  })

  // The migrated property mutations forward their response `op_refs`
  // into the undo notification (ref-addressed undo).
  it('a set_property command forwards its op_refs to onNewAction (#2468)', async () => {
    const onNewAction = vi.fn()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx } = makeSyntheticCtx()
    const handler = result.current.prefix.find(([p]) => p === 'repeat-')?.[1]

    await handler?.(ctx, { id: 'repeat-daily', label: 'daily' })

    // Refs from the beforeEach `set_property` envelope.
    expect(onNewAction).toHaveBeenCalledWith('PAGE_1', [{ device_id: 'dev1', seq: 1 }], undefined, {
      opens: true,
    })
  })

  it('repeat-remove forwards the delete_property op_refs to onNewAction (#2468)', async () => {
    const onNewAction = vi.fn()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx } = makeSyntheticCtx()
    const handler = result.current.prefix.find(([p]) => p === 'repeat-')?.[1]

    await handler?.(ctx, { id: 'repeat-remove', label: 'REPEAT REMOVE' })

    // `delete_property` is now undoable by ref (was a `null` response).
    expect(onNewAction).toHaveBeenCalledWith('PAGE_1', [{ device_id: 'dev1', seq: 2 }], undefined, {
      opens: true,
    })
  })

  it('repeat-remove of an ABSENT property (empty op_refs) pushes no undo entry (#2468)', async () => {
    const onNewAction = vi.fn()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })
    stubPropertySlashInvoke({
      // Idempotent no-op: nothing was appended, nothing to undo.
      delete_property: (args) => ({
        op_refs: [],
        block_id: args['blockId'] as string,
        key: args['key'] as string,
      }),
    })
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx } = makeSyntheticCtx()
    const handler = result.current.prefix.find(([p]) => p === 'repeat-')?.[1]

    await handler?.(ctx, { id: 'repeat-remove', label: 'REPEAT REMOVE' })

    expect(onNewAction).not.toHaveBeenCalled()
  })

  it('repeat-limit-remove combines both delete_property op_refs into ONE notification (#2468)', async () => {
    const onNewAction = vi.fn()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })
    // One ref per delete, numbered in call order — the coalescing assertion
    // below is about which refs land together, so the handler counts.
    let seq = 20
    stubPropertySlashInvoke({
      delete_property: (args) => {
        seq += 1
        return {
          op_refs: [{ device_id: 'dev1', seq }],
          block_id: args['blockId'] as string,
          key: args['key'] as string,
        }
      },
    })
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx } = makeSyntheticCtx()
    const handler = result.current.prefix.find(([p]) => p === 'repeat-limit-')?.[1]

    await handler?.(ctx, { id: 'repeat-limit-remove', label: 'REPEAT LIMIT REMOVE' })

    // Both deletes belong to one user action → ONE notification carrying both
    // refs (they land as one coalesced undo entry).
    expect(onNewAction).toHaveBeenCalledTimes(1)
    expect(onNewAction).toHaveBeenCalledWith(
      'PAGE_1',
      [
        { device_id: 'dev1', seq: 21 },
        { device_id: 'dev1', seq: 22 },
      ],
      undefined,
      { opens: true },
    )
  })
})

describe('useSlashCommandProperty — attach', () => {
  // Helper: intercept the hidden file <input> the attach handler creates so we
  // can drive its `onchange` with a synthetic File. Returns a getter for the
  // captured input, which throws until the handler has created one.
  function interceptFileInput(): { get: () => HTMLInputElement; restore: () => void } {
    let captured: HTMLInputElement | null = null
    const origCreateElement = (
      document as { createElement(tag: string, options?: ElementCreationOptions): HTMLElement }
    ).createElement.bind(document)
    const spy = vi
      .spyOn(document, 'createElement')
      .mockImplementation((tag: string, options?: ElementCreationOptions) => {
        const el = origCreateElement(tag, options)
        if (tag === 'input') {
          captured = el as HTMLInputElement
          vi.spyOn(captured, 'click').mockImplementation(() => {})
        }
        return el
      })
    return {
      get: () => {
        if (!captured) throw new Error('the attach handler created no file input')
        return captured
      },
      restore: () => spy.mockRestore(),
    }
  }

  /** Picks `files` in the dialog `/attach` opens. */
  async function attach(...files: File[]): Promise<void> {
    const input = interceptFileInput()
    try {
      const { result } = renderHook(() => useSlashCommandProperty())
      const { ctx } = makeSyntheticCtx()
      await result.current.exact['attach']?.(ctx, { id: 'attach', label: 'ATTACH' })
      const el = input.get()
      expect(el.multiple).toBe(true)
      Object.defineProperty(el, 'files', { value: files })
      el.dispatchEvent(new Event('change'))
    } finally {
      input.restore()
    }
  }

  function stubAttach(op_refs: OpRef[] = []): void {
    stubPropertySlashInvoke({
      // `created_at` is epoch-ms (attachments.created_at is INTEGER since
      // migration 0081), not the ISO string the old literal carried.
      add_attachment_with_bytes: (args) => ({
        id: 'att-1',
        block_id: args['blockId'] as string,
        filename: args['filename'] as string,
        mime_type: args['mimeType'] as string,
        size_bytes: 4,
        fs_path: 'attachments/att-1',
        created_at: 1_735_689_600_000,
        op_refs,
      }),
    })
  }

  it('ships file bytes via add_attachment_with_bytes (#5282)', async () => {
    stubAttach()

    await attach(new File([new Uint8Array([1, 2, 3, 4])], 'photo.png', { type: 'image/png' }))

    await waitFor(() => {
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
        'blockTree.attachedFileMessage:{"filename":"photo.png"}',
      )
    })
    expect(mockedInvoke).toHaveBeenCalledWith('add_attachment_with_bytes', {
      blockId: 'BLOCK_1',
      filename: 'photo.png',
      mimeType: 'image/png',
      bytes: 'AQIDBA==',
    })
  })

  it('sends a WebM that holds sound alone as audio', async () => {
    stubAttach()

    await attach(new File(['A_OPUS'], 'note.webm', { type: 'video/webm' }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'add_attachment_with_bytes',
        expect.objectContaining({ filename: 'note.webm', mimeType: 'audio/webm' }),
      )
    })
  })

  it('attaches every file picked, past one that is refused', async () => {
    stubAttach()
    await attach(
      new File(['a'], 'a.txt', { type: 'text/plain' }),
      new File(['MZ'], 'setup.exe', { type: 'application/x-msdownload' }),
      new File(['b'], 'b.txt', { type: 'text/plain' }),
    )
    const stored = () =>
      mockedInvoke.mock.calls
        .filter(([command]) => command === 'add_attachment_with_bytes')
        .map(([, args]) => (args as { filename: string }).filename)
    await waitFor(() => expect(stored()).toEqual(['a.txt', 'b.txt']))
    expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1)
  })

  it('the file is a step of undo of its own, after the words typed before it', async () => {
    useUndoStore.setState({ pages: new Map() })
    stubAttach([{ device_id: 'DEV', seq: 2 }])
    onTestFinished(
      registerActiveDraftFlush('BLOCK_1', async () => {
        useUndoStore.getState().onNewAction('PAGE_1', [{ device_id: 'DEV', seq: 1 }])
      }),
    )
    await attach(new File(['a'], 'a.txt', { type: 'text/plain' }))
    await waitFor(() =>
      expect(
        useUndoStore
          .getState()
          .pages.get('PAGE_1')
          ?.undoStack.map((step) => step.refs?.[0]?.seq),
      ).toEqual([2, 1]),
    )
  })

  it('a failed attach toasts the failure', async () => {
    stubPropertySlashInvoke({
      add_attachment_with_bytes: () => {
        throw new Error('disk full')
      },
    })

    await attach(new File([new Uint8Array([1, 2, 3, 4])], 'photo.png', { type: 'image/png' }))

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.attachFileFailed')
    })
  })

  it('rejects a disallowed file type: no add IPC, surfaces an error toast', async () => {
    const input = interceptFileInput()
    const fileRead = vi.spyOn(FileReader.prototype, 'readAsDataURL')
    try {
      const { result } = renderHook(() => useSlashCommandProperty())
      const { ctx } = makeSyntheticCtx()
      await result.current.exact['attach']?.(ctx, { id: 'attach', label: 'ATTACH' })

      const el = input.get()
      const file = new File([new Uint8Array([0, 1])], 'evil.exe', {
        type: 'application/x-msdownload',
      })
      Object.defineProperty(el, 'files', { value: [file] })
      el.dispatchEvent(new Event('change'))

      await waitFor(() => {
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
          'blockTree.attachmentTypeNotAllowed:{"filename":"evil.exe"}',
        )
      })
      // The upload itself runs past this point; the refusal shows in the file never being read.
      expect(fileRead).not.toHaveBeenCalled()
    } finally {
      fileRead.mockRestore()
      input.restore()
    }
  })

  // What WebKit frees while the dialog is open is an input nothing holds; jsdom cannot show that.
  it.each(['change', 'cancel'])(
    'the page holds the input until its dialog answers with %s',
    async (answer) => {
      const input = interceptFileInput()
      try {
        const { result } = renderHook(() => useSlashCommandProperty())
        const { ctx } = makeSyntheticCtx()
        await result.current.exact['attach']?.(ctx, { id: 'attach', label: 'ATTACH' })

        expect(input.get()).toBeInTheDocument()
        expect(input.get()).not.toBeVisible()
        input.get().dispatchEvent(new Event(answer))
        expect(input.get()).not.toBeInTheDocument()
      } finally {
        input.restore()
      }
    },
  )

  it('surfaces toast + logger.warn when input.click() throws', async () => {
    const clickMock = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {
      throw new Error('mock click')
    })
    try {
      const { result } = renderHook(() => useSlashCommandProperty())
      const { ctx } = makeSyntheticCtx()
      await result.current.exact['attach']?.(ctx, { id: 'attach', label: 'ATTACH' })
      expect(clickMock).toHaveBeenCalled()
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith('attachments.openFileDialogFailed')
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
        'useBlockSlashCommands',
        'input.click failed',
        undefined,
        expect.any(Error),
      )
      expect(document.querySelector('input[type="file"]')).toBeNull()
    } finally {
      clickMock.mockRestore()
    }
  })
})

describe('useSlashCommandProperty — voice', () => {
  it('/voice opens the recorder for the block it ran in, writing nothing itself', async () => {
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx, openVoiceNoteRecorder } = makeSyntheticCtx({ blockId: 'VOICE_BLOCK' })
    await result.current.exact['voice']?.(ctx, { id: 'voice', label: 'VOICE' })
    expect(openVoiceNoteRecorder).toHaveBeenCalledExactlyOnceWith('VOICE_BLOCK')
    expect(mockedInvoke).not.toHaveBeenCalled()
  })
})

describe('useSlashCommandProperty — table identity', () => {
  it('returns a stable table identity across rerenders', () => {
    const { result, rerender } = renderHook(() => useSlashCommandProperty())
    const first = result.current
    rerender()
    expect(result.current).toBe(first)
  })

  it('exposes the expected exact + prefix surface', () => {
    const { result } = renderHook(() => useSlashCommandProperty())
    expect(Object.keys(result.current.exact).toSorted()).toEqual(
      [
        'todo',
        'doing',
        'cancelled',
        'done',
        'priority-high',
        'priority-medium',
        'priority-low',
        'assignee',
        'location',
        'effort',
        'repeat',
        'attach',
        'voice',
        'meeting',
      ].toSorted(),
    )
    expect(result.current.prefix.map(([p]) => p)).toEqual([
      'assignee-',
      'location-',
      'effort-',
      'repeat-limit-',
      'repeat-',
    ])
  })
})

describe('useSlashCommandProperty — /meeting (#5364)', () => {
  it('opens the meeting dialog for the block', async () => {
    const { result } = renderHook(() => useSlashCommandProperty())
    const { ctx } = makeSyntheticCtx()
    const openMeetingDialog = vi.fn()
    await result.current.exact['meeting']?.(
      { ...ctx, openMeetingDialog },
      { id: 'meeting', label: 'MEETING' },
    )
    expect(openMeetingDialog).toHaveBeenCalledWith('BLOCK_1')
  })
})
