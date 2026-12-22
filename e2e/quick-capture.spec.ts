import { emitMockEvent, expect, navigateToView, test, waitForBoot } from './helpers'

/**
 * Quick capture's ways out. Cancel closes the dialog and saves nothing: today's
 * journal, read again, does not hold the text. Escape, the × and a click outside
 * keep what was typed for the next open. The dialog opens through a capture link,
 * the one way a desktop browser has; one without text adds nothing.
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

test('text left in Quick capture is there when it opens again, until Cancel @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  const dialog = page.getByTestId('quick-capture-dialog')
  const field = dialog.getByRole('textbox', { name: 'Quick capture content' })
  const open = () => emitMockEvent(page, 'deeplink:capture', { kind: 'prefill', text: '' })

  await open()
  await expect(field).toBeFocused()
  await page.keyboard.type('Call')
  let typed = 'Call'
  for (const [close, word] of [
    [() => page.keyboard.press('Escape'), ' the'],
    [() => dialog.getByRole('button', { name: 'Close', exact: true }).click(), ' dentist'],
    [() => page.mouse.click(5, 5), ' on Friday'],
  ] as const) {
    await close()
    await expect(dialog).toHaveCount(0)
    await open()
    await expect(field).toHaveValue(typed)
    // Typing goes on where the text ends.
    await expect(field).toBeFocused()
    await page.keyboard.type(word)
    typed += word
    await expect(field).toHaveValue(typed)
  }

  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await open()
  await expect(field).toHaveValue('')
})
