import { expect, openPage, test, waitForBoot } from './helpers'

/** Focus mode moves the focus off what it hides. Only a browser knows whether that draws a ring. */
test('Focus mode started from the sidebar gives the notes the keys, without a ring @editor @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  const search = page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Search', exact: true })
  await page.keyboard.press('Tab')
  await search.focus()
  await expect(search).toHaveCSS('outline-style', 'solid')

  await page.keyboard.press('F11')
  const notes = page.locator('#main-content')
  await expect(notes).toBeFocused()
  await expect(notes).toHaveCSS('outline-style', 'none')
})

test('Focus mode started from the command palette draws no ring round the notes @editor @palette', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  await page.keyboard.press('Control+k')
  await page.getByTestId('command-palette-input').fill('focus mode')
  await page.getByRole('option', { name: /Focus mode/ }).waitFor()
  await page.keyboard.press('Enter')
  const notes = page.locator('#main-content')
  await expect(notes).toBeFocused()
  await expect(notes).toHaveCSS('outline-style', 'none')
})
