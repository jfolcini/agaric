/**
 * Tests for StatusPanel component.
 *
 * Validates:
 *  - Calls get_status on mount
 *  - Renders all 6 metrics, the two sync-engine miss counters among them
 *  - Polls every 5 seconds (uses fake timers)
 *  - Cleans up interval on unmount
 *  - a11y compliance
 *  - Error/panic section renders when counts > 0 and hides when all zero
 *  - High-water marks displayed under queue depth cards
 *  - Health color classes applied based on queue depth (green/default/amber)
 *  - Each metric label opens its explanation on click or Enter
 *  - SyncStatusCard: sync state and metrics once a device is paired, nothing before
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  type CommandReturns,
  mockInvokeCommands,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import { StatusPanel, SyncStatusCard } from '@/components/agenda/StatusPanel'
import { t } from '@/lib/i18n'
import { useSpaceStore } from '@/stores/space'

// Mock DeviceManagement to prevent its own IPC calls from interfering
vi.mock('@/components/peers/DeviceManagement', () => ({
  DeviceManagement: () => <div data-testid="device-management">Device ID: mock-device</div>,
}))

// Controllable sync store state for tests that need non-default values.
const { mockSyncStoreState } = vi.hoisted(() => ({
  mockSyncStoreState: {
    state: 'idle' as string,
    error: null as string | null,
    peers: [] as Array<{ peer_id?: string; peerId?: string }>,
    lastSyncedAt: null as string | null,
    exportRefusedSpaces: [] as string[],
  },
}))

vi.mock('@/stores/sync', () => ({
  useSyncStore: (selector: (s: typeof mockSyncStoreState) => unknown) =>
    selector(mockSyncStoreState),
}))

const mockedInvoke = vi.mocked(invoke)

function stubInvoke(handlers: Readonly<TypedInvokeHandlers>): void {
  mockedInvoke.mockImplementation(mockInvokeCommands(handlers))
}

/**
 * What `get_status` actually resolves with.
 *
 * This fixture used to carry four fields. `StatusInfo` has thirty-odd,
 * all of them required: the panel's `?? 0` defaults for `fg_high_water`,
 * `bg_high_water` and `bg_dropped` can never fire against the real backend,
 * and the tests that pinned them were pinning a response nothing sends. The
 * counters below are zeroed so every assertion that read a defaulted `0` still
 * reads `0`; `retry_queue_pending` is genuinely nullable, so it stays `null`
 * and keeps `BoundedStalenessNotice`'s live `?? 0` branch covered.
 */
const mockStatus: CommandReturns['get_status'] = {
  foreground_queue_depth: 3,
  background_queue_depth: 7,
  total_ops_dispatched: 42,
  total_background_dispatched: 15,
  fg_high_water: 0,
  bg_high_water: 0,
  fg_errors: 0,
  bg_errors: 0,
  fg_apply_dropped: 0,
  fg_apply_dropped_persisted: 0,
  bg_dropped: 0,
  bg_dropped_global: 0,
  bg_deduped: 0,
  fg_full_waits: 0,
  bg_full_waits: 0,
  retry_queue_persist_errors: 0,
  retry_queue_giveup_total: 0,
  last_materialize_at: null,
  time_since_last_materialize_secs: null,
  total_ops_in_log: null,
  sync_peer_failure_counts: [],
  retry_queue_pending: null,
  retry_persist_apply_op: 0,
  retry_persist_cache: 0,
  retry_persist_cache_global: 0,
  retry_persist_capped: 0,
  sql_only_fallback_count: 0,
  descendant_fanout_dropped: 0,
  snapshot_fallback_count: 0,
  snapshot_fallback_last: null,
  audit_ingest_deferred: 0,
  audit_ingest_stalls: 0,
  audit_ingest_out_of_order: 0,
  audit_ingest_last_stall: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  // Reset sync store to defaults
  mockSyncStoreState.state = 'idle'
  mockSyncStoreState.error = null
  mockSyncStoreState.peers = []
  mockSyncStoreState.lastSyncedAt = null
  mockSyncStoreState.exportRefusedSpaces = []
  useSpaceStore.setState({ availableSpaces: [] })
})

/** The counters are folded until asked for. */
function openDetails() {
  fireEvent.click(screen.getByRole('button', { name: `Expand ${t('status.details')}` }))
}

describe('StatusPanel', () => {
  describe('the sentence', () => {
    const quiet = { ...mockStatus, foreground_queue_depth: 0, background_queue_depth: 0 }

    it.each([
      ['Everything is up to date.', {}],
      [
        'Working through 12 changes.',
        { foreground_queue_depth: 3, background_queue_depth: 5, retry_queue_pending: 4 },
      ],
      ['Working through 1 change.', { retry_queue_pending: 1 }],
      [
        '3 changes may not reach your other devices. Run the check.',
        { foreground_queue_depth: 9, sql_only_fallback_count: 2, descendant_fanout_dropped: 1 },
      ],
    ])('says %j', async (sentence, counters) => {
      stubInvoke({ get_status: () => ({ ...quiet, ...counters }) })
      render(<StatusPanel />)
      const said = await screen.findByTestId('status-sentence')
      expect(said).toHaveTextContent(sentence)
      expect(said).toHaveRole('status')
    })

    it('comes first, then the check, then the counters, folded', async () => {
      stubInvoke({ get_status: () => mockStatus })
      const { container } = render(<StatusPanel>the check</StatusPanel>)
      await screen.findByTestId('status-sentence')
      expect(container).toHaveTextContent(
        /^Working through 10 changes\.the checkDetails for a bug report$/,
      )
    })

    it.each([
      ['an error', { fg_errors: 1 }, []],
      ['a space held back', {}, ['SPACE_HOME']],
    ])('leaves the word to the alert after %s', async (_what, counters, refused) => {
      mockSyncStoreState.exportRefusedSpaces = refused
      stubInvoke({ get_status: () => ({ ...quiet, ...counters }) })
      render(<StatusPanel />)
      await screen.findByRole('button', { name: `Expand ${t('status.details')}` })
      expect(screen.queryByTestId('status-sentence')).not.toBeInTheDocument()
    })

    it('says beside an alert that changes may not reach other devices', async () => {
      stubInvoke({ get_status: () => ({ ...quiet, bg_errors: 1, sql_only_fallback_count: 3 }) })
      render(<StatusPanel />)
      expect(await screen.findByTestId('status-sentence')).toHaveTextContent(
        '3 changes may not reach your other devices. Run the check.',
      )
      expect(screen.getByRole('alert')).toBeInTheDocument()
    })
  })

  it('calls get_status on mount', async () => {
    stubInvoke({ get_status: () => mockStatus })

    render(<StatusPanel />)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('get_status')
    })
  })

  it('renders all 6 metrics', async () => {
    stubInvoke({ get_status: () => mockStatus })

    render(<StatusPanel />)

    await screen.findByTestId('status-sentence')
    openDetails()

    expect(await screen.findByText('3')).toBeInTheDocument()
    expect(screen.getByText('7')).toBeInTheDocument()
    expect(screen.getByText('57')).toBeInTheDocument() // total_ops_dispatched (42) + total_background_dispatched (15)
    expect(screen.getByText('15')).toBeInTheDocument()

    // Labels
    expect(screen.getByText('Foreground queue')).toBeInTheDocument()
    expect(screen.getByText('Background queue')).toBeInTheDocument()
    expect(screen.getByText('Ops processed')).toBeInTheDocument()
    expect(screen.getByText('Background dispatched')).toBeInTheDocument()
  })

  // A write that missed the sync engine never reaches the user's other
  // devices, so its counters sit with the others instead of only in the log.
  it('shows the two counts of writes the sync engine missed', async () => {
    stubInvoke({
      get_status: () => ({
        ...mockStatus,
        sql_only_fallback_count: 5,
        descendant_fanout_dropped: 2,
      }),
    })

    render(<StatusPanel />)

    await screen.findByTestId('status-sentence')
    openDetails()

    const card = async (label: string) =>
      within((await screen.findByText(label)).closest('.status-metric') as HTMLElement)
    expect((await card('Writes the sync engine missed')).getByText('5')).toBeInTheDocument()
    expect((await card('Cascades the sync engine missed')).getByText('2')).toBeInTheDocument()
  })

  it('leaves sync status to SyncStatusCard (#5629)', async () => {
    // Paired, so a sync card inside the panel would render.
    mockSyncStoreState.peers = [{ peer_id: 'P1' }]
    stubInvoke({ get_status: () => mockStatus })
    render(<StatusPanel />)
    await screen.findByTestId('status-sentence')

    expect(screen.queryByTestId('sync-panel-title')).not.toBeInTheDocument()
  })

  // The panel is the body of Settings › App health, whose `<h1>` belongs
  // to SettingsView; a second one would announce two page headings.
  it('renders no page heading of its own', async () => {
    stubInvoke({ get_status: () => mockStatus })

    render(<StatusPanel />)

    expect(await screen.findByTestId('status-sentence')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument()
  })

  describe('polling with fake timers', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('polls every 5 seconds', async () => {
      stubInvoke({ get_status: () => mockStatus })

      await act(async () => {
        render(<StatusPanel />)
      })

      // Initial call
      expect(mockedInvoke).toHaveBeenCalledTimes(1)

      // Advance 5 seconds — should trigger second call
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })

      expect(mockedInvoke).toHaveBeenCalledTimes(2)

      // Advance another 5 seconds
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })

      expect(mockedInvoke).toHaveBeenCalledTimes(3)
    })

    it('cleans up interval on unmount', async () => {
      stubInvoke({ get_status: () => mockStatus })

      let unmountFn: (() => void) | undefined
      await act(async () => {
        const { unmount } = render(<StatusPanel />)
        unmountFn = unmount
      })

      expect(mockedInvoke).toHaveBeenCalledTimes(1)

      unmountFn?.()

      // Advance time — should NOT trigger more calls
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10000)
      })

      expect(mockedInvoke).toHaveBeenCalledTimes(1)
    })

    it('updates metrics when polled data changes', async () => {
      const updatedStatus: CommandReturns['get_status'] = {
        ...mockStatus,
        foreground_queue_depth: 10,
        background_queue_depth: 20,
        total_ops_dispatched: 100,
        total_background_dispatched: 50,
      }
      // The mount load and the first poll must answer DIFFERENTLY, which the
      // positional `…Once` queue this replaced expressed by call order alone.
      // Keyed on the command, the order is explicit instead.
      let polls = 0
      stubInvoke({
        get_status: () => (polls++ === 0 ? mockStatus : updatedStatus),
      })

      await act(async () => {
        render(<StatusPanel />)
      })
      openDetails()

      // Initial values
      expect(screen.getByText('3')).toBeInTheDocument()

      // Advance timer to trigger poll
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })

      // Updated values
      expect(screen.getByText('10')).toBeInTheDocument()
      expect(screen.getByText('20')).toBeInTheDocument()
      expect(screen.getByText('150')).toBeInTheDocument() // 100 + 50
      expect(screen.getByText('50')).toBeInTheDocument()
    })
  })

  it('has no a11y violations', async () => {
    stubInvoke({ get_status: () => mockStatus })

    const { container } = render(<StatusPanel />)

    await screen.findByTestId('status-sentence')
    openDetails()

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('handles error from getStatus without crashing', async () => {
    stubInvoke({ get_status: () => Promise.reject(new Error('network failure')) })

    render(<StatusPanel />)

    // Should show error message
    await waitFor(() => {
      expect(screen.getByText('Failed to load status')).toBeInTheDocument()
    })
    // Metrics should not render since status is still null
    expect(screen.queryByTestId('status-sentence')).not.toBeInTheDocument()
  })

  it('shows error alongside status when poll fails after initial success', async () => {
    vi.useFakeTimers()

    // Initial load succeeds, the poll that follows fails. Keyed on call order
    // inside the handler rather than on the positional `…Once` queue.
    let polls = 0
    stubInvoke({
      get_status: () => (polls++ === 0 ? mockStatus : Promise.reject(new Error('poll failed'))),
    })

    await act(async () => {
      render(<StatusPanel />)
    })
    openDetails()

    // Status metrics should be visible
    expect(screen.getByText('3')).toBeInTheDocument()
    expect(screen.getByText('Foreground queue')).toBeInTheDocument()

    // No error initially
    expect(screen.queryByText('Failed to load status')).not.toBeInTheDocument()

    // Advance to trigger poll
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })

    // Error should now be visible alongside the status metrics
    expect(screen.getByText('Failed to load status')).toBeInTheDocument()
    expect(screen.getByText('Foreground queue')).toBeInTheDocument()

    vi.useRealTimers()
  })

  // The panel used to carry `fg_panics` / `bg_panics` alongside the
  // error counts. Those counters were deleted — `panic = "abort"` in the
  // release profile guarantees they read zero in a shipped build — so a panic
  // that a debug build can still observe now surfaces as an error here.
  describe('error section', () => {
    it('renders when error counts are non-zero', async () => {
      stubInvoke({
        get_status: () => ({
          ...mockStatus,
          fg_errors: 2,
          bg_errors: 3,
          fg_high_water: 0,
          bg_high_water: 0,
        }),
      })

      render(<StatusPanel />)

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('2 foreground errors, 3 background errors')
      // Beside the counts' live region, not in it, or it is read twice.
      expect(alert.closest('[role="status"]')).toBeNull()
    })

    it('renders singular form for count of 1', async () => {
      stubInvoke({
        get_status: () => ({
          ...mockStatus,
          fg_errors: 1,
          bg_errors: 1,
          fg_high_water: 0,
          bg_high_water: 0,
        }),
      })

      render(<StatusPanel />)

      expect(await screen.findByText('1 foreground error, 1 background error')).toBeInTheDocument()
    })

    it('is hidden when all error counts are zero', async () => {
      stubInvoke({
        get_status: () => ({
          ...mockStatus,
          fg_errors: 0,
          bg_errors: 0,
          fg_high_water: 0,
          bg_high_water: 0,
        }),
      })

      render(<StatusPanel />)

      await screen.findByTestId('status-sentence')
      expect(screen.queryByText(/foreground error/)).not.toBeInTheDocument()
      expect(screen.queryByText(/background error/)).not.toBeInTheDocument()
    })

    it('is hidden for the base status, whose error counters are zero', async () => {
      // This case used to omit the error fields entirely and lean on
      // the component's `?? 0`. `StatusInfo` requires them, so the backend
      // always sends a number; zero is the shape it sends when nothing failed.
      stubInvoke({ get_status: () => mockStatus })

      render(<StatusPanel />)

      await screen.findByTestId('status-sentence')
      expect(screen.queryByText(/foreground error/)).not.toBeInTheDocument()
    })

    it('shows cache staleness warning when bgErrors > 0', async () => {
      stubInvoke({
        get_status: () => ({
          ...mockStatus,
          fg_errors: 0,
          bg_errors: 3,
          fg_high_water: 0,
          bg_high_water: 0,
        }),
      })

      render(<StatusPanel />)

      expect(await screen.findByText('3 background errors')).toBeInTheDocument()
      expect(
        screen.getByText('Cache data may be stale. Restart the app to retry.'),
      ).toBeInTheDocument()
    })
  })

  describe('bounded-staleness notice (#2471)', () => {
    it('renders when a background rebuild dropped and retry rows are pending', async () => {
      stubInvoke({
        get_status: () => ({
          ...mockStatus,
          bg_dropped: 4,
          retry_queue_pending: 2,
        }),
      })

      render(<StatusPanel />)

      expect(
        await screen.findByText(
          '2 background cache rebuilds pending — search, agenda, and counts may be briefly stale.',
        ),
      ).toBeInTheDocument()
      const notice = screen.getByTestId('status-panel-stale')
      expect(notice).toHaveAttribute('role', 'status')
      expect(notice.parentElement?.closest('[role="status"]')).toBeNull()
    })

    it('renders the singular form for a single pending rebuild', async () => {
      stubInvoke({
        get_status: () => ({
          ...mockStatus,
          bg_dropped: 1,
          retry_queue_pending: 1,
        }),
      })

      render(<StatusPanel />)

      expect(
        await screen.findByText(
          '1 background cache rebuild pending — search, agenda, and counts may be briefly stale.',
        ),
      ).toBeInTheDocument()
    })

    it('is hidden when a drop occurred but the retry queue has drained', async () => {
      // bg_dropped is monotonic since boot; once the queue drains the notice
      // must clear rather than stay lit on the stale counter.
      stubInvoke({
        get_status: () => ({
          ...mockStatus,
          bg_dropped: 4,
          retry_queue_pending: 0,
        }),
      })

      render(<StatusPanel />)

      await screen.findByTestId('status-sentence')
      expect(screen.queryByTestId('status-panel-stale')).not.toBeInTheDocument()
    })

    it('is hidden when rows are pending but no background drop occurred', async () => {
      stubInvoke({
        get_status: () => ({
          ...mockStatus,
          bg_dropped: 0,
          retry_queue_pending: 5,
        }),
      })

      render(<StatusPanel />)

      await screen.findByTestId('status-sentence')
      expect(screen.queryByTestId('status-panel-stale')).not.toBeInTheDocument()
    })

    // `retry_queue_pending` is the nullable half of the pair: with rows
    // dropped, a null pending count coalesces to 0 and the notice stays
    // hidden. Rows dropped is what makes this pin the coalesce — with
    // `bg_dropped: 0` the notice short-circuits before reading it.
    it('is hidden when rows dropped but the pending count is null', async () => {
      stubInvoke({
        get_status: () => ({ ...mockStatus, bg_dropped: 4, retry_queue_pending: null }),
      })

      render(<StatusPanel />)

      await screen.findByTestId('status-sentence')
      expect(screen.queryByTestId('status-panel-stale')).not.toBeInTheDocument()
    })
  })

  describe('high-water marks', () => {
    it('displays peak values under queue depth cards', async () => {
      stubInvoke({
        get_status: () => ({
          ...mockStatus,
          fg_high_water: 15,
          bg_high_water: 22,
          fg_errors: 0,
          bg_errors: 0,
        }),
      })

      render(<StatusPanel />)

      await screen.findByTestId('status-sentence')
      openDetails()

      expect(await screen.findByText(/Peak: 15/)).toBeInTheDocument()
      expect(screen.getByText(/Peak: 22/)).toBeInTheDocument()
    })

    // Was "when high-water fields are undefined". They are required
    // on `StatusInfo`; a quiet queue reports zero, which is what this pins.
    it('shows Peak: 0 when the high-water marks are zero', async () => {
      stubInvoke({ get_status: () => mockStatus })

      render(<StatusPanel />)

      await screen.findByTestId('status-sentence')
      openDetails()

      await screen.findByText('Foreground queue')
      const peaks = screen.getAllByText(/Peak: 0/)
      expect(peaks).toHaveLength(2)
    })
  })

  describe('health color classes', () => {
    // An empty queue is the normal state, so it gets no accent.
    it('applies no accent when queue depth is 0', async () => {
      stubInvoke({
        get_status: () => ({
          ...mockStatus,
          foreground_queue_depth: 0,
          background_queue_depth: 0,
          total_ops_dispatched: 5,
          total_background_dispatched: 3,
          fg_high_water: 0,
          bg_high_water: 0,
          fg_errors: 0,
          bg_errors: 0,
        }),
      })

      const { container } = render(<StatusPanel />)

      await screen.findByTestId('status-sentence')
      openDetails()

      await screen.findByText('Foreground queue')
      const metricCards = container.querySelectorAll('.status-metric')
      expect(metricCards).toHaveLength(6)
      for (const card of [metricCards[0], metricCards[1]]) {
        expect(card?.className).not.toContain('border-status-')
        expect(card?.className).not.toContain('text-status-')
      }
    })

    it('applies no health accent for queue depth 1-10', async () => {
      // mockStatus has fg=3, bg=7 — both in the 1-10 range
      stubInvoke({ get_status: () => mockStatus })

      const { container } = render(<StatusPanel />)

      await screen.findByTestId('status-sentence')
      openDetails()

      await screen.findByText('Foreground queue')
      const metricCards = container.querySelectorAll('.status-metric')
      expect(metricCards[0]?.className).not.toContain('border-status-done')
      expect(metricCards[0]?.className).not.toContain('border-status-pending')
      expect(metricCards[1]?.className).not.toContain('border-status-done')
      expect(metricCards[1]?.className).not.toContain('border-status-pending')
    })

    it('applies amber accent when queue depth exceeds 10', async () => {
      stubInvoke({
        get_status: () => ({
          ...mockStatus,
          foreground_queue_depth: 15,
          background_queue_depth: 25,
          total_ops_dispatched: 5,
          total_background_dispatched: 3,
          fg_high_water: 15,
          bg_high_water: 25,
          fg_errors: 0,
          bg_errors: 0,
        }),
      })

      const { container } = render(<StatusPanel />)

      await screen.findByTestId('status-sentence')
      openDetails()

      await screen.findByText('Foreground queue')
      const metricCards = container.querySelectorAll('.status-metric')
      expect(metricCards[0]?.className).toContain('border-status-pending')
      expect(metricCards[0]?.className).toContain('text-status-pending-foreground')
      expect(metricCards[1]?.className).toContain('border-status-pending')
      expect(metricCards[1]?.className).toContain('text-status-pending-foreground')
    })
  })

  describe('counter explanations (#6895)', () => {
    it('opens a counter explanation on click, named by its label', async () => {
      const user = userEvent.setup()
      stubInvoke({ get_status: () => mockStatus })

      render(<StatusPanel />)

      await screen.findByTestId('status-sentence')
      openDetails()

      await user.click(await screen.findByRole('button', { name: 'Writes the sync engine missed' }))

      const info = await screen.findByRole('dialog', { name: 'Writes the sync engine missed' })
      expect(info).toHaveTextContent(t('status.sqlOnlyFallbackInfo'))
    })

    it('opens with Enter and closes with Escape, back on its label', async () => {
      const user = userEvent.setup()
      stubInvoke({ get_status: () => mockStatus })

      render(<StatusPanel />)

      await screen.findByTestId('status-sentence')
      openDetails()

      const label = await screen.findByRole('button', { name: 'Foreground queue' })
      label.focus()
      await user.keyboard('{Enter}')
      expect(await screen.findByRole('dialog', { name: 'Foreground queue' })).toHaveTextContent(
        t('status.foregroundQueueInfo'),
      )

      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(label).toHaveFocus()
    })

    it('makes every counter label an explanation trigger', async () => {
      stubInvoke({ get_status: () => mockStatus })

      render(<StatusPanel />)

      await screen.findByTestId('status-sentence')
      openDetails()

      await screen.findByRole('button', { name: 'Foreground queue' })
      const terms = screen.getAllByRole('term')
      expect(terms.map((term) => within(term).getByRole('button').textContent)).toEqual([
        'Foreground queue',
        'Background queue',
        'Ops processed',
        'Background dispatched',
        'Writes the sync engine missed',
        'Cascades the sync engine missed',
      ])
    })

    it('has no a11y violations with an explanation open', async () => {
      const user = userEvent.setup()
      stubInvoke({ get_status: () => mockStatus })

      const { container } = render(<StatusPanel />)

      await screen.findByTestId('status-sentence')
      openDetails()

      await user.click(await screen.findByRole('button', { name: 'Background queue' }))
      // The explanation is portalled out of the panel.
      const info = await screen.findByRole('dialog', { name: 'Background queue' })
      expect(await axe(container)).toHaveNoViolations()
      expect(await axe(info)).toHaveNoViolations()
    })
  })

  describe('Last synced display', () => {
    it('shows relative time when lastSyncedAt is set', async () => {
      mockSyncStoreState.peers = [{ peer_id: 'peer-1' }]
      mockSyncStoreState.lastSyncedAt = new Date(Date.now() - 5 * 60 * 1000).toISOString()

      render(<SyncStatusCard />)

      // formatRelativeTime (i18n) resolves sidebar.minutesAgo -> "5m ago"
      const lastSyncedEl = document.querySelector('.sync-last-synced')
      expect(lastSyncedEl?.textContent).toBe('5m ago')
    })

    it('shows "--" when lastSyncedAt is null', async () => {
      mockSyncStoreState.peers = [{ peer_id: 'peer-1' }]
      mockSyncStoreState.lastSyncedAt = null

      render(<SyncStatusCard />)

      const lastSyncedEl = document.querySelector('.sync-last-synced')
      expect(lastSyncedEl?.textContent).toBe('--')
    })

    describe('with a fake clock', () => {
      beforeEach(() => {
        vi.useFakeTimers()
      })

      afterEach(() => {
        vi.useRealTimers()
      })

      it('ages the relative time as time passes', () => {
        mockSyncStoreState.peers = [{ peer_id: 'peer-1' }]
        mockSyncStoreState.lastSyncedAt = new Date().toISOString()

        render(<SyncStatusCard />)
        const lastSyncedEl = document.querySelector('.sync-last-synced')
        expect(lastSyncedEl?.textContent).toBe(t('sidebar.justNow'))

        act(() => {
          vi.advanceTimersByTime(5 * 60_000)
        })
        expect(lastSyncedEl?.textContent).toBe(t('sidebar.minutesAgo', { count: 5 }))
      })
    })
  })

  // The sync card left App health for the top of Sync & devices.
  describe('SyncStatusCard', () => {
    // With nothing paired, the device list's empty state says so.
    it('renders nothing when no device is paired', () => {
      const { container } = render(<SyncStatusCard />)
      expect(container).toBeEmptyDOMElement()
    })

    it('shows sync state indicator when peers exist', async () => {
      mockSyncStoreState.peers = [{ peer_id: 'P1' }]
      mockSyncStoreState.state = 'idle'
      render(<SyncStatusCard />)
      expect(screen.getByText('Idle')).toBeInTheDocument()
    })

    // The full Sync panel (state dot, error, peer count, ops
    // metrics) was permanently unreachable dead UI because store `peers`
    // was always `[]`. With the store wired to the backend, peers existing
    // must render it.
    it('renders the full Sync panel when peers exist (#1076)', async () => {
      mockSyncStoreState.peers = [{ peer_id: 'P1' }]
      mockSyncStoreState.state = 'idle'
      const { container } = render(<SyncStatusCard />)

      expect(container.querySelector('.sync-panel-details')).toBeInTheDocument()
      expect(container.querySelector('.sync-state-dot')).toBeInTheDocument()

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })

    it('shows sync error message when error is set', async () => {
      mockSyncStoreState.peers = [{ peer_id: 'P1' }]
      mockSyncStoreState.state = 'error'
      mockSyncStoreState.error = 'Connection lost'
      render(<SyncStatusCard />)
      expect(screen.getByText('Connection lost')).toBeInTheDocument()
      // The sync error must be a live region so screen readers announce it.
      const alert = screen.getByRole('alert')
      expect(alert).toHaveTextContent('Connection lost')
      expect(alert).toHaveClass('sync-panel-error')
    })

    // An away device is no failure: a neutral line naming it and its
    // own last sync, never the red alert.
    describe('waiting for an away device', () => {
      afterEach(() => {
        Object.assign(mockSyncStoreState, { waitingFor: null })
      })

      it('names the device and its last sync in a neutral line, with no alert', async () => {
        const lastSyncedAt = new Date(Date.now() - 5 * 60_000).toISOString()
        mockSyncStoreState.peers = [
          { peerId: 'P1', name: 'Pixel 8', lastSyncedAt } as { peerId: string },
        ]
        mockSyncStoreState.state = 'waiting'
        Object.assign(mockSyncStoreState, { waitingFor: 'P1' })
        const { container } = render(<SyncStatusCard />)

        expect(screen.getByText(t('status.syncWaiting'))).toBeInTheDocument()
        expect(screen.getByTestId('sync-panel-waiting')).toHaveTextContent(
          t('sync.waitingForPeer', {
            peer: 'Pixel 8',
            time: t('sidebar.minutesAgo', { count: 5 }),
          }),
        )
        expect(screen.queryByRole('alert')).toBeNull()
        expect(screen.getByTestId('sync-state-icon-waiting')).toBeInTheDocument()
        expect(container.querySelector('.sync-state-dot')).toHaveClass('bg-muted-foreground')

        const results = await axe(container)
        expect(results).toHaveNoViolations()
      })
    })

    // A space whose outbound sync is refused is named, in both cards,
    // until a report without it arrives.
    describe('a space whose outbound sync is refused', () => {
      beforeEach(() => {
        mockSyncStoreState.peers = [{ peer_id: 'P1' }]
        useSpaceStore.setState({
          availableSpaces: [
            { id: 'SPACE_WORK', name: 'Work', accent_color: null },
            { id: 'SPACE_HOME', name: 'Home', accent_color: null },
          ],
        })
      })

      it('names the space in the sync card, and clears once it exports again', async () => {
        mockSyncStoreState.exportRefusedSpaces = ['SPACE_WORK']
        const { container, rerender } = render(<SyncStatusCard />)

        const notice = screen.getByTestId('export-refused-notice')
        expect(notice).toHaveAttribute('role', 'status')
        expect(notice).toHaveTextContent(
          t('status.exportRefusedMessage', { count: 1, spaces: 'Work' }),
        )
        expect(notice).toHaveTextContent(t('status.exportRefusedHint'))
        expect(await axe(container)).toHaveNoViolations()

        mockSyncStoreState.exportRefusedSpaces = []
        rerender(<SyncStatusCard />)
        expect(screen.queryByTestId('export-refused-notice')).toBeNull()
      })

      it('names every refused space, and one this device cannot name by its id', () => {
        mockSyncStoreState.exportRefusedSpaces = ['SPACE_WORK', 'SPACE_GONE']
        render(<SyncStatusCard />)
        expect(screen.getByTestId('export-refused-notice')).toHaveTextContent(
          t('status.exportRefusedMessage', { count: 2, spaces: 'Work, SPACE_GONE' }),
        )
      })

      it('shows the same notice in App health', async () => {
        stubInvoke({ get_status: () => mockStatus })
        mockSyncStoreState.exportRefusedSpaces = ['SPACE_HOME']
        render(<StatusPanel />)
        expect(await screen.findByTestId('export-refused-notice')).toHaveTextContent(
          t('status.exportRefusedMessage', { count: 1, spaces: 'Home' }),
        )
      })

      it('shows nothing in App health while every space exports', async () => {
        stubInvoke({ get_status: () => mockStatus })
        render(<StatusPanel />)
        await screen.findByTestId('status-sentence')
        expect(screen.queryByTestId('export-refused-notice')).toBeNull()
      })
    })

    it('counts the paired devices', () => {
      mockSyncStoreState.peers = [{ peer_id: 'P1' }, { peer_id: 'P2' }]
      render(<SyncStatusCard />)
      expect(screen.getAllByRole('term').map((term) => term.textContent)).toEqual([
        'Peers',
        'Last synced',
      ])
      expect(document.querySelector('.sync-peer-count')?.textContent).toBe('2')
    })

    it('shows "Syncing..." state label during active sync', async () => {
      mockSyncStoreState.peers = [{ peer_id: 'P1' }]
      mockSyncStoreState.state = 'syncing'
      render(<SyncStatusCard />)
      expect(screen.getByText('Syncing...')).toBeInTheDocument()
    })

    // Sub-fix 2: each sync state renders a distinct lucide
    // icon next to the dot so colour-blind users (and anyone glancing
    // at the panel) can tell the states apart beyond colour. The icon
    // is decorative — the text label carries the canonical state.
    //
    // The `discovering` / `pairing` icon cases were removed with
    // those (dead, never-written) SyncState members.
    describe('per-state icon', () => {
      it('renders a CheckCircle-style icon for the idle state', async () => {
        mockSyncStoreState.peers = [{ peer_id: 'P1' }]
        mockSyncStoreState.state = 'idle'
        render(<SyncStatusCard />)
        await screen.findByText('Idle')
        expect(screen.getByTestId('sync-state-icon-idle')).toBeInTheDocument()
      })

      it('renders an AlertCircle-style icon for the error state', async () => {
        mockSyncStoreState.peers = [{ peer_id: 'P1' }]
        mockSyncStoreState.state = 'error'
        mockSyncStoreState.error = 'boom'
        render(<SyncStatusCard />)
        await screen.findByText('Error')
        expect(screen.getByTestId('sync-state-icon-error')).toBeInTheDocument()
      })

      it('renders a spinning RefreshCw icon for the syncing state', async () => {
        mockSyncStoreState.peers = [{ peer_id: 'P1' }]
        mockSyncStoreState.state = 'syncing'
        render(<SyncStatusCard />)
        await screen.findByText('Syncing...')
        const icon = screen.getByTestId('sync-state-icon-syncing')
        expect(icon).toBeInTheDocument()
        expect(icon.getAttribute('class') ?? '').toContain('animate-spin')
      })
    })

    it('opens a sync counter explanation on click', async () => {
      mockSyncStoreState.peers = [{ peer_id: 'P1' }]
      mockSyncStoreState.state = 'idle'
      const user = userEvent.setup()
      render(<SyncStatusCard />)
      await user.click(screen.getByRole('button', { name: 'Last synced' }))
      expect(await screen.findByRole('dialog', { name: 'Last synced' })).toHaveTextContent(
        t('status.lastSyncedInfo'),
      )
    })
  })
})
