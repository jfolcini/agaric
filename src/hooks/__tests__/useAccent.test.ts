import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { useAccent } from '@/hooks/useAccent'
import { ACCENTS } from '@/lib/preferences'
import { TAG_COLOR_PRESETS } from '@/lib/tag-colors'
import { useSpaceStore } from '@/stores/space'

const KEY = 'agaric:accent'
const applied = () => ({
  accent: document.documentElement.getAttribute('data-accent'),
  seed: document.documentElement.style.getPropertyValue('--accent-seed'),
})
const NONE = { accent: null, seed: '' }

const space = (id: string, accent_color: string | null) => ({ id, name: id, accent_color })

afterEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-accent')
  document.documentElement.style.removeProperty('--accent-seed')
  useSpaceStore.setState({ currentSpaceId: null, availableSpaces: [] })
})

describe('useAccent', () => {
  it('stores the unpicked accent as "default" and leaves the theme alone', () => {
    const { result } = renderHook(() => useAccent())

    expect(result.current.accent).toBe('default')
    expect(localStorage.getItem(KEY)).toBe('default')
    expect(applied()).toEqual(NONE)
  })

  it('offers every preset colour', () => {
    expect(ACCENTS).toEqual(['default', 'space', ...TAG_COLOR_PRESETS.map(({ value }) => value)])
  })

  it('applies a stored colour, a pick, and the default again', () => {
    localStorage.setItem(KEY, 'accent-rose')
    const { result } = renderHook(() => useAccent())
    expect(applied()).toEqual({ accent: 'accent-rose', seed: 'var(--accent-rose)' })

    act(() => result.current.setAccent('accent-orange'))
    expect(localStorage.getItem(KEY)).toBe('accent-orange')
    expect(applied()).toEqual({ accent: 'accent-orange', seed: 'var(--accent-orange)' })

    act(() => result.current.setAccent('default'))
    expect(localStorage.getItem(KEY)).toBe('default')
    expect(applied()).toEqual(NONE)
  })

  it('falls back to the default for an unknown stored value', () => {
    localStorage.setItem(KEY, 'accent-teal')
    renderHook(() => useAccent())
    expect(applied()).toEqual(NONE)
  })

  it('follows the active space, and a colour changed in it', () => {
    localStorage.setItem(KEY, 'space')
    useSpaceStore.setState({
      currentSpaceId: 'A',
      availableSpaces: [space('A', 'accent-emerald'), space('B', 'accent-rose')],
    })
    renderHook(() => useAccent())
    expect(applied()).toEqual({ accent: 'space', seed: 'var(--accent-emerald)' })

    act(() => {
      useSpaceStore.getState().setCurrentSpace('B')
    })
    expect(applied().seed).toBe('var(--accent-rose)')

    act(() => {
      useSpaceStore.setState({ availableSpaces: [space('B', 'accent-amber')] })
    })
    expect(applied().seed).toBe('var(--accent-amber)')
  })

  it.each([null, 'accent-from-a-newer-version'])('seeds blue for a space colour of %s', (color) => {
    localStorage.setItem(KEY, 'space')
    useSpaceStore.setState({ currentSpaceId: 'A', availableSpaces: [space('A', color)] })
    renderHook(() => useAccent())
    expect(applied()).toEqual({ accent: 'space', seed: 'var(--accent-blue)' })
  })
})
