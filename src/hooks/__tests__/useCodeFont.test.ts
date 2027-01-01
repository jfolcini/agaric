import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useCodeFont } from '@/hooks/useCodeFont'
import { logger } from '@/lib/logger'

const KEY = 'agaric:code-font'
const SYSTEM = 'var(--font-system-mono)'
const root = document.documentElement
const applied = () => root.style.getPropertyValue('--code-font')
const stored = (): unknown => JSON.parse(localStorage.getItem(KEY) ?? 'null')

afterEach(() => {
  localStorage.clear()
  root.style.removeProperty('--code-font')
  vi.restoreAllMocks()
})

describe('useCodeFont', () => {
  it('stores the unpicked typeface as "default", and leaves code in the system’s', () => {
    const { result } = renderHook(() => useCodeFont())

    expect(result.current.codeFont).toEqual({ face: 'default', name: '' })
    expect(stored()).toEqual({ face: 'default', name: '' })
    expect(applied()).toBe(SYSTEM)
  })

  it('applies a stored typeface', () => {
    localStorage.setItem(KEY, '{"face":"jetbrains-mono","name":""}')
    renderHook(() => useCodeFont())

    expect(applied()).toBe(`"JetBrains Mono Variable", ${SYSTEM}`)
  })

  it('persists a typed font, and the system’s again with the name kept', () => {
    const { result } = renderHook(() => useCodeFont())

    act(() => result.current.setCodeFont({ face: 'other', name: 'Hack' }))
    expect(stored()).toEqual({ face: 'other', name: 'Hack' })
    expect(applied()).toBe(`"Hack", ${SYSTEM}`)

    act(() => result.current.setCodeFont({ face: 'default', name: 'Hack' }))
    expect(stored()).toEqual({ face: 'default', name: 'Hack' })
    expect(applied()).toBe(SYSTEM)
  })

  it.each(['', '   '])('reads the empty name %j as the system’s', (name) => {
    localStorage.setItem(KEY, JSON.stringify({ face: 'other', name }))
    renderHook(() => useCodeFont())
    expect(applied()).toBe(SYSTEM)
  })

  it.each([
    ['not json', 'Fira Code'],
    ['an unknown face', '{"face":"comic","name":""}'],
    ['no name', '{"face":"other"}'],
  ])('falls back to the default for a stored value with %s', (_what, raw) => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {})
    localStorage.setItem(KEY, raw)
    const { result } = renderHook(() => useCodeFont())
    expect(result.current.codeFont).toEqual({ face: 'default', name: '' })
  })
})
