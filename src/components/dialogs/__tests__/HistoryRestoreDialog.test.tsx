/**
 * Tests for HistoryRestoreDialog — error-path coverage.
 *
 * The dialog wraps the `restorePageToOp` IPC. On rejection it must
 * surface the failure (a toast via `reportIpcError`) and NOT swallow it
 * silently. These tests assert that error path
 * fires when the IPC rejects, and that the happy path notifies success.
 */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { HistoryRestoreDialog } from '@/components/dialogs/HistoryRestoreDialog'
import { announce } from '@/lib/announcer'
import type { HistoryEntry } from '@/lib/bindings'
import { notify } from '@/lib/notify'
import { useUndoStore } from '@/stores/undo'

const { mockRestore, mockRevert } = vi.hoisted(() => ({
  mockRestore: vi.fn(),
  mockRevert: vi.fn(),
}))

vi.mock('@/lib/bindings', () => ({
  commands: {
    restorePageToOp: (...args: unknown[]) => mockRestore(...args),
    revertOps: (...args: unknown[]) => mockRevert(...args),
  },
}))

/** Wrap a value in the `Result`-shaped IPC envelope `commands.*` returns. */
const ok = <T,>(data: T) => ({ status: 'ok' as const, data })

vi.mock('@/lib/notify', () => ({
  notify: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    undo: vi.fn(),
    dismiss: vi.fn(),
  }),
}))

vi.mock('@/lib/announcer', () => ({
  announce: vi.fn(),
}))
const mockNotify = vi.mocked(notify)
const mockAnnounce = vi.mocked(announce)

/** The restore's answer after it reversed `count` ops. */
const restored = (count: number, skipped = 0) =>
  ok({
    ops_reverted: count,
    non_reversible_skipped: skipped,
    results: Array.from({ length: count }, (_, i) => ({
      new_op_ref: { device_id: 'dev-1', seq: 20 + i },
    })),
  })

const TARGET: HistoryEntry = {
  device_id: 'dev-1',
  seq: 7,
  op_type: 'edit_block',
  payload: '{}',
  created_at: 1_735_689_600_000,
  is_replicated: false,
  is_undo: false,
  agent: null,
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('HistoryRestoreDialog', () => {
  it('has no a11y violations when open', async () => {
    render(
      <HistoryRestoreDialog
        open
        onOpenChange={vi.fn()}
        restoreTarget={TARGET}
        onSuccess={vi.fn()}
      />,
    )
    // The dialog portals out of the render container.
    expect(await axe(document.body)).toHaveNoViolations()
  })

  it('confirming the restore fires restorePageToOp and toasts success', async () => {
    useUndoStore.setState({ passedOver: false })
    const user = userEvent.setup()
    mockRestore.mockResolvedValue(restored(3))
    const onSuccess = vi.fn()
    render(
      <HistoryRestoreDialog
        open
        onOpenChange={vi.fn()}
        restoreTarget={TARGET}
        onSuccess={onSuccess}
      />,
    )
    const confirm = screen.getByRole('button', { name: 'Go back' })
    expect(confirm).not.toHaveClass('bg-destructive')
    await user.click(confirm)
    await waitFor(() => {
      expect(mockRestore).toHaveBeenCalledExactlyOnceWith('__all__', 'dev-1', 7)
      expect(mockNotify.undo).toHaveBeenCalled()
      expect(onSuccess).toHaveBeenCalled()
    })
    expect(useUndoStore.getState().passedOver).toBe(true)
  })

  it.each([
    [null, 'Every change made after that is undone, on every page of all your spaces,'],
    [{ id: 'P', title: 'Alpha' }, 'Every change made after that on the page “Alpha” is undone,'],
  ])('says where the changes go, and points at Revert (%o)', (page, said) => {
    render(
      <HistoryRestoreDialog
        open
        onOpenChange={vi.fn()}
        page={page}
        restoreTarget={TARGET}
        onSuccess={vi.fn()}
      />,
    )
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(
      `${said} except things deleted for good. To undo a single change, select it and revert it instead. You can undo this too.`,
    )
  })

  describe('the Undo of its message', () => {
    async function goBack(onSuccess: () => void) {
      mockRestore.mockResolvedValue(restored(2))
      render(
        <HistoryRestoreDialog
          open
          onOpenChange={vi.fn()}
          restoreTarget={TARGET}
          onSuccess={onSuccess}
        />,
      )
      await userEvent.setup().click(screen.getByRole('button', { name: 'Go back' }))
      await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
      return mockNotify.undo.mock.calls[0]?.[1] as () => void
    }

    it('reverts what the restore wrote, and reloads', async () => {
      const onSuccess = vi.fn()
      const undo = await goBack(onSuccess)
      useUndoStore.setState({ passedOver: false })
      mockRevert.mockResolvedValue(ok([]))
      undo()
      await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(2))
      expect(mockRevert).toHaveBeenCalledExactlyOnceWith([
        { device_id: 'dev-1', seq: 20 },
        { device_id: 'dev-1', seq: 21 },
      ])
      expect(mockNotify).toHaveBeenCalledWith('Restore undone', { duration: 1500 })
      expect(useUndoStore.getState().passedOver).toBe(true)
    })

    it('says so when it is refused', async () => {
      const undo = await goBack(vi.fn())
      mockRevert.mockRejectedValue(new Error('disk I/O error'))
      undo()
      await waitFor(() =>
        expect(mockNotify.error).toHaveBeenCalledWith('Could not undo the restore'),
      )
    })
  })

  // `history.restoreSuccess`/`history.restoreSkipped` interpolated
  // {{count}} with no _one/_other plural forms, so a 1-op restore showed
  // "1 operations reverted successfully" / "1 non-reversible operations
  // were skipped".
  it('uses singular wording when exactly 1 operation is reverted and 1 is skipped', async () => {
    const user = userEvent.setup()
    mockRestore.mockResolvedValue(restored(1, 1))
    render(
      <HistoryRestoreDialog
        open
        onOpenChange={vi.fn()}
        restoreTarget={TARGET}
        onSuccess={vi.fn()}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Go back' }))
    await waitFor(() => {
      expect(mockNotify.undo).toHaveBeenCalledWith(
        '1 operation reverted successfully',
        expect.any(Function),
        { kind: 'success' },
      )
    })
    expect(mockNotify.warning).toHaveBeenCalledWith('1 non-reversible operation was skipped')
  })

  // #1270 error-path: a rejected restore IPC must surface a toast, not be
  // swallowed. The toast is a live region, so no second announcement.
  it('surfaces an error toast when restorePageToOp rejects', async () => {
    const user = userEvent.setup()
    mockRestore.mockRejectedValueOnce(new Error('ipc boom'))
    const onSuccess = vi.fn()
    render(
      <HistoryRestoreDialog
        open
        onOpenChange={vi.fn()}
        restoreTarget={TARGET}
        onSuccess={onSuccess}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Go back' }))
    await waitFor(() => {
      expect(mockNotify.error).toHaveBeenCalledWith('Failed to restore — please try again')
    })
    expect(mockAnnounce).not.toHaveBeenCalled()
    expect(onSuccess).not.toHaveBeenCalled()
  })

  // A restore that would revive a taken tag name or page title is
  // refused whole; the toast says why instead of inviting a retry.
  it('shows the refusal itself when restorePageToOp refuses a taken name', async () => {
    const user = userEvent.setup()
    const message = "a page titled 'Home' already exists in this space"
    mockRestore.mockResolvedValueOnce({
      status: 'error',
      error: { kind: 'validation', code: 'DuplicatePageTitle', message },
    })
    render(
      <HistoryRestoreDialog
        open
        onOpenChange={vi.fn()}
        restoreTarget={TARGET}
        onSuccess={vi.fn()}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Go back' }))
    await waitFor(() => {
      expect(mockNotify.error).toHaveBeenCalledWith(message)
    })
  })
})
