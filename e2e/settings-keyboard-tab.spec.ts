/**
 * E2E — Settings › Keyboard refuses a binding the matcher could not fire: the
 * row says why, Save stays off, and Enter saves nothing. Bindings live in
 * `localStorage`, so the mock shows them.
 */

import { expect, navigateToView, openSettingsTab, test, waitForBoot } from './helpers'

test.describe('Settings › Keyboard binding validation @settings', () => {
  test('a modifier-only, unknown or empty binding is refused and the old chord stays live', async ({
    page,
  }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'Keyboard')
    // Only a row has the keys column as a direct child.
    const row = page
      .locator('div:has(> [data-testid="kbd-keys-column"])')
      .filter({ hasText: 'Toggle sidebar' })

    await row.getByRole('button', { name: 'Edit shortcut for Toggle sidebar', exact: true }).click()
    const input = row.getByPlaceholder('Type new key binding...')
    const save = row.getByRole('button', { name: 'Save', exact: true })

    for (const [binding, message] of [
      ['Ctrl', 'Binding must include at least one non-modifier key'],
      ['Ctrl + Foo', /^Unrecognized key name\./],
    ] as const) {
      await input.fill(binding)
      await expect(row.getByRole('alert')).toHaveText(message)
      await expect(save).toBeDisabled()
      await input.press('Enter')
      await expect(input).toHaveValue(binding)
    }

    await input.fill('')
    await expect(page.getByText('Key binding cannot be empty', { exact: true })).toBeVisible()
    await expect(save).toBeDisabled()
    await input.press('Enter')
    await expect(input).toBeVisible()

    await row.getByRole('button', { name: 'Cancel', exact: true }).click()
    await navigateToView(page, 'Journal')
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'Keyboard')
    await expect(row.getByTestId('kbd-keys-column')).toHaveText('Ctrl+B')
    await expect(row.getByText('Customized', { exact: true })).toHaveCount(0)

    const sidebar = page.locator('[data-slot="sidebar"]')
    const before = await sidebar.getAttribute('data-state')
    await page.keyboard.press('Control+b')
    await expect(sidebar).not.toHaveAttribute('data-state', before ?? '')
  })
})
