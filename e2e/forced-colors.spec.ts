/**
 * Under a Windows contrast theme (`forced-colors: active`) the engine paints
 * every background and border in system colours, so a state shown only by a
 * fill reads the same as its opposite. Each test compares what the two states
 * compute to, because only a browser forces the colours.
 */

import type { Locator } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  focusBlock,
  ipc,
  navigateToView,
  openPage,
  openPageInNewTab,
  openSettingsTab,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

// Without transitions, so a reading is never a colour on its way to another.
test.use({ forcedColors: 'active', contextOptions: { reducedMotion: 'reduce' } })

test('the open view keeps the highlight outline in the sidebar where the contrast theme asks for more contrast too @settings @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  const row = page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Journal', exact: true })
  await expect(row).toHaveAttribute('data-active', 'true')
  const alone = await seen(row)
  expect(alone.outline).toMatch(/^3px /)
  await page.emulateMedia({ contrast: 'more' })
  await expect
    .poll(() => page.evaluate(() => matchMedia('(prefers-contrast: more)').matches))
    .toBe(true)
  expect(await seen(row)).toEqual(alone)
})

/**
 * What is seen of a control: its outline, the borders that have a width, its
 * fill, its glyph. Each colour is laid over the page's own ground first, since
 * forcing keeps a fill's alpha and `rgba(255, 255, 255, 0)` looks like white.
 */
function seen(el: Locator, pseudo?: '::before') {
  return el.evaluate((node, pseudoElement) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no 2d context')
    const ground = getComputedStyle(document.body).backgroundColor
    const rgb = (color: string) => {
      for (const layer of [ground, color]) {
        ctx.fillStyle = layer
        ctx.fillRect(0, 0, 1, 1)
      }
      return ctx.getImageData(0, 0, 1, 1).data.slice(0, 3).join(',')
    }
    const s = getComputedStyle(node, pseudoElement)
    const border = (width: string, color: string) => (Number.parseFloat(width) ? rgb(color) : '-')
    return {
      outline: s.outlineStyle === 'none' ? '-' : `${s.outlineWidth} ${rgb(s.outlineColor)}`,
      border: [
        border(s.borderTopWidth, s.borderTopColor),
        border(s.borderBottomWidth, s.borderBottomColor),
      ].join(' '),
      fill: rgb(s.backgroundColor),
      glyph: rgb(s.color),
    }
  }, pseudo)
}

async function expectApart(on: Locator, off: Locator): Promise<void> {
  expect(await seen(on)).not.toEqual(await seen(off))
}

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test('a switch shows whether it is on, and its thumb @settings', async ({ page }) => {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Tasks & reminders')
  const control = page.getByRole('switch', { name: 'Remind me about due tasks' })
  const thumb = control.locator('[data-slot="switch-thumb"]')

  const before = await seen(control)
  expect((await seen(thumb)).fill).not.toBe(before.fill)
  const wasOn = await control.isChecked()
  await control.click()
  await expect(control).toBeChecked({ checked: !wasOn })
  const after = await seen(control)
  expect((await seen(thumb)).fill).not.toBe(after.fill)
  expect(after.fill).not.toBe(before.fill)
})

test('the keyboard cursor of a list shows, and only once the keyboard moves it @pages', async ({
  page,
}) => {
  await navigateToView(page, 'Pages')
  const rows = page.locator('[data-page-item]')
  const cursor = page.locator('[data-page-item][aria-selected="true"]')
  await expect(cursor).toHaveCount(1)
  const other = rows.and(page.locator('[aria-selected="false"]')).first()
  expect(await seen(cursor)).toEqual(await seen(other))

  // The view focuses its search box, whose arrow keys are its own.
  await page.locator('#main-content').focus()
  await page.keyboard.press('ArrowDown')
  await expect(page.locator(':root[data-list-cursor]')).toBeAttached()
  await expect(cursor).toHaveCount(1)
  expect((await seen(cursor, '::before')).fill).not.toBe((await seen(cursor)).fill)
})

test('the current nav row, the chosen view and the selected tab stand out @settings @pages', async ({
  page,
}) => {
  await openPage(page, 'Getting Started')
  const editorMode = page.getByRole('radiogroup').filter({ hasText: 'Blocks' })
  await expectApart(
    editorMode.getByRole('radio', { checked: true }),
    editorMode.getByRole('radio', { checked: false }),
  )

  await navigateToView(page, 'Pages')
  const sidebar = page.locator('[data-slot="sidebar"]')
  await expectApart(
    sidebar.getByRole('button', { name: 'Pages', exact: true }),
    sidebar.getByRole('button', { name: 'Journal', exact: true }),
  )

  await navigateToView(page, 'Settings')
  const tab = (name: string) => page.getByRole('tab', { name, exact: true })
  await openSettingsTab(page, 'Appearance')
  await expectApart(tab('Appearance'), tab('General'))
  const selected = await seen(tab('Appearance'))

  // Keyboard focus on the selected tab is told from the selection alone.
  await page.keyboard.press('ArrowUp')
  await expect(tab('Appearance')).toHaveAttribute('aria-selected', 'false')
  await expect(page.getByRole('tab', { selected: true })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(tab('Appearance')).toBeFocused()
  await expect(tab('Appearance')).toHaveAttribute('aria-selected', 'true')
  expect(await seen(tab('Appearance'))).not.toEqual(selected)
})

test('the tab of a page left for another view does not look open @pages', async ({ page }) => {
  await openPage(page, 'Getting Started')
  await openPageInNewTab(page, 'Quick Notes')
  const tabs = page.getByRole('tablist', { name: 'Editor tabs' }).getByRole('tab')
  await expect(tabs).toHaveCount(2)
  await expectApart(tabs.nth(1), tabs.nth(0))

  await navigateToView(page, 'Tags')
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
  expect(await seen(tabs.nth(1))).toEqual(await seen(tabs.nth(0)))
})

test('only the chosen view of the journal is marked, not the others underlined @journal', async ({
  page,
}) => {
  const other = await seen(page.getByRole('tab', { name: 'Weekly view' }))
  expect(other.border).toBe('- -')
  await expectApart(
    page.getByRole('tab', { name: 'Daily view' }),
    page.getByRole('tab', { name: 'Weekly view' }),
  )
})

test('the line under the tabs of Tasks has no gaps @journal', async ({ page }) => {
  await page.getByRole('tab', { name: 'Agenda view' }).click()
  const list = page.locator('[data-slot="tabs-list"]').first()
  const other = list.getByRole('tab', { selected: false }).first()
  await expect(other).toBeVisible()
  // What a tab paints over the list's bottom border, in the border's own pixels.
  const [line, tab] = await Promise.all([list.boundingBox(), other.boundingBox()])
  if (!line || !tab) throw new Error('no tabs on screen')
  const strip = await page.screenshot({
    clip: { x: tab.x, y: line.y + line.height - 1, width: tab.width, height: 1 },
  })
  const colours = await page.evaluate(
    async (png) => {
      const image = await createImageBitmap(await (await fetch(png)).blob())
      const context = document.createElement('canvas').getContext('2d')
      if (!context) throw new Error('no 2d context')
      context.drawImage(image, 0, 0)
      const { data } = context.getImageData(0, 0, image.width, 1)
      const pixels = Array.from({ length: image.width }, (_, i) =>
        data.slice(i * 4, i * 4 + 3).join(','),
      )
      return [...new Set(pixels)]
    },
    `data:image/png;base64,${strip.toString('base64')}`,
  )
  expect(colours).toEqual(['0,0,0'])
})

test('the current choice of a menu stands out @journal', async ({ page }) => {
  await page.getByRole('tab', { name: 'Agenda view' }).click()
  await page.getByRole('button', { name: 'View', exact: true }).click()
  const menu = page.getByRole('dialog', { name: 'View' })
  await expectApart(
    menu.locator('button[aria-current="true"]').first(),
    menu.locator('button:not([aria-current])').first(),
  )
})

test('the highlighted row of the slash menu stands out @editor', async ({ page }) => {
  await openPage(page, 'Getting Started')
  await focusBlock(page)
  const list = await typeSlashCommand(page, '')
  const options = list.getByRole('option')
  await expectApart(options.nth(0), options.nth(1))
})

test('the highlighted row of the command palette stands out @search', async ({ page }) => {
  await page.keyboard.press('Control+p')
  const palette = page.getByTestId('command-palette')
  await expectApart(
    palette.getByRole('option', { selected: true }).first(),
    palette.getByRole('option', { selected: false }).first(),
  )
})

test('a pressed formatting button stands out @editor', async ({ page }) => {
  await openPage(page, 'Getting Started')
  await focusBlock(page)
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Control+b')
  const bubble = page.getByTestId('selection-bubble-menu')
  await expectApart(
    bubble.getByRole('button', { name: 'Bold', exact: true }),
    bubble.getByRole('button', { name: 'Italic', exact: true }),
  )
})

test('a done task keeps its tick @editor', async ({ page }) => {
  await openPage(page, 'Getting Started')
  const block = page.getByTestId('block-static').first()
  const blockId = await block.getAttribute('data-block-id')
  await ipc(page, 'set_todo_state', { blockId, state: 'DONE', repeatAnchor: null })
  await openPage(page, 'Getting Started')
  const box = page.getByTestId('task-checkbox-done').first()
  await expect(box).toBeVisible()
  expect((await seen(box.locator('svg'))).glyph).not.toBe((await seen(box)).fill)
})

// The badge is `aria-pressed` whenever it shows, so an outline would say nothing.
test('a priority badge takes no outline @editor', async ({ page }) => {
  await ipc(page, 'set_priority', { blockId: SEED_IDS.BLOCK_GS_1, level: '1' })
  await openPage(page, 'Getting Started')
  const badge = page.getByTestId('priority-badge').first()
  await expect(badge).toBeVisible()
  expect((await seen(badge)).outline).toBe('-')
})

test('the week and the month mark today’s number @journal', async ({ page }) => {
  await page.setViewportSize({ width: 1680, height: 900 })
  const number = (day: Locator) => day.getByText(/^\d+$/).first()

  await page.getByRole('tab', { name: 'Weekly view' }).click()
  const heads = page.locator('[data-week-columns] h2')
  const current = page.locator('[aria-current="date"]')
  await expectApart(
    number(heads.filter({ has: current })),
    number(heads.filter({ hasNot: current }).first()),
  )

  await page.getByRole('tab', { name: 'Monthly view' }).click()
  const today = new Date().toLocaleDateString('en-CA')
  const other = `${today.slice(0, 8)}${today.endsWith('15') ? '16' : '15'}`
  const cell = (iso: string) => page.locator(`[data-date="${iso}"]`)
  await expectApart(number(cell(today)), number(cell(other)))
})

// The chosen tab's box is the contrast theme's own mark, which turns into its ring.
test('a view tab with the keyboard on it has one ring, chosen or not @journal', async ({
  page,
}) => {
  const chosen = page.getByRole('tab', { name: 'Daily view' })
  const other = page.getByRole('tab', { name: 'Weekly view' })
  await chosen.focus()
  expect((await seen(chosen)).outline).toMatch(/^3px /)
  expect((await seen(chosen, '::before')).outline).toBe('-')

  await page.keyboard.press('ArrowRight')
  await expect(other).toBeFocused()
  expect((await seen(other, '::before')).outline).toMatch(/^3px /)
  expect((await seen(other)).outline).toBe('-')
})
