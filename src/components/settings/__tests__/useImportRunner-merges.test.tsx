/**
 * Tests for `useImportRunner`'s merges: before a run that
 * may merge files into existing pages it asks which pages, through
 * `list_import_merges`, and waits on the user; each file that can merge then
 * carries the pages the run wrote so far, and a merge is its page's undo step.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { stubInvoke } from '@/__tests__/helpers/invoke'
import {
  __resetImportRunnerForTests,
  announceRun,
  importAlone,
  runImport,
  type RunOptions,
  type RunOutcome,
  useImportRunner,
} from '@/components/settings/useImportRunner'
import type { ImportResult } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import type { ImportUnit } from '@/lib/vault-import'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

const mockImportMarkdown = vi.fn()
vi.mock('@/lib/ipc-helpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ipc-helpers')>()
  return { ...actual, importMarkdown: (...args: unknown[]) => mockImportMarkdown(...args) }
})

const mockLoggerError = vi.fn()
vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: (...a: unknown[]) => mockLoggerError(...a),
  },
}))

/** A Markdown unit that may merge, as a single-file pick makes one. */
function unit(name: string, merges = true): ImportUnit {
  return {
    name,
    bytes: 1,
    ...(merges ? { merges: name } : {}),
    load: async () => ({
      content: `c-${name}`,
      path: name,
      dialect: 'Markdown',
      vaultFiles: null,
      vaultNotes: null,
    }),
  }
}

function imported(pageId: string, merged: ImportResult['merged']): ImportResult {
  return {
    page_title: pageId,
    page_id: pageId,
    blocks_created: 0,
    properties_set: 0,
    collapsed: [],
    warnings: [],
    anchors: [],
    deferred: [],
    merged,
  }
}

const listImportMerges = vi.fn()

/** Run `opts` as the app's one import, as every importer does. */
const run = (opts: RunOptions) => importAlone('import', 'SPACE', () => runImport(opts))

beforeEach(() => {
  __resetImportRunnerForTests()
  vi.clearAllMocks()
  mockImportMarkdown.mockReset()
  listImportMerges.mockReset()
  useSpaceStore.setState({ currentSpaceId: 'SPACE' })
  useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })
  useUndoStore.setState({ pages: new Map() })
  stubInvoke(vi.mocked(invoke), {
    list_import_merges: (args) => listImportMerges(args),
    list_all_tags_in_space: () => [],
    batch_resolve: () => [],
  })
})

describe('useImportRunner merges', () => {
  it('asks about the pages it updates, then imports with the run so far and keeps the undo step', async () => {
    listImportMerges.mockReturnValue([{ page_id: 'PLAN', title: 'Plan' }])
    const ops = [{ device_id: 'D', seq: 7 }]
    mockImportMarkdown
      .mockResolvedValueOnce(imported('PLAN', ops))
      .mockResolvedValueOnce(imported('NEW', null))
      .mockResolvedValueOnce(imported('NOTE', null))
    const { result } = renderHook(() => useImportRunner())

    let running: Promise<unknown> | undefined
    act(() => {
      running = run({
        activeSpaceId: 'SPACE',
        units: [unit('Plan.md'), unit('New.md'), unit('note.md', false)],
        notes: false,
        loggerFailLabel: 'file import failed',
      })
    })
    await waitFor(() => expect(result.current.mergeQuestion).not.toBeNull())
    expect(listImportMerges).toHaveBeenCalledExactlyOnceWith({
      spaceId: 'SPACE',
      filenames: ['Plan.md', 'New.md'],
    })
    expect(result.current.mergeQuestion?.pages).toEqual([{ page_id: 'PLAN', title: 'Plan' }])
    expect(mockImportMarkdown).not.toHaveBeenCalled()

    let outcome: unknown
    await act(async () => {
      result.current.mergeQuestion?.answer(true)
      outcome = await running
    })

    expect(result.current.mergeQuestion).toBeNull()
    expect(mockImportMarkdown.mock.calls.map((call) => call[7])).toEqual([[], ['PLAN'], []])
    expect(outcome).toMatchObject({ pagesUpdated: 1, totalBlocks: 0, navTitle: 'NOTE' })
    expect(result.current.importResult).toMatchObject({ pagesUpdated: 1, cancelled: false })
    expect(useUndoStore.getState().pages.get('PLAN')?.undoStack[0]?.refs).toEqual(ops)
  })

  it('imports nothing when the user declines', async () => {
    listImportMerges.mockReturnValue([{ page_id: 'PLAN', title: 'Plan' }])
    const { result } = renderHook(() => useImportRunner())

    let running: Promise<unknown> | undefined
    act(() => {
      running = run({
        activeSpaceId: 'SPACE',
        units: [unit('Plan.md')],
        notes: false,
        loggerFailLabel: 'file import failed',
      })
    })
    await waitFor(() => expect(result.current.mergeQuestion).not.toBeNull())
    let outcome: unknown
    await act(async () => {
      result.current.mergeQuestion?.answer(false)
      outcome = await running
    })

    expect(mockImportMarkdown).not.toHaveBeenCalled()
    expect(outcome).toMatchObject({ cancelled: true, succeededFiles: 0 })
    expect(result.current.source).toBeNull()
  })

  it('asks nothing when no page would be updated, or no unit merges', async () => {
    listImportMerges.mockReturnValue([])
    mockImportMarkdown.mockResolvedValue(imported('NEW', null))

    await act(async () => {
      await run({
        activeSpaceId: 'SPACE',
        units: [unit('New.md')],
        notes: false,
        loggerFailLabel: 'file import failed',
      })
      await run({
        activeSpaceId: 'SPACE',
        units: [unit('folder.md', false)],
        notes: false,
        loggerFailLabel: 'file import failed',
      })
    })

    expect(listImportMerges).toHaveBeenCalledOnce()
    expect(mockImportMarkdown).toHaveBeenCalledTimes(2)
  })

  it.each([
    {
      name: 'new blocks beside a page already up to date',
      results: [{ ...imported('NEW', null), blocks_created: 2 }, imported('SAME', [])],
      navTitle: 'SAME',
      upToDate: false,
      said: [
        'success',
        t('data.importedMessage', { blocks: t('data.importedBlocks', { count: 2 }), count: 2 }),
      ],
    },
    {
      name: 'an update beside a page already up to date',
      results: [imported('PLAN', [{ device_id: 'D', seq: 7 }]), imported('SAME', [])],
      navTitle: 'SAME',
      upToDate: false,
      said: [
        'success',
        t('data.importedMessage', { blocks: t('data.importedBlocks', { count: 0 }), count: 2 }),
      ],
    },
    {
      name: 'nothing but a page already up to date',
      results: [imported('SAME', [])],
      navTitle: 'SAME',
      upToDate: true,
      said: ['success', t('data.importUpToDate')],
    },
    {
      name: 'an empty file',
      results: [imported('EMPTY', null)],
      navTitle: null,
      upToDate: false,
      said: ['error', t('data.importNoContent')],
    },
  ])('says how a run ended: $name', async ({ results, navTitle, upToDate, said }) => {
    listImportMerges.mockReturnValue([])
    for (const result of results) mockImportMarkdown.mockResolvedValueOnce(result)
    const outcome = await run({
      activeSpaceId: 'SPACE',
      units: results.map((_, i) => unit(`${i}.md`)),
      notes: false,
      loggerFailLabel: 'file import failed',
    })
    expect(outcome).toMatchObject({ navTitle, upToDate })
    announceRun(outcome, { spaceId: 'SPACE', notes: false })
    const toasts = (['success', 'error'] as const).flatMap((kind) =>
      vi.mocked(toast[kind]).mock.calls.map(([message]) => [kind, message]),
    )
    expect(toasts).toEqual([said])
  })

  it('warns by the files its notes attached, of which a note without any adds none', async () => {
    listImportMerges.mockReturnValue([])
    mockImportMarkdown.mockResolvedValue(imported('NEW', null))
    const finalWarnings = vi.fn(() => ['unlinked: b.png'])
    const plain = unit('plain.md')
    const outcome = await run({
      groups: [
        {
          spaceId: 'SPACE',
          units: [
            plain,
            {
              ...plain,
              load: async () => ({
                ...(await plain.load()),
                vaultFiles: [{ path: 'a.png', bytes: '' }],
              }),
            },
          ],
          finalWarnings,
        },
      ],
      notes: false,
      loggerFailLabel: 'file import failed',
    })
    expect(outcome).not.toBeNull()
    expect(finalWarnings).toHaveBeenCalledExactlyOnceWith(new Set(['a.png']))
  })

  it('asks by the title read from a file whose name is not its title', async () => {
    listImportMerges.mockReturnValue([])
    mockImportMarkdown.mockResolvedValue(imported('NEW', null))
    await run({
      activeSpaceId: 'SPACE',
      units: [{ ...unit('a.org'), merges: async () => 'Weekly plan' }],
      notes: false,
      loggerFailLabel: 'file import failed',
    })
    expect(listImportMerges).toHaveBeenCalledExactlyOnceWith({
      spaceId: 'SPACE',
      filenames: ['Weekly plan'],
    })
  })

  it('runs nothing and says why when the pages cannot be read', async () => {
    listImportMerges.mockRejectedValue({ kind: 'database', message: 'disk gone' })
    const { result } = renderHook(() => useImportRunner())

    let outcome: RunOutcome | null = null
    await act(async () => {
      outcome = await run({
        activeSpaceId: 'SPACE',
        units: [unit('Plan.md')],
        notes: false,
        loggerFailLabel: 'file import failed',
      })
    })

    expect(mockImportMarkdown).not.toHaveBeenCalled()
    expect(outcome).toMatchObject({ cancelled: true, succeededFiles: 0 })
    const said = t('data.importMergeCheckFailed', { reason: 'disk gone' })
    expect(result.current.importResult).toMatchObject({ stopped: said, warnings: [] })
    announceRun(outcome, { spaceId: 'SPACE', notes: false })
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(said)
    expect(toast).not.toHaveBeenCalled()
    expect(mockLoggerError).toHaveBeenCalledWith(
      'DataSettingsTab',
      'reading the pages the import updates failed',
      undefined,
      expect.anything(),
    )
  })
})
