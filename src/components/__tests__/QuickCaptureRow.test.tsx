/**
 * Tests for QuickCaptureRow — the desktop-only quick-capture chord setting.
 *
 * The row configures a global shortcut that is wired to
 * `registerGlobalShortcut`, which no-ops on mobile PLATFORMS (the
 * `isMobilePlatform()` UA capability check). The regression these tests
 * lock in: the row's visibility must follow that SAME capability
 * check, not the viewport-width breakpoint (`useIsMobile`). Otherwise an
 * Android tablet ≥ 768 px would render the row and silently accept a
 * chord that never registers.
 *
 * Validates:
 *  - DESKTOP wide → row renders.
 *  - DESKTOP narrow width (< 768 px) → row STILL renders. Width is a
 *    layout signal; it must NOT capability-gate this setting.
 *  - MOBILE platform at a wide (≥ 768 px tablet) width → row is HIDDEN.
 *    Capability, not width, drives visibility.
 *  - axe(container) audit clean.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { stubInvoke } from '@/__tests__/helpers/invoke'
import { QuickCaptureRow } from '@/components/settings/QuickCaptureRow'
import { t } from '@/lib/i18n'
import { notify } from '@/lib/notify'
import { __resetPlatformCacheForTests } from '@/lib/platform'
import { registerGlobalShortcut } from '@/lib/platform/global-shortcut'
import { queryClient } from '@/lib/query-client'
import { loadQuickCaptureShortcut } from '@/lib/quick-capture-shortcut'

// The row imports `registerGlobalShortcut`/`unregisterGlobalShortcut`
// from `@/lib/platform/global-shortcut`; stub them so nothing reaches the
// real Tauri plugin.
vi.mock('@/lib/platform/global-shortcut', () => ({
  registerGlobalShortcut: vi.fn(async () => undefined),
  unregisterGlobalShortcut: vi.fn(async () => undefined),
}))

// The save path surfaces failures via `notify.error`; mock it so the
// error-path test can assert it fires.
vi.mock('@/lib/notify', () => ({
  notify: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

const DESKTOP_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
// An Android *tablet* — note the width set alongside it is ≥ 768 px, the
// exact case the old width gate (`useIsMobile`) got wrong.
const ANDROID_TABLET_UA =
  'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'

let originalUA: string
let originalInnerWidth: number

function setUserAgent(ua: string) {
  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    get: () => ua,
  })
}

function setInnerWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  })
}

beforeEach(() => {
  originalUA = navigator.userAgent
  originalInnerWidth = window.innerWidth
  setUserAgent(DESKTOP_UA)
  setInnerWidth(1280)
  localStorage.clear()
  queryClient.clear()
  stubInvoke(vi.mocked(invoke), { get_on_wayland: () => false })
})

afterEach(() => {
  setUserAgent(originalUA)
  setInnerWidth(originalInnerWidth)
  vi.clearAllMocks()
})

describe('QuickCaptureRow — capability gate (#742)', () => {
  it('renders on a desktop platform at a wide width', () => {
    render(<QuickCaptureRow />)
    expect(screen.getByTestId('quick-capture-settings-row')).toBeInTheDocument()
    expect(screen.getByText(t('settings.quickCapture.label'))).toBeInTheDocument()
  })

  it('STILL renders on a desktop platform at a NARROW width (width is layout, not a capability gate)', () => {
    // A narrow desktop window (e.g. resized side-by-side) is < 768 px, the
    // threshold the old `useIsMobile` gate keyed on. The capability check
    // ignores width, so the desktop-only chord setting must remain visible.
    setInnerWidth(500)
    render(<QuickCaptureRow />)
    expect(screen.getByTestId('quick-capture-settings-row')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: t('settings.quickCapture.editButton') }),
    ).toBeInTheDocument()
  })

  it('is HIDDEN on a mobile platform even at a wide (>= 768 px tablet) width', () => {
    // The bug: width >= 768 used to render the row, but the chord can never
    // register on Android. Gating on `isMobilePlatform()` hides it.
    setUserAgent(ANDROID_TABLET_UA)
    setInnerWidth(1100) // landscape tablet — comfortably >= 768 px
    const { container } = render(<QuickCaptureRow />)
    expect(screen.queryByTestId('quick-capture-settings-row')).not.toBeInTheDocument()
    expect(container).toBeEmptyDOMElement()
  })

  it('has no a11y violations when rendered', async () => {
    const { container } = render(<QuickCaptureRow />)
    await waitFor(
      async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })

  it('shows the chord as one key chip and names the edit input by the row label', () => {
    render(<QuickCaptureRow />)
    const binding = screen.getByTestId('quick-capture-shortcut-binding')
    expect(binding.querySelector('kbd')).toHaveTextContent('Ctrl+Alt+N')

    fireEvent.click(screen.getByTestId('quick-capture-shortcut-edit'))
    const input = screen.getByLabelText(t('settings.quickCapture.label'))
    expect(input).toBe(screen.getByTestId('quick-capture-shortcut-input'))
    expect(input).toHaveAccessibleDescription(t('settings.quickCapture.description'))
  })

  it('on Wayland says that the chord works only while Agaric is in front', async () => {
    stubInvoke(vi.mocked(invoke), { get_on_wayland: () => true })
    render(<QuickCaptureRow />)

    expect(await screen.findByText(/only while Agaric is in front/)).toBeInTheDocument()
    expect(screen.queryByText(/from anywhere/)).toBeNull()
    expect(screen.queryByText(/system-wide/)).toBeNull()
    // The row's words still name and describe the field.
    fireEvent.click(screen.getByTestId('quick-capture-shortcut-edit'))
    expect(screen.getByLabelText('Quick capture')).toHaveAccessibleDescription(
      t('settings.quickCapture.descriptionWayland'),
    )
  })

  it('takes the chord by pressing it, and Enter saves it', async () => {
    const reached = vi.fn()
    window.addEventListener('keydown', reached)
    onTestFinished(() => window.removeEventListener('keydown', reached))
    render(<QuickCaptureRow />)
    fireEvent.click(screen.getByTestId('quick-capture-shortcut-edit'))
    const input = screen.getByTestId('quick-capture-shortcut-input')
    expect(input).toHaveFocus()
    expect(screen.getByText(/^Press the keys, or type them as in Ctrl\+Alt\+N/)).toBeVisible()

    expect(
      fireEvent.keyDown(input, { key: 'J', code: 'KeyJ', ctrlKey: true, shiftKey: true }),
    ).toBe(false)
    expect(input).toHaveValue('Ctrl+Shift+J')
    expect(reached).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(await screen.findByTestId('quick-capture-shortcut-binding')).toHaveTextContent(
      'Ctrl+Shift+J',
    )
    expect(registerGlobalShortcut).toHaveBeenCalledExactlyOnceWith(
      'Ctrl+Shift+J',
      expect.any(Function),
    )
    expect(loadQuickCaptureShortcut()).toBe('Ctrl+Shift+J')
  })

  it('Escape leaves the chord as it was', () => {
    render(<QuickCaptureRow />)
    fireEvent.click(screen.getByTestId('quick-capture-shortcut-edit'))
    const input = screen.getByTestId('quick-capture-shortcut-input')
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.keyDown(input, { key: 'Escape' })

    expect(screen.getByTestId('quick-capture-shortcut-binding')).toHaveTextContent('Ctrl+Alt+N')
    expect(loadQuickCaptureShortcut()).toBe('Ctrl+Alt+N')
  })

  it('an emptied chord is no key, for the next start too', async () => {
    const { unmount } = render(<QuickCaptureRow />)
    fireEvent.click(screen.getByTestId('quick-capture-shortcut-edit'))
    const input = screen.getByTestId('quick-capture-shortcut-input')
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(await screen.findByTestId('quick-capture-shortcut-binding')).toHaveTextContent('No key')
    expect(registerGlobalShortcut).not.toHaveBeenCalled()
    unmount()
    render(<QuickCaptureRow />)
    expect(screen.getByTestId('quick-capture-shortcut-binding')).toHaveTextContent('No key')

    fireEvent.click(screen.getByRole('button', { name: 'Reset Quick capture to default' }))
    await waitFor(() =>
      expect(screen.getByTestId('quick-capture-shortcut-binding')).toHaveTextContent('Ctrl+Alt+N'),
    )
    expect(loadQuickCaptureShortcut()).toBe('Ctrl+Alt+N')
    expect(screen.queryByRole('button', { name: 'Reset Quick capture to default' })).toBeNull()
  })

  const LINUX = DESKTOP_UA
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML)'
  it.each([
    ['a Russian comma', LINUX, { key: ',', code: 'Slash', shiftKey: true }, null],
    ['a German Ö', LINUX, { key: 'ö', code: 'Semicolon' }, null],
    ['a plus', LINUX, { key: '+', code: 'Equal', shiftKey: true }, null],
    ['a numpad digit', LINUX, { key: '7', code: 'Numpad7' }, null],
    ['a French digit', LINUX, { key: '2', code: 'Digit2', shiftKey: true }, 'Ctrl+Shift+2'],
    ['a German Z', LINUX, { key: 'Z', code: 'KeyY', shiftKey: true }, 'Ctrl+Shift+Z'],
    ['an arrow', LINUX, { key: 'ArrowUp', code: 'ArrowUp', altKey: true }, 'Ctrl+Alt+Arrow Up'],
    ['a German Z on a Mac', MAC, { key: 'Z', code: 'KeyY', shiftKey: true }, null],
    ['an O on a Mac', MAC, { key: 'O', code: 'KeyO', shiftKey: true }, 'Ctrl+Shift+O'],
  ])('%s: only keys the system hands over as pressed', (_, ua, press, chord) => {
    setUserAgent(ua)
    __resetPlatformCacheForTests()
    onTestFinished(() => __resetPlatformCacheForTests())
    render(<QuickCaptureRow />)
    fireEvent.click(screen.getByTestId('quick-capture-shortcut-edit'))
    const input = screen.getByTestId<HTMLInputElement>('quick-capture-shortcut-input')
    const before = input.value

    // Kept from the app either way.
    expect(fireEvent.keyDown(input, { ...press, ctrlKey: true })).toBe(false)
    expect(input).toHaveValue(chord ?? before)
    const why = screen.queryByText(/^That key works only inside Agaric/)
    if (chord === null) expect(input).toHaveAccessibleDescription(why?.textContent ?? 'none')
    else expect(why).toBeNull()

    fireEvent.keyDown(input, { key: 'J', code: 'KeyJ', ctrlKey: true, shiftKey: true })
    expect(screen.queryByText(/^That key works only inside Agaric/)).toBeNull()
  })

  it('a pressed arrow is stored as the system takes it, without the space its name shows', async () => {
    render(<QuickCaptureRow />)
    fireEvent.click(screen.getByTestId('quick-capture-shortcut-edit'))
    fireEvent.keyDown(screen.getByTestId('quick-capture-shortcut-input'), {
      key: 'ArrowUp',
      code: 'ArrowUp',
      ctrlKey: true,
      altKey: true,
    })
    fireEvent.click(screen.getByTestId('quick-capture-shortcut-save'))
    await waitFor(() => expect(loadQuickCaptureShortcut()).toBe('Ctrl+Alt+ArrowUp'))
  })

  it('surfaces notify.error when the chord fails to register (IPC error path)', async () => {
    // Probing the new chord can reject (e.g. the chord is already claimed
    // by another app); the save handler catches and surfaces saveFailed.
    vi.mocked(registerGlobalShortcut).mockRejectedValueOnce(new Error('chord already in use'))
    render(<QuickCaptureRow />)

    fireEvent.click(screen.getByTestId('quick-capture-shortcut-edit'))
    fireEvent.change(screen.getByTestId('quick-capture-shortcut-input'), {
      target: { value: 'Alt+Shift+K' },
    })
    fireEvent.click(screen.getByTestId('quick-capture-shortcut-save'))

    await waitFor(() => {
      expect(vi.mocked(notify.error)).toHaveBeenCalledWith(t('settings.quickCapture.saveFailed'))
    })
  })
})

describe('QuickCaptureRow — the focus', () => {
  const button = (name: string) => screen.getByRole('button', { name })
  const edit = () => button(t('settings.quickCapture.editButton'))
  const field = () => screen.getByTestId('quick-capture-shortcut-input')

  it('goes back to the edit button after a save, a cancel and a reset', async () => {
    const user = userEvent.setup()
    render(<QuickCaptureRow />)

    await user.click(edit())
    fireEvent.keyDown(field(), { key: 'J', code: 'KeyJ', ctrlKey: true, shiftKey: true })
    await user.keyboard('{Enter}')
    await waitFor(() => expect(edit()).toHaveFocus())

    await user.keyboard('{Enter}')
    expect(field()).toHaveFocus()
    await user.click(button(t('keyboard.settings.cancelButton')))
    expect(edit()).toHaveFocus()

    await user.tab({ shift: true })
    await user.keyboard('{Enter}')
    await waitFor(() => expect(loadQuickCaptureShortcut()).toBe('Ctrl+Alt+N'))
    await waitFor(() => expect(edit()).toHaveFocus())
  })

  it('goes back to the field after a save from its button that failed', async () => {
    vi.mocked(registerGlobalShortcut).mockRejectedValueOnce(new Error('taken'))
    const user = userEvent.setup()
    render(<QuickCaptureRow />)
    await user.click(edit())
    fireEvent.keyDown(field(), { key: 'J', code: 'KeyJ', ctrlKey: true, shiftKey: true })
    // As a browser does with the focus of what is switched off.
    const save = button(t('keyboard.settings.saveButton'))
    fireEvent.click(save)
    act(() => (document.activeElement as HTMLElement).blur())
    await waitFor(() => expect(notify.error).toHaveBeenCalled())
    await waitFor(() => expect(field()).toHaveFocus())
  })
})
