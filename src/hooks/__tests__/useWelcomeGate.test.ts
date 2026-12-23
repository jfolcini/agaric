/**
 * When the gestures come (`showGestures`): on a phone, in the session a line was
 * written in, once, and again after the welcome was asked for again. The
 * welcome's own gate is tested in `ShowWelcomeTourRow.test.tsx`.
 */

import { act, renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

import { listenersLeftBy } from '@/__tests__/helpers/listeners'
import { useShouldShowMobileChrome } from '@/hooks/useShouldShowMobileChrome'
import { useWelcomeGate } from '@/hooks/useWelcomeGate'
import { announceLineWritten, markGestureCoachMarkSeen } from '@/lib/gesture-coachmark'
import { markOnboardingDone, resetOnboarding } from '@/lib/onboarding'

vi.mock('@/hooks/useShouldShowMobileChrome', () => ({
  useShouldShowMobileChrome: vi.fn(() => true),
}))

const write = (text: string) => act(() => announceLineWritten(text))

beforeEach(() => {
  localStorage.clear()
  vi.mocked(useShouldShowMobileChrome).mockReturnValue(true)
})

it('the gestures wait for a line with text in it', () => {
  const { result } = renderHook(() => useWelcomeGate())
  expect(result.current.showGestures).toBe(false)
  write('  ')
  expect(result.current.showGestures).toBe(false)
  write('Buy milk')
  expect(result.current.showGestures).toBe(true)
})

it('a line brings no gestures where there is no touch chrome', () => {
  vi.mocked(useShouldShowMobileChrome).mockReturnValue(false)
  const { result } = renderHook(() => useWelcomeGate())
  write('Buy milk')
  expect(result.current.showGestures).toBe(false)
})

it('seen gestures stay away until the welcome is asked for again and a line is written', () => {
  markOnboardingDone()
  markGestureCoachMarkSeen()
  const { result } = renderHook(() => useWelcomeGate())
  write('Buy milk')
  expect(result.current.showGestures).toBe(false)

  act(() => resetOnboarding())
  expect(result.current).toEqual({ show: true, remountKey: 1, showGestures: false })
  write('Buy bread')
  expect(result.current.showGestures).toBe(true)

  // Asked for once more: the gestures make way for the welcome.
  act(() => resetOnboarding())
  expect(result.current.showGestures).toBe(false)
})

it('hears neither once unmounted', () => {
  const left = listenersLeftBy(window, () => renderHook(() => useWelcomeGate()).unmount())
  expect(left).toEqual([])
})
