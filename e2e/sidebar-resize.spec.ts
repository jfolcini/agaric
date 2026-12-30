import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, test, waitForBoot } from './helpers'

/**
 * Dragging the sidebar rail resizes the sidebar, and the next launch opens at
 * that width: the drag writes the device-scoped `sidebar_width` preference to
 * localStorage, and the sidebar reads it when it mounts. A second page of the
 * same browser context shares that localStorage, so booting one is the next
 * launch. Frontend-only state, so the mock-backed build shows it.
 *
 * No navigate-away-and-back check: `SidebarProvider` sits at the App root and
 * never remounts, so no change to the width code could redden one.
 */

const DRAG_PX = 240

const sidebarWidth = async (page: Page) =>
  (await page.locator('[data-slot="sidebar-container"]').boundingBox())?.width

test('a dragged sidebar width is the width the next launch opens at @settings', async ({
  page,
}) => {
  await waitForBoot(page)
  const startWidth = await sidebarWidth(page)
  if (startWidth === undefined) throw new Error('the sidebar has no layout box')

  const rail = await page.locator('[data-slot="sidebar-rail"]').boundingBox()
  if (rail === null) throw new Error('the sidebar rail has no layout box')
  const x = rail.x + rail.width / 2
  const y = rail.y + rail.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + DRAG_PX, y, { steps: 6 })
  await page.mouse.up()
  const widened = startWidth + DRAG_PX
  await expect.poll(() => sidebarWidth(page)).toBe(widened)

  const nextLaunch = await page.context().newPage()
  await waitForBoot(nextLaunch)
  await expect.poll(() => sidebarWidth(nextLaunch)).toBe(widened)

  // A small window keeps half for the page, and the big one the width.
  await nextLaunch.setViewportSize({ width: 800, height: 700 })
  await expect.poll(() => sidebarWidth(nextLaunch)).toBe(400)
  await nextLaunch.setViewportSize({ width: 1280, height: 700 })
  await expect.poll(() => sidebarWidth(nextLaunch)).toBe(widened)
})

const sidebar = (page: Page) => page.locator('[data-slot="sidebar"]')

test('a click on the rail collapses and expands the sidebar, and a double-click leaves its width alone @settings', async ({
  page,
}) => {
  await waitForBoot(page)
  const startWidth = await sidebarWidth(page)
  if (startWidth === undefined) throw new Error('the sidebar has no layout box')
  const rail = page.locator('[data-slot="sidebar-rail"]')

  await rail.click()
  await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed')
  await rail.click()
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded')
  // Measured once the width has eased back, or the drag starts off the rail.
  await expect.poll(() => sidebarWidth(page)).toBe(startWidth)

  const box = await rail.boundingBox()
  if (box === null) throw new Error('the sidebar rail has no layout box')
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + DRAG_PX, y, { steps: 6 })
  await page.mouse.up()
  await expect.poll(() => sidebarWidth(page)).toBe(startWidth + DRAG_PX)

  // A double-click resets nothing: its clicks toggle, and a drag sets the width.
  await rail.dispatchEvent('dblclick')
  await rail.click()
  await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed')
  await rail.click()
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded')
  await expect.poll(() => sidebarWidth(page)).toBe(startWidth + DRAG_PX)
})

test('one drag folds the sidebar and unfolds it again, and its edge moves by arrow key @settings', async ({
  page,
}) => {
  await waitForBoot(page)
  const startWidth = (await sidebarWidth(page)) ?? 0
  const rail = page.getByRole('separator', { name: 'Resize sidebar' })
  const box = await rail.boundingBox()
  if (box === null) throw new Error('the sidebar rail has no layout box')
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(60, y, { steps: 6 })
  await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed')
  await page.mouse.move(box.x + box.width / 2 + 60, y, { steps: 6 })
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded')
  await page.mouse.up()
  await expect.poll(() => sidebarWidth(page)).toBe(startWidth + 60)

  await rail.focus()
  await page.keyboard.press('ArrowLeft')
  await expect.poll(() => sidebarWidth(page)).toBe(startWidth + 44)
})

test('Ctrl+B folds the sidebar to its rail, whose space badge cycles the spaces @settings @spaces', async ({
  page,
}) => {
  await waitForBoot(page)
  // Outside the editor: inside one, Ctrl+B is Bold.
  await page.locator('header').first().click()

  await page.keyboard.press('Control+b')
  await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed')
  const badge = page.getByTestId('space-accent-badge')
  await expect(badge).toHaveAccessibleName('Personal space — click to switch')

  await badge.click()
  await expect(badge).toHaveAccessibleName('Work space — click to switch')
  await expect(badge).toHaveAttribute('data-space-id', SEED_IDS.SPACE_WORK)
  // The switch lands the focus in the new space's journal, after the click
  // resolves: wait for it, then leave it again.
  const editor = page.locator('[data-testid="block-editor"] [contenteditable="true"]')
  await expect(editor).toBeFocused()
  await page.locator('header').first().click()

  await page.keyboard.press('Control+b')
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded')
  await expect(page.getByRole('combobox', { name: 'Switch space', exact: true })).toContainText(
    'Work',
  )

  // Two spaces: the next after the last is the first.
  await page.keyboard.press('Control+b')
  await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed')
  await badge.click()
  await expect(badge).toHaveAttribute('data-space-id', SEED_IDS.SPACE_PERSONAL)
})

test('a sidebar collapsed with Ctrl+B is collapsed at the next launch @settings', async ({
  page,
}) => {
  await waitForBoot(page)
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded')
  await page.locator('header').first().click()
  await page.keyboard.press('Control+b')
  await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed')

  const nextLaunch = await page.context().newPage()
  await waitForBoot(nextLaunch)
  await expect(sidebar(nextLaunch)).toHaveAttribute('data-state', 'collapsed')
})

test('the sidebar dragged as narrow as it goes still shows the name of every view whole, in every language @settings', async ({
  page,
}) => {
  for (const language of ['en', 'de', 'es', 'fr', 'pt']) {
    await page.addInitScript((l) => localStorage.setItem('agaric-language', l), language)
    await page.goto('/')
    const rail = page.locator('[data-slot="sidebar-rail"]')
    await expect(rail).toBeVisible()
    const box = await rail.boundingBox()
    if (box === null) throw new Error('the sidebar rail has no layout box')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    // Not under 120 px, where a drag folds the sidebar.
    await page.mouse.move(130, box.y + box.height / 2, { steps: 6 })
    await page.mouse.up()
    await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded')

    const names = page.locator(
      '[data-slot="sidebar-container"] [data-slot="sidebar-menu-button"] > span:first-of-type',
    )
    await expect(names).not.toHaveCount(0)
    const cut = await names.evaluateAll((spans) =>
      spans
        .filter((span) => {
          const button = span.closest('button')
          if (button === null) throw new Error('a name outside its button')
          return (
            span.scrollWidth > span.clientWidth ||
            span.getBoundingClientRect().right > button.getBoundingClientRect().right
          )
        })
        .map((span) => span.textContent),
    )
    expect(cut, language).toEqual([])
  }
})

test('the sidebar’s scrollbar scrolls it, and does not fold it @settings', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 })
  await waitForBoot(page)
  const viewport = page.locator('[data-slot="sidebar"] [data-slot="scroll-area-viewport"]')
  await viewport.hover()
  const thumb = page.locator('[data-slot="sidebar"] [data-slot="scroll-area-thumb"]')
  const box = await thumb.boundingBox()
  if (box === null) throw new Error('the sidebar has no scrollbar')
  const x = box.x + box.width / 2
  await page.mouse.move(x, box.y + 10)
  await page.mouse.down()
  await page.mouse.move(x, box.y + 80, { steps: 5 })
  await page.mouse.up()
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBeGreaterThan(40)
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded')
})
