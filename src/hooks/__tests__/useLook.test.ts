/** `useLook` as the system's contrast changes; what it puts on the page is `useTheme.test.ts`'s. */

import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { listenersLeftBy } from '@/__tests__/helpers/listeners'
import { useLook } from '@/hooks/useLook'

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

it('is Spore until one is picked', () => {
  expect(renderHook(() => useLook()).result.current).toMatchObject({
    picked: 'spore',
    look: 'spore',
  })
})

it('goes to Plain as more contrast is turned on, and stops listening once unmounted', () => {
  localStorage.setItem('agaric:look', 'spore')
  const query = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', () => query)
  const left = listenersLeftBy(query, () => {
    const { result, unmount } = renderHook(() => useLook())
    expect(result.current).toMatchObject({ picked: 'spore', look: 'spore', plainOnly: false })

    query.matches = true
    act(() => void query.dispatchEvent(new Event('change')))
    expect(result.current).toMatchObject({ picked: 'spore', look: 'plain', plainOnly: true })
    unmount()
  })
  expect(left).toEqual([])
})
