import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { blockRow } from './domain'
import { expect, ipc, openPage, reopenPage, test, waitForBoot } from './helpers'

/**
 * A property chip's editors: its key renames the property, a select value picks from the
 * option list, and a ref value searches pages. Each is read back as the backend stores it, then
 * as the chip shows it after leaving the page and coming back.
 */

interface PropertyRow {
  value_text: string | null
  value_ref: string | null
}

function property(page: Page, blockId: string, key: string): Promise<PropertyRow | null> {
  return ipc<PropertyRow | null>(page, 'get_property', { blockId, key })
}

const MTG_1 = SEED_IDS.BLOCK_MTG_1

test.describe('property chip editors @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('the chip’s key renames the property, keeping its value', async ({ page }) => {
    await openPage(page, 'Meetings')
    await blockRow(page, MTG_1).getByRole('button', { name: 'Edit property Context' }).click()
    const input = page.getByRole('textbox', { name: 'Rename property', exact: true })
    await input.fill('setting')
    await input.press('Enter')

    await expect
      .poll(async () => (await property(page, MTG_1, 'setting'))?.value_text)
      .toBe('@office')
    expect(await property(page, MTG_1, 'context')).toBeNull()
    await reopenPage(page, 'Meetings')
    await expect(
      blockRow(page, MTG_1).getByTestId('property-chip').filter({ hasText: '@office' }),
    ).toHaveText('Setting:@office')
  })

  test('a click elsewhere saves the value being typed, and Escape drops it', async ({ page }) => {
    await openPage(page, 'Meetings')
    const input = page.getByRole('textbox', { name: 'Edit property', exact: true })
    const chip = (value: string) =>
      blockRow(page, MTG_1).getByRole('button', { name: `Context: ${value}`, exact: true })
    await chip('@office').click()
    await input.fill('@home')
    await page.getByRole('textbox', { name: 'Page title' }).click()
    await expect(input).toHaveCount(0)
    await expect
      .poll(async () => (await property(page, MTG_1, 'context'))?.value_text)
      .toBe('@home')

    await chip('@home').click()
    await input.fill('@dropped')
    await input.press('Escape')
    await expect(input).toHaveCount(0)
    await reopenPage(page, 'Meetings')
    await expect(chip('@home')).toBeVisible()
  })

  test('a select value picks from the option list', async ({ page }) => {
    await openPage(page, 'Meetings')
    await blockRow(page, MTG_1).getByRole('button', { name: 'Project: alpha', exact: true }).click()
    await page.getByTestId('select-options-dropdown').getByRole('option', { name: 'gamma' }).click()

    await expect
      .poll(async () => (await property(page, MTG_1, 'project'))?.value_text)
      .toBe('gamma')
    await reopenPage(page, 'Meetings')
    await expect(blockRow(page, MTG_1).getByTestId('property-chip')).toContainText(['gamma'])
  })

  test('a ref value is picked by searching the pages', async ({ page }) => {
    const gs5 = SEED_IDS.BLOCK_GS_5
    await ipc(page, 'set_property', { blockId: gs5, key: 'owner', value: { value_text: 'x' } })
    await ipc(page, 'create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'owner',
      valueType: 'ref',
      options: null,
    })
    await openPage(page, 'Getting Started')
    await blockRow(page, gs5).getByRole('button', { name: 'Owner: x', exact: true }).click()
    await page.getByTestId('ref-search-input').fill('Projects')
    await page.getByTestId('ref-picker').getByRole('button', { name: 'Projects' }).click()

    await expect
      .poll(async () => (await property(page, gs5, 'owner'))?.value_ref)
      .toBe(SEED_IDS.PAGE_PROJECTS)
    await reopenPage(page, 'Getting Started')
    await expect(blockRow(page, gs5).getByTestId('property-chip')).toContainText(['Projects'])
  })
})
