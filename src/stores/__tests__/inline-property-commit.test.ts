/**
 * The block editor's typed `key:: value` lines, committed
 * against the REAL tauri-mock dispatch and read back from it: a key in another
 * spelling lands on the reserved key or definition it folds to, the
 * recurrence rule is a property line (P4), and a value that cannot be stored
 * stays as text with one toast naming it.
 */

import type { InvokeArgs } from '@tauri-apps/api/core'
import { invoke } from '@tauri-apps/api/core'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlock, makeBlockRow, makePropertyRow, withOps } from '@/__tests__/fixtures'
import { type TypedInvokeHandlers, stubInvoke } from '@/__tests__/helpers/invoke'
import type { BlockRow, PropertyRow } from '@/lib/bindings'
import { dayFromToday, getTodayString } from '@/lib/date-utils'
import { parseInlineProperties } from '@/lib/inline-property-parse'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks, spacePropertyDefs } from '@/lib/tauri-mock/seed'
import {
  bumpFlushSeq,
  commitCheckboxState,
  commitInlineProperties,
} from '@/stores/inline-property-commit'
import { createPageBlockStore } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

const BLOCK = SEED_IDS.BLOCK_GS_1

async function commit(content: string, pageStore?: ReturnType<typeof createPageBlockStore>) {
  const edit = vi.fn<(blockId: string, content: string) => Promise<boolean>>(() =>
    Promise.resolve(true),
  )
  await commitInlineProperties({
    blockId: BLOCK,
    content,
    inlineProps: parseInlineProperties(content),
    mySeq: bumpFlushSeq(BLOCK),
    edit,
    pageStore,
    rootParentId: null,
    spaceId: useSpaceStore.getState().currentSpaceId,
  })
  return edit
}

/** Whether the commit asked if the task repeats, which only a page to reload needs. */
const looksUpRepeat = () =>
  vi
    .mocked(invoke)
    .mock.calls.some(
      ([cmd, args]) => cmd === 'get_property' && (args as { key: string }).key === 'repeat',
    )

function stored(): { row: BlockRow; properties: PropertyRow[] } {
  return {
    row: dispatch('get_block', { blockId: BLOCK }) as BlockRow,
    properties: dispatch('get_properties', { blockId: BLOCK }) as PropertyRow[],
  }
}

describe('commitInlineProperties (#5160 Phase 4b)', () => {
  beforeEach(() => {
    seedBlocks()
    // The block is in the active space, whose definitions apply.
    useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
    vi.clearAllMocks()
    vi.mocked(invoke).mockImplementation(async (cmd: string, args?: InvokeArgs) =>
      dispatch(cmd, args),
    )
  })

  // `repeat_until` is already folded, yet names `repeat-until`: a key with no
  // definition spelled so still needs the definitions listed.
  it('a key typed in another case or with `-` lands on the key it folds to (D13)', async () => {
    const edit = await commit(
      'task\nPriority:: 1\nConText:: @home\nrepeat_until:: 2026-12-31\ndue:: 2026-06-01',
    )

    expect(edit).toHaveBeenCalledExactlyOnceWith(BLOCK, 'task')
    const { row, properties } = stored()
    expect(row.priority).toBe('1')
    expect(properties.map((p) => [p.key, p.value_text ?? p.value_date])).toEqual(
      expect.arrayContaining([
        ['context', '@home'],
        ['repeat-until', '2026-12-31'],
        ['due', '2026-06-01'],
      ]),
    )
    expect(properties.map((p) => p.key)).not.toContain('ConText')
    expect(row.due_date).toBeNull()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a value a `date` definition refuses stays as text, as in the app', async () => {
    dispatch('create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'due',
      valueType: 'date',
      options: null,
    })
    const edit = await commit('task\ndue:: soon')

    expect(edit).toHaveBeenCalledExactlyOnceWith(BLOCK, 'task\ndue:: soon')
    expect(stored().properties.map((p) => p.key)).not.toContain('due')
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      `Kept as text: due:: soon. Write a date as ${getTodayString()}.`,
    )

    vi.clearAllMocks()
    await commit('task\ndue:: tomorrow')
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      `Kept as text: due:: tomorrow. Write a date as ${dayFromToday(1)}.`,
    )
  })

  it('a repeat in words is written as its rule', async () => {
    await commit('task\nrepeat:: Every 2 weeks')
    expect(stored().properties.find((p) => p.key === 'repeat')?.value_text).toBe('+2w')
    expect(toast.error).not.toHaveBeenCalled()
  })

  // A datetime key reads a local or zoned time to its canonical UTC
  // value; a day alone is no datetime and stays as text.
  it('a value a `datetime` definition reads is stored as UTC, and one it does not stays as text', async () => {
    dispatch('create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'start',
      valueType: 'datetime',
      options: null,
    })
    const edit = await commit('task\nstart:: 2026-11-14T09:30+01:00')

    expect(edit).toHaveBeenCalledExactlyOnceWith(BLOCK, 'task')
    expect(stored().properties.find((p) => p.key === 'start')?.value_date).toBe('2026-11-14T08:30Z')

    vi.clearAllMocks()
    const kept = await commit('task\nstart:: 2026-11-20')
    expect(kept).toHaveBeenCalledExactlyOnceWith(BLOCK, 'task\nstart:: 2026-11-20')
    expect(stored().properties.find((p) => p.key === 'start')?.value_date).toBe('2026-11-14T08:30Z')
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Kept as text: start:: 2026-11-20')
  })

  it('a ref value names a page by title or `[[id]]`, and one naming none stays text (D11)', async () => {
    for (const key of ['owner', 'approver', 'watcher']) {
      dispatch('create_property_def', {
        spaceId: SEED_IDS.SPACE_PERSONAL,
        key,
        valueType: 'ref',
        options: null,
      })
    }

    const edit = await commit(
      `task\nowner:: getting started\napprover:: [[${SEED_IDS.PAGE_QUICK_NOTES}]]\nwatcher:: Nobody`,
    )

    expect(edit).toHaveBeenCalledExactlyOnceWith(BLOCK, 'task\nwatcher:: Nobody')
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Kept as text: watcher:: Nobody')
    expect(stored().properties.map((p) => [p.key, p.value_ref])).toEqual(
      expect.arrayContaining([
        ['owner', SEED_IDS.PAGE_GETTING_STARTED],
        ['approver', SEED_IDS.PAGE_QUICK_NOTES],
      ]),
    )
  })

  it('lists the definitions once per save, however many new keys it holds (D13)', async () => {
    await commit('task\nmood:: calm\nenergy:: high')

    const listings = vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'list_property_defs')
    expect(listings).toHaveLength(1)
    expect(stored().properties.map((p) => p.key)).toEqual(
      expect.arrayContaining(['mood', 'energy']),
    )
  })

  it('a typed recurrence rule is a property (P4)', async () => {
    await commit('task\nrepeat:: +1w')

    expect(stored().properties.find((p) => p.key === 'repeat')?.value_text).toBe('+1w')
  })

  // These four are columns of the block, which its row draws its chips from.
  it('shows a typed date, priority and task state on the page at once', async () => {
    const pageStore = createPageBlockStore(SEED_IDS.PAGE_GETTING_STARTED)
    await pageStore.getState().load()
    const shown = () => {
      const block = pageStore.getState().blocksById.get(BLOCK)
      return [block?.due_date, block?.scheduled_date, block?.priority, block?.todo_state]
    }
    expect(shown()).toEqual([null, null, null, null])
    const others = pageStore.getState().blocks.filter((b) => b.id !== BLOCK)

    await commit(
      'task\ndue-date:: 2026-12-25\nscheduled-date:: 2026-12-24\npriority:: 1\ntodo-state:: DOING',
      pageStore,
    )

    expect(shown()).toEqual(['2026-12-25', '2026-12-24', '1', 'DOING'])
    expect(pageStore.getState().blocks.filter((b) => b.id !== BLOCK)).toEqual(others)
  })

  it('leaves the rows of the page alone for a property that is no column', async () => {
    const pageStore = createPageBlockStore(SEED_IDS.PAGE_GETTING_STARTED)
    await pageStore.getState().load()
    const { blocks } = pageStore.getState()

    await commit('task\nmood:: calm', pageStore)

    expect(stored().properties.map((p) => p.key)).toContain('mood')
    expect(pageStore.getState().blocks).toBe(blocks)
  })

  it('a typed DONE on an undated repeating task says the repeat needs a date', async () => {
    const edit = await commit('task\nrepeat:: +1w\ntodo_state:: DONE')

    expect(edit).toHaveBeenCalledExactlyOnceWith(BLOCK, 'task')
    expect(stored().row.todo_state).toBe('DONE')
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
      'No next occurrence: the repeat needs a due or scheduled date.',
    )
    expect(looksUpRepeat()).toBe(false)
  })

  it('a typed task state shows the next occurrence, and takes it off the page again', async () => {
    const store = createPageBlockStore(SEED_IDS.PAGE_GETTING_STARTED)
    await store.getState().load()
    dispatch('set_due_date', { blockId: BLOCK, date: '2026-06-01' })
    const before = store.getState().blocks.map((b) => b.id)

    await commit('task\nrepeat:: +1w\ntodo_state:: DONE\nmood:: calm', store)
    const [next, ...more] = store.getState().blocks.filter((b) => !before.includes(b.id))
    expect(next?.due_date).toBe('2026-06-08')
    expect(more).toEqual([])

    await commit('task\ntodo_state:: CANCELLED', store)
    expect(store.getState().blocks.map((b) => b.id)).toEqual(before)
  })

  it('a value that cannot be stored stays as text, and one toast names it (D11)', async () => {
    dispatch('create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'estimate',
      valueType: 'number',
      options: null,
    })

    const edit = await commit('task\nproject:: delta\nEstimate:: lots\ncontext:: @desk')

    expect(edit).toHaveBeenCalledExactlyOnceWith(BLOCK, 'task\nproject:: delta\nEstimate:: lots')
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      'Kept as text: project:: delta, Estimate:: lots',
    )
    const keys = stored().properties.map((p) => p.key)
    expect(keys).toContain('context')
    expect(keys).not.toContain('estimate')
  })

  // Under a definition that holds several values the typed line is
  // the list of its items.
  it('a typed list under a list definition is stored as its items', async () => {
    dispatch('create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'stages',
      valueType: 'text',
      options: null,
      multiple: true,
    })

    const edit = await commit('task\nstages:: draft, "review, final"')

    expect(edit).toHaveBeenCalledExactlyOnceWith(BLOCK, 'task')
    expect(stored().properties.find((p) => p.key === 'stages')?.value_list).toEqual([
      'draft',
      'review, final',
    ])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a ref list names each page by title or `[[id]]`; one naming none keeps the line as text', async () => {
    dispatch('create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'links',
      valueType: 'ref',
      options: null,
      multiple: true,
    })

    await commit(`task\nlinks:: getting started, [[${SEED_IDS.PAGE_QUICK_NOTES}]]`)
    expect(stored().properties.find((p) => p.key === 'links')?.value_list).toEqual([
      SEED_IDS.PAGE_GETTING_STARTED,
      SEED_IDS.PAGE_QUICK_NOTES,
    ])

    const edit = await commit('task\nlinks:: getting started, Nobody')
    expect(edit).toHaveBeenCalledExactlyOnceWith(BLOCK, 'task\nlinks:: getting started, Nobody')
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      'Kept as text: links:: getting started, Nobody',
    )
  })

  it('a name beyond a to z is a property in the space that has it, and text elsewhere', async () => {
    spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).set('Größe', {
      key: 'Größe',
      value_type: 'number',
      options: null,
    })

    const edit = await commit('table\nGro\u0308ße:: 5\nLänge:: 7')

    expect(edit).toHaveBeenCalledExactlyOnceWith(BLOCK, 'table\nLänge:: 7')
    expect(stored().properties.map((p) => [p.key, p.value_num])).toContainEqual(['Größe', 5])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a key that folds to two definitions names neither and stays as typed (D13)', async () => {
    dispatch('create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'due-date',
      valueType: 'text',
      options: null,
    })

    const edit = await commit('task\nDue-Date:: soon')

    expect(edit).toHaveBeenCalledExactlyOnceWith(BLOCK, 'task')
    const { row, properties } = stored()
    expect(properties.map((p) => [p.key, p.value_text])).toContainEqual(['Due-Date', 'soon'])
    expect(row.due_date).toBeNull()
  })
})

describe('commitCheckboxState — a typed `- [x]` on a repeating task (#5285)', () => {
  const REPEAT = makePropertyRow({ key: 'repeat', value_text: '+1w' })

  beforeEach(() => {
    vi.clearAllMocks()
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  })

  afterEach(() => {
    useSpaceStore.setState({ currentSpaceId: null })
  })

  /** Folds a typed task on BLOCK_1 into `todoState`; returns the page's block ids afterwards. */
  async function commitTask(
    repeat: PropertyRow | null,
    overrides: TypedInvokeHandlers = {},
    todoState: 'DONE' | 'CANCELLED' = 'DONE',
    onPage = true,
  ): Promise<string[]> {
    stubInvoke(vi.mocked(invoke), {
      set_todo_state: () => withOps(makeBlockRow({ id: 'BLOCK_1', todo_state: 'DONE' })),
      get_property: (args) => (args['key'] === 'repeat' ? repeat : null),
      get_batch_properties: () => ({}),
      // The page as the backend holds it after the DONE: the block and its next occurrence.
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
    const pageStore = createPageBlockStore('PAGE_1')
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', parent_id: 'PAGE_1' })] })

    await commitCheckboxState({
      blockId: 'BLOCK_1',
      content: '- [x] task',
      cleanContent: 'task',
      todoState,
      mySeq: bumpFlushSeq('BLOCK_1'),
      edit: () => Promise.resolve(true),
      pageStore: onPage ? pageStore : undefined,
      rootParentId: null,
    })
    return pageStore.getState().blocks.map((b) => b.id)
  }

  it.each([
    ['shows the next occurrence of a repeating task', REPEAT, ['BLOCK_1', 'BLOCK_NEXT']],
    ['does not reload for a task without repeat', null, ['BLOCK_1']],
  ])('%s', async (_name, repeat, ids) => {
    expect(await commitTask(repeat)).toEqual(ids)
  })

  it('cancels a repeating task without asking, and shows what is left', async () => {
    expect(await commitTask(REPEAT, {}, 'CANCELLED')).toEqual(['BLOCK_1', 'BLOCK_NEXT'])
  })

  it('looks up no repeat for a block off its page', async () => {
    await commitTask(REPEAT, {}, 'DONE', false)
    expect(looksUpRepeat()).toBe(false)
  })

  it('does not reload when set_todo_state fails', async () => {
    const ids = await commitTask(REPEAT, {
      set_todo_state: () => {
        throw new Error('IPC down')
      },
    })

    expect(ids).toEqual(['BLOCK_1'])
  })
})
