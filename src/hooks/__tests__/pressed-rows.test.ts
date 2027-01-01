/** The hold that keeps a pressed row, and those around it, in its place until the last press is two seconds old. */

import { invoke } from '@tauri-apps/api/core'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlockRow } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import {
  HOLD_MS,
  pressRow,
  releaseRows,
  usePressedRow,
  usePressedRows,
  useRowsInPlace,
} from '@/hooks/pressed-rows'
import { DEBOUNCE_MS, recordBlockPropertyChange } from '@/lib/block-property-events'

/** What the backend holds for task `A`. */
let stored = { todo_state: 'TODO' as string | null, priority: '1' as string | null }

const stores = (change: Partial<typeof stored>) => () => {
  stored = { ...stored, ...change }
  return Promise.resolve(true)
}
const press = (change: Partial<typeof stored>, write = stores(change)) =>
  act(() => pressRow('A', change, write))
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
/** A change of the vault reaches the lists. */
const changed = async () => {
  recordBlockPropertyChange()
  await pass(DEBOUNCE_MS)
}

const list = (rows: string[], name = 'today') =>
  renderHook(({ rows: read, name: of }) => useRowsInPlace(read, of), {
    initialProps: { rows, name },
  })

beforeEach(() => {
  vi.useFakeTimers()
  stored = { todo_state: 'TODO', priority: '1' }
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands({ get_block: () => makeBlockRow({ id: 'A', ...stored }) }),
  )
})

afterEach(() => {
  releaseRows()
  vi.useRealTimers()
})

describe('useRowsInPlace', () => {
  it('keeps every list as it stood until two seconds after the last press, then shows what each has read', async () => {
    const open = list(['A', 'B', 'C'])
    const done = list([], 'done')
    await press({ todo_state: 'DONE' })
    open.rerender({ rows: ['B', 'C'], name: 'today' })
    done.rerender({ rows: ['A'], name: 'done' })
    await pass(HOLD_MS - 1)
    expect([open.result.current, done.result.current]).toEqual([['A', 'B', 'C'], []])

    await press({ todo_state: 'TODO' })
    await pass(HOLD_MS - 1)
    expect(open.result.current).toEqual(['A', 'B', 'C'])
    await pass(1)
    expect([open.result.current, done.result.current]).toEqual([['B', 'C'], ['A']])
  })

  it('counts from the answer of a slow write, not from its press', async () => {
    const open = list(['A', 'B'])
    let answer = (_: boolean) => {}
    act(() => {
      void pressRow('A', { todo_state: 'DONE' }, () => new Promise((resolve) => (answer = resolve)))
    })
    await pass(HOLD_MS * 2)
    open.rerender({ rows: ['B'], name: 'today' })
    expect(open.result.current).toEqual(['A', 'B'])
    await act(async () => answer(true))
    await pass(HOLD_MS - 1)
    expect(open.result.current).toEqual(['A', 'B'])
    await pass(1)
    expect(open.result.current).toEqual(['B'])
  })

  it('shows another day, and a list opened after the press, at once, and holds them from the next press', async () => {
    const first = list(['A', 'B'])
    await press({ todo_state: 'DONE' })
    first.rerender({ rows: ['X'], name: 'tomorrow' })
    const opened = list(['B', 'C'])
    expect([first.result.current, opened.result.current]).toEqual([['X'], ['B', 'C']])
    opened.rerender({ rows: ['B'], name: 'today' })
    expect(opened.result.current).toEqual(['B'])

    await press({ todo_state: 'TODO' })
    first.rerender({ rows: [], name: 'tomorrow' })
    opened.rerender({ rows: ['A', 'B'], name: 'today' })
    expect([first.result.current, opened.result.current]).toEqual([['X'], ['B']])
  })

  it('shows a list the press found not read yet as soon as it is', async () => {
    const { result, rerender } = renderHook(({ rows }) => useRowsInPlace(rows, 'today'), {
      initialProps: { rows: undefined as string[] | undefined },
    })
    await press({ todo_state: 'DONE' })
    expect(result.current).toBeUndefined()
    rerender({ rows: ['X'] })
    expect(result.current).toEqual(['X'])
  })

  it('keeps its rows while any press is under way, and lets go once its click is heard', async () => {
    const open = list(['A', 'B'])
    act(() => void document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })))
    open.rerender({ rows: ['B'], name: 'today' })
    act(() => void document.body.dispatchEvent(new Event('pointerup', { bubbles: true })))
    await pass(50)
    expect(open.result.current).toEqual(['A', 'B'])
    act(() => void document.body.dispatchEvent(new Event('click', { bubbles: true })))
    await pass(0)
    expect(open.result.current).toEqual(['B'])
  })

  it.each(['pointerup', 'pointercancel'])('lets go after a %s without a click', async (end) => {
    const open = list(['A', 'B'])
    act(() => void document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })))
    act(() => void document.body.dispatchEvent(new Event(end, { bubbles: true })))
    open.rerender({ rows: ['B'], name: 'today' })
    expect(open.result.current).toEqual(['A', 'B'])
    await pass(100)
    expect(open.result.current).toEqual(['B'])
  })

  it('lets go of a press whose end never came', async () => {
    const open = list(['A', 'B'])
    act(() => void document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })))
    open.rerender({ rows: ['B'], name: 'today' })
    await pass(HOLD_MS - 1)
    expect(open.result.current).toEqual(['A', 'B'])
    await pass(1)
    expect(open.result.current).toEqual(['B'])
  })

  it('a press elsewhere does not cut short the two seconds of a pressed row', async () => {
    const open = list(['A', 'B'])
    await press({ todo_state: 'DONE' })
    open.rerender({ rows: ['B'], name: 'today' })
    act(() => void document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })))
    act(() => void document.body.dispatchEvent(new Event('click', { bubbles: true })))
    await pass(HOLD_MS - 1)
    expect(open.result.current).toEqual(['A', 'B'])
  })

  it('lets go at once for a change that is meant to move a row', async () => {
    const open = list(['A', 'B'])
    await press({ todo_state: 'DONE' })
    open.rerender({ rows: ['B'], name: 'today' })
    act(() => releaseRows())
    expect(open.result.current).toEqual(['B'])
    // A later press is a hold of its own.
    await press({ todo_state: 'TODO' })
    open.rerender({ rows: ['A', 'B'], name: 'today' })
    expect(open.result.current).toEqual(['B'])
  })
})

describe('a pressed row', () => {
  const drawn = () => renderHook(() => usePressedRow('A')).result

  it('is drawn as the press left it before the write answers, and by its list again after the hold', async () => {
    const row = drawn()
    const rows = renderHook(() => usePressedRows()).result
    expect(row.current).toBeUndefined()
    act(() => {
      void pressRow('A', { todo_state: 'DONE' }, () => new Promise(() => {}))
    })
    expect(row.current).toEqual({ todo_state: 'DONE' })
    await press({ priority: '2' })
    expect(rows.current.get('A')).toEqual({ todo_state: 'DONE', priority: '2' })
    await pass(HOLD_MS)
    expect(row.current).toBeUndefined()
    expect(rows.current.size).toBe(0)
  })

  it('is drawn as it is stored when its write is refused', async () => {
    const row = drawn()
    await press({ todo_state: 'DONE' }, () => Promise.resolve(false))
    expect(row.current).toEqual({ todo_state: 'TODO' })
    await pass(HOLD_MS)
    expect(row.current).toBeUndefined()
  })

  it('is drawn as it is stored when its write is refused after the next press', async () => {
    const row = drawn()
    let refuse = () => {}
    act(() => {
      const refused = new Promise<boolean>((resolve) => (refuse = () => resolve(false)))
      void pressRow('A', { todo_state: 'DONE' }, () => refused)
    })
    let answer = () => {}
    act(() => {
      const written = new Promise<boolean>((resolve) => (answer = () => resolve(true)))
      void pressRow('B', { todo_state: 'DONE' }, () => written)
    })
    await act(async () => refuse())
    expect(row.current).toEqual({ todo_state: 'DONE' })
    await act(async () => answer())
    expect(row.current).toEqual({ todo_state: 'TODO' })
  })

  it('is drawn as an undo leaves it, and stands two seconds more', async () => {
    const row = drawn()
    await press({ todo_state: 'DONE' })
    await pass(HOLD_MS - DEBOUNCE_MS - 1)
    stored.todo_state = 'TODO'
    await changed()
    expect(row.current).toEqual({ todo_state: 'TODO' })
    await pass(HOLD_MS - 1)
    expect(row.current).toBeDefined()
    await pass(1)
    expect(row.current).toBeUndefined()
  })

  it('does not stand longer for a change of something else', async () => {
    const row = drawn()
    await press({ todo_state: 'DONE' })
    stored.priority = '3'
    await changed()
    await pass(HOLD_MS - DEBOUNCE_MS)
    expect(row.current).toBeUndefined()
  })

  it('keeps the last press over an answer asked for before it', async () => {
    const row = drawn()
    await press({ todo_state: 'DONE' })
    stored.todo_state = 'TODO'
    let answer = () => {}
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        get_block: async () => {
          await new Promise<void>((resolve) => (answer = resolve))
          return makeBlockRow({ id: 'A', todo_state: 'TODO' })
        },
      }),
    )
    await changed()
    await press({ todo_state: 'CANCELLED' })
    await act(async () => answer())
    expect(row.current).toEqual({ todo_state: 'CANCELLED' })
  })
})
