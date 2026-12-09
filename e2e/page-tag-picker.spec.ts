import {
  activeDialog,
  activePopover,
  expect,
  openPage,
  reopenPage,
  test,
  waitForBoot,
} from './helpers'

/**
 * The page header's tag picker (#286): its emoji button splices the picked
 * glyph into the tag name being typed, and Create makes the tag under that
 * name, read back after leaving the page and coming back.
 */

test('the tag picker’s emoji goes into the name of the tag it creates @pages', async ({ page }) => {
  await waitForBoot(page)
  await openPage(page, 'Quick Notes')

  await page.getByRole('button', { name: 'Page actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Add tag', exact: true }).click()
  const picker = activePopover(page)
  const name = picker.getByRole('textbox', { name: 'Search tags', exact: true })
  await name.fill('mood')
  await picker.getByRole('button', { name: 'Insert emoji', exact: true }).click()
  const emoji = activeDialog(page)
  await emoji.getByRole('searchbox', { name: 'Search emoji', exact: true }).fill('rocket')
  await emoji.getByRole('gridcell', { name: 'rocket', exact: true }).click()
  await expect(emoji).toHaveCount(0)
  await expect(name).toHaveValue('mood🚀')

  await picker.getByRole('button', { name: 'Create "mood🚀"', exact: true }).click()
  const chip = page.getByRole('button', { name: 'Remove tag mood🚀', exact: true })
  await expect(chip).toBeVisible()

  await reopenPage(page, 'Quick Notes')
  await expect(chip).toBeVisible()
})
