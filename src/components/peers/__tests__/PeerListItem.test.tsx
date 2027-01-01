/**
 * Tests for PeerListItem component.
 *
 * Validates:
 *  - Renders peer name and status
 *  - Renders truncated peer ID when no device name
 *  - Sync button click calls onSyncNow
 *  - Unpair button click calls onUnpair
 *  - Cancel sync shows while a session runs and calls cancel_sync
 *  - Accessibility (axe audit)
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { stubInvoke } from '@/__tests__/helpers/invoke'
import { PeerListItem } from '@/components/peers/PeerListItem'
import type { PeerRef } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { useSyncStore } from '@/stores/sync'

const mockedInvoke = vi.mocked(invoke)

function makePeer(overrides: Partial<PeerRef> = {}): PeerRef {
  return {
    peer_id: 'peer-abc-1234567890',
    last_hash: null,
    last_sent_hash: null,
    streamed_at: null,
    synced_at: null,
    reset_count: 0,
    last_reset_at: null,
    cert_hash: null,
    device_name: null,
    remote_device_name: null,
    last_address: null,
    endpoint_id: null,
    unpaired_by_peer_at_ms: null,
    ...overrides,
  }
}

const defaultProps = {
  syncingPeerId: null,
  syncingAll: false,
  renamingPeerId: null,
  onSyncNow: vi.fn(),
  onPairAgain: vi.fn(),
  onUnpair: vi.fn(),
  onRename: vi.fn(),
  onAddressUpdated: vi.fn(),
}

beforeEach(() => {
  useSyncStore.getState().reset()
  vi.clearAllMocks()
  // The only command the row fires; `set_peer_address` returns `()` in Rust.
  stubInvoke(mockedInvoke, { set_peer_address: () => null })
})

describe('PeerListItem', () => {
  it('says on the row of the device it was that the last sync failed, until that one ends', async () => {
    const failed = makePeer({ peer_id: 'FAILED', device_name: 'Phone' })
    const other = makePeer({ peer_id: 'OTHER', device_name: 'Laptop' })
    useSyncStore.getState().setState('error', 'peer did not answer within 10s', 'FAILED')
    const { container } = render(
      <>
        <PeerListItem peer={failed} {...defaultProps} />
        <PeerListItem peer={other} {...defaultProps} />
      </>,
    )

    const [failedRow, otherRow] = container.querySelectorAll('.device-peer-item')
    expect(failedRow).toHaveTextContent('Last sync failedNever synced')
    expect(otherRow).not.toHaveTextContent('Last sync failed')
    expect(await axe(container)).toHaveNoViolations()

    // A sync with the other device ends, and says nothing about this one.
    act(() => useSyncStore.getState().setState('idle'))
    expect(failedRow).toHaveTextContent('Last sync failed')

    act(() => useSyncStore.getState().dropPeerErrors((peerId) => peerId === 'FAILED'))
    expect(failedRow).not.toHaveTextContent('Last sync failed')
  })

  it('says so on every device that failed, not on the latest alone', () => {
    const { setState } = useSyncStore.getState()
    setState('error', 'peer did not answer within 10s', 'PHONE')
    setState('error', 'the database is full', 'LAPTOP')
    render(
      <>
        <PeerListItem peer={makePeer({ peer_id: 'PHONE' })} {...defaultProps} />
        <PeerListItem peer={makePeer({ peer_id: 'LAPTOP' })} {...defaultProps} />
      </>,
    )

    expect(screen.getAllByText('Last sync failed')).toHaveLength(2)
  })

  it('says that it waits for a device that is away, until the two sync again', async () => {
    const phone = makePeer({ peer_id: 'PHONE', synced_at: Date.now() - 60_000 })
    const { setState, setWaiting } = useSyncStore.getState()
    setState('error', 'the database is full', 'PHONE')
    setWaiting('PHONE')
    const { container, rerender } = render(<PeerListItem peer={phone} {...defaultProps} />)

    const row = container.querySelector('.device-peer-item')
    expect(row).toHaveTextContent('Waiting for this deviceReceived 1m ago')
    expect(row).not.toHaveTextContent('Last sync failed')
    expect(await axe(container)).toHaveNoViolations()

    // Another device syncs, and another one goes away.
    act(() => setState('idle'))
    act(() => setWaiting('LAPTOP'))
    expect(row).toHaveTextContent('Waiting for this device')

    act(() => setState('error', 'the database is full', 'PHONE'))
    expect(row).toHaveTextContent('Last sync failed')
    expect(row).not.toHaveTextContent('Waiting for this device')
    act(() => setWaiting('PHONE'))

    rerender(<PeerListItem peer={{ ...phone, streamed_at: Date.now() + 1 }} {...defaultProps} />)
    expect(row).not.toHaveTextContent('Waiting for this device')
  })

  it('offers to pair again in place of a sync that cannot work', async () => {
    const onPairAgain = vi.fn()
    const { container } = render(
      <PeerListItem
        peer={makePeer({ device_name: 'Phone', unpaired_by_peer_at_ms: 1 })}
        {...defaultProps}
        onPairAgain={onPairAgain}
      />,
    )

    expect(screen.queryByRole('button', { name: /Sync now/ })).not.toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Pair again with Phone' }))
    expect(onPairAgain).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Unpair device Phone' })).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('renders peer name and status', () => {
    const peer = makePeer({
      device_name: 'Work Laptop',
      remote_device_name: null,
      synced_at: null,
    })

    render(<PeerListItem peer={peer} {...defaultProps} />)

    expect(screen.getByText('Work Laptop')).toBeInTheDocument()
    expect(screen.getByText('Never synced')).toBeInTheDocument()
  })

  it('renders truncated peer ID when no device name', () => {
    const peer = makePeer({ device_name: null })

    render(<PeerListItem peer={peer} {...defaultProps} />)

    expect(screen.getByText('peer-abc-123...')).toBeInTheDocument()
  })

  // ── #4298: the display precedence ────────────────────────────────

  it('renders the name the peer supplied when the user has set no override (#4298)', () => {
    // The reported bug: a freshly paired peer had no name anywhere, so the row
    // rendered `truncateId(peer_id)` — `e3d48f0a-45a…` — and stayed that way
    // until the user renamed it by hand on this device AND on the other one.
    const peer = makePeer({ device_name: null, remote_device_name: 'javier-thinkpad' })

    render(<PeerListItem peer={peer} {...defaultProps} />)

    expect(screen.getByText('javier-thinkpad')).toBeInTheDocument()
    expect(screen.getByText('peer-abc-123...')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Rename.*javier-thinkpad/i })).toBeInTheDocument()
  })

  it('lets the user override outrank the name the peer supplied (#4298)', () => {
    const peer = makePeer({ device_name: 'Work Laptop', remote_device_name: 'javier-thinkpad' })

    render(<PeerListItem peer={peer} {...defaultProps} />)

    expect(screen.getByText('Work Laptop')).toBeInTheDocument()
    expect(screen.queryByText('javier-thinkpad')).not.toBeInTheDocument()
  })

  it('falls back to the truncated id only when neither name exists (#4298)', () => {
    const peer = makePeer({ device_name: null, remote_device_name: null })

    render(<PeerListItem peer={peer} {...defaultProps} />)

    // The id is the NAME line here, so it appears exactly once — the separate
    // id subtitle is suppressed rather than repeating it.
    expect(screen.getAllByText('peer-abc-123...')).toHaveLength(1)
  })

  it('treats a blank name as no name at all (#4298)', () => {
    // `update_peer_name` is a local command and the wire value is normalised
    // backend-side, but a blank must never render as an empty row heading.
    const peer = makePeer({ device_name: '   ', remote_device_name: 'javier-thinkpad' })

    render(<PeerListItem peer={peer} {...defaultProps} />)

    expect(screen.getByText('javier-thinkpad')).toBeInTheDocument()
  })

  it('calls onSyncNow when sync button is clicked', async () => {
    const user = userEvent.setup()
    const onSyncNow = vi.fn()
    const peer = makePeer()

    render(<PeerListItem peer={peer} {...defaultProps} onSyncNow={onSyncNow} />)

    const syncBtn = screen.getByRole('button', { name: /Sync now/i })
    await user.click(syncBtn)

    expect(onSyncNow).toHaveBeenCalledWith('peer-abc-1234567890')
  })

  it('calls onUnpair when unpair button is clicked', async () => {
    const user = userEvent.setup()
    const onUnpair = vi.fn()
    const peer = makePeer()

    render(<PeerListItem peer={peer} {...defaultProps} onUnpair={onUnpair} />)

    const unpairBtn = screen.getByRole('button', { name: /Unpair/i })
    // Outline trigger; only the confirm dialog's button is red.
    expect(unpairBtn).toHaveAttribute('data-variant', 'outline')
    await user.click(unpairBtn)

    expect(onUnpair).toHaveBeenCalledWith('peer-abc-1234567890')
  })

  it('shows the icon-only rename and edit-address labels as tooltips on focus', async () => {
    const user = userEvent.setup()
    render(<PeerListItem peer={makePeer({ device_name: 'Work Laptop' })} {...defaultProps} />)

    await user.tab()
    expect(screen.getByRole('button', { name: 'Rename device Work Laptop' })).toHaveFocus()
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Rename device Work Laptop')

    await user.tab()
    expect(screen.getByRole('button', { name: 'Edit address for Work Laptop' })).toHaveFocus()
    await waitFor(() => {
      expect(screen.getByRole('tooltip')).toHaveTextContent('Edit address for Work Laptop')
    })
  })

  it('disables sync button when syncing this peer', () => {
    const peer = makePeer()

    render(<PeerListItem peer={peer} {...defaultProps} syncingPeerId="peer-abc-1234567890" />)

    const syncBtn = screen.getByRole('button', { name: /Sync now/i })
    expect(syncBtn).toBeDisabled()
  })

  it('shows reset count badge', () => {
    const peer = makePeer({ reset_count: 3 })

    render(<PeerListItem peer={peer} {...defaultProps} />)

    expect(screen.getByText('3 resets')).toBeInTheDocument()
  })

  // Reset-count badge uses the i18next plural key (device.resetCount),
  // not hand-rolled `!== 1 ? 's' : ''` pluralization.
  it('uses the device.resetCount _one form for a single reset', () => {
    const peer = makePeer({ reset_count: 1 })

    render(<PeerListItem peer={peer} {...defaultProps} />)

    // _one form: '1 reset' (singular), not '1 resets'
    expect(screen.getByText('1 reset')).toBeInTheDocument()
    expect(screen.queryByText('1 resets')).not.toBeInTheDocument()
  })

  it('says when it last received and when it last sent, each on its own', async () => {
    const peer = makePeer({
      device_name: 'Work Laptop',
      synced_at: Date.now() - 21 * 24 * 60 * 60_000,
      streamed_at: Date.now() - 5 * 60_000,
    })

    const { container } = render(<PeerListItem peer={peer} {...defaultProps} />)

    expect(container.querySelector('.peer-sync-times')).toHaveTextContent(
      /^Received 21d ago · Sent 5m ago$/,
    )
    expect(await axe(container)).toHaveNoViolations()
  })

  describe('with a fake clock', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('ages the received and sent times as time passes', () => {
      const peer = makePeer({ synced_at: Date.now(), streamed_at: Date.now() - 60_000 })
      const { container } = render(<PeerListItem peer={peer} {...defaultProps} />)
      const times = container.querySelector('.peer-sync-times')
      expect(times).toHaveTextContent('Received just now · Sent 1m ago')

      act(() => {
        vi.advanceTimersByTime(5 * 60_000)
      })
      expect(times).toHaveTextContent('Received 5m ago · Sent 6m ago')
    })
  })

  // The other device unpaired, which sends nothing over the wire, so
  // the only evidence is that every dial is now refused. The row must stop
  // reading as healthy, and the sync times must go: they count from the last
  // session that WORKED, so a pairing dead for a week still reads "Received
  // 6d ago" beside a device that will never sync again.
  describe('a peer that has unpaired us (#4297)', () => {
    // Counted in each test: on a busy machine the first runs minutes after this file is read.
    const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000

    it('replaces the stale last-synced line with a destructive pairing-lost state', () => {
      const peer = makePeer({
        device_name: 'Work Laptop',
        remote_device_name: null,
        synced_at: minutesAgo(5),
        unpaired_by_peer_at_ms: minutesAgo(2),
      })

      render(<PeerListItem peer={peer} {...defaultProps} />)

      expect(screen.getByText('Pairing lost')).toBeInTheDocument()
      expect(
        screen.getByText('The other device unpaired from this one. Pair again to resume syncing.'),
      ).toBeInTheDocument()

      expect(screen.queryByText(/Received/)).not.toBeInTheDocument()

      // …and the timestamp that IS shown is the one that stays true — when we
      // found out, not when we last succeeded.
      expect(screen.getByText('Stopped syncing 2m ago')).toBeInTheDocument()
    })

    it('announces the dead pairing to assistive technology', () => {
      const peer = makePeer({
        device_name: 'Work Laptop',
        remote_device_name: null,
        synced_at: minutesAgo(5),
        unpaired_by_peer_at_ms: minutesAgo(2),
      })

      render(<PeerListItem peer={peer} {...defaultProps} />)

      expect(screen.getByRole('alert')).toHaveTextContent(
        'The other device unpaired from this one. Pair again to resume syncing.',
      )
    })

    // The asymmetry the backend enforces has to survive to the UI: a healthy
    // peer must be untouched by this, or every row would carry the warning.
    it('leaves a healthy peer rendering its last-synced time', () => {
      const peer = makePeer({
        device_name: 'Work Laptop',
        remote_device_name: null,
        synced_at: minutesAgo(5),
        unpaired_by_peer_at_ms: null,
      })

      render(<PeerListItem peer={peer} {...defaultProps} />)

      expect(screen.getByText(/Received 5m ago/)).toBeInTheDocument()
      expect(screen.queryByText('Pairing lost')).not.toBeInTheDocument()
    })

    it('has no a11y violations in the pairing-lost state', async () => {
      const peer = makePeer({
        device_name: 'Work Laptop',
        remote_device_name: null,
        synced_at: minutesAgo(5),
        unpaired_by_peer_at_ms: minutesAgo(2),
      })

      const { container } = render(<PeerListItem peer={peer} {...defaultProps} />)

      await waitFor(async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      })
    })
  })

  it('has no a11y violations', async () => {
    const peer = makePeer({ device_name: 'Test Device' })

    const { container } = render(<PeerListItem peer={peer} {...defaultProps} />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  describe('setPeerAddress via popover', () => {
    it('shows a refused save inline in the open popover until the next edit', async () => {
      const user = userEvent.setup()
      const peer = makePeer({ device_name: 'Work Laptop' })
      const onAddressUpdated = vi.fn()

      stubInvoke(mockedInvoke, {
        set_peer_address: () => Promise.reject(new Error('invalid address format')),
      })

      render(<PeerListItem peer={peer} {...defaultProps} onAddressUpdated={onAddressUpdated} />)

      const editBtn = screen.getByRole('button', { name: /Edit address for Work Laptop/i })
      await user.click(editBtn)

      // A syntactically valid address the backend refuses: client validation
      // blocks malformed input before it reaches the IPC.
      const input = screen.getByLabelText('Address (IP:port)')
      await user.clear(input)
      await user.paste('192.168.1.1:5000')
      await user.click(screen.getByRole('button', { name: /Save/i }))

      const refused = t('status.addressInvalidWithFormat', { format: '192.168.1.100:5000' })
      expect(await screen.findByRole('alert')).toHaveTextContent(refused)
      expect(input).toHaveAttribute('aria-invalid', 'true')
      expect(input).toHaveAccessibleDescription(refused)
      expect(screen.getByRole('dialog', { name: 'Edit device address' })).toBeInTheDocument()
      expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
      expect(vi.mocked(toast.success)).not.toHaveBeenCalled()
      expect(onAddressUpdated).not.toHaveBeenCalled()
      expect(
        await axe(screen.getByRole('dialog', { name: 'Edit device address' })),
      ).toHaveNoViolations()

      await user.type(input, '1')

      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(input).not.toHaveAttribute('aria-invalid', 'true')
    })

    it('shows success toast and calls onAddressUpdated when address is saved', async () => {
      const user = userEvent.setup()
      const peer = makePeer({ device_name: 'Work Laptop' })
      const onAddressUpdated = vi.fn()

      render(<PeerListItem peer={peer} {...defaultProps} onAddressUpdated={onAddressUpdated} />)

      const editBtn = screen.getByRole('button', { name: /Edit address for Work Laptop/i })
      await user.click(editBtn)

      const input = screen.getByLabelText('Address (IP:port)')
      await user.clear(input)
      await user.paste('192.168.1.1:8080')
      await user.click(screen.getByRole('button', { name: /Save/i }))

      await waitFor(() => {
        expect(vi.mocked(toast.success)).toHaveBeenCalledWith('Address updated')
      })
      expect(onAddressUpdated).toHaveBeenCalled()
      expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
    })

    it('does not call invoke when popover is closed without saving', async () => {
      const user = userEvent.setup()
      const peer = makePeer({ device_name: 'Work Laptop' })

      render(<PeerListItem peer={peer} {...defaultProps} />)

      const editBtn = screen.getByRole('button', { name: /Edit address for Work Laptop/i })
      await user.click(editBtn)

      // Popover opened but user doesn't save — press Escape
      await user.keyboard('{Escape}')

      expect(mockedInvoke).not.toHaveBeenCalled()
    })

    it('save button is disabled with empty input', async () => {
      const user = userEvent.setup()
      const peer = makePeer({ device_name: 'Work Laptop' })

      render(<PeerListItem peer={peer} {...defaultProps} />)

      const editBtn = screen.getByRole('button', { name: /Edit address for Work Laptop/i })
      await user.click(editBtn)

      const input = screen.getByLabelText('Address (IP:port)')
      await user.clear(input)

      const saveBtn = screen.getByRole('button', { name: /Save/i })
      expect(saveBtn).toBeDisabled()
    })

    it('passes correct args to set_peer_address invoke call', async () => {
      const user = userEvent.setup()
      const peer = makePeer({ device_name: 'Work Laptop' })

      render(<PeerListItem peer={peer} {...defaultProps} />)

      const editBtn = screen.getByRole('button', { name: /Edit address for Work Laptop/i })
      await user.click(editBtn)

      const input = screen.getByLabelText('Address (IP:port)')
      await user.clear(input)
      await user.paste('10.0.0.1:9090')
      await user.click(screen.getByRole('button', { name: /Save/i }))

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('set_peer_address', {
          peerId: 'peer-abc-1234567890',
          address: '10.0.0.1:9090',
        })
      })
    })
  })

  // ── address popover Cancel button + format hint typography ───
  describe('address popover Cancel button + format hint', () => {
    it('renders a Cancel button that closes the popover without invoking IPC', async () => {
      const user = userEvent.setup()
      const peer = makePeer({ device_name: 'Work Laptop' })

      render(<PeerListItem peer={peer} {...defaultProps} />)

      const editBtn = screen.getByRole('button', { name: /Edit address for Work Laptop/i })
      await user.click(editBtn)

      // Type something so the popover has unsaved state.
      const input = screen.getByLabelText('Address (IP:port)')
      await user.clear(input)
      await user.paste('10.0.0.5:5000')

      const cancelBtn = screen.getByRole('button', { name: /Cancel/i })
      expect(cancelBtn).toBeInTheDocument()
      await user.click(cancelBtn)

      // Popover content unmounts after Cancel: input is gone.
      await waitFor(() => {
        expect(screen.queryByLabelText('Address (IP:port)')).not.toBeInTheDocument()
      })
      expect(mockedInvoke).not.toHaveBeenCalled()
    })

    it('renders the format hint at text-xs (12px) — bumped from text-xs', async () => {
      const user = userEvent.setup()
      const peer = makePeer({ device_name: 'Work Laptop' })

      const { container } = render(<PeerListItem peer={peer} {...defaultProps} />)
      await user.click(screen.getByRole('button', { name: /Edit address for Work Laptop/i }))

      // Hint copy embeds the format example so the user doesn't have to guess.
      const hint = await screen.findByText(/Format: IP:port/)
      expect(hint).toBeInTheDocument()
      expect(hint.textContent).toContain('192.168.1.100:5000')

      expect(hint.className).toContain('text-xs')

      // axe audit with popover open.
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // ── real-time inline format validation ──────────────────────
  describe('address popover inline format validation', () => {
    it('shows no inline error for empty input and disables Save', async () => {
      const user = userEvent.setup()
      const peer = makePeer({ device_name: 'Work Laptop' })

      render(<PeerListItem peer={peer} {...defaultProps} />)

      await user.click(screen.getByRole('button', { name: /Edit address for Work Laptop/i }))

      const input = screen.getByLabelText('Address (IP:port)')
      await user.clear(input)

      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(input).not.toHaveAttribute('aria-invalid', 'true')
      expect(screen.getByRole('button', { name: /Save/i })).toBeDisabled()
    })

    it('shows no inline error and enables Save for an IP address and port', async () => {
      const user = userEvent.setup()
      const peer = makePeer({ device_name: 'Work Laptop' })

      render(<PeerListItem peer={peer} {...defaultProps} />)

      await user.click(screen.getByRole('button', { name: /Edit address for Work Laptop/i }))

      const input = screen.getByLabelText('Address (IP:port)')
      await user.clear(input)
      for (const valid of ['192.168.1.100:5000', '[fe80::1]:5000', '[fe80::1%eth0]:5000']) {
        await user.clear(input)
        await user.paste(valid)

        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
        expect(input).not.toHaveAttribute('aria-invalid', 'true')
        expect(screen.getByRole('button', { name: /Save/i })).toBeEnabled()
      }
    })

    // Sync dials an IP address only, so a name would be saved and never used.
    it('shows format error and disables Save for a hostname', async () => {
      const user = userEvent.setup()
      const peer = makePeer({ device_name: 'Work Laptop' })

      render(<PeerListItem peer={peer} {...defaultProps} />)

      await user.click(screen.getByRole('button', { name: /Edit address for Work Laptop/i }))

      const input = screen.getByLabelText('Address (IP:port)')
      await user.clear(input)
      await user.paste('laptop.local:5000')

      expect(screen.getByRole('alert')).toHaveTextContent(
        'Format must be IP:port (e.g., 192.168.1.100:5000)',
      )
      expect(screen.getByRole('button', { name: /Save/i })).toBeDisabled()
    })

    it('shows format error and disables Save for malformed input', async () => {
      const user = userEvent.setup()
      const peer = makePeer({ device_name: 'Work Laptop' })

      render(<PeerListItem peer={peer} {...defaultProps} />)

      await user.click(screen.getByRole('button', { name: /Edit address for Work Laptop/i }))

      const input = screen.getByLabelText('Address (IP:port)')
      await user.clear(input)
      await user.paste('notahost')

      const alert = screen.getByRole('alert')
      expect(alert).toHaveTextContent('Format must be IP:port (e.g., 192.168.1.100:5000)')
      expect(input).toHaveAttribute('aria-invalid', 'true')
      expect(input).toHaveAttribute('aria-describedby', 'peer-address-error')
      expect(alert).toHaveAttribute('id', 'peer-address-error')
      expect(screen.getByRole('button', { name: /Save/i })).toBeDisabled()
    })

    it('shows port error and disables Save when port is out of range', async () => {
      const user = userEvent.setup()
      const peer = makePeer({ device_name: 'Work Laptop' })

      render(<PeerListItem peer={peer} {...defaultProps} />)

      await user.click(screen.getByRole('button', { name: /Edit address for Work Laptop/i }))

      const input = screen.getByLabelText('Address (IP:port)')
      await user.clear(input)
      await user.paste('192.168.1.100:99999')

      const alert = screen.getByRole('alert')
      expect(alert).toHaveTextContent('Port must be between 1 and 65535')
      expect(input).toHaveAttribute('aria-invalid', 'true')
      expect(screen.getByRole('button', { name: /Save/i })).toBeDisabled()
    })
  })

  it('has no a11y violations with address popover open', async () => {
    const user = userEvent.setup()
    const peer = makePeer({ device_name: 'Test Device' })

    const { container } = render(<PeerListItem peer={peer} {...defaultProps} />)

    await user.click(screen.getByRole('button', { name: /Edit address/i }))

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // PopoverContent must carry an aria-label so screen readers
  // announce the popover purpose, not a generic "dialog".
  describe('address popover aria-label', () => {
    it('labels the open popover with device.editAddressPopoverLabel', async () => {
      const user = userEvent.setup()
      const peer = makePeer({ device_name: 'Work Laptop' })

      render(<PeerListItem peer={peer} {...defaultProps} />)

      await user.click(screen.getByRole('button', { name: /Edit address for Work Laptop/i }))

      expect(await screen.findByRole('dialog', { name: 'Edit device address' })).toBeInTheDocument()
    })

    it('axe is clean with the address popover open', async () => {
      const user = userEvent.setup()
      const peer = makePeer({ device_name: 'Work Laptop' })

      const { container } = render(<PeerListItem peer={peer} {...defaultProps} />)

      await user.click(screen.getByRole('button', { name: /Edit address for Work Laptop/i }))
      // Wait for the portalled PopoverContent so axe runs against a settled DOM.
      await screen.findByRole('dialog', { name: 'Edit device address' })

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // The IP-address Input inside the popover is placeholder-only
  // by default. Placeholders disappear on focus and are not exposed as the
  // accessible name in every SR. The Input must carry a non-empty
  // aria-label sourced from i18n.
  describe('address input aria-label', () => {
    it('labels the IP-address input with device.addressInputLabel', async () => {
      const user = userEvent.setup()
      const peer = makePeer({ device_name: 'Work Laptop' })

      render(<PeerListItem peer={peer} {...defaultProps} />)

      await user.click(screen.getByRole('button', { name: /Edit address for Work Laptop/i }))

      const input = await screen.findByRole('textbox', { name: 'Address (IP:port)' })
      expect(input).toBeInTheDocument()
      expect(input.getAttribute('aria-label')).toBeTruthy()
    })
  })
})

/**
 * A responder-only device must not read as "never synced", nor as in good order.
 *
 * A sync session is one-directional and #610 deliberately forbids the
 * streamer advancing `synced_at`, so a device that only ever succeeds as
 * RESPONDER leaves that column NULL forever: it sends and never receives.
 */
describe('PeerListItem — last-sync activity (#4084)', () => {
  it('says nothing was received from a peer that has only ever been streamed to', () => {
    const peer = makePeer({
      device_name: 'Android Phone',
      remote_device_name: null,
      synced_at: null,
      streamed_at: Date.now() - 5 * 60 * 1000,
    })

    render(<PeerListItem peer={peer} {...defaultProps} />)

    expect(screen.queryByText(/Never synced/)).not.toBeInTheDocument()
    expect(screen.getByText(/Nothing received yet/)).toBeInTheDocument()
    expect(screen.getByText('Sent 5m ago')).toBeInTheDocument()
  })

  it('says it once when both times read the same', () => {
    const at = Date.now() - 5 * 60_000
    const { container } = render(
      <PeerListItem peer={makePeer({ synced_at: at, streamed_at: at + 1 })} {...defaultProps} />,
    )

    expect(container.querySelector('.peer-sync-times')).toHaveTextContent(
      /^Received and sent 5m ago$/,
    )
  })

  it('says nothing was sent to a peer that has never pulled from this device', () => {
    render(
      <PeerListItem peer={makePeer({ synced_at: Date.now() - 5 * 60_000 })} {...defaultProps} />,
    )

    expect(screen.getByText(/Received 5m ago/)).toBeInTheDocument()
    expect(screen.getByText('Nothing sent yet')).toBeInTheDocument()
  })

  it('still shows "never synced" when neither direction has ever run', () => {
    const peer = makePeer({ device_name: 'Fresh Pair', synced_at: null, streamed_at: null })

    render(<PeerListItem peer={peer} {...defaultProps} />)

    expect(screen.getByText('Never synced')).toBeInTheDocument()
  })

  it('remains interactive and a11y-clean for a responder-only peer', async () => {
    const user = userEvent.setup()
    const onSyncNow = vi.fn()
    const peer = makePeer({
      device_name: 'Android Phone',
      remote_device_name: null,
      synced_at: null,
      streamed_at: Date.now() - 60_000,
    })

    const { container } = render(
      <PeerListItem peer={peer} {...defaultProps} onSyncNow={onSyncNow} />,
    )

    await user.click(screen.getByRole('button', { name: /Sync now/i }))
    expect(onSyncNow).toHaveBeenCalledWith('peer-abc-1234567890')

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})

// The row offers to cancel a running session: shown while the sync
// store holds progress for this peer, which starts at the dial.
describe('Cancel sync (#5739)', () => {
  const peer = makePeer({ device_name: 'Work Laptop' })
  const dialling = {
    kind: 'sync',
    state: 'connecting',
    remote_device_id: peer.peer_id,
    ops_sent: 0,
    ops_received: 0,
  } as const
  const cancelButton = () =>
    screen.queryByRole('button', {
      name: 'Cancel sync: stops every sync running on this device',
    })

  beforeEach(() => {
    useSyncStore.getState().reset()
  })

  it("shows only while this peer's session runs", () => {
    render(<PeerListItem peer={peer} {...defaultProps} />)
    expect(cancelButton()).not.toBeInTheDocument()

    act(() => useSyncStore.getState().recordPeerProgress('SOME_OTHER_PEER', dialling))
    expect(cancelButton()).not.toBeInTheDocument()

    act(() => useSyncStore.getState().recordPeerProgress(peer.peer_id, dialling))
    expect(cancelButton()).toBeInTheDocument()

    act(() =>
      useSyncStore.getState().recordPeerProgress(peer.peer_id, { ...dialling, state: 'error' }),
    )
    expect(cancelButton()).not.toBeInTheDocument()
  })

  it('asks the backend to cancel and leaves focus on Sync now', async () => {
    const user = userEvent.setup()
    stubInvoke(mockedInvoke, { cancel_sync: () => null })
    useSyncStore.getState().recordPeerProgress(peer.peer_id, dialling)
    render(<PeerListItem peer={peer} {...defaultProps} />)

    await user.click(cancelButton() as HTMLElement)

    expect(mockedInvoke).toHaveBeenCalledWith('cancel_sync')
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Sync now with device/ })).toHaveFocus()
    })
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
  })

  it('reports a rejected cancel and keeps the button', async () => {
    const user = userEvent.setup()
    stubInvoke(mockedInvoke, {
      cancel_sync: () => Promise.reject(new Error('backend unavailable')),
    })
    useSyncStore.getState().recordPeerProgress(peer.peer_id, dialling)
    render(<PeerListItem peer={peer} {...defaultProps} />)

    await user.click(cancelButton() as HTMLElement)

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Failed to cancel the sync')
    })
    await waitFor(() => {
      expect(cancelButton()).toBeEnabled()
    })
  })

  it('has no a11y violations while offered', async () => {
    useSyncStore.getState().recordPeerProgress(peer.peer_id, dialling)
    const { container } = render(<PeerListItem peer={peer} {...defaultProps} />)

    expect(cancelButton()).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })
})
