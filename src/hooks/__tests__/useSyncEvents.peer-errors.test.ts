/**
 * Which sync events end a device's sync error, against the real sync store.
 */
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useSyncEvents } from '@/hooks/useSyncEvents'
import { useSyncStore } from '@/stores/sync'

const { listeners } = vi.hoisted(() => ({
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (event: string, handler: (event: { payload: unknown }) => void) => {
    listeners.set(event, handler)
    return () => {}
  }),
}))

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

const FAILURE = 'peer did not answer within 10s'

function deliver(event: string, payload: unknown): void {
  const handler = listeners.get(event)
  if (!handler) throw new Error(`no listener for ${event}`)
  handler({ payload })
}

function complete(remote_device_id: string, pulled: boolean): void {
  deliver('sync:complete', {
    type: 'complete',
    remote_device_id,
    ops_received: 0,
    ops_sent: 0,
    changed_blocks: 0,
    changed_page_ids: [],
    pulled,
  })
}

function fail(remote_device_id: string, code: string | null, message = FAILURE): void {
  deliver('sync:error', { type: 'error', remote_device_id, message, code })
}

let hadTauriInternals: boolean

beforeEach(async () => {
  listeners.clear()
  useSyncStore.getState().reset()
  hadTauriInternals = '__TAURI_INTERNALS__' in window
  if (!hadTauriInternals) {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true })
  }
  renderHook(() => useSyncEvents())
  await vi.waitFor(() => expect(listeners.size).toBe(3))
  fail('PHONE', null)
  expect(useSyncStore.getState().peerErrors).toEqual({ PHONE: FAILURE })
})

afterEach(() => {
  if (!hadTauriInternals) delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
})

describe("a device's sync error", () => {
  it('stays when another device syncs', () => {
    complete('LAPTOP', true)

    expect(useSyncStore.getState()).toMatchObject({
      state: 'error',
      error: FAILURE,
      errorPeerId: 'PHONE',
      peerErrors: { PHONE: FAILURE },
    })
  })

  it('stays when this device only answered that one', () => {
    complete('PHONE', false)

    expect(useSyncStore.getState()).toMatchObject({
      state: 'error',
      peerErrors: { PHONE: FAILURE },
    })
  })

  it('ends when this device receives from that one', () => {
    complete('PHONE', true)

    expect(useSyncStore.getState()).toMatchObject({ state: 'idle', error: null, peerErrors: {} })
  })

  it('ends when the user cancels the sync with that one, not with another', () => {
    fail('LAPTOP', 'cancelled', 'sync cancelled')
    expect(useSyncStore.getState()).toMatchObject({
      state: 'error',
      peerErrors: { PHONE: FAILURE },
    })

    fail('PHONE', 'cancelled', 'sync cancelled')
    expect(useSyncStore.getState()).toMatchObject({ state: 'idle', peerErrors: {} })
  })

  it('gives way to the quiet wait when that one is only away', () => {
    fail('PHONE', 'peer_away')

    expect(useSyncStore.getState()).toMatchObject({
      state: 'waiting',
      waitingFor: 'PHONE',
      error: null,
      peerErrors: {},
    })
  })
})
