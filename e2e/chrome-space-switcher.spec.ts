/**
 * E2E — with one space left, the Switch space menu offers "Create another
 * space…", which opens Settings › Spaces rather than switching. The mock seeds
 * two spaces, so the test deletes the empty one first.
 */

import { expect, navigateToView, test, waitForBoot } from './helpers'

test('with one space, Create another space… opens Settings › Spaces @spaces', async ({ page }) => {
  await waitForBoot(page)
  const switcher = page.getByRole('combobox', { name: 'Switch space', exact: true })
  const menu = page.locator('[data-slot="select-content"]')
  const createAnother = menu.getByRole('option', { name: 'Create another space…', exact: true })

  await switcher.click()
  // The switcher's tooltip can cover the list; move off the trigger first.
  await page.mouse.move(0, 0)
  const manage = menu.getByRole('option', { name: 'Manage spaces…', exact: true })
  await expect(manage).toBeVisible()
  // Two spaces: there is another to switch to, so no offer to create one.
  await expect(createAnother).toHaveCount(0)
  await manage.click()
  const panel = page.getByTestId('settings-panel-spaces')
  const work = panel.locator('[data-slot="space-manage-row"]').nth(1)
  await expect(work.getByRole('textbox', { name: 'Rename space' })).toHaveValue('Work')
  await work.getByRole('button', { name: 'Delete space Work', exact: true }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Delete space', exact: true })
    .click()
  await expect(panel.locator('[data-slot="space-manage-row"]')).toHaveCount(1)

  await navigateToView(page, 'Journal')
  await switcher.click()
  await page.mouse.move(0, 0)
  await createAnother.click()

  await expect(page.getByRole('tab', { name: 'Spaces', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.getByTestId('settings-panel-spaces')).toBeVisible()
  await expect(switcher).toContainText('Personal')
})
