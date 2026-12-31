// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeMenu,
  activePopover,
  activeSheet,
  chooseSelectOption,
  expect,
  ipc,
  navigateToView,
  openPage,
  openPageProperties,
  openSettingsTab,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * #5736, mock lane: a boolean property is a checkbox in the block drawer and a
 * Yes/No chip on the block; a ref property's chip shows its page's current
 * title and opens that page. Every row these read is one the mock stores and
 * the resolve cache it fills, so each failure shows here.
 *
 * Seed (`src/lib/tauri-mock/seed.ts`, `SEED_IDS`): GS_1 is the first block of
 * Getting Started and carries no properties.
 */

const GS_1 = SEED_IDS.BLOCK_GS_1

function blockRow(page: Page, blockId: string): Locator {
  return page.locator(`[data-testid="sortable-block"][data-block-id="${blockId}"]`)
}

/** Define `key` in Settings → Properties. */
async function defineInSettings(page: Page, key: string, type: string): Promise<void> {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Properties')
  const settings = page.getByTestId('settings-panel-properties')
  await settings.getByRole('textbox', { name: 'Property key' }).fill(key)
  await chooseSelectOption(page, 'Type', type)
  await settings.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(settings.getByRole('listitem').filter({ hasText: key })).toContainText(type)
}

/**
 * Navigate away, then back to `title` from the Pages list. Not `reopenPage`:
 * its text match also hits the recently-visited bar's chip once a page was left.
 */
async function reopenFromPages(page: Page, title: string): Promise<void> {
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Tags', exact: true })
    .click()
  await expect(page.getByTestId('header-label')).toContainText('Tags')
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Pages', exact: true })
    .click()
  // The row's title span.
  await page.locator(`span[data-page-title="${title}"]`).click()
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
}

async function openBlockDrawer(page: Page, blockId: string): Promise<Locator> {
  await blockRow(page, blockId).click({ button: 'right' })
  await activeMenu(page)
    .getByRole('menuitem', { name: /^Properties/ })
    .click()
  const sheet = activeSheet(page)
  await expect(sheet.getByText('Block properties')).toBeVisible()
  return sheet
}

async function addFromDefinition(page: Page, sheet: Locator, name: string): Promise<void> {
  await sheet.getByRole('button', { name: 'Add property', exact: true }).click()
  await activePopover(page).getByRole('button', { name, exact: true }).click()
}

async function renameOpenPage(page: Page, title: string): Promise<void> {
  const titleEl = page.locator('[aria-label="Page title"]')
  await titleEl.fill(title)
  await titleEl.press('Enter')
  await expect(page.locator('[data-sonner-toast]').getByText('Page renamed')).toBeVisible()
}

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test('a boolean toggled in the drawer is checked and reads Yes after navigating away and back @editor', async ({
  page,
}) => {
  await defineInSettings(page, 'billable', 'yes/no')
  await openPage(page, 'Getting Started')
  const sheet = await openBlockDrawer(page, GS_1)
  await addFromDefinition(page, sheet, 'Billable yes/no')
  const box = sheet.getByRole('checkbox', { name: 'Billable, yes or no' })
  await expect(box).not.toBeChecked()
  await box.click()
  await expect(box).toBeChecked()
  await sheet.getByRole('button', { name: 'Close', exact: true }).click()

  await reopenFromPages(page, 'Getting Started')
  await expect(blockRow(page, GS_1).getByTestId('property-chip')).toHaveText(['Billable:Yes'])
  const reopened = await openBlockDrawer(page, GS_1)
  await expect(reopened.getByRole('checkbox', { name: 'Billable, yes or no' })).toBeChecked()
})

test('a yes/no chip ticked and undone at once shows No again @editor', async ({ page }) => {
  await defineInSettings(page, 'billable', 'yes/no')
  await openPage(page, 'Getting Started')
  const sheet = await openBlockDrawer(page, GS_1)
  await addFromDefinition(page, sheet, 'Billable yes/no')
  await sheet.getByRole('button', { name: 'Close', exact: true }).click()
  // Its adding is a step before the tick once it has answered.
  await settleBackend(page)

  const chip = blockRow(page, GS_1).getByRole('checkbox', { name: /^Billable/ })
  await chip.click()
  await expect(chip).toBeChecked()
  await page.keyboard.press('Control+z')
  await expect(chip).not.toBeChecked()
  await reopenFromPages(page, 'Getting Started')
  await expect(blockRow(page, GS_1).getByTestId('property-chip')).toHaveText(['Billable:No'])
})

test('a ref chip shows its page renamed after navigating away and back, and opens it @editor', async ({
  page,
}) => {
  await defineInSettings(page, 'owner', 'page')
  await openPage(page, 'Getting Started')
  const sheet = await openBlockDrawer(page, GS_1)
  await addFromDefinition(page, sheet, 'Owner page')
  await sheet.getByRole('button', { name: 'Owner value', exact: true }).click()
  await activePopover(page).getByRole('button', { name: 'Quick Notes', exact: true }).click()
  await expect(sheet.getByRole('button', { name: 'Owner value', exact: true })).toHaveText(
    'Quick Notes',
  )
  await sheet.getByRole('button', { name: 'Close', exact: true }).click()

  await openPage(page, 'Quick Notes')
  await renameOpenPage(page, 'Inbox')

  await reopenFromPages(page, 'Getting Started')
  const row = blockRow(page, GS_1)
  await expect(row.getByTestId('property-chip')).toHaveText(['Owner:Inbox'])
  await row.getByRole('button', { name: 'Open Inbox', exact: true }).click()
  await expect(page.locator('[aria-label="Page title"]')).toHaveText('Inbox')
})

// `todo_state` is a reserved property, written by `set_todo_state`, not the block's text edit.
test('a TODO set from the block menu is still a task after navigating away and back @editor', async ({
  page,
}) => {
  await openPage(page, 'Getting Started')
  await blockRow(page, GS_1).click({ button: 'right' })
  await activeMenu(page).getByRole('menuitem', { name: 'Set as TODO' }).click()
  const marker = blockRow(page, GS_1).getByTestId('task-marker')
  await expect(marker).toHaveAttribute('aria-label', 'To do')
  await expect
    .poll(
      async () =>
        (await ipc<{ todo_state: string | null }>(page, 'get_block', { blockId: GS_1 })).todo_state,
    )
    .toBe('TODO')

  await reopenFromPages(page, 'Getting Started')
  await expect(blockRow(page, GS_1).getByTestId('task-marker')).toHaveAttribute(
    'aria-label',
    'To do',
  )
})

// The ref picker's trigger read the title from the resolve cache without subscribing to it, so a
// title that reached the cache after the row mounted never reached the label: the backend's
// answer comes after the table mounts. An agent's rename while the page is open is the same bug,
// and the smoke lane's MCP spec covers that path.
test('an open ref property shows its target’s title once it resolves (#6427) @editor @pages', async ({
  page,
}) => {
  const spaceId = SEED_IDS.SPACE_PERSONAL
  await ipc(page, 'create_property_def', {
    spaceId,
    key: 'mentor',
    valueType: 'ref',
    options: null,
  })
  const [target, holder] = await Promise.all(
    ['Mentor target', 'Mentor holder'].map((content) =>
      ipc<string>(page, 'create_page_in_space', { parentId: null, content, spaceId }),
    ),
  )
  await ipc(page, 'set_property', {
    blockId: holder,
    key: 'mentor',
    value: { value_ref: target },
  })
  await openPage(page, 'Mentor holder')
  await openPageProperties(page)
  const value = page.getByRole('button', { name: 'Mentor value', exact: true })
  await expect(value).toHaveText('Mentor target')
})
