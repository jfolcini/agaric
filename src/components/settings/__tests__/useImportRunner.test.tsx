/**
 * Tests for `useImportRunner` — the shared import-runner state machine.
 *
 * Drives a run (success + failure), a mid-loop cancel, and streamed per-block
 * progress, asserting the progress/failure/summary state and the returned
 * outcome. IPC (`importMarkdown`) is mocked with `vi.mocked`.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makePageHeading } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import {
  __resetImportRunnerForTests,
  announceRun,
  viewImported,
  importAlone,
  runImport,
  type RunOptions,
  type RunOutcome,
  cancelImport,
  updateImportRun,
  useHasImported,
  useImportRunner,
} from '@/components/settings/useImportRunner'
import { invalidateDerivedCaches } from '@/hooks/derived-caches'
import type { TagCacheRow } from '@/lib/bindings'
import { hasPreference, PREFERENCES, readPreference } from '@/lib/preferences'
import type { ImportUnit } from '@/lib/vault-import'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'

const mockImportMarkdown = vi.fn()
vi.mock('@/lib/ipc-helpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ipc-helpers')>()
  return { ...actual, importMarkdown: (...args: unknown[]) => mockImportMarkdown(...args) }
})

// Post-import navigation resolves the title through `commands.resolvePageTitle`;
// nothing matches here. A folder import ends with `commands.linkImportAnchors`.
const mockLinkImportAnchors = vi.fn()
const mockResolvePageTitle = vi.fn(async (title: string): Promise<unknown> => ({
  status: 'ok',
  data: { title, page_id: null },
}))
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      resolvePageTitle: (title: string) => mockResolvePageTitle(title),
      linkImportAnchors: (...args: unknown[]) => mockLinkImportAnchors(...args),
    },
  }
})

const mockLoggerError = vi.fn()
const mockLoggerWarn = vi.fn()
vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: (...a: unknown[]) => mockLoggerWarn(...a),
    error: (...a: unknown[]) => mockLoggerError(...a),
  },
}))

// A spy that still drops the caches; which caches is `derived-caches.test.ts`.
vi.mock('@/hooks/derived-caches', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/derived-caches')>()
  return { invalidateDerivedCaches: vi.fn(actual.invalidateDerivedCaches) }
})

/** A minimal unit whose content/path/bytes derive from its name. */
function unit(name: string): ImportUnit {
  return {
    name,
    bytes: name.length,
    load: async () => ({
      content: `c-${name}`,
      path: name,
      dialect: 'Markdown',
      vaultFiles: null,
      vaultNotes: null,
    }),
  }
}

/** Run `opts` as the app's one import, as every importer does. */
const run = (opts: RunOptions) => importAlone('files', 'SPACE', () => runImport(opts))

beforeEach(() => {
  __resetImportRunnerForTests()
  vi.clearAllMocks()
  mockImportMarkdown.mockReset()
  mockLinkImportAnchors.mockReset()
  useSpaceStore.setState({ currentSpaceId: 'SPACE' })
  useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })
  // A run that imported a page refills the resolve store: the space's pages and tags.
  stubInvoke(vi.mocked(invoke), {
    list_all_pages_in_space: () => [
      makePageHeading({ id: 'PAGE_LINKED', content: 'Made by a link' }),
    ],
    list_all_tags_in_space: () => [
      { tag_id: 'TAG_IMPORTED', name: 'imported-tag', usage_count: 1, updated_at: '2025-01-01' },
    ],
    batch_resolve: () => [],
    get_batch_properties: () => ({}),
  })
})

describe('useImportRunner', () => {
  it('runs a mixed success/failure batch and constructs the summary + outcome', async () => {
    useUndoStore.setState({ passedOver: false })
    mockImportMarkdown
      .mockResolvedValueOnce({
        page_title: 'ok',
        blocks_created: 3,
        properties_set: 2,
        page_id: 'PAGE',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: ['w1'],
      })
      .mockRejectedValueOnce({ kind: 'validation', message: 'bad' })

    const { result } = renderHook(() => useImportRunner())

    let outcome: RunOutcome | null | undefined
    await act(async () => {
      outcome = await run({
        activeSpaceId: 'SPACE',
        units: [unit('ok.md'), unit('bad.md')],
        loggerFailLabel: 'file import failed',
      })
    })

    // Outcome aggregate.
    expect(outcome).toEqual({
      totalBlocks: 3,
      // These units carry no folder path, so none is a folder note.
      imported: [],
      pagesUpdated: 0,
      upToDate: false,
      nothing: false,
      succeededFiles: 1,
      failedFiles: [{ name: 'bad.md', reason: 'bad' }],
      cancelled: false,
      stopped: null,
      view: { title: 'ok' },
    })

    // IPC shape: (content, path, spaceId, dialect, onProgress fn, vaultFiles, vaultNotes,
    // runPages).
    expect(mockImportMarkdown).toHaveBeenNthCalledWith(
      1,
      'c-ok.md',
      'ok.md',
      'SPACE',
      'Markdown',
      expect.any(Function),
      null,
      null,
      [],
    )

    // The per-unit failure is logged at ERROR with a name-distinct message.
    expect(mockLoggerError).toHaveBeenCalledWith(
      'DataSettingsTab',
      'file import failed: bad.md',
      { fileName: 'bad.md' },
      expect.anything(),
    )

    // Summary state.
    expect(result.current.source).toBeNull()
    expect(result.current.currentFileIndex).toBeNull()
    expect(result.current.importResult).toMatchObject({
      pageTitle: null,
      importedCount: 1,
      cancelled: false,
      blocksCreated: 3,
      propertiesSet: 2,
      warnings: ['ok.md: w1'],
      failures: [{ name: 'bad.md', reason: 'bad' }],
      view: { title: 'ok' },
    })
    expect(useUndoStore.getState().passedOver).toBe(true)
  })

  it('declares the date keys a space has no definition for, once, and tells what a unit read otherwise', async () => {
    const imported = {
      page_title: 'P',
      blocks_created: 1,
      properties_set: 1,
      page_id: 'PAGE',
      collapsed: [],
      anchors: [],
      deferred: [],
      warnings: ['from the backend'],
    }
    mockImportMarkdown.mockResolvedValue(imported)
    const created: unknown[] = []
    stubInvoke(vi.mocked(invoke), {
      list_property_defs: () => ({
        items: [
          { key: 'due_date', value_type: 'date', options: null, created_at: '', builtin: true },
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      create_property_def: (args: unknown) => {
        // Before the note that holds the values: they land as dates.
        created.push([args, mockImportMarkdown.mock.calls.length])
        throw new Error('in use')
      },
      list_all_pages_in_space: () => [],
      list_all_tags_in_space: () => [],
      batch_resolve: () => [],
      get_batch_properties: () => ({}),
    })
    const dated = (name: string): ImportUnit => ({
      ...unit(name),
      load: async () => ({
        ...(await unit(name).load()),
        typedKeys: [
          { key: 'due-date', type: 'date' },
          { key: 'met-on', type: 'date' },
        ],
        warnings: [`${name} read otherwise`],
      }),
    })
    const { result } = renderHook(() => useImportRunner())

    await act(async () => {
      await run({
        activeSpaceId: 'SPACE',
        units: [dated('a.md'), dated('b.md')],
        loggerFailLabel: 'file import failed',
      })
    })

    expect(created).toEqual([
      [
        expect.objectContaining({
          spaceId: 'SPACE',
          key: 'met-on',
          valueType: 'date',
          multiple: null,
        }),
        0,
      ],
    ])
    // A refused declaration costs the key its type, never the note.
    expect(result.current.importResult).toMatchObject({
      importedCount: 2,
      warnings: [
        'a.md read otherwise',
        'a.md: from the backend',
        'b.md read otherwise',
        'b.md: from the backend',
      ],
    })
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      'DataSettingsTab',
      'an imported property was not declared',
      { key: 'met-on' },
      expect.anything(),
    )
  })

  it('declares a key of page references as one that takes several', async () => {
    const created: unknown[] = []
    stubInvoke(vi.mocked(invoke), {
      list_property_defs: () => ({
        items: [],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      create_property_def: (args: unknown) => {
        created.push(args)
        throw new Error('in use')
      },
    })
    mockImportMarkdown.mockRejectedValue(new Error('not reached for its result'))
    const owned: ImportUnit = {
      ...unit('a.md'),
      load: async () => ({
        ...(await unit('a.md').load()),
        typedKeys: [{ key: 'owner', type: 'ref' }],
      }),
    }

    await run({ activeSpaceId: 'SPACE', units: [owned], loggerFailLabel: 'file import failed' })

    expect(created).toEqual([
      expect.objectContaining({ key: 'owner', valueType: 'ref', multiple: true }),
    ])
  })

  it('seeds initial warnings/failures and titles a run of one unit by its page', async () => {
    mockImportMarkdown.mockResolvedValueOnce({
      page_title: 'Note',
      blocks_created: 5,
      properties_set: 0,
      page_id: 'PAGE',
      collapsed: [],
      anchors: [],
      deferred: [],
      warnings: [],
    })

    const { result } = renderHook(() => useImportRunner())
    let outcome: RunOutcome | null | undefined
    await act(async () => {
      outcome = await run({
        activeSpaceId: 'SPACE',
        units: [unit('Note.md')],
        loggerFailLabel: 'enex note failed',
        initialWarnings: ['skipped 1 encrypted item'],
        initialFailures: [{ name: 'broken.enex', reason: 'not valid' }],
      })
    })

    // Seeded parse failure is carried into the combined outcome.
    expect(outcome?.failedFiles).toEqual([{ name: 'broken.enex', reason: 'not valid' }])
    expect(result.current.importResult).toMatchObject({
      // Single unit ⇒ pageTitle is the imported title (not the placeholder).
      pageTitle: 'Note',
      importedCount: 1,
      cancelled: false,
      blocksCreated: 5,
      warnings: ['skipped 1 encrypted item'],
      failures: [{ name: 'broken.enex', reason: 'not valid' }],
    })
  })

  it.each([
    { propertiesSet: 1, nothing: false, view: { title: 'Note' } },
    { propertiesSet: 0, nothing: true, view: null },
  ])('offers a page of no blocks to view when it was given properties: %o', async (note) => {
    mockImportMarkdown.mockResolvedValueOnce({
      page_title: 'Note',
      blocks_created: 0,
      properties_set: note.propertiesSet,
      page_id: 'PAGE',
      collapsed: [],
      anchors: [],
      deferred: [],
      warnings: [],
    })
    const outcome = await run({
      activeSpaceId: 'SPACE',
      units: [unit('Note.md')],
      loggerFailLabel: 'file import failed',
    })
    expect(outcome).toMatchObject({ nothing: note.nothing, view: note.view })
  })

  it("reads the space's tags again when a scan begun before the import is still under way", async () => {
    let scanned: (tags: TagCacheRow[]) => void = () => {}
    const imported: TagCacheRow[] = [
      { tag_id: 'TAG_IMPORTED', name: 'imported-tag', usage_count: 1, updated_at: '2025-01-01' },
    ]
    const listTags = vi.fn((): TagCacheRow[] | Promise<TagCacheRow[]> => imported)
    listTags.mockReturnValueOnce(
      new Promise((resolve) => {
        scanned = resolve
      }),
    )
    stubInvoke(vi.mocked(invoke), {
      list_all_pages_in_space: () => [],
      list_all_tags_in_space: () => listTags(),
      batch_resolve: () => [],
      get_batch_properties: () => ({}),
    })
    void useResolveStore.getState().preload('SPACE')
    mockImportMarkdown.mockResolvedValueOnce({
      page_title: 'P',
      blocks_created: 1,
      properties_set: 0,
      page_id: 'PAGE',
      collapsed: [],
      anchors: [],
      deferred: [],
      warnings: [],
    })
    await run({
      activeSpaceId: 'SPACE',
      units: [unit('P.md')],
      loggerFailLabel: 'file import failed',
    })
    scanned([])
    await waitFor(() =>
      expect(useResolveStore.getState().resolveTitle('TAG_IMPORTED')).toBe('imported-tag'),
    )
  })

  it('is read no more once its reader unmounts', async () => {
    const select = vi.fn(() => null)
    renderHook(() => useImportRunner(select)).unmount()
    select.mockClear()
    updateImportRun({ totalFiles: 1 })
    expect(select).not.toHaveBeenCalled()
  })

  it('has something to ask only once an import has begun', async () => {
    const { result } = renderHook(() => useHasImported())
    expect(result.current).toBe(false)
    await act(async () => {
      await importAlone('files', 'SPACE', async () => {})
    })
    expect(result.current).toBe(true)
  })

  it('says nothing of a run that never began', () => {
    expect(() => announceRun(null, { spaceId: 'SPACE', notes: false })).not.toThrow()
  })

  it('opens no page when none holds the imported title any more, and logs a failed lookup', async () => {
    const navigateToPage = vi.fn()
    useTabsStore.setState({ navigateToPage })
    await viewImported({ title: 'Renamed' }, 'SPACE')
    expect(navigateToPage).not.toHaveBeenCalled()
    expect(mockLoggerError).not.toHaveBeenCalled()

    mockResolvePageTitle.mockResolvedValueOnce({
      status: 'error',
      error: { kind: 'database', message: 'locked' },
    })
    await viewImported({ title: 'Plan' }, 'SPACE')
    expect(navigateToPage).not.toHaveBeenCalled()
    expect(mockLoggerError).toHaveBeenCalledExactlyOnceWith(
      'DataSettingsTab',
      'navigate to imported page failed: Plan',
      undefined,
      expect.anything(),
    )
  })

  // An imported page, journal day, `[[link]]` or
  // `key:: value` must show in a view already open.
  it.each([
    ['drops every derived cache after a run that imported a page', true, 1],
    ['leaves the derived caches alone when every unit failed', false, 0],
  ])('%s', async (_label, succeeds, expectedCalls) => {
    if (succeeds) {
      mockImportMarkdown.mockResolvedValueOnce({
        page_title: '2026-06-15',
        blocks_created: 1,
        properties_set: 0,
        page_id: 'PAGE',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: [],
      })
    } else {
      mockImportMarkdown.mockRejectedValueOnce({ kind: 'validation', message: 'bad' })
    }

    await act(async () => {
      await run({
        activeSpaceId: 'SPACE',
        units: [unit('2026-06-15.md')],
        loggerFailLabel: 'file import failed',
      })
    })

    expect(vi.mocked(invalidateDerivedCaches)).toHaveBeenCalledTimes(expectedCalls)
  })

  // A `#tag` chip names its tag only through the resolve store
  // (`use-block-resolve.ts`), so an imported tag read as a raw ULID until the
  // store was refilled.
  it('refills the resolve store after a run that imported a page, naming its tags and the pages links made', async () => {
    mockImportMarkdown.mockResolvedValueOnce({
      page_title: 'Tagged',
      blocks_created: 1,
      properties_set: 0,
      page_id: 'PAGE',
      collapsed: [],
      anchors: [],
      deferred: [],
      warnings: [],
    })

    await act(async () => {
      await run({
        activeSpaceId: 'SPACE',
        units: [unit('Tagged.md')],
        loggerFailLabel: 'file import failed',
      })
    })

    await waitFor(() => {
      expect(useResolveStore.getState().resolveTitle('TAG_IMPORTED')).toBe('imported-tag')
    })
    expect(useResolveStore.getState().resolveTitle('PAGE_LINKED')).toBe('Made by a link')
  })

  it("folds the blocks a Logseq page folded in that page's collapse layout", async () => {
    mockImportMarkdown
      .mockResolvedValueOnce({
        page_title: 'Atlas',
        blocks_created: 3,
        properties_set: 0,
        page_id: 'PAGE_ATLAS',
        collapsed: ['BLOCK_1', 'BLOCK_3'],
        anchors: [],
        deferred: [],
        warnings: [],
      })
      .mockResolvedValueOnce({
        page_title: 'Plain',
        blocks_created: 1,
        properties_set: 0,
        page_id: 'PAGE_PLAIN',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: [],
      })

    await act(async () => {
      await run({
        activeSpaceId: 'SPACE',
        units: [unit('Atlas.md'), unit('Plain.md')],
        loggerFailLabel: 'file import failed',
      })
    })

    expect(readPreference(PREFERENCES.blockCollapse, 'PAGE_ATLAS')).toEqual(['BLOCK_1', 'BLOCK_3'])
    expect(hasPreference(PREFERENCES.blockCollapse, 'PAGE_PLAIN')).toBe(false)
  })

  it('cancels between units: the in-flight unit completes, the next never starts, and what imported is linked', async () => {
    const { result } = renderHook(() => useImportRunner())
    const anchor = { page_id: 'PAGE', anchor: 'mine', block_id: 'BLOCK_A' }
    mockLinkImportAnchors.mockResolvedValueOnce({ status: 'ok', data: [] })

    // First unit sets the abort flag while in flight, then resolves.
    mockImportMarkdown
      .mockImplementationOnce(async () => {
        cancelImport()
        return {
          page_title: 'a',
          blocks_created: 1,
          properties_set: 0,
          page_id: 'PAGE',
          collapsed: [],
          anchors: [anchor],
          deferred: ['BLOCK_A2'],
          warnings: [],
        }
      })
      .mockImplementationOnce(() => {
        throw new Error('second unit should not start after cancel')
      })

    let outcome: RunOutcome | null | undefined
    await act(async () => {
      outcome = await run({
        activeSpaceId: 'SPACE',
        units: [unit('a.md'), unit('b.md')],
        loggerFailLabel: 'file import failed',
      })
    })

    expect(outcome?.cancelled).toBe(true)
    expect(outcome?.succeededFiles).toBe(1)
    expect(outcome?.totalBlocks).toBe(1)
    // Only the first unit ran; the second was never started.
    expect(mockImportMarkdown).toHaveBeenCalledTimes(1)
    // Its references into notes that never import are linked or dropped, not
    // left as the placeholders the import wrote.
    expect(mockLinkImportAnchors).toHaveBeenCalledWith('SPACE', [anchor], ['BLOCK_A2'])
    expect(result.current.source).toBeNull()
    expect(result.current.importResult).toMatchObject({
      importedCount: 1,
      cancelled: true,
    })
  })

  // A whole-vault restore runs each space's units in one run.
  describe('several spaces in one run', () => {
    const imported = (spaceId: string, deferred: string[]) => ({
      page_title: spaceId,
      blocks_created: 2,
      properties_set: 0,
      page_id: `PAGE_${spaceId}`,
      collapsed: [],
      anchors: [],
      deferred,
      warnings: [`w-${spaceId}`],
    })

    it('imports each group into its space, links each space apart, and sums one result', async () => {
      mockImportMarkdown.mockImplementation(async (_c: string, _p: string, spaceId: string) =>
        imported(spaceId, [`D_${spaceId}`]),
      )
      mockLinkImportAnchors.mockResolvedValue({ status: 'ok', data: [] })
      const { result } = renderHook(() => useImportRunner())

      let outcome: RunOutcome | null | undefined
      await act(async () => {
        outcome = await run({
          groups: [
            { spaceId: 'S1', units: [unit('a.md')], finalWarnings: () => ['skipped-S1'] },
            {
              spaceId: 'S2',
              units: [unit('b.md')],
              initialWarnings: ['seed-S2'],
              finalWarnings: () => ['skipped-S2'],
            },
          ],
          loggerFailLabel: 'file import failed',
        })
      })

      expect(mockImportMarkdown.mock.calls.map((call) => [call[1], call[2]])).toEqual([
        ['a.md', 'S1'],
        ['b.md', 'S2'],
      ])
      expect(mockLinkImportAnchors.mock.calls).toEqual([
        ['S1', [], ['D_S1']],
        ['S2', [], ['D_S2']],
      ])
      expect(outcome).toMatchObject({ succeededFiles: 2, totalBlocks: 4, view: null })
      expect(result.current.importResult).toMatchObject({
        pageTitle: null,
        importedCount: 2,
        blocksCreated: 4,
        warnings: ['skipped-S1', 'skipped-S2', 'seed-S2', 'a.md: w-S1', 'b.md: w-S2'],
        view: null,
      })
    })

    it('cancels between spaces: no unit of a later space starts', async () => {
      mockImportMarkdown.mockImplementationOnce(async () => {
        cancelImport()
        return imported('S1', [])
      })

      let outcome: RunOutcome | null | undefined
      await act(async () => {
        outcome = await run({
          groups: [
            { spaceId: 'S1', units: [unit('a.md')] },
            { spaceId: 'S2', units: [unit('b.md')] },
          ],
          loggerFailLabel: 'file import failed',
        })
      })

      expect(outcome).toMatchObject({ cancelled: true, succeededFiles: 1 })
      expect(mockImportMarkdown).toHaveBeenCalledTimes(1)
    })
  })

  it("links a folder's notes into one another once its last note is imported", async () => {
    const anchorA = { page_id: 'PAGE_A', anchor: 'mine', block_id: 'BLOCK_A' }
    const anchorB = { page_id: 'PAGE_B', anchor: 'step', block_id: 'BLOCK_B' }
    mockImportMarkdown
      .mockResolvedValueOnce({
        page_title: 'A',
        blocks_created: 2,
        properties_set: 0,
        page_id: 'PAGE_A',
        collapsed: [],
        anchors: [anchorA],
        deferred: ['BLOCK_A2'],
        warnings: ['wa'],
      })
      .mockResolvedValueOnce({
        page_title: 'B',
        blocks_created: 1,
        properties_set: 0,
        page_id: 'PAGE_B',
        collapsed: [],
        anchors: [anchorB],
        deferred: [],
        warnings: [],
      })
    mockLinkImportAnchors.mockResolvedValueOnce({ status: 'ok', data: ['1 anchor dropped'] })

    const { result } = renderHook(() => useImportRunner())
    await act(async () => {
      await run({
        activeSpaceId: 'SPACE',
        units: [unit('A.md'), unit('B.md')],
        loggerFailLabel: 'file import failed',
      })
    })

    expect(mockLinkImportAnchors).toHaveBeenCalledTimes(1)
    expect(mockLinkImportAnchors).toHaveBeenCalledWith('SPACE', [anchorA, anchorB], ['BLOCK_A2'])
    expect(result.current.importResult?.warnings).toEqual(['A.md: wa', '1 anchor dropped'])
  })

  it('leaves the links out when no note deferred one, and reports a failed linking', async () => {
    const imported = (deferred: string[]) => ({
      page_title: 'A',
      blocks_created: 1,
      properties_set: 0,
      page_id: 'PAGE_A',
      collapsed: [],
      anchors: [],
      deferred,
      warnings: [],
    })
    mockImportMarkdown.mockResolvedValueOnce(imported([]))
    const { result } = renderHook(() => useImportRunner())
    const runOnce = async () => {
      await act(async () => {
        await run({
          activeSpaceId: 'SPACE',
          units: [unit('A.md')],
          loggerFailLabel: 'file import failed',
        })
      })
    }
    await runOnce()
    expect(mockLinkImportAnchors).not.toHaveBeenCalled()

    mockImportMarkdown.mockResolvedValueOnce(imported(['BLOCK_A2']))
    mockLinkImportAnchors.mockResolvedValueOnce({
      status: 'error',
      error: { kind: 'database', message: 'locked' },
    })
    await runOnce()
    expect(mockLinkImportAnchors).toHaveBeenCalledTimes(1)
    expect(mockLoggerError).toHaveBeenCalledWith(
      'DataSettingsTab',
      'linking the imported notes failed',
      undefined,
      expect.anything(),
    )
    expect(result.current.importResult).toMatchObject({
      importedCount: 1,
      failures: [],
      warnings: ['The links between the imported notes could not be completed: locked'],
    })
  })

  it('reflects streamed per-block progress while a unit is in flight', async () => {
    let resolveImport: (r: unknown) => void = () => {}
    let report: (update: Record<string, unknown>) => void = () => {}
    mockImportMarkdown.mockImplementationOnce(
      (
        _content: string,
        _path: string,
        _spaceId: string,
        _dialect: string,
        onProgress?: (update: Record<string, unknown>) => void,
      ) => {
        report = (update) => onProgress?.(update)
        return new Promise((resolve) => {
          resolveImport = resolve
        })
      },
    )

    const { result } = renderHook(() => useImportRunner())
    let runPromise: Promise<unknown> | undefined
    await act(async () => {
      runPromise = run({
        activeSpaceId: 'SPACE',
        units: [unit('big.md')],
        loggerFailLabel: 'file import failed',
      })
      // Let the unit's async load resolve, then park on the pending promise.
      await new Promise((r) => setTimeout(r, 0))
    })

    // Mid-flight: the streamed progress drives the block counters.
    expect(result.current.currentFileIndex).toBe(1)
    expect(result.current.source).toBe('files')
    const blocks = (update: Record<string, unknown>) => {
      act(() => report(update))
      return [result.current.currentFileBlocksDone, result.current.currentFileBlocksTotal]
    }
    expect(blocks({ kind: 'started', blocks_total: 3 })).toEqual([0, 3])
    expect(blocks({ kind: 'progress', blocks_done: 2, blocks_total: 3 })).toEqual([2, 3])
    expect(blocks({ kind: 'complete', blocks_created: 3 })).toEqual([3, 3])

    await act(async () => {
      resolveImport({
        page_title: 'big',
        blocks_created: 3,
        properties_set: 0,
        page_id: 'PAGE',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: [],
      })
      await runPromise
    })

    // After completion the progress UI clears.
    expect(result.current.currentFileIndex).toBeNull()
    expect(result.current.source).toBeNull()
    expect(result.current.importResult).toMatchObject({
      blocksCreated: 3,
      importedCount: 1,
      cancelled: false,
    })
  })
})
