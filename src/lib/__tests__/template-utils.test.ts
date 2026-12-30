import { invoke, type InvokeArgs } from '@tauri-apps/api/core'
import { es } from 'date-fns/locale/es'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlockRow, makePropertyRow, withOps } from '@/__tests__/fixtures'
import {
  type CommandReturns,
  mockInvokeCommands,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import { unwrap } from '@/lib/app-error'
import type { BlockRow, PropertyRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { i18n } from '@/lib/i18n'
import { registerDateLocale, __unregisterDateLocaleForTests } from '@/lib/i18n/locales'
import { logger } from '@/lib/logger'
import { PREFERENCES, readPreference } from '@/lib/preferences'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import {
  deleteSpaceTextJournalTemplates,
  expandTemplateVariables,
  insertTemplateBlocks,
  loadJournalTemplate,
  loadJournalTemplatePreview,
  loadTemplatePageIds,
  loadTemplatePages,
  loadListedTemplates,
  loadTemplatePagesWithPreview,
  unsetOtherJournalTemplates,
} from '@/lib/template-utils'

// Falsification helper: see the matching comment in
// `src/lib/__tests__/date-utils.test.ts` for why a plain 'xx' tag (rather
// than a real locale) proves TRACKING of `i18n.language`, not a literal.
const TEST_LOCALE_TAG = 'xx'

async function withTestLocale<T>(run: () => T | Promise<T>): Promise<T> {
  registerDateLocale(TEST_LOCALE_TAG, es)
  await i18n.changeLanguage(TEST_LOCALE_TAG)
  try {
    return await run()
  } finally {
    await i18n.changeLanguage('en')
    __unregisterDateLocaleForTests(TEST_LOCALE_TAG)
  }
}

const mockedInvoke = vi.mocked(invoke)

/** Install a command-keyed `invoke`; anything unlisted fails by name. */
function stubTemplates(handlers: TypedInvokeHandlers): void {
  mockedInvoke.mockImplementation(
    mockInvokeCommands({ get_batch_properties: () => ({}), ...handlers }),
  )
}

/** The `query_by_property` envelope — a `PageResponse` always carries `total_count`. */
function propertyPage(items: BlockRow[]): CommandReturns['query_by_property'] {
  return { items, next_cursor: null, has_more: false, total_count: null }
}

/**
 * Install a template subtree (`[id, parentId, content, position?]` rows, a
 * missing position being the row's index) and a `create_blocks_batch` that
 * names each created block `NEW_<content>`. Returns every batch's
 * `(content, parent)` pairs, a parent named by its batch index reading `#<index>`.
 */
function stubTemplateTree(
  rows: Array<[string, string, string | null, (number | null)?]>,
  failBatch?: number,
): Array<Array<[string, string]>> {
  const batches: Array<Array<[string, string]>> = []
  stubTemplates({
    load_page_subtree: () => ({
      blocks: rows.map(([id, parentId, content, position], index) =>
        makeBlockRow({
          id,
          parent_id: parentId,
          content,
          position: position === undefined ? index : position,
        }),
      ),
      truncated: false,
      total: rows.length,
    }),
    create_blocks_batch: (args) => {
      const specs = args['specs'] as Array<{
        content: string
        parentId: string | null
        parentIndex?: number | null
      }>
      batches.push(specs.map((s) => [s.content, s.parentId ?? `#${s.parentIndex}`]))
      if (batches.length === failBatch) throw new Error('batch insert failed')
      return withOps({
        blocks: specs.map((s) => makeBlockRow({ id: `NEW_${s.content}`, content: s.content })),
      })
    },
  })
  return batches
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('loadTemplatePages', () => {
  it('returns pages with template property', async () => {
    // Backend now drops non-page rows via the
    // `block_type = 'page'` push-down filter (Tier 3.4), so the mock
    // only returns rows that already match.
    stubTemplates({
      query_by_property: () =>
        propertyPage([
          makeBlockRow({ id: 'T1', block_type: 'page', content: 'Meeting Notes' }),
          makeBlockRow({ id: 'T2', block_type: 'page', content: 'Bug Report' }),
        ]),
    })

    const result = await loadTemplatePages('SPACE_1')

    // `blockType: 'page'` is pushed into SQL via
    // Tier 3.4's `query_by_property` push-down, so the IPC carries it
    // as a field of the single `request` DTO.
    expect(mockedInvoke).toHaveBeenCalledWith('query_by_property', {
      request: {
        key: 'template',
        valueText: 'true',
        valueDate: null,
        operator: null,
        cursor: null,
        limit: 100,
        excludeParentId: null,
        contentNonEmpty: null,
        blockType: 'page',
        valueTextIn: null,
        valueDateRange: null,
        excludeTodoStates: null,
      },
      scope: { kind: 'active', space_id: 'SPACE_1' },
    })
    expect(result).toHaveLength(2)
    expect(result[0]?.id).toBe('T1')
    expect(result[1]?.id).toBe('T2')
  })

  it('returns empty array when no templates exist', async () => {
    stubTemplates({ query_by_property: () => propertyPage([]) })

    const result = await loadTemplatePages('SPACE_1')
    expect(result).toHaveLength(0)
  })
})

describe('insertTemplateBlocks', () => {
  it('creates blocks from template children via a single batch IPC', async () => {
    // + limit-clamp-followup — `insertTemplateBlocks`
    // fetches the whole template subtree in ONE `load_page_subtree`
    // IPC, groups descendants by `parent_id`, accumulates one
    // `CreateBlockSpec` per descendant in DFS order, and fires ONE
    // `create_blocks_batch` for the whole tree. For a flat template with
    // two siblings we expect ONE load_page_subtree and ONE
    // create_blocks_batch.
    // `load_page_subtree` returns `{ blocks, truncated, total }`.
    stubTemplates({
      load_page_subtree: () => ({
        blocks: [
          makeBlockRow({ id: 'TC1', content: '## Attendees', parent_id: 'TMPL', position: 0 }),
          makeBlockRow({ id: 'TC2', content: '## Agenda', parent_id: 'TMPL', position: 1 }),
        ],
        truncated: false,
        total: 2,
      }),
      // create_blocks_batch → both blocks created in one IPC, returned
      // in input order.
      create_blocks_batch: () =>
        withOps({
          blocks: [
            makeBlockRow({ id: 'NEW1', content: '## Attendees' }),
            makeBlockRow({ id: 'NEW2', content: '## Agenda' }),
          ],
        }),
    })

    const ids = await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST')

    expect(ids).toEqual(['NEW1', 'NEW2'])
    expect(mockedInvoke).toHaveBeenCalledWith(
      'load_page_subtree',
      expect.objectContaining({ rootBlockId: 'TMPL' }),
    )
    // Anti-backslide guard: NO per-parent `list_blocks` IPC fires.
    const listCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_blocks')
    expect(listCalls).toHaveLength(0)
    // ONE create_blocks_batch call carrying both specs in input order.
    const batchCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_blocks_batch')
    expect(batchCalls).toHaveLength(1)
    expect(batchCalls[0]?.[1]).toMatchObject({
      specs: [
        expect.objectContaining({
          blockType: 'content',
          content: '## Attendees',
          parentId: 'PARENT',
        }),
        expect.objectContaining({
          blockType: 'content',
          content: '## Agenda',
          parentId: 'PARENT',
        }),
      ],
    })

    // Anti-backslide guard: NO per-block `create_block` IPC fires under
    // the batch path (mirrors the Tier 2.1+2.2 anti-regression pattern).
    const perBlockCreateCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_block')
    expect(perBlockCreateCalls).toHaveLength(0)
  })

  it('insertTemplateBlocks copies nested children recursively', async () => {
    // One batch for the whole tree: the nested block names its parent by the
    // parent's index in the batch, since neither id exists before the batch.
    const batches = stubTemplateTree([
      ['A', 'TMPL', 'Heading A'],
      ['B', 'A', 'Sub-bullet B'],
    ])

    const ids = await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST')

    expect(ids).toEqual(['NEW_Heading A', 'NEW_Sub-bullet B'])
    expect(batches).toEqual([
      [
        ['Heading A', 'PARENT'],
        ['Sub-bullet B', '#0'],
      ],
    ])
    // Anti-backslide guard: zero per-block `create_block` calls.
    const perBlockCreateCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_block')
    expect(perBlockCreateCalls).toHaveLength(0)
    // Anti-backslide guard: NO per-parent `list_blocks` IPC fires —
    // the subtree arrives in a single `load_page_subtree` call.
    const listCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_blocks')
    expect(listCalls).toHaveLength(0)
    const subtreeCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'load_page_subtree')
    expect(subtreeCalls).toHaveLength(1)
  })

  it('rejects with the batch error when the insert fails', async () => {
    stubTemplateTree(
      [
        ['A', 'TMPL', 'a'],
        ['B', 'A', 'b'],
      ],
      1,
    )

    await expect(insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST')).rejects.toThrow(
      'batch insert failed',
    )
  })

  it('copies a three-level template whose last block is top-level, each block under its copy', async () => {
    const batches = stubTemplateTree([
      ['A', 'TMPL', 'a'],
      ['B', 'A', 'b'],
      ['C', 'B', 'c'],
      ['D', 'TMPL', 'd'],
    ])

    const ids = await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST')

    expect(ids).toEqual(['NEW_a', 'NEW_b', 'NEW_c', 'NEW_d'])
    expect(batches).toEqual([
      [
        ['a', 'PARENT'],
        ['b', '#0'],
        ['c', '#1'],
        ['d', 'PARENT'],
      ],
    ])
  })

  it('copies a template block with no content as an empty block', async () => {
    const batches = stubTemplateTree([['A', 'TMPL', null]])

    await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST')

    expect(batches).toEqual([[['', 'PARENT']]])
  })

  // `load_page_subtree` documents its row order as not load-bearing, so the
  // copy orders siblings itself.
  it('copies siblings in position order, unpositioned last, whatever order the rows arrive in', async () => {
    const batches = stubTemplateTree([
      ['U', 'TMPL', 'unpositioned', null],
      ['C', 'TMPL', 'third', 7],
      ['A', 'TMPL', 'first', 1],
      ['B', 'TMPL', 'second', 3],
    ])

    const ids = await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST')

    expect(ids).toEqual(['NEW_first', 'NEW_second', 'NEW_third', 'NEW_unpositioned'])
    expect(batches.map((batch) => batch.map(([content]) => content))).toEqual([
      ['first', 'second', 'third', 'unpositioned'],
    ])
  })

  it('returns empty array when template has no children', async () => {
    // load_page_subtree returns no descendants → no batch IPC fires.
    stubTemplates({ load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }) })

    const ids = await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST')

    expect(ids).toEqual([])
    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    const batchCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_blocks_batch')
    expect(batchCalls).toHaveLength(0)
  })
})

describe('insertTemplateBlocks — {{ }} variable substitution (#1442)', () => {
  it('expands {{date}} and {{title}} in copied template blocks', async () => {
    const now = new Date()
    const yyyy = now.getFullYear()
    const mm = String(now.getMonth() + 1).padStart(2, '0')
    const dd = String(now.getDate()).padStart(2, '0')
    const today = `${yyyy}-${mm}-${dd}`

    stubTemplates({
      // load_page_subtree → two template blocks carrying {{date}} / {{title}}.
      load_page_subtree: () => ({
        blocks: [
          makeBlockRow({ id: 'TC1', content: 'Due: {{date}}', parent_id: 'TMPL', position: 0 }),
          makeBlockRow({ id: 'TC2', content: 'For {{title}}', parent_id: 'TMPL', position: 1 }),
        ],
        truncated: false,
        total: 2,
      }),
      // create_blocks_batch → echoes content back in input order.
      create_blocks_batch: () =>
        withOps({
          blocks: [
            makeBlockRow({ id: 'NEW1', content: `Due: ${today}` }),
            makeBlockRow({ id: 'NEW2', content: 'For Weekly Review' }),
          ],
        }),
    })

    const ids = await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST', {
      pageTitle: 'Weekly Review',
    })

    expect(ids).toEqual(['NEW1', 'NEW2'])
    const batchCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_blocks_batch')
    expect(batchCalls).toHaveLength(1)
    const specs = (batchCalls[0]?.[1] as { specs: Array<{ content: string }> } | undefined)?.specs
    expect(specs?.[0]?.content).toBe(`Due: ${today}`)
    expect(specs?.[1]?.content).toBe('For Weekly Review')
  })

  it('strips {{cursor}} and reports the created block via onCursorBlock', async () => {
    stubTemplates({
      load_page_subtree: () => ({
        blocks: [
          makeBlockRow({ id: 'A', content: 'first', parent_id: 'TMPL', position: 0 }),
          makeBlockRow({ id: 'B', content: 'here{{cursor}}', parent_id: 'TMPL', position: 1 }),
        ],
        truncated: false,
        total: 2,
      }),
      create_blocks_batch: () =>
        withOps({
          blocks: [
            makeBlockRow({ id: 'NEW_A', content: 'first' }),
            makeBlockRow({ id: 'NEW_B', content: 'here' }),
          ],
        }),
    })

    let cursorBlockId: string | null = null
    await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST', {
      onCursorBlock: (blockId) => {
        cursorBlockId = blockId
      },
    })

    // The marker block's created id is reported, and the marker is stripped
    // from the inserted content.
    expect(cursorBlockId).toBe('NEW_B')
    const batchCall = mockedInvoke.mock.calls.find(([cmd]) => cmd === 'create_blocks_batch')
    const specs = (batchCall?.[1] as { specs: Array<{ content: string }> } | undefined)?.specs
    expect(specs?.[1]?.content).toBe('here')
  })

  it('reports the first of several {{cursor}} blocks', async () => {
    stubTemplateTree([
      ['A', 'TMPL', 'a'],
      ['B', 'TMPL', 'b{{cursor}}'],
      ['C', 'TMPL', 'c{{cursor}}'],
    ])
    const onCursorBlock = vi.fn()

    await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST', { onCursorBlock })

    expect(onCursorBlock.mock.calls).toEqual([['NEW_b']])
  })

  it('reports no cursor block for a template without {{cursor}}', async () => {
    stubTemplateTree([['A', 'TMPL', 'a']])
    const onCursorBlock = vi.fn()

    await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST', { onCursorBlock })

    expect(onCursorBlock).not.toHaveBeenCalled()
  })

  it('inserts a {{cursor}} template for a caller that passes no context', async () => {
    const batches = stubTemplateTree([['A', 'TMPL', 'a{{cursor}}']])

    const ids = await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST')

    expect(ids).toEqual(['NEW_a'])
    expect(batches).toEqual([[['a', 'PARENT']]])
  })

  it('inserts a {{cursor}} template for a caller whose context has no onCursorBlock', async () => {
    const batches = stubTemplateTree([['A', 'TMPL', 'a{{cursor}}']])

    const ids = await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST', { pageTitle: 'Monday' })

    expect(ids).toEqual(['NEW_a'])
    expect(batches).toEqual([[['a', 'PARENT']]])
  })

  it('reports no cursor block when the insert fails', async () => {
    stubTemplateTree(
      [
        ['A', 'TMPL', 'a'],
        ['B', 'A', 'b{{cursor}}'],
      ],
      1,
    )
    const onCursorBlock = vi.fn()

    await expect(
      insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST', { onCursorBlock }),
    ).rejects.toThrow('batch insert failed')
    expect(onCursorBlock).not.toHaveBeenCalled()
  })

  it('short-circuits to [] with no active space, dispatching no load_page_subtree (b1)', async () => {
    // b1 — the descendant fetch (`load_page_subtree`) is required-active.
    // With `spaceId == null` there is no template to expand, so
    // `insertTemplateBlocks` returns an empty id list WITHOUT dispatching
    // (a Global scope would be rejected by the backend).
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})

    const ids = await insertTemplateBlocks('TMPL', 'PARENT', null)

    expect(ids).toEqual([])
    expect(mockedInvoke).not.toHaveBeenCalledWith('load_page_subtree', expect.anything())
    expect(warnSpy).toHaveBeenCalledWith(
      'template-utils',
      'insertTemplateBlocks: no active space; skipping',
      {},
    )
    warnSpy.mockRestore()
  })
})

describe('loadJournalTemplate', () => {
  it('returns the journal template page when it exists', async () => {
    stubTemplates({
      query_by_property: () =>
        propertyPage([
          makeBlockRow({ id: 'JT1', block_type: 'page', content: 'Journal Template' }),
        ]),
    })

    const template = await loadJournalTemplate('SPACE_1')

    expect(template).not.toBeNull()
    expect(template?.id).toBe('JT1')
    // `blockType: 'page'` keeps a content block carrying the property from
    // being taken for the journal template.
    expect(mockedInvoke).toHaveBeenCalledWith('query_by_property', {
      request: {
        key: 'journal-template',
        valueText: 'true',
        valueDate: null,
        operator: null,
        cursor: null,
        limit: 100,
        excludeParentId: null,
        contentNonEmpty: null,
        blockType: 'page',
        valueTextIn: null,
        valueDateRange: null,
        excludeTodoStates: null,
      },
      scope: { kind: 'active', space_id: 'SPACE_1' },
    })
  })

  it('returns null when no journal template exists', async () => {
    stubTemplates({ query_by_property: () => propertyPage([]) })

    const template = await loadJournalTemplate('SPACE_1')
    expect(template).toBeNull()
  })

  it('returns the first of several', async () => {
    stubTemplates({
      query_by_property: () =>
        propertyPage([
          makeBlockRow({ id: 'JT1', block_type: 'page', content: 'Daily Journal' }),
          makeBlockRow({ id: 'JT2', block_type: 'page', content: 'Weekly Journal' }),
        ]),
    })

    expect((await loadJournalTemplate('SPACE_1'))?.id).toBe('JT1')
  })
})

describe('unsetOtherJournalTemplates', () => {
  const SPACE = SEED_IDS.SPACE_PERSONAL

  it('leaves one page as the journal template', async () => {
    seedBlocks()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
    const pages: string[] = []
    for (const title of ['Daily', 'Weekly', 'Other']) {
      const id = unwrap(await commands.createPageInSpace(null, title, SPACE))
      unwrap(await commands.setProperty(id, 'journal-template', { value_text: 'true' }))
      pages.push(id)
    }
    const kept = pages[1] as string

    expect(await unsetOtherJournalTemplates(SPACE, kept)).toHaveLength(2)

    const marked: string[] = []
    for (const id of pages) {
      const rows = unwrap(await commands.getProperties(id))
      if (rows.some(({ key }) => key === 'journal-template')) marked.push(id)
    }
    expect(marked).toEqual([kept])
  })
})

describe('loadTemplatePageIds', () => {
  it('names the page templates and every page set as the journal template', async () => {
    stubTemplates({
      list_template_page_ids_in_space: () => ['PAGE_TEMPLATE'],
      query_by_property: () =>
        propertyPage([makeBlockRow({ id: 'JOURNAL_1' }), makeBlockRow({ id: 'JOURNAL_2' })]),
    })
    expect(await loadTemplatePageIds('SPACE_1')).toEqual(
      new Set(['PAGE_TEMPLATE', 'JOURNAL_1', 'JOURNAL_2']),
    )
  })

  it('fails when the templates cannot be read', async () => {
    stubTemplates({
      list_template_page_ids_in_space: () => {
        throw new Error('locked')
      },
      query_by_property: () => propertyPage([]),
    })
    await expect(loadTemplatePageIds('SPACE_1')).rejects.toThrow('locked')
  })
})

describe('loadListedTemplates', () => {
  it('lists every page with either flag once, and says which it has', async () => {
    const page = (id: string) => makeBlockRow({ id, block_type: 'page', content: `Page ${id}` })
    stubTemplates({
      query_by_property: (args) =>
        (args['request'] as { key: string }).key === 'template'
          ? propertyPage([page('T'), page('BOTH')])
          : propertyPage([page('BOTH'), page('J')]),
      first_child_for_blocks: () => ({
        J: makeBlockRow({ id: 'C1', content: 'Plan', parent_id: 'J', position: 0 }),
      }),
    })

    expect(await loadListedTemplates('SPACE_1')).toEqual([
      { id: 'T', content: 'Page T', preview: null, isTemplate: true, isJournalTemplate: false },
      {
        id: 'BOTH',
        content: 'Page BOTH',
        preview: null,
        isTemplate: true,
        isJournalTemplate: true,
      },
      { id: 'J', content: 'Page J', preview: 'Plan', isTemplate: false, isJournalTemplate: true },
    ])
  })
})

describe('loadTemplatePagesWithPreview', () => {
  it('returns pages with first child content as preview', async () => {
    stubTemplates({
      // query_by_property → 1 template page
      query_by_property: () =>
        propertyPage([makeBlockRow({ id: 'T1', block_type: 'page', content: 'Meeting Notes' })]),
      // first_child_for_blocks([T1]) returns { T1: child } in a single batch call.
      first_child_for_blocks: () => ({
        T1: makeBlockRow({ id: 'C1', content: '## Attendees', parent_id: 'T1', position: 0 }),
      }),
    })

    const result = await loadTemplatePagesWithPreview('SPACE_1')
    expect(result).toHaveLength(1)
    expect(result[0]?.preview).toBe('## Attendees')
    // \u2014 single batch IPC for previews. The per-template
    // `list_blocks({ parentId, limit: 1 })` loop is gone.
    expect(mockedInvoke).toHaveBeenCalledWith('first_child_for_blocks', {
      blockIds: ['T1'],
    })
    const listBlocksCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_blocks')
    expect(listBlocksCalls).toHaveLength(0)
  })

  it('returns null preview when template has no children', async () => {
    stubTemplates({
      query_by_property: () =>
        propertyPage([makeBlockRow({ id: 'T1', block_type: 'page', content: 'Empty Template' })]),
      // Empty record \u2014 T1 omitted because it has no children.
      first_child_for_blocks: () => ({}),
    })

    const result = await loadTemplatePagesWithPreview('SPACE_1')
    expect(result[0]?.preview).toBeNull()
  })

  it('truncates long preview text at 60 chars', async () => {
    const longContent = 'A'.repeat(80)
    stubTemplates({
      query_by_property: () =>
        propertyPage([makeBlockRow({ id: 'T1', block_type: 'page', content: 'Long Template' })]),
      first_child_for_blocks: () => ({
        T1: makeBlockRow({ id: 'C1', content: longContent, parent_id: 'T1', position: 0 }),
      }),
    })

    const result = await loadTemplatePagesWithPreview('SPACE_1')
    expect(result[0]?.preview).toBe(`${'A'.repeat(60)}\u2026`)
  })

  it('keeps a preview of exactly 60 chars whole', async () => {
    const content = 'B'.repeat(60)
    stubTemplates({
      query_by_property: () =>
        propertyPage([makeBlockRow({ id: 'T1', block_type: 'page', content: 'Template' })]),
      first_child_for_blocks: () => ({
        T1: makeBlockRow({ id: 'C1', content, parent_id: 'T1', position: 0 }),
      }),
    })

    const result = await loadTemplatePagesWithPreview('SPACE_1')
    expect(result[0]?.preview).toBe(content)
  })

  it('carries each page title, and reads a missing title or child text as empty', async () => {
    stubTemplates({
      query_by_property: () =>
        propertyPage([
          makeBlockRow({ id: 'T1', block_type: 'page', content: 'Standup' }),
          makeBlockRow({ id: 'T2', block_type: 'page', content: null }),
        ]),
      first_child_for_blocks: () => ({
        T2: makeBlockRow({ id: 'C2', content: null, parent_id: 'T2', position: 0 }),
      }),
    })

    expect(await loadTemplatePagesWithPreview('SPACE_1')).toEqual([
      { id: 'T1', content: 'Standup', preview: null },
      { id: 'T2', content: '', preview: '' },
    ])
  })

  it('fetches no previews when there are no templates', async () => {
    stubTemplates({ query_by_property: () => propertyPage([]) })

    expect(await loadTemplatePagesWithPreview('SPACE_1')).toEqual([])
    expect(mockedInvoke.mock.calls.map(([cmd]) => cmd)).toEqual(['query_by_property'])
  })

  it('handles preview fetch failure gracefully', async () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    stubTemplates({
      query_by_property: () =>
        propertyPage([makeBlockRow({ id: 'T1', block_type: 'page', content: 'Template' })]),
      // Batch fetch rejection \u2014 every page surfaces a null preview.
      first_child_for_blocks: () => Promise.reject(new Error('first_child_for_blocks failed')),
    })

    const result = await loadTemplatePagesWithPreview('SPACE_1')
    expect(result[0]?.preview).toBeNull()
    expect(warnSpy).toHaveBeenCalledWith(
      'template-utils',
      'template preview batch fetch failed',
      { templateCount: 1 },
      expect.objectContaining({ message: 'first_child_for_blocks failed' }),
    )
    warnSpy.mockRestore()
  })

  it('fires a single batch preview IPC for many templates', async () => {
    // Three templates \u2192 one query_by_property + one first_child_for_blocks.
    stubTemplates({
      query_by_property: () =>
        propertyPage([
          makeBlockRow({ id: 'T1', block_type: 'page', content: 'A' }),
          makeBlockRow({ id: 'T2', block_type: 'page', content: 'B' }),
          makeBlockRow({ id: 'T3', block_type: 'page', content: 'C' }),
        ]),
      first_child_for_blocks: () => ({
        T1: makeBlockRow({ id: 'C1', content: 'first-A', parent_id: 'T1', position: 0 }),
        T3: makeBlockRow({ id: 'C3', content: 'first-C', parent_id: 'T3', position: 0 }),
      }),
    })

    const result = await loadTemplatePagesWithPreview('SPACE_1')

    expect(result).toHaveLength(3)
    expect(result[0]?.preview).toBe('first-A')
    expect(result[1]?.preview).toBeNull()
    expect(result[2]?.preview).toBe('first-C')

    // Exactly two IPCs total: the property query + the preview batch.
    expect(mockedInvoke).toHaveBeenCalledTimes(2)
    expect(mockedInvoke).toHaveBeenLastCalledWith('first_child_for_blocks', {
      blockIds: ['T1', 'T2', 'T3'],
    })
  })
})

describe('expandTemplateVariables', () => {
  it('expands <% today %> to current date', () => {
    const result = expandTemplateVariables('Due: <% today %>', {})
    expect(result).toMatch(/Due: \d{4}-\d{2}-\d{2}/)
  })

  it('expands <% time %> to current time', () => {
    const result = expandTemplateVariables('At: <% time %>', {})
    expect(result).toMatch(/At: \d{2}:\d{2}/)
  })

  it('expands <% datetime %> to date and time', () => {
    const result = expandTemplateVariables('Created: <% datetime %>', {})
    expect(result).toMatch(/Created: \d{4}-\d{2}-\d{2} \d{2}:\d{2}/)
  })

  it('expands <% page title %> from context', () => {
    const result = expandTemplateVariables('Page: <% page title %>', { pageTitle: 'My Notes' })
    expect(result).toBe('Page: My Notes')
  })

  it('expands <% page title %> to empty when no context', () => {
    const result = expandTemplateVariables('Page: <% page title %>', {})
    expect(result).toBe('Page: ')
  })

  it('expands multiple variables in one string', () => {
    const result = expandTemplateVariables('Date: <% today %>, Page: <% page title %>', {
      pageTitle: 'Test',
    })
    expect(result).toMatch(/Date: \d{4}-\d{2}-\d{2}, Page: Test/)
  })

  it('is case-insensitive', () => {
    const now = new Date()
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const result = expandTemplateVariables('<% TODAY %> <% Today %>', {})
    expect(result).toBe(`${today} ${today}`)
  })

  it('handles whitespace variations in delimiters', () => {
    const now = new Date()
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const result = expandTemplateVariables('<%today%> <% today  %>', {})
    expect(result).toBe(`${today} ${today}`)
  })

  it('leaves unknown variables unchanged', () => {
    const result = expandTemplateVariables('<% unknown %>', {})
    expect(result).toBe('<% unknown %>')
  })

  it('returns content unchanged when no variables present', () => {
    expect(expandTemplateVariables('Hello world', {})).toBe('Hello world')
  })
})

describe('expandTemplateVariables — resolver map (#1450 Phase 1)', () => {
  // A fixed clock so date/time assertions are deterministic.
  // 2026-03-07 09:05 local time — a Saturday, ISO week 10.
  const NOW = new Date(2026, 2, 7, 9, 5, 0)

  describe('existing tokens are byte-unchanged under a fixed clock', () => {
    it('<% today %> → YYYY-MM-DD (local)', () => {
      expect(expandTemplateVariables('<% today %>', { now: NOW })).toBe('2026-03-07')
    })

    it('<% time %> → HH:MM (local)', () => {
      expect(expandTemplateVariables('<% time %>', { now: NOW })).toBe('09:05')
    })

    it('<% datetime %> → YYYY-MM-DD HH:MM (local)', () => {
      expect(expandTemplateVariables('<% datetime %>', { now: NOW })).toBe('2026-03-07 09:05')
    })

    it('<% page title %> → context title', () => {
      expect(expandTemplateVariables('<% page title %>', { now: NOW, pageTitle: 'Notes' })).toBe(
        'Notes',
      )
    })

    it('<% page title %> → empty string when no title', () => {
      expect(expandTemplateVariables('<% page title %>', { now: NOW })).toBe('')
    })

    it('collapses internal whitespace in page title token', () => {
      expect(expandTemplateVariables('<%  page   title  %>', { now: NOW, pageTitle: 'X' })).toBe(
        'X',
      )
    })
  })

  describe('configurable date/time formats', () => {
    it('<% today:DD/MM/YYYY %> maps user tokens onto date-fns', () => {
      expect(expandTemplateVariables('<% today:DD/MM/YYYY %>', { now: NOW })).toBe('07/03/2026')
    })

    it('<% time:HH:mm %> tolerates colons inside the format', () => {
      expect(expandTemplateVariables('<% time:HH:mm %>', { now: NOW })).toBe('09:05')
    })

    it('<% datetime:FORMAT %> formats a raw date-fns pattern', () => {
      expect(expandTemplateVariables('<% datetime:yyyy-MM-dd %>', { now: NOW })).toBe('2026-03-07')
    })

    it('<% today:YYYY %> for the year alone', () => {
      expect(expandTemplateVariables('<% today:YYYY %>', { now: NOW })).toBe('2026')
    })

    it('falls back to the default (no throw) on an invalid format', () => {
      // `ooooo` is an unescaped-latin token that date-fns rejects with a
      // RangeError — the resolver must swallow it and fall back to the default.
      expect(expandTemplateVariables('<% today:ooooo %>', { now: NOW })).toBe('2026-03-07')
    })

    it('falls back to the default when the format formats to nothing', () => {
      // A lone quote opens an empty literal: date-fns returns ''.
      expect(expandTemplateVariables("<% today:' %>", { now: NOW })).toBe('2026-03-07')
    })

    // The `<% %>` path shares the `{{date:FORMAT}}` Moment mapping.
    it('<% today:dddd, MMMM Do %> reads the Moment day tokens', () => {
      expect(expandTemplateVariables('<% today:dddd, MMMM Do %>', { now: NOW })).toBe(
        'Saturday, March 7th',
      )
    })

    it('ignores spaces around the colon', () => {
      expect(expandTemplateVariables('<% today : DD/MM/YYYY %>', { now: NOW })).toBe('07/03/2026')
    })
  })

  describe('date math', () => {
    it('<% date+7 %> → today plus 7 days (default format)', () => {
      expect(expandTemplateVariables('<% date+7 %>', { now: NOW })).toBe('2026-03-14')
    })

    it('<% date-1 %> → today minus 1 day (default format)', () => {
      expect(expandTemplateVariables('<% date-1 %>', { now: NOW })).toBe('2026-03-06')
    })

    it('<% date+7:YYYY-MM-DD %> combines date math with a format', () => {
      expect(expandTemplateVariables('<% date+7:YYYY-MM-DD %>', { now: NOW })).toBe('2026-03-14')
    })

    it('crosses a month boundary correctly', () => {
      expect(expandTemplateVariables('<% date+30 %>', { now: NOW })).toBe('2026-04-06')
    })

    it('leaves a token that only contains date math verbatim', () => {
      expect(expandTemplateVariables('<% xdate+1 %> <% date+1x %>', { now: NOW })).toBe(
        '<% xdate+1 %> <% date+1x %>',
      )
    })
  })

  describe('new built-ins', () => {
    it('<% weekday %> → full day name', () => {
      expect(expandTemplateVariables('<% weekday %>', { now: NOW })).toBe('Saturday')
    })

    it('<% month %> → full month name', () => {
      expect(expandTemplateVariables('<% month %>', { now: NOW })).toBe('March')
    })

    it('<% isoweek %> → ISO week number', () => {
      expect(expandTemplateVariables('<% isoweek %>', { now: NOW })).toBe('10')
    })

    it('built-ins accept a format argument (weekday:EEE)', () => {
      expect(expandTemplateVariables('<% weekday:EEE %>', { now: NOW })).toBe('Sat')
    })

    // `weekday`/`month` (and any user-supplied FORMAT argument)
    // used to always render English regardless of `i18n.language`. Pins
    // the tracking behaviour, not a literal — the app locale is the same
    // source the UI catalog resolves from, so this can never disagree
    // with it.
    describe('resolve through the app date locale', () => {
      it('<% weekday %> follows the app locale', async () => {
        await withTestLocale(() => {
          expect(expandTemplateVariables('<% weekday %>', { now: NOW })).toBe('sábado')
        })
        expect(expandTemplateVariables('<% weekday %>', { now: NOW })).toBe('Saturday')
      })

      it('<% month %> follows the app locale', async () => {
        await withTestLocale(() => {
          expect(expandTemplateVariables('<% month %>', { now: NOW })).toBe('marzo')
        })
        expect(expandTemplateVariables('<% month %>', { now: NOW })).toBe('March')
      })

      it('a user FORMAT argument follows the app locale', async () => {
        await withTestLocale(() => {
          expect(expandTemplateVariables('<% today:MMMM d, YYYY %>', { now: NOW })).toBe(
            'marzo 7, 2026',
          )
        })
        expect(expandTemplateVariables('<% today:MMMM d, YYYY %>', { now: NOW })).toBe(
          'March 7, 2026',
        )
      })
    })
  })

  it('is case-insensitive for new tokens too', () => {
    expect(expandTemplateVariables('<% WEEKDAY %> <% Month %>', { now: NOW })).toBe(
      'Saturday March',
    )
  })

  it('leaves unknown tokens verbatim (does not drop them)', () => {
    expect(expandTemplateVariables('<% unknown %> <% foo:bar %>', { now: NOW })).toBe(
      '<% unknown %> <% foo:bar %>',
    )
  })

  it('expands multiple tokens in one string', () => {
    expect(
      expandTemplateVariables('<% today %> — <% weekday %> (<% page title %>)', {
        now: NOW,
        pageTitle: 'Standup',
      }),
    ).toBe('2026-03-07 — Saturday (Standup)')
  })

  it('uses the live clock by default when no now is supplied', () => {
    expect(expandTemplateVariables('<% today %>', {})).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})

describe('deleteSpaceTextJournalTemplates', () => {
  const SPACE = SEED_IDS.SPACE_PERSONAL

  async function setTextTemplate(): Promise<void> {
    unwrap(
      await commands.setProperty(SPACE, 'journal_template', {
        value_text: '- Notes\n  - nested',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      }),
    )
  }

  async function textTemplate(): Promise<PropertyRow | null> {
    return unwrap(await commands.getProperty(SPACE, 'journal_template'))
  }

  beforeEach(() => {
    localStorage.clear()
    seedBlocks()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  })

  it('deletes the text template from the space and records the device as done', async () => {
    await setTextTemplate()

    await deleteSpaceTextJournalTemplates([SPACE])

    expect(await textTemplate()).toBeNull()
    expect(readPreference(PREFERENCES.spaceTextJournalTemplatesDeleted)).toBe(true)
  })

  it('does nothing on a later run once the device is done', async () => {
    await deleteSpaceTextJournalTemplates([SPACE])
    // A text template that syncs in afterwards is left alone: this device is done.
    await setTextTemplate()

    await deleteSpaceTextJournalTemplates([SPACE])

    expect(await textTemplate()).not.toBeNull()
  })

  it('records the device as done when the batch answer leaves a space out', async () => {
    stubTemplates({})

    await deleteSpaceTextJournalTemplates([SPACE])

    expect(readPreference(PREFERENCES.spaceTextJournalTemplatesDeleted)).toBe(true)
  })

  it('appends no delete op for a space without a text template', async () => {
    await deleteSpaceTextJournalTemplates([SPACE])

    const deletes = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'delete_property')
    expect(deletes).toHaveLength(0)
    expect(readPreference(PREFERENCES.spaceTextJournalTemplatesDeleted)).toBe(true)
  })

  it('leaves the device not done when a delete fails, so the next boot retries', async () => {
    stubTemplates({
      get_batch_properties: () => ({
        [SPACE]: [
          {
            key: 'journal_template',
            value_text: 'Notes',
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        ],
      }),
      delete_property: () => Promise.reject(new Error('backend down')),
    })
    const warn = vi.spyOn(logger, 'warn')

    await deleteSpaceTextJournalTemplates([SPACE])

    expect(readPreference(PREFERENCES.spaceTextJournalTemplatesDeleted)).toBe(false)
    expect(warn).toHaveBeenCalledWith(
      'template-utils',
      'deleting the per-space text journal templates failed; retrying next boot',
      { spaceIds: [SPACE] },
      expect.any(Error),
    )
    warn.mockRestore()
  })
})

// Template lookups carry the active space; with none known they
// resolve empty without dispatching.
describe('template lookups — no active space', () => {
  it('loadTemplatePages / loadJournalTemplate resolve empty without an IPC', async () => {
    stubTemplates({})

    expect(await loadTemplatePages(null)).toEqual([])
    expect(await loadJournalTemplate(null)).toBeNull()
    expect(await loadTemplatePageIds(null)).toEqual(new Set())
    expect(await unsetOtherJournalTemplates(null, 'PAGE')).toEqual([])
    expect(mockedInvoke).not.toHaveBeenCalled()
  })
})

describe('insertTemplateBlocks — the `<% recording %>` placeholder (#5364)', () => {
  it('drops the placeholder and keeps its children in its place', async () => {
    stubTemplates({
      load_page_subtree: () => ({
        blocks: [
          makeBlockRow({ id: 'TC1', content: '## Agenda', parent_id: 'TMPL', position: 0 }),
          makeBlockRow({ id: 'P', content: '  <%  Recording %> ', parent_id: 'TMPL', position: 1 }),
          makeBlockRow({ id: 'C', content: 'Under the placeholder', parent_id: 'P', position: 0 }),
          makeBlockRow({ id: 'TC3', content: '## Notes', parent_id: 'TMPL', position: 2 }),
        ],
        truncated: false,
        total: 4,
      }),
      create_blocks_batch: () =>
        withOps({
          blocks: [
            makeBlockRow({ id: 'NEW1', content: '## Agenda' }),
            makeBlockRow({ id: 'NEW2', content: 'Under the placeholder' }),
            makeBlockRow({ id: 'NEW3', content: '## Notes' }),
          ],
        }),
    })

    const ids = await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST')

    expect(ids).toEqual(['NEW1', 'NEW2', 'NEW3'])
    const batches = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_blocks_batch')
    expect(batches).toHaveLength(1)
    const args = batches[0]?.[1] as
      | { specs: Array<{ content: string; parentId: string }> }
      | undefined
    expect(args?.specs.map((s) => [s.content, s.parentId])).toEqual([
      ['## Agenda', 'PARENT'],
      ['Under the placeholder', 'PARENT'],
      ['## Notes', 'PARENT'],
    ])
  })

  it('drops a placeholder written over several lines, as the backend does', async () => {
    stubTemplates({
      load_page_subtree: () => ({
        blocks: [
          makeBlockRow({ id: 'P', content: '<%\nrecording\n%>', parent_id: 'TMPL', position: 0 }),
          makeBlockRow({ id: 'TC2', content: '## Notes', parent_id: 'TMPL', position: 1 }),
        ],
        truncated: false,
        total: 2,
      }),
      create_blocks_batch: () =>
        withOps({ blocks: [makeBlockRow({ id: 'NEW1', content: '## Notes' })] }),
    })

    expect(await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST')).toEqual(['NEW1'])
    const batch = mockedInvoke.mock.calls.find(([cmd]) => cmd === 'create_blocks_batch')
    const args = batch?.[1] as { specs: Array<{ content: string }> } | undefined
    expect(args?.specs.map((s) => s.content)).toEqual(['## Notes'])
  })

  it('copies a block that only mentions the placeholder', async () => {
    stubTemplates({
      load_page_subtree: () => ({
        blocks: [
          makeBlockRow({
            id: 'TC1',
            content: 'Play <% recording %> here',
            parent_id: 'TMPL',
            position: 0,
          }),
        ],
        truncated: false,
        total: 1,
      }),
      create_blocks_batch: () =>
        withOps({ blocks: [makeBlockRow({ id: 'NEW1', content: 'Play <% recording %> here' })] }),
    })

    expect(await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST')).toEqual(['NEW1'])
  })
})

describe('insertTemplateBlocks — text on one side of the placeholder (#5364)', () => {
  it.each(['Play <% recording %>', '<% recording %> here'])(
    'copies %j, which is more than the placeholder',
    async (content) => {
      stubTemplates({
        load_page_subtree: () => ({
          blocks: [makeBlockRow({ id: 'TC1', content, parent_id: 'TMPL', position: 0 })],
          truncated: false,
          total: 1,
        }),
        create_blocks_batch: () => withOps({ blocks: [makeBlockRow({ id: 'NEW1', content })] }),
      })

      expect(await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST')).toEqual(['NEW1'])
      const batch = mockedInvoke.mock.calls.find(([cmd]) => cmd === 'create_blocks_batch')
      const args = batch?.[1] as { specs: Array<{ content: string }> } | undefined
      expect(args?.specs.map((s) => s.content)).toEqual([content])
    },
  )
})

describe('insertTemplateBlocks — task state, priority, dates and properties (#6530)', () => {
  const SPACE = SEED_IDS.SPACE_PERSONAL

  beforeEach(() => {
    seedBlocks()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  })

  async function block(content: string, parentId: string): Promise<string> {
    const scope = { kind: 'active' as const, space_id: SPACE }
    return unwrap(await commands.createBlock('content', content, parentId, null, scope, null)).id
  }

  /** A template holding a TODO with a priority, a due date, a text and a number property, and a child scheduled. */
  async function meetingTemplate(): Promise<string> {
    const tpl = unwrap(await commands.createPageInSpace(null, 'Meeting', SPACE))
    const todo = await block('Prepare slides', tpl)
    unwrap(await commands.setTodoState(todo, 'TODO', false))
    unwrap(await commands.setPriority(todo, '1'))
    unwrap(await commands.setDueDate(todo, '2026-12-01'))
    unwrap(await commands.setProperty(todo, 'owner', { value_text: 'alice' }))
    unwrap(await commands.setProperty(todo, 'effort', { value_num: 3 }))
    unwrap(await commands.setProperty(todo, 'created_at', { value_text: '2020-01-01T00:00:00Z' }))
    const child = await block('Book the room', todo)
    unwrap(await commands.setScheduledDate(child, '2026-11-30'))
    return tpl
  }

  async function propertiesOf(id: string): Promise<Record<string, unknown>> {
    const rows = unwrap(await commands.getProperties(id))
    return Object.fromEntries(
      rows.map((r) => [r.key, r.value_text ?? r.value_num ?? r.value_date ?? r.value_ref]),
    )
  }

  it('copies each block with its task state, priority, dates and properties', async () => {
    const tpl = await meetingTemplate()
    const dest = unwrap(await commands.createPageInSpace(null, 'Monday', SPACE))

    const [todo, child] = await insertTemplateBlocks(tpl, dest, SPACE)

    const todoRow = unwrap(await commands.getBlock(todo as string))
    expect([todoRow.content, todoRow.todo_state, todoRow.priority, todoRow.due_date]).toEqual([
      'Prepare slides',
      'TODO',
      '1',
      '2026-12-01',
    ])
    // The app's own stamps are the copy's, not the template's.
    expect(await propertiesOf(todo as string)).toEqual({ owner: 'alice', effort: 3 })
    const childRow = unwrap(await commands.getBlock(child as string))
    expect([childRow.parent_id, childRow.scheduled_date]).toEqual([todo, '2026-11-30'])
  })

  /** The commands `invoke` was called with, reads left out. */
  function writeCommands(): string[] {
    const reads = new Set(['load_page_subtree', 'get_batch_properties'])
    return mockedInvoke.mock.calls.map(([cmd]) => cmd).filter((cmd) => !reads.has(cmd))
  }

  it.each([
    [{ slot: 0 }, ['one', 'two', 'before', 'after']],
    [{ slot: 1 }, ['before', 'one', 'two', 'after']],
    [{}, ['before', 'after', 'one', 'two']],
  ])('puts its lines, in order, at the slot it is given, or last (%j)', async (at, lines) => {
    const tpl = unwrap(await commands.createPageInSpace(null, 'Two lines', SPACE))
    const first = await block('one', tpl)
    const nested = ['a', 'b', 'c', 'd']
    for (const text of nested) await block(text, first)
    await block('two', tpl)
    const dest = unwrap(await commands.createPageInSpace(null, 'Monday', SPACE))
    await block('before', dest)
    await block('after', dest)

    const [one] = await insertTemplateBlocks(tpl, dest, SPACE, at)

    const { blocks } = unwrap(
      await commands.loadPageSubtree(dest, { kind: 'active', space_id: SPACE }),
    )
    const under = (parentId: string | undefined) =>
      blocks
        .filter((row) => row.parent_id === parentId)
        .toSorted((a, b) => (a.position ?? 0) - (b.position ?? 0))
        .map((row) => row.content)
    expect(under(dest)).toEqual(lines)
    expect(under(one)).toEqual(nested)
  })

  it('inserts a nested template with every property type in one write', async () => {
    const tpl = await meetingTemplate()
    const [todo] = unwrap(
      await commands.loadPageSubtree(tpl, { kind: 'active', space_id: SPACE }),
    ).blocks
    // Declared, so each keeps its type: with no definition a date and a ref are text.
    unwrap(await commands.createPropertyDef(SPACE, 'kickoff', 'date', null, null, null))
    unwrap(await commands.createPropertyDef(SPACE, 'related', 'ref', null, null, null))
    unwrap(await commands.setProperty(todo?.id as string, 'reviewed', { value_bool: true }))
    unwrap(await commands.setProperty(todo?.id as string, 'kickoff', { value_date: '2026-11-01' }))
    unwrap(await commands.setProperty(todo?.id as string, 'related', { value_ref: tpl }))
    const dest = unwrap(await commands.createPageInSpace(null, 'Monday', SPACE))
    mockedInvoke.mockClear()

    const [copy, child] = await insertTemplateBlocks(tpl, dest, SPACE)

    expect(writeCommands()).toEqual(['create_blocks_batch'])
    expect(unwrap(await commands.getBlock(child as string)).parent_id).toBe(copy)
    const rows = unwrap(await commands.getProperties(copy as string))
    expect(
      Object.fromEntries(
        rows.map((r) => [
          r.key,
          [r.value_text, r.value_num, r.value_date, r.value_ref, r.value_bool],
        ]),
      ),
    ).toEqual({
      owner: ['alice', null, null, null, null],
      effort: [null, 3, null, null, null],
      reviewed: [null, null, null, null, 1],
      kickoff: [null, null, '2026-11-01', null, null],
      related: [null, null, null, tpl, null],
    })
  })

  it('sends a block with no task state or dates none of those keys, and booleans as booleans', async () => {
    const tpl = unwrap(await commands.createPageInSpace(null, 'Plain', SPACE))
    await block('Just text', tpl)
    const full = await block('Everything', tpl)
    unwrap(await commands.setTodoState(full, 'TODO', false))
    unwrap(await commands.setPriority(full, '2'))
    unwrap(await commands.setDueDate(full, '2026-12-01'))
    unwrap(await commands.setScheduledDate(full, '2026-11-30'))
    unwrap(await commands.createPropertyDef(SPACE, 'kickoff', 'date', null, null, null))
    unwrap(await commands.setProperty(full, 'effort', { value_num: 3 }))
    unwrap(await commands.setProperty(full, 'kickoff', { value_date: '2026-11-01' }))
    unwrap(await commands.setProperty(full, 'done', { value_bool: false }))
    unwrap(await commands.setProperty(full, 'reviewed', { value_bool: true }))
    const dest = unwrap(await commands.createPageInSpace(null, 'Monday', SPACE))
    mockedInvoke.mockClear()

    await insertTemplateBlocks(tpl, dest, SPACE)

    const batch = mockedInvoke.mock.calls.find(([cmd]) => cmd === 'create_blocks_batch')
    const specs =
      (
        batch?.[1] as
          | {
              specs: Array<{
                content: string
                properties: Record<string, string>
                typedProperties: Record<string, Record<string, unknown>>
              }>
            }
          | undefined
      )?.specs ?? []
    const bySpec = Object.fromEntries(specs.map((s) => [s.content, s]))
    expect(bySpec['Just text']?.properties).toEqual({})
    expect(bySpec['Everything']?.properties).toEqual({
      todo_state: 'TODO',
      priority: '2',
      due_date: '2026-12-01',
      scheduled_date: '2026-11-30',
    })
    const typed = bySpec['Everything']?.typedProperties
    expect(typed?.['effort']).toEqual({
      value_num: 3,
      value_date: null,
      value_ref: null,
      value_bool: null,
    })
    expect(typed?.['kickoff']).toMatchObject({ value_date: '2026-11-01', value_bool: null })
    expect(typed?.['done']).toMatchObject({ value_bool: false })
    expect(typed?.['reviewed']).toMatchObject({ value_bool: true })
  })

  // A list goes as the copy's `value_list`; flattened into the text
  // map, or dropped, the copy would lose it or the insert be refused.
  it('sends a list value as the typed value_list', async () => {
    let sent: unknown
    stubTemplates({
      load_page_subtree: () => ({
        blocks: [makeBlockRow({ id: 'TC1', content: 'Stages', parent_id: 'TMPL', position: 0 })],
        truncated: false,
        total: 1,
      }),
      get_batch_properties: () => ({
        TC1: [makePropertyRow({ key: 'stages', value_list: ['draft', 'b, c'] })],
      }),
      create_blocks_batch: (args) => {
        sent = args['specs']
        return withOps({ blocks: [makeBlockRow({ id: 'NEW1', content: 'Stages' })] })
      },
    })

    await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST')

    expect(sent).toMatchObject([
      {
        properties: {},
        typedProperties: {
          stages: {
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
            value_list: ['draft', 'b, c'],
          },
        },
      },
    ])
  })

  it('sends no value_list for a value that is no list', async () => {
    let sent: unknown
    stubTemplates({
      load_page_subtree: () => ({
        blocks: [makeBlockRow({ id: 'TC1', content: 'Effort', parent_id: 'TMPL', position: 0 })],
        truncated: false,
        total: 1,
      }),
      get_batch_properties: () => ({
        TC1: [makePropertyRow({ key: 'effort', value_num: 3, value_list: null })],
      }),
      create_blocks_batch: (args) => {
        sent = args['specs']
        return withOps({ blocks: [makeBlockRow({ id: 'NEW1', content: 'Effort' })] })
      },
    })

    await insertTemplateBlocks('TMPL', 'PARENT', 'SPACE_TEST')

    expect((sent as Array<{ typedProperties: unknown }>)[0]?.typedProperties).toStrictEqual({
      effort: { value_num: 3, value_date: null, value_ref: null, value_bool: null },
    })
  })

  it('rejects a failed insert and leaves nothing of it behind', async () => {
    const tpl = await meetingTemplate()
    const dest = unwrap(await commands.createPageInSpace(null, 'Monday', SPACE))
    const failure = new Error('insert refused')
    // The backend refuses the batch that holds the nested block, as it would
    // a value that block cannot hold.
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      const specs = (args as { specs?: Array<{ content: string }> } | undefined)?.specs ?? []
      if (cmd === 'create_blocks_batch' && specs.some((s) => s.content === 'Book the room')) {
        throw failure
      }
      return dispatch(cmd, args)
    })
    const onOpRefs = vi.fn()
    const onCursorBlock = vi.fn()

    await expect(insertTemplateBlocks(tpl, dest, SPACE, { onOpRefs, onCursorBlock })).rejects.toBe(
      failure,
    )

    const children = unwrap(
      await commands.loadPageSubtree(dest, { kind: 'active', space_id: SPACE }),
    )
    expect(children.blocks).toEqual([])
    expect(onOpRefs).not.toHaveBeenCalled()
    expect(onCursorBlock).not.toHaveBeenCalled()
  })

  it('reports the refs of every write, so one undo takes the whole insert back', async () => {
    const tpl = await meetingTemplate()
    const dest = unwrap(await commands.createPageInSpace(null, 'Monday', SPACE))
    const onOpRefs = vi.fn()

    const ids = await insertTemplateBlocks(tpl, dest, SPACE, { onOpRefs })

    expect(onOpRefs).toHaveBeenCalledTimes(1)
    unwrap(await commands.undoOps(onOpRefs.mock.calls[0]?.[0]))
    const children = unwrap(
      await commands.loadPageSubtree(dest, { kind: 'active', space_id: SPACE }),
    )
    expect(ids).toHaveLength(2)
    expect(children.blocks).toEqual([])
  })
})

describe('loadJournalTemplatePreview', () => {
  const template = makeBlockRow({ id: 'TMPL', block_type: 'page', content: 'Daily' })

  it("lists the template's blocks in order and depth, expanded for the day", async () => {
    stubTemplates({
      query_by_property: () => propertyPage([template]),
      load_page_subtree: () => ({
        blocks: [
          makeBlockRow({ id: 'B', content: 'Second', parent_id: 'TMPL', position: 2 }),
          makeBlockRow({
            id: 'A',
            content: 'Notes for {{title}} / <% page title %>',
            parent_id: 'TMPL',
            position: 1,
          }),
          makeBlockRow({ id: 'REC', content: '<% recording %>', parent_id: 'A', position: 1 }),
          makeBlockRow({ id: 'A1', content: 'Child{{cursor}}', parent_id: 'REC', position: 1 }),
          makeBlockRow({ id: 'E', content: null, parent_id: 'TMPL', position: 3 }),
        ],
        truncated: false,
        total: 5,
      }),
    })

    // A day other than today: the title is the day, not the clock.
    expect(await loadJournalTemplatePreview('SPACE_TEST', '2001-02-03')).toEqual([
      { id: 'A', content: 'Notes for 2001-02-03 / 2001-02-03', depth: 0, caret: false },
      // The recording placeholder gives its place to its children, as the copy does.
      { id: 'A1', content: 'Child', depth: 1, caret: true },
      { id: 'B', content: 'Second', depth: 0, caret: false },
      { id: 'E', content: '', depth: 0, caret: false },
    ])
  })

  it('is null when the space has no journal template, or an empty one', async () => {
    stubTemplates({ query_by_property: () => propertyPage([]) })
    expect(await loadJournalTemplatePreview('SPACE_TEST', '2026-12-12')).toBeNull()

    stubTemplates({
      query_by_property: () => propertyPage([template]),
      load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
    })
    expect(await loadJournalTemplatePreview('SPACE_TEST', '2026-12-12')).toBeNull()
  })

  it('rejects when the template cannot be read', async () => {
    stubTemplates({
      query_by_property: () => propertyPage([template]),
      load_page_subtree: () => Promise.reject(new Error('boom')),
    })
    await expect(loadJournalTemplatePreview('SPACE_TEST', '2026-12-12')).rejects.toThrow('boom')
  })
})
