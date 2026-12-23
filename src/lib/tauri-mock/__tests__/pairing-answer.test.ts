/**
 * The mock's pairing-outcome contract.
 *
 * `confirm_pairing` only arms this device's local proof, so it pins no peer and
 * announces nothing. The other device "answers" a moment later: its row appears
 * and `sync:paired`, the event `PairingDialog` waits on, goes out with it.
 * Answering inside the confirm would close the dialog in the frame its waiting
 * state opened.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { type EventSink, setEventSink } from '@/lib/tauri-mock/events'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const emitted = vi.fn<EventSink>()
let previousSink: EventSink

/** `list_peer_refs`, typed for the fields these tests care about. */
function listPeerRefs(): Record<string, unknown>[] {
  return dispatch('list_peer_refs', undefined) as Record<string, unknown>[]
}

function confirmPairing(): void {
  dispatch('confirm_pairing', { passphrase: 'alpha bravo charlie delta', scannedPeer: null })
}

beforeEach(() => {
  vi.useFakeTimers()
  emitted.mockClear()
  previousSink = setEventSink(emitted)
  seedBlocks()
})

afterEach(() => {
  setEventSink(previousSink)
  vi.useRealTimers()
})

describe('tauri-mock pairing answer (#3469)', () => {
  it('pins and announces one peer a moment after the confirm, never inside it', () => {
    confirmPairing()
    vi.advanceTimersByTime(1999)
    expect(listPeerRefs()).toEqual([])
    expect(emitted).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    const [peer, ...others] = listPeerRefs()
    expect(others).toEqual([])
    // A PEER-SUPPLIED name and no local override, the shape a real
    // freshly-paired row has.
    expect(peer).toMatchObject({ device_name: null, remote_device_name: 'Paired Device' })
    expect(emitted.mock.calls).toEqual([
      ['sync:paired', { type: 'paired', remote_device_id: peer?.['peer_id'] }],
    ])
  })

  it('answers a repeated confirm once', () => {
    confirmPairing()
    confirmPairing()
    vi.advanceTimersByTime(10_000)
    expect(listPeerRefs()).toHaveLength(1)
  })

  it.each([
    ['cancel_pairing', () => dispatch('cancel_pairing', undefined)],
    ['a reseed', () => seedBlocks()],
  ])('%s stops an answer still to come', (_what, stop) => {
    confirmPairing()
    stop()
    vi.advanceTimersByTime(10_000)
    expect(listPeerRefs()).toEqual([])
    expect(emitted).not.toHaveBeenCalled()
  })
})
