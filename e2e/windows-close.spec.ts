/**
 * E2E — windows, App's and a note's, leave with the animation they have (#7606): each is
 * still in the page, closing, once Escape is pressed, and gone when the animation
 * ends; meanwhile the focus is back and the same window can be opened again.
 *
 * The exits are held at their first frame and ended by hand, so nothing here
 * depends on catching a fifth of a second.
 *
 * Every closing overlay also holds its last frame: WebKitGTK paints a frame
 * between an animation's end and `animationend`, and the overlay came back at
 * full strength in it. Chromium paints no such frame, so what is pinned here is
 * the fill mode that prevents it, not the flash.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { runSlashCommand } from './domain'
import {
  activeDialog,
  activeMenu,
  emitMockEvent,
  expect,
  focusBlock,
  navigateToView,
  openPage,
  openSearchSheet,
  replaceEditorText,
  runPaletteCommand,
  saveBlock,
  test,
  waitForBoot,
} from './helpers'
import { modeSwitch, PAGE_EDITOR } from './page-mode'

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

const editNote = async (page: Page) => {
  await openPage(page, 'Getting Started')
  await focusBlock(page, 0)
  await replaceEditorText(page, 'Water the')
}

const fromSlash = (query: string, option: string) => async (page: Page) => {
  await editNote(page)
  await runSlashCommand(page, query, option)
}

const openBlockHistory = async (page: Page) => {
  await editNote(page)
  await page.keyboard.press('Control+Shift+Y')
}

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
  ['/meeting', /New meeting/, fromSlash('meeting', 'MEETING')],
  ['the query builder', /Build query/, fromSlash('query', 'QUERY')],
  ['the emoji picker', /Insert emoji/, fromSlash('emoji', 'EMOJI')],
  ['Move to page', /Move to page/, fromSlash('move', 'MOVE')],
  ['Block history', /Block history/, openBlockHistory],
  [
    'Block history in Page view',
    /Block history/,
    async (page) => {
      await openPage(page, 'Getting Started')
      await modeSwitch(page, 'Page').click()
      await page.locator(`${PAGE_EDITOR} p`).first().click({ button: 'right' })
      await activeMenu(page).getByRole('menuitem', { name: 'History' }).click()
    },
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
  const quiet = windows.filter(([name]) =>
    ['the palette', 'the emoji picker', 'Block history'].includes(name),
  )
  const motionOffCases = motionOff.flatMap(([setting, turnOff]) =>
    quiet.map(([name, title, open]) => ({ setting, turnOff, name, title, open })),
  )
  for (const { setting, turnOff, name, title, open } of motionOffCases) {
    test(`with ${setting} ${name} is gone at once`, async ({ page }) => {
      await turnOff(page)
      await waitForBoot(page)
      await open(page)
      const dialog = page.getByRole('dialog')
      await expect(page.getByRole('dialog', { name: title })).toHaveAttribute('data-state', 'open')
      await expect(dialog.locator(':focus')).toHaveCount(1)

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

test.describe('Closing a window opened from a note @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await editNote(page)
  })

  for (const [name, query, option] of [
    ['the emoji picker', 'emoji', 'EMOJI'],
    ['Move to page', 'move', 'MOVE'],
  ] as const) {
    test(`typing goes on in the block while ${name} is still leaving`, async ({ page }) => {
      await runSlashCommand(page, query, option)
      const dialog = activeDialog(page)
      await expect(dialog.locator(':focus')).toHaveCount(1)

      await holdExits(page)
      await page.keyboard.press('Escape')
      await expect(page.locator('[role="dialog"][data-state="closed"]')).toHaveCount(1)
      const editor = page.locator('.ProseMirror')
      await expect(editor).toBeFocused()
      await page.keyboard.type('beds')
      await expect(editor).toHaveText('Water the beds')
    })

    test(`a click on empty space while ${name} is leaving goes on to a new line`, async ({
      page,
    }) => {
      await runSlashCommand(page, query, option)
      await expect(activeDialog(page).locator(':focus')).toHaveCount(1)

      await holdExits(page)
      await page.keyboard.press('Escape')
      await expect(page.locator('.ProseMirror')).toBeFocused()
      const main = await page.locator('#main-content').boundingBox()
      if (!main) throw new Error('no main content')
      await page.mouse.click(main.x + main.width / 2, main.y + main.height - 10)
      await expect(page.getByTestId('block-static').first()).toHaveText('Water the')
      await expect(page.locator('.ProseMirror')).toBeFocused()
      await expect(page.locator('.ProseMirror')).toHaveText('')
    })
  }

  test('the caret is back in its place at once as the emoji picker closes', async ({ page }) => {
    await runSlashCommand(page, 'emoji', 'EMOJI')
    await expect(activeDialog(page).locator(':focus')).toHaveCount(1)
    // A plain `focus()` leaves the caret at the start until ProseMirror corrects it.
    const caret = page.evaluate(
      () =>
        new Promise((resolve) => {
          const read = () => queueMicrotask(() => resolve(document.getSelection()?.focusOffset))
          document.addEventListener('focusin', read, { once: true })
        }),
    )
    await page.keyboard.press('Escape')
    expect(await caret).toBe('Water the '.length)
  })

  test('a double click in the emoji picker inserts one emoji', async ({ page }) => {
    await runSlashCommand(page, 'emoji', 'EMOJI')
    const picker = activeDialog(page)
    await picker.getByRole('searchbox', { name: 'Search emoji', exact: true }).fill('rocket')
    await holdExits(page)
    await picker.getByRole('gridcell', { name: 'rocket', exact: true }).dblclick()
    // The second click reaches the page, as it does under a window that is gone.
    await expect(page.locator('[data-testid="block-static"]').first()).toHaveText(
      'Water the \u{1F680}',
    )
  })

  test('block history leaves with its rows, and opens on another block', async ({ page }) => {
    await saveBlock(page, 'Escape')
    await focusBlock(page, 0)
    await page.keyboard.press('Control+Shift+Y')
    const sheet = page.getByRole('dialog', { name: 'Block history' })
    const edit = sheet
      .locator('[data-testid^="block-history-item-"]')
      .filter({ hasText: 'Water the' })
    await expect(edit).toHaveCount(1)

    await holdExits(page)
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveAttribute('data-state', 'closed')
    await expect(edit).toHaveCount(1)

    await focusBlock(page, 1)
    await page.keyboard.press('Control+Shift+Y')
    await expect(sheet).toHaveCount(1)
    await expect(sheet).toHaveAttribute('data-state', 'open')
    await expect(edit).toHaveCount(0)
  })
})

const escape = (page: Page) => page.keyboard.press('Escape')

const overlays: ReadonlyArray<{
  name: string
  slots: ReadonlyArray<string>
  open: (page: Page) => Promise<unknown>
  close: (page: Page) => Promise<unknown>
}> = [
  {
    name: 'a dialog and its scrim',
    slots: ['dialog-content', 'dialog-overlay'],
    open: (page) => page.keyboard.press('Control+n'),
    close: escape,
  },
  {
    name: 'a sheet and its scrim',
    slots: ['sheet-content', 'sheet-overlay'],
    open: openBlockHistory,
    close: escape,
  },
  {
    name: 'a menu in a popover',
    slots: ['popover-content'],
    open: async (page) => {
      await openPage(page, 'Getting Started')
      await page.getByRole('button', { name: 'Page actions' }).click()
    },
    close: escape,
  },
  {
    name: 'a right-click menu',
    slots: ['context-menu-content'],
    open: async (page) => {
      await navigateToView(page, 'Pages')
      await page.locator('[id^="page-row-"]').first().click({ button: 'right' })
    },
    close: escape,
  },
  {
    name: "a Select's list",
    slots: ['select-content'],
    open: (page) => page.getByRole('combobox', { name: 'Switch space' }).click(),
    close: escape,
  },
  {
    name: 'a tooltip',
    slots: ['tooltip-content'],
    open: (page) => page.getByTestId('header-search-button').hover(),
    close: escape,
  },
]

test.describe('A closing overlay holds its last frame @editor @pages @search @settings', () => {
  for (const { name, slots, open, close } of overlays) {
    test(`${name}: only once it is closing`, async ({ page }) => {
      await waitForBoot(page)
      await open(page)
      const parts = slots.map((slot) => page.locator(`[data-slot="${slot}"]`))
      for (const part of parts) {
        await expect(part).toHaveCSS('animation-name', 'enter')
        await expect(part).toHaveCSS('animation-fill-mode', 'none')
      }

      await page.addStyleTag({
        content: '[data-state="closed"] { animation-play-state: paused !important; }',
      })
      await close(page)
      for (const part of parts) {
        await expect(part).toHaveAttribute('data-state', 'closed')
        await expect(part).toHaveCSS('animation-name', 'exit')
        await expect(part).toHaveCSS('animation-fill-mode', 'forwards')
      }
    })
  }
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
