/**
 * Tests for CompactionCard component.
 *
 * Validates:
 *  - Starts collapsed, eligible ops or not; the stats show once expanded
 *  - Shows loading skeleton while fetching
 *  - Shows stats when loaded (total ops, eligible ops, oldest date)
 *  - "Compact now" always enabled (backend handles no-op case)
 *  - Clicking "Compact now" opens confirm dialog
 *  - Confirm dialog shows warning text with op count
 *  - Confirming calls compactOpLog
 *  - Shows toast on success
 *  - Shows toast on error
 *  - A failed load shows an error with Retry in the card
 *  - axe a11y audit
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  type CommandReturns,
  deferred,
  stubInvoke,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import { CompactionCard } from '@/components/templates/CompactionCard'
import { i18n, t } from '@/lib/i18n'
import { logger } from '@/lib/logger'

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

const mockedInvoke = vi.mocked(invoke)

// `oldest_op_date` is epoch-ms, not the ISO string these literals used to
// hand the untyped mock (`CompactionStatus.oldest_op_date: number | null`).
const defaultStatus: CommandReturns['get_compaction_status'] = {
  total_ops: 1500,
  oldest_op_date: Date.UTC(2024, 5, 15, 10), // 2024-06-15T10:00:00Z
  eligible_ops: 300,
  retention_days: 90,
}

const emptyStatus: CommandReturns['get_compaction_status'] = {
  total_ops: 42,
  oldest_op_date: Date.UTC(2025, 0, 1), // 2025-01-01T00:00:00Z
  eligible_ops: 0,
  retention_days: 90,
}

/** The two commands the card fires; anything else fails by name. */
function stubCompaction(handlers: TypedInvokeHandlers = {}): void {
  stubInvoke(mockedInvoke, {
    get_compaction_status: () => defaultStatus,
    compact_op_log_cmd: () => ({ ops_deleted: 0 }),
    ...handlers,
  })
}

/**
 * A compaction run whose refresh reports a DIFFERENT status: the second
 * `get_compaction_status` answer is the post-compaction one, which a
 * positional `…Once` queue used to express by call order alone.
 */
function stubCompactionRun(
  status: CommandReturns['get_compaction_status'],
  compact: () =>
    | CommandReturns['compact_op_log_cmd']
    | Promise<CommandReturns['compact_op_log_cmd']>,
  afterCompact: CommandReturns['get_compaction_status'] = status,
): void {
  let compacted = false
  stubCompaction({
    get_compaction_status: () => (compacted ? afterCompact : status),
    compact_op_log_cmd: () => {
      compacted = true
      return compact()
    },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
})

const TITLE = t('compaction.title')

/** Opens the card, which starts collapsed, and waits for its stats. */
async function expandCard(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole('button', { name: TITLE }))
  await waitFor(() => {
    expect(screen.getByTestId('compaction-total-ops')).toBeInTheDocument()
  })
}

describe('CompactionCard', () => {
  it('shows loading skeleton while fetching', () => {
    const pending = deferred<CommandReturns['get_compaction_status']>()
    stubCompaction({ get_compaction_status: () => pending.promise })

    render(<CompactionCard />)

    // Loading happens on mount but content is collapsed; the header shows.
    expect(screen.getByText(TITLE)).toBeInTheDocument()
  })

  it('shows stats when loaded and expanded', async () => {
    const user = userEvent.setup()
    stubCompaction()

    render(<CompactionCard />)
    await user.click(screen.getByRole('button', { name: TITLE }))

    await waitFor(() => {
      expect(screen.getByTestId('compaction-total-ops')).toHaveTextContent('1500')
    })

    expect(screen.getByTestId('compaction-eligible-ops')).toHaveTextContent('300')
    expect(screen.getByTestId('compaction-oldest-date')).toBeInTheDocument()
    // Should show a formatted date, not the raw ISO string
    expect(screen.getByTestId('compaction-oldest-date')).not.toHaveTextContent('N/A')
  })

  // `formattedDate` used to call a bare `.toLocaleDateString()`
  // (implicit `undefined`, the OS/browser locale). `getAppLocaleTag()`
  // binds it to the same source the UI catalog resolves from instead, so
  // this can never disagree with it. Pins the TRACKING behaviour via a
  // real `i18n.changeLanguage()` round trip — Spanish's D/M/Y digit order
  // ("15/6/2024") is distinguishable from English's M/D/Y ("6/15/2024"),
  // so this fails if the call site reverts to a locale-less call.
  it('#4555: oldest-date follows i18n.language, not the OS/browser locale', async () => {
    // `fetchStatus`'s `useCallback` deps on `t`, and `i18n.changeLanguage`
    // gives `t` a new identity, so the mount effect can re-fire it here; a
    // command-keyed handler answers every call, not just the first.
    const user = userEvent.setup()
    stubCompaction()
    try {
      await i18n.changeLanguage('es')
      render(<CompactionCard />)
      await user.click(screen.getByRole('button', { name: i18n.t('compaction.title') }))
      await waitFor(() => {
        expect(screen.getByTestId('compaction-oldest-date')).toHaveTextContent('15/6/2024')
      })
    } finally {
      await i18n.changeLanguage('en')
    }
  })

  it('shows N/A when oldest_op_date is null', async () => {
    const user = userEvent.setup()
    stubCompaction({ get_compaction_status: () => ({ ...defaultStatus, oldest_op_date: null }) })

    render(<CompactionCard />)
    await user.click(screen.getByRole('button', { name: TITLE }))

    await waitFor(() => {
      expect(screen.getByTestId('compaction-oldest-date')).toHaveTextContent('N/A')
    })
  })

  it('"Compact now" is enabled when eligible_ops is 0 (backend handles no-op case)', async () => {
    const user = userEvent.setup()
    stubCompaction({ get_compaction_status: () => emptyStatus })

    render(<CompactionCard />)

    await user.click(screen.getByText(TITLE))

    await waitFor(() => {
      expect(screen.getByTestId('compaction-total-ops')).toHaveTextContent('42')
    })

    const compactBtn = screen.getByRole('button', { name: /Compact now/i })
    expect(compactBtn).not.toBeDisabled()
  })

  it('"Compact now" is enabled when eligible_ops > 0', async () => {
    const user = userEvent.setup()
    stubCompaction()

    render(<CompactionCard />)
    await user.click(screen.getByRole('button', { name: TITLE }))

    await waitFor(() => {
      expect(screen.getByTestId('compaction-eligible-ops')).toHaveTextContent('300')
    })

    const compactBtn = screen.getByRole('button', { name: /Compact now/i })
    expect(compactBtn).not.toBeDisabled()
  })

  it('clicking "Compact now" opens confirm dialog', async () => {
    const user = userEvent.setup()
    stubCompaction()

    render(<CompactionCard />)
    await user.click(screen.getByRole('button', { name: TITLE }))

    await waitFor(() => {
      expect(screen.getByTestId('compaction-eligible-ops')).toHaveTextContent('300')
    })

    await user.click(screen.getByRole('button', { name: /Compact now/i }))

    expect(screen.getByText('Compact op log?')).toBeInTheDocument()
  })

  it('confirm dialog shows warning text with op count and retention days', async () => {
    const user = userEvent.setup()
    stubCompaction()

    render(<CompactionCard />)
    await user.click(screen.getByRole('button', { name: TITLE }))

    await waitFor(() => {
      expect(screen.getByTestId('compaction-eligible-ops')).toHaveTextContent('300')
    })

    await user.click(screen.getByRole('button', { name: /Compact now/i }))

    expect(
      screen.getByText(/This will permanently delete 300 operations older than 90 days/),
    ).toBeInTheDocument()
    expect(screen.getByText(/This cannot be undone/)).toBeInTheDocument()
  })

  // `compaction.confirmDescription`/`compaction.success` interpolated
  // {{count}} with no _one/_other plural forms, so eligible_ops === 1 showed
  // "delete 1 operations older than..." / "Compacted 1 operations".
  it('uses singular wording in the confirm dialog when eligible_ops is 1', async () => {
    const user = userEvent.setup()
    stubCompaction({ get_compaction_status: () => ({ ...defaultStatus, eligible_ops: 1 }) })

    render(<CompactionCard />)
    await user.click(screen.getByRole('button', { name: TITLE }))

    await waitFor(() => {
      expect(screen.getByTestId('compaction-eligible-ops')).toHaveTextContent('1')
    })

    await user.click(screen.getByRole('button', { name: /Compact now/i }))

    expect(
      screen.getByText(
        'This will permanently delete 1 operation older than 90 days. The original data in this operation will be lost. This cannot be undone.',
      ),
    ).toBeInTheDocument()
  })

  it('uses singular wording in the success toast when exactly 1 operation is compacted', async () => {
    const user = userEvent.setup()
    stubCompactionRun(
      { ...defaultStatus, eligible_ops: 1 },
      () => ({ ops_deleted: 1 }),
      emptyStatus,
    )

    render(<CompactionCard />)
    await user.click(screen.getByRole('button', { name: TITLE }))

    await waitFor(() => {
      expect(screen.getByTestId('compaction-eligible-ops')).toHaveTextContent('1')
    })

    await user.click(screen.getByRole('button', { name: /Compact now/i }))
    await user.click(screen.getByRole('button', { name: /^Compact$/i }))

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('Compacted 1 operation')
    })
  })

  it('confirming calls compactOpLog and shows success toast', async () => {
    const user = userEvent.setup()
    stubCompactionRun(defaultStatus, () => ({ ops_deleted: 300 }), emptyStatus)

    render(<CompactionCard />)
    await user.click(screen.getByRole('button', { name: TITLE }))

    await waitFor(() => {
      expect(screen.getByTestId('compaction-eligible-ops')).toHaveTextContent('300')
    })

    // Open confirm dialog
    await user.click(screen.getByRole('button', { name: /Compact now/i }))

    // Click Compact button in dialog
    await user.click(screen.getByRole('button', { name: /^Compact$/i }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('compact_op_log_cmd', { retentionDays: 90 })
    })

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('300'))
    })
  })

  it('shows error toast when compaction fails', async () => {
    const user = userEvent.setup()
    stubCompaction({
      compact_op_log_cmd: () => Promise.reject(new Error('compact failed')),
    })

    render(<CompactionCard />)
    await user.click(screen.getByRole('button', { name: TITLE }))

    await waitFor(() => {
      expect(screen.getByTestId('compaction-eligible-ops')).toHaveTextContent('300')
    })

    // Open confirm dialog
    await user.click(screen.getByRole('button', { name: /Compact now/i }))

    // Click Compact button
    await user.click(screen.getByRole('button', { name: /^Compact$/i }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to compact op log')
    })
  })

  it('a failed load says so in the card, once, and Retry loads the stats', async () => {
    let failing = true
    stubCompaction({
      get_compaction_status: () =>
        failing ? Promise.reject(new Error('load failed')) : defaultStatus,
    })
    const user = userEvent.setup()
    const { container } = render(<CompactionCard />)
    await user.click(screen.getByRole('button', { name: TITLE }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Failed to load compaction status')
    expect(screen.queryByRole('button', { name: 'Compact now' })).not.toBeInTheDocument()
    expect(toast.error).not.toHaveBeenCalled()
    expect(await axe(container)).toHaveNoViolations()

    failing = false
    await user.click(within(alert).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('compaction-total-ops')).toHaveTextContent('1500')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('a failed refresh after a compaction replaces the stats it made stale', async () => {
    let compacted = false
    stubCompaction({
      get_compaction_status: () =>
        compacted ? Promise.reject(new Error('load failed')) : defaultStatus,
      compact_op_log_cmd: () => {
        compacted = true
        return { ops_deleted: 300 }
      },
    })
    const user = userEvent.setup()
    render(<CompactionCard />)
    await expandCard(user)
    await user.click(screen.getByRole('button', { name: 'Compact now' }))
    await user.click(await screen.findByRole('button', { name: 'Compact' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load compaction status')
    expect(screen.queryByTestId('compaction-total-ops')).not.toBeInTheDocument()
  })

  it('logs warning when fetchStatus rejects', async () => {
    const err = new Error('load failed')
    stubCompaction({ get_compaction_status: () => Promise.reject(err) })

    const user = userEvent.setup()
    render(<CompactionCard />)

    // Expand to trigger visible loading
    await user.click(screen.getByText(TITLE))

    await waitFor(() => {
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
        'CompactionCard',
        'getCompactionStatus failed',
        undefined,
        err,
      )
    })
  })

  it('logs error when handleCompact rejects', async () => {
    const err = new Error('compact failed')
    const user = userEvent.setup()
    stubCompaction({ compact_op_log_cmd: () => Promise.reject(err) })

    render(<CompactionCard />)
    await user.click(screen.getByRole('button', { name: TITLE }))

    await waitFor(() => {
      expect(screen.getByTestId('compaction-eligible-ops')).toHaveTextContent('300')
    })

    // Open confirm dialog
    await user.click(screen.getByRole('button', { name: /Compact now/i }))

    // Click Compact button
    await user.click(screen.getByRole('button', { name: /^Compact$/i }))

    await waitFor(() => {
      expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
        'CompactionCard',
        'compaction failed',
        undefined,
        err,
      )
    })

    // Regression guard — toast still fires.
    expect(toast.error).toHaveBeenCalledWith('Failed to compact op log')
  })

  // Destructive dialogs must not compact on a reflex Enter on open.
  it('reflex Enter on compact confirm dialog dismisses without calling compactOpLog', async () => {
    const user = userEvent.setup()
    stubCompaction()

    render(<CompactionCard />)
    await user.click(screen.getByRole('button', { name: TITLE }))

    await waitFor(() => {
      expect(screen.getByTestId('compaction-eligible-ops')).toHaveTextContent('300')
    })

    // Open the destructive confirm dialog.
    await user.click(screen.getByRole('button', { name: /Compact now/i }))
    expect(screen.getByText('Compact op log?')).toBeInTheDocument()

    // Cancel is auto-focused — reflex Enter dismisses without firing the action.
    await user.keyboard('{Enter}')

    await waitFor(() => {
      expect(screen.queryByText('Compact op log?')).not.toBeInTheDocument()
    })

    expect(mockedInvoke).not.toHaveBeenCalledWith('compact_op_log_cmd', expect.anything())
  })

  it('cancel button closes confirm dialog without compacting', async () => {
    const user = userEvent.setup()
    stubCompaction()

    render(<CompactionCard />)
    await user.click(screen.getByRole('button', { name: TITLE }))

    await waitFor(() => {
      expect(screen.getByTestId('compaction-eligible-ops')).toHaveTextContent('300')
    })

    // Open confirm dialog
    await user.click(screen.getByRole('button', { name: /Compact now/i }))
    expect(screen.getByText('Compact op log?')).toBeInTheDocument()

    // Click Cancel
    await user.click(screen.getByRole('button', { name: /Cancel/i }))

    // Dialog should close
    expect(screen.queryByText('Compact op log?')).not.toBeInTheDocument()

    // compactOpLog should NOT have been called
    expect(mockedInvoke).not.toHaveBeenCalledWith('compact_op_log_cmd', expect.anything())
  })

  it('toggles collapse state', async () => {
    const user = userEvent.setup()
    stubCompaction({ get_compaction_status: () => emptyStatus })

    render(<CompactionCard />)

    expect(screen.queryByTestId('compaction-total-ops')).not.toBeInTheDocument()

    // Expand
    await user.click(screen.getByText(TITLE))

    await waitFor(() => {
      expect(screen.getByTestId('compaction-total-ops')).toBeInTheDocument()
    })

    // Collapse
    await user.click(screen.getByText(TITLE))

    expect(screen.queryByTestId('compaction-total-ops')).not.toBeInTheDocument()
  })

  it('has no a11y violations when expanded with stats', async () => {
    const user = userEvent.setup()
    stubCompaction()

    const { container } = render(<CompactionCard />)
    await expandCard(user)

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations when collapsed', async () => {
    stubCompaction()

    const { container } = render(<CompactionCard />)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('get_compaction_status')
    })

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // History opens on the operations, not on a red destructive button:
  // the card stays collapsed even when there are ops it could remove.
  describe('collapsed by default', () => {
    it('keeps Compact now hidden after a status with eligible ops loads', async () => {
      const user = userEvent.setup()
      const pending = deferred<CommandReturns['get_compaction_status']>()
      stubCompaction({ get_compaction_status: () => pending.promise })

      render(<CompactionCard />)
      await act(async () => {
        pending.resolve(defaultStatus)
      })

      expect(screen.getByRole('button', { name: TITLE })).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByRole('button', { name: /Compact now/i })).not.toBeInTheDocument()

      // The status had loaded: expanding shows it without another fetch.
      await user.click(screen.getByRole('button', { name: TITLE }))
      expect(screen.getByTestId('compaction-eligible-ops')).toHaveTextContent('300')
      expect(mockedInvoke).toHaveBeenCalledTimes(1)
    })
  })
})
