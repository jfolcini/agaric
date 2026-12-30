// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeDialog,
  expect,
  ipc,
  navigateToView,
  openPropertySheet,
  openSettingsTab,
  seedSearchBlocks,
  test,
  waitForBoot,
} from './helpers'

/**
 * Settings › Properties counts a key's values that don't fit it and
 * removes them, adds them to a select's options, converts each to a value
 * that fits, or moves them to another property where they fit. The seeded
 * Personal space declares `project` as a select of alpha, beta and gamma, held
 * by two meeting blocks as alpha and beta; editing the options to drop beta
 * leaves the second block's beta not fitting. Each effect is read back after
 * leaving the view and coming back.
 */

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
  await openProperties(page)
})

async function openProperties(page: Page): Promise<void> {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Properties')
}

function panel(page: Page) {
  return page.getByTestId('settings-panel-properties')
}

function unfitBadge(page: Page) {
  return panel(page).getByTestId('property-unfit-project')
}

/** Drop `beta` from `project`'s options in its property sheet. */
async function dropBeta(page: Page): Promise<void> {
  const editor = await openPropertySheet(page, 'project')
  await editor.getByRole('button', { name: 'Remove option beta', exact: true }).click()
  await editor.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(editor).toBeHidden()
  await expect(unfitBadge(page)).toHaveText("1 doesn't fit")
}

/** Open the dialog from the badge; it lists the meeting block's beta. */
async function openUnfit(page: Page) {
  await unfitBadge(page).click()
  const dialog = activeDialog(page)
  await expect(dialog.getByText("1 value doesn't fit.")).toBeVisible()
  const beta = dialog.getByRole('listitem').filter({ hasText: 'beta' })
  await expect(beta).toContainText('Meetings ›')
  await expect(beta).toContainText('Not one of the options')
  return dialog
}

/** Convert the meeting block's beta to alpha; the badge goes. */
async function convertBetaToAlpha(page: Page): Promise<void> {
  const dialog = await openUnfit(page)
  await dialog.getByRole('button', { name: 'Convert…', exact: true }).click()
  await expect(dialog.getByText('1 block', { exact: true })).toBeVisible()
  await dialog.getByRole('combobox', { name: 'Replacement for beta', exact: true }).click()
  await page.getByRole('option', { name: 'alpha', exact: true }).click()
  await dialog.getByRole('button', { name: 'Convert 1', exact: true }).click()
  await expect(activeDialog(page)).toHaveCount(0)
  await expect(unfitBadge(page)).toHaveCount(0)
}

async function comeBack(page: Page): Promise<void> {
  await navigateToView(page, 'Journal')
  await openProperties(page)
  await expect(panel(page).getByTestId('property-usage-project')).toBeVisible()
}

test.describe("Values that don't fit a property @settings @editor", () => {
  test("Remove takes them off, and the toast's Undo puts them back", async ({ page }) => {
    await dropBeta(page)
    const dialog = await openUnfit(page)
    await dialog.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(activeDialog(page)).toHaveCount(0)
    await expect(panel(page).getByTestId('property-usage-project')).toHaveText('1 use')
    await expect(unfitBadge(page)).toHaveCount(0)

    await page
      .locator('[data-sonner-toast][data-front="true"]')
      .getByRole('button', { name: 'Undo', exact: true })
      .click()
    await expect(unfitBadge(page)).toHaveText("1 doesn't fit")

    await comeBack(page)
    await expect(panel(page).getByTestId('property-usage-project')).toHaveText('2 uses')
    await expect(unfitBadge(page)).toHaveText("1 doesn't fit")
  })

  test("Convert replaces each with a value that fits, and the toast's Undo puts them back", async ({
    page,
  }) => {
    await dropBeta(page)
    await convertBetaToAlpha(page)
    await page
      .locator('[data-sonner-toast][data-front="true"]')
      .getByRole('button', { name: 'Undo', exact: true })
      .click()
    await expect(unfitBadge(page)).toHaveText("1 doesn't fit")
    await comeBack(page)
    await expect(unfitBadge(page)).toHaveText("1 doesn't fit")

    // Convert again, and read the conversion back after leaving the view.
    await convertBetaToAlpha(page)
    await comeBack(page)
    await expect(panel(page).getByTestId('property-usage-project')).toHaveText('2 uses')
    await expect(unfitBadge(page)).toHaveCount(0)
  })

  test('Move to… moves them to another property on the same blocks', async ({ page }) => {
    await dropBeta(page)
    const dialog = await openUnfit(page)
    await dialog.getByRole('button', { name: 'Move to…', exact: true }).click()
    await dialog.getByRole('combobox', { name: 'Property to move them to', exact: true }).click()
    await page.getByRole('option', { name: 'reviewer', exact: true }).click()
    await expect(dialog.getByText('1 value moves to reviewer.', { exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: 'Move 1', exact: true }).click()
    await expect(activeDialog(page)).toHaveCount(0)
    await expect(unfitBadge(page)).toHaveCount(0)

    await comeBack(page)
    await expect(unfitBadge(page)).toHaveCount(0)
    await expect(panel(page).getByTestId('property-usage-project')).toHaveText('1 use')
    await expect(panel(page).getByTestId('property-usage-reviewer')).toHaveText('1 use')
  })

  test("the review's five actions stay inside the dialog", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await dropBeta(page)
    const dialog = await openUnfit(page)
    await expect(dialog.locator('[data-slot="dialog-footer"]').getByRole('button')).toHaveCount(5)
    await expect
      .poll(() =>
        dialog.evaluate((box) => {
          const { left, right } = box.getBoundingClientRect()
          return [...box.querySelectorAll('[data-slot="dialog-footer"] button')]
            .filter(
              (b) =>
                b.getBoundingClientRect().left < left || b.getBoundingClientRect().right > right,
            )
            .map((b) => b.textContent)
        }),
      )
      .toEqual([])
  })

  test('Add to options makes them fit', async ({ page }) => {
    await dropBeta(page)
    const dialog = await openUnfit(page)
    await dialog.getByRole('button', { name: 'Add to options', exact: true }).click()
    await expect(activeDialog(page)).toHaveCount(0)
    await expect(unfitBadge(page)).toHaveCount(0)

    await comeBack(page)
    await expect(unfitBadge(page)).toHaveCount(0)
    await expect(
      (await openPropertySheet(page, 'project')).getByRole('button', {
        name: 'Remove option beta',
        exact: true,
      }),
    ).toBeVisible()
  })
})

test.describe("Days that don't fit a datetime property @settings @editor", () => {
  // Berlin is UTC+1 in November, so 09:30 there is 08:30Z.
  test.use({ timezoneId: 'Europe/Berlin' })

  test('Set all to this time gives every day that time; Cancel and Back write nothing', async ({
    page,
  }) => {
    await ipc(page, 'create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'launch',
      valueType: 'date',
      options: null,
      multiple: null,
    })
    const ids = await seedSearchBlocks(page, [
      { content: 'Launch one', parentId: SEED_IDS.PAGE_MEETINGS },
      { content: 'Launch two', parentId: SEED_IDS.PAGE_MEETINGS },
    ])
    const days = ['2026-11-14', '2026-11-20']
    for (const [i, blockId] of ids.entries()) {
      await ipc(page, 'set_property', {
        blockId,
        key: 'launch',
        value: { value_date: days[i] },
      })
    }
    // A day under a datetime key is kept as text, a datetime as a date.
    const stored = () =>
      Promise.all(
        ids.map(async (blockId) => {
          const row = await ipc<{ value_text: string | null; value_date: string | null } | null>(
            page,
            'get_property',
            { blockId, key: 'launch' },
          )
          return row?.value_date ?? row?.value_text
        }),
      )
    await navigateToView(page, 'Journal')
    await openProperties(page)

    const sheet = await openPropertySheet(page, 'launch')
    await sheet.getByRole('button', { name: 'Change type…' }).click()
    const dialog = activeDialog(page)
    await dialog.getByRole('combobox', { name: 'New type' }).click()
    await page.getByRole('option', { name: 'date and time', exact: true }).click()
    await expect(dialog.getByRole('tab', { name: "Don't fit (2)", selected: true })).toBeVisible()
    await dialog.getByRole('button', { name: 'Change type', exact: true }).click()
    await expect(activeDialog(page)).toHaveCount(0)

    const badge = panel(page).getByTestId('property-unfit-launch')
    await badge.click()
    const review = dialog.getByText("2 values don't fit.")
    await expect(review).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(activeDialog(page)).toHaveCount(0)
    await expect(badge).toHaveText("2 don't fit")

    await badge.click()
    await dialog.getByRole('button', { name: 'Convert…', exact: true }).click()
    await dialog.getByRole('button', { name: 'Back', exact: true }).click()
    await expect(review).toBeVisible()
    await dialog.getByRole('button', { name: 'Move to…', exact: true }).click()
    await dialog.getByRole('button', { name: 'Back', exact: true }).click()
    await expect(review).toBeVisible()
    expect(await stored()).toEqual(days)

    await dialog.getByRole('button', { name: 'Convert…', exact: true }).click()
    await dialog.getByLabel('Time for every day', { exact: true }).fill('09:30')
    await dialog.getByRole('button', { name: 'Set all 2 to this time', exact: true }).click()
    await dialog.getByRole('button', { name: 'Convert 2', exact: true }).click()
    await expect(activeDialog(page)).toHaveCount(0)
    await expect.poll(stored).toEqual(['2026-11-14T08:30Z', '2026-11-20T08:30Z'])

    await navigateToView(page, 'Journal')
    await openProperties(page)
    await expect(panel(page).getByTestId('property-usage-launch')).toHaveText('2 uses')
    await expect(badge).toHaveCount(0)
  })
})
