/**
 * Tests for AppearanceTab's theme, look and typeface cards, its tooltip-delay,
 * note-text-size and interface-zoom Selects, and the custom CSS stylesheet.
 *
 * What picking a theme, a text size or an animation speed does is covered
 * end-to-end via `SettingsView.test.tsx`; this file focuses on the rest plus
 * a standalone a11y audit of the tab.
 *
 * Radix Select is mocked globally via `src/test-setup.ts` (see
 * `src/__tests__/mocks/ui-select.tsx`) — it renders as a native `<select>`,
 * so it's exercised with `getByLabelText` + `userEvent.selectOptions`.
 */

import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { AppearanceTab } from '@/components/settings/AppearanceTab'
import { CUSTOM_CSS_ELEMENT_ID } from '@/hooks/useCustomCss'
import { i18n, t } from '@/lib/i18n'
import { PREFERENCES, readPreference } from '@/lib/preferences'

const KEY = 'agaric-tooltip-delay'

afterEach(async () => {
  vi.unstubAllGlobals()
  await act(async () => {
    await i18n.changeLanguage('en')
  })
  localStorage.clear()
  document.documentElement.style.removeProperty('--agaric-font-size')
  document.documentElement.style.removeProperty('--motion-scale')
  document.documentElement.style.removeProperty('--code-font')
  document.documentElement.removeAttribute('data-motion')
  document.documentElement.removeAttribute('data-note-font')
  document.documentElement.removeAttribute('data-look')
  document.documentElement.removeAttribute('class')
  document.getElementById(CUSTOM_CSS_ELEMENT_ID)?.remove()
})

/** The card named `name` in the group named `group`: both groups have a *System*. */
function cardIn(group: string, name: string): HTMLElement {
  return within(screen.getByRole('radiogroup', { name: group })).getByRole('radio', { name })
}

/** The group's cards are exactly `names`, in order. */
function expectCards(group: string, names: string[]): void {
  const cards = within(screen.getByRole('radiogroup', { name: group })).getAllByRole('radio')
  expect(cards).toEqual(names.map((name) => cardIn(group, name)))
}

describe('AppearanceTab — theme cards (#7593)', () => {
  const card = (name: string) => cardIn(t('settings.themeLabel'), name)

  it('shows one named card per theme, with the stored theme chosen', () => {
    localStorage.setItem('theme-preference', 'dracula')
    render(<AppearanceTab />)
    expectCards(t('settings.themeLabel'), [
      'Light',
      'Dark',
      'System',
      'Solarized Light',
      'Solarized Dark',
      'Dracula',
      'One Dark Pro',
    ])
    expect(card('Dracula')).toBeChecked()
    expect(card('System')).not.toBeChecked()
  })

  it('draws each card in its own theme, and System in both', () => {
    render(<AppearanceTab />)
    const previews = (name: string) =>
      [...card(name).querySelectorAll('[data-slot="theme-preview"]')].map((el) =>
        [...el.classList].filter((c) => c === 'dark' || c.startsWith('theme-')).join(' '),
      )
    expect(previews('Light')).toEqual(['theme-light'])
    expect(previews('Dark')).toEqual(['dark'])
    expect(previews('System')).toEqual(['theme-light', 'dark'])
    expect(previews('Solarized Light')).toEqual(['theme-light theme-solarized-light'])
    expect(previews('Solarized Dark')).toEqual(['dark theme-solarized-dark'])
    expect(previews('Dracula')).toEqual(['dark theme-dracula'])
    expect(previews('One Dark Pro')).toEqual(['dark theme-one-dark-pro'])
  })

  it('never puts the cards’ light class on the document', async () => {
    const user = userEvent.setup()
    render(<AppearanceTab />)
    await user.click(card('Solarized Light'))
    expect(document.documentElement.className).toBe('theme-solarized-light')
    await user.click(card('Light'))
    expect(document.documentElement.className).toBe('')
  })

  it('moves the choice between cards with the arrow keys', async () => {
    const user = userEvent.setup()
    localStorage.setItem('theme-preference', 'light')
    render(<AppearanceTab />)
    await user.tab()
    expect(card('Light')).toHaveFocus()

    await user.keyboard('{ArrowRight}')
    expect(card('Dark')).toHaveFocus()
    expect(card('Dark')).toBeChecked()
    expect(localStorage.getItem('theme-preference')).toBe('dark')

    await user.keyboard('{End}')
    expect(card('One Dark Pro')).toBeChecked()
  })

  it('keeps the theme when its own card is pressed again', async () => {
    const user = userEvent.setup()
    localStorage.setItem('theme-preference', 'dracula')
    render(<AppearanceTab />)
    await user.click(card('Dracula'))
    expect(card('Dracula')).toBeChecked()
    expect(localStorage.getItem('theme-preference')).toBe('dracula')

    // Radix reports pressing the chosen card again as no choice.
    await user.click(card('Dracula'))
    expect(card('Dracula')).toBeChecked()
    expect(localStorage.getItem('theme-preference')).toBe('dracula')
  })
})

describe('AppearanceTab — note typeface cards (#7593)', () => {
  const FONT_KEY = 'agaric:note-font'
  const card = (name: string) => cardIn(t('settings.noteFontLabel'), name)

  it('offers the four typefaces, with the look’s as the unpicked one', () => {
    render(<AppearanceTab />)
    expect(screen.getByRole('heading', { name: t('settings.makeItYours') })).toBeInTheDocument()
    const group = screen.getByRole('radiogroup', { name: t('settings.noteFontLabel') })
    expect(group).toHaveAccessibleDescription(t('settings.noteFontHelp'))
    expectCards(t('settings.noteFontLabel'), ['Inter', 'Literata', 'Hyperlegible', 'System'])
    expect(card('Literata')).toHaveTextContent(t('settings.noteFontSample'))
    expect(card('Literata')).toBeChecked()
    expect(localStorage.getItem(FONT_KEY)).toBe('default')
  })

  it('saves a picked typeface, Inter included', async () => {
    localStorage.setItem('agaric:look', 'plain')
    const user = userEvent.setup()
    render(<AppearanceTab />)

    await user.click(card('Literata'))
    expect(card('Literata')).toBeChecked()
    expect(localStorage.getItem(FONT_KEY)).toBe('literata')
    expect(document.documentElement).toHaveAttribute('data-note-font', 'literata')

    await user.click(card('Literata'))
    expect(card('Literata')).toBeChecked()
    expect(localStorage.getItem(FONT_KEY)).toBe('literata')

    await user.click(card('Inter'))
    expect(localStorage.getItem(FONT_KEY)).toBe('inter')
    expect(document.documentElement).toHaveAttribute('data-note-font', 'inter')
  })
})

describe('AppearanceTab — code typeface cards (#8310)', () => {
  const group = t('settings.codeFontLabel')
  const card = (name: string) => cardIn(group, name)
  const stored = (): unknown => JSON.parse(localStorage.getItem('agaric:code-font') ?? 'null')
  const nameField = () => screen.queryByRole('textbox', { name: t('settings.codeFontNameLabel') })

  it('offers System, chosen until one is picked, JetBrains Mono and Other…', async () => {
    const user = userEvent.setup()
    render(<AppearanceTab />)
    expect(screen.getByRole('radiogroup', { name: group })).toHaveAccessibleDescription(
      t('settings.codeFontHelp'),
    )
    expectCards(group, ['System', 'JetBrains Mono', 'Other…'])
    expect(card('System')).toBeChecked()
    expect(nameField()).toBeNull()

    await user.click(card('JetBrains Mono'))
    expect(card('JetBrains Mono')).toBeChecked()
    expect(stored()).toEqual({ face: 'jetbrains-mono', name: '' })

    // Radix reports pressing the chosen card again as no choice.
    await user.click(card('JetBrains Mono'))
    expect(stored()).toEqual({ face: 'jetbrains-mono', name: '' })
  })

  it('takes a typed font name, which its card shows, and keeps it under another pick', async () => {
    const user = userEvent.setup()
    const { container } = render(<AppearanceTab />)
    await user.click(card('Other…'))
    const field = nameField() as HTMLElement
    expect(field).toHaveAccessibleDescription(t('settings.codeFontNameHelp'))
    expect(await axe(container)).toHaveNoViolations()

    await user.type(field, 'Hack')
    const sample = card('Other…').querySelector<HTMLElement>('[style]')
    expect(sample?.style.fontFamily).toContain('Hack')
    expect(stored()).toEqual({ face: 'other', name: 'Hack' })

    await user.click(card('System'))
    expect(nameField()).toBeNull()
    await user.click(card('Other…'))
    expect(nameField()).toHaveValue('Hack')
  })

  it('has no Other… on a phone, which has no fonts of the user’s to name', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 16)')
    onTestFinished(() => void vi.restoreAllMocks())
    render(<AppearanceTab />)
    expectCards(group, ['System', 'JetBrains Mono'])
  })
})

describe('AppearanceTab — look cards (#7594)', () => {
  const LOOK_KEY = 'agaric:look'
  const card = (name: string) => cardIn(t('settings.lookLabel'), name)
  const typeface = (name: string) => cardIn(t('settings.noteFontLabel'), name)
  const group = () => screen.getByRole('radiogroup', { name: t('settings.lookLabel') })

  it('offers four looks, each with a line about it and its own title face, Spore print unpicked', () => {
    render(<AppearanceTab />)
    expectCards(t('settings.lookLabel'), ['Plain', 'Spore print', 'Fly agaric', 'Foxfire'])
    const face = (name: string) => card(name).querySelector('[data-look]')
    expect(face('Plain')).toHaveClass('font-sans')
    expect(face('Spore print')).toHaveClass('font-literata')
    const title = (name: string) => within(card(name)).getByText('Aa')
    expect(title('Plain')).toHaveClass('font-semibold')
    expect(title('Spore print')).toHaveClass('font-semibold')
    expect(title('Fly agaric')).toHaveClass('font-bricolage', 'font-extrabold')
    expect(title('Foxfire')).toHaveClass('font-normal')
    expect(face('Foxfire')).toHaveClass('font-sans')
    expect(group()).toHaveAccessibleDescription(t('settings.lookHelp'))
    expect(card('Plain')).toHaveAccessibleDescription('Ink on paper')
    expect(card('Spore print')).toHaveAccessibleDescription('Cream, a book face')
    expect(card('Fly agaric')).toHaveAccessibleDescription('The red cap, big titles')
    expect(card('Foxfire')).toHaveAccessibleDescription('Forest green, soft light')
    expect(card('Spore print')).toBeChecked()
  })

  it('applies and saves a pick, and Plain again', async () => {
    const user = userEvent.setup()
    localStorage.setItem(LOOK_KEY, 'plain')
    render(<AppearanceTab />)

    await user.click(card('Spore print'))
    expect(card('Spore print')).toBeChecked()
    expect(localStorage.getItem(LOOK_KEY)).toBe('spore')
    expect(document.documentElement).toHaveAttribute('data-look', 'spore')

    // Radix reports pressing the chosen card again as no choice.
    await user.click(card('Spore print'))
    expect(localStorage.getItem(LOOK_KEY)).toBe('spore')

    await user.click(card('Plain'))
    expect(card('Plain')).toBeChecked()
    expect(localStorage.getItem(LOOK_KEY)).toBe('plain')
    expect(document.documentElement).toHaveAttribute('data-look', 'plain')
  })

  it('chooses the typeface the look brings, until one is picked', async () => {
    const user = userEvent.setup()
    render(<AppearanceTab />)
    await user.click(card('Spore print'))
    expect(typeface('Literata')).toBeChecked()

    await user.click(typeface('Inter'))
    expect(typeface('Inter')).toBeChecked()
    await user.click(card('Plain'))
    await user.click(card('Spore print'))
    expect(typeface('Inter')).toBeChecked()
  })

  it('cannot be picked while another theme is on, and says which themes it works with', () => {
    localStorage.setItem(LOOK_KEY, 'spore')
    localStorage.setItem('theme-preference', 'dracula')
    render(<AppearanceTab />)
    expect(card('Plain')).toBeDisabled()
    expect(card('Spore print')).toBeDisabled()
    expect(group()).toHaveAccessibleDescription('Looks work with Light, Dark and System.')
    // Dracula has no look, so its typeface is Inter.
    expect(typeface('Inter')).toBeChecked()
  })

  it('cannot be picked under more contrast or forced colours, and says why', () => {
    localStorage.setItem(LOOK_KEY, 'spore')
    vi.stubGlobal('matchMedia', (query: string) =>
      Object.assign(new EventTarget(), { matches: query.includes('prefers-contrast') }),
    )
    render(<AppearanceTab />)
    expect(card('Plain')).toBeDisabled()
    expect(card('Spore print')).toBeDisabled()
    expect(card('Spore print')).toBeChecked()
    expect(group()).toHaveAccessibleDescription(t('settings.lookPlainOnly'))
  })

  it('draws the Light, Dark and System cards in the look, and no other', () => {
    localStorage.setItem(LOOK_KEY, 'spore')
    render(<AppearanceTab />)
    const looks = (name: string) =>
      [
        ...cardIn(t('settings.themeLabel'), name).querySelectorAll('[data-slot="theme-preview"]'),
      ].map((el) => el.getAttribute('data-look'))
    expect(looks('Light')).toEqual(['spore'])
    expect(looks('Dark')).toEqual(['spore'])
    expect(looks('System')).toEqual(['spore', 'spore'])
    expect(looks('Solarized Light')).toEqual([null])
    expect(looks('Dracula')).toEqual([null])
  })
})

describe('AppearanceTab — tooltip delay', () => {
  it('labels the select by its row and describes it with the help text', () => {
    render(<AppearanceTab />)
    expect(screen.getByLabelText(t('settings.tooltipDelayLabel'))).toHaveAccessibleDescription(
      t('settings.tooltipDelayHelp'),
    )
  })

  it('defaults to "Default" when nothing is stored', () => {
    render(<AppearanceTab />)
    const select = screen.getByLabelText(t('settings.tooltipDelayLabel'))
    expect(select).toHaveValue('default')
  })

  it('reflects a stored preference on mount', () => {
    localStorage.setItem(KEY, 'fast')
    render(<AppearanceTab />)
    const select = screen.getByLabelText(t('settings.tooltipDelayLabel'))
    expect(select).toHaveValue('fast')
  })

  it('changing the value persists the choice to localStorage', async () => {
    const user = userEvent.setup()
    render(<AppearanceTab />)
    const select = screen.getByLabelText(t('settings.tooltipDelayLabel'))

    await user.selectOptions(select, 'instant')
    expect(select).toHaveValue('instant')
    expect(localStorage.getItem(KEY)).toBe('instant')

    await user.selectOptions(select, 'default')
    expect(select).toHaveValue('default')
    expect(localStorage.getItem(KEY)).toBe('default')
  })

  it('offers exactly the instant/fast/default options', () => {
    render(<AppearanceTab />)
    const select = screen.getByLabelText(t('settings.tooltipDelayLabel')) as HTMLSelectElement
    const values = Array.from(select.options).map((o) => o.value)
    expect(values).toEqual(['instant', 'fast', 'default'])
  })

  it('has no a11y violations', async () => {
    const { container } = render(<AppearanceTab />)
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('AppearanceTab — note text size and interface zoom (#5646)', () => {
  const ZOOM_KEY = 'agaric-interface-zoom'

  it('says the text size is for notes only', () => {
    render(<AppearanceTab />)
    expect(screen.getByLabelText(t('settings.fontSizeLabel'))).toHaveAccessibleDescription(
      t('settings.fontSizeHelp'),
    )
  })

  it('offers the zoom levels as percentages, 100% by default', () => {
    render(<AppearanceTab />)
    const select = screen.getByLabelText(t('settings.zoomLabel')) as HTMLSelectElement
    expect(select).toHaveAccessibleDescription(t('settings.zoomHelp'))
    expect(select).toHaveValue('1')
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      '50%',
      '67%',
      '75%',
      '80%',
      '90%',
      '100%',
      '110%',
      '125%',
      '150%',
      '175%',
      '200%',
      '250%',
    ])
  })

  it('reflects a level the shortcuts stored', () => {
    localStorage.setItem(ZOOM_KEY, '1.5')
    render(<AppearanceTab />)
    expect(screen.getByLabelText(t('settings.zoomLabel'))).toHaveValue('1.5')
  })

  it('saves the chosen level for the device', async () => {
    const user = userEvent.setup()
    render(<AppearanceTab />)

    await user.selectOptions(screen.getByLabelText(t('settings.zoomLabel')), '1.25')

    expect(readPreference(PREFERENCES.interfaceZoom)).toBe(1.25)
    expect(screen.getByLabelText(t('settings.zoomLabel'))).toHaveValue('1.25')
  })

  it('hides on a phone the zoom, which follows the system font size, and the tooltip delay', () => {
    const originalUA = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      get: () => 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0',
    })
    try {
      render(<AppearanceTab />)
      expect(screen.getByLabelText(t('settings.fontSizeLabel'))).toBeInTheDocument()
      expect(screen.queryByLabelText(t('settings.zoomLabel'))).not.toBeInTheDocument()
      expect(screen.queryByLabelText(t('settings.tooltipDelayLabel'))).not.toBeInTheDocument()
    } finally {
      Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => originalUA })
    }
  })
})

describe('AppearanceTab — custom CSS (#6558)', () => {
  const sheet = () => document.getElementById(CUSTOM_CSS_ELEMENT_ID)

  it('says behind the ⓘ that selectors are no promise', async () => {
    const user = userEvent.setup()
    render(<AppearanceTab />)
    const toggle = screen.getByRole('switch', { name: t('settings.customCssLabel') })
    expect(toggle).toHaveAccessibleDescription(t('settings.customCssHelp'))
    await user.click(
      screen.getByRole('button', {
        name: t('settings.moreAbout', { setting: t('settings.customCssLabel') }),
      }),
    )
    expect(await screen.findByText(t('settings.customCssInfo'))).toBeInTheDocument()
    expect(screen.getByRole('button', { name: t('settings.customCssDocs') })).toBeInTheDocument()
  })

  it('applies what is typed, saves it, and the switch removes it', async () => {
    const user = userEvent.setup()
    render(<AppearanceTab />)
    const box = screen.getByRole('textbox', { name: t('settings.customCssTextLabel') })

    await user.click(box)
    await user.paste(':root { --radius: 0 }')
    expect(sheet()?.textContent).toBe(':root { --radius: 0 }')
    expect(readPreference(PREFERENCES.customCss)).toBe(':root { --radius: 0 }')

    await user.click(screen.getByRole('switch', { name: t('settings.customCssLabel') }))
    expect(readPreference(PREFERENCES.customCssEnabled)).toBe(false)
    expect(sheet()).toBeNull()
  })

  it('applies nothing on mount while the switch is off', () => {
    localStorage.setItem('agaric-custom-css', '* { display: none }')
    localStorage.setItem('agaric-custom-css-enabled', 'false')
    render(<AppearanceTab />)
    expect(screen.getByRole('switch', { name: t('settings.customCssLabel') })).not.toBeChecked()
    expect(sheet()).toBeNull()
  })

  it('has no a11y violations with a stylesheet typed in', async () => {
    localStorage.setItem('agaric-custom-css', ':root { --radius: 0 }')
    const { container } = render(<AppearanceTab />)
    expect(await axe(container)).toHaveNoViolations()
  })
})
