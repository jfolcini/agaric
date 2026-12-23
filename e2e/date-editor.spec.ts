import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeDialog,
  activeMenu,
  activePopover,
  activeSheet,
  expect,
  ipc,
  navigateToView,
  openPage,
  reopenPage,
  seedSearchBlocks,
  test,
  waitForBoot,
} from './helpers'

/**
 * One date editor: a task row's date, a block's due date and a date property all
 * open the same field, quick picks and calendar, and what each of the three picks
 * is still there after leaving the view and coming back.
 *
 * The clock is pinned to Wednesday 2026-03-11, so the typed words are fixed days.
 */

const PINNED_NOW = new Date('2026-03-11T12:00:00')

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: PINNED_NOW })
  await waitForBoot(page)
})

interface Shown {
  /** The date as the surface shows it: a press opens the editor. */
  date: Locator
  /** The popover or dialog the editor opens in. */
  editor: Locator
  /** Leaves the view and comes back, so the date is read again. */
  leaveAndReturn: () => Promise<void>
}

const PAGE = 'Quick Notes'

async function seedBlock(page: Page, due?: string): Promise<string> {
  const [id] = await seedSearchBlocks(page, [
    { content: 'Dated block', parentId: SEED_IDS.PAGE_QUICK_NOTES, ...(due && { due }) },
  ])
  if (id === undefined) throw new Error('the seeded block has no id')
  return id
}

/** Each seeds what it dates, and shows it. */
const SURFACES: Record<string, (page: Page) => Promise<Shown>> = {
  'a task row': async (page) => {
    await ipc(page, 'set_due_date', { blockId: SEED_IDS.BLOCK_OVERDUE_1, date: '2026-03-10' })
    const openAgenda = async (): Promise<void> => {
      await navigateToView(page, 'Journal')
      await page.getByRole('tab', { name: 'Agenda view' }).click()
    }
    await openAgenda()
    return {
      date: page
        .getByTestId('agenda-results-item')
        .filter({ hasText: 'Submit report' })
        .locator('.due-date-chip'),
      editor: activePopover(page),
      leaveAndReturn: async () => {
        await navigateToView(page, 'Tags')
        await expect(page.getByTestId('header-label')).toContainText('Tags')
        await openAgenda()
      },
    }
  },
  'a block': async (page) => {
    const id = await seedBlock(page, '2026-03-10')
    await openPage(page, PAGE)
    return {
      date: page
        .locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
        .locator('.due-date-chip'),
      editor: activeDialog(page),
      leaveAndReturn: () => reopenPage(page, PAGE),
    }
  },
  'a property': async (page) => {
    const id = await seedBlock(page)
    await ipc(page, 'create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'bought',
      valueType: 'date',
      options: null,
      multiple: false,
    })
    await ipc(page, 'set_property', {
      blockId: id,
      key: 'bought',
      value: {
        value_text: null,
        value_num: null,
        value_date: '2026-03-10',
        value_ref: null,
        value_bool: null,
      },
    })
    const openDrawer = async (): Promise<void> => {
      await page
        .locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
        .click({ button: 'right' })
      await activeMenu(page).getByRole('menuitem', { name: 'Properties' }).click()
    }
    await openPage(page, PAGE)
    await openDrawer()
    return {
      date: activeSheet(page).getByRole('button', { name: /^bought value$/i }),
      editor: activePopover(page),
      leaveAndReturn: async () => {
        await page.keyboard.press('Escape')
        await expect(page.getByRole('dialog')).toHaveCount(0)
        await reopenPage(page, PAGE)
        await openDrawer()
      },
    }
  },
}

for (const [surface, open] of Object.entries(SURFACES)) {
  test(`${surface} takes a typed word, a quick pick and a calendar day @editor @journal`, async ({
    page,
  }) => {
    const { date, editor, leaveAndReturn } = await open(page)
    // A chip names a near day; a property gives its date.
    const tomorrow = surface === 'a property' ? 'Mar 12' : 'Tomorrow'

    await date.click()
    // The day it edits, in view beside the field and the quick picks.
    await expect(editor.locator('[role="gridcell"][data-selected]')).toHaveAttribute(
      'data-day',
      '2026-03-10',
    )
    await expect(editor.getByRole('button', { name: 'Next week' })).toBeVisible()
    await editor.getByRole('textbox', { name: 'Type a date' }).fill('eom')
    await page.keyboard.press('Enter')
    await expect(editor).toHaveCount(0)
    await expect(date).toHaveText('Mar 31')

    await date.click()
    await editor.locator('[role="gridcell"][data-day="2026-03-24"]').getByRole('button').click()
    await expect(editor).toHaveCount(0)
    await expect(date).toHaveText('Mar 24')
    await leaveAndReturn()
    await expect(date).toHaveText('Mar 24')

    await date.click()
    await editor.getByRole('button', { name: 'Tomorrow' }).click()
    await expect(editor).toHaveCount(0)
    await expect(date).toHaveText(tomorrow)
    await leaveAndReturn()
    await expect(date).toHaveText(tomorrow)
  })
}
