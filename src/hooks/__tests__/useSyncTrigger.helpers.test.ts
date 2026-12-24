import { toast } from 'sonner'
import { describe, expect, it } from 'vitest'

import { computeNextSyncDelay, notifyPeerNotFound } from '@/hooks/useSyncTrigger'
import { useSyncStore } from '@/stores/sync'

// `runWithTimeout`'s tests moved with the helper itself to
// `src/lib/__tests__/promise-timeout.test.ts`.

const BASE_INTERVAL_MS = 60_000
const MAX_INTERVAL_MS = 600_000

describe('computeNextSyncDelay', () => {
  it('resets to BASE_INTERVAL_MS on success', () => {
    expect(computeNextSyncDelay(BASE_INTERVAL_MS, false)).toBe(BASE_INTERVAL_MS)
  })

  it('doubles the current interval on failure', () => {
    expect(computeNextSyncDelay(BASE_INTERVAL_MS, true)).toBe(2 * BASE_INTERVAL_MS)
  })

  it('caps at MAX_INTERVAL_MS when already at the cap', () => {
    expect(computeNextSyncDelay(MAX_INTERVAL_MS, true)).toBe(MAX_INTERVAL_MS)
  })

  it('caps at MAX_INTERVAL_MS when doubling would exceed the cap', () => {
    expect(computeNextSyncDelay(MAX_INTERVAL_MS / 2, true)).toBe(MAX_INTERVAL_MS)
  })

  it('resets to BASE_INTERVAL_MS on success even when current is at the cap', () => {
    expect(computeNextSyncDelay(MAX_INTERVAL_MS, false)).toBe(BASE_INTERVAL_MS)
  })
})

describe('notifyPeerNotFound', () => {
  it('names the device that was not found, not another', () => {
    const peer = (peerId: string, name: string) => ({
      peerId,
      name,
      lastSyncedAt: null,
      resetCount: 0,
    })
    useSyncStore.setState({ peers: [peer('P1', 'Laptop'), peer('P2', 'Phone')] })
    notifyPeerNotFound('P2')
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Phone'), {
      id: 'sync-peer-away:P2',
    })
  })
})
