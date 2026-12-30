import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useSpellCheckLanguage } from '@/hooks/useSpellCheckLanguage'
import { i18n } from '@/lib/i18n'
import { setLocale } from '@/lib/i18n/set-locale'
import { logger } from '@/lib/logger'

const send = vi.fn()
vi.mock('@/lib/bindings', () => ({
  commands: { setSpellCheckLanguage: (language: string) => send(language) },
}))

/** The language the backend was last told. */
let checked: string | undefined

beforeEach(() => {
  vi.clearAllMocks()
  checked = undefined
  send.mockImplementation((language: string) => {
    checked = language
    return Promise.resolve({ status: 'ok', data: null })
  })
})

afterEach(async () => {
  await act(async () => {
    await i18n.changeLanguage('en')
  })
})

describe('useSpellCheckLanguage', () => {
  it('sends the shown language at mount and after a change', async () => {
    renderHook(() => useSpellCheckLanguage())
    await waitFor(() => expect(checked).toBe('en'))

    await act(async () => {
      await setLocale('de')
    })

    await waitFor(() => expect(checked).toBe('de'))
  })

  it('logs a refusal', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const err = new Error('no window')
    send.mockRejectedValue(err)

    renderHook(() => useSpellCheckLanguage())

    await waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        'useSpellCheckLanguage',
        'turning on the spell check failed',
        { language: 'en' },
        err,
      ),
    )
  })
})
