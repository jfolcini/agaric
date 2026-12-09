import { emitMockEvent, expect, navigateToView, test, waitForBoot } from './helpers'

/**
 * Quick capture's Cancel closes the dialog and saves nothing: today's journal,
 * read again, does not hold the text. The dialog opens through a capture link,
 * the one way a desktop browser has.
 */

test('Cancel closes Quick capture without saving what was typed @journal', async ({ page }) => {
  await waitForBoot(page)
  const dialog = page.getByTestId('quick-capture-dialog')
  const field = dialog.getByRole('textbox', { name: 'Quick capture content' })

  await emitMockEvent(page, 'deeplink:capture', { kind: 'prefill', text: 'Call the dentist' })
  await expect(field).toHaveValue('Call the dentist')
  await field.pressSequentially(' on Friday')
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog).toHaveCount(0)

  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await expect(page.locator('[data-testid="block-static"]').first()).toBeVisible()
  await expect(page.getByText(/Call the dentist/)).toHaveCount(0)
})
