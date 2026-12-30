/**
 * Tests for AttachmentList component.
 *
 * Validates:
 *  - Empty state when no attachments
 *  - Renders list of attachments with filenames
 *  - Shows correct MIME type icons
 *  - Delete button calls deleteAttachment IPC
 *  - Shows loading state
 *  - a11y compliance
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import type { StoreApi } from 'zustand'

import { deferred, stubInvoke } from '@/__tests__/helpers/invoke'
import { AttachmentList } from '@/components/attachments/AttachmentList'
import { BatchAttachmentsProvider } from '@/hooks/useBatchAttachments'
import type { AttachmentRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { createPageBlockStore, PageBlockContext, type PageBlockState } from '@/stores/page-blocks'

const mockedInvoke = vi.mocked(invoke)
const mockedToast = vi.mocked(toast)
const mockedToastSuccess = vi.mocked(toast.success)
const mockedToastError = vi.mocked(toast.error)

let pageStore: StoreApi<PageBlockState>

// The list always sits under a batch provider (BlockTree's, or page mode's).
function renderWithProvider(ui: React.ReactElement<{ blockId: string }>) {
  return render(
    <PageBlockContext.Provider value={pageStore}>
      <BatchAttachmentsProvider blockIds={[ui.props.blockId]}>{ui}</BatchAttachmentsProvider>
    </PageBlockContext.Provider>,
  )
}

function makeAttachment(
  id: string,
  filename: string,
  // `created_at` is epoch-ms since migration 0081, not the ISO string this
  // fixture used to hand the untyped mock.
  opts: { mimeType?: string; sizeBytes?: number; createdAt?: number } = {},
): AttachmentRow {
  return {
    id,
    block_id: 'block-1',
    filename,
    mime_type: opts.mimeType ?? 'application/octet-stream',
    size_bytes: opts.sizeBytes ?? 1024,
    fs_path: `/files/${filename}`,
    created_at: opts.createdAt ?? 1_735_689_600_000,
  }
}

type AttachmentRows = AttachmentRow[] | Promise<AttachmentRow[]>

/** The commands `AttachmentList` can fire; anything else fails by name. `rows` is block-1's list. */
function stubAttachments({
  rows,
  ...handlers
}: Parameters<typeof stubInvoke>[1] & { rows?: () => AttachmentRows } = {}): void {
  stubInvoke(mockedInvoke, {
    list_attachments_batch: async () => ({ 'block-1': (await rows?.()) ?? [] }),
    ...handlers,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  pageStore = createPageBlockStore('PAGE_1')
  stubAttachments()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('AttachmentList', () => {
  it('renders empty state when no attachments', async () => {
    renderWithProvider(<AttachmentList blockId="block-1" />)

    expect(await screen.findByText(/No attachments yet/)).toBeInTheDocument()
  })

  it('renders list of attachments with filenames', async () => {
    stubAttachments({
      rows: () => [
        makeAttachment('a1', 'report.pdf'),
        makeAttachment('a2', 'photo.png', { mimeType: 'image/png' }),
      ],
    })

    renderWithProvider(<AttachmentList blockId="block-1" />)

    expect(await screen.findByText('report.pdf')).toBeInTheDocument()
    expect(screen.getByText('photo.png')).toBeInTheDocument()
  })

  it('renders a filename as TruncatedText carrying the full name', async () => {
    const filename = 'a-rather-long-meeting-recording-from-the-quarterly-review.m4a'
    stubAttachments({ rows: () => [makeAttachment('a1', filename)] })

    renderWithProvider(<AttachmentList blockId="block-1" />)

    expect(await screen.findByText(filename)).toHaveAttribute('data-slot', 'truncated-text')
  })

  it('shows loading state', () => {
    // Parked promise keeps the loading state up.
    const pending = deferred<AttachmentRow[]>()
    stubAttachments({ rows: () => pending.promise })

    const { container } = renderWithProvider(<AttachmentList blockId="block-1" />)

    const skeletons = container.querySelectorAll('[data-slot="skeleton"]')
    expect(skeletons.length).toBe(2)
    expect(screen.getByRole('status')).toBeInTheDocument()
  })

  it('renders human-readable file sizes', async () => {
    stubAttachments({
      rows: () => [
        makeAttachment('a1', 'small.txt', { sizeBytes: 500, mimeType: 'text/plain' }),
        makeAttachment('a2', 'medium.doc', { sizeBytes: 2048 }),
        makeAttachment('a3', 'large.zip', { sizeBytes: 1048576 * 5 }),
      ],
    })

    renderWithProvider(<AttachmentList blockId="block-1" />)

    expect(await screen.findByText('500 B')).toBeInTheDocument()
    expect(screen.getByText('2.0 KB')).toBeInTheDocument()
    expect(screen.getByText('5.0 MB')).toBeInTheDocument()
  })

  it('delete button calls deleteAttachment IPC on double-click confirmation', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })

    stubAttachments({
      rows: () => [makeAttachment('a1', 'to-delete.txt')],
      delete_attachment: () => null,
    })

    renderWithProvider(<AttachmentList blockId="block-1" />)

    expect(await screen.findByText('to-delete.txt')).toBeInTheDocument()

    const deleteBtn = screen.getByRole('button', { name: /delete attachment to-delete\.txt/i })

    // First click — confirmation toast
    await user.click(deleteBtn)
    expect(mockedToast).toHaveBeenCalledWith(
      t('attachments.confirmDelete', { name: 'to-delete.txt' }),
      expect.objectContaining({
        description: t('attachments.clickAgain'),
        duration: 3000,
      }),
    )

    // Second click — actually deletes
    await user.click(deleteBtn)
    expect(mockedInvoke).toHaveBeenCalledWith('delete_attachment', { attachmentId: 'a1' })
    // A failed delete must not also fire the success toast; pin the
    // count so a regression back to unconditional firing goes red.
    expect(mockedToastSuccess).toHaveBeenCalledTimes(1)
    expect(mockedToastSuccess).toHaveBeenCalledWith(
      t('attachments.deleted', { name: 'to-delete.txt' }),
    )
  })

  it('reflects the armed (pending-confirm) state on the delete control accessible name (#2281)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })

    stubAttachments({ rows: () => [makeAttachment('a1', 'armed.txt')] })

    renderWithProvider(<AttachmentList blockId="block-1" />)

    expect(await screen.findByText('armed.txt')).toBeInTheDocument()

    // At rest: normal delete label, not pressed.
    const deleteBtn = screen.getByRole('button', { name: /delete attachment armed\.txt/i })
    expect(deleteBtn).toHaveAttribute('aria-pressed', 'false')

    // First click arms the confirm — the accessible name + aria-pressed reflect it.
    await user.click(deleteBtn)
    const armed = screen.getByRole('button', {
      name: t('attachments.deleteArmed', { name: 'armed.txt' }),
    })
    expect(armed).toHaveAttribute('aria-pressed', 'true')
  })

  it('rename button opens an input that calls rename_attachment IPC on Enter', async () => {
    const user = userEvent.setup()

    stubAttachments({
      rows: () => [makeAttachment('a1', 'old-name.txt')],
      // The hook applies an optimistic local update, so there is no refetch.
      rename_attachment: () => [{ device_id: 'dev', seq: 1 }],
    })

    renderWithProvider(<AttachmentList blockId="block-1" />)

    expect(await screen.findByText('old-name.txt')).toBeInTheDocument()

    // Enter rename mode via the pencil button.
    await user.click(screen.getByRole('button', { name: /rename attachment old-name\.txt/i }))

    const input = screen.getByRole('textbox', { name: /rename attachment old-name\.txt/i })
    expect(input).toHaveValue('old-name.txt')

    await user.clear(input)
    await user.type(input, 'new-name.txt{Enter}')

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('rename_attachment', {
        attachmentId: 'a1',
        newFilename: 'new-name.txt',
      })
    })
  })

  it('rename input uses the design-system focus-ring-visible utility (#1349)', async () => {
    const user = userEvent.setup()

    stubAttachments({ rows: () => [makeAttachment('a1', 'old-name.txt')] })

    renderWithProvider(<AttachmentList blockId="block-1" />)
    expect(await screen.findByText('old-name.txt')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /rename attachment old-name\.txt/i }))
    const input = screen.getByRole('textbox', { name: /rename attachment old-name\.txt/i })

    // Canonical focus treatment, not the ad-hoc `focus:outline-none focus:ring-1`.
    expect(input.className).toContain('focus-ring-visible')
    expect(input.className).not.toContain('focus:ring-1')
  })

  it('selects the name up to its ending, and saves once as the field is left', async () => {
    const user = userEvent.setup()
    stubAttachments({
      rows: () => [makeAttachment('a1', 'old.name.txt')],
      rename_attachment: () => [{ device_id: 'dev', seq: 1 }],
    })
    renderWithProvider(<AttachmentList blockId="block-1" />)
    await user.click(await screen.findByRole('button', { name: /rename attachment old/i }))
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: /rename attachment old/i })
    expect(input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0)).toBe('old.name')

    await user.keyboard('new')
    await user.click(document.body)
    await waitFor(() =>
      expect(
        mockedInvoke.mock.calls.filter(([command]) => command === 'rename_attachment'),
      ).toEqual([['rename_attachment', { attachmentId: 'a1', newFilename: 'new.txt' }]]),
    )
  })

  it('saves a rename when the whole list closes, and none that was not typed', async () => {
    const user = userEvent.setup()
    stubAttachments({
      rows: () => [makeAttachment('a1', 'old.txt'), makeAttachment('a2', 'kept.txt')],
      rename_attachment: () => [{ device_id: 'dev', seq: 1 }],
    })
    const { unmount } = renderWithProvider(<AttachmentList blockId="block-1" />)
    await user.click(await screen.findByRole('button', { name: /rename attachment kept/i }))
    await user.click(screen.getByRole('button', { name: /rename attachment old/i }))
    await user.keyboard('new')
    unmount()
    expect(mockedInvoke.mock.calls.filter(([command]) => command === 'rename_attachment')).toEqual([
      ['rename_attachment', { attachmentId: 'a1', newFilename: 'new.txt' }],
    ])
  })

  it('rename input cancels on Escape without calling IPC', async () => {
    const user = userEvent.setup()

    // `rename_attachment` deliberately unstubbed: if the Escape path ever
    // fired it, the strict fallback names it.
    stubAttachments({ rows: () => [makeAttachment('a1', 'keep.txt')] })

    renderWithProvider(<AttachmentList blockId="block-1" />)

    expect(await screen.findByText('keep.txt')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /rename attachment keep\.txt/i }))
    const input = screen.getByRole('textbox', { name: /rename attachment keep\.txt/i })

    await user.clear(input)
    await user.type(input, 'discarded.txt{Escape}')

    expect(mockedInvoke).not.toHaveBeenCalledWith('rename_attachment', expect.anything())
    // Back to the static filename label.
    expect(screen.getByText('keep.txt')).toBeInTheDocument()
  })

  it('resets pending delete state after timeout', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })

    // `delete_attachment` deliberately unstubbed — the point of the test is
    // that the second click re-arms rather than deleting.
    stubAttachments({ rows: () => [makeAttachment('a1', 'timeout-test.txt')] })

    renderWithProvider(<AttachmentList blockId="block-1" />)

    expect(await screen.findByText('timeout-test.txt')).toBeInTheDocument()

    const deleteBtn = screen.getByRole('button', { name: /delete attachment timeout-test\.txt/i })

    // First click — enters pending state
    await user.click(deleteBtn)
    expect(mockedToast).toHaveBeenCalled()

    // Advance past the 3s timeout
    // React 19: state updates from setTimeout callbacks must be flushed via
    // act() so the pendingDeleteId reset is visible before the next click.
    await act(async () => {
      vi.advanceTimersByTime(3100)
    })

    // Now clicking should be a new first click, not a confirm
    mockedToast.mockClear()
    await user.click(deleteBtn)
    // Should call toast again (first click), not invoke delete
    expect(mockedToast).toHaveBeenCalled()
    // delete_attachment should NOT have been called (only list_attachments)
    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_attachment', expect.anything())
  })

  it('cancels the pending-delete timer on unmount (#)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })

    stubAttachments({ rows: () => [makeAttachment('a1', 'unmount-test.txt')] })

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { unmount } = renderWithProvider(<AttachmentList blockId="block-1" />)

    expect(await screen.findByText('unmount-test.txt')).toBeInTheDocument()

    const deleteBtn = screen.getByRole('button', { name: /delete attachment unmount-test\.txt/i })

    // First click — schedules a 3s reset timer
    await user.click(deleteBtn)
    expect(mockedToast).toHaveBeenCalled()

    // Unmount before the timer fires — the ref cleanup must cancel the timeout
    unmount()

    // Advance past the 3s timeout; if cleanup failed, setState on unmounted
    // component would fire a React warning via console.error.
    vi.advanceTimersByTime(3100)

    // No React warning about setState on unmounted component
    const warningCalls = consoleErrorSpy.mock.calls.filter(
      (args) =>
        typeof args[0] === 'string' &&
        (args[0].includes('unmounted') || args[0].includes("Can't perform a React state update")),
    )
    expect(warningCalls).toHaveLength(0)

    consoleErrorSpy.mockRestore()
  })

  it('reads the list through the provider, never a per-block IPC', async () => {
    renderWithProvider(<AttachmentList blockId="my-block-42" />)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('list_attachments_batch', {
        blockIds: ['my-block-42'],
      })
    })
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_attachments')).toHaveLength(0)
  })

  it('has no a11y violations (empty state)', async () => {
    const { container } = renderWithProvider(<AttachmentList blockId="block-1" />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations (with attachments)', async () => {
    stubAttachments({
      rows: () => [
        makeAttachment('a1', 'doc.pdf', { mimeType: 'application/pdf' }),
        makeAttachment('a2', 'photo.jpg', { mimeType: 'image/jpeg' }),
      ],
    })

    const { container } = renderWithProvider(<AttachmentList blockId="block-1" />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('renders the empty state, not a crash, when the batched read fails', async () => {
    stubAttachments({ rows: () => Promise.reject(new Error('network failure')) })

    const { container } = renderWithProvider(<AttachmentList blockId="block-1" />)

    expect(await screen.findByText(/No attachments yet/)).toBeInTheDocument()
    expect(container.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0)
  })

  it('shows error toast when delete_attachment fails and keeps attachment in list', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })

    stubAttachments({
      rows: () => [makeAttachment('a1', 'keep-me.txt')],
      delete_attachment: () => Promise.reject(new Error('backend error')),
    })

    renderWithProvider(<AttachmentList blockId="block-1" />)

    expect(await screen.findByText('keep-me.txt')).toBeInTheDocument()

    const deleteBtn = screen.getByRole('button', { name: /delete attachment keep-me\.txt/i })

    // First click — confirmation toast
    await user.click(deleteBtn)
    expect(mockedToast).toHaveBeenCalled()

    // Second click — attempts delete, which fails
    await user.click(deleteBtn)

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('Failed to delete attachment')
    })

    // Attachment should still be in the list (not removed)
    expect(screen.getByText('keep-me.txt')).toBeInTheDocument()
  })
})
