/**
 * useCanvasChoice (#7214): a canvas page shows as a canvas unless this visit chose its outline,
 * and a mode chosen on a page that is no canvas is not such a choice. Over the mock backend.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { seedCanvas, seedPlainPage, setText } from '@/components/canvas/__tests__/canvas-fixtures'
import { useCanvasChoice } from '@/components/canvas/useCanvasChoice'
import { logger } from '@/lib/logger'
import type { EditMode } from '@/lib/preferences'
import { invalidatePageProperties } from '@/lib/property-caches'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'

const changeMode = vi.fn<(mode: EditMode) => void>()
const afterFlush = (then: () => void): void => then()

function choiceOn(pageId: string) {
  return renderHook(({ id }) => useCanvasChoice(id, { changeMode, afterFlush }), {
    initialProps: { id: pageId },
  })
}

beforeEach(() => {
  changeMode.mockClear()
  seedBlocks()
  vi.mocked(invoke).mockImplementation(async (cmd, args) => dispatch(cmd, args))
})

describe('useCanvasChoice', () => {
  it('Blocks or Page shows a canvas page’s outline until Canvas is chosen or the page is left', async () => {
    const { pageId } = seedCanvas([])
    const other = seedCanvas([], 'Other board').pageId
    const { result, rerender } = choiceOn(pageId)
    await waitFor(() => expect(result.current.wanted).toBe(true))
    expect(result.current.option?.shown).toBe(true)

    act(() => result.current.leave('blocks'))
    expect(result.current.wanted).toBe(false)
    expect(result.current.option?.shown).toBe(false)
    expect(changeMode.mock.calls).toEqual([['blocks']])

    act(() => result.current.option?.onShow())
    expect(result.current.wanted).toBe(true)

    act(() => result.current.leave('page'))
    expect(result.current.wanted).toBe(false)
    rerender({ id: other })
    await waitFor(() => expect(result.current.wanted).toBe(true))
    rerender({ id: pageId })
    expect(result.current.wanted).toBe(true)
  })

  it('leaving a shown canvas waits for its open editor’s save; its outline’s own switch does not', async () => {
    const { pageId } = seedCanvas([])
    const pending: Array<() => void> = []
    const { result } = renderHook(() =>
      useCanvasChoice(pageId, { changeMode, afterFlush: (then) => void pending.push(then) }),
    )
    await waitFor(() => expect(result.current.wanted).toBe(true))

    act(() => result.current.leave('blocks'))
    expect(result.current.wanted).toBe(true)
    expect(changeMode).not.toHaveBeenCalled()

    act(() => pending.shift()?.())
    expect(result.current.wanted).toBe(false)
    expect(changeMode.mock.calls).toEqual([['blocks']])

    // The outline is shown: Blocks to Page is page mode's switch, which saves its own editor.
    act(() => result.current.leave('page'))
    expect(pending).toHaveLength(0)
    expect(changeMode.mock.calls).toEqual([['blocks'], ['page']])
  })

  it('a mode chosen on a page that is no canvas does not hide the canvas it becomes', async () => {
    const pageId = seedPlainPage('Plain')
    const { result } = choiceOn(pageId)
    await waitFor(() => expect(result.current.markerRead).toBe(true))
    expect(result.current.wanted).toBe(false)
    expect(result.current.option).toBeUndefined()

    act(() => result.current.leave('page'))
    expect(changeMode.mock.calls).toEqual([['page']])

    // The marker is set within the visit; the change feed has the page's properties read again.
    setText(pageId, 'canvas', 'true')
    act(() => invalidatePageProperties())
    await waitFor(() => expect(result.current.wanted).toBe(true))
    expect(result.current.option?.shown).toBe(true)
  })

  it('a canvas page turned off and on again within the visit opens as a canvas, though its outline was chosen', async () => {
    const { pageId } = seedCanvas([])
    const { result } = choiceOn(pageId)
    await waitFor(() => expect(result.current.wanted).toBe(true))
    act(() => result.current.leave('blocks'))
    expect(result.current.wanted).toBe(false)

    dispatch('delete_property', { blockId: pageId, key: 'canvas' })
    act(() => invalidatePageProperties())
    await waitFor(() => expect(result.current.option).toBeUndefined())
    setText(pageId, 'canvas', 'true')
    act(() => invalidatePageProperties())

    await waitFor(() => expect(result.current.wanted).toBe(true))
    expect(result.current.option?.shown).toBe(true)
  })

  it('a page whose properties cannot be read is no canvas, and its marker counts as read', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const { pageId } = seedCanvas([])
    vi.mocked(invoke).mockImplementation(() => Promise.reject(new Error('disk gone')))
    const { result } = choiceOn(pageId)

    await waitFor(() => expect(result.current.markerRead).toBe(true))
    expect(result.current.wanted).toBe(false)
    expect(result.current.option).toBeUndefined()
  })
})
