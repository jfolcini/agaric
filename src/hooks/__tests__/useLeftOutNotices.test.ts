import { renderHook } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useLeftOutNotices } from '@/hooks/useLeftOutNotices'
import { logger } from '@/lib/logger'

const { mockListen } = vi.hoisted(() => ({ mockListen: vi.fn() }))

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => mockListen(...args),
}))

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const ANA = { key: 'reviewer', value: 'Ana' }
const LASTING = { id: 'template-values-left-out', duration: Number.POSITIVE_INFINITY }

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  mockListen.mockResolvedValue(vi.fn())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Deliver `payload` as the event `EVENT_VALUES_LEFT_OUT` in src-tauri/src/commands/pages/markdown_paste.rs. */
function emitLeftOut(payload: Array<{ key: string; value: string }>): void {
  const call = mockListen.mock.calls.find((c) => c[0] === 'template:values-left-out')
  if (!call) throw new Error('no listener registered for template:values-left-out')
  ;(call[1] as (event: { payload: unknown }) => void)({ payload })
}

describe('useLeftOutNotices', () => {
  it('names the value left out, in a toast that stays until dismissed', () => {
    renderHook(() => useLeftOutNotices())
    emitLeftOut([ANA])
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
      'Left out “reviewer: Ana” from the template: the property no longer takes that value.',
      LASTING,
    )
  })

  it('does not listen in a browser, which has no backend to hear', () => {
    vi.unstubAllGlobals()
    renderHook(() => useLeftOutNotices())
    expect(mockListen).not.toHaveBeenCalled()
  })

  it('counts several and names each on a line of its own', () => {
    renderHook(() => useLeftOutNotices())
    emitLeftOut([ANA, { key: 'room', value: 'Blue' }])
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
      'Left out 2 values from the template: their properties no longer take them.',
      {
        ...LASTING,
        description: 'reviewer: Ana\nroom: Blue',
        classNames: { description: 'whitespace-pre-line' },
      },
    )
  })

  it('shortens a long value so the toast keeps its size', () => {
    renderHook(() => useLeftOutNotices())
    emitLeftOut([{ key: 'reviewer', value: 'x'.repeat(200) }])
    expect(vi.mocked(toast.warning).mock.calls[0]?.[0]).toContain(`“reviewer: ${'x'.repeat(39)}…”`)
  })

  it('logs a listener that fails to register', async () => {
    const failure = new Error('no event bus')
    mockListen.mockRejectedValueOnce(failure)
    renderHook(() => useLeftOutNotices())
    await vi.waitFor(() =>
      expect(logger.warn).toHaveBeenCalledWith(
        'useLeftOutNotices',
        'Failed to listen to template:values-left-out',
        undefined,
        failure,
      ),
    )
  })
})
