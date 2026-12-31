import type { Locator } from '@playwright/test'

import { expect, focusBlock, test, waitForBoot } from './helpers'

/**
 * The journal's mode tabs from the keyboard: the arrow keys move focus
 * along the tabs without switching mode, so passing Agenda does not mount it,
 * and Enter or Space switches to the focused tab's view.
 */

test('the journal mode tabs switch view from the keyboard @journal', async ({ page }) => {
  await waitForBoot(page)
  const tabs = page.getByRole('tablist', { name: 'Journal view mode' })
  const day = tabs.getByRole('tab', { name: 'Daily view' })
  const stream = tabs.getByRole('tab', { name: 'Continuous stream view' })
  const agenda = tabs.getByRole('tab', { name: 'Agenda view' })
  await expect(day).toHaveAttribute('aria-selected', 'true')

  await day.focus()
  await page.keyboard.press('End')
  await expect(agenda).toBeFocused()
  await expect(agenda).toHaveAttribute('aria-selected', 'false')
  await expect(day).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('agenda-view')).toHaveCount(0)

  await page.keyboard.press('Enter')
  await expect(agenda).toHaveAttribute('aria-selected', 'true')
  await expect(day).toHaveAttribute('aria-selected', 'false')
  await expect(page.locator('#journal-panel-agenda').getByTestId('agenda-view')).toBeVisible()

  await page.keyboard.press('ArrowLeft')
  await expect(stream).toBeFocused()
  await page.keyboard.press('Space')
  await expect(stream).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#journal-panel-stream').getByTestId('journal-stream')).toBeVisible()
  await expect(page.getByTestId('agenda-view')).toHaveCount(0)
})

test("the current mode's line lies on the header's own line @journal", async ({ page }) => {
  await waitForBoot(page)
  const tab = page.getByRole('tab', { name: 'Daily view' })
  const bottoms = await tab.evaluate((el) =>
    [el, el.closest('header')].map((part) => part?.getBoundingClientRect().bottom),
  )
  expect(bottoms[0]).toBe(bottoms[1])
})

/** What a mode paints round its word: the layer behind it. */
const layer = (tab: Locator) =>
  tab.evaluate((el) => {
    const s = getComputedStyle(el, '::before')
    return { fill: s.backgroundColor, height: s.height, radius: s.borderTopLeftRadius }
  })

test('a mode not chosen fills under the mouse as a sidebar row does, the chosen one does not @journal', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await waitForBoot(page)
  const chosen = page.getByRole('tab', { name: 'Daily view' })
  const other = page.getByRole('tab', { name: 'Weekly view' })
  const none = 'rgba(0, 0, 0, 0)'
  expect((await layer(other)).fill).toBe(none)
  await chosen.hover()
  await expect(chosen).toHaveAttribute('aria-selected', 'true')
  expect((await layer(chosen)).fill).toBe(none)

  await other.hover()
  await expect.poll(async () => (await layer(other)).fill).toMatch(/ \/ 0\.5\)$/)
  const half = await layer(other)
  expect(half.height).toBe('34px')
  expect(half.radius).not.toBe('0px')

  // The press selects the tab at once, and the fill is full for as long as it is held.
  await page.mouse.down()
  await expect(other).toHaveAttribute('aria-selected', 'true')
  await expect.poll(async () => (await layer(other)).fill).not.toBe(half.fill)
  expect((await layer(other)).fill).not.toBe(none)
  expect((await layer(other)).fill).not.toMatch(/ \/ /)
  await page.mouse.up()
  // Chosen, and still under the mouse.
  await expect.poll(async () => (await layer(other)).fill).toBe(none)

  await chosen.hover()
  await expect.poll(async () => (await layer(chosen)).fill).toBe(half.fill)
})

/** The layer's ring: its style, and the box it goes round in the page. */
const ringOf = (tab: Locator) =>
  tab.evaluate((el) => {
    const s = getComputedStyle(el, '::before')
    const px = Number.parseFloat
    const out = px(s.outlineOffset) + px(s.outlineWidth)
    const box = el.getBoundingClientRect()
    const bar = px(getComputedStyle(el).borderBottomWidth)
    return {
      style: s.outlineStyle,
      width: s.outlineWidth,
      top: box.top + px(s.top) - out,
      bottom: box.bottom - bar - px(s.bottom) + out,
      barTop: box.bottom - bar,
    }
  })

test('a mode reached by keyboard has its ring round that shape, and its word in full @journal', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await waitForBoot(page)
  const chosen = page.getByRole('tab', { name: 'Daily view' })
  const other = page.getByRole('tab', { name: 'Weekly view' })
  await chosen.focus()
  await page.keyboard.press('ArrowRight')
  await expect(other).toBeFocused()

  expect(await ringOf(other)).toMatchObject({ style: 'solid', width: '3px' })
  await expect(other).toHaveCSS('outline-style', 'none')
  const full = await chosen.evaluate((el) => getComputedStyle(el).color)
  await expect(other).toHaveCSS('color', full)
})

test("a mode's focus ring is whole inside the header, clear of the chosen mode's line @journal", async ({
  page,
}) => {
  await waitForBoot(page)
  const tab = page.getByRole('tab', { name: 'Daily view' })
  await tab.focus()
  const ring = await ringOf(tab)
  const header = await tab.evaluate((el) => {
    const box = el.closest('header')?.getBoundingClientRect()
    return { top: box?.top ?? 0, bottom: box?.bottom ?? 0 }
  })
  expect(ring.style).toBe('solid')
  expect(ring.top).toBeGreaterThanOrEqual(header.top)
  expect(ring.bottom).toBeLessThan(ring.barTop)
})

test('a click on a mode after writing draws no ring round it, and an arrow key does @journal @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await focusBlock(page, 0)
  const outline = () =>
    page.evaluate(() => {
      const focused = document.activeElement as HTMLElement
      return [
        focused.getAttribute('aria-label'),
        getComputedStyle(focused).outlineStyle,
        getComputedStyle(focused, '::before').outlineStyle,
      ]
    })
  await page.getByRole('tab', { name: 'Weekly view' }).click()
  await expect.poll(outline).toEqual(['Weekly view', 'none', 'none'])
  await page.keyboard.press('ArrowRight')
  await expect.poll(outline).toEqual(['Monthly view', 'none', 'solid'])
})

test.describe('on a touch screen with no keyboard @journal @mobile', () => {
  test.use({ hasTouch: true })

  test('a mode that takes the focus draws no ring', async ({ page }) => {
    // Chromium reports a keyboard layout on an emulated touch screen; a bare one has none.
    await page.addInitScript(() =>
      Object.defineProperty(Navigator.prototype, 'keyboard', { get: () => undefined }),
    )
    await waitForBoot(page)
    const tab = page.getByRole('tab', { name: 'Daily view' })
    await tab.focus()
    await expect(tab).toBeFocused()
    await expect(page.locator('html[data-touch]:not([data-keyboard])')).toBeAttached()
    expect((await ringOf(tab)).style).toBe('none')
    await expect(tab).toHaveCSS('outline-style', 'none')
  })
})
