/**
 * E2E — Settings › Keyboard refuses a binding the matcher could not fire: the
 * row says why, Save stays off, and Enter saves nothing. Bindings live in
 * `localStorage`, so the mock shows them. And Escape in the app's search fields.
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

    const sidebar = page.locator('[data-slot="sidebar"]')
    const before = await sidebar.getAttribute('data-state')
    await page.keyboard.press('Control+b')
    await expect(sidebar).not.toHaveAttribute('data-state', before ?? '')
  })
})

test.describe('Escape in a search field @settings @pages @search', () => {
  test('empties it, keeps the focus, and brings the whole list back', async ({ page }) => {
    await waitForBoot(page)
    for (const view of ['Pages', 'Tags', 'Search'] as const) {
      await navigateToView(page, view)
      const field = page.locator('[data-slot="search-input"] input').first()
      await field.fill('getting')
      // The first press may close the suggestions.
      await expect(async () => {
        await field.press('Escape')
        expect(await field.inputValue()).toBe('')
      }).toPass()
      await expect(field).toBeFocused()
    }

    await navigateToView(page, 'Settings')
    const settings = page.getByRole('combobox', { name: 'Find a setting' })
    const general = page.getByRole('tab', { name: 'General', exact: true })
    await settings.fill('import')
    await expect(general).toBeHidden()
    await settings.press('Escape')
    await expect(settings).toHaveValue('')
    await expect(general).toBeVisible()

    await openSettingsTab(page, 'Keyboard')
    const rows = page.getByTestId('kbd-keys-column')
    const all = await rows.count()
    const shortcuts = page.getByRole('textbox', { name: 'Filter shortcuts' })
    await shortcuts.fill('sidebar')
    await expect(rows).not.toHaveCount(all)
    await shortcuts.press('Escape')
    await expect(rows).toHaveCount(all)
  })
})
