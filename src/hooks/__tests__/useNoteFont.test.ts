import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { useNoteFont } from '@/hooks/useNoteFont'

const KEY = 'agaric:note-font'
const applied = () => document.documentElement.getAttribute('data-note-font')

afterEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-note-font')
})

describe('useNoteFont', () => {
  it('stores the unpicked typeface as "default", never as a face, and marks nothing', () => {
    const { result } = renderHook(() => useNoteFont())

    expect(result.current.noteFont).toBe('default')
    expect(localStorage.getItem(KEY)).toBe('default')
    expect(applied()).toBeNull()
  })

  it('applies a stored typeface', () => {
    localStorage.setItem(KEY, 'literata')
    const { result } = renderHook(() => useNoteFont())

    expect(result.current.noteFont).toBe('literata')
    expect(applied()).toBe('literata')
  })

  it('falls back to the default for an unknown stored value', () => {
    localStorage.setItem(KEY, 'comic')
    const { result } = renderHook(() => useNoteFont())

    expect(result.current.noteFont).toBe('default')
    expect(applied()).toBeNull()
  })

  it('persists and applies a pick, and the default again', () => {
    const { result } = renderHook(() => useNoteFont())

    for (const font of ['hyperlegible', 'inter', 'system'] as const) {
      act(() => result.current.setNoteFont(font))
      expect(localStorage.getItem(KEY)).toBe(font)
      expect(applied()).toBe(font)
    }

    act(() => result.current.setNoteFont('default'))
    expect(localStorage.getItem(KEY)).toBe('default')
    expect(applied()).toBeNull()
  })
})
