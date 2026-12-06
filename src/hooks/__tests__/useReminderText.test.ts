/**
 * Tests for useReminderText — the app-shell effect that hands the backend's
 * reminder job its notification words in the UI language.
 *
 * The backend is a mocked `setReminderText` over an in-memory store, so the
 * assertions are on what the store HOLDS after each language.
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useReminderText } from '@/hooks/useReminderText'
import type { ReminderText } from '@/lib/bindings'
import { i18n } from '@/lib/i18n'
import { setLocale } from '@/lib/i18n/set-locale'
import { logger } from '@/lib/logger'

const mockSetReminderText = vi.fn()
vi.mock('@/lib/bindings', () => ({
  commands: {
    setReminderText: (...args: unknown[]) => mockSetReminderText(...args),
  },
}))

/** The in-memory `app_settings` rows the mocked command writes. */
let stored: ReminderText | undefined

beforeEach(() => {
  vi.clearAllMocks()
  stored = undefined
  mockSetReminderText.mockImplementation((text: ReminderText) => {
    stored = { ...text }
    return Promise.resolve({ status: 'ok', data: null })
  })
})

afterEach(async () => {
  // i18next is a singleton shared by every suite in this worker.
  await act(async () => {
    await i18n.changeLanguage('en')
  })
})

describe('useReminderText', () => {
  it('stores the translated text at mount and again after a language change', async () => {
    renderHook(() => useReminderText())
    await waitFor(() => {
      expect(stored).toEqual({ channelName: 'Reminders', dueToday: 'Due today' })
    })

    await act(async () => {
      await setLocale('es')
    })

    await waitFor(() => {
      expect(stored).toEqual({ channelName: 'Recordatorios', dueToday: 'Vence hoy' })
    })
  })

  it('logs a rejected save instead of swallowing it', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const err = new Error('database is locked')
    mockSetReminderText.mockRejectedValue(err)

    renderHook(() => useReminderText())

    await waitFor(() => {
      expect(warn).toHaveBeenCalledWith(
        'useReminderText',
        'saving the reminder text failed',
        { language: 'en' },
        err,
      )
    })
  })
})
