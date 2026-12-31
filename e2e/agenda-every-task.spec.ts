// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activePopover,
  dragBlock,
  expect,
  ipc,
  navigateToView,
  pageTitle,
  pickFilterRow,
  seedSearchBlocks,
  test,
  waitForBoot,
} from './helpers'

/**
 * The Agenda, the day's Tasks, Week and Month list the open tasks by one rule: all of
 * them, each under one day. A row's keys and links do what they say.
 */

/** The day `offset` days from today, as `YYYY-MM-DD`. */
function dayIso(offset: number): string {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const agendaRow = (page: Page, text: string): Locator =>
  page.getByTestId('agenda-results-item').filter({ hasText: text })

const stateOf = async (page: Page, blockId: string) =>
  (await ipc<{ todo_state: string | null }>(page, 'get_block', { blockId })).todo_state

const datesOf = async (page: Page, blockId: string) => {
  const { due_date, scheduled_date } = await ipc<{
    due_date: string | null
    scheduled_date: string | null
  }>(page, 'get_block', { blockId })
  return { due_date, scheduled_date }
}

/** The heading each listed task stands under, by its text. */
async function headingOf(page: Page, text: string): Promise<string> {
  await expect(agendaRow(page, text)).toBeVisible()
  const lines = await page
    .locator('.agenda-results-list')
    .locator('[data-testid="agenda-group-header"], [data-testid="agenda-results-item"]')
    .evaluateAll((els) =>
      els
        .map((el) => ({
          top: el.getBoundingClientRect().top,
          heading: (el as HTMLElement).dataset['testid'] === 'agenda-group-header',
          text: el.textContent ?? '',
        }))
        .toSorted((a, b) => a.top - b.top),
    )
  const at = lines.findIndex((line) => !line.heading && line.text.includes(text))
  return lines.slice(0, at).findLast((line) => line.heading)?.text ?? ''
}

/** A task without a date, written on the page of the day `offset` days from today. */
async function taskOnDayPage(page: Page, offset: number, content: string): Promise<string> {
  const parentId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: dayIso(offset),
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  const [id] = (await seedSearchBlocks(page, [{ content, todo: 'TODO', parentId }])) as [string]
  return id
}

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test('an overdue task is listed and counted however many tasks are open @journal', async ({
  page,
}) => {
  test.slow()
  await seedSearchBlocks(page, [
    ...Array.from({ length: 210 }, (_, i) => ({ content: `errand ${i}`, todo: 'TODO', due: 3 })),
    { content: 'late and made last', todo: 'TODO', due: -2 },
  ])
  await navigateToView(page, 'Agenda')
  await expect(agendaRow(page, 'late and made last')).toBeVisible()
  // The seed has one late task of its own.
  await expect(page.getByTestId('agenda-group-header').first()).toHaveText('Overdue 2')
  await expect(page.getByTestId('agenda-partial-order-notice')).toHaveCount(0)
})

test('Copy code lies beside a long line of a task that is code, not over it @journal @editor', async ({
  page,
}) => {
  await taskOnDayPage(page, 1, `\`\`\`\n${'long '.repeat(80)}\n\`\`\``)
  await navigateToView(page, 'Agenda')
  const row = agendaRow(page, 'long long')
  await row.hover()
  const copy = await row.getByRole('button', { name: 'Copy code', exact: true }).boundingBox()
  const textEnd = await row.evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el.querySelector('pre code') as Node)
    return Math.max(...Array.from(range.getClientRects(), (rect) => rect.right))
  })
  expect(copy?.x).toBeGreaterThanOrEqual(textEnd)
})

test('a task on the page of a coming day is that day’s in every list, and has no date @journal', async ({
  page,
}) => {
  const id = await taskOnDayPage(page, 1, 'Pack the charger')
  await taskOnDayPage(page, -1, 'Left on yesterday’s page')
  await navigateToView(page, 'Agenda')
  expect(await headingOf(page, 'Pack the charger')).toContain('Tomorrow')
  expect(await headingOf(page, 'Left on yesterday’s page')).toContain('No date')

  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Monthly view' }).click()
  // The last day of a month can be the last of its grid.
  if (dayIso(1).endsWith('-01')) await page.getByRole('button', { name: 'Next month' }).click()
  const cell = page.locator(`[data-date="${dayIso(1)}"]`).first()
  // The seed's one for tomorrow, and this.
  await expect(cell).toHaveAccessibleName(/2 agenda items/)
  expect(await datesOf(page, id)).toEqual({ due_date: null, scheduled_date: null })
})

test('a task planned for today and due later is under Today, and a drag moves its plan @journal', async ({
  page,
}) => {
  const [id] = (await seedSearchBlocks(page, [
    { content: 'Draft the talk', todo: 'TODO', scheduled: 0, due: 5 },
  ])) as [string]
  await navigateToView(page, 'Agenda')
  expect(await headingOf(page, 'Draft the talk')).toContain('Today')
  await dragBlock(page, agendaRow(page, 'Draft the talk'), agendaRow(page, 'Design new dashboard'))
  await expect
    .poll(() => datesOf(page, id))
    .toEqual({ due_date: dayIso(5), scheduled_date: dayIso(1) })
  await expect.poll(() => headingOf(page, 'Draft the talk')).toContain('Tomorrow')
})

test(
  'the Agenda left open overnight has moved on in the morning @journal',
  { tag: '@mock-only' },
  async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-25T22:00:00'))
    await page.reload()
    await waitForBoot(page)
    await seedSearchBlocks(page, [
      { content: 'errand of the day', todo: 'TODO', due: '2026-11-25' },
    ])
    await navigateToView(page, 'Agenda')
    expect(await headingOf(page, 'errand of the day')).toContain('Today')
    await page.clock.setFixedTime(new Date('2026-11-26T08:00:00'))
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect.poll(() => headingOf(page, 'errand of the day')).toContain('Overdue')
  },
)

for (const [name, key] of [
  ['Ctrl+Enter', 'ControlOrMeta+Enter'],
  ['Ctrl+L', 'ControlOrMeta+l'],
] as const) {
  test(`${name} on a task gives the next state, and the cursor goes on when it leaves @journal`, async ({
    page,
  }) => {
    const [id] = (await seedSearchBlocks(
      page,
      ['errand a', 'errand b', 'errand c'].map((content) => ({
        content,
        todo: 'DOING',
        priority: '1',
        due: 0,
      })),
    )) as [string]
    await navigateToView(page, 'Agenda')
    await agendaRow(page, 'errand a').focus()
    await page.keyboard.press(key)
    await expect.poll(() => stateOf(page, id)).toBe('DONE')
    await expect(agendaRow(page, 'errand a')).toHaveCount(0)
    await expect(agendaRow(page, 'errand b')).toBeFocused()
  })
}

test('Ctrl+Enter steps a task of the day’s Tasks, from its row and from its checkbox @journal', async ({
  page,
}) => {
  const [id] = (await seedSearchBlocks(page, [{ content: 'errand a', todo: 'TODO', due: 0 }])) as [
    string,
  ]
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  const row = page.getByTestId('due-panel-item').filter({ hasText: 'errand a' })
  await row.focus()
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect.poll(() => stateOf(page, id)).toBe('DOING')
  await expect(row).toBeVisible()

  // In the calendar the row opened, the key is not the row's.
  await row.hover()
  await row.getByTestId('reschedule-btn').click()
  await expect(activePopover(page).getByRole('grid')).toBeVisible()
  await activePopover(page).getByRole('textbox').press('ControlOrMeta+l')
  await page.keyboard.press('Escape')
  await expect(activePopover(page)).toHaveCount(0)
  expect(await stateOf(page, id)).toBe('DOING')

  await row.getByTestId('task-marker').focus()
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect.poll(() => stateOf(page, id)).toBe('DONE')
})

test('a Completed date asks for finished tasks @journal', async ({ page }) => {
  await navigateToView(page, 'Agenda')
  const popover = await pickFilterRow(page, 'Completed date')
  await popover.getByRole('checkbox', { name: 'This week', exact: true }).check()
  await popover.getByRole('button', { name: 'Add', exact: true }).click()
  // Done today in the seed.
  await expect(agendaRow(page, 'Update dependencies')).toBeVisible()
  await expect(page.getByRole('list', { name: 'Applied filters' })).toContainText('State: DONE')
})

test('a page link in a task opens its page, with Ctrl in a tab behind @journal @pages', async ({
  page,
}) => {
  await seedSearchBlocks(page, [
    { content: `errand about [[${SEED_IDS.PAGE_QUICK_NOTES}]]`, todo: 'TODO', due: 0 },
  ])
  await navigateToView(page, 'Agenda')
  const link = agendaRow(page, 'errand about').getByTestId('block-link-chip')
  await link.click({ modifiers: ['ControlOrMeta'] })
  await expect(page.getByRole('tab', { name: /Quick Notes/ })).toBeVisible()
  await expect(link).toBeVisible()
  await link.click()
  await expect(pageTitle(page)).toHaveText('Quick Notes')
})

test('a task line left without words is not in the Agenda @journal', async ({ page }) => {
  await seedSearchBlocks(page, [
    { content: 'Buy bread', todo: 'TODO' },
    { content: '', todo: 'TODO' },
  ])
  await navigateToView(page, 'Agenda')
  await expect(agendaRow(page, 'Buy bread')).toBeVisible()
  await expect(agendaRow(page, '(empty)')).toHaveCount(0)
})

test('a row leaves out the date its heading says, except under Overdue @journal', async ({
  page,
}) => {
  await seedSearchBlocks(page, [
    { content: 'errand today', todo: 'TODO', due: 0 },
    { content: 'errand late', todo: 'TODO', due: -1 },
  ])
  await navigateToView(page, 'Agenda')
  await expect(agendaRow(page, 'errand today')).not.toContainText('Today')
  await expect(agendaRow(page, 'errand late')).toContainText('Yesterday')
})

for (const width of [412, 800, 1280]) {
  test(`the list starts at the title’s edge, and a long address stays in its row, at ${width} px @journal`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    // Without a hyphen, where any line may break.
    await seedSearchBlocks(page, [
      { content: `https://example.org/${'longaddress'.repeat(20)}`, todo: 'TODO', due: 5 },
    ])
    await navigateToView(page, 'Agenda')
    const row = agendaRow(page, 'longaddress')
    await expect(row).toBeVisible()
    const over = await row.evaluate((el) => {
      const title = el.querySelector('.agenda-results-text') as HTMLElement
      return title.scrollWidth - title.clientWidth
    })
    expect(over).toBeLessThanOrEqual(0)
    const left = async (el: Locator) => (await el.boundingBox())?.x
    expect(await left(page.locator('.agenda-results-list'))).toBe(
      await left(page.getByTestId('agenda-filter-builder')),
    )
  })
}
