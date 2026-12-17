/**
 * Tests for useListStyleSyntax hook (#4552 slice 2).
 *
 * Mirrors `useCheckboxSyntax.test.ts`'s shape: the hook is invoked when
 * `ListStyleInputRule` (`list-style-input-rule.ts`) detects a typed `1. ` /
 * `- ` marker and calls back with the implied style.
 */

import { renderHook } from '@testing-library/react'
import type { TFunction } from 'i18next'
import { act } from 'react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ListMarkerState } from '@/editor/extensions/list-marker-decoration'
import { useListStyleSyntax } from '@/hooks/useListStyleSyntax'
import type { UiCopy } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { createPageBlockStore } from '@/stores/page-blocks'

const mockedSetListStyle = vi.fn()

vi.mock('@/lib/list-style', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/list-style')>()
  return {
    ...actual,
    setListStyle: (...args: Parameters<typeof actual.setListStyle>) => mockedSetListStyle(...args),
  }
})

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), warning: vi.fn() },
}))

const mockedLoggerError = vi.mocked(logger.error)
const mockedToastError = vi.mocked(toast.error)
const pageStore = createPageBlockStore('PAGE_1')
const t = ((k: string) => k) as unknown as TFunction as (key: string) => UiCopy

/** A roving editor on `B1` whose marker shows `initial`. */
function editorOn(initial: ListMarkerState) {
  let shown = initial
  return {
    activeBlockId: 'B1' as string | null,
    listMarker: () => shown,
    updateListMarker: vi.fn((style: ListMarkerState['style'], ordinal: number | undefined) => {
      shown = { style, ordinal }
    }),
  }
}
let rovingEditor = editorOn({ style: 'none', ordinal: undefined })

describe('useListStyleSyntax', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    rovingEditor = editorOn({ style: 'none', ordinal: undefined })
  })

  it('calls setListStyle with the focused block id and the given style', async () => {
    mockedSetListStyle.mockResolvedValue(undefined)
    const { result } = renderHook(() =>
      useListStyleSyntax({ focusedBlockId: 'B1', t, pageStore, rovingEditor }),
    )

    await act(async () => {
      result.current('ordered')
      await Promise.resolve()
    })

    expect(mockedSetListStyle).toHaveBeenCalledWith('B1', 'ordered')
  })

  it('no-ops when no block is focused', async () => {
    mockedSetListStyle.mockResolvedValue(undefined)
    const { result } = renderHook(() =>
      useListStyleSyntax({ focusedBlockId: null, t, pageStore, rovingEditor }),
    )

    await act(async () => {
      result.current('bullet')
      await Promise.resolve()
    })

    expect(mockedSetListStyle).not.toHaveBeenCalled()
  })

  it('logs via logger.error AND surfaces a toast when setListStyle rejects', async () => {
    const failure = new Error('ipc failed')
    mockedSetListStyle.mockRejectedValue(failure)
    const { result } = renderHook(() =>
      useListStyleSyntax({ focusedBlockId: 'B1', t, pageStore, rovingEditor }),
    )

    await act(async () => {
      result.current('bullet')
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockedLoggerError).toHaveBeenCalledWith(
      'useListStyleSyntax',
      'setListStyle failed',
      { focusedBlockId: 'B1', style: 'bullet' },
      failure,
    )
    expect(mockedToastError).toHaveBeenCalledWith('blockTree.setListStyleFailed')
  })

  it('drops a rapid second invocation on the same block while the first is in flight', async () => {
    mockedSetListStyle.mockReturnValue(new Promise(() => {}))
    const { result } = renderHook(() =>
      useListStyleSyntax({ focusedBlockId: 'B1', t, pageStore, rovingEditor }),
    )

    await act(async () => {
      result.current('ordered')
      result.current('bullet')
      await Promise.resolve()
    })

    expect(mockedSetListStyle).toHaveBeenCalledTimes(1)
  })

  it('allows a subsequent invocation after the first settles', async () => {
    mockedSetListStyle.mockResolvedValue(undefined)
    const { result } = renderHook(() =>
      useListStyleSyntax({ focusedBlockId: 'B1', t, pageStore, rovingEditor }),
    )

    await act(async () => {
      result.current('ordered')
      await Promise.resolve()
      await Promise.resolve()
    })

    await act(async () => {
      result.current('bullet')
      await Promise.resolve()
    })

    expect(mockedSetListStyle).toHaveBeenCalledTimes(2)
    expect(mockedSetListStyle).toHaveBeenNthCalledWith(1, 'B1', 'ordered')
    expect(mockedSetListStyle).toHaveBeenNthCalledWith(2, 'B1', 'bullet')
  })

  it('shows the style on the marker before the write answers, so an Enter at once reads it', async () => {
    mockedSetListStyle.mockReturnValue(new Promise(() => {}))
    const { result } = renderHook(() =>
      useListStyleSyntax({ focusedBlockId: 'B1', t, pageStore, rovingEditor }),
    )

    await act(async () => {
      result.current('bullet')
      await Promise.resolve()
    })

    expect(rovingEditor.listMarker()).toEqual({ style: 'bullet', ordinal: undefined })
  })

  it('puts the old marker back when the write fails', async () => {
    rovingEditor = editorOn({ style: 'ordered', ordinal: 3 })
    mockedSetListStyle.mockRejectedValue(new Error('ipc failed'))
    const { result } = renderHook(() =>
      useListStyleSyntax({ focusedBlockId: 'B1', t, pageStore, rovingEditor }),
    )

    await act(async () => {
      result.current('bullet')
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(rovingEditor.listMarker()).toEqual({ style: 'ordered', ordinal: 3 })
  })

  it('leaves the marker alone when the write fails after the editor moved to another block', async () => {
    let reject: (err: Error) => void = () => undefined
    mockedSetListStyle.mockReturnValue(
      new Promise((_, r) => {
        reject = r
      }),
    )
    const { result } = renderHook(() =>
      useListStyleSyntax({ focusedBlockId: 'B1', t, pageStore, rovingEditor }),
    )
    await act(async () => {
      result.current('bullet')
      await Promise.resolve()
    })
    rovingEditor.activeBlockId = 'B2'
    rovingEditor.updateListMarker('none', undefined)
    rovingEditor.updateListMarker.mockClear()

    await act(async () => {
      reject(new Error('ipc failed'))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(rovingEditor.updateListMarker).not.toHaveBeenCalled()
  })
})
