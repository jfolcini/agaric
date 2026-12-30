/**
 * Tests for useListStyleSyntax hook (#4552 slice 2).
 *
 * Mirrors `useCheckboxSyntax.test.ts`'s shape: the hook is invoked when
 * `ListStyleInputRule` (`list-style-input-rule.ts`) detects a typed `1. ` /
 * `- ` marker and calls back with the implied style.
 */

import { renderHook } from '@testing-library/react'
import type { TFunction } from 'i18next'
import { act, createElement, type ReactNode } from 'react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { makeBlock } from '@/__tests__/fixtures'
import { useListStyleSyntax } from '@/hooks/useListStyleSyntax'
import type { UiCopy } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { useBlockStore } from '@/stores/blocks'
import {
  createPageBlockStore,
  getPageStore,
  PageBlockStoreProvider,
  type PageBlockState,
} from '@/stores/page-blocks'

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

describe('useListStyleSyntax', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    pageStore.setState(pageStore.getInitialState(), true)
  })

  it('calls setListStyle with the focused block id and the given style', async () => {
    mockedSetListStyle.mockResolvedValue(undefined)
    const { result } = renderHook(() => useListStyleSyntax({ focusedBlockId: 'B1', t, pageStore }))

    await act(async () => {
      result.current('ordered')
      await Promise.resolve()
    })

    expect(mockedSetListStyle).toHaveBeenCalledWith('B1', 'ordered')
  })

  it('writes on the block of another page open in an embed, through its own store', async () => {
    mockedSetListStyle.mockResolvedValue([])
    const embed = ({ children }: { children: ReactNode }) =>
      createElement(PageBlockStoreProvider, { pageId: 'PAGE_2' } as never, children)
    const { result } = renderHook(
      () => useListStyleSyntax({ focusedBlockId: null, t, pageStore }),
      { wrapper: embed },
    )
    const source = getPageStore('PAGE_2') as StoreApi<PageBlockState>
    source.setState({ blocks: [makeBlock({ id: 'E1' })] })
    const write = vi.spyOn(source.getState(), 'optimisticWrite')
    useBlockStore.setState({ focusedBlockId: 'E1' })

    await act(async () => {
      result.current('bullet')
      await Promise.resolve()
    })

    expect(mockedSetListStyle).toHaveBeenCalledWith('E1', 'bullet')
    expect(write).toHaveBeenCalledWith('E1', expect.any(Function))
    useBlockStore.setState({ focusedBlockId: null })
  })

  it('leaves a task its state when an undo takes the style off', async () => {
    mockedSetListStyle.mockResolvedValue([])
    const task = makeBlock({ id: 'B1', todo_state: 'TODO' })
    pageStore.setState({ blocks: [task] })
    const { result } = renderHook(() => useListStyleSyntax({ focusedBlockId: 'B1', t, pageStore }))

    await act(async () => {
      result.current('none')
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(mockedSetListStyle).toHaveBeenCalledWith('B1', 'none')
    expect(pageStore.getState().blocks[0]?.todo_state).toBe('TODO')
  })

  it('no-ops when no block is focused', async () => {
    mockedSetListStyle.mockResolvedValue(undefined)
    const { result } = renderHook(() => useListStyleSyntax({ focusedBlockId: null, t, pageStore }))

    await act(async () => {
      result.current('bullet')
      await Promise.resolve()
    })

    expect(mockedSetListStyle).not.toHaveBeenCalled()
  })

  it('logs via logger.error AND surfaces a toast when setListStyle rejects', async () => {
    const failure = new Error('ipc failed')
    mockedSetListStyle.mockRejectedValue(failure)
    const { result } = renderHook(() => useListStyleSyntax({ focusedBlockId: 'B1', t, pageStore }))

    await act(async () => {
      result.current('bullet')
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockedLoggerError).toHaveBeenCalledWith(
      'useListStyleSyntax',
      'setListStyle failed',
      { blockId: 'B1', style: 'bullet' },
      failure,
    )
    expect(mockedToastError).toHaveBeenCalledWith('blockTree.setListStyleFailed')
  })
})
