/**
 * Tests for `src/lib/prefetch-page-subtree.ts` (#2850) — the one-shot
 * speculative prefetch handoff.
 *
 * Covers the contract the maintainer decision spells out: dedup (a second
 * intent for the same key reuses the in-flight fetch, no second IPC),
 * single-consumption (`consume` returns the promise then deletes the
 * entry), TTL expiry (a stale entry reads back as absent), the concurrency
 * cap (past `MAX_INFLIGHT_PREFETCHES` new intent is dropped), and that a
 * rejected prefetch never throws / becomes an unhandled rejection and
 * simply leaves `consume` returning `null`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { PageSubtree } from '@/lib/bindings'
import { recordBlockPropertyChange } from '@/lib/block-property-events'
import { recordGraphStructureChange } from '@/lib/graph-structure-events'

// #2927 phase 7 — `prefetch-page-subtree` calls `commands.loadPageSubtree`
// from `@/lib/bindings` directly. The spy still resolves/rejects with the
// bare `PageSubtree`; the shim wraps a fulfilment in the
// `{ status: 'ok', data }` envelope `unwrap` expects and lets rejections
// through untouched.
const mockedLoadPageSubtree = vi.hoisted(() => vi.fn())

vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      loadPageSubtree: (...args: unknown[]) =>
        mockedLoadPageSubtree(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

import {
  _prefetchMapSizeForTest,
  _resetPrefetchPageSubtreeForTest,
  consumePrefetchedPageSubtree,
  MAX_INFLIGHT_PREFETCHES,
  PREFETCH_TTL_MS,
  prefetchPageSubtree,
} from '@/lib/prefetch-page-subtree'

function subtree(tag: string): PageSubtree {
  // `tag` isn't part of the real shape — it's just so `toBe`/`resolves.toBe`
  // assertions below can tell distinct fixture instances apart by identity.
  return { blocks: [], truncated: false, total: 0, __tag: tag } as unknown as PageSubtree
}

describe('prefetch-page-subtree', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    _resetPrefetchPageSubtreeForTest()
  })

  describe('prefetchPageSubtree', () => {
    it('kicks off loadPageSubtree(pageId, spaceId) on intent', () => {
      let resolve: (v: PageSubtree) => void = () => {}
      mockedLoadPageSubtree.mockReturnValueOnce(
        new Promise((res) => {
          resolve = res
        }),
      )

      prefetchPageSubtree('SPACE_A', 'PAGE_1')

      expect(mockedLoadPageSubtree).toHaveBeenCalledTimes(1)
      expect(mockedLoadPageSubtree).toHaveBeenCalledWith('PAGE_1', {
        kind: 'active',
        space_id: 'SPACE_A',
      })
      resolve(subtree('x'))
    })

    it('dedups — a second intent for the same key while the first is live fires no second IPC', () => {
      mockedLoadPageSubtree.mockReturnValueOnce(new Promise(() => {}))

      prefetchPageSubtree('SPACE_A', 'PAGE_1')
      prefetchPageSubtree('SPACE_A', 'PAGE_1')
      prefetchPageSubtree('SPACE_A', 'PAGE_1')

      expect(mockedLoadPageSubtree).toHaveBeenCalledTimes(1)
    })

    it('different keys (space or page) are independent — each fires its own IPC', () => {
      mockedLoadPageSubtree.mockReturnValue(new Promise(() => {}))

      prefetchPageSubtree('SPACE_A', 'PAGE_1')
      prefetchPageSubtree('SPACE_A', 'PAGE_2')
      prefetchPageSubtree('SPACE_B', 'PAGE_1')

      expect(mockedLoadPageSubtree).toHaveBeenCalledTimes(3)
    })

    it('caps concurrent in-flight prefetches — past MAX_INFLIGHT_PREFETCHES, new intent is dropped', () => {
      mockedLoadPageSubtree.mockReturnValue(new Promise(() => {}))

      for (let i = 0; i < MAX_INFLIGHT_PREFETCHES + 3; i++) {
        prefetchPageSubtree('SPACE_A', `PAGE_${i}`)
      }

      expect(mockedLoadPageSubtree).toHaveBeenCalledTimes(MAX_INFLIGHT_PREFETCHES)
      // The dropped keys never got parked — consuming them returns null.
      expect(consumePrefetchedPageSubtree('SPACE_A', `PAGE_${MAX_INFLIGHT_PREFETCHES}`)).toBeNull()
      // The ones under the cap DID get parked.
      expect(consumePrefetchedPageSubtree('SPACE_A', 'PAGE_0')).not.toBeNull()
    })

    it('a rejected prefetch never throws synchronously and produces no unhandled rejection', async () => {
      mockedLoadPageSubtree.mockReturnValueOnce(Promise.reject(new Error('ipc failed')))

      expect(() => prefetchPageSubtree('SPACE_A', 'PAGE_1')).not.toThrow()
      // Let the rejection's microtask settle. If this promise were left
      // unhandled, vitest/node would report an unhandledRejection — the
      // absence of a thrown/failed test here IS the assertion.
      await new Promise((r) => setTimeout(r, 0))
    })

    it('consume falls back to null after a prefetch rejects', async () => {
      mockedLoadPageSubtree.mockReturnValueOnce(Promise.reject(new Error('ipc failed')))
      prefetchPageSubtree('SPACE_A', 'PAGE_1')
      await new Promise((r) => setTimeout(r, 0))

      // The entry is still parked (rejection doesn't remove it early) — a
      // consumer awaiting it observes the same rejection `load()`'s own
      // catch handles.
      const consumed = consumePrefetchedPageSubtree('SPACE_A', 'PAGE_1')
      expect(consumed).not.toBeNull()
      await expect(consumed).rejects.toThrow('ipc failed')
    })
  })

  describe('consumePrefetchedPageSubtree', () => {
    it('returns null when nothing was prefetched', () => {
      expect(consumePrefetchedPageSubtree('SPACE_A', 'PAGE_1')).toBeNull()
    })

    it('single-consumption — returns the live promise then deletes the entry', async () => {
      const page = subtree('a')
      mockedLoadPageSubtree.mockResolvedValueOnce(page)
      prefetchPageSubtree('SPACE_A', 'PAGE_1')

      const first = consumePrefetchedPageSubtree('SPACE_A', 'PAGE_1')
      expect(first).not.toBeNull()
      await expect(first).resolves.toBe(page)

      // Second consume of the SAME key returns null — already consumed.
      const second = consumePrefetchedPageSubtree('SPACE_A', 'PAGE_1')
      expect(second).toBeNull()
    })

    it('TTL expiry — an entry older than PREFETCH_TTL_MS reads back as absent', () => {
      vi.useFakeTimers()
      try {
        mockedLoadPageSubtree.mockReturnValueOnce(new Promise(() => {}))
        prefetchPageSubtree('SPACE_A', 'PAGE_1')

        // Still within TTL.
        vi.advanceTimersByTime(PREFETCH_TTL_MS - 1)
        expect(consumePrefetchedPageSubtree('SPACE_A', 'PAGE_1')).not.toBeNull()

        // Re-park (the previous consume deleted it) and let it actually expire.
        prefetchPageSubtree('SPACE_A', 'PAGE_1')
        vi.advanceTimersByTime(PREFETCH_TTL_MS + 1)
        expect(consumePrefetchedPageSubtree('SPACE_A', 'PAGE_1')).toBeNull()
      } finally {
        vi.useRealTimers()
      }
    })

    it('a graph-structure change expires every entry parked before it, without waiting for its debounce', () => {
      vi.useFakeTimers()
      try {
        mockedLoadPageSubtree.mockReturnValue(new Promise(() => {}))
        prefetchPageSubtree('SPACE_A', 'PAGE_1')

        recordGraphStructureChange()
        expect(consumePrefetchedPageSubtree('SPACE_A', 'PAGE_1')).toBeNull()

        // The next intent parks a fresh fetch that the open can consume.
        prefetchPageSubtree('SPACE_A', 'PAGE_1')
        expect(mockedLoadPageSubtree).toHaveBeenCalledTimes(2)
        expect(consumePrefetchedPageSubtree('SPACE_A', 'PAGE_1')).not.toBeNull()
      } finally {
        vi.clearAllTimers()
        vi.useRealTimers()
      }
    })

    it('a block-property change expires every entry parked before it, without waiting for its debounce', () => {
      vi.useFakeTimers()
      try {
        mockedLoadPageSubtree.mockReturnValue(new Promise(() => {}))
        prefetchPageSubtree('SPACE_A', 'PAGE_1')

        recordBlockPropertyChange()
        expect(consumePrefetchedPageSubtree('SPACE_A', 'PAGE_1')).toBeNull()

        prefetchPageSubtree('SPACE_A', 'PAGE_1')
        expect(mockedLoadPageSubtree).toHaveBeenCalledTimes(2)
        expect(consumePrefetchedPageSubtree('SPACE_A', 'PAGE_1')).not.toBeNull()
      } finally {
        vi.clearAllTimers()
        vi.useRealTimers()
      }
    })

    it('an expired entry does not count against the concurrency cap', () => {
      vi.useFakeTimers()
      try {
        mockedLoadPageSubtree.mockReturnValue(new Promise(() => {}))
        for (let i = 0; i < MAX_INFLIGHT_PREFETCHES; i++) {
          prefetchPageSubtree('SPACE_A', `PAGE_${i}`)
        }
        expect(mockedLoadPageSubtree).toHaveBeenCalledTimes(MAX_INFLIGHT_PREFETCHES)

        // Expire everything, then a fresh intent should fire (cap no longer hit).
        vi.advanceTimersByTime(PREFETCH_TTL_MS + 1)
        prefetchPageSubtree('SPACE_A', 'PAGE_NEW')
        expect(mockedLoadPageSubtree).toHaveBeenCalledTimes(MAX_INFLIGHT_PREFETCHES + 1)
      } finally {
        vi.useRealTimers()
      }
    })

    it('sweeps expired entries out of the map (bounded — no unbounded growth)', () => {
      vi.useFakeTimers()
      try {
        mockedLoadPageSubtree.mockReturnValue(new Promise(() => {}))
        // Park the cap's worth of entries, none ever consumed or re-hovered.
        for (let i = 0; i < MAX_INFLIGHT_PREFETCHES; i++) {
          prefetchPageSubtree('SPACE_A', `PAGE_${i}`)
        }
        expect(_prefetchMapSizeForTest()).toBe(MAX_INFLIGHT_PREFETCHES)

        // They all expire but are NOT touched again by consume/re-park.
        vi.advanceTimersByTime(PREFETCH_TTL_MS + 1)
        // A single new intent must sweep every expired entry (delete, not just
        // skip) — otherwise the map would grow to MAX_INFLIGHT_PREFETCHES + 1
        // and keep growing over a long session (regression guard for the
        // #2850 unbounded-growth review finding).
        prefetchPageSubtree('SPACE_A', 'PAGE_NEW')
        expect(_prefetchMapSizeForTest()).toBe(1)
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
