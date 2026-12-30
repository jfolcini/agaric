import { activeAlertDialog, expect, test, waitForBoot } from './helpers'

/**
 * E2E — keyboard shortcut customization.
 *
 * `e2e/settings.spec.ts:78-88` only asserts the Keyboard tab renders and
 * shows one `<kbd>` element; `e2e/keyboard-shortcuts.spec.ts` and
 * `e2e/keyboard-collisions.spec.ts` exercise only the DEFAULT bindings. No
 * spec ever recorded a new binding, triggered the conflict UI, reset a
 * shortcut, or proved a rebound key actually fires (and the old one stops).
 *
 * Nothing here is mock-blocked: keyboard customization is pure
 * `localStorage` (`src/lib/keyboard-config/storage.ts`, key
 * `agaric-keyboard-shortcuts`) + real DOM keydown events — no Tauri IPC is
 * involved, so every flow the docs promise is drivable end-to-end.
 *
 * The Settings → Keyboard editor is an `<Input>` behind a Pencil button
 * (`aria-label="Edit shortcut for {action}"`) that takes a chord pressed or
 * typed, saved via Enter or the Save button.
 */

async function openKeyboardSettings(page: import('@playwright/test').Page) {
  await waitForBoot(page)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('tab', { name: 'Keyboard' }).click()
  await expect(page.locator('[data-testid="settings-panel-keyboard"]')).toBeVisible()
  await expect(page.locator('[data-testid="keyboard-settings-tab"]')).toBeVisible()
}

/**
 * Locate a shortcut's row by its (translated) description text.
 *
 * `src/components/settings/KeyboardTab.tsx` renders one row `<div>` per catalog entry whose
 * DIRECT children are the name/keys/actions columns — only the row div
 * itself has `[data-testid="kbd-keys-column"]` as a direct child (every
 * ancestor — Card/CardContent/etc — only contains it as a deep
 * descendant), so `:has(> ...)` pins to exactly the repeated row elements,
 * and `.filter({ hasText })` narrows to the one matching shortcut.
 */
function shortcutRow(page: import('@playwright/test').Page, description: string) {
  return page.locator('div:has(> [data-testid="kbd-keys-column"])').filter({ hasText: description })
}

test.describe('Keyboard shortcut customization @editor @settings', () => {
  test('recording a new binding updates the display, and the new binding fires while the old default no longer does', async ({
    page,
  }) => {
    await openKeyboardSettings(page)
    const row = shortcutRow(page, 'Toggle sidebar')

    await row.getByRole('button', { name: 'Edit shortcut for Toggle sidebar' }).click()
    const input = row.getByPlaceholder('Press the new keys')
    await expect(input).toBeVisible()
    // Pressed, not typed, and a chord the app acts on meanwhile does nothing.
    await expect(input).toBeFocused()
    await page.keyboard.press('Control+,')
    await expect(input).toHaveValue('Ctrl + ,')
    await page.keyboard.press('Control+Alt+b')
    await expect(input).toHaveValue('Ctrl + Alt + B')
    await row.getByRole('button', { name: 'Save', exact: true }).click()

    // Display updated: the new modifier shows, and the "Customized" badge
    // appears.
    await expect(row.getByTestId('kbd-keys-column')).toContainText('Alt')
    await expect(row.getByText('Customized')).toBeVisible()

    const sidebar = page.locator('[data-slot="sidebar"]')
    const initialState = await sidebar.getAttribute('data-state')

    // Old default (Ctrl+B) no longer toggles the sidebar — it now requires Alt too.
    await page.keyboard.down('Control')
    await page.keyboard.press('b')
    await page.keyboard.up('Control')
    await expect(sidebar).toHaveAttribute('data-state', initialState ?? '')

    // New binding (Ctrl+Alt+B) does fire the action.
    await page.keyboard.down('Control')
    await page.keyboard.down('Alt')
    await page.keyboard.press('b')
    await page.keyboard.up('Alt')
    await page.keyboard.up('Control')
    await expect(sidebar).not.toHaveAttribute('data-state', initialState ?? '')
  })

  test('a shortcut emptied has no key, until it is reset; Ctrl+, opens Settings', async ({
    page,
  }) => {
    await openKeyboardSettings(page)
    const row = shortcutRow(page, 'Open Settings')
    await row.getByRole('button', { name: 'Edit shortcut for Open Settings' }).click()
    await row.getByPlaceholder('Press the new keys').fill('')
    await page.keyboard.press('Enter')
    await expect(row.getByTestId('kbd-keys-column')).toContainText('No key')

    await page.getByRole('button', { name: 'Journal', exact: true }).click()
    await expect(page.getByTestId('settings-rail')).toHaveCount(0)
    await page.keyboard.press('Control+,')
    // A key that does open something comes after it, so nothing is still on its way.
    await page.keyboard.press('?')
    await expect(page.getByRole('dialog')).toContainText('No key')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByTestId('settings-rail')).toHaveCount(0)

    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await row.getByRole('button', { name: 'Reset Open Settings to default' }).click()
    await page.getByRole('button', { name: 'Journal', exact: true }).click()
    await expect(page.getByTestId('settings-rail')).toHaveCount(0)
    await page.keyboard.press('Control+,')
    await expect(page.getByTestId('settings-panel-keyboard')).toBeVisible()
  })

  test('a binding already in use says so before it is saved, and after', async ({ page }) => {
    await openKeyboardSettings(page)
    // "Create new page" (default Ctrl+N) and "Find in current page" (Ctrl+F)
    // are both wildcard, same-category bindings (catalog.ts:487-491,541-545)
    // — rebinding one onto the other's chord trips findConflicts' exact
    // same-triple pass with no `condition` complexity to account for.
    const createRow = shortcutRow(page, 'Create new page')

    await createRow.getByRole('button', { name: 'Edit shortcut for Create new page' }).click()
    await createRow.getByPlaceholder('Press the new keys').fill('Ctrl + F')
    await expect(createRow.getByText('Conflicts with: Find in current page')).toBeVisible()
    await createRow.getByRole('button', { name: 'Save', exact: true }).click()

    await expect(createRow.getByText('Customized')).toBeVisible()
    await expect(createRow.getByText('Conflicts with: Find in current page')).toBeVisible()

    // The conflict is symmetric — the other row surfaces it too.
    const findRow = shortcutRow(page, 'Find in current page')
    await expect(findRow.getByText('Conflicts with: Create new page')).toBeVisible()
  })

  test('the search field finds a shortcut by its action and by its keys', async ({ page }) => {
    await openKeyboardSettings(page)
    const search = page.getByRole('textbox', { name: 'Filter shortcuts' })
    const rows = page.getByTestId('keyboard-settings-tab').getByRole('button', {
      name: /^Edit shortcut for /,
    })

    await search.fill('toggle sidebar')
    await expect(rows).toHaveCount(1)
    await expect(shortcutRow(page, 'Toggle sidebar')).toBeVisible()

    await search.fill('ctrl + b')
    await expect(shortcutRow(page, 'Toggle sidebar')).toBeVisible()
    await expect(shortcutRow(page, 'Create new page')).toHaveCount(0)

    await search.fill('no such shortcut')
    await expect(rows).toHaveCount(0)
    await expect(page.getByText('No shortcuts match your filter')).toBeVisible()
  })

  test('reset restores the default binding and it works again', async ({ page }) => {
    await openKeyboardSettings(page)
    const row = shortcutRow(page, 'Toggle sidebar')

    await row.getByRole('button', { name: 'Edit shortcut for Toggle sidebar' }).click()
    await row.getByPlaceholder('Press the new keys').fill('Ctrl + Alt + B')
    await row.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(row.getByText('Customized')).toBeVisible()

    await row.getByRole('button', { name: 'Reset Toggle sidebar to default' }).click()

    await expect(row.getByText('Customized')).toHaveCount(0)
    await expect(row.getByTestId('kbd-keys-column')).not.toContainText('Alt')

    // The default Ctrl+B works again.
    const sidebar = page.locator('[data-slot="sidebar"]')
    const initialState = await sidebar.getAttribute('data-state')
    await page.keyboard.down('Control')
    await page.keyboard.press('b')
    await page.keyboard.up('Control')
    await expect(sidebar).not.toHaveAttribute('data-state', initialState ?? '')
  })

  test('customization persists across reload via localStorage', async ({ page }) => {
    await openKeyboardSettings(page)
    const row = shortcutRow(page, 'Toggle sidebar')

    await row.getByRole('button', { name: 'Edit shortcut for Toggle sidebar' }).click()
    await row.getByPlaceholder('Press the new keys').fill('Ctrl + Alt + B')
    await row.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(row.getByTestId('kbd-keys-column')).toContainText('Alt')

    const stored = await page.evaluate(() => localStorage.getItem('agaric-keyboard-shortcuts'))
    expect(JSON.parse(stored ?? '{}')).toMatchObject({ toggleSidebar: 'Ctrl + Alt + B' })

    // Reload the SPA (localStorage survives; the in-memory Tauri mock
    // re-seeds fresh from its own bundle re-execution — irrelevant here
    // since keyboard config never touches the mock).
    await page.reload()
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('tab', { name: 'Keyboard' }).click()
    await expect(page.locator('[data-testid="keyboard-settings-tab"]')).toBeVisible()

    const rowAfterReload = shortcutRow(page, 'Toggle sidebar')
    await expect(rowAfterReload.getByTestId('kbd-keys-column')).toContainText('Alt')
    await expect(rowAfterReload.getByText('Customized')).toBeVisible()

    // Still functionally live post-reload.
    const sidebar = page.locator('[data-slot="sidebar"]')
    const initialState = await sidebar.getAttribute('data-state')
    await page.keyboard.down('Control')
    await page.keyboard.down('Alt')
    await page.keyboard.press('b')
    await page.keyboard.up('Alt')
    await page.keyboard.up('Control')
    await expect(sidebar).not.toHaveAttribute('data-state', initialState ?? '')
  })

  // The binding input's keys and its Cancel button.
  test('Enter saves the binding input, while Escape and Cancel discard it', async ({ page }) => {
    await openKeyboardSettings(page)
    const row = shortcutRow(page, 'Toggle sidebar')
    const edit = row.getByRole('button', { name: 'Edit shortcut for Toggle sidebar' })
    const input = row.getByPlaceholder('Press the new keys')
    const keys = row.getByTestId('kbd-keys-column')

    await edit.click()
    await input.fill('Ctrl + Alt + B')
    await input.press('Escape')
    await expect(input).toBeHidden()
    await expect(keys).not.toContainText('Alt')
    await expect(row.getByText('Customized')).toHaveCount(0)

    await edit.click()
    await input.fill('Ctrl + Alt + B')
    await row.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(input).toBeHidden()
    await expect(keys).not.toContainText('Alt')

    await edit.click()
    await input.fill('Ctrl + Alt + B')
    await input.press('Enter')
    await expect(input).toBeHidden()
    await expect(keys).toContainText('Alt')
    await expect(row.getByText('Customized')).toBeVisible()
    const stored = await page.evaluate(() => localStorage.getItem('agaric-keyboard-shortcuts'))
    expect(JSON.parse(stored ?? '{}')).toEqual({ toggleSidebar: 'Ctrl + Alt + B' })
  })

  test('Reset all to defaults asks first, then restores every binding', async ({ page }) => {
    await openKeyboardSettings(page)
    const rebind = async (description: string, keys: string) => {
      const row = shortcutRow(page, description)
      await row.getByRole('button', { name: `Edit shortcut for ${description}` }).click()
      await row.getByPlaceholder('Press the new keys').fill(keys)
      await row.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(row.getByText('Customized')).toBeVisible()
    }
    await rebind('Toggle sidebar', 'Ctrl + Alt + B')
    await rebind('Create new page', 'Ctrl + Alt + N')
    const customized = page.getByTestId('keyboard-settings-tab').getByText('Customized')
    await expect(customized).toHaveCount(2)
    const resetAll = page.getByRole('button', { name: 'Reset all to defaults', exact: true })

    await resetAll.click()
    await activeAlertDialog(page).getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(activeAlertDialog(page)).toHaveCount(0)
    await expect(customized).toHaveCount(2)

    await resetAll.click()
    await expect(activeAlertDialog(page)).toContainText('Your 2 changes are lost.')
    await activeAlertDialog(page).getByRole('button', { name: 'Reset all', exact: true }).click()
    await expect(customized).toHaveCount(0)
    const stored = await page.evaluate(() => localStorage.getItem('agaric-keyboard-shortcuts'))
    expect(JSON.parse(stored ?? '{}')).toEqual({})

    // The rebind no longer fires, and the default does again.
    const sidebar = page.locator('[data-slot="sidebar"]')
    const before = await sidebar.getAttribute('data-state')
    await page.keyboard.press('Control+Alt+b')
    await expect(sidebar).toHaveAttribute('data-state', before ?? '')
    await page.keyboard.press('Control+b')
    await expect(sidebar).not.toHaveAttribute('data-state', before ?? '')
  })
})
