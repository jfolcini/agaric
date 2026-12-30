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

test("a mode's focus ring is whole inside the header @journal", async ({ page }) => {
  await waitForBoot(page)
  const tab = page.getByRole('tab', { name: 'Daily view' })
  await tab.focus()
  const [ring, header] = await tab.evaluate((el) => {
    const style = getComputedStyle(el)
    const out = Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth)
    const box = el.getBoundingClientRect()
    const bar = el.closest('header')?.getBoundingClientRect()
    return [
      { style: style.outlineStyle, top: box.top - out, bottom: box.bottom + out },
      { top: bar?.top ?? 0, bottom: bar?.bottom ?? 0 },
    ] as const
  })
  expect(ring.style).toBe('solid')
  expect(ring.top).toBeGreaterThanOrEqual(header.top)
  expect(ring.bottom).toBeLessThanOrEqual(header.bottom)
})

test('a click on a mode after writing draws no ring round it, and an arrow key does @journal @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await focusBlock(page, 0)
  const outline = () =>
    page.evaluate(() => {
      const focused = document.activeElement as HTMLElement
      return [focused.getAttribute('aria-label'), getComputedStyle(focused).outlineStyle]
    })
  await page.getByRole('tab', { name: 'Weekly view' }).click()
  await expect.poll(outline).toEqual(['Weekly view', 'none'])
  await page.keyboard.press('ArrowRight')
  await expect.poll(outline).toEqual(['Monthly view', 'solid'])
})
