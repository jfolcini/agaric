import {
  activeAlertDialog,
  expect,
  ipc,
  navigateToView,
  openPage,
  seedSearchBlocks,
  test,
  waitForBoot,
} from './helpers'

/**
 * The Trash list hears its keys at the document, where Space toggles the
 * cursor row. On a button, Space presses the button instead.
 */
test.describe('Space presses the focused control in the Trash view @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    const ids = await seedSearchBlocks(page, [
      { content: 'Trashed one' },
      { content: 'Trashed two' },
    ])
    for (const blockId of ids) await ipc(page, 'delete_block', { blockId })
    await navigateToView(page, 'Trash')
    await expect(page.getByTestId('trash-item')).toHaveCount(2)
  })

  for (const [button, title] of [
    ['Restore all', 'Restore everything in the Trash?'],
    ['Empty Trash', 'Empty the Trash?'],
  ] as const) {
    test(`Space on ${button} opens its confirm and selects no row`, async ({ page }) => {
      await page.getByRole('button', { name: button, exact: true }).focus()
      await page.keyboard.press('Space')
      await expect(activeAlertDialog(page).getByText(title)).toBeVisible()
      // The open dialog hides the list from role queries; a CSS locator still sees it.
      await expect(page.locator('[data-testid="trash-item"][aria-selected="true"]')).toHaveCount(0)
    })
  }

  test('Space on a row’s Restore restores that item and selects no row', async ({ page }) => {
    const row = page.getByTestId('trash-item').filter({ hasText: 'Trashed two' })
    await row.getByRole('button', { name: 'Restore Trashed two', exact: true }).focus()
    await page.keyboard.press('Space')
    await expect(page.getByTestId('trash-item')).toHaveCount(1)
    await expect(page.getByTestId('trash-item').filter({ hasText: 'Trashed two' })).toHaveCount(0)
    await expect(page.locator('[data-testid="trash-item"][aria-selected="true"]')).toHaveCount(0)
  })

  test('Space on the list selects the cursor row, and Escape clears it', async ({ page }) => {
    const grid = page.getByRole('grid', { name: 'Trash items' })
    const row = (index: number) => grid.locator(`[data-testid="trash-item"][data-index="${index}"]`)
    await grid.focus()
    // The first shows the cursor on the first row.
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Space')
    await expect(row(1)).toHaveAttribute('aria-selected', 'true')
    await expect(row(0)).toHaveAttribute('aria-selected', 'false')

    await page.keyboard.press('Escape')
    await expect(row(1)).toHaveAttribute('aria-selected', 'false')
  })
})

/**
 * The batch toolbar's chords (`useTrashListShortcuts`): Shift+R restores the
 * selection, Shift+Delete asks before purging it. The seeded blocks live on Projects.
 */
const TRASH_EMPTY = 'Nothing in trash. Deleted items will appear here.'

test.describe('Trash batch chords @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    const ids = await seedSearchBlocks(page, [
      { content: 'Trashed one' },
      { content: 'Trashed two' },
    ])
    for (const blockId of ids) await ipc(page, 'delete_block', { blockId })
    await navigateToView(page, 'Trash')
    await expect(page.getByTestId('trash-item')).toHaveCount(2)
    const grid = page.getByRole('grid', { name: 'Trash items' })
    await grid.focus()
    await page.keyboard.press('Space')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Space')
    await expect(page.getByText('2 selected')).toBeVisible()
  })

  test('Shift+R restores the selected rows to their page', async ({ page }) => {
    await page.keyboard.press('Shift+R')
    await expect(page.getByTestId('trash-item')).toHaveCount(0)

    await openPage(page, 'Projects')
    await expect(page.getByText('Trashed one', { exact: true })).toBeVisible()
    await expect(page.getByText('Trashed two', { exact: true })).toBeVisible()
    await navigateToView(page, 'Trash')
    await expect(page.getByText(TRASH_EMPTY)).toBeVisible()
  })

  test('Shift+Delete asks, then purges the selected rows for good', async ({ page }) => {
    await page.keyboard.press('Shift+Delete')
    const dialog = activeAlertDialog(page)
    await expect(dialog.getByText('Delete 2 items for good?')).toBeVisible()
    await dialog.getByRole('button', { name: 'Delete for good', exact: true }).click()
    await expect(page.getByTestId('trash-item')).toHaveCount(0)

    await openPage(page, 'Projects')
    await expect(page.getByTestId('sortable-block').first()).toBeVisible()
    await expect(page.getByText('Trashed one', { exact: true })).toHaveCount(0)
    await navigateToView(page, 'Trash')
    await expect(page.getByText(TRASH_EMPTY)).toBeVisible()
  })
})
