/**
 * Tests for src/lib/agenda-filters.ts — pure filter execution engine.
 *
 * Verifies the AgendaFilter[] → `filtered_blocks_query` translation,
 * the tag-id resolution path, the empty-filter default
 * branch, and edge cases.
 */

import { invoke } from '@tauri-apps/api/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import {
  type CommandReturns,
  mockInvokeCommands,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import {
  AGENDA_QUERY_LIMIT,
  executeAgendaFilters,
  loadMoreAgendaFilters,
  loadMoreUnfilteredAgenda,
  toFutureDatePreset,
  toPastDatePreset,
  unionRanges,
} from '@/lib/agenda-filters'
import type { BlockRow, TagCacheRow } from '@/lib/bindings'
import type { AgendaFilter } from '@/lib/filter-dimension-metadata'
import { loadTemplatePageIds } from '@/lib/template-utils'

// The template pages are read by `query_by_property` too; these tests count the agenda's own.
vi.mock('@/lib/template-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/template-utils')>()),
  loadTemplatePageIds: vi.fn(async () => new Set()),
}))

const mockedInvoke = vi.mocked(invoke)

/**
 * One `PageResponse<BlockRow>` — the shape all three agenda commands answer
 * with. The `next_cursor` / `has_more` / `total_count` tail was spelled
 * out at every stub in this file; only `items` and the occasional cursor differ.
 */
function page(items: BlockRow[], rest: Partial<Omit<AgendaPage, 'items'>> = {}): AgendaPage {
  return { items, next_cursor: null, has_more: false, total_count: null, ...rest }
}

type AgendaPage = CommandReturns['query_by_property']

const emptyPage = page([])

/**
 * Install the three commands `agenda-filters` can fire, each defaulted to an
 * empty page so a test only names the one it is about. Anything else still
 * goes to `strictInvokeFallback` and fails by name.
 */
function stubAgenda(handlers: TypedInvokeHandlers = {}): void {
  mockedInvoke.mockImplementation(
    mockInvokeCommands({
      filtered_blocks_query: () => emptyPage,
      query_by_property: () => emptyPage,
      list_undated_tasks: () => emptyPage,
      ...handlers,
    }),
  )
}

/** A `TagCacheRow`. The switches this file used to install omitted `updated_at`. */
function tagRow(tagId: string, name: string): TagCacheRow {
  return { tag_id: tagId, name, usage_count: 1, updated_at: '2025-03-01T00:00:00Z' }
}

beforeEach(() => {
  vi.clearAllMocks()
  stubAgenda()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('template pages', () => {
  const rows = [
    makeBlock({ id: 'IN_TEMPLATE', page_id: 'TEMPLATE', todo_state: 'TODO' }),
    makeBlock({ id: 'IN_PAGE', page_id: 'PAGE', todo_state: 'TODO' }),
  ]

  it('leaves their tasks out, with a filter and without one', async () => {
    vi.mocked(loadTemplatePageIds).mockResolvedValue(new Set(['TEMPLATE']))
    stubAgenda({
      filtered_blocks_query: () => page(rows),
      list_undated_tasks: () => page(rows),
    })

    const unfiltered = await executeAgendaFilters([], 'SPACE_1')
    expect(unfiltered.blocks.map((b) => b.id)).toEqual(['IN_PAGE'])
    const filtered = await executeAgendaFilters(
      [{ dimension: 'status', values: ['TODO'] }],
      'SPACE_1',
    )
    expect(filtered.blocks.map((b) => b.id)).toEqual(['IN_PAGE'])
    vi.mocked(loadTemplatePageIds).mockResolvedValue(new Set())
  })

  it('are read beside the tasks, not before them', async () => {
    vi.mocked(loadTemplatePageIds).mockReturnValueOnce(new Promise(() => {}))
    stubAgenda({ filtered_blocks_query: () => page(rows) })
    void executeAgendaFilters([{ dimension: 'status', values: ['TODO'] }], 'SPACE_1')
    await vi.waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith('filtered_blocks_query', expect.anything()),
    )
  })

  it('reads on past a page of rows that are all in a template', async () => {
    vi.mocked(loadTemplatePageIds).mockResolvedValue(new Set(['TEMPLATE']))
    stubAgenda({
      list_undated_tasks: (args) =>
        args['cursor'] === 'c1'
          ? page([makeBlock({ id: 'IN_PAGE', page_id: 'PAGE' })])
          : {
              ...page([makeBlock({ id: 'IN_TEMPLATE', page_id: 'TEMPLATE' })]),
              has_more: true,
              next_cursor: 'c1',
            },
    })
    const result = await executeAgendaFilters([], 'SPACE_1')
    expect(result.blocks.map((b) => b.id)).toEqual(['IN_PAGE'])
    expect(result.hasMore).toBe(false)
    vi.mocked(loadTemplatePageIds).mockResolvedValue(new Set())
  })
})

// ---------------------------------------------------------------------------
// Preset mapping helpers
// ---------------------------------------------------------------------------

describe('AGENDA_QUERY_LIMIT', () => {
  it('is 200 (limit-clamp-followup Phase 1: pinned to PageRequest::new cap)', () => {
    expect(AGENDA_QUERY_LIMIT).toBe(200)
  })
})

describe('toFutureDatePreset', () => {
  it('maps known labels to presets', () => {
    expect(toFutureDatePreset('Today')).toBe('today')
    expect(toFutureDatePreset('This week')).toBe('this-week')
    expect(toFutureDatePreset('This month')).toBe('this-month')
    expect(toFutureDatePreset('Next 7 days')).toBe('next-7-days')
    expect(toFutureDatePreset('Next 14 days')).toBe('next-14-days')
    expect(toFutureDatePreset('Next 30 days')).toBe('next-30-days')
  })

  it('returns null for unknown labels', () => {
    expect(toFutureDatePreset('Unknown')).toBeNull()
    expect(toFutureDatePreset('')).toBeNull()
  })
})

describe('toPastDatePreset', () => {
  it('maps known labels to presets', () => {
    expect(toPastDatePreset('Today')).toBe('today')
    expect(toPastDatePreset('This week')).toBe('this-week')
    expect(toPastDatePreset('This month')).toBe('this-month')
    expect(toPastDatePreset('Last 7 days')).toBe('last-7-days')
    expect(toPastDatePreset('Last 30 days')).toBe('last-30-days')
  })

  it('returns null for unknown labels', () => {
    expect(toPastDatePreset('Unknown')).toBeNull()
    expect(toPastDatePreset('Next 7 days')).toBeNull()
  })
})

describe('unionRanges', () => {
  it('spans the earliest start and latest end whichever range comes first', () => {
    const month = { start: '2025-03-01', end: '2025-03-31' }
    const today = { start: '2025-03-15', end: '2025-03-15' }
    expect(unionRanges([month, today])).toEqual(month)
    expect(unionRanges([today, month])).toEqual(month)
  })

  it('is null for no ranges', () => {
    expect(unionRanges([])).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Extract every `filtered_blocks_query` invocation argument. */
function filteredCalls(): Array<Record<string, unknown>> {
  return mockedInvoke.mock.calls
    .filter(([cmd]) => cmd === 'filtered_blocks_query')
    .map(([, args]) => args as Record<string, unknown>)
}

// ---------------------------------------------------------------------------
// executeAgendaFilters — empty filter list (default unfiltered branch)
// ---------------------------------------------------------------------------

describe('executeAgendaFilters', () => {
  describe('empty filter list', () => {
    it('returns merged due_date and scheduled_date blocks', async () => {
      const dueBlock = makeBlock({ id: 'due-1', due_date: '2025-01-15' })
      const schedBlock = makeBlock({ id: 'sched-1', scheduled_date: '2025-01-16' })

      stubAgenda({
        // query_by_property params nest under `request`.
        query_by_property: (args) => {
          const req = args['request'] as Record<string, unknown>
          if (req['key'] === 'due_date') {
            return page([dueBlock])
          }
          if (req['key'] === 'scheduled_date') {
            return page([schedBlock])
          }
          return emptyPage
        },
      })

      const result = await executeAgendaFilters([], 'SPACE_1')

      expect(result.blocks).toHaveLength(2)
      expect(result.blocks.map((b) => b.id)).toEqual(['due-1', 'sched-1'])
      expect(result.hasMore).toBe(false)
      expect(result.cursor).toBeNull()
    })

    it('does NOT dispatch filtered_blocks_query when filters are empty', async () => {
      await executeAgendaFilters([], 'SPACE_1')
      expect(filteredCalls()).toHaveLength(0)
    })

    it('deduplicates blocks present in both due_date and scheduled_date results', async () => {
      const block = makeBlock({
        id: 'both-1',
        due_date: '2025-01-15',
        scheduled_date: '2025-01-14',
      })

      // Both dated sources answer with the SAME block — the duplicate the
      // merge has to collapse.
      stubAgenda({
        query_by_property: () => page([block]),
      })

      const result = await executeAgendaFilters([], 'SPACE_1')

      expect(result.blocks).toHaveLength(1)
      expect(result.blocks[0]?.id).toBe('both-1')
    })

    it('returns empty when no dated blocks exist', async () => {
      const result = await executeAgendaFilters([], 'SPACE_1')
      expect(result.blocks).toHaveLength(0)
    })

    it('includes undated tasks in results', async () => {
      const dueBlock = makeBlock({ id: 'due-1', due_date: '2025-01-15' })
      const undatedBlock = makeBlock({
        id: 'undated-1',
        todo_state: 'TODO',
        due_date: null,
        scheduled_date: null,
        page_id: 'PAGE1',
      })

      stubAgenda({
        list_undated_tasks: () => page([undatedBlock]),
        query_by_property: (args) => {
          const req = args['request'] as Record<string, unknown>
          if (req['key'] === 'due_date') {
            return page([dueBlock])
          }
          return emptyPage
        },
      })

      const result = await executeAgendaFilters([], 'SPACE_1')

      expect(result.blocks).toHaveLength(2)
      expect(result.blocks.map((b) => b.id)).toEqual(['due-1', 'undated-1'])
    })

    // The no-filter branch previously walked every source to
    // exhaustion (paying the full IPC cost) and returned hasMore:false,
    // after which the view sliced to 200 rows and silently dropped the
    // rest with no load-more. It must now fetch ONE window per source
    // and surface the remainder via hasMore + a composite cursor.
    it('#721: fetches one window per source and surfaces the remainder via hasMore + cursor', async () => {
      const undatedPage1 = makeBlock({ id: 'undated-page-1', todo_state: 'TODO' })

      let undatedCallCount = 0
      stubAgenda({
        list_undated_tasks: (args) => {
          undatedCallCount++
          expect(args['cursor']).toBeNull()
          return page([undatedPage1], { next_cursor: 'CURSOR_PAGE_2', has_more: true })
        },
      })

      const result = await executeAgendaFilters([], 'SPACE_1')

      // Exactly ONE window — no exhaustion walk.
      expect(undatedCallCount).toBe(1)
      expect(result.blocks.map((b) => b.id)).toEqual(['undated-page-1'])
      // The >200-row remainder is NOT silently dropped: load-more is offered.
      expect(result.hasMore).toBe(true)
      expect(result.cursor).not.toBeNull()
    })

    it('#721: load-more resumes only non-exhausted sources from their own cursors', async () => {
      const duePage1 = makeBlock({ id: 'due-1', due_date: '2025-01-15' })
      const duePage2 = makeBlock({ id: 'due-2', due_date: '2025-02-15' })
      const schedPage1 = makeBlock({ id: 'sched-1', scheduled_date: '2025-01-16' })

      stubAgenda({
        query_by_property: (args) => {
          const req = args['request'] as Record<string, unknown>
          if (req['key'] === 'due_date') {
            if (req['cursor'] === 'DUE_CURSOR_2') {
              return page([duePage2])
            }
            return page([duePage1], { next_cursor: 'DUE_CURSOR_2', has_more: true })
          }
          if (req['key'] === 'scheduled_date') {
            return page([schedPage1])
          }
          return emptyPage
        },
      })

      const page1 = await executeAgendaFilters([], 'SPACE_1')
      expect(page1.blocks.map((b) => b.id)).toEqual(['due-1', 'sched-1'])
      expect(page1.hasMore).toBe(true)
      expect(page1.cursor).not.toBeNull()

      mockedInvoke.mockClear()
      const page2 = await loadMoreUnfilteredAgenda(page1.cursor as string, 'SPACE_1')

      // Only the due_date source had more pages — the exhausted
      // scheduled_date / undated sources are not re-queried.
      const calls = mockedInvoke.mock.calls as Array<[string, Record<string, unknown>]>
      expect(calls).toHaveLength(1)
      expect(calls[0]?.[0]).toBe('query_by_property')
      // query_by_property params now nest under `request`.
      const reqArg = calls[0]?.[1]?.['request'] as Record<string, unknown>
      expect(reqArg?.['key']).toBe('due_date')
      expect(reqArg?.['cursor']).toBe('DUE_CURSOR_2')

      expect(page2.blocks.map((b) => b.id)).toEqual(['due-2'])
      expect(page2.hasMore).toBe(false)
      expect(page2.cursor).toBeNull()
    })

    it('#721: loadMoreUnfilteredAgenda rejects a foreign (non-composite) cursor', async () => {
      const result = await loadMoreUnfilteredAgenda('SOME_BACKEND_KEYSET_CURSOR', 'SPACE_1')
      expect(result.blocks).toHaveLength(0)
      expect(result.hasMore).toBe(false)
      expect(result.cursor).toBeNull()
      expect(mockedInvoke).not.toHaveBeenCalled()
    })

    // The composite cursor is `agenda-unfiltered:<JSON>`; the decoder
    // used to only check that the JSON was AN object, not that its fields
    // were the `string | null | undefined` the pagination call requires. A
    // wrong-typed `due` must reject the whole cursor rather than reach
    // `queryByProperty` as a bogus backend cursor.
    it('#3881: loadMoreUnfilteredAgenda rejects a well-formed-JSON cursor whose field is wrong-typed', async () => {
      const cursor = `agenda-unfiltered:${JSON.stringify({ due: 42, scheduled: 'SCHED_2' })}`
      const result = await loadMoreUnfilteredAgenda(cursor, 'SPACE_1')
      expect(result.blocks).toHaveLength(0)
      expect(result.hasMore).toBe(false)
      expect(result.cursor).toBeNull()
      expect(mockedInvoke).not.toHaveBeenCalled()
    })

    it('loadMoreUnfilteredAgenda reads an unparsable or non-object payload as exhausted', async () => {
      for (const payload of ['not json', 'null', '42']) {
        expect(await loadMoreUnfilteredAgenda(`agenda-unfiltered:${payload}`, 'SPACE_1')).toEqual({
          blocks: [],
          hasMore: false,
          cursor: null,
        })
      }
      expect(mockedInvoke).not.toHaveBeenCalled()
    })

    it('loadMoreUnfilteredAgenda rejects a composite payload without its namespace prefix', async () => {
      const payload = JSON.stringify({ due: 'DUE_2' })
      // A same-length prefix from another namespace, and none at all.
      for (const cursor of [`agenda-elsewhere-:${payload}`, payload]) {
        expect(await loadMoreUnfilteredAgenda(cursor, 'SPACE_1')).toEqual({
          blocks: [],
          hasMore: false,
          cursor: null,
        })
      }
      expect(mockedInvoke).not.toHaveBeenCalled()
    })

    /** Page 1 of the unfiltered agenda, where only `source` has a second page. */
    async function firstPageWithMoreIn(
      source: 'scheduled_date' | 'undated',
    ): Promise<{ cursor: string | null; hasMore: boolean }> {
      const more = { next_cursor: `${source}_2`, has_more: true }
      stubAgenda({
        query_by_property: (args) => {
          const req = args['request'] as Record<string, unknown>
          if (req['cursor'] === `${source}_2`) return page([makeBlock({ id: `${source}-2` })])
          return req['key'] === source ? page([makeBlock({ id: `${source}-1` })], more) : emptyPage
        },
        list_undated_tasks: (args) => {
          if (args['cursor'] === `${source}_2`) return page([makeBlock({ id: `${source}-2` })])
          return source === 'undated' ? page([makeBlock({ id: 'undated-1' })], more) : emptyPage
        },
      })
      const first = await executeAgendaFilters([], 'SPACE_1')
      return { cursor: first.cursor, hasMore: first.hasMore }
    }

    it.each(['scheduled_date', 'undated'] as const)(
      'load-more resumes %s alone when it is the only source with more',
      async (source) => {
        const first = await firstPageWithMoreIn(source)
        expect(first.hasMore).toBe(true)

        mockedInvoke.mockClear()
        const next = await loadMoreUnfilteredAgenda(first.cursor as string, 'SPACE_1')

        const calls = mockedInvoke.mock.calls.map(([cmd, args]) => {
          const a = args as Record<string, unknown>
          const req = (a['request'] ?? a) as Record<string, unknown>
          return [cmd, req['cursor']]
        })
        expect(calls).toEqual([
          [source === 'undated' ? 'list_undated_tasks' : 'query_by_property', `${source}_2`],
        ])
        expect(next).toEqual({
          blocks: [expect.objectContaining({ id: `${source}-2` })],
          hasMore: false,
          cursor: null,
        })
      },
    )

    it('treats a source that has more but no cursor as exhausted', async () => {
      const noCursor = { next_cursor: null, has_more: true }
      stubAgenda({
        query_by_property: () => page([], noCursor),
        list_undated_tasks: () => page([], noCursor),
      })

      const result = await executeAgendaFilters([], 'SPACE_1')

      expect(result).toEqual({ blocks: [], hasMore: false, cursor: null })
    })

    it('loadMoreUnfilteredAgenda dispatches nothing when spaceId is null', async () => {
      const { cursor } = await firstPageWithMoreIn('scheduled_date')
      mockedInvoke.mockClear()

      expect(await loadMoreUnfilteredAgenda(cursor as string, null)).toEqual({
        blocks: [],
        hasMore: false,
        cursor: null,
      })
      expect(mockedInvoke).not.toHaveBeenCalled()
    })
  })

  // -------------------------------------------------------------------------
  // active-filter branch — single filtered_blocks_query call
  // -------------------------------------------------------------------------

  describe('active filters dispatch a single filtered_blocks_query IPC', () => {
    it('does not call listUndatedTasks / queryByProperty / listBlocks when filters are active', async () => {
      const block = makeBlock({ id: 'b1', todo_state: 'TODO' })
      stubAgenda({
        filtered_blocks_query: () => page([block]),
      })

      await executeAgendaFilters([{ dimension: 'status', values: ['TODO'] }], 'SPACE_1')

      const cmds = mockedInvoke.mock.calls.map(([cmd]) => cmd)
      expect(cmds.filter((c) => c === 'list_undated_tasks')).toHaveLength(0)
      expect(cmds.filter((c) => c === 'query_by_property')).toHaveLength(0)
      expect(cmds.filter((c) => c === 'list_blocks')).toHaveLength(0)
      // Exactly ONE filtered_blocks_query.
      expect(filteredCalls()).toHaveLength(1)
    })
  })

  describe('status filter translation', () => {
    it('translates a multi-value status filter into ONE PropertyFilter with valueTextIn', async () => {
      const todoBlock = makeBlock({ id: 'todo-1', todo_state: 'TODO' })
      const doingBlock = makeBlock({ id: 'doing-1', todo_state: 'DOING' })

      stubAgenda({
        filtered_blocks_query: () => page([todoBlock, doingBlock]),
      })

      const result = await executeAgendaFilters(
        [{ dimension: 'status', values: ['TODO', 'DOING'] }],
        'SPACE_1',
      )

      expect(result.blocks).toHaveLength(2)
      expect(filteredCalls()).toHaveLength(1)
      expect(mockedInvoke).toHaveBeenCalledWith(
        'filtered_blocks_query',
        expect.objectContaining({
          propertyFilters: [
            expect.objectContaining({
              key: 'todo_state',
              operator: 'eq',
              valueTextIn: ['TODO', 'DOING'],
            }),
          ],
          tagFilters: null,
          blockType: null,
          scope: { kind: 'active', space_id: 'SPACE_1' },
          cursor: null,
          limit: 200,
        }),
      )
    })

    it('skips IPC entirely when status values list is empty', async () => {
      const result = await executeAgendaFilters([{ dimension: 'status', values: [] }], 'SPACE_1')
      expect(result).toEqual({ blocks: [], hasMore: false, cursor: null, today: expect.any(Date) })
      expect(filteredCalls()).toHaveLength(0)
    })
  })

  describe('priority filter translation', () => {
    it('translates a multi-value priority filter into ONE PropertyFilter with valueTextIn', async () => {
      const p1Block = makeBlock({ id: 'p1-1', priority: '1' })
      const p2Block = makeBlock({ id: 'p2-1', priority: '2' })

      stubAgenda({
        filtered_blocks_query: () => page([p1Block, p2Block]),
      })

      const result = await executeAgendaFilters(
        [{ dimension: 'priority', values: ['1', '2'] }],
        'SPACE_1',
      )

      expect(result.blocks).toHaveLength(2)
      expect(filteredCalls()).toHaveLength(1)
      expect(mockedInvoke).toHaveBeenCalledWith(
        'filtered_blocks_query',
        expect.objectContaining({
          propertyFilters: [
            expect.objectContaining({
              key: 'priority',
              operator: 'eq',
              valueTextIn: ['1', '2'],
            }),
          ],
        }),
      )
    })

    it('skips IPC entirely when priority values list is empty', async () => {
      const result = await executeAgendaFilters([{ dimension: 'priority', values: [] }], 'SPACE_1')
      expect(result.blocks).toHaveLength(0)
      expect(filteredCalls()).toHaveLength(0)
    })
  })

  describe('dueDate filter translation', () => {
    it('Today → PropertyFilter with valueDate=today, operator=eq', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-15T12:00:00'))

      const block = makeBlock({ id: 'due-today', due_date: '2025-03-15' })
      stubAgenda({
        filtered_blocks_query: () => page([block]),
      })

      const result = await executeAgendaFilters(
        [{ dimension: 'dueDate', values: ['Today'] }],
        'SPACE_1',
      )

      expect(result.blocks).toHaveLength(1)
      expect(mockedInvoke).toHaveBeenCalledWith(
        'filtered_blocks_query',
        expect.objectContaining({
          propertyFilters: [
            expect.objectContaining({
              key: 'due_date',
              operator: 'eq',
              valueDate: '2025-03-15',
            }),
          ],
        }),
      )
    })

    it('This week → PropertyFilter with half-open valueDateRange', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-12T12:00:00')) // Wednesday

      await executeAgendaFilters([{ dimension: 'dueDate', values: ['This week'] }], 'SPACE_1')

      // Mon..Sun = 2025-03-10..2025-03-16; half-open: [2025-03-10, 2025-03-17).
      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters).toHaveLength(1)
      expect(propertyFilters[0]).toMatchObject({
        key: 'due_date',
        valueDateRange: ['2025-03-10', '2025-03-17'],
      })
    })

    it('Overdue → AND PropertyFilters: due_date<today + todo_state neither closed state', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-15T12:00:00'))

      const overdueBlock = makeBlock({
        id: 'overdue-1',
        due_date: '2025-03-10',
        todo_state: 'TODO',
      })
      stubAgenda({
        filtered_blocks_query: () => page([overdueBlock]),
      })

      const result = await executeAgendaFilters(
        [{ dimension: 'dueDate', values: ['Overdue'] }],
        'SPACE_1',
      )

      expect(result.blocks).toHaveLength(1)
      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters).toHaveLength(3)
      expect(propertyFilters[0]).toMatchObject({
        key: 'due_date',
        operator: 'lt',
        valueDate: '2025-03-15',
      })
      expect(propertyFilters[1]).toMatchObject({
        key: 'todo_state',
        operator: 'neq',
        valueText: 'DONE',
      })
      expect(propertyFilters[2]).toMatchObject({
        key: 'todo_state',
        operator: 'neq',
        valueText: 'CANCELLED',
      })
    })

    it('skips unknown date values entirely (no filter dispatched)', async () => {
      const result = await executeAgendaFilters(
        [{ dimension: 'dueDate', values: ['Unknown period'] }],
        'SPACE_1',
      )
      expect(result.blocks).toHaveLength(0)
      expect(filteredCalls()).toHaveLength(0)
    })
  })

  // Multi-select values within ONE date dimension previously
  // emitted one AND filter per value: Today+Overdue became
  // `due_date = today AND due_date < today` (provably empty) and
  // Today+This-week silently collapsed to Today. Values within a
  // dimension must OR (range union / residual predicate); dimensions
  // still AND against each other.
  describe('#720: multi-select date values OR within a dimension', () => {
    it('Today + Overdue → single lt-filter superset, NOT an empty AND', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-15T12:00:00'))

      const overdueTodo = makeBlock({
        id: 'overdue-todo',
        due_date: '2025-03-10',
        todo_state: 'TODO',
      })
      const overdueDone = makeBlock({
        id: 'overdue-done',
        due_date: '2025-03-10',
        todo_state: 'DONE',
      })
      const overdueCancelled = makeBlock({
        id: 'overdue-cancelled',
        due_date: '2025-03-10',
        todo_state: 'CANCELLED',
      })
      const todayDone = makeBlock({ id: 'today-done', due_date: '2025-03-15', todo_state: 'DONE' })
      const todayTodo = makeBlock({ id: 'today-todo', due_date: '2025-03-15', todo_state: 'TODO' })

      stubAgenda({
        filtered_blocks_query: () =>
          page([overdueTodo, overdueDone, overdueCancelled, todayDone, todayTodo]),
      })

      const result = await executeAgendaFilters(
        [{ dimension: 'dueDate', values: ['Today', 'Overdue'] }],
        'SPACE_1',
      )

      // SQL fetches the superset `due_date < 2025-03-16` — exactly one
      // date filter, and NO unconditional todo_state filter
      // (that would wrongly hide DONE tasks due today).
      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters).toHaveLength(1)
      expect(propertyFilters[0]).toMatchObject({
        key: 'due_date',
        operator: 'lt',
        valueDate: '2025-03-16',
      })

      // Residual union semantics client-side: overdue open tasks and
      // everything due today survive; an overdue closed task (outside
      // both the Today range and Overdue's open predicate) is dropped.
      expect(result.blocks.map((b) => b.id)).toEqual(['overdue-todo', 'today-done', 'today-todo'])
    })

    it('Today + This week → ONE union range, not a Today-only collapse', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-12T12:00:00')) // Wednesday

      await executeAgendaFilters(
        [{ dimension: 'dueDate', values: ['Today', 'This week'] }],
        'SPACE_1',
      )

      // Union of [03-12, 03-12] and [03-10, 03-16] = [03-10, 03-17) —
      // a single range filter, not two AND-ed filters.
      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters).toHaveLength(1)
      expect(propertyFilters[0]).toMatchObject({
        key: 'due_date',
        valueDateRange: ['2025-03-10', '2025-03-17'],
      })
    })

    it('Overdue + range presets on scheduled_date post-filters on scheduled_date', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-15T12:00:00'))

      const overdueDone = makeBlock({
        id: 'sched-overdue-done',
        scheduled_date: '2025-03-01',
        todo_state: 'DONE',
      })
      const inRangeDone = makeBlock({
        id: 'sched-week-done',
        scheduled_date: '2025-03-15',
        todo_state: 'DONE',
      })
      stubAgenda({
        filtered_blocks_query: () => page([overdueDone, inRangeDone]),
      })

      const result = await executeAgendaFilters(
        [{ dimension: 'scheduledDate', values: ['Overdue', 'This week'] }],
        'SPACE_1',
      )

      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters).toHaveLength(1)
      expect(propertyFilters[0]).toMatchObject({ key: 'scheduled_date', operator: 'lt' })
      expect(result.blocks.map((b) => b.id)).toEqual(['sched-week-done'])
    })

    it('residual excludes NULL-todo_state blocks before the range start (matches single-select Overdue)', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-15T12:00:00'))

      // Single-select Overdue compiles to `b.todo_state IS NOT NULL AND
      // b.todo_state != ?` per closed state on the backend — a NULL-state block with
      // a past due date is excluded. The Overdue+Today residual must
      // reproduce that exactly, while still admitting NULL-state blocks
      // that fall inside the range arm.
      const nullStateOverdue = makeBlock({
        id: 'null-state-overdue',
        due_date: '2025-03-10',
        todo_state: null,
      })
      const nullStateToday = makeBlock({
        id: 'null-state-today',
        due_date: '2025-03-15',
        todo_state: null,
      })

      stubAgenda({
        filtered_blocks_query: () => page([nullStateOverdue, nullStateToday]),
      })

      const result = await executeAgendaFilters(
        [{ dimension: 'dueDate', values: ['Today', 'Overdue'] }],
        'SPACE_1',
      )

      expect(result.blocks.map((b) => b.id)).toEqual(['null-state-today'])
    })

    it('residual excludes an open task with no date in the filtered column', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-15T12:00:00'))
      stubAgenda({
        filtered_blocks_query: () =>
          page([makeBlock({ id: 'undated-todo', due_date: null, todo_state: 'TODO' })]),
      })

      const result = await executeAgendaFilters(
        [{ dimension: 'dueDate', values: ['Today', 'Overdue'] }],
        'SPACE_1',
      )

      expect(result.blocks).toEqual([])
    })

    it('a block must pass the residual of every date dimension', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-15T12:00:00'))
      // Due today passes the due residual; scheduled before today and DONE
      // fails the scheduled one.
      const failsScheduled = makeBlock({
        id: 'fails-scheduled',
        due_date: '2025-03-15',
        scheduled_date: '2025-03-01',
        todo_state: 'DONE',
      })
      const passesBoth = makeBlock({
        id: 'passes-both',
        due_date: '2025-03-15',
        scheduled_date: '2025-03-15',
        todo_state: 'DONE',
      })
      stubAgenda({ filtered_blocks_query: () => page([failsScheduled, passesBoth]) })

      const result = await executeAgendaFilters(
        [
          { dimension: 'dueDate', values: ['Today', 'Overdue'] },
          { dimension: 'scheduledDate', values: ['Today', 'Overdue'] },
        ],
        'SPACE_1',
      )

      expect(result.blocks.map((b) => b.id)).toEqual(['passes-both'])
    })

    it('advances past a backend page fully consumed by the residual instead of returning an empty page with hasMore', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-15T12:00:00'))

      // Page 1 of the SQL superset is ALL overdue-DONE rows (residual
      // rejects every one); the survivors live on page 2. Returning
      // `blocks: []` + `hasMore: true` would render the "no matching
      // tasks" empty state with no LoadMoreButton — a permanent stall.
      const overdueDone = makeBlock({
        id: 'overdue-done',
        due_date: '2025-03-01',
        todo_state: 'DONE',
      })
      const survivor = makeBlock({ id: 'survivor', due_date: '2025-03-15', todo_state: 'DONE' })

      stubAgenda({
        filtered_blocks_query: (args) => {
          if (args['cursor'] === 'PAGE_2') {
            return page([survivor], { next_cursor: 'PAGE_3', has_more: true })
          }
          return page([overdueDone], { next_cursor: 'PAGE_2', has_more: true })
        },
      })

      const result = await executeAgendaFilters(
        [{ dimension: 'dueDate', values: ['Today', 'Overdue'] }],
        'SPACE_1',
      )

      expect(filteredCalls()).toHaveLength(2)
      expect(result.blocks.map((b) => b.id)).toEqual(['survivor'])
      expect(result.hasMore).toBe(true)
      expect(result.cursor).toBe('PAGE_3')
    })

    it('completedDate Today + Last 7 days → ONE union valueDateRange', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-15T12:00:00'))

      await executeAgendaFilters(
        [{ dimension: 'completedDate', values: ['Today', 'Last 7 days'] }],
        'SPACE_1',
      )

      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters).toHaveLength(1)
      expect(propertyFilters[0]).toMatchObject({
        key: 'completed_at',
        valueDateRange: ['2025-03-09', '2025-03-16'],
      })
    })

    it('date dimensions still AND against other dimensions', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-12T12:00:00'))

      await executeAgendaFilters(
        [
          { dimension: 'status', values: ['TODO'] },
          { dimension: 'dueDate', values: ['Today', 'This week'] },
        ],
        'SPACE_1',
      )

      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters).toHaveLength(2)
      expect(propertyFilters[0]).toMatchObject({ key: 'todo_state', valueTextIn: ['TODO'] })
      expect(propertyFilters[1]).toMatchObject({ key: 'due_date' })
    })

    it('multi-value same-key property filters collapse to ONE valueTextIn (OR)', async () => {
      await executeAgendaFilters(
        [{ dimension: 'property', values: ['assignee:Alice', 'assignee:Bob'] }],
        'SPACE_1',
      )

      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters).toHaveLength(1)
      expect(propertyFilters[0]).toMatchObject({
        key: 'assignee',
        operator: 'eq',
        valueTextIn: ['Alice', 'Bob'],
      })
    })

    it('bare key subsumes valued entries for the same key (is-set OR eq = is-set)', async () => {
      await executeAgendaFilters(
        [{ dimension: 'property', values: ['assignee:Alice', 'assignee'] }],
        'SPACE_1',
      )

      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters).toHaveLength(1)
      expect(propertyFilters[0]).toMatchObject({ key: 'assignee' })
      expect(propertyFilters[0]?.['valueText']).toBeNull()
      // `valueTextIn` is `#[serde(default)]` (`src-tauri/src/commands/queries.rs:44`),
      // so the is-set filter omits it and the backend reads `vec![]`.
      expect(propertyFilters[0]?.['valueTextIn']).toBeUndefined()
    })

    it('bare key subsumes MANY valued entries regardless of order (#1746)', async () => {
      // An is-set entry sharing a key with one or more valued
      // entries must collapse to a single bare-key filter. Emitting the
      // valued entries as additional same-key PropertyFilters would AND in
      // the id-set composition (queries.rs) and produce a strictly NARROWER
      // result than the intended OR-within-dimension — the inverse of
      // the desired union. Order of values must not change the outcome.
      await executeAgendaFilters(
        [{ dimension: 'property', values: ['assignee:Alice', 'assignee', 'assignee:Bob'] }],
        'SPACE_1',
      )

      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters).toHaveLength(1)
      expect(propertyFilters[0]).toMatchObject({ key: 'assignee' })
      expect(propertyFilters[0]?.['valueText']).toBeNull()
      // `valueTextIn` is `#[serde(default)]` (`src-tauri/src/commands/queries.rs:44`),
      // so the is-set filter omits it and the backend reads `vec![]`.
      expect(propertyFilters[0]?.['valueTextIn']).toBeUndefined()
    })

    it('a leading colon belongs to the key, not to a value of an empty key', async () => {
      await executeAgendaFilters([{ dimension: 'property', values: [':Alice'] }], 'SPACE_1')

      const call = filteredCalls()[0] as Record<string, unknown>
      expect(call['propertyFilters']).toEqual([
        { key: ':Alice', valueText: null, valueDate: null, valueDateRange: null },
      ])
    })
  })

  describe('scheduledDate filter translation', () => {
    it('Today → PropertyFilter with valueDate on scheduled_date column', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-15T12:00:00'))

      const block = makeBlock({ id: 'sched-today', scheduled_date: '2025-03-15' })
      stubAgenda({
        filtered_blocks_query: () => page([block]),
      })

      const result = await executeAgendaFilters(
        [{ dimension: 'scheduledDate', values: ['Today'] }],
        'SPACE_1',
      )

      expect(result.blocks).toHaveLength(1)
      expect(mockedInvoke).toHaveBeenCalledWith(
        'filtered_blocks_query',
        expect.objectContaining({
          propertyFilters: [
            expect.objectContaining({
              key: 'scheduled_date',
              operator: 'eq',
              valueDate: '2025-03-15',
            }),
          ],
        }),
      )
    })

    it('Overdue → AND PropertyFilters: scheduled_date<today + todo_state neither closed state', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-15T12:00:00'))

      await executeAgendaFilters([{ dimension: 'scheduledDate', values: ['Overdue'] }], 'SPACE_1')

      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters).toHaveLength(3)
      expect(propertyFilters[0]).toMatchObject({
        key: 'scheduled_date',
        operator: 'lt',
        valueDate: '2025-03-15',
      })
      expect(propertyFilters[1]).toMatchObject({
        key: 'todo_state',
        operator: 'neq',
        valueText: 'DONE',
      })
      expect(propertyFilters[2]).toMatchObject({
        key: 'todo_state',
        operator: 'neq',
        valueText: 'CANCELLED',
      })
    })
  })

  describe('completedDate filter translation', () => {
    it('Today → PropertyFilter on completed_at with half-open valueDateRange', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-15T12:00:00'))

      const block = makeBlock({ id: 'completed-1', todo_state: 'DONE' })
      stubAgenda({
        filtered_blocks_query: () => page([block]),
      })

      const result = await executeAgendaFilters(
        [{ dimension: 'completedDate', values: ['Today'] }],
        'SPACE_1',
      )

      expect(result.blocks).toHaveLength(1)
      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters).toHaveLength(1)
      expect(propertyFilters[0]).toMatchObject({
        key: 'completed_at',
        valueDateRange: ['2025-03-15', '2025-03-16'],
      })
    })

    it('Last 7 days → half-open [day1, day8) valueDateRange', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-15T12:00:00'))

      await executeAgendaFilters(
        [{ dimension: 'completedDate', values: ['Last 7 days'] }],
        'SPACE_1',
      )

      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters).toHaveLength(1)
      expect(propertyFilters[0]).toMatchObject({
        key: 'completed_at',
        valueDateRange: ['2025-03-09', '2025-03-16'],
      })
    })

    it('rolls endExclusive across month boundaries', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-01-31T12:00:00'))

      await executeAgendaFilters([{ dimension: 'completedDate', values: ['Today'] }], 'SPACE_1')

      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters[0]).toMatchObject({
        valueDateRange: ['2025-01-31', '2025-02-01'],
      })
    })

    it('skips unknown date values', async () => {
      const result = await executeAgendaFilters(
        [{ dimension: 'completedDate', values: ['Next 7 days'] }],
        'SPACE_1',
      )
      expect(result.blocks).toHaveLength(0)
      expect(filteredCalls()).toHaveLength(0)
    })

    it('skips an unknown value beside a known one', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-15T12:00:00'))

      await executeAgendaFilters(
        [{ dimension: 'completedDate', values: ['Today', 'Next 7 days'] }],
        'SPACE_1',
      )

      const call = filteredCalls()[0] as Record<string, unknown>
      expect(call['propertyFilters']).toMatchObject([
        { key: 'completed_at', valueDateRange: ['2025-03-15', '2025-03-16'] },
      ])
    })
  })

  describe('createdDate filter translation', () => {
    it('Today → PropertyFilter on created_at with half-open valueDateRange', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-03-15T12:00:00'))

      const block = makeBlock({ id: 'created-1' })
      stubAgenda({
        filtered_blocks_query: () => page([block]),
      })

      const result = await executeAgendaFilters(
        [{ dimension: 'createdDate', values: ['Today'] }],
        'SPACE_1',
      )

      expect(result.blocks).toHaveLength(1)
      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters[0]).toMatchObject({
        key: 'created_at',
        valueDateRange: ['2025-03-15', '2025-03-16'],
      })
    })
  })

  describe('tag filter translation', () => {
    it('resolves a tag name to tagIds via listTagsByPrefix and rides through tagFilters', async () => {
      const block = makeBlock({ id: 'tagged-1' })

      stubAgenda({
        list_tags_by_prefix: (args) =>
          args['prefix'] === 'tag-abc' ? [tagRow('TAG_ID_ABC', 'tag-abc')] : [],
        filtered_blocks_query: () => page([block]),
      })

      const result = await executeAgendaFilters(
        [{ dimension: 'tag', values: ['tag-abc'] }],
        'SPACE_1',
      )

      expect(result.blocks).toHaveLength(1)
      expect(mockedInvoke).toHaveBeenCalledWith(
        'list_tags_by_prefix',
        expect.objectContaining({ prefix: 'tag-abc' }),
      )
      expect(mockedInvoke).toHaveBeenCalledWith(
        'filtered_blocks_query',
        expect.objectContaining({
          tagFilters: expect.objectContaining({
            tagIds: ['TAG_ID_ABC'],
            mode: 'or',
          }),
        }),
      )
    })

    it('resolves the tag named exactly, not the first one sharing its prefix', async () => {
      stubAgenda({
        list_tags_by_prefix: () => [tagRow('TAG_WORKSHOP', 'workshop'), tagRow('TAG_WORK', 'Work')],
      })

      await executeAgendaFilters([{ dimension: 'tag', values: ['work'] }], 'SPACE_1')

      expect(filteredCalls()[0]?.['tagFilters']).toEqual({ tagIds: ['TAG_WORK'], mode: 'or' })
    })

    // A tag name is unique per space, so `todo` in two spaces is two
    // tags. The lookup asks the active space, so the agenda resolves ITS
    // `todo` even when the other space's row would come back first unscoped.
    it("resolves a name shared by two spaces to the active space's tag (#5274)", async () => {
      const spaceOfTag: Record<string, string> = { TAG_OTHER: 'SPACE_B', TAG_MINE: 'SPACE_A' }
      const inSpaceBlock = makeBlock({ id: 'in-space' })
      stubAgenda({
        list_tags_by_prefix: (args) => {
          const scope = args['scope'] as { space_id: string } | undefined
          return [tagRow('TAG_OTHER', 'todo'), tagRow('TAG_MINE', 'todo')].filter(
            (row) => scope === undefined || spaceOfTag[row.tag_id] === scope.space_id,
          )
        },
        // The space-scoped query holds only SPACE_A's tagged block.
        filtered_blocks_query: (args) => {
          const tagIds = (args['tagFilters'] as { tagIds: string[] }).tagIds
          return tagIds.includes('TAG_MINE') ? page([inSpaceBlock]) : emptyPage
        },
      })

      const result = await executeAgendaFilters([{ dimension: 'tag', values: ['todo'] }], 'SPACE_A')

      expect(result.blocks.map((b) => b.id)).toEqual(['in-space'])
    })

    // Pin the exactly-once tag-resolution path. Each prefix should
    // round-trip listTagsByPrefix exactly once, not per-call-site.
    it('resolves each tag name exactly once', async () => {
      stubAgenda({
        list_tags_by_prefix: (args) => {
          if (args['prefix'] === 'tag-1') return [tagRow('TID_1', 'tag-1')]
          if (args['prefix'] === 'tag-2') return [tagRow('TID_2', 'tag-2')]
          return []
        },
      })

      await executeAgendaFilters([{ dimension: 'tag', values: ['tag-1', 'tag-2'] }], 'SPACE_1')

      const prefixCalls = mockedInvoke.mock.calls.filter(
        ([cmd]) => cmd === 'list_tags_by_prefix',
      ) as Array<[string, { prefix: string }]>
      // Exactly 2 lookups, one per distinct prefix.
      expect(prefixCalls).toHaveLength(2)
      const prefixes = prefixCalls.map(([, a]) => a['prefix']).toSorted()
      expect(prefixes).toEqual(['tag-1', 'tag-2'])
    })

    it('combines multiple tag values into a single tagFilters payload with mode=or', async () => {
      stubAgenda({
        list_tags_by_prefix: (args) => {
          if (args['prefix'] === 'tag-1') return [tagRow('TID_1', 'tag-1')]
          if (args['prefix'] === 'tag-2') return [tagRow('TID_2', 'tag-2')]
          return []
        },
      })

      await executeAgendaFilters([{ dimension: 'tag', values: ['tag-1', 'tag-2'] }], 'SPACE_1')

      const call = filteredCalls()[0] as Record<string, unknown>
      expect(call['tagFilters']).toMatchObject({
        tagIds: ['TID_1', 'TID_2'],
        mode: 'or',
      })
    })

    it('returns empty (no filtered_blocks_query) when tag resolution yields nothing', async () => {
      stubAgenda({ list_tags_by_prefix: () => [] })

      const result = await executeAgendaFilters(
        [{ dimension: 'tag', values: ['nonexistent-tag'] }],
        'SPACE_1',
      )

      expect(result).toEqual({ blocks: [], hasMore: false, cursor: null, today: expect.any(Date) })
      // No filtered_blocks_query — empty input would be rejected by the
      // backend with Validation; the FE short-circuits.
      expect(filteredCalls()).toHaveLength(0)
    })

    // An unresolved tag dimension must collapse the cross-dimension
    // AND to empty, EVEN WHEN another dimension survives. Previously the tag
    // payload was silently dropped (returned `undefined`), so this query
    // dispatched a status-ONLY filtered_blocks_query and returned the
    // status superset (a strict widening of the intended status-AND-tag set).
    it('#1594: status + unresolved tag → empty result, NOT the status-only superset', async () => {
      const statusOnlyBlock = makeBlock({ id: 'status-superset', todo_state: 'TODO' })
      stubAgenda({
        // Tag never resolves.
        list_tags_by_prefix: () => [],
        // If the bug were present, the status-only IPC would return this.
        filtered_blocks_query: () => page([statusOnlyBlock]),
      })

      const result = await executeAgendaFilters(
        [
          { dimension: 'status', values: ['TODO'] },
          { dimension: 'tag', values: ['nonexistent-tag'] },
        ],
        'SPACE_1',
      )

      // The AND with an unsatisfiable tag dimension is empty — and the
      // backend is never asked (dispatching status-only would widen).
      expect(result.blocks).toHaveLength(0)
      expect(filteredCalls()).toHaveLength(0)
    })

    // #1594 sibling: a tag dimension that DOES resolve still intersects
    // correctly with a surviving status dimension (no regression).
    it('#1594: status + resolved tag → correct AND-intersection IPC', async () => {
      const block = makeBlock({ id: 'intersection-1', todo_state: 'TODO' })
      stubAgenda({
        list_tags_by_prefix: (args) =>
          args['prefix'] === 'tag-ok' ? [tagRow('TID_OK', 'tag-ok')] : [],
        filtered_blocks_query: () => page([block]),
      })

      const result = await executeAgendaFilters(
        [
          { dimension: 'status', values: ['TODO'] },
          { dimension: 'tag', values: ['tag-ok'] },
        ],
        'SPACE_1',
      )

      expect(result.blocks.map((b) => b.id)).toEqual(['intersection-1'])
      expect(filteredCalls()).toHaveLength(1)
      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters).toHaveLength(1)
      expect(propertyFilters[0]).toMatchObject({ key: 'todo_state', valueTextIn: ['TODO'] })
      expect(call['tagFilters']).toMatchObject({ tagIds: ['TID_OK'], mode: 'or' })
    })

    // #1594 boundary: a tag dimension with NO values contributes nothing
    // and must NOT collapse a surviving status dimension to empty (the
    // unsatisfiable path is gated on "had values but none resolved", not
    // "had no values"). list_tags_by_prefix must not even be called.
    it('#1594: tag dimension with no values leaves the status dimension unaffected', async () => {
      const block = makeBlock({ id: 'status-survives', todo_state: 'TODO' })
      stubAgenda({
        filtered_blocks_query: () => page([block]),
      })

      const result = await executeAgendaFilters(
        [
          { dimension: 'status', values: ['TODO'] },
          { dimension: 'tag', values: [] },
        ],
        'SPACE_1',
      )

      expect(result.blocks.map((b) => b.id)).toEqual(['status-survives'])
      expect(filteredCalls()).toHaveLength(1)
      const call = filteredCalls()[0] as Record<string, unknown>
      // No tag predicate is sent (null after marshalling), and the status
      // dimension rides through unchanged.
      expect(call['tagFilters']).toBeNull()
      // An empty tag dimension performs no prefix lookups.
      const prefixCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_tags_by_prefix')
      expect(prefixCalls).toHaveLength(0)
    })
  })

  describe('property filter translation', () => {
    it('key:value → PropertyFilter with valueText', async () => {
      const block = makeBlock({ id: 'prop-1' })

      stubAgenda({
        filtered_blocks_query: () => page([block]),
      })

      const result = await executeAgendaFilters(
        [{ dimension: 'property', values: ['assignee:Alice'] }],
        'SPACE_1',
      )

      expect(result.blocks).toHaveLength(1)
      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters[0]).toMatchObject({
        key: 'assignee',
        operator: 'eq',
        valueText: 'Alice',
      })
    })

    it('bare key (no colon) → PropertyFilter without a value field (is-set semantics)', async () => {
      const block = makeBlock({ id: 'prop-2' })

      stubAgenda({
        filtered_blocks_query: () => page([block]),
      })

      const result = await executeAgendaFilters(
        [{ dimension: 'property', values: ['custom_key'] }],
        'SPACE_1',
      )

      expect(result.blocks).toHaveLength(1)
      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters[0]).toMatchObject({ key: 'custom_key' })
      // valueText / valueDate / valueDateRange must all be null; `valueTextIn`
      // is `#[serde(default)]` (`src-tauri/src/commands/queries.rs:44`) so it is omitted and
      // the backend reads `vec![]`.
      expect(propertyFilters[0]?.['valueText']).toBeNull()
      expect(propertyFilters[0]?.['valueDate']).toBeNull()
      expect(propertyFilters[0]?.['valueDateRange']).toBeNull()
      expect(propertyFilters[0]?.['valueTextIn']).toBeUndefined()
    })
  })

  describe('filter combinations (AND-intersection is now SQL-side)', () => {
    it('two dimensions ride in ONE filtered_blocks_query with both PropertyFilters', async () => {
      const sharedBlock = makeBlock({ id: 'shared-1', todo_state: 'TODO', priority: '1' })

      // Backend returns the post-intersection result directly; no JS fan-out.
      stubAgenda({
        filtered_blocks_query: () => page([sharedBlock]),
      })

      const result = await executeAgendaFilters(
        [
          { dimension: 'status', values: ['TODO'] },
          { dimension: 'priority', values: ['1'] },
        ],
        'SPACE_1',
      )

      expect(result.blocks).toHaveLength(1)
      expect(result.blocks[0]?.id).toBe('shared-1')
      // Exactly ONE IPC carries both filters — the SQL composed id-set
      // shape does the AND server-side.
      expect(filteredCalls()).toHaveLength(1)
      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters).toHaveLength(2)
      expect(propertyFilters[0]).toMatchObject({
        key: 'todo_state',
        valueTextIn: ['TODO'],
      })
      expect(propertyFilters[1]).toMatchObject({
        key: 'priority',
        valueTextIn: ['1'],
      })
    })

    it('tag + property dimensions combine into one IPC with both propertyFilters and tagFilters', async () => {
      const block = makeBlock({ id: 'shared-1' })
      stubAgenda({
        list_tags_by_prefix: (args) =>
          args['prefix'] === 'tag-x' ? [tagRow('TID_X', 'tag-x')] : [],
        filtered_blocks_query: () => page([block]),
      })

      await executeAgendaFilters(
        [
          { dimension: 'status', values: ['TODO'] },
          { dimension: 'tag', values: ['tag-x'] },
        ],
        'SPACE_1',
      )

      expect(filteredCalls()).toHaveLength(1)
      const call = filteredCalls()[0] as Record<string, unknown>
      const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
      expect(propertyFilters).toHaveLength(1)
      expect(propertyFilters[0]).toMatchObject({ key: 'todo_state', valueTextIn: ['TODO'] })
      expect(call['tagFilters']).toMatchObject({ tagIds: ['TID_X'], mode: 'or' })
    })
  })

  describe('blocks with no matching properties', () => {
    it('returns empty for status filter when no blocks match', async () => {
      const result = await executeAgendaFilters(
        [{ dimension: 'status', values: ['TODO'] }],
        'SPACE_1',
      )
      expect(result.blocks).toHaveLength(0)
    })

    it('returns empty for priority filter when no blocks match', async () => {
      const result = await executeAgendaFilters(
        [{ dimension: 'priority', values: ['1'] }],
        'SPACE_1',
      )
      expect(result.blocks).toHaveLength(0)
    })

    it('returns empty for tag filter when no blocks match', async () => {
      stubAgenda({ list_tags_by_prefix: () => [] })
      const result = await executeAgendaFilters(
        [{ dimension: 'tag', values: ['nonexistent-tag'] }],
        'SPACE_1',
      )
      expect(result.blocks).toHaveLength(0)
    })
  })

  describe('pagination envelope', () => {
    it('forwards hasMore=true and the cursor from the backend response', async () => {
      const block = makeBlock({ id: 'b1', todo_state: 'TODO' })
      stubAgenda({
        filtered_blocks_query: () => page([block], { next_cursor: 'CURSOR_NEXT', has_more: true }),
      })

      const result = await executeAgendaFilters(
        [{ dimension: 'status', values: ['TODO', 'DONE'] }],
        'SPACE_1',
      )

      expect(result.hasMore).toBe(true)
      expect(result.cursor).toBe('CURSOR_NEXT')
      expect(result.blocks).toHaveLength(1)
    })

    it('reads a list of open tasks to its end, blank and template rows left out', async () => {
      vi.mocked(loadTemplatePageIds).mockResolvedValueOnce(new Set(['TEMPLATE']))
      const pages: Record<string, AgendaPage> = {
        '': page([makeBlock({ id: 'A' })], { next_cursor: 'c1', has_more: true }),
        c1: page([makeBlock({ id: 'BLANK', content: ' ' })], { next_cursor: 'c2', has_more: true }),
        c2: page([makeBlock({ id: 'T', page_id: 'TEMPLATE' }), makeBlock({ id: 'B' })]),
      }
      stubAgenda({
        filtered_blocks_query: (args) =>
          pages[(args['cursor'] as string | null) ?? ''] ?? emptyPage,
      })

      const result = await executeAgendaFilters(
        [
          { dimension: 'priority', values: ['1'] },
          { dimension: 'status', values: ['TODO', 'DOING'] },
        ],
        'SPACE_1',
      )
      expect(result.blocks.map((b) => b.id)).toEqual(['A', 'B'])
      expect(result.hasMore).toBe(false)
      expect(result.cursor).toBeNull()
      expect(loadTemplatePageIds).toHaveBeenCalledTimes(1)
    })

    it.each<[string, AgendaFilter[]]>([
      [
        'a State filter that names none',
        [
          { dimension: 'status', values: [] },
          { dimension: 'priority', values: ['1'] },
        ],
      ],
      ['a State filter with a finished one', [{ dimension: 'status', values: ['TODO', 'DONE'] }]],
      ['no State filter', [{ dimension: 'priority', values: ['1'] }]],
    ])('keeps the pages of a list with %s', async (_, filters) => {
      stubAgenda({
        filtered_blocks_query: () =>
          page([makeBlock({ id: 'A' })], { next_cursor: 'c1', has_more: true }),
      })
      const first = await executeAgendaFilters(filters, 'SPACE_1')
      expect(first).toMatchObject({ hasMore: true, cursor: 'c1' })
      const more = await loadMoreAgendaFilters(filters, 'c1', 'SPACE_1', first.today)
      expect(more).toMatchObject({ hasMore: true, cursor: 'c1' })
    })

    it('stops reading open tasks once the answer is no longer wanted', async () => {
      const run = new AbortController()
      let reads = 0
      stubAgenda({
        filtered_blocks_query: () => {
          reads += 1
          if (reads === 2) run.abort()
          return page([makeBlock({ id: `B${reads}` })], {
            next_cursor: `c${reads}`,
            has_more: true,
          })
        },
      })
      await executeAgendaFilters([{ dimension: 'status', values: ['TODO'] }], 'SPACE_1', run.signal)
      expect(reads).toBe(2)
    })

    it('leaves blank rows out of the list without a filter too', async () => {
      stubAgenda({
        list_undated_tasks: () =>
          page([
            makeBlock({ id: 'BLANK', content: '' }),
            makeBlock({ id: 'NULL', content: null }),
            makeBlock({ id: 'A' }),
          ]),
      })
      const result = await executeAgendaFilters([], 'SPACE_1')
      expect(result.blocks.map((b) => b.id)).toEqual(['A'])
    })

    it('forwards hasMore=false / cursor=null when the page is exhausted', async () => {
      const block = makeBlock({ id: 'b1', todo_state: 'TODO' })
      stubAgenda({
        filtered_blocks_query: () => page([block]),
      })

      const result = await executeAgendaFilters(
        [{ dimension: 'status', values: ['TODO'] }],
        'SPACE_1',
      )
      expect(result.hasMore).toBe(false)
      expect(result.cursor).toBeNull()
    })
  })

  describe('spaceId normalization at the boundary', () => {
    // No active space: nothing is dispatched, not even the tag lookup.
    it('returns an empty result without dispatching when spaceId is null', async () => {
      stubAgenda({
        list_tags_by_prefix: (args) =>
          args['prefix'] === 'tag-x' ? [tagRow('TID_X', 'tag-x')] : [],
      })

      const result = await executeAgendaFilters(
        [
          { dimension: 'status', values: ['TODO'] },
          { dimension: 'tag', values: ['tag-x'] },
        ],
        null,
      )

      expect(result).toEqual({ blocks: [], hasMore: false, cursor: null })
      expect(mockedInvoke).not.toHaveBeenCalled()
    })
  })
})

// ---------------------------------------------------------------------------
// loadMoreAgendaFilters — page 2 of the active-filter agenda
// ---------------------------------------------------------------------------
//
// Pins the cursor-namespace fix: page 2 must continue the AND-intersection
// minted by page 1. The previous implementation called `query_by_property`
// with a `filtered_blocks_query` cursor — a silent namespace mismatch that
// returned the right *shape* but the wrong *set* (no AND across filters).

describe('loadMoreAgendaFilters', () => {
  it('routes through filtered_blocks_query with the saved cursor (NOT query_by_property)', async () => {
    const page2Block = makeBlock({ id: 'b2', todo_state: 'TODO', priority: '1' })
    stubAgenda({
      filtered_blocks_query: () => page([page2Block]),
    })

    const result = await loadMoreAgendaFilters(
      [
        { dimension: 'status', values: ['TODO'] },
        { dimension: 'priority', values: ['1'] },
      ],
      'CURSOR_PAGE_2',
      'SPACE_1',
    )

    // Page 2 rides on filtered_blocks_query — the same IPC that minted
    // the cursor — so the keyset is consistent.
    expect(filteredCalls()).toHaveLength(1)
    const cmds = mockedInvoke.mock.calls.map(([cmd]) => cmd)
    expect(cmds.filter((c) => c === 'query_by_property')).toHaveLength(0)

    // Cursor is forwarded verbatim; every active filter is translated
    // into the IPC payload so the backend continues the AND-intersection.
    const call = filteredCalls()[0] as Record<string, unknown>
    expect(call['cursor']).toBe('CURSOR_PAGE_2')
    const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
    expect(propertyFilters).toHaveLength(2)
    expect(propertyFilters[0]).toMatchObject({ key: 'todo_state', valueTextIn: ['TODO'] })
    expect(propertyFilters[1]).toMatchObject({ key: 'priority', valueTextIn: ['1'] })

    // Page 2 result is forwarded as-is.
    expect(result.blocks).toHaveLength(1)
    expect(result.blocks[0]?.id).toBe('b2')
    expect(result.hasMore).toBe(false)
    expect(result.cursor).toBeNull()
  })

  // Load-more mirrors executeAgendaFilters: an all-unresolved tag
  // dimension paired with a surviving status dimension collapses to empty
  // (and never dispatches a status-only IPC that would widen the page).
  it('#1594: status + unresolved tag short-circuits to empty (no widening IPC)', async () => {
    stubAgenda({
      list_tags_by_prefix: () => [],
      filtered_blocks_query: () => page([makeBlock({ id: 'leak', todo_state: 'TODO' })]),
    })

    const result = await loadMoreAgendaFilters(
      [
        { dimension: 'status', values: ['TODO'] },
        { dimension: 'tag', values: ['nonexistent-tag'] },
      ],
      'CURSOR_PAGE_2',
      'SPACE_1',
    )

    expect(result.blocks).toHaveLength(0)
    expect(result.hasMore).toBe(false)
    expect(result.cursor).toBeNull()
    expect(filteredCalls()).toHaveLength(0)
  })

  it("page 2's blocks satisfy every active filter (AND-intersection preserved)", async () => {
    // Returns three blocks; every one matches BOTH filters (todo_state in
    // ['TODO','DOING'] AND priority='1'). This is what the backend
    // composed id-set shape guarantees — the assertion pins that
    // load-more does not silently drop AND-membership.
    const blocks = [
      makeBlock({ id: 'b10', todo_state: 'TODO', priority: '1' }),
      makeBlock({ id: 'b11', todo_state: 'DOING', priority: '1' }),
      makeBlock({ id: 'b12', todo_state: 'TODO', priority: '1' }),
    ]
    stubAgenda({
      filtered_blocks_query: () => page(blocks),
    })

    const filters: Parameters<typeof loadMoreAgendaFilters>[0] = [
      { dimension: 'status', values: ['TODO', 'DOING'] },
      { dimension: 'priority', values: ['1'] },
    ]
    const result = await loadMoreAgendaFilters(filters, 'CURSOR_PAGE_2', 'SPACE_1')

    // Every returned block satisfies every active filter — the
    // AND-intersection that page 1 established carries through.
    for (const b of result.blocks) {
      expect(['TODO', 'DOING']).toContain(b.todo_state)
      expect(b.priority).toBe('1')
    }
  })

  it('resolves tag filters before dispatching (mirror executeAgendaFilters)', async () => {
    const block = makeBlock({ id: 'tagged-p2' })
    stubAgenda({
      list_tags_by_prefix: (args) => (args['prefix'] === 'tag-x' ? [tagRow('TID_X', 'tag-x')] : []),
      filtered_blocks_query: () => page([block]),
    })

    await loadMoreAgendaFilters(
      [
        { dimension: 'status', values: ['TODO'] },
        { dimension: 'tag', values: ['tag-x'] },
      ],
      'CURSOR_PAGE_2',
      'SPACE_1',
    )

    expect(filteredCalls()).toHaveLength(1)
    const call = filteredCalls()[0] as Record<string, unknown>
    expect(call['cursor']).toBe('CURSOR_PAGE_2')
    expect(call['tagFilters']).toMatchObject({ tagIds: ['TID_X'], mode: 'or' })
  })

  it('short-circuits with empty result when no dimension resolves to a payload', async () => {
    // status with empty values + tag that resolves to nothing → no
    // property filters, no tag filters. Must not dispatch
    // filtered_blocks_query (the backend would reject empty input).
    stubAgenda({ list_tags_by_prefix: () => [] })

    const result = await loadMoreAgendaFilters(
      [
        { dimension: 'status', values: [] },
        { dimension: 'tag', values: ['nonexistent-tag'] },
      ],
      'CURSOR_PAGE_2',
      'SPACE_1',
    )

    expect(result.blocks).toHaveLength(0)
    expect(result.hasMore).toBe(false)
    expect(result.cursor).toBeNull()
    expect(filteredCalls()).toHaveLength(0)
  })

  it('short-circuits without a tag dimension when no dimension resolves to a payload', async () => {
    const today = new Date('2025-03-15T12:00:00')

    const result = await loadMoreAgendaFilters(
      [{ dimension: 'status', values: [] }],
      'CURSOR_PAGE_2',
      'SPACE_1',
      today,
    )

    expect(result).toEqual({ blocks: [], hasMore: false, cursor: null, today })
    expect(filteredCalls()).toHaveLength(0)
  })

  // Page 2 must reuse page 1's `today`, not recompute `new Date()`:
  // a load-more after midnight otherwise paginates a DIFFERENT predicate
  // than page 1 (e.g. "Today" shifts a day mid-pagination).
  it('#720: reuses the caller-provided today for date translation (page 2 after midnight)', async () => {
    vi.useFakeTimers()
    // The clock has rolled past midnight since page 1...
    vi.setSystemTime(new Date('2025-03-16T00:30:00'))

    stubAgenda({
      filtered_blocks_query: () => page([]),
    })

    // ...but the caller threads page 1's today through.
    await loadMoreAgendaFilters(
      [{ dimension: 'dueDate', values: ['Today'] }],
      'CURSOR_PAGE_2',
      'SPACE_1',
      new Date('2025-03-15T12:00:00'),
    )

    const call = filteredCalls()[0] as Record<string, unknown>
    const propertyFilters = call['propertyFilters'] as Array<Record<string, unknown>>
    expect(propertyFilters[0]).toMatchObject({
      key: 'due_date',
      operator: 'eq',
      valueDate: '2025-03-15', // page 1's today, NOT 2025-03-16
    })
  })

  it('#720: executeAgendaFilters returns the today it used so callers can thread it', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2025-03-15T12:00:00'))

    stubAgenda({
      filtered_blocks_query: () => page([], { has_more: true }),
    })

    const result = await executeAgendaFilters(
      [{ dimension: 'dueDate', values: ['Today'] }],
      'SPACE_1',
    )
    expect(result.today).toEqual(new Date('2025-03-15T12:00:00'))
  })

  it('#720: applies the Overdue-union residual predicate to load-more pages too', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2025-03-15T12:00:00'))

    const overdueDone = makeBlock({
      id: 'p2-overdue-done',
      due_date: '2025-03-01',
      todo_state: 'DONE',
    })
    const overdueTodo = makeBlock({
      id: 'p2-overdue-todo',
      due_date: '2025-03-02',
      todo_state: 'TODO',
    })
    stubAgenda({
      filtered_blocks_query: () => page([overdueDone, overdueTodo]),
    })

    const result = await loadMoreAgendaFilters(
      [{ dimension: 'dueDate', values: ['Today', 'Overdue'] }],
      'CURSOR_PAGE_2',
      'SPACE_1',
      new Date('2025-03-15T12:00:00'),
    )

    expect(result.blocks.map((b) => b.id)).toEqual(['p2-overdue-todo'])
  })

  // No active space: the load-more dispatches nothing.
  it('returns an empty page without dispatching when spaceId is null', async () => {
    stubAgenda({
      filtered_blocks_query: () => page([]),
    })

    const result = await loadMoreAgendaFilters(
      [{ dimension: 'status', values: ['TODO'] }],
      'CURSOR_PAGE_2',
      null,
    )

    expect(result.blocks).toEqual([])
    expect(result.hasMore).toBe(false)
    expect(mockedInvoke).not.toHaveBeenCalled()
  })

  it('forwards a non-null spaceId verbatim', async () => {
    stubAgenda({
      filtered_blocks_query: () => page([]),
    })

    await loadMoreAgendaFilters(
      [{ dimension: 'status', values: ['TODO'] }],
      'CURSOR_PAGE_2',
      'space-abc',
    )

    const call = filteredCalls()[0] as Record<string, unknown>
    expect(call['scope']).toEqual({ kind: 'active', space_id: 'space-abc' })
  })
})
