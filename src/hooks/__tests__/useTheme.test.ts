/**
 * Tests for useTheme hook.
 *
 * Validates:
 *  - Theme cycling: auto → dark → light → auto
 *  - localStorage persistence
 *  - .dark class applied to document.documentElement
 *  - System dark mode respected in auto mode
 * VSCode-inspired themes (solarized-light, solarized-dark, dracula, one-dark-pro)
 */

import { readFileSync } from 'node:fs'

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useLook } from '@/hooks/useLook'
import {
  __resetThemeStoreForTests,
  applyStoredTheme,
  cycleThemePreference,
  THEME_CLASSES,
  type ThemePreference,
  useTheme,
} from '@/hooks/useTheme'
import type { AndroidThemeBridge } from '@/lib/platform/android-theme-bridge'
import { LOOK_NAMES } from '@/lib/preferences'
import { fillPageForPrint } from '@/lib/print-fill'

// Mock matchMedia
let mockDarkQuery = false
let mockPlainOnlyQuery = false
const mockAddEventListener = vi.fn()
const mockRemoveEventListener = vi.fn()

/** All theme-related CSS classes the hook may add or remove. */
const ALL_THEME_CLASSES = [
  'dark',
  'theme-solarized-light',
  'theme-solarized-dark',
  'theme-dracula',
  'theme-one-dark-pro',
]

beforeEach(() => {
  vi.clearAllMocks()
  mockDarkQuery = false
  mockPlainOnlyQuery = false
  localStorage.clear()
  __resetThemeStoreForTests()
  for (const cls of ALL_THEME_CLASSES) document.documentElement.classList.remove(cls)

  Object.defineProperty(window, 'matchMedia', {
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-color-scheme: dark)' ? mockDarkQuery : mockPlainOnlyQuery,
      media: query,
      addEventListener: mockAddEventListener,
      removeEventListener: mockRemoveEventListener,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
    configurable: true,
    writable: true,
  })
})

afterEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-look')
  for (const cls of ALL_THEME_CLASSES) document.documentElement.classList.remove(cls)
})

describe('useTheme', () => {
  it('defaults to auto theme', () => {
    const { result } = renderHook(() => useTheme())
    expect(result.current.theme).toBe('auto')
  })

  it('reads initial theme from localStorage', () => {
    localStorage.setItem('theme-preference', 'dark')
    const { result } = renderHook(() => useTheme())
    expect(result.current.theme).toBe('dark')
    expect(result.current.isDark).toBe(true)
  })

  it('cycles with smart skip (system light: auto → dark → light → dark)', () => {
    // system=light, so auto resolves to light; skip states that don't change isDark
    const { result } = renderHook(() => useTheme())
    expect(result.current.theme).toBe('auto')

    act(() => cycleThemePreference())
    expect(result.current.theme).toBe('dark')

    act(() => cycleThemePreference())
    expect(result.current.theme).toBe('light')

    // light→auto would be a no-op (both light), so skip to dark
    act(() => cycleThemePreference())
    expect(result.current.theme).toBe('dark')
  })

  it('persists theme choice to localStorage', () => {
    act(() => cycleThemePreference())
    expect(localStorage.getItem('theme-preference')).toBe('dark')

    act(() => cycleThemePreference())
    expect(localStorage.getItem('theme-preference')).toBe('light')

    // light→auto skipped (both light with system=light), goes to dark
    act(() => cycleThemePreference())
    expect(localStorage.getItem('theme-preference')).toBe('dark')
  })

  it('applies .dark class when isDark is true', () => {
    localStorage.setItem('theme-preference', 'dark')
    renderHook(() => useTheme())
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it('prints on the light palette and restores the theme after printing (#6558)', () => {
    localStorage.setItem('theme-preference', 'dracula')
    renderHook(() => useTheme())
    const classes = () => [...document.documentElement.classList].toSorted()

    act(() => {
      window.dispatchEvent(new Event('beforeprint'))
    })
    expect(classes()).toEqual([])
    act(() => {
      window.dispatchEvent(new Event('afterprint'))
    })
    expect(classes()).toEqual(['dark', 'theme-dracula'])
  })

  it('removes .dark class when isDark is false', () => {
    localStorage.setItem('theme-preference', 'light')
    renderHook(() => useTheme())
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })

  it('respects system dark mode when theme is auto', () => {
    mockDarkQuery = true
    const { result } = renderHook(() => useTheme())
    expect(result.current.theme).toBe('auto')
    expect(result.current.isDark).toBe(true)
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it('isDark is false in auto mode when system is light', () => {
    mockDarkQuery = false
    const { result } = renderHook(() => useTheme())
    expect(result.current.theme).toBe('auto')
    expect(result.current.isDark).toBe(false)
  })

  it('isDark is true when theme is dark regardless of system', () => {
    mockDarkQuery = false
    localStorage.setItem('theme-preference', 'dark')
    const { result } = renderHook(() => useTheme())
    expect(result.current.isDark).toBe(true)
  })

  it('isDark is false when theme is light regardless of system', () => {
    mockDarkQuery = true
    localStorage.setItem('theme-preference', 'light')
    const { result } = renderHook(() => useTheme())
    expect(result.current.isDark).toBe(false)
  })

  it('ignores invalid localStorage values', () => {
    localStorage.setItem('theme-preference', 'invalid-value')
    const { result } = renderHook(() => useTheme())
    expect(result.current.theme).toBe('auto')
  })

  it('skips dark when system is dark (auto → light)', () => {
    mockDarkQuery = true
    const { result } = renderHook(() => useTheme())
    expect(result.current.theme).toBe('auto')
    expect(result.current.isDark).toBe(true)

    // auto(dark) → dark would be a no-op, so skip to light
    act(() => cycleThemePreference())
    expect(result.current.theme).toBe('light')
    expect(result.current.isDark).toBe(false)
  })

  it('skips auto when system is light (light → dark)', () => {
    mockDarkQuery = false
    localStorage.setItem('theme-preference', 'light')
    const { result } = renderHook(() => useTheme())
    expect(result.current.theme).toBe('light')
    expect(result.current.isDark).toBe(false)

    // light(light) → auto would be a no-op (both light with system=light), so skip to dark
    act(() => cycleThemePreference())
    expect(result.current.theme).toBe('dark')
    expect(result.current.isDark).toBe(true)
  })

  it('comes back to a dark theme that was chosen before choices were kept', () => {
    localStorage.setItem('theme-preference', 'dracula')
    const { result } = renderHook(() => useTheme())
    act(() => result.current.setTheme('light'))
    act(() => cycleThemePreference())
    expect(result.current.theme).toBe('dracula')
  })

  it('holds the transitions off for a new theme, not for a view that opens with the old one', async () => {
    const root = document.documentElement
    const { result } = renderHook(() => useTheme())
    await waitFor(() => expect(root).not.toHaveAttribute('data-theme-changing'))
    renderHook(() => useTheme())
    expect(root).not.toHaveAttribute('data-theme-changing')
    act(() => result.current.setTheme('dracula'))
    expect(root).toHaveAttribute('data-theme-changing')
    await waitFor(() => expect(root).not.toHaveAttribute('data-theme-changing'))
  })

  // ── VSCode-inspired themes ─────────────────────────────────

  describe('setTheme', () => {
    it('sets theme to solarized-light and applies correct classes', () => {
      const { result } = renderHook(() => useTheme())

      act(() => result.current.setTheme('solarized-light'))

      expect(result.current.theme).toBe('solarized-light')
      expect(result.current.isDark).toBe(false)
      const cls = document.documentElement.classList
      expect(cls.contains('theme-solarized-light')).toBe(true)
      expect(cls.contains('dark')).toBe(false)
      expect(cls.contains('theme-solarized-dark')).toBe(false)
      expect(cls.contains('theme-dracula')).toBe(false)
      expect(cls.contains('theme-one-dark-pro')).toBe(false)
    })

    it('sets theme to solarized-dark and applies .dark + theme-solarized-dark', () => {
      const { result } = renderHook(() => useTheme())

      act(() => result.current.setTheme('solarized-dark'))

      expect(result.current.theme).toBe('solarized-dark')
      expect(result.current.isDark).toBe(true)
      const cls = document.documentElement.classList
      expect(cls.contains('dark')).toBe(true)
      expect(cls.contains('theme-solarized-dark')).toBe(true)
      expect(cls.contains('theme-solarized-light')).toBe(false)
      expect(cls.contains('theme-dracula')).toBe(false)
      expect(cls.contains('theme-one-dark-pro')).toBe(false)
    })

    it('sets theme to dracula and applies .dark + theme-dracula', () => {
      const { result } = renderHook(() => useTheme())

      act(() => result.current.setTheme('dracula'))

      expect(result.current.theme).toBe('dracula')
      expect(result.current.isDark).toBe(true)
      const cls = document.documentElement.classList
      expect(cls.contains('dark')).toBe(true)
      expect(cls.contains('theme-dracula')).toBe(true)
      expect(cls.contains('theme-solarized-dark')).toBe(false)
      expect(cls.contains('theme-solarized-light')).toBe(false)
      expect(cls.contains('theme-one-dark-pro')).toBe(false)
    })

    it('sets theme to one-dark-pro and applies .dark + theme-one-dark-pro', () => {
      const { result } = renderHook(() => useTheme())

      act(() => result.current.setTheme('one-dark-pro'))

      expect(result.current.theme).toBe('one-dark-pro')
      expect(result.current.isDark).toBe(true)
      const cls = document.documentElement.classList
      expect(cls.contains('dark')).toBe(true)
      expect(cls.contains('theme-one-dark-pro')).toBe(true)
      expect(cls.contains('theme-dracula')).toBe(false)
      expect(cls.contains('theme-solarized-dark')).toBe(false)
      expect(cls.contains('theme-solarized-light')).toBe(false)
    })

    it('persists the chosen theme to localStorage', () => {
      const { result } = renderHook(() => useTheme())

      act(() => result.current.setTheme('dracula'))
      expect(localStorage.getItem('theme-preference')).toBe('dracula')

      act(() => result.current.setTheme('solarized-light'))
      expect(localStorage.getItem('theme-preference')).toBe('solarized-light')

      act(() => result.current.setTheme('one-dark-pro'))
      expect(localStorage.getItem('theme-preference')).toBe('one-dark-pro')
    })

    it('rereads persisted custom theme on mount', () => {
      localStorage.setItem('theme-preference', 'dracula')
      const { result } = renderHook(() => useTheme())
      expect(result.current.theme).toBe('dracula')
      expect(result.current.isDark).toBe(true)
      expect(document.documentElement.classList.contains('theme-dracula')).toBe(true)
      expect(document.documentElement.classList.contains('dark')).toBe(true)
    })

    it('removes prior theme classes when switching themes', () => {
      const { result } = renderHook(() => useTheme())

      act(() => result.current.setTheme('dracula'))
      expect(document.documentElement.classList.contains('theme-dracula')).toBe(true)

      act(() => result.current.setTheme('solarized-light'))
      // Dracula class must be removed when switching to Solarized Light
      expect(document.documentElement.classList.contains('theme-dracula')).toBe(false)
      expect(document.documentElement.classList.contains('dark')).toBe(false)
      expect(document.documentElement.classList.contains('theme-solarized-light')).toBe(true)
    })

    it('setting same theme is a no-op (no re-render, no extra writes)', () => {
      localStorage.setItem('theme-preference', 'dracula')
      const { result } = renderHook(() => useTheme())
      expect(result.current.theme).toBe('dracula')

      const setItemSpy = vi.spyOn(window.localStorage, 'setItem')
      act(() => result.current.setTheme('dracula'))
      expect(setItemSpy).not.toHaveBeenCalled()
      setItemSpy.mockRestore()
    })

    it('returning from custom dark theme to light via setTheme strips .dark', () => {
      const { result } = renderHook(() => useTheme())

      act(() => result.current.setTheme('one-dark-pro'))
      expect(document.documentElement.classList.contains('dark')).toBe(true)

      act(() => result.current.setTheme('light'))
      expect(document.documentElement.classList.contains('dark')).toBe(false)
      expect(document.documentElement.classList.contains('theme-one-dark-pro')).toBe(false)
    })
  })

  describe('readPreference validates stored value', () => {
    it('accepts solarized-light', () => {
      localStorage.setItem('theme-preference', 'solarized-light')
      const { result } = renderHook(() => useTheme())
      expect(result.current.theme).toBe('solarized-light')
    })

    it('accepts solarized-dark', () => {
      localStorage.setItem('theme-preference', 'solarized-dark')
      const { result } = renderHook(() => useTheme())
      expect(result.current.theme).toBe('solarized-dark')
    })

    it('accepts dracula', () => {
      localStorage.setItem('theme-preference', 'dracula')
      const { result } = renderHook(() => useTheme())
      expect(result.current.theme).toBe('dracula')
    })

    it('accepts one-dark-pro', () => {
      localStorage.setItem('theme-preference', 'one-dark-pro')
      const { result } = renderHook(() => useTheme())
      expect(result.current.theme).toBe('one-dark-pro')
    })
  })

  describe('cycleThemePreference from a custom theme re-enters the classic cycle', () => {
    it('toggling from solarized-dark moves to a non-dark classic state', () => {
      mockDarkQuery = false
      localStorage.setItem('theme-preference', 'solarized-dark')
      const { result } = renderHook(() => useTheme())
      expect(result.current.isDark).toBe(true)

      act(() => cycleThemePreference())
      // prev is solarized-dark (dark). Classic cycle index is -1; first candidate
      // is 'auto' (system=light → light) which differs in isDark, so we land there.
      expect(result.current.theme).toBe('auto')
      expect(result.current.isDark).toBe(false)
      expect(document.documentElement.classList.contains('dark')).toBe(false)
      expect(document.documentElement.classList.contains('theme-solarized-dark')).toBe(false)
    })

    it('toggling from dracula (dark) lands on a non-dark classic state', () => {
      mockDarkQuery = false
      localStorage.setItem('theme-preference', 'dracula')
      const { result } = renderHook(() => useTheme())
      expect(result.current.isDark).toBe(true)

      act(() => cycleThemePreference())
      expect(result.current.isDark).toBe(false)
      expect(document.documentElement.classList.contains('theme-dracula')).toBe(false)
    })

    it('toggling from solarized-light (light) lands on a dark classic state', () => {
      mockDarkQuery = false
      localStorage.setItem('theme-preference', 'solarized-light')
      const { result } = renderHook(() => useTheme())
      expect(result.current.isDark).toBe(false)

      act(() => cycleThemePreference())
      expect(result.current.isDark).toBe(true)
      expect(document.documentElement.classList.contains('theme-solarized-light')).toBe(false)
      expect(document.documentElement.classList.contains('dark')).toBe(true)
    })
  })

  describe('cycleThemePreference goes back to the theme picked for the other side', () => {
    const classes = () => [...document.documentElement.classList]

    it('from Dracula to the picked Solarized Light, and back', () => {
      mockDarkQuery = false
      const { result } = renderHook(() => useTheme())
      act(() => result.current.setTheme('solarized-light'))
      act(() => result.current.setTheme('dracula'))

      act(() => cycleThemePreference())
      expect(classes()).toEqual(['theme-solarized-light'])
      act(() => cycleThemePreference())
      expect(classes()).toEqual(['dark', 'theme-dracula'])
    })

    it('knows a theme that was picked before picks were kept', () => {
      mockDarkQuery = false
      localStorage.setItem('theme-preference', 'one-dark-pro')
      renderHook(() => useTheme())

      act(() => cycleThemePreference())
      expect(classes()).toEqual([])
      act(() => cycleThemePreference())
      expect(classes()).toEqual(['dark', 'theme-one-dark-pro'])
    })

    it('drops a dark theme for Dark once Dark is picked', () => {
      mockDarkQuery = false
      const { result } = renderHook(() => useTheme())
      act(() => result.current.setTheme('dracula'))
      act(() => result.current.setTheme('dark'))
      act(() => result.current.setTheme('light'))

      act(() => cycleThemePreference())
      expect(classes()).toEqual(['dark'])
    })
  })

  describe('the look (#7594)', () => {
    const shown = () => document.documentElement.getAttribute('data-look')

    // Who gets it: the first start with looks decides, by what the device has stored.
    it.each([
      { theme: null, look: null, gets: 'spore' },
      { theme: 'auto', look: null, gets: 'spore' },
      { theme: 'light', look: null, gets: 'plain' },
      { theme: 'dark', look: null, gets: 'plain' },
      { theme: 'solarized-light', look: null, gets: 'plain' },
      { theme: 'solarized-dark', look: null, gets: 'plain' },
      { theme: 'dracula', look: null, gets: 'plain' },
      { theme: 'one-dark-pro', look: null, gets: 'plain' },
      // The versions before wrote `default` where nobody had picked a look.
      { theme: null, look: 'default', gets: 'spore' },
      { theme: 'dark', look: 'default', gets: 'plain' },
      { theme: null, look: 'plain', gets: 'plain' },
      { theme: 'dark', look: 'spore', gets: 'spore' },
      { theme: 'dark', look: 'fly-agaric', gets: 'fly-agaric' },
      { theme: null, look: 'foxfire', gets: 'foxfire' },
    ])(
      'a device with theme $theme and look $look gets $gets, for good',
      ({ theme, look, gets }) => {
        if (theme !== null) localStorage.setItem('theme-preference', theme)
        if (look !== null) localStorage.setItem('agaric:look', look)
        applyStoredTheme()
        expect(localStorage.getItem('agaric:look')).toBe(gets)
        // Neither another theme nor the next start changes it.
        for (const later of ['dark', 'auto', 'light']) {
          localStorage.setItem('theme-preference', later)
          applyStoredTheme()
          expect(shown(), later).toBe(gets)
        }
      },
    )

    it.each(['light', 'dark', 'auto'] as const)('shows a picked look on %s', (theme) => {
      localStorage.setItem('theme-preference', theme)
      const { result } = renderHook(() => ({ theme: useTheme(), look: useLook() }))
      act(() => result.current.look.setLook('spore'))
      expect(localStorage.getItem('agaric:look')).toBe('spore')
      expect(result.current.theme.look).toBe('spore')
      expect(shown()).toBe('spore')
    })

    it.each(['solarized-light', 'solarized-dark', 'dracula', 'one-dark-pro'] as const)(
      'leaves %s plain, and comes back with Light',
      (theme) => {
        localStorage.setItem('agaric:look', 'spore')
        localStorage.setItem('theme-preference', theme)
        const { result } = renderHook(() => useTheme())
        expect(result.current.look).toBe('plain')
        expect(shown()).toBe('plain')
        act(() => result.current.setTheme('light'))
        expect(shown()).toBe('spore')
      },
    )

    it('is Plain under more contrast and forced colours, and the pick stays', () => {
      localStorage.setItem('agaric:look', 'spore')
      const { result } = renderHook(() => ({ theme: useTheme(), look: useLook() }))
      expect(shown()).toBe('spore')

      mockPlainOnlyQuery = true
      act(() => {
        for (const [, listener] of mockAddEventListener.mock.calls) (listener as () => void)()
      })
      expect(window.matchMedia).toHaveBeenCalledWith(
        '(prefers-contrast: more), (forced-colors: active)',
      )
      expect(shown()).toBe('plain')
      expect(result.current.look.picked).toBe('spore')
      expect(localStorage.getItem('agaric:look')).toBe('spore')
    })

    it('prints Light in Plain, and puts the theme and look back', () => {
      localStorage.setItem('agaric:look', 'spore')
      localStorage.setItem('theme-preference', 'dark')
      renderHook(() => useTheme())
      const { classList } = document.documentElement

      window.dispatchEvent(new Event('beforeprint'))
      expect([shown(), classList.contains('dark')]).toEqual(['plain', false])
      window.dispatchEvent(new Event('afterprint'))
      expect([shown(), classList.contains('dark')]).toEqual(['spore', true])
    })

    it('is Light, in Plain, from *Print…* to the end of the print, also for what mounts as the page is filled', async () => {
      localStorage.setItem('agaric:look', 'spore')
      localStorage.setItem('theme-preference', 'dark')
      const { result } = renderHook(() => useTheme())
      const { classList } = document.documentElement
      expect(result.current.isDark).toBe(true)

      let filled = Promise.resolve()
      act(() => {
        filled = fillPageForPrint()
      })
      const late = renderHook(() => useTheme())
      expect([result.current.isDark, late.result.current.isDark]).toEqual([false, false])
      expect([shown(), classList.contains('dark')]).toEqual(['plain', false])
      expect(result.current.theme).toBe('dark')

      await act(() => filled)
      act(() => void window.dispatchEvent(new Event('afterprint')))
      expect([result.current.isDark, late.result.current.isDark]).toEqual([true, true])
      expect([shown(), classList.contains('dark')]).toEqual(['spore', true])
    })

    describe('public/theme.js, before the app has loaded', () => {
      const script = readFileSync('public/theme.js', 'utf8')
      // oxlint-disable-next-line no-eval -- the file is a classic script, with nothing to import
      const start = () => window.eval(script)
      /** What `put` leaves on `<html>`, from a bare one. */
      const leaves = (put: () => void) => {
        document.documentElement.className = ''
        document.documentElement.removeAttribute('data-look')
        put()
        return `${document.documentElement.className} / ${shown()}`
      }

      it.each([...Object.keys(THEME_CLASSES), 'auto', 'no such theme'])(
        'puts on %s what the app does',
        (theme) => {
          localStorage.setItem('theme-preference', theme)
          for (const look of LOOK_NAMES)
            for (mockDarkQuery of [false, true])
              for (mockPlainOnlyQuery of [false, true]) {
                localStorage.setItem('agaric:look', look)
                expect(leaves(start)).toBe(leaves(applyStoredTheme))
              }
        },
      )

      it('leaves the first look to the app', () => {
        localStorage.setItem('theme-preference', 'dark')
        expect(leaves(start)).toBe(' / null')
        expect(localStorage.getItem('agaric:look')).toBeNull()
      })
    })

    it('applyStoredTheme puts the stored theme and look on the page without React', () => {
      mockDarkQuery = true
      localStorage.setItem('agaric:look', 'spore')
      applyStoredTheme()
      expect(shown()).toBe('spore')
      expect(document.documentElement.className).toBe('dark')

      localStorage.setItem('theme-preference', 'dracula')
      applyStoredTheme()
      expect(shown()).toBe('plain')
      expect(document.documentElement.classList.contains('theme-dracula')).toBe(true)
    })
  })

  // ── #733: two mounted instances share ONE preference store ─────────
  // The hook is mounted twice in the real app (App.tsx shell +
  // Settings → AppearanceTab). With per-instance useState, a Settings
  // choice never reached the shell instance, whose stale preference then
  // clobbered the user's pick on the next OS scheme flip or toggle.

  describe('cross-instance sync (#733)', () => {
    /** Fire every registered prefers-color-scheme change listener. */
    function flipSystemDark(dark: boolean) {
      mockDarkQuery = dark
      act(() => {
        for (const call of mockAddEventListener.mock.calls) {
          if (call[0] === 'change') (call[1] as () => void)()
        }
      })
    }

    it('setTheme in one instance updates the other instance', () => {
      const shell = renderHook(() => useTheme())
      const settings = renderHook(() => useTheme())

      act(() => settings.result.current.setTheme('dracula'))

      expect(settings.result.current.theme).toBe('dracula')
      expect(shell.result.current.theme).toBe('dracula')
      expect(shell.result.current.isDark).toBe(true)
    })

    it('OS scheme flip does NOT clobber an explicit Settings choice', () => {
      // Shell instance mounts first (App.tsx), Settings second.
      const shell = renderHook(() => useTheme())
      const settings = renderHook(() => useTheme())

      // User picks Dracula in Settings.
      act(() => settings.result.current.setTheme('dracula'))
      expect(document.documentElement.classList.contains('theme-dracula')).toBe(true)

      // OS flips to dark — the shell instance's effect re-runs. Before
      // #733 it still held the boot preference ('auto') and re-applied
      // plain `.dark`, wiping the Dracula classes.
      flipSystemDark(true)

      expect(shell.result.current.theme).toBe('dracula')
      expect(document.documentElement.classList.contains('theme-dracula')).toBe(true)
      expect(document.documentElement.classList.contains('dark')).toBe(true)
      expect(localStorage.getItem('theme-preference')).toBe('dracula')

      // And flipping back to light keeps the explicit choice too.
      flipSystemDark(false)
      expect(shell.result.current.theme).toBe('dracula')
      expect(document.documentElement.classList.contains('theme-dracula')).toBe(true)
    })

    it('the cycle starts from the Settings choice, not a stale value', () => {
      mockDarkQuery = false
      const shell = renderHook(() => useTheme())
      const settings = renderHook(() => useTheme())

      act(() => settings.result.current.setTheme('dracula'))

      // The cycle must start from 'dracula' (dark):
      // first differing-isDark classic candidate with system=light is
      // 'auto' (light). Pre-#733 the shell cycled from its stale 'auto'
      // and persisted 'dark' over the user's Dracula pick.
      act(() => cycleThemePreference())

      expect(shell.result.current.theme).toBe('auto')
      expect(settings.result.current.theme).toBe('auto')
      expect(localStorage.getItem('theme-preference')).toBe('auto')
      expect(document.documentElement.classList.contains('theme-dracula')).toBe(false)
    })

    it('an instance mounted AFTER a change reads the shared current value', () => {
      const shell = renderHook(() => useTheme())
      act(() => shell.result.current.setTheme('solarized-dark'))

      const late = renderHook(() => useTheme())
      expect(late.result.current.theme).toBe('solarized-dark')
      expect(late.result.current.isDark).toBe(true)
    })

    it('keeps instances in sync even when localStorage writes fail', () => {
      const shell = renderHook(() => useTheme())
      const settings = renderHook(() => useTheme())

      const setItem = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
        throw new Error('quota exceeded')
      })
      try {
        act(() => settings.result.current.setTheme('one-dark-pro'))
        expect(shell.result.current.theme).toBe('one-dark-pro')
        expect(document.documentElement.classList.contains('theme-one-dark-pro')).toBe(true)
      } finally {
        setItem.mockRestore()
      }
    })
  })

  // ── #4433: the strip behind the Android system bars ─────────────────
  // The class-apply effect also pushes the resolved theme's background
  // colour to `window.AgaricThemeBridge` (native), so the bridge integration
  // itself — not just the pure `parseComputedRgb`/`pushThemeBackgroundToNative`
  // unit tests in `android-theme-bridge.test.ts` — is exercised through the
  // real hook, across all seven themes.
  describe('Android theme bridge (#4433)', () => {
    let applyBackground: ReturnType<typeof vi.fn<AndroidThemeBridge['applyBackground']>>
    let originalGetComputedStyle: typeof window.getComputedStyle

    /** Distinct per-theme colour so each assertion below can tell them apart. */
    const THEME_BACKGROUNDS: Record<
      Exclude<ThemePreference, 'auto'>,
      { rgb: string; r: number; g: number; b: number; isDark: boolean }
    > = {
      light: { rgb: 'rgb(255, 255, 255)', r: 255, g: 255, b: 255, isDark: false },
      dark: { rgb: 'rgb(10, 10, 15)', r: 10, g: 10, b: 15, isDark: true },
      'solarized-light': { rgb: 'rgb(253, 246, 227)', r: 253, g: 246, b: 227, isDark: false },
      'solarized-dark': { rgb: 'rgb(0, 43, 54)', r: 0, g: 43, b: 54, isDark: true },
      dracula: { rgb: 'rgb(40, 42, 54)', r: 40, g: 42, b: 54, isDark: true },
      'one-dark-pro': { rgb: 'rgb(40, 44, 52)', r: 40, g: 44, b: 52, isDark: true },
    }

    beforeEach(() => {
      applyBackground = vi.fn<AndroidThemeBridge['applyBackground']>()
      window.AgaricThemeBridge = { applyBackground, keepGrounds: vi.fn() }
      originalGetComputedStyle = window.getComputedStyle
    })

    afterEach(() => {
      delete window.AgaricThemeBridge
      window.getComputedStyle = originalGetComputedStyle
    })

    function stubComputedBackground(value: string): void {
      window.getComputedStyle = vi.fn().mockReturnValue({
        backgroundColor: value,
      }) as unknown as typeof window.getComputedStyle
    }

    it('pushes the resolved background colour on mount', () => {
      stubComputedBackground(THEME_BACKGROUNDS.light.rgb)
      localStorage.setItem('theme-preference', 'light')

      renderHook(() => useTheme())

      expect(applyBackground).toHaveBeenCalledExactlyOnceWith(255, 255, 255, false)
    })

    for (const [theme, expected] of Object.entries(THEME_BACKGROUNDS) as [
      Exclude<ThemePreference, 'auto'>,
      (typeof THEME_BACKGROUNDS)[keyof typeof THEME_BACKGROUNDS],
    ][]) {
      it(`pushes the correct colour + isDark for '${theme}'`, () => {
        // Mount on a FILLER theme distinct from the one under test — the
        // effect's dependency is the *resolved* theme literal, so mounting
        // on the very theme under test (or any theme that resolves to the
        // same literal) would make `setTheme(theme)` a no-op react to, and
        // the push would never fire. 'dracula'/'one-dark-pro' are
        // themselves in the target set, so alternate between them.
        const filler: Exclude<ThemePreference, 'auto'> =
          theme === 'dracula' ? 'one-dark-pro' : 'dracula'
        localStorage.setItem('theme-preference', filler)
        stubComputedBackground('rgb(1, 2, 3)')
        const { result } = renderHook(() => useTheme())
        applyBackground.mockClear()

        stubComputedBackground(expected.rgb)
        act(() => result.current.setTheme(theme))

        expect(applyBackground).toHaveBeenCalledExactlyOnceWith(
          expected.r,
          expected.g,
          expected.b,
          expected.isDark,
        )
      })
    }

    it('re-pushes when the look changes', () => {
      localStorage.setItem('agaric:look', 'plain')
      stubComputedBackground(THEME_BACKGROUNDS.light.rgb)
      const { result } = renderHook(() => ({ theme: useTheme(), look: useLook() }))
      applyBackground.mockClear()

      stubComputedBackground('rgb(248, 243, 232)')
      act(() => result.current.look.setLook('spore'))

      expect(applyBackground).toHaveBeenCalledExactlyOnceWith(248, 243, 232, false)
    })

    it('re-pushes on a live OS switch while the preference is auto', () => {
      mockDarkQuery = false
      stubComputedBackground(THEME_BACKGROUNDS.light.rgb)
      renderHook(() => useTheme())
      applyBackground.mockClear()

      stubComputedBackground(THEME_BACKGROUNDS.dark.rgb)
      act(() => {
        mockDarkQuery = true
        for (const call of mockAddEventListener.mock.calls) {
          if (call[0] === 'change') (call[1] as () => void)()
        }
      })

      expect(applyBackground).toHaveBeenCalledExactlyOnceWith(10, 10, 15, true)
    })

    it('never calls the bridge when it is not installed (desktop / iOS)', () => {
      delete window.AgaricThemeBridge
      stubComputedBackground(THEME_BACKGROUNDS.light.rgb)

      expect(() => {
        const { result } = renderHook(() => useTheme())
        act(() => result.current.setTheme('dracula'))
      }).not.toThrow()

      expect(applyBackground).not.toHaveBeenCalled()
    })
  })
})
