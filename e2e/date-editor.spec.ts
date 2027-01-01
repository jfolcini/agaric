import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expectBeside, pageRow } from './domain'
import {
  atRest,
  activeDialog,
  activeMenu,
  activePopover,
  activeSheet,
  centerOf,
  chooseSelectOption,
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  openFiltersSheet,
  openPage,
  openPageMobile,
  pickFilterRow,
  reopenPage,
  runPaletteCommand,
  seedLinksTo,
  seedSearchBlocks,
  test,
  typeSlashCommand,
  ungroupAgenda,
  waitForBoot,
  withTouch,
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

async function taskRow(page: Page): Promise<Shown> {
  await ipc(page, 'set_due_date', { blockId: SEED_IDS.BLOCK_OVERDUE_1, date: '2026-03-10' })
  const openAgenda = async (): Promise<void> => {
    await navigateToView(page, 'Journal')
    await page.getByRole('tab', { name: 'Agenda view' }).click()
  }
  await openAgenda()
  await ungroupAgenda(page)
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
}

/** Each seeds what it dates, and shows it. */
const SURFACES: Record<string, (page: Page) => Promise<Shown>> = {
  'a task row': taskRow,
  'a block': async (page) => {
    const id = await seedBlock(page, '2026-03-10')
    await openPage(page, PAGE)
    return {
      date: page
        .locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
        .locator('.due-date-chip'),
      editor: activePopover(page),
      leaveAndReturn: () => reopenPage(page, PAGE),
    }
  },
  'a property': async (page) => {
    // Its drawer slides in three times.
    await page.emulateMedia({ reducedMotion: 'reduce' })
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
      date: activeSheet(page).getByRole('button', { name: /^Bought value$/i }),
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

test('the calendar follows a typed date, and nothing moves while it is typed @editor @journal', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  const { editor } = await taskRow(page)
  const date = page
    .getByTestId('agenda-results-item')
    .filter({ hasText: 'Design new dashboard' })
    .locator('.due-date-chip')
  await date.click()
  const field = editor.getByRole('textbox', { name: 'Type a date' })
  await expect(field).toBeFocused()
  await atRest(editor)
  const places = () =>
    Promise.all(
      [field, editor.getByRole('button', { name: 'Tomorrow' }), editor.getByRole('grid')].map(
        async (part) => (await part.boundingBox())?.y,
      ),
    )
  // Low in the window, the editor stands over its chip: any more height would move the field.
  const bottom = await editor.evaluate((el) => el.getBoundingClientRect().bottom)
  expect(bottom).toBeLessThanOrEqual((await date.boundingBox())?.y ?? 0)
  const before = await places()
  // May 2026 has six rows of days, March and December five.
  for (const [text, says, day] of [
    ['2026-12-24', 'Thu, Dec 24, 2026 · Enter', '2026-12-24'],
    ['2026-05-05', 'Tue, May 5, 2026 · Enter', '2026-05-05'],
    ['zz', 'Could not parse date', '2026-03-10'],
  ] as const) {
    await field.fill(text)
    await expect(editor.getByText(says)).toBeVisible()
    if (text !== 'zz')
      await expect(editor.locator('[data-selected]')).toHaveAttribute('data-day', day)
    expect(await places(), text).toEqual(before)
  }
})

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

/** The field of the open date editor. */
const typeADate = (page: Page): Locator => page.getByRole('textbox', { name: 'Type a date' })

test('Search’s date filter reads a typed word @search @journal', async ({ page }) => {
  await navigateToView(page, 'Search')
  const menu = await pickFilterRow(page, 'Due date')
  await chooseSelectOption(page, 'Date filter shape', 'Comparison')
  const date = menu.getByRole('button', { name: 'Date', exact: true })
  const add = menu.getByRole('button', { name: 'Add', exact: true })

  await date.click()
  // A date that cannot be read says so, Enter adds nothing, and Escape closes the editor alone.
  await typeADate(page).fill('soonish')
  await page.keyboard.press('Enter')
  await expect(typeADate(page)).toHaveAccessibleDescription('Could not parse date')
  await page.keyboard.press('Escape')
  await expect(typeADate(page)).toHaveCount(0)
  await expect(date).toBeFocused()
  await expect(add).toBeDisabled()

  await page.keyboard.press('Enter')
  await typeADate(page).fill('tom')
  await page.keyboard.press('Enter')
  await expect(typeADate(page)).toHaveCount(0)
  await expect(date).toBeFocused()
  await expect(date).toHaveText('Mar 12')
  await add.click()
  await expect(page.getByTestId('filter-chip-bar')).toContainText('due:=2026-03-12')
})

test('a Created filter keeps one end of the range empty @pages @search', async ({ page }) => {
  await seedLinksTo(page, SEED_IDS.PAGE_GETTING_STARTED, 5)
  await openPage(page, 'Getting Started')
  const refs = page.getByTestId('linked-references')
  const menu = await pickFilterRow(page, 'Created date', refs)
  const after = menu.getByRole('button', { name: 'Created after' })
  const before = menu.getByRole('button', { name: 'Created before' })
  for (const [end, word] of [
    [after, '2026-03-01'],
    [before, '3d'],
  ] as const) {
    await end.click()
    await typeADate(page).fill(word)
    await page.keyboard.press('Enter')
  }
  await expect(before).toHaveText('Mar 14')
  await after.click()
  await page.getByTestId('date-editor').getByRole('button', { name: 'Clear' }).click()
  await expect(after).toHaveText('Pick a date…')
  await menu.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(refs.locator('[data-slot="filter-pill"]')).toHaveText(/before (2026-03-14|Mar 14)/)
})

test('Pages’ toolbar dates the selected pages with a typed word @pages', async ({ page }) => {
  await navigateToView(page, 'Pages')
  await pageRow(page, PAGE).getByRole('checkbox', { name: 'Select page' }).click()
  await page.getByTestId('page-batch-set-property-btn').click()
  await chooseSelectOption(page, 'Choose a property…', 'Due date')
  const date = page.getByTestId('page-batch-property-date')
  await date.click()
  await expect(typeADate(page)).toBeFocused()
  // Escape closes the editor and leaves the selection.
  await page.keyboard.press('Escape')
  await expect(typeADate(page)).toHaveCount(0)
  await expect(date).toBeFocused()
  await page.keyboard.press('Enter')
  await typeADate(page).fill('eow')
  await page.keyboard.press('Enter')
  await expect(date).toHaveText('Mar 15')
  await page.getByTestId('page-batch-property-confirm').click()
  await expect
    .poll(async () => {
      const block = await ipc<{ due_date: string | null }>(page, 'get_block', {
        blockId: SEED_IDS.PAGE_QUICK_NOTES,
      })
      return block.due_date
    })
    .toBe('2026-03-15')
})

test('New meeting takes a typed word as its date @pages @editor @attachments', async ({ page }) => {
  await runPaletteCommand(page, 'New meeting')
  const dialog = activeDialog(page)
  const date = dialog.getByRole('button', { name: 'Date', exact: true })
  await expect(date).toHaveText('Mar 11')
  await date.click()
  await expect(typeADate(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(typeADate(page)).toHaveCount(0)
  await expect(date).toBeFocused()
  await page.keyboard.press('Enter')
  await typeADate(page).fill('fri')
  await page.keyboard.press('Enter')
  await expect(date).toHaveText('Mar 13')
})

test('the first date after a start takes the day typed at once after /due @editor', async ({
  page,
}) => {
  const id = await seedBlock(page)
  await openPage(page, PAGE)
  // The app loads the date editor once it is idle.
  await page.waitForLoadState('networkidle')
  await focusBlockById(page, id)
  await typeSlashCommand(page, 'due')
  await expect(page.getByTestId('suggestion-list')).toBeVisible()
  await page.keyboard.press('Enter')
  await page.keyboard.type('fri')
  await expect(activeDialog(page).getByText('Fri, Mar 13, 2026 · Enter')).toBeVisible()
  await page.keyboard.press('Enter')
  const stored = () =>
    ipc<{ content: string; due_date: string | null }>(page, 'get_block', { blockId: id })
  await expect.poll(async () => (await stored()).due_date).toBe('2026-03-13')
  expect((await stored()).content.trim()).toBe('Dated block')
})

test('a block’s date editor opens at its chip, and a second click on the chip closes it @editor', async ({
  page,
}) => {
  // Above the dated block, clear of the editor under its chip.
  await seedSearchBlocks(page, [
    { content: `[[${SEED_IDS.PAGE_MEETINGS}]]`, parentId: SEED_IDS.PAGE_QUICK_NOTES },
  ])
  const id = await seedBlock(page, '2026-03-10')
  await openPage(page, PAGE)
  const chip = page.locator(`[data-block-id="${id}"] .due-date-chip`)
  const editor = page.getByTestId('date-picker-popup')
  await chip.click()
  await expect(typeADate(page)).toBeFocused()
  await expectBeside(editor, await chip.boundingBox())

  await chip.click()
  await expect(editor).toHaveCount(0)

  // Opened while the block is written in, it gives the caret back, and Escape ends only itself.
  const text = await focusBlockById(page, id)
  await chip.click()
  await expect(typeADate(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)
  await expect(text).toBeFocused()

  await chip.click()
  await editor.getByRole('button', { name: 'Today', exact: true }).click()
  await expect(chip).toHaveText('Today')

  // It goes with its chip: here with the page.
  await chip.click()
  await expect(typeADate(page)).toBeFocused()
  await page.getByTestId('block-link-chip').filter({ hasText: 'Meetings' }).click()
  await expect(page.locator('[aria-label="Page title"]')).toHaveText('Meetings')
  await expect(editor).toHaveCount(0)
})

/** The rows that show a date, on each view that lists them, and what stands while they do. */
const DATED_ROWS: Record<string, (page: Page) => Promise<{ rows: Locator; view: Locator }>> = {
  'the agenda': async (page) => {
    await navigateToView(page, 'Agenda')
    return {
      rows: page.getByTestId('agenda-results-item'),
      view: page.getByTestId('agenda-view'),
    }
  },
  'a query': async (page) => {
    await seedSearchBlocks(page, [
      {
        content: '{{query type:property key:context value:house}}',
        parentId: SEED_IDS.PAGE_QUICK_NOTES,
      },
    ])
    await openPage(page, PAGE)
    return {
      rows: page.getByTestId('query-result-item'),
      view: page.locator('[aria-label="Page title"]').and(page.getByText(PAGE, { exact: true })),
    }
  },
  'a tag': async (page) => {
    await navigateToView(page, 'Tags')
    await page.getByTestId('tag-item-idea').click()
    const view = page.getByTestId('tagged-content')
    return { rows: view.getByRole('listitem'), view }
  },
}

for (const [list, open] of Object.entries(DATED_ROWS)) {
  test(`one date editor is open at a time in ${list}: a press on another row’s controls closes it @journal @search @pages`, async ({
    page,
  }) => {
    await seedSearchBlocks(
      page,
      ['Oil the hinges', 'Paint the door', 'Sand the frame'].map((content) => ({
        content: `${content} [[${SEED_IDS.PAGE_MEETINGS}]]`,
        todo: 'TODO' as const,
        priority: '2',
        due: '2026-03-10',
        tagIds: [SEED_IDS.TAG_IDEA],
        props: { context: 'house' },
      })),
    )
    const { rows, view } = await open(page)
    const editors = page.getByTestId('date-editor')
    const row = (text: string) => rows.filter({ hasText: text })
    const openDate = async (text: string) => {
      await row(text)
        .getByRole('button', { name: /Yesterday/ })
        .click()
      await expect(editors).toHaveCount(1)
    }

    await openDate('Paint the door')
    await openDate('Oil the hinges')
    for (const control of ['priority-badge', 'task-marker']) {
      const pressed = row('Sand the frame').getByTestId(control)
      const before = await pressed.getAttribute('aria-label')
      await pressed.click()
      await expect(editors).toHaveCount(0)
      await expect(pressed).not.toHaveAttribute('aria-label', String(before))
      await openDate('Paint the door')
    }
    await page.keyboard.press('Escape')
    await expect(editors).toHaveCount(0)
    await expect(view).toBeVisible()
  })
}

test.describe('on a phone @mobile @search @pages', () => {
  const { viewport, hasTouch, isMobile, deviceScaleFactor, userAgent } = devices['Pixel 7']
  test.use({ viewport, hasTouch, isMobile, deviceScaleFactor, userAgent })

  test('a task’s date opens with the whole month to tap, and no keyboard over it', async ({
    page,
  }) => {
    const id = await seedBlock(page, '2026-03-10')
    await openPageMobile(page, PAGE)
    const date = page.locator(`[data-block-id="${id}"] .due-date-chip`)
    await date.tap()
    const sheet = activeSheet(page)
    await expect(typeADate(page)).toBeVisible()
    await expect(sheet).toBeFocused()
    await sheet.locator('[role="gridcell"][data-day="2026-03-31"]').getByRole('button').tap()
    await expect(date).toHaveText('Mar 31')
  })

  const openBlockMenu = async (page: Page, id: string) => {
    const menu = page.getByRole('menu', { name: 'Block actions' })
    const row = page.getByTestId('sortable-block').and(page.locator(`[data-block-id="${id}"]`))
    const { x, y } = await centerOf(row.getByTestId('block-static'), 'the block')
    await withTouch(page, async (touch) => {
      await touch.start(x, y)
      await page.clock.runFor(1000)
      await touch.end()
    })
    return menu
  }

  // TalkBack stops reading when the focus goes back to the page (#8316).
  test('a date set from a block’s menu is announced once the menu is gone', async ({ page }) => {
    const id = await seedBlock(page, '2026-03-10')
    await openPageMobile(page, PAGE)
    const menu = await openBlockMenu(page, id)
    await menu.getByRole('menuitem', { name: 'Due date' }).tap()
    const said = page.evaluate(
      () =>
        new Promise((resolve) => {
          new MutationObserver(() => {
            const text = document.getElementById('sr-announcer')?.textContent
            if (!text?.startsWith('Due date set')) return
            resolve({ text, sheets: document.querySelectorAll('[role="dialog"]').length })
          }).observe(document, { subtree: true, childList: true })
        }),
    )
    await menu.getByRole('menuitem', { name: 'Tomorrow' }).tap()
    expect(await said).toEqual({ text: 'Due date set to Thursday, March 12, 2026', sheets: 0 })
  })

  test('nor does Pick a date… in a block’s menu bring the keyboard up', async ({ page }) => {
    const id = await seedBlock(page, '2026-03-10')
    await openPageMobile(page, PAGE)
    const menu = await openBlockMenu(page, id)
    await menu.getByRole('menuitem', { name: 'Due date' }).tap()
    await menu.getByRole('menuitem', { name: 'Pick a date…' }).tap()
    await expect(menu).toHaveCount(0)
    await expect(typeADate(page)).toBeVisible()
    await expect(activeSheet(page)).toBeFocused()
  })

  test('a double tap on a row’s date keeps it', async ({ page }) => {
    const id = await seedBlock(page, '2026-03-10')
    await openPageMobile(page, PAGE)
    const day = activeSheet(page).getByRole('gridcell').nth(17).getByRole('button')
    const chip = page.locator(`[data-block-id="${id}"] .due-date-chip`)
    // The editor's code loads on the first opening.
    await chip.tap()
    await expect(day).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('date-editor')).toHaveCount(0)

    // With the clock stopped the second tap is quick however slow the machine.
    await page.clock.pauseAt(new Date('2026-03-11T13:00:00'))
    await chip.tap()
    await expect(day).toBeInViewport({ ratio: 1 })
    const at = await centerOf(day, 'a day')
    await page.touchscreen.tap(at.x, at.y)
    const due = async () =>
      (await ipc<{ due_date: string }>(page, 'get_block', { blockId: id })).due_date
    await expect(page.getByTestId('date-editor')).toBeVisible()
    expect(await due()).toBe('2026-03-10')

    await page.clock.runFor(1000)
    await activeSheet(page).locator('[data-day="2026-03-31"]').getByRole('button').tap()
    await expect.poll(due).toBe('2026-03-31')
  })

  test('nor does a date in a query’s table bring the keyboard up', async ({ page }) => {
    await seedBlock(page, '2026-03-10')
    await seedSearchBlocks(page, [
      {
        content: '{{query type:property key:due_date table:true}}',
        parentId: SEED_IDS.PAGE_QUICK_NOTES,
      },
    ])
    await openPageMobile(page, PAGE)
    const row = page.getByTestId('query-result').getByRole('row').filter({ hasText: 'Dated block' })
    await row.getByRole('button', { name: /^Edit Due/ }).tap()
    await expect(typeADate(page)).toBeVisible()
    await expect(activeSheet(page)).toBeFocused()
  })

  const IN_SHEETS: Record<string, (page: Page) => Promise<void>> = {
    'New meeting': async (page) => {
      await openPageMobile(page, PAGE)
      await runPaletteCommand(page, 'New meeting')
      // Its first field has the keyboard up.
      await expect(activeSheet(page).getByRole('textbox', { name: 'Title' })).toBeFocused()
    },
    'a filter of Search': async (page) => {
      await navigateToView(page, 'Search')
      await pickFilterRow(page, 'Due date', await openFiltersSheet(page))
      await chooseSelectOption(page, 'Date filter shape', 'Comparison')
    },
    'a filter of a page’s references': async (page) => {
      await seedLinksTo(page, SEED_IDS.PAGE_GETTING_STARTED, 5)
      await openPageMobile(page, 'Getting Started')
      await pickFilterRow(page, 'Created date', page.getByTestId('linked-references'))
    },
  }
  const FIELD = /^(Date|Created after)$/
  for (const [form, open] of Object.entries(IN_SHEETS)) {
    test(`the date of ${form} opens at the foot of the screen with the whole month to tap, and no keyboard over it`, async ({
      page,
    }) => {
      await open(page)
      const date = activeSheet(page).getByRole('button', { name: FIELD })
      await date.tap()
      const sheet = page.getByRole('dialog', { name: FIELD })
      await expect(typeADate(page)).toBeVisible()
      await expect(sheet).toBeFocused()
      await atRest(sheet)
      const box = await sheet.boundingBox()
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBe(page.viewportSize()?.height)
      for (const day of await sheet.getByRole('gridcell').all())
        await expect(day).toBeInViewport({ ratio: 1 })

      await sheet.locator('[data-day="2026-04-04"]').getByRole('button').tap()
      await expect(sheet).toHaveCount(0)
      await expect(date).toHaveText('Apr 4')
    })
  }
})
