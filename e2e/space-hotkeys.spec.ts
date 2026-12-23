/**
 * `switchSpace1` … `switchSpace9` (Alt+1 … Alt+9) jump to the Nth space in the
 * alphabetical `availableSpaces` order (`useAppKeyboardShortcuts`). The seed holds
 * two spaces, so the spec makes seven more, named to sort ahead of the seed's.
 */

import { expect, ipc, navigateToView, openSettingsTab, test, waitForBoot } from './helpers'

// Sorted: A1 … A7, then the seed's Personal and Work.
const MADE = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7']
const ORDER = [...MADE, 'Personal', 'Work']

test.describe('Space hotkeys @spaces @settings', () => {
  test('Alt+3 … Alt+9 each switch to that space', async ({ page }) => {
    await waitForBoot(page)
    for (const name of MADE.slice(0, -1)) {
      await ipc(page, 'create_space', { name, accentColor: null })
    }
    // The last one through Settings, which refreshes the switcher's list.
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'Spaces')
    const panel = page.getByTestId('settings-panel-spaces')
    await panel.getByRole('button', { name: 'Create new space', exact: true }).click()
    await panel.getByPlaceholder('New space name').fill(MADE.at(-1) as string)
    await panel.getByRole('button', { name: 'Create', exact: true }).click()

    const switcher = page.getByRole('combobox', { name: 'Switch space', exact: true })
    await switcher.click()
    // Each of the nine carries its hotkey chip, so the hint and the binding agree.
    await expect(page.locator('[data-slot="select-content"]').getByRole('option')).toHaveText([
      ...ORDER.map((name, i) => `${name}Alt+${i + 1}`),
      'Manage spaces…',
    ])
    await page.keyboard.press('Escape')
    await expect(switcher).toHaveAttribute('aria-expanded', 'false')

    // Alt+1 and Alt+2 are pressed in `keyboard-collisions.spec.ts`; walk 3 … 9 here.
    for (let n = 3; n <= 9; n++) {
      const name = ORDER[n - 1] as string
      // Off any field the view focused: the chord stands down while typing
      // (macOS types a character for Option+digit).
      await page.getByRole('heading', { level: 1 }).click()
      await page.keyboard.press(`Alt+${n}`)
      await expect(switcher).toHaveText(name)
      // An empty day opens in its editor: once that has the focus, nothing takes it back
      // from the next click.
      if (MADE.includes(name)) {
        await expect(page.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
      }
    }
  })
})
