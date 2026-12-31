/**
 * Tests for useBlockAttachments hook — attachment loading, deleting, and renaming.
 *
 * Validates:
 * - reads attachments from the BatchAttachmentsProvider (one batched IPC)
 * - handleDeleteAttachment calls deleteAttachment IPC and notifies undo store
 * - handleDeleteAttachment does not notify undo on failure
 * - loading state transitions correctly
 * Never fires the per-block listAttachments IPC
 */

import { invoke } from '@tauri-apps/api/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import {
  mockInvokeCommands,
  strictInvokeFallback,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import { BatchAttachmentsProvider } from '@/hooks/useBatchAttachments'
import { useBlockAttachments } from '@/hooks/useBlockAttachments'
import {
  _resetAttachmentInvalidationForTest,
  recordAttachmentInvalidation,
} from '@/lib/attachment-invalidation'
import {
  _resetAttachmentObjectUrlsForTest,
  acquireAttachmentObjectUrl,
  peekAttachmentObjectUrl,
} from '@/lib/attachment-object-urls'
import type { AttachmentRow } from '@/lib/bindings'
import { createPageBlockStore, PageBlockContext, type PageBlockState } from '@/stores/page-blocks'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

const mockedInvoke = vi.mocked(invoke)

function stubInvoke(handlers: Readonly<TypedInvokeHandlers>): void {
  mockedInvoke.mockImplementation(mockInvokeCommands(handlers))
}

const mockedToastError = vi.mocked(toast.error)
const mockedToastSuccess = vi.mocked(toast.success)

let pageStore: StoreApi<PageBlockState>
// Every AttachmentList sits under a batch provider; BLOCK_1 is the block these tests read.
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(
    PageBlockContext.Provider,
    { value: pageStore },
    // oxlint-disable-next-line react/no-children-prop -- createElement in a .ts file (no JSX); BatchAttachmentsProvider's props type requires `children`, so it must be passed in props
    createElement(BatchAttachmentsProvider, { blockIds: ['BLOCK_1'], children }),
  )

/** The batched read answering for BLOCK_1. */
const batchOf = (rows: AttachmentRow[]) => () => ({ BLOCK_1: rows })

const originalOnNewAction = useUndoStore.getState().onNewAction
afterEach(() => {
  useUndoStore.setState({
    ...useUndoStore.getState(),
    onNewAction: originalOnNewAction,
    pages: new Map(),
  })
})

function makeAttachmentRow(id: string, blockId: string, filename: string): AttachmentRow {
  return {
    id,
    block_id: blockId,
    filename,
    mime_type: 'application/pdf',
    size_bytes: 12345,
    fs_path: `/files/${filename}`,
    // Epoch-ms since migration 0081 — the literal here was an ISO string.
    created_at: 1735689600000,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  stubInvoke({ list_attachments_batch: () => ({}) })
  pageStore = createPageBlockStore('PAGE_1')
  _resetAttachmentInvalidationForTest()
  _resetAttachmentObjectUrlsForTest()
})

// ---------------------------------------------------------------------------
// loads attachments on mount
// ---------------------------------------------------------------------------

describe('useBlockAttachments loading', () => {
  it('loads attachments on mount', async () => {
    const rows = [
      makeAttachmentRow('ATT_1', 'BLOCK_1', 'file1.pdf'),
      makeAttachmentRow('ATT_2', 'BLOCK_1', 'file2.png'),
    ]
    stubInvoke({ list_attachments_batch: batchOf(rows) })

    const { result } = renderHook(() => useBlockAttachments('BLOCK_1'), { wrapper })

    await waitFor(() => {
      expect(result.current.attachments).toHaveLength(2)
    })

    expect(result.current.attachments).toEqual(rows)

    expect(mockedInvoke).toHaveBeenCalledWith('list_attachments_batch', {
      blockIds: ['BLOCK_1'],
    })
    // One batched read answers every block; the per-block IPC never fires.
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_attachments')).toHaveLength(0)
  })

  it('resets attachments when blockId is null', async () => {
    const { result } = renderHook(() => useBlockAttachments(null), { wrapper })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.attachments).toHaveLength(0)
    const listCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_attachments')
    expect(listCalls).toHaveLength(0)
  })

  // An out-of-band mutation (a History-view revert/restore)
  // bypasses `handleDeleteAttachment`/`handleRenameAttachment` entirely, so
  // the batch provider this hook reads from refetches off the cross-tree bus.
  it('shows the refetched rows when the cross-tree attachment-invalidation bus fires', async () => {
    let callCount = 0
    stubInvoke({
      list_attachments_batch: () => {
        callCount += 1
        return {
          BLOCK_1: [
            makeAttachmentRow('ATT_1', 'BLOCK_1', callCount === 1 ? 'draft.txt' : 'final.txt'),
          ],
        }
      },
    })

    const { result } = renderHook(() => useBlockAttachments('BLOCK_1'), { wrapper })

    await waitFor(() => {
      expect(result.current.attachments[0]?.filename).toBe('draft.txt')
    })

    act(() => {
      recordAttachmentInvalidation()
    })

    await waitFor(() => {
      expect(result.current.attachments[0]?.filename).toBe('final.txt')
    })
  })

  it('never fires the per-block listAttachments IPC, even outside a provider', async () => {
    stubInvoke({ list_attachments: () => [makeAttachmentRow('ATT_1', 'BLOCK_1', 'x.pdf')] })
    const bare = ({ children }: { children: ReactNode }) =>
      createElement(PageBlockContext.Provider, { value: pageStore }, children)

    const { result } = renderHook(() => useBlockAttachments('BLOCK_1'), { wrapper: bare })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    expect(result.current.attachments).toEqual([])
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_attachments')).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// loading state transitions
// ---------------------------------------------------------------------------

describe('useBlockAttachments loading state', () => {
  it('loading starts true and becomes false after attachments load', async () => {
    let resolveList!: (value: Record<string, AttachmentRow[]>) => void
    stubInvoke({
      list_attachments_batch: () =>
        new Promise<Record<string, AttachmentRow[]>>((resolve) => {
          resolveList = resolve
        }),
    })

    const { result } = renderHook(() => useBlockAttachments('BLOCK_1'), { wrapper })

    // loading should be true while waiting
    expect(result.current.loading).toBe(true)

    await act(async () => {
      resolveList({ BLOCK_1: [makeAttachmentRow('ATT_1', 'BLOCK_1', 'file1.pdf')] })
    })

    expect(result.current.loading).toBe(false)
    expect(result.current.attachments).toHaveLength(1)
  })

  it('loading becomes false even when the batched read fails', async () => {
    let rejectList!: (reason: Error) => void
    stubInvoke({
      list_attachments_batch: () =>
        new Promise<Record<string, AttachmentRow[]>>((_resolve, reject) => {
          rejectList = reject
        }),
    })

    const { result } = renderHook(() => useBlockAttachments('BLOCK_1'), { wrapper })

    expect(result.current.loading).toBe(true)

    await act(async () => {
      rejectList(new Error('DB error'))
    })

    expect(result.current.loading).toBe(false)
  })

  it('loading becomes false immediately when blockId is null', async () => {
    const { result } = renderHook(() => useBlockAttachments(null), { wrapper })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
  })
})

// ---------------------------------------------------------------------------
// handleDeleteAttachment
// ---------------------------------------------------------------------------

describe('useBlockAttachments handleRenameAttachment', () => {
  it('is a step to undo, unless the rename fails', async () => {
    const onNewActionSpy = vi.fn()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction: onNewActionSpy })
    const refs = [{ device_id: 'dev', seq: 7 }]
    const rename = vi.fn(() => refs)
    stubInvoke({
      list_attachments_batch: () => ({
        BLOCK_1: [makeAttachmentRow('ATT_1', 'BLOCK_1', 'file1.pdf')],
      }),
      rename_attachment: rename,
    })
    const { result } = renderHook(() => useBlockAttachments('BLOCK_1'), { wrapper })
    await waitFor(() => expect(result.current.attachments).toHaveLength(1))

    rename.mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    await act(() => result.current.handleRenameAttachment('ATT_1', 'notes.pdf'))
    expect(onNewActionSpy).not.toHaveBeenCalled()
    await act(() => result.current.handleRenameAttachment('ATT_1', 'notes.pdf'))
    expect(onNewActionSpy).toHaveBeenCalledExactlyOnceWith('PAGE_1', refs, undefined, {
      merge: false,
    })
  })
})

describe('a save sent before the change and answered after it', () => {
  it.each([
    ['handleDeleteAttachment', 'PAGE_1'],
    ['handleRenameAttachment', 'PAGE_1'],
    ['handleDeleteAttachment', 'ANOTHER_DAY'],
    ['handleRenameAttachment', 'ANOTHER_DAY'],
  ] as const)('%s puts its step of undo over that of the save on %s', async (change, savedOn) => {
    const steps: string[] = []
    useUndoStore.setState({ onNewAction: () => steps.push('file') })
    const answered = () => []
    stubInvoke({
      list_attachments_batch: () => ({
        BLOCK_1: [makeAttachmentRow('ATT_1', 'BLOCK_1', 'file1.pdf')],
      }),
      delete_attachment: answered,
      rename_attachment: answered,
    })
    const { result } = renderHook(() => useBlockAttachments('BLOCK_1'), { wrapper })
    await waitFor(() => expect(result.current.attachments).toHaveLength(1))

    const saved = holdUndo(savedOn)
    const changed = result.current[change]('ATT_1', 'notes.pdf')
    // Its own effect shows without waiting for the save.
    await waitFor(() => expect(result.current.attachments[0]?.filename).not.toBe('file1.pdf'))
    await act(async () => {
      steps.push('save')
      saved()
      await changed
    })
    expect(steps).toEqual(['save', 'file'])
  })
})

describe('useBlockAttachments handleDeleteAttachment', () => {
  it('calls deleteAttachment IPC and notifies undo store', async () => {
    const onNewActionSpy = vi.fn()
    // pageStore already has rootParentId: 'PAGE_1' from createPageBlockStore
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction: onNewActionSpy })

    const existing = [
      makeAttachmentRow('ATT_1', 'BLOCK_1', 'file1.pdf'),
      makeAttachmentRow('ATT_2', 'BLOCK_1', 'file2.pdf'),
    ]

    const refs = [{ device_id: 'dev', seq: 7 }]
    // The backend drops the row, so the provider's refetch after the delete agrees.
    let stored = existing
    stubInvoke({
      list_attachments_batch: () => ({ BLOCK_1: stored }),
      delete_attachment: ({ attachmentId }) => {
        stored = stored.filter((row) => row.id !== attachmentId)
        return refs
      },
    })

    const { result } = renderHook(() => useBlockAttachments('BLOCK_1'), { wrapper })

    await waitFor(() => {
      expect(result.current.attachments).toHaveLength(2)
    })

    await act(async () => {
      await result.current.handleDeleteAttachment('ATT_1')
    })

    expect(mockedInvoke).toHaveBeenCalledWith('delete_attachment', {
      attachmentId: 'ATT_1',
    })

    expect(onNewActionSpy).toHaveBeenCalledExactlyOnceWith('PAGE_1', refs, undefined, {
      merge: false,
    })
    expect(result.current.attachments).toHaveLength(1)
    expect(result.current.attachments[0]?.id).toBe('ATT_2')
    expect(mockedToastSuccess).toHaveBeenCalledTimes(1)
    expect(mockedToastSuccess).toHaveBeenCalledWith('Deleted file1.pdf')
  })

  it('drops the deleted attachment from the shared image URLs', async () => {
    const existing = [makeAttachmentRow('ATT_1', 'BLOCK_1', 'pasted.png')]
    mockedInvoke.mockImplementation(
      mockInvokeCommands(
        { list_attachments_batch: batchOf(existing), delete_attachment: () => [] },
        {
          fallback: (command) =>
            command === 'read_attachment'
              ? Promise.resolve(new Uint8Array([1]).buffer)
              : strictInvokeFallback(command),
        },
      ),
    )
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pasted')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    try {
      // An inline image showed it, then unmounted: its URL is kept for a remount.
      const shown = acquireAttachmentObjectUrl('ATT_1', '')
      await shown.ready
      shown.release()
      expect(peekAttachmentObjectUrl('ATT_1', '')).toBe('blob:pasted')

      const { result } = renderHook(() => useBlockAttachments('BLOCK_1'), { wrapper })
      await waitFor(() => {
        expect(result.current.attachments).toHaveLength(1)
      })
      await act(async () => {
        await result.current.handleDeleteAttachment('ATT_1')
      })

      expect(peekAttachmentObjectUrl('ATT_1', '')).toBeNull()
      expect(revoke).toHaveBeenCalledWith('blob:pasted')
    } finally {
      create.mockRestore()
      revoke.mockRestore()
    }
  })

  it('does not notify undo on failure', async () => {
    const onNewActionSpy = vi.fn()
    // pageStore already has rootParentId: 'PAGE_1' from createPageBlockStore
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction: onNewActionSpy })

    const existing = [makeAttachmentRow('ATT_1', 'BLOCK_1', 'file1.pdf')]

    stubInvoke({
      list_attachments_batch: batchOf(existing),
      delete_attachment: () => {
        throw new Error('IPC failed')
      },
    })

    const { result } = renderHook(() => useBlockAttachments('BLOCK_1'), { wrapper })

    await waitFor(() => {
      expect(result.current.attachments).toHaveLength(1)
    })

    await act(async () => {
      await result.current.handleDeleteAttachment('ATT_1')
    })

    expect(onNewActionSpy).not.toHaveBeenCalled()
    expect(mockedToastError).toHaveBeenCalledWith('Failed to delete attachment')
    // Attachment should still be present (no removal on failure)
    expect(result.current.attachments).toHaveLength(1)
    expect(mockedToastSuccess).not.toHaveBeenCalled()
  })

  it('does nothing when blockId is null', async () => {
    stubInvoke({ list_attachments_batch: () => ({}), delete_attachment: () => [] })

    const { result } = renderHook(() => useBlockAttachments(null), { wrapper })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    await act(async () => {
      await result.current.handleDeleteAttachment('ATT_1')
    })

    const deleteCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'delete_attachment')
    expect(deleteCalls).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// error paths — mockRejectedValueOnce for each invoke call
// ---------------------------------------------------------------------------

describe('useBlockAttachments error paths', () => {
  it('a failed batched read leaves the list empty', async () => {
    stubInvoke({ list_attachments_batch: () => Promise.reject(new Error('DB connection lost')) })

    const { result } = renderHook(() => useBlockAttachments('BLOCK_1'), { wrapper })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.attachments).toEqual([])
  })

  it('deleteAttachment rejection shows toast and preserves all attachments', async () => {
    const existing = [
      makeAttachmentRow('ATT_1', 'BLOCK_1', 'file1.pdf'),
      makeAttachmentRow('ATT_2', 'BLOCK_1', 'file2.pdf'),
    ]
    stubInvoke({
      list_attachments_batch: batchOf(existing),
      delete_attachment: () => Promise.reject(new Error('FK constraint')),
    })

    const { result } = renderHook(() => useBlockAttachments('BLOCK_1'), { wrapper })

    await waitFor(() => {
      expect(result.current.attachments).toHaveLength(2)
    })

    await act(async () => {
      await result.current.handleDeleteAttachment('ATT_1')
    })

    expect(mockedToastError).toHaveBeenCalledWith('Failed to delete attachment')
    // All attachments must remain after failed deletion
    expect(result.current.attachments).toEqual(existing)
    expect(mockedToastSuccess).not.toHaveBeenCalled()
  })
})
