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

const { mockRestore } = vi.hoisted(() => ({ mockRestore: vi.fn() }))

vi.mock('@/lib/bindings', () => ({
  commands: {
    restorePageToOp: (...args: unknown[]) => mockRestore(...args),
  },
}))

/** Wrap a value in the `Result`-shaped IPC envelope `commands.*` returns. */
const ok = <T,>(data: T) => ({ status: 'ok' as const, data })

vi.mock('@/lib/notify', () => ({
  notify: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

vi.mock('@/lib/announcer', () => ({
  announce: vi.fn(),
}))
const mockNotify = vi.mocked(notify)
const mockAnnounce = vi.mocked(announce)

const TARGET: HistoryEntry = {
  device_id: 'dev-1',
  seq: 7,
  op_type: 'edit_block',
  payload: '{}',
  created_at: 1_735_689_600_000,
  is_replicated: false,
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
    const user = userEvent.setup()
    mockRestore.mockResolvedValue(ok({ ops_reverted: 3, non_reversible_skipped: 0 }))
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
      expect(mockRestore).toHaveBeenCalledTimes(1)
      expect(mockNotify.success).toHaveBeenCalled()
      expect(onSuccess).toHaveBeenCalled()
    })
  })

  // `history.restoreSuccess`/`history.restoreSkipped` interpolated
  // {{count}} with no _one/_other plural forms, so a 1-op restore showed
  // "1 operations reverted successfully" / "1 non-reversible operations
  // were skipped".
  it('uses singular wording when exactly 1 operation is reverted and 1 is skipped', async () => {
    const user = userEvent.setup()
    mockRestore.mockResolvedValue(ok({ ops_reverted: 1, non_reversible_skipped: 1 }))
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
      expect(mockNotify.success).toHaveBeenCalledWith('1 operation reverted successfully')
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
