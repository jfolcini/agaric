/**
 * Tests for <Kbd>, the one shortcut renderer: one keycap per
 * alternative, modifier glyphs on macOS and words elsewhere, arrow glyphs
 * everywhere, and the absolute colour tokens that keep it legible on a
 * selected row.
 */

import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { Kbd } from '@/components/ui/kbd'
import { setLocale } from '@/lib/i18n/set-locale'
import { __resetPlatformCacheForTests } from '@/lib/platform'
import { acceleratorToKeys } from '@/lib/quick-capture-shortcut'

function setPlatform(platform: string): void {
  __resetPlatformCacheForTests()
  Object.defineProperty(navigator, 'platform', { value: platform, configurable: true })
}

const keycaps = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('kbd')).map((k) => k.textContent)

beforeEach(() => {
  setPlatform('Linux x86_64')
})

afterEach(() => {
  __resetPlatformCacheForTests()
})

describe('a saved quick-capture accelerator, drawn', () => {
  const draw = (accelerator: string) =>
    keycaps(render(<Kbd keys={acceleratorToKeys(accelerator)} />).container)

  it('on macOS keeps the Control key apart from Command', () => {
    setPlatform('MacIntel')
    expect(draw('Ctrl+Alt+N')).toEqual(['⌃⌥N'])
    expect(draw('Cmd+Alt+N')).toEqual(['⌘⌥N'])
    expect(draw('CommandOrControl+Shift+Space')).toEqual(['⌘⇧Space'])
  })

  it('elsewhere draws Control and CommandOrControl as Ctrl', () => {
    expect(draw('Ctrl+Alt+N')).toEqual(['Ctrl+Alt+N'])
    expect(draw('CommandOrControl+Shift+Space')).toEqual(['Ctrl+Shift+Space'])
  })
})

describe('Kbd', () => {
  it('draws the keys by their names on a keyboard of the app’s language', async () => {
    onTestFinished(() => act(() => setLocale('en')))
    const { container } = render(
      <>
        <Kbd keys="Ctrl + Shift + Page Up / Delete" />
        <Kbd keys="Ctrl + Alt + K" />
        <Kbd keys="Arrow Up" />
      </>,
    )
    await act(() => setLocale('de'))
    expect(keycaps(container)).toEqual(['Strg+Umschalt+Bild auf', 'Entf', 'Strg+Alt+K', '↑'])
    await act(() => setLocale('fr'))
    expect(keycaps(container)).toEqual(['Ctrl+Maj+Page préc.', 'Suppr', 'Ctrl+Alt+K', '↑'])
  })

  it('draws a chord as one keycap, modifiers as words joined by +', () => {
    const { container } = render(<Kbd keys="Ctrl + Shift + F" />)
    expect(keycaps(container)).toEqual(['Ctrl+Shift+F'])
  })

  it('draws arrow keys as glyphs', () => {
    const { container } = render(<Kbd keys="Alt + Shift + Arrow Up" />)
    expect(keycaps(container)).toEqual(['Alt+Shift+↑'])
    expect(keycaps(render(<Kbd keys="Arrow Down" />).container)).toEqual(['↓'])
    expect(keycaps(render(<Kbd keys="Arrow keys" />).container)).toEqual(['↑↓←→'])
  })

  it('draws modifiers as glyphs on macOS, with no separator', () => {
    setPlatform('MacIntel')
    const { container } = render(<Kbd keys="Ctrl + Alt + Shift + Arrow Right" />)
    expect(keycaps(container)).toEqual(['⌘⌥⇧→'])
  })

  it('keeps a + key as a token', () => {
    const { container } = render(<Kbd keys="Ctrl + +" />)
    expect(keycaps(container)).toEqual(['Ctrl++'])
  })

  it('draws each alternative as its own keycap, with a / between', () => {
    const { container } = render(<Kbd keys="Ctrl + Y / Ctrl + Shift + Z" />)
    expect(keycaps(container)).toEqual(['Ctrl+Y', 'Ctrl+Shift+Z'])
    expect(container.textContent).toBe('Ctrl+Y/Ctrl+Shift+Z')
  })

  it('draws a repeated alternative without a duplicate-key warning (#1562)', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { container } = render(<Kbd keys="Esc / Esc" />)
      expect(keycaps(container)).toEqual(['Esc', 'Esc'])
      expect(errorSpy).not.toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('carries its own absolute colour tokens so it contrasts on selected rows (#1004)', () => {
    const { container } = render(<Kbd keys="K" />)
    const kbd = container.querySelector('kbd')
    expect(kbd?.className).toContain('bg-background')
    expect(kbd?.className).toContain('text-foreground')
    expect(kbd?.className).toContain('border-border')
  })

  it('ends at the row’s edge as a menu’s hint, with alternatives too', () => {
    const { container } = render(<Kbd keys="A / B" tone="muted" />)
    for (const kbd of container.querySelectorAll('kbd')) {
      expect(kbd).toHaveClass('px-0')
      expect(kbd).not.toHaveClass('px-1.5')
    }
  })

  it('defaults to the compact sm size, and md is the prominent variant', () => {
    const { container: sm } = render(<Kbd keys="A" />)
    expect(sm.querySelector('kbd')?.className).not.toContain('font-semibold')
    const { container: md } = render(<Kbd keys="A / B" size="md" />)
    for (const kbd of md.querySelectorAll('kbd')) expect(kbd.className).toContain('font-semibold')
  })

  it('forwards aria-hidden and className to the outer element', () => {
    const { container } = render(<Kbd keys="Enter" aria-hidden="true" className="ml-1" />)
    const kbd = container.querySelector('kbd')
    expect(kbd?.getAttribute('aria-hidden')).toBe('true')
    expect(kbd?.className).toContain('ml-1')
  })

  it('has no a11y violations, one chord or several', async () => {
    const { container } = render(
      <p>
        <Kbd keys="Ctrl + Shift + Arrow Up" /> <Kbd keys="Ctrl + Y / Ctrl + Shift + Z" size="md" />
      </p>,
    )
    expect(await axe(container)).toHaveNoViolations()
  })
})
