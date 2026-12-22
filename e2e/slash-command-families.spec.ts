import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { blockRow, pickDate } from './domain'
import {
  activePopover,
  activeSheet,
  activeSuggestionList,
  expect,
  focusBlockById,
  ipc,
  openPage,
  reopenPage,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

/**
 * The slash menu's families: the parent rows and every preset under them. Each test picks
 * by the row's name and reads back what the backend stored, then the chip after a reopen.
 */

const GS_1 = SEED_IDS.BLOCK_GS_1
const GS_2 = SEED_IDS.BLOCK_GS_2

interface PropertyRow {
  value_text: string | null
  value_num: number | null
  value_date: string | null
}

function property(page: Page, blockId: string, key: string): Promise<PropertyRow | null> {
  return ipc<PropertyRow | null>(page, 'get_property', { blockId, key })
}

/** The row named `name` in the open slash menu, whose accessible name is `<name> — <what it does>`. */
function row(list: Locator, name: string): Locator {
  const escaped = name.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return list.getByRole('option', { name: new RegExp(`^${escaped} — `) })
}

/** In the block being edited, open the `/` menu on `query` and pick the row named `name`. */
async function pick(page: Page, query: string, name: string): Promise<void> {
  const list = await typeSlashCommand(page, query)
  await row(list, name).click()
}

function chips(page: Page, blockId: string): Locator {
  return blockRow(page, blockId).getByTestId('property-chip')
}

test.describe('slash parents without an action of their own @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  for (const { parent, preset, key, value, topRow } of [
    {
      parent: 'EFFORT',
      preset: 'EFFORT 15m',
      key: 'effort',
      value: '15m',
      topRow: { name: 'EFFORT 15m', value: '15m' },
    },
    {
      parent: 'REPEAT',
      preset: 'REPEAT WEEKLY',
      key: 'repeat',
      value: 'weekly',
      topRow: { name: 'REPEAT DAILY', value: 'daily' },
    },
  ]) {
    test(`/${key} opens its family, whose ${preset} row is written`, async ({ page }) => {
      await focusBlockById(page, GS_1)
      // Picked from the whole catalog, as the parent is listed there.
      const list = await typeSlashCommand(page, '')
      await row(list, parent).click()

      await expect(list).toBeVisible()
      await row(list, preset).click()
      await expect.poll(async () => (await property(page, GS_1, key))?.value_text).toBe(value)
    })

    test(`/${key} from the keyboard: Enter on ${parent} lists its rows, and Enter sets ${topRow.value}`, async ({
      page,
    }) => {
      await focusBlockById(page, GS_1)
      const list = await typeSlashCommand(page, '')
      await row(list, parent).hover()
      await page.keyboard.press('Enter')

      const top = list.getByRole('option').first()
      await expect(top).toHaveAccessibleName(new RegExp(`^${topRow.name} — `))
      await expect(top).toHaveAttribute('aria-selected', 'true')
      await page.keyboard.press('Enter')
      await expect
        .poll(async () => (await property(page, GS_1, key))?.value_text)
        .toBe(topRow.value)
    })

    test(`in page mode too, /${key} opens its family, whose ${preset} row is written`, async ({
      page,
    }) => {
      await page
        .getByRole('radiogroup', { name: 'Editing mode' })
        .getByRole('radio', { name: 'Page' })
        .click()
      const first = page.locator(`[data-page-block-id="${GS_1}"] .page-block-content`)
      await first.click()
      await page.keyboard.press('End')
      await page.keyboard.type(' /')
      const list = activeSuggestionList(page)
      await row(list, parent).click()

      await expect(list).toBeVisible()
      await row(list, preset).click()
      await expect.poll(async () => (await property(page, GS_1, key))?.value_text).toBe(value)
    })
  }
})

test.describe('slash property presets @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  for (const { family, key, presets } of [
    {
      family: 'effort',
      key: 'effort',
      presets: [
        ['EFFORT 15m', '15m'],
        ['EFFORT 30m', '30m'],
        ['EFFORT 2h', '2h'],
        ['EFFORT 4h', '4h'],
        ['EFFORT 1d', '1d'],
      ],
    },
    {
      family: 'location',
      key: 'location',
      presets: [
        ['LOCATION Home', 'Home'],
        ['LOCATION Remote', 'Remote'],
      ],
    },
  ] as const) {
    test(`each /${family} preset writes its value`, async ({ page }) => {
      await focusBlockById(page, GS_1)
      for (const [name, value] of presets) {
        await pick(page, family, name)
        await expect.poll(async () => (await property(page, GS_1, key))?.value_text).toBe(value)
      }
      const last = presets.at(-1)?.[1] ?? ''
      await reopenPage(page, 'Getting Started')
      await expect(chips(page, GS_1).filter({ hasText: last })).toHaveCount(1)
    })
  }

  for (const { name, key, label } of [
    { name: 'ASSIGNEE', key: 'assignee', label: 'Assignee' },
    { name: 'ASSIGNEE Custom...', key: 'assignee', label: 'Assignee' },
    { name: 'LOCATION', key: 'location', label: 'Location' },
    { name: 'LOCATION Custom...', key: 'location', label: 'Location' },
  ]) {
    test(`${name} opens the property drawer, where the ${key} typed is kept`, async ({ page }) => {
      await focusBlockById(page, GS_2)
      await pick(page, key, name)
      const sheet = activeSheet(page)
      await expect(sheet.getByText('Block properties')).toBeVisible()
      await sheet.getByRole('button', { name: 'Add property', exact: true }).click()
      await activePopover(page)
        .getByRole('button', { name: `${label} text`, exact: true })
        .click()
      const input = sheet.getByTestId(`property-value-input-${key}`)
      await input.fill('Basement')
      await input.press('Enter')
      await expect.poll(async () => (await property(page, GS_2, key))?.value_text).toBe('Basement')

      await sheet.getByRole('button', { name: 'Close', exact: true }).click()
      await reopenPage(page, 'Getting Started')
      await expect(chips(page, GS_2).filter({ hasText: 'Basement' })).toHaveCount(1)
    })
  }
})

test.describe('slash recurrence @editor @journal', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('each /repeat cadence writes its rule', async ({ page }) => {
    await focusBlockById(page, GS_1)
    for (const [name, rule] of [
      ['REPEAT WEEKLY', 'weekly'],
      ['REPEAT MONTHLY', 'monthly'],
      ['REPEAT YEARLY', 'yearly'],
      ['REPEAT DAILY (from completion)', '.+daily'],
      ['REPEAT DAILY (catch-up)', '++daily'],
    ] as const) {
      await pick(page, 'repeat', name)
      await expect.poll(async () => (await property(page, GS_1, 'repeat'))?.value_text).toBe(rule)
    }
    await reopenPage(page, 'Getting Started')
    await expect(blockRow(page, GS_1).locator('.repeat-indicator')).toBeVisible()
  })

  test('the /repeat limits and end date are written, and Limit remove clears both', async ({
    page,
  }) => {
    await focusBlockById(page, GS_1)
    for (const count of [5, 10, 20]) {
      await pick(page, 'repeat', `REPEAT LIMIT ${count}`)
      await expect
        .poll(async () => (await property(page, GS_1, 'repeat-count'))?.value_num)
        .toBe(count)
    }

    await pick(page, 'repeat', 'REPEAT UNTIL')
    const until = await page
      .getByTestId('date-picker-popup')
      .locator('[role="gridcell"][data-day]')
      .nth(20)
      .getAttribute('data-day')
    await pickDate(page, until ?? '')
    await expect
      .poll(async () => (await property(page, GS_1, 'repeat-until'))?.value_date)
      .toBe(until)

    // The closed picker gave the caret back.
    await expect(
      page.locator('[data-testid="block-editor"] [contenteditable="true"]'),
    ).toBeFocused()
    await pick(page, 'repeat', 'REPEAT LIMIT REMOVE')
    await expect.poll(() => property(page, GS_1, 'repeat-count')).toBeNull()
    await expect.poll(() => property(page, GS_1, 'repeat-until')).toBeNull()
  })
})
