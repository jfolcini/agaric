/** Whether a text field has focus: on a touch phone, whether the keyboard is up. */

import { act, renderHook } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { listenersLeftBy } from '@/__tests__/helpers/listeners'
import { useLeaveFieldWithKeyboard, useTyping } from '@/hooks/useTyping'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

function mount<T extends HTMLElement>(el: T): T {
  document.body.append(el)
  return el
}

describe('useTyping', () => {
  it.each([
    ['an input', () => document.createElement('input')],
    ['a textarea', () => document.createElement('textarea')],
    [
      'a contenteditable',
      () => Object.assign(document.createElement('div'), { contentEditable: 'true' }),
    ],
  ])('is true while %s has focus', (_, make) => {
    const field = mount(make())
    const { result } = renderHook(() => useTyping())
    expect(result.current).toBe(false)
    act(() => field.focus())
    expect(result.current).toBe(true)
    act(() => field.blur())
    act(() => void vi.runAllTimers())
    expect(result.current).toBe(false)
  })

  it('is true at once when the field has focus as it mounts', () => {
    mount(document.createElement('input')).focus()
    expect(renderHook(() => useTyping()).result.current).toBe(true)
  })

  // A view that opens on its field focuses it in an effect of the same commit.
  it('is true when the field takes the focus while the hook mounts', () => {
    const field = mount(document.createElement('input'))
    const { result } = renderHook(() => {
      useLayoutEffect(() => field.focus(), [])
      return useTyping()
    })
    expect(result.current).toBe(true)
  })

  it('counts only the fields inside the selector', () => {
    const editor = mount(Object.assign(document.createElement('div'), { className: 'editor' }))
    const inside = document.createElement('textarea')
    editor.append(inside)
    const outside = mount(document.createElement('input'))
    const { result } = renderHook(() => useTyping('.editor'))
    act(() => outside.focus())
    expect(result.current).toBe(false)
    act(() => inside.focus())
    expect(result.current).toBe(true)
  })

  it('is false while a button has focus', () => {
    const button = mount(document.createElement('button'))
    const { result } = renderHook(() => useTyping())
    act(() => button.focus())
    act(() => void vi.runAllTimers())
    expect(result.current).toBe(false)
  })

  // The press of a tap blurs the field; the release and its click come in the same task.
  it('stays true until the task that blurred the field is over', () => {
    const field = mount(document.createElement('input'))
    const { result } = renderHook(() => useTyping())
    act(() => field.focus())
    act(() => field.blur())
    expect(result.current).toBe(true)
  })

  it('stays true when focus goes from one field to another', () => {
    const first = mount(document.createElement('input'))
    const second = mount(document.createElement('input'))
    const { result } = renderHook(() => useTyping())
    act(() => first.focus())
    act(() => first.blur())
    act(() => second.focus())
    act(() => void vi.runAllTimers())
    expect(result.current).toBe(true)
  })

  it('stops listening once unmounted', () => {
    expect(listenersLeftBy(document, () => renderHook(() => useTyping()).unmount())).toEqual([])
  })
})

describe('useLeaveFieldWithKeyboard', () => {
  const { innerWidth, innerHeight } = window
  const resize = (width: number, height: number) => {
    Object.assign(window, { innerWidth: width, innerHeight: height })
    window.dispatchEvent(new Event('resize'))
  }
  beforeEach(() => resize(400, 800))
  afterEach(() => resize(innerWidth, innerHeight))

  it.each([
    ['in one step', [480, 800], false],
    ['in several', [480, 560, 640], false],
    ['to a lower keyboard', [480, 560], true],
  ])('as the window grows back %s', (_, heights, stays) => {
    const field = mount(document.createElement('input'))
    renderHook(() => useLeaveFieldWithKeyboard())
    field.focus()
    for (const height of heights) resize(400, height)
    expect(document.activeElement === field).toBe(stays)
  })

  // Leaving the app puts the keyboard away. On the way back the page has its new height as it
  // becomes visible, and hears of it only after.
  it('stays in the field as the app comes back, until the keyboard is put away', () => {
    const field = mount(document.createElement('input'))
    renderHook(() => useLeaveFieldWithKeyboard())
    field.focus()
    resize(400, 480)
    Object.assign(window, { innerHeight: 800 })
    document.dispatchEvent(new Event('visibilitychange'))
    resize(400, 800)
    expect(field).toHaveFocus()

    resize(400, 480)
    resize(400, 800)
    expect(field).not.toHaveFocus()
  })

  it('stays in the field as the phone turns', () => {
    const field = mount(document.createElement('input'))
    renderHook(() => useLeaveFieldWithKeyboard())
    field.focus()
    resize(800, 200)
    resize(400, 800)
    expect(field).toHaveFocus()
  })

  it('stops listening once unmounted', () => {
    const unmounted = () => renderHook(() => useLeaveFieldWithKeyboard()).unmount()
    expect(listenersLeftBy(document, unmounted)).toEqual([])
    expect(listenersLeftBy(window, unmounted)).toEqual([])
  })
})
