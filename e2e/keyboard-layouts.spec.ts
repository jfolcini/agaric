/**
 * Shortcuts on other keyboards than a US one. The keys are sent as WebKitGTK sends them: `key` is
 * what the layout types, `code` the place on the keyboard, and `keyCode` 0 for a letter of another
 * script. The table of layouts is `src/lib/__tests__/keyboard-layouts.test.ts`; here is that the
 * app hears them, in its own listeners and in the editor's.
 */
import type { Page } from '@playwright/test'

import {
  caretSettled,
  expect,
  focusBlock,
  navigateToView,
  openPage,
  openPageInNewTab,
  openSettingsTab,
  replaceEditorText,
  reopenPage,
  test,
  waitForBoot,
} from './helpers'

/** Press `key` at `code` on the focused element, and say whether it would still type. */
function press(page: Page, mods: string, key: string, code: string): Promise<boolean> {
  return page.evaluate(
    ([held, typed, place]) =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: typed,
          code: place,
          ctrlKey: held.includes('Control'),
          altKey: held.includes('Alt'),
          shiftKey: held.includes('Shift'),
          bubbles: true,
          cancelable: true,
        }),
      ) ?? true,
    [mods, key, code] as const,
  )
}

const editor = (page: Page) => page.getByRole('textbox', { name: 'Block editor' })
const switcher = (page: Page) => page.getByRole('combobox', { name: 'Switch space', exact: true })

test.describe('Shortcuts on other keyboard layouts @editor @search @pages @spaces', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  for (const [layout, k, b, j] of [
    ['Russian', 'л', 'и', 'о'],
    ['Greek', 'κ', 'β', 'ξ'],
  ] as const) {
    test(`${layout}: Ctrl+B is bold in the editor, Ctrl+K the palette outside it, and Ctrl+J its next row`, async ({
      page,
    }) => {
      await openPage(page, 'Getting Started')
      await focusBlock(page)
      await page.keyboard.press('Control+a')
      expect(await press(page, 'Control', b, 'KeyB')).toBe(false)
      await expect(editor(page).locator('strong')).toBeVisible()

      await navigateToView(page, 'Pages')
      await press(page, 'Control', k, 'KeyK')
      const rows = page.getByRole('dialog').getByRole('option')
      await expect(page.getByTestId('command-palette-input')).toBeFocused()
      await page.keyboard.type('>')
      await expect(rows.first()).toHaveAttribute('aria-selected', 'true')
      await press(page, 'Control', j, 'KeyJ')
      await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true')
    })
  }

  test('German: Ctrl+Shift+2 is the priority; French: Ctrl+Alt with & the heading', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    expect(await press(page, 'Control Shift', '"', 'Digit2')).toBe(false)
    await expect(page.getByTestId('priority-badge').first()).toHaveText('P2')
    await focusBlock(page)
    await press(page, 'Control Alt', '&', 'Digit1')
    await expect(editor(page).locator('h1')).toBeVisible()
  })

  test('French: Ctrl with the unshifted digit row selects a tab', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await openPageInNewTab(page, 'Quick Notes')
    const tabs = page.getByRole('tablist', { name: 'Editor tabs' }).getByRole('tab')
    await expect(tabs).toHaveCount(2)
    await press(page, 'Control', '&', 'Digit1')
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
    await press(page, 'Control', 'é', 'Digit2')
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
  })
})

test.describe('Alt with a digit while typing @spaces @editor', () => {
  test('goes to that space and keeps what was typed', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    await replaceEditorText(page, 'Typed before the switch')
    await caretSettled(page)
    await page.keyboard.press('Alt+2')
    await expect(switcher(page)).toHaveText('Work')
    await page.keyboard.press('Alt+1')
    await expect(switcher(page)).toHaveText('Personal')
    await reopenPage(page, 'Getting Started')
    await expect(page.getByText('Typed before the switch')).toBeVisible()
  })
})

test.describe('Quick capture’s chord in the window @journal @settings', () => {
  test('Ctrl+Alt+N opens it while typing, and it says where the text goes', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    await page.keyboard.press('Control+Alt+n')
    const dialog = page.getByTestId('quick-capture-dialog')
    await expect(dialog).toContainText("Lands in today's journal in Personal. Ctrl+Enter saves.")
    await expect(dialog.getByRole('textbox')).toBeFocused()
    await page.keyboard.type('Call the dentist')
    await page.keyboard.press('Control+Enter')
    await expect(dialog).toHaveCount(0)
    await navigateToView(page, 'Pages')
    await navigateToView(page, 'Journal')
    await expect(page.getByText('Call the dentist')).toBeVisible()
  })

  test('on Wayland Settings says that Agaric must be in front', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('__mockWayland', '1'))
    await waitForBoot(page)
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'Keyboard')
    const row = page.getByTestId('quick-capture-settings-row')
    await expect(row).toContainText('On Wayland it works only while Agaric is in front.')
    await expect(row).not.toContainText('anywhere')
  })
})

test.describe('Keys on a Mac @editor @spaces', () => {
  test.use({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
  })

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' })
      Object.defineProperty(navigator, 'userAgentData', { get: () => ({ platform: 'macOS' }) })
    })
    await waitForBoot(page)
  })

  test('the tooltips of a block and of its text name ⌘, and Option+digit types', async ({
    page,
  }) => {
    await openPage(page, 'Projects')
    const tooltip = page.getByRole('tooltip')

    await page.getByTestId('task-marker').first().hover()
    await expect(tooltip).toContainText('Click to complete (⌘Enter/⌘L for the next state)')
    const row = page.getByTestId('sortable-block').first()
    // Radix closes a tooltip on a move outside it, not on the one that leaves its trigger.
    await page.mouse.move(0, 0, { steps: 5 })
    await expect(tooltip).toHaveCount(0)
    await row.hover()
    await row.getByTestId('drag-handle').hover()
    await expect(tooltip).toHaveText('Click for the menu, drag to move⌘⇧↑/⌘⇧↓')

    await focusBlock(page)
    await page.keyboard.press('Meta+a')
    await page.getByTestId('selection-bubble-menu').getByRole('button', { name: 'Bold' }).hover()
    await expect(tooltip).toHaveText('Bold⌘B')

    expect(await press(page, 'Alt', '™', 'Digit2')).toBe(true)
    await expect(switcher(page)).toHaveText('Personal')
  })

  test('the keys macOS takes elsewhere have a Mac key of their own', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await openPageInNewTab(page, 'Quick Notes')
    const tabs = page.getByRole('tablist', { name: 'Editor tabs' }).getByRole('tab')
    await page.keyboard.press('Control+Tab')
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Control+Shift+Tab')
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Control+Tab')

    await focusBlock(page)
    await page.keyboard.press('Meta+Alt+Shift+Digit3')
    await expect(page.getByTestId('priority-badge').first()).toHaveText('P3')

    const select = page.getByRole('checkbox', { name: 'Select block' })
    await page.keyboard.press('Meta+Shift+Enter')
    await expect(select.first()).toBeChecked()
    await page.keyboard.press('Meta+Shift+Enter')
    await expect(select).toHaveCount(0)

    await page.keyboard.press('Meta+Alt+KeyF')
    await expect(page.getByRole('textbox', { name: 'Replace with' })).toBeVisible()
    await page.keyboard.press('Escape')

    await page.getByTestId('block-static').first().click({ button: 'right' })
    const menu = page.getByRole('menu')
    await expect(menu.getByRole('menuitem', { name: 'Zoom in' })).toContainText('⌘⇧O')
    await page.keyboard.press('Escape')
    await focusBlock(page)
    await page.keyboard.press('Meta+Shift+KeyO')
    await expect(page.getByRole('navigation', { name: /zoom breadcrumbs/i })).toBeVisible()

    await page.keyboard.press('Meta+Shift+KeyR')
    await expect(page.getByRole('button', { name: 'Exit Focus mode' })).toBeVisible()
  })
})
