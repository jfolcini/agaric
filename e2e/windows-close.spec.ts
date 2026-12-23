/**
 * E2E — the windows App opens leave with the animation they have (#7606): each is
 * still in the page, closing, once Escape is pressed, and gone when the animation
 * ends; meanwhile the focus is back and the same window can be opened again.
 *
 * The exits are held at their first frame and ended by hand, so nothing here
 * depends on catching a fifth of a second.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import {
  emitMockEvent,
  expect,
  focusBlock,
  openPage,
  openSearchSheet,
  replaceEditorText,
  runPaletteCommand,
  test,
  waitForBoot,
} from './helpers'

const holdExits = (page: Page) =>
  page.addStyleTag({
    content: '[role="dialog"][data-state="closed"] { animation-play-state: paused !important; }',
  })

const endExit = (dialog: Locator) =>
  dialog.evaluate((el) => {
    for (const animation of el.getAnimations()) animation.finish()
  })

const openNewPageNamed = (page: Page, title: string) =>
  page.evaluate(
    (detail) => window.dispatchEvent(new CustomEvent('agaric:openNewPageDialog', { detail })),
    { title, newTab: false },
  )

const windows: ReadonlyArray<[string, RegExp, (page: Page) => Promise<unknown>]> = [
  ['the palette', /palette/i, (page) => page.keyboard.press('Control+k')],
  [
    'the shortcut list',
    /Quick reference/,
    async (page) => {
      // Off the editor, where `?` is a character.
      await page.locator('header').first().click()
      await page.keyboard.type('?')
    },
  ],
  [
    'Quick capture',
    /Quick capture/i,
    (page) => emitMockEvent(page, 'deeplink:capture', { kind: 'prefill', text: 'Milk' }),
  ],
  ['New page', /New page/, (page) => page.keyboard.press('Control+n')],
  ['New meeting', /New meeting/, (page) => runPaletteCommand(page, 'New meeting')],
  [
    'Report a bug',
    /Report a bug/i,
    (page) =>
      page.evaluate(() =>
        window.dispatchEvent(
          new CustomEvent('agaric:report-bug', { detail: { message: 'It broke' } }),
        ),
      ),
  ],
]

test.describe('Closing a window @search @pages @journal @settings @attachments', () => {
  for (const [name, title, open] of windows) {
    test(`${name} plays its exit, then is gone`, async ({ page }) => {
      await waitForBoot(page)
      await open(page)
      const dialog = page.getByRole('dialog', { name: title })
      await expect(dialog).toHaveAttribute('data-state', 'open')

      await holdExits(page)
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveAttribute('data-state', 'closed')
      // The next key is for the app, not for the field that leaves.
      await expect(dialog.locator(':focus')).toHaveCount(0)
      await endExit(dialog)
      await expect(dialog).toHaveCount(0)
    })
  }

  test('a double click on a palette row runs its command once', async ({ page }) => {
    await waitForBoot(page)
    const sidebar = page.locator('[data-slot="sidebar"][data-state]')
    await expect(sidebar).toHaveAttribute('data-state', 'expanded')
    await page.keyboard.press('Control+k')
    await page.getByTestId('command-palette-input').fill('>toggle sidebar')
    const row = page.getByTestId('command-palette').getByRole('option', { name: /sidebar/i })
    await expect(row).toHaveCount(1)

    await holdExits(page)
    await row.dblclick()
    await expect(sidebar).toHaveAttribute('data-state', 'collapsed')
  })

  const motionOff: ReadonlyArray<[string, (page: Page) => Promise<unknown>]> = [
    [
      'Animations off',
      (page) => page.addInitScript(() => localStorage.setItem('agaric-motion', 'off')),
    ],
    ['reduced motion', (page) => page.emulateMedia({ reducedMotion: 'reduce' })],
  ]
  for (const [setting, turnOff] of motionOff) {
    test(`with ${setting} a window is gone at once`, async ({ page }) => {
      await turnOff(page)
      await waitForBoot(page)
      await page.keyboard.press('Control+k')
      await expect(page.getByTestId('command-palette-input')).toBeFocused()

      const dialog = page.getByRole('dialog')
      await holdExits(page)
      await page.keyboard.press('Escape')
      await expect(page.locator('[role="dialog"][data-state="open"]')).toHaveCount(0)
      const exits = await dialog.evaluateAll((els) =>
        els
          .flatMap((el) => el.getAnimations())
          .map((exit) => {
            const length = Number(exit.effect?.getComputedTiming().endTime)
            exit.finish()
            return length
          }),
      )
      expect(Math.max(0, ...exits)).toBeLessThan(1)
      await expect(dialog).toHaveCount(0)
    })
  }

  test('New page asked for again while it leaves shows the new name', async ({ page }) => {
    await waitForBoot(page)
    const dialog = page.getByTestId('new-page-dialog')
    const field = dialog.getByRole('textbox', { name: 'New page title' })
    await openNewPageNamed(page, 'Garden/Beds')
    await expect(field).toHaveValue('Garden/Beds')

    await holdExits(page)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveAttribute('data-state', 'closed')
    await expect(field).toHaveValue('Garden/Beds')

    await openNewPageNamed(page, 'Kitchen')
    await expect(dialog).toHaveCount(1)
    await expect(dialog).toHaveAttribute('data-state', 'open')
    await expect(field).toHaveValue('Kitchen')
    await expect(field).toBeFocused()
  })

  test('the palette leaves with what it shows and opens empty', async ({ page }) => {
    await waitForBoot(page)
    const palette = page.getByTestId('command-palette')
    const field = page.getByTestId('command-palette-input')
    const result = palette.locator('[data-testid^="palette-page-header-"]').first()
    await page.keyboard.press('Control+k')
    await field.fill('Getting')
    await expect(result).toBeVisible()

    await holdExits(page)
    await page.keyboard.press('Escape')
    await expect(palette).toHaveAttribute('data-state', 'closed')
    await expect(field).toHaveValue('Getting')
    await expect(result).toBeVisible()

    await page.keyboard.press('Control+k')
    await expect(palette).toHaveCount(1)
    await expect(palette).toHaveAttribute('data-state', 'open')
    await expect(field).toHaveValue('')
    await expect(field).toBeFocused()
  })

  test('typing goes on in the block while the palette is still leaving', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await focusBlock(page, 0)
    await replaceEditorText(page, 'Water the')
    await page.keyboard.press('Control+p')
    await expect(page.getByTestId('command-palette-input')).toBeFocused()

    await holdExits(page)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('command-palette')).toHaveAttribute('data-state', 'closed')
    await expect(page.locator('.ProseMirror')).toBeFocused()
    await page.keyboard.type(' beds')
    await expect(page.locator('.ProseMirror')).toHaveText('Water the beds')
  })
})

const phone = devices['Pixel 7']

test.describe('Closing a sheet on a phone @search @mobile', () => {
  test.use({
    hasTouch: phone.hasTouch,
    isMobile: phone.isMobile,
    deviceScaleFactor: phone.deviceScaleFactor,
    userAgent: phone.userAgent,
    viewport: { width: 412, height: 915 },
  })

  test('the search sheet slides down with what it shows, and no palette takes its place', async ({
    page,
  }) => {
    await waitForBoot(page)
    const sheet = await openSearchSheet(page)
    const field = page.getByTestId('command-palette-input')
    await field.fill('Getting')
    const top = () => sheet.evaluate((el) => el.getBoundingClientRect().top)
    await expect.poll(() => sheet.evaluate((el) => el.getAnimations().length)).toBe(0)
    const openTop = await top()

    await holdExits(page)
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveAttribute('data-state', 'closed')
    await expect(field).toHaveValue('Getting')
    await expect(field).not.toBeFocused()
    await expect(page.getByTestId('command-palette')).toHaveCount(0)
    await sheet.evaluate((el) => {
      for (const animation of el.getAnimations()) {
        const { endTime } = animation.effect?.getComputedTiming() ?? {}
        animation.currentTime = Number(endTime) * 0.9
      }
    })
    expect(await top()).toBeGreaterThan(openTop + 300)

    await endExit(sheet)
    await expect(sheet).toHaveCount(0)
    await openSearchSheet(page)
    await expect(field).toHaveValue('')
  })
})
