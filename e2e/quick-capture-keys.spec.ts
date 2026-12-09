import { emitMockEvent, expect, navigateToView, test, waitForBoot } from './helpers'

/**
 * Ctrl/Cmd+Enter in the Quick capture field saves, as its Capture button does. The
 * dialog is opened by a capture link, the desktop's path that needs no OS hotkey.
 */
test('Ctrl+Enter in Quick capture saves the text to today’s journal @journal', async ({ page }) => {
  const text = 'Captured with the keyboard'
  await waitForBoot(page)
  await emitMockEvent(page, 'deeplink:capture', { kind: 'prefill', text })
  const field = page.getByRole('textbox', { name: 'Quick capture content' })
  await expect(field).toHaveValue(text)
  await field.focus()

  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(page.getByText("Captured to today's journal")).toBeVisible()
  await expect(page.getByTestId('quick-capture-dialog')).toBeHidden()

  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await expect(page.getByText(text, { exact: true })).toBeVisible()
})
