import { devices } from '@playwright/test'

import { emitMockEvent, expect, navigateToView, test, waitForBoot } from './helpers'

/**
 * Quick capture's ways out. Cancel closes the dialog and saves nothing: today's
 * journal, read again, does not hold the text. Escape, the × and a click outside
 * keep what was typed for the next open, and so does a restart; Cancel offers to
 * undo what it threw away. The dialog opens through a capture link,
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

test('Open on the message of a capture goes to its first line in the journal @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  await navigateToView(page, 'Pages')
  const dialog = page.getByTestId('quick-capture-dialog')
  await emitMockEvent(page, 'deeplink:capture', { kind: 'prefill', text: 'Call the dentist' })
  await dialog.getByRole('button', { name: 'Capture', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  const message = page.getByRole('listitem').filter({ hasText: 'Captured' })
  const open = message.getByRole('button', { name: 'Open', exact: true })
  // One look for the two buttons, so one size to press.
  const undo = await message.getByRole('button', { name: 'Undo', exact: true }).boundingBox()
  await expect.poll(async () => (await open.boundingBox())?.height).toBe(undo?.height)
  await open.click()
  await expect(page.getByRole('textbox', { name: 'Block editor' })).toHaveText('Call the dentist')
})

test.describe('Quick capture on a phone @journal @mobile', () => {
  const { defaultBrowserType: _, ...phone } = devices['Pixel 7']
  test.use(phone)

  for (const [name, sheet] of [
    ['Quick capture', 'quick-capture-dialog'],
    ['Search', 'search-sheet'],
  ] as const) {
    test(`a double tap on ${name} leaves the caret in the field`, async ({ page }) => {
      await waitForBoot(page)
      const box = await page.getByRole('button', { name, exact: true }).boundingBox()
      if (!box) throw new Error(`no ${name} button`)
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
      await page.touchscreen.tap(x, y)
      const field = page.getByTestId(sheet).locator('input, textarea').first()
      await expect(field).toBeFocused()
      await expect(page.getByTestId(sheet)).toHaveCSS('translate', 'none')
      await page.touchscreen.tap(x, y)
      await expect(field).toBeFocused()
    })
  }

  test('its text outlives a restart, and a slip on Cancel, which is smaller than Capture', async ({
    page,
  }) => {
    await waitForBoot(page)
    const dialog = page.getByTestId('quick-capture-dialog')
    const field = dialog.getByRole('textbox', { name: 'Quick capture content' })
    const open = () => page.getByRole('button', { name: 'Quick capture', exact: true }).tap()
    const text = 'Call the dentist'

    await open()
    await expect(field).toBeFocused()
    await page.keyboard.type(text)
    await page.reload()
    await waitForBoot(page)
    await open()
    await expect(field).toHaveValue(text)

    const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true })
    const [left, right] = [
      await cancel.boundingBox(),
      await dialog.getByRole('button', { name: 'Capture', exact: true }).boundingBox(),
    ]
    if (!left || !right) throw new Error('a button of the dialog is not drawn')
    expect(right.y).toBe(left.y)
    expect(right.width / left.width).toBeCloseTo(2, 1)

    await cancel.tap()
    await expect(dialog).toHaveCount(0)
    await page.getByRole('button', { name: 'Undo', exact: true }).tap()
    await expect(field).toHaveValue(text)
  })
})
