/**
 * Tests for BootGate component.
 *
 * startup-latency-backend Phase 2: the boot store's `invoke('list_blocks')`
 * handshake was removed; `boot()` transitions `booting → ready` as soon as
 * the space store has hydrated (`refreshAvailableSpaces()`, i.e. a
 * `list_spaces` IPC — stubbed in `beforeEach`). The `error` state is
 * reached when that hydration reports a hard failure, and can also be
 * driven externally via `useBootStore.setState({ state: 'error', ... })`,
 * which is how the render-only cases below arrange it. Tests split into:
 *  - happy path (mount → ready render)
 *  - externally-driven error render (Failed-to-start UI + a11y + retry +
 *    diagnostics)
 *
 * `boot()` never rejects (the space store records its hard failure rather
 * than throwing), so there is no invoke-rejection error-path block here.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'

vi.mock('lucide-react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('lucide-react')>()),
  AlertCircle: (props: { className?: string }) => (
    <svg data-testid="alert-circle-icon" className={props.className} />
  ),
  Loader2: (props: { className?: string }) => (
    <svg data-testid="loader-icon" className={props.className} />
  ),
  RefreshCw: (props: { className?: string }) => (
    <svg data-testid="refresh-cw-icon" className={props.className} />
  ),
}))

import { BootGate } from '@/components/pages/BootGate'
import { t } from '@/lib/i18n'
import { useBootStore } from '@/stores/boot'

/** No-op boot function to prevent the useEffect from transitioning state. */
const noopBoot = vi.fn(async () => {})

/** The store's own `boot`, for a test that runs after one that swapped in the no-op. */
const realBoot = useBootStore.getState().boot

beforeEach(() => {
  vi.clearAllMocks()
  useBootStore.setState({ state: 'booting', error: null, advice: null })
  // The real `boot()` awaits the space store's
  // `refreshAvailableSpaces()`, i.e. a `list_spaces` IPC. Only the
  // mount-and-transition test below runs the real `boot()` (the rest swap
  // in a no-op), but leaving that call unstubbed used to resolve
  // `undefined` and read as success; now it must be modelled explicitly.
  vi.mocked(invoke).mockImplementation(mockInvokeCommands({ list_spaces: () => [] }))
})

describe('BootGate', () => {
  it('calls boot() on mount and transitions to ready', async () => {
    render(
      <BootGate>
        <p>App content</p>
      </BootGate>,
    )

    // On mount the effect fires `boot()`, which awaits the stubbed
    // `list_spaces` hydration, state goes booting → ready, children render.
    await waitFor(() => {
      expect(screen.getByText('App content')).toBeInTheDocument()
    })
  })

  it('shows loading state when state is booting', () => {
    // Replace boot with a no-op so the useEffect doesn't transition state.
    useBootStore.setState({ state: 'booting', error: null, boot: noopBoot })

    render(
      <BootGate>
        <p>App content</p>
      </BootGate>,
    )

    expect(screen.getByText(/Starting Agaric/)).toBeInTheDocument()
    expect(screen.getByTestId('loader-icon')).toBeInTheDocument()
    // A quick start shows neither: `appear-late`.
    expect(screen.getByText(/Starting Agaric/).closest('.appear-late')).not.toBeNull()
    expect(screen.getByTestId('loader-icon').closest('.appear-late')).not.toBeNull()
    expect(screen.queryByText('App content')).not.toBeInTheDocument()
  })

  it('a start still going after 3 seconds says the notes are being made ready and to keep Agaric open', () => {
    vi.useFakeTimers()
    try {
      useBootStore.setState({ state: 'booting', error: null, boot: noopBoot })
      render(
        <BootGate>
          <p>App content</p>
        </BootGate>,
      )

      act(() => {
        vi.advanceTimersByTime(2_999)
      })
      expect(screen.getByText(/Starting Agaric/)).toBeInTheDocument()

      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(screen.queryByText(/Starting Agaric/)).not.toBeInTheDocument()
      expect(screen.getByRole('status')).toHaveTextContent(
        'Getting your notes ready… After an update this can take a few minutes. Keep Agaric open.',
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('a retry after a quick failure starts over: the plain text first, then the slow one 3 seconds in', () => {
    vi.useFakeTimers()
    try {
      useBootStore.setState({ state: 'booting', error: null, boot: noopBoot })
      render(
        <BootGate>
          <p>App content</p>
        </BootGate>,
      )
      act(() => {
        vi.advanceTimersByTime(1_000)
        useBootStore.setState({ state: 'error', error: 'database is locked' })
      })
      // The start that ended leaves no timer to fire after it.
      expect(vi.getTimerCount()).toBe(0)
      act(() => {
        vi.advanceTimersByTime(3_000)
        useBootStore.setState({ state: 'booting', error: null })
      })
      expect(screen.getByRole('status')).toHaveTextContent('Starting Agaric')

      act(() => {
        vi.advanceTimersByTime(3_000)
      })
      expect(screen.getByRole('status')).toHaveTextContent('Getting your notes ready')

      // The same after a start that was slow before it failed.
      act(() => {
        useBootStore.setState({ state: 'error', error: 'database is locked' })
      })
      act(() => {
        useBootStore.setState({ state: 'booting', error: null })
      })
      expect(screen.getByRole('status')).toHaveTextContent('Starting Agaric')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a backend that failed to start shows why, in place of waiting on it', async () => {
    useBootStore.setState({ boot: realBoot })
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        list_spaces: () =>
          Promise.reject(
            'state not managed for field `pool` on command `list_spaces`. You must call `.manage()` before using this command',
          ),
        get_boot_failure: () =>
          "Invalid operation: This vault's database is at version 47. The vault was not changed.",
      }),
    )

    render(
      <BootGate>
        <p>App content</p>
      </BootGate>,
    )

    const failure = await screen.findByRole('alert')
    expect(failure).toHaveTextContent(t('boot.failedToStart'))
    expect(failure).toHaveTextContent(
      "This vault's database is at version 47. The vault was not changed.",
    )
    expect(failure).not.toHaveTextContent('Invalid operation')
    expect(screen.queryByText('App content')).not.toBeInTheDocument()
  })

  it('says what to do, and keeps the message under Show details', async () => {
    const user = userEvent.setup()
    // Replace boot with a no-op so state stays 'error'.
    useBootStore.setState({ state: 'error', error: 'DB connection failed', boot: noopBoot })

    render(
      <BootGate>
        <p>App content</p>
      </BootGate>,
    )

    expect(screen.getByRole('heading', { name: t('boot.failedToStart') })).toBeInTheDocument()
    expect(screen.getByText(t('boot.failedToStartHint'))).toBeInTheDocument()
    expect(screen.queryByText(/DB connection failed/)).not.toBeInTheDocument()
    expect(screen.getByTestId('alert-circle-icon')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Retry/i })).toBeInTheDocument()
    expect(screen.queryByText('App content')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('boot-show-details'))
    expect(screen.getByText(/DB connection failed/)).toBeInTheDocument()
  })

  it('shows the advice the failure brings instead of the general one', () => {
    useBootStore.setState({
      state: 'error',
      error: t('boot.spacesLoadFailed'),
      advice: t('boot.spacesLoadFailed'),
      boot: noopBoot,
    })

    render(
      <BootGate>
        <p>App content</p>
      </BootGate>,
    )

    // A failure's own text can hold paragraphs, which this class keeps apart.
    expect(screen.getByText(t('boot.spacesLoadFailed'))).toHaveClass('whitespace-pre-line')
    expect(screen.queryByText(t('boot.failedToStartHint'))).not.toBeInTheDocument()
  })

  it('retry button calls boot() again', async () => {
    const user = userEvent.setup()
    const bootSpy = vi.fn(async () => {})

    // Start in error state with a spy boot.
    useBootStore.setState({ state: 'error', error: 'Something went wrong', boot: bootSpy })

    render(
      <BootGate>
        <p>App content</p>
      </BootGate>,
    )

    // boot is called once from useEffect on mount.
    expect(bootSpy).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: /Retry/i }))

    // Clicking Retry calls boot() again.
    expect(bootSpy).toHaveBeenCalledTimes(2)
  })

  it('renders children when state is ready', () => {
    // Replace boot with a no-op so state stays 'ready'.
    useBootStore.setState({ state: 'ready', error: null, boot: noopBoot })

    render(
      <BootGate>
        <p>App content</p>
      </BootGate>,
    )

    expect(screen.getByText('App content')).toBeInTheDocument()
    // No loading or error indicators
    expect(screen.queryByTestId('loader-icon')).not.toBeInTheDocument()
    expect(screen.queryByTestId('alert-circle-icon')).not.toBeInTheDocument()
    expect(screen.queryByText(t('boot.failedToStart'))).not.toBeInTheDocument()
  })

  it('has no a11y violations (ready state)', async () => {
    useBootStore.setState({ state: 'ready', error: null, boot: noopBoot })

    const { container } = render(
      <BootGate>
        <main>
          <p>App content</p>
        </main>
      </BootGate>,
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations (error state)', async () => {
    useBootStore.setState({ state: 'error', error: 'Backend unavailable', boot: noopBoot })

    const { container } = render(
      <BootGate>
        <p>App content</p>
      </BootGate>,
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('retry button shows spinner and is disabled while retrying', async () => {
    const user = userEvent.setup()
    // boot that never resolves (stays in 'error' state)
    const pendingBoot = vi.fn(() => new Promise<void>(() => {}))

    useBootStore.setState({ state: 'error', error: 'Something went wrong', boot: pendingBoot })

    render(
      <BootGate>
        <p>App content</p>
      </BootGate>,
    )

    const retryBtn = screen.getByRole('button', { name: /Retry/i })
    expect(retryBtn).not.toBeDisabled()

    await user.click(retryBtn)

    // Button should be disabled and show a spinner
    await waitFor(() => {
      expect(retryBtn).toBeDisabled()
      expect(screen.getByTestId('loader-icon')).toBeInTheDocument()
    })
  })

  it('renders Show details button in error state', () => {
    useBootStore.setState({ state: 'error', error: 'DB connection failed', boot: noopBoot })

    render(
      <BootGate>
        <p>App content</p>
      </BootGate>,
    )

    expect(screen.getByTestId('boot-show-details')).toBeInTheDocument()
    expect(screen.getByTestId('boot-show-details')).toHaveTextContent('Show details')
    // Diagnostics panel is hidden by default.
    expect(screen.queryByTestId('boot-diagnostics')).not.toBeInTheDocument()
  })

  it('clicking Show details expands a <pre> with the error text', async () => {
    const user = userEvent.setup()
    useBootStore.setState({ state: 'error', error: 'DB connection failed', boot: noopBoot })

    render(
      <BootGate>
        <p>App content</p>
      </BootGate>,
    )

    await user.click(screen.getByTestId('boot-show-details'))

    const panel = screen.getByTestId('boot-diagnostics')
    expect(panel).toBeInTheDocument()
    const pre = panel.querySelector('pre')
    expect(pre).not.toBeNull()
    expect(pre?.textContent).toContain('Error: DB connection failed')
    // Diagnostic surface uses `ScrollArea` (not bare
    // `overflow-x-auto`) per AGENTS.md "ScrollArea for any scrollable
    // container". The viewport wraps the <pre> so long User-Agent
    // strings can scroll horizontally without leaking overflow into
    // the parent layout.
    expect(panel.querySelector('[data-slot="scroll-area-viewport"]')).not.toBeNull()
    expect(panel.querySelector('[data-slot="scroll-area-viewport"] pre')).toBe(pre)
    // Toggle label flips to Hide.
    expect(screen.getByTestId('boot-show-details')).toHaveTextContent('Hide details')
  })

  it('Copy diagnostics button calls navigator.clipboard.writeText', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    useBootStore.setState({ state: 'error', error: 'DB connection failed', boot: noopBoot })

    render(
      <BootGate>
        <p>App content</p>
      </BootGate>,
    )

    await user.click(screen.getByTestId('boot-show-details'))
    await user.click(screen.getByTestId('boot-copy-diagnostics'))

    expect(writeText).toHaveBeenCalledTimes(1)
    const payload = writeText.mock.calls[0]?.[0] ?? ''
    expect(payload).toContain('Error: DB connection failed')
    expect(payload).toContain('User-Agent:')
  })

  it('retry button re-enables when boot fails again and the state stays error', async () => {
    const user = userEvent.setup()
    let settleBoot: (() => void) | undefined
    // A hard failure re-`set`s the SAME `error` state, so nothing about
    // `state` changes between the first failure and the second — the only
    // signal the button can gate on is the promise settling.
    const failingBoot = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          settleBoot = resolve
        }),
    )

    useBootStore.setState({ state: 'error', error: 'Something went wrong', boot: failingBoot })

    render(
      <BootGate>
        <p>App content</p>
      </BootGate>,
    )

    // Held by reference, not re-queried: while disabled the button renders
    // only a spinner, so its accessible name is no longer "Retry".
    const retryBtn = screen.getByRole('button', { name: /Retry/i })
    await user.click(retryBtn)
    await waitFor(() => {
      expect(retryBtn).toBeDisabled()
    })

    await act(async () => {
      settleBoot?.()
    })

    expect(retryBtn).not.toBeDisabled()
  })

  it('the error UI is replaced when the state leaves error', async () => {
    const user = userEvent.setup()
    let resolveBootFn: (() => void) | undefined
    const controllableBoot = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveBootFn = resolve
        }),
    )

    useBootStore.setState({ state: 'error', error: 'Something went wrong', boot: controllableBoot })

    render(
      <BootGate>
        <p>App content</p>
      </BootGate>,
    )

    const retryBtn = screen.getByRole('button', { name: /Retry/i })
    await user.click(retryBtn)

    // Button should now be disabled
    await waitFor(() => {
      expect(retryBtn).toBeDisabled()
    })

    // Simulate state transitioning to booting (which would happen when boot() succeeds)
    useBootStore.setState({ state: 'booting', error: null })

    // Component should now show the booting UI (not the error UI)
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Retry/i })).not.toBeInTheDocument()
      expect(screen.getByText(/Starting Agaric/)).toBeInTheDocument()
    })

    resolveBootFn?.()
  })
})
