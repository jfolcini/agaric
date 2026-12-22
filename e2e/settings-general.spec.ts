/**
 * Settings › General: the week start and the journal date format change what
 * the journal shows, and the journal template is picked there.
 *
 * Both preferences are localStorage-backed and read by the journal views, so
 * the mock-backed build shows the whole effect: the weekly view's first day
 * and the daily view's heading. The clock is pinned to a Wednesday so the
 * expected week is fixed.
 */

import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  chooseSelectOption,
  expect,
  ipc,
  navigateToView,
  openSettingsTab,
  test,
  waitForBoot,
} from './helpers'

// Wednesday. A Monday week holds Jun 15-21, a Sunday week Jun 14-20.
const NOW = new Date('2026-06-17T12:00:00')

function dayRegions(page: Page) {
  return page.getByRole('region', { name: /^Journal for / })
}

interface PageRow {
  id: string
  content: string | null
}

/** The Personal space's pages flagged `key = true`. */
async function flaggedPages(page: Page, key: string): Promise<PageRow[]> {
  const { items } = await ipc<{ items: PageRow[] }>(page, 'query_by_property', {
    request: {
      key,
      valueText: 'true',
      valueDate: null,
      operator: null,
      cursor: null,
      limit: 10,
      excludeParentId: null,
      contentNonEmpty: null,
      blockType: 'page',
      valueTextIn: null,
      valueDateRange: null,
      excludeTodoStates: null,
    },
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
  })
  return items.map(({ id, content }) => ({ id, content }))
}

async function openGeneral(page: Page): Promise<void> {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'General')
  await expect(page.getByTestId('settings-panel-general')).toBeVisible()
}

/** The line under the day's title, which says its date. */
const dateLine = (page: Page) => page.locator('[data-slot="feature-page-header-subtitle"]')

test.describe('Settings › General journal preferences @settings @journal', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.install({ time: NOW })
    await waitForBoot(page)
  })

  test('week start and date format reshape the weekly and daily views, and persist', async ({
    page,
  }) => {
    // Baseline: the default week starts on Monday.
    await page.getByRole('tab', { name: 'Weekly view' }).click()
    await expect(dayRegions(page)).toHaveCount(7)
    await expect(dayRegions(page).first()).toHaveAttribute('id', 'journal-2026-06-15')

    await openGeneral(page)
    await chooseSelectOption(page, 'Week starts on', 'Sunday')
    await chooseSelectOption(page, 'Journal date format', 'Month D, YYYY (e.g. June 17, 2026)')

    await navigateToView(page, 'Journal')
    await page.getByRole('tab', { name: 'Weekly view' }).click()
    const days = dayRegions(page)
    await expect(days).toHaveCount(7)
    await expect(days.first()).toHaveAccessibleName('Journal for June 14, 2026')
    await expect(days.last()).toHaveAccessibleName('Journal for June 20, 2026')

    await page.getByRole('tab', { name: 'Daily view' }).click()
    await expect(dateLine(page)).toHaveText('Today · June 17, 2026')

    // Back in Settings, both choices are still the selected values.
    await openGeneral(page)
    await expect(page.getByRole('combobox', { name: 'Week starts on' })).toHaveText('Sunday')
    await expect(page.getByRole('combobox', { name: 'Journal date format' })).toHaveText(
      'Month D, YYYY (e.g. June 17, 2026)',
    )
  })

  test('the journal template is picked in General, and the pick is kept', async ({ page }) => {
    const journalTemplateIds = async () =>
      (await flaggedPages(page, 'journal-template')).map((row) => row.id)
    expect(await journalTemplateIds()).toEqual([])

    await openGeneral(page)
    await chooseSelectOption(page, 'Journal template', 'Meeting Notes Template')
    await expect.poll(journalTemplateIds).toEqual([SEED_IDS.PAGE_TMPL_MEETING])

    await navigateToView(page, 'Journal')
    await openGeneral(page)
    await expect(page.getByRole('combobox', { name: 'Journal template' })).toHaveText(
      'Meeting Notes Template',
    )
    await page.getByRole('button', { name: 'Open', exact: true }).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Meeting Notes Template')
  })

  test('Monday after Sunday restores the week, and each date format titles the day', async ({
    page,
  }) => {
    await openGeneral(page)
    await chooseSelectOption(page, 'Week starts on', 'Sunday')
    await navigateToView(page, 'Journal')
    await page.getByRole('tab', { name: 'Weekly view' }).click()
    await expect(dayRegions(page).first()).toHaveAttribute('id', 'journal-2026-06-14')

    await openGeneral(page)
    await chooseSelectOption(page, 'Week starts on', 'Monday')
    await chooseSelectOption(page, 'Journal date format', 'YYYY-MM-DD (e.g. 2026-06-17)')
    await navigateToView(page, 'Journal')
    await page.getByRole('tab', { name: 'Weekly view' }).click()
    await expect(dayRegions(page)).toHaveCount(7)
    await expect(dayRegions(page).first()).toHaveAccessibleName('Journal for 2026-06-15')
    await expect(dayRegions(page).last()).toHaveAccessibleName('Journal for 2026-06-21')
    await page.getByRole('tab', { name: 'Daily view' }).click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Wednesday')
    await expect(dateLine(page)).toHaveText('Today · 2026-06-17')

    for (const { option, title } of [
      { option: 'Localized (e.g. Wed, Jun 17 2026)', title: 'June 17, 2026' },
      { option: 'Ddd, Mmm D (e.g. Wed, Jun 17)', title: 'Wed, Jun 17' },
    ]) {
      await openGeneral(page)
      await chooseSelectOption(page, 'Journal date format', option)
      await navigateToView(page, 'Journal')
      await page.getByRole('tab', { name: 'Daily view' }).click()
      await expect(dateLine(page)).toHaveText(`Today · ${title}`)
    }

    await openGeneral(page)
    await expect(page.getByRole('combobox', { name: 'Week starts on' })).toHaveText('Monday')
    await expect(page.getByRole('combobox', { name: 'Journal date format' })).toHaveText(
      'Ddd, Mmm D (e.g. Wed, Jun 17)',
    )
  })

  test('Journal template None unflags the template, so a new day starts empty', async ({
    page,
  }) => {
    await openGeneral(page)
    await chooseSelectOption(page, 'Journal template', 'Meeting Notes Template')
    await expect
      .poll(() => flaggedPages(page, 'journal-template'))
      .toEqual([{ id: SEED_IDS.PAGE_TMPL_MEETING, content: 'Meeting Notes Template' }])

    await chooseSelectOption(page, 'Journal template', 'None')
    await expect.poll(() => flaggedPages(page, 'journal-template')).toEqual([])
    await expect(page.getByRole('button', { name: 'Open', exact: true })).toHaveCount(0)

    await navigateToView(page, 'Journal')
    await page.getByRole('tab', { name: 'Daily view' }).click()
    await page.getByRole('button', { name: 'Next day' }).click()
    await page.getByRole('button', { name: 'Add your first block' }).click()
    const day = await ipc<PageRow | null>(page, 'get_journal_page_by_date', {
      date: '2026-06-18',
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    })
    expect(day).not.toBeNull()
    await expect
      .poll(async () => {
        const { blocks } = await ipc<{ blocks: PageRow[] }>(page, 'load_page_subtree', {
          rootBlockId: day?.id,
          scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
        })
        return blocks.filter((b) => b.id !== day?.id).map((b) => b.content)
      })
      .toEqual([''])

    await openGeneral(page)
    await expect(page.getByRole('combobox', { name: 'Journal template' })).toHaveText('None')
  })

  test('New journal template creates and opens a template that replaces the journal template', async ({
    page,
  }) => {
    await openGeneral(page)
    await chooseSelectOption(page, 'Journal template', 'Meeting Notes Template')
    await expect
      .poll(() => flaggedPages(page, 'journal-template'))
      .toEqual([{ id: SEED_IDS.PAGE_TMPL_MEETING, content: 'Meeting Notes Template' }])

    await page.getByRole('button', { name: 'New journal template' }).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Journal template')

    const journalTemplates = await flaggedPages(page, 'journal-template')
    expect(journalTemplates.map((p) => p.content)).toEqual(['Journal template'])
    const created = journalTemplates[0]?.id
    expect(created).not.toBe(SEED_IDS.PAGE_TMPL_MEETING)
    expect((await flaggedPages(page, 'template')).map((p) => p.id)).toContain(created)

    await openGeneral(page)
    await expect(page.getByRole('combobox', { name: 'Journal template' })).toHaveText(
      'Journal template',
    )
  })
})
