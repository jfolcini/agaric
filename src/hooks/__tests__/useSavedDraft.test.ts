import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'

import { useSavedDraft } from '@/hooks/useSavedDraft'

const field = (saved: string) =>
  renderHook(({ stored }) => useSavedDraft(stored), { initialProps: { stored: saved } })

it('shows the saved value, and each one after it', () => {
  const { result, rerender } = field('a')
  expect(result.current.value).toBe('a')
  rerender({ stored: 'b' })
  expect(result.current.value).toBe('b')
})

it('keeps typed text when another value is saved, until its own is', () => {
  const { result, rerender } = field('a')
  act(() => result.current.type('typed'))
  rerender({ stored: 'b' })
  expect(result.current.value).toBe('typed')
  rerender({ stored: 'typed' })
  rerender({ stored: 'c' })
  expect(result.current.value).toBe('c')
})

it('keeps what was sent only until the next saved value', () => {
  const { result, rerender } = field('a')
  act(() => result.current.send(' sent '))
  expect(result.current.value).toBe(' sent ')
  rerender({ stored: 'sent' })
  expect(result.current.value).toBe('sent')
})

it('drops the text for the saved value', () => {
  const { result } = field('a')
  act(() => result.current.type('typed'))
  act(() => result.current.drop())
  expect(result.current.value).toBe('a')
})
