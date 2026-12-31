import { activeMenu, expect, navigateToView, test, waitForBoot } from './helpers'

/**
 * A day's ⋮ menu goes once a scroll has taken its day away, as a line's and a page's menu do, and
 * giving the focus back to the ⋮ leaves the scroll where the reader took it. The Daily view's ⋮
 * stands in the header, which no scroll moves.
 */
test('a day’s menu closes as the Journal scrolls its day away, and the scroll stays @journal', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 420 })
  await waitForBoot(page)
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Stream view' }).click()
  const trigger = page.getByRole('button', { name: /^Actions for / }).first()
  const top = async () => (await trigger.boundingBox())?.y ?? Number.NaN
  await trigger.click()
  await expect(activeMenu(page)).toBeVisible()
  const before = await top()

  await page.mouse.move(400, 300)
  await page.mouse.wheel(0, 300)

  await expect(activeMenu(page)).toHaveCount(0)
  await expect(trigger).toBeFocused()
  expect(await top()).toBeLessThan(before - 200)
})

test('a click into a line that closes a day’s menu leaves the caret in the line @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Stream view' }).click()
  await page
    .getByRole('button', { name: /^Actions for / })
    .first()
    .click()
  await expect(activeMenu(page)).toBeVisible()

  await page.getByTestId('block-static').first().click()
  await expect(activeMenu(page)).toHaveCount(0)
  // Radix hands the focus on a timer once the closing animation has ended: it is over by then.
  await page.evaluate(() => new Promise((done) => setTimeout(done, 300)))

  await expect(page.locator('[data-testid="block-editor"] [contenteditable="true"]')).toBeFocused()
})
