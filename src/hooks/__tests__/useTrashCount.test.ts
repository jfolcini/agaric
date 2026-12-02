import { invoke } from '@tauri-apps/api/core'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { mockInvokeCommands, type TypedInvokeHandlers } from '@/__tests__/helpers/invoke'
import { invalidateDomains } from '@/hooks/derived-caches'
import { useTrashCount } from '@/hooks/useTrashCount'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

function stubInvoke(handlers: Readonly<TypedInvokeHandlers>): void {
  mockedInvoke.mockImplementation(mockInvokeCommands(handlers))
}

describe('useTrashCount', () => {
  // #2248 — trash is inherently space-scoped: the badge only counts when a
  // space is active. Seed a valid active space so the hook actually issues the
  // `count_trash` IPC (the null-space short-circuit is covered separately).
  const ACTIVE_SPACE = '01ARZ3NDEKTSV4RRFFQ69G5FAV'

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    useSpaceStore.setState({ currentSpaceId: ACTIVE_SPACE })
  })

  afterEach(() => {
    vi.useRealTimers()
    useSpaceStore.setState({ currentSpaceId: null })
  })

  it('recounts on a structure change, not on a clock', async () => {
    let count = 137
    stubInvoke({ count_trash: () => count })

    const { result } = renderHook(() => useTrashCount())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    // Over 100: `count_trash` is a `SELECT COUNT(*)`, not the length of a page.
    expect(result.current).toBe(137)

    count = 138
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(result.current).toBe(137)

    await act(async () => {
      invalidateDomains(['structure'])
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(result.current).toBe(138)
  })

  // IPC error-path (AGENTS.md § Testing › Conventions / check-ipc-error-path.mjs). A
  // rejected `countTrash` leaves the badge at 0, with no toast or banner: a
  // zero badge is preferable to crashing the App shell over a count.
  it('returns 0 (no crash) when count_trash rejects', async () => {
    stubInvoke({
      count_trash: () => {
        throw new Error('boom')
      },
    })

    const { result } = renderHook(() => useTrashCount())

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(result.current).toBe(0)
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'count_trash').length).toBe(1)
  })

  // #2248 — the IPC carries a `SpaceScope`, not a bare `spaceId` string. The
  // wrapper wraps the active-space ULID into `{ kind: 'active', space_id }`;
  // there is no cross-space trash count.
  it('sends an active SpaceScope carrying the current space id', async () => {
    stubInvoke({ count_trash: () => 3 })

    renderHook(() => useTrashCount())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(mockedInvoke).toHaveBeenCalledWith('count_trash', {
      scope: { kind: 'active', space_id: ACTIVE_SPACE },
    })
  })

  // #2248 (the crux) — with no active space, the badge must NOT issue a
  // cross-space count. The old bare-string API relied on an empty-string
  // "no-match" sentinel; the hook now short-circuits to 0 locally and never
  // touches the IPC, so a malformed/global scope can never leak across spaces.
  it('short-circuits to 0 without calling count_trash when no space is active', async () => {
    useSpaceStore.setState({ currentSpaceId: null })
    stubInvoke({ count_trash: () => 99 })

    const { result } = renderHook(() => useTrashCount())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(result.current).toBe(0)
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'count_trash').length).toBe(0)
  })
})
