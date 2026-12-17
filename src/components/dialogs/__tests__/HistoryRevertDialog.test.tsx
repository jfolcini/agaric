/**
 * Tests for HistoryRevertDialog — error-path coverage (#1270).
 *
 * The dialog wraps the batch `revertOps` IPC. On rejection it must
 * surface the failure (a toast via `reportIpcError`) rather than swallow
 * it. These tests assert the error path fires on a
 * rejected IPC and that the happy path announces success.
 */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { HistoryRevertDialog } from '@/components/dialogs/HistoryRevertDialog'
import { announce } from '@/lib/announcer'
import type { HistoryEntry } from '@/lib/bindings'
import { notify } from '@/lib/notify'

const { mockRevert } = vi.hoisted(() => ({ mockRevert: vi.fn() }))

vi.mock('@/lib/bindings', () => ({
  commands: {
    revertOps: (...args: unknown[]) => mockRevert(...args),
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

const ENTRIES: HistoryEntry[] = [
  {
    device_id: 'dev-1',
    seq: 5,
    op_type: 'edit_block',
    payload: '{}',
    created_at: 1_735_689_600_000,
    is_replicated: false,
    agent: null,
  },
  {
    device_id: 'dev-1',
    seq: 4,
    op_type: 'edit_block',
    payload: '{}',
    created_at: 1_735_689_500_000,
    is_replicated: false,
    agent: null,
  },
]

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('HistoryRevertDialog', () => {
  it('has no a11y violations when open', async () => {
    render(
      <HistoryRevertDialog
        open
        onOpenChange={vi.fn()}
        selectedEntries={ENTRIES}
        onSuccess={vi.fn()}
      />,
    )
    // The dialog portals out of the render container.
    expect(await axe(document.body)).toHaveNoViolations()
  })

  it('confirming the revert fires revertOps and announces success', async () => {
    const user = userEvent.setup()
    mockRevert.mockResolvedValue(ok([]))
    const onSuccess = vi.fn()
    render(
      <HistoryRevertDialog
        open
        onOpenChange={vi.fn()}
        selectedEntries={ENTRIES}
        onSuccess={onSuccess}
      />,
    )
    await user.click(screen.getByRole('button', { name: /Revert/i }))
    await waitFor(() => {
      expect(mockRevert).toHaveBeenCalledTimes(1)
      expect(onSuccess).toHaveBeenCalled()
    })
    expect(mockAnnounce).toHaveBeenCalled()
  })

  // #1270 error-path: a rejected revertOps IPC must surface a toast, not be
  // swallowed. The toast is a live region, so no second announcement.
  it('surfaces an error toast when revertOps rejects', async () => {
    const user = userEvent.setup()
    mockRevert.mockRejectedValueOnce(new Error('ipc boom'))
    const onSuccess = vi.fn()
    render(
      <HistoryRevertDialog
        open
        onOpenChange={vi.fn()}
        selectedEntries={ENTRIES}
        onSuccess={onSuccess}
      />,
    )
    await user.click(screen.getByRole('button', { name: /Revert/i }))
    await waitFor(() => {
      expect(mockNotify.error).toHaveBeenCalledWith('Failed to revert operations')
    })
    expect(mockAnnounce).not.toHaveBeenCalled()
    expect(onSuccess).not.toHaveBeenCalled()
  })

  // #6051 — a revert refused because it would revive a taken tag name or
  // page title says so in the backend's own words.
  it('shows the refusal itself when revertOps refuses a taken name', async () => {
    const user = userEvent.setup()
    const message = "a tag named 'work' already exists in this space"
    mockRevert.mockResolvedValueOnce({
      status: 'error',
      error: { kind: 'validation', code: 'DuplicatePageTitle', message },
    })
    render(
      <HistoryRevertDialog
        open
        onOpenChange={vi.fn()}
        selectedEntries={ENTRIES}
        onSuccess={vi.fn()}
      />,
    )
    await user.click(screen.getByRole('button', { name: /Revert/i }))
    await waitFor(() => {
      expect(mockNotify.error).toHaveBeenCalledWith(message)
    })
  })

  // #3882 — `history.revertTitle`/`history.revertDescription` interpolated
  // {{count}} with no _one/_other plural forms, so a 1-entry revert showed
  // "Revert 1 operations?" / "...create 1 new operations that reverse...".
  describe('plural forms (#3882)', () => {
    it('uses singular wording when reverting exactly 1 entry', () => {
      render(
        <HistoryRevertDialog
          open
          onOpenChange={vi.fn()}
          selectedEntries={[ENTRIES[0] as HistoryEntry]}
          onSuccess={vi.fn()}
        />,
      )
      expect(screen.getByText('Revert 1 operation?')).toBeInTheDocument()
      expect(
        screen.getByText(
          'This will create 1 new operation that reverses the selected changes. The original operations remain in history.',
        ),
      ).toBeInTheDocument()
    })

    it('uses plural wording when reverting 2 entries', () => {
      render(
        <HistoryRevertDialog
          open
          onOpenChange={vi.fn()}
          selectedEntries={ENTRIES}
          onSuccess={vi.fn()}
        />,
      )
      expect(screen.getByText('Revert 2 operations?')).toBeInTheDocument()
      expect(
        screen.getByText(
          'This will create 2 new operations that reverse the selected changes. The original operations remain in history.',
        ),
      ).toBeInTheDocument()
    })
  })
})
