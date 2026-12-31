/**
 * Tests for PairingPeersList component.
 *
 * Validates:
 *  - Shows "Paired devices" heading
 *  - Renders nothing without peers (the Settings page owns that empty state)
 *  - Renders peer IDs in the list
 *  - Shows last synced time for peers
 *  - Shows "Never synced" for peers with null synced_at
 *  - Shows reset count badge when > 0
 *  - Hides reset badge when count is 0
 *  - Unpair button calls onUnpair with the peer ID
 *  - Renders separator
 *  - Accessibility audit
 */

import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { PairingPeersList } from '@/components/peers/PairingPeersList'
import type { PeerRef } from '@/lib/bindings'

beforeEach(() => {
  vi.clearAllMocks()
})

const mockPeers = [
  {
    peer_id: 'peer-abc-1234567890',
    last_hash: 'hash1',
    last_sent_hash: null,
    streamed_at: null,
    synced_at: Date.now() - 5 * 60 * 1000,
    reset_count: 0,
    last_reset_at: null,
    cert_hash: null,
    device_name: null,
    remote_device_name: null,
    last_address: null,
    endpoint_id: null,
    unpaired_by_peer_at_ms: null,
  },
  {
    peer_id: 'peer-def-0987654321',
    last_hash: null,
    last_sent_hash: null,
    streamed_at: null,
    synced_at: null,
    reset_count: 2,
    last_reset_at: 1735689600000, // 2025-01-01T00:00:00Z
    cert_hash: null,
    device_name: null,
    remote_device_name: null,
    last_address: null,
    endpoint_id: null,
    unpaired_by_peer_at_ms: null,
  },
]

const [firstPeer, secondPeer] = mockPeers
if (firstPeer === undefined) throw new Error('mockPeers fixture must have at least one peer')
if (secondPeer === undefined) throw new Error('mockPeers fixture must have at least two peers')

describe('PairingPeersList', () => {
  it('shows "Paired devices" heading', () => {
    render(<PairingPeersList peers={mockPeers} onUnpair={vi.fn()} />)

    expect(screen.getByText('Paired devices')).toBeInTheDocument()
  })

  it('renders nothing without peers', () => {
    const { container } = render(<PairingPeersList peers={[]} onUnpair={vi.fn()} />)

    expect(container).toBeEmptyDOMElement()
  })

  it('renders peer IDs in the list', () => {
    render(<PairingPeersList peers={mockPeers} onUnpair={vi.fn()} />)

    // Rendered truncated (a real peer_id is a 36-char UUID; the full string
    // pushed Unpair off a 360px screen).
    expect(screen.getByText('peer-abc-123...')).toBeInTheDocument()
    expect(screen.getByText('peer-def-098...')).toBeInTheDocument()
  })

  // The pairing dialog's peer list must resolve a name the same way
  // the device list does (device_name, then remote_device_name, then a
  // truncated id) instead of rendering the id unconditionally.
  it('shows the device name instead of the truncated id when one is set (#4298)', () => {
    const namedPeers = [
      { ...firstPeer, device_name: 'Pixel 8' },
      { ...secondPeer, remote_device_name: 'Wire Hostname' },
    ]

    render(<PairingPeersList peers={namedPeers} onUnpair={vi.fn()} />)

    expect(screen.getByText('Pixel 8')).toBeInTheDocument()
    expect(screen.getByText('Wire Hostname')).toBeInTheDocument()
    // The name takes over the HEADING; the id moves to the subtitle rather
    // than leaving the row — see the shared-name test below for
    // why removing it entirely was a regression.
    expect(screen.getByText('peer-abc-123...')).toBeInTheDocument()
    expect(screen.getByText('peer-def-098...')).toBeInTheDocument()
    expect(screen.getByText('Pixel 8').className).toContain('font-medium')
  })

  // Stock Android reports the hostname `localhost` for EVERY
  // device (verified on the android-34 emulator image), so two paired phones
  // arrive here carrying the same `remote_device_name`. Replacing the id with
  // the name left them as two identical rows, told apart only by a hover
  // `title` — strictly worse than the two distinct ids `main` renders. The id
  // stays on the row as a subtitle, exactly as `PeerListItem` keeps it.
  it('keeps each peer id visible when two peers share one name (#4298)', () => {
    const sameName = [
      { ...firstPeer, remote_device_name: 'localhost' },
      { ...secondPeer, remote_device_name: 'localhost' },
    ]

    render(<PairingPeersList peers={sameName} onUnpair={vi.fn()} />)

    expect(screen.getAllByText('localhost')).toHaveLength(2)
    // The distinguishing half: without these the two rows are the same row.
    expect(screen.getByText('peer-abc-123...')).toBeInTheDocument()
    expect(screen.getByText('peer-def-098...')).toBeInTheDocument()
  })

  // #4298 (review) — `font-mono` was chosen when this line was always a hex
  // id. A device name is prose and must not render monospaced; the id keeps
  // the monospace it earns.
  it('renders the name as prose and the id as monospace (#4298)', () => {
    const namedPeers = [{ ...firstPeer, device_name: 'Pixel 8' }]

    render(<PairingPeersList peers={namedPeers} onUnpair={vi.fn()} />)

    expect(screen.getByText('Pixel 8').className).not.toContain('font-mono')
    expect(screen.getByText('peer-abc-123...').className).toContain('font-mono')
  })

  it('shows no id subtitle when the id IS the name line (#4298)', () => {
    render(<PairingPeersList peers={[firstPeer]} onUnpair={vi.fn()} />)

    // One occurrence, not two: an unnamed row already renders its id as the
    // heading, so the subtitle would be the same string twice.
    expect(screen.getAllByText('peer-abc-123...')).toHaveLength(1)
  })

  it('still falls back to the truncated id when no name is supplied (#4298)', () => {
    render(<PairingPeersList peers={mockPeers} onUnpair={vi.fn()} />)

    expect(screen.getByText('peer-abc-123...')).toBeInTheDocument()
    expect(screen.getByText('peer-def-098...')).toBeInTheDocument()
  })

  it('shows "Never synced" for peers with null synced_at', () => {
    render(<PairingPeersList peers={mockPeers} onUnpair={vi.fn()} />)

    expect(screen.getByText(/Never synced/)).toBeInTheDocument()
  })

  it('shows when it last received from a peer and last sent to it', () => {
    // Counted here, not when this file is read, which is minutes earlier on a busy machine.
    const synced_at = Date.now() - 5 * 60_000
    const streamed_at = Date.now() - 2 * 60 * 60_000
    const peer = { ...firstPeer, synced_at, streamed_at }
    const { container } = render(<PairingPeersList peers={[peer]} onUnpair={vi.fn()} />)

    expect(container.querySelector('.peer-sync-times')).toHaveTextContent(
      /^Received 5m ago · Sent 2h ago$/,
    )
  })

  describe('with a fake clock', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('ages the sync times as time passes', () => {
      render(
        <PairingPeersList peers={[{ ...firstPeer, synced_at: Date.now() }]} onUnpair={vi.fn()} />,
      )
      const received = screen.getByText(/^Received just now/)

      act(() => {
        vi.advanceTimersByTime(5 * 60_000)
      })
      expect(received).toHaveTextContent('Received 5m ago')
    })
  })

  it('shows reset count badge when > 0', () => {
    render(<PairingPeersList peers={mockPeers} onUnpair={vi.fn()} />)

    expect(screen.getByText('2 resets')).toBeInTheDocument()
  })

  it('hides reset badge when count is 0', () => {
    const singlePeer = [firstPeer]
    render(<PairingPeersList peers={singlePeer} onUnpair={vi.fn()} />)

    expect(screen.queryByText(/reset/)).not.toBeInTheDocument()
  })

  // Reset-count badge uses the i18next plural key (device.resetCount,
  // _one/_other), not hand-rolled `!== 1 ? 's' : ''` pluralization.
  it('shows singular "reset" for count of 1 via the device.resetCount _one form', () => {
    const peerWithOneReset = [
      {
        ...firstPeer,
        reset_count: 1,
      },
    ]
    render(<PairingPeersList peers={peerWithOneReset} onUnpair={vi.fn()} />)

    expect(screen.getByText('1 reset')).toBeInTheDocument()
    expect(screen.queryByText('1 resets')).not.toBeInTheDocument()
  })

  it('renders Unpair button for each peer', () => {
    render(<PairingPeersList peers={mockPeers} onUnpair={vi.fn()} />)

    const unpairBtns = screen.getAllByRole('button', { name: /Unpair/i })
    expect(unpairBtns.length).toBe(2)
    // Outline triggers; only the confirm dialog's button is red.
    for (const btn of unpairBtns) expect(btn).toHaveAttribute('data-variant', 'outline')
  })

  it('calls onUnpair with correct peer ID when clicking Unpair', async () => {
    const user = userEvent.setup()
    const onUnpair = vi.fn()
    render(<PairingPeersList peers={mockPeers} onUnpair={onUnpair} />)

    const unpairBtns = screen.getAllByRole('button', { name: /Unpair/i })
    await user.click(unpairBtns[0] as HTMLElement)

    expect(onUnpair).toHaveBeenCalledWith('peer-abc-1234567890')
  })

  it('calls onUnpair with second peer ID', async () => {
    const user = userEvent.setup()
    const onUnpair = vi.fn()
    render(<PairingPeersList peers={mockPeers} onUnpair={onUnpair} />)

    const unpairBtns = screen.getAllByRole('button', { name: /Unpair/i })
    await user.click(unpairBtns[1] as HTMLElement)

    expect(onUnpair).toHaveBeenCalledWith('peer-def-0987654321')
  })

  it('renders a separator', () => {
    const { container } = render(<PairingPeersList peers={mockPeers} onUnpair={vi.fn()} />)

    const separator = container.querySelector('[data-slot="separator"]')
    expect(separator).toBeInTheDocument()
  })

  it('has no a11y violations with peers', async () => {
    const { container } = render(<PairingPeersList peers={mockPeers} onUnpair={vi.fn()} />)

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})

/**
 * The pairing dialog's peer list shows the same times as the device list, so
 * the two never disagree about whether a responder-only peer has ever synced.
 */
describe('PairingPeersList — last-sync activity (#4084)', () => {
  const responderOnly = [
    {
      peer_id: 'peer-responder-only',
      last_hash: null,
      last_sent_hash: null,
      streamed_at: Date.now() - 5 * 60 * 1000,
      synced_at: null,
      reset_count: 0,
      last_reset_at: null,
      cert_hash: null,
      device_name: null,
      remote_device_name: null,
      last_address: null,
      endpoint_id: null,
      unpaired_by_peer_at_ms: null,
    },
  ]

  it('does not say "never synced" for a peer that has only pulled from us', () => {
    render(<PairingPeersList peers={responderOnly} onUnpair={vi.fn()} />)

    expect(screen.queryByText(/Never synced/)).not.toBeInTheDocument()
    expect(screen.getByText(/Nothing received yet/)).toBeInTheDocument()
  })

  it('keeps Unpair working for such a peer', async () => {
    const user = userEvent.setup()
    const onUnpair = vi.fn()

    render(<PairingPeersList peers={responderOnly} onUnpair={onUnpair} />)

    await user.click(screen.getByRole('button', { name: /Unpair/i }))
    expect(onUnpair).toHaveBeenCalledWith('peer-responder-only')
  })

  it('has no a11y violations for a responder-only peer', async () => {
    const { container } = render(<PairingPeersList peers={responderOnly} onUnpair={vi.fn()} />)

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})

/**
 * Display and sort order must agree.
 *
 * The prop arrives verbatim from `list_peer_refs`, which ends `ORDER BY
 * synced_at DESC`; SQLite sorts NULLs LAST under DESC, so a responder-only
 * peer (`synced_at IS NULL`, `streamed_at` recent) arrives at the very bottom
 * of the backend's list, interleaved with the peers that genuinely never
 * synced. Rendering that order unchanged showed such a peer "Sent 5m ago"
 * while placing it below a peer labelled "Never synced" — the exact split
 * `comparePeers` exists to close on the device list.
 *
 * These pin the *rendered* order, in backend order, so the component cannot
 * quietly go back to rendering `peers` as given.
 */
describe('PairingPeersList — order matches the last-sync activity it displays (#4084)', () => {
  const row = (over: Partial<PeerRef>): PeerRef => ({
    peer_id: 'peer-x',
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
    ...over,
  })

  /** The rendered name lines (a name, else the truncated id), top to bottom. */
  const renderedOrder = (container: HTMLElement): string[] =>
    // Keyed on the name line, which every row has. (Not `p.font-mono`: since
    // #4298's review fix the monospace belongs to the id SUBTITLE, which only
    // named rows have, so that selector saw a different set of rows per row.)
    Array.from(container.querySelectorAll('.pairing-peer-item p.pairing-peer-name')).map(
      (el) => el.textContent ?? '',
    )

  it('lifts a responder-only peer above the genuinely-never-synced ones', () => {
    // Exactly the shape `ORDER BY synced_at DESC` hands us: the one peer with
    // a non-NULL synced_at first, then the NULL-synced_at rows — the
    // responder-only peer buried among them.
    const backendOrder = [
      row({ peer_id: 'peer-pulled-long-ago', synced_at: 1000 }),
      row({ peer_id: 'peer-never-synced', synced_at: null, streamed_at: null }),
      row({ peer_id: 'peer-responder-only', synced_at: null, streamed_at: 9000 }),
    ]

    const { container } = render(<PairingPeersList peers={backendOrder} onUnpair={vi.fn()} />)

    expect(renderedOrder(container)).toEqual([
      'peer-respond...', // peer-responder-only: streamed_at 9000, the most recent activity
      'peer-pulled-...', // peer-pulled-long-ago: synced_at 1000
      'peer-never-s...', // peer-never-synced: no activity at all
    ])
  })

  it('applies the same named-first rule as the device list', () => {
    const backendOrder = [
      row({ peer_id: 'peer-unnamed', synced_at: 9999 }),
      row({ peer_id: 'peer-named', device_name: 'Pixel 8', synced_at: null }),
    ]

    const { container } = render(<PairingPeersList peers={backendOrder} onUnpair={vi.fn()} />)

    expect(renderedOrder(container)).toEqual(['Pixel 8', 'peer-unnamed'])
  })

  it('does not mutate the caller-owned peers array', () => {
    const backendOrder = [
      row({ peer_id: 'peer-b', synced_at: null, streamed_at: 9000 }),
      row({ peer_id: 'peer-a', synced_at: 1000 }),
    ]
    const before = backendOrder.map((p) => p.peer_id)

    render(<PairingPeersList peers={backendOrder} onUnpair={vi.fn()} />)

    expect(backendOrder.map((p) => p.peer_id)).toEqual(before)
  })

  it('unpairs the peer whose row was clicked, not the one at that backend index', async () => {
    const user = userEvent.setup()
    const onUnpair = vi.fn()
    const backendOrder = [
      row({ peer_id: 'peer-never-synced', synced_at: null, streamed_at: null }),
      row({ peer_id: 'peer-responder-only', synced_at: null, streamed_at: 9000 }),
    ]

    render(<PairingPeersList peers={backendOrder} onUnpair={onUnpair} />)

    const unpairBtns = screen.getAllByRole('button', { name: /Unpair/i })
    await user.click(unpairBtns[0] as HTMLElement)

    expect(onUnpair).toHaveBeenCalledWith('peer-responder-only')
  })
})
