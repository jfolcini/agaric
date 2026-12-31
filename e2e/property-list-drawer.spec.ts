// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeMenu,
  activePopover,
  activeRoleDialog,
  activeSheet,
  expect,
  focusBlock,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  openSettingsTab,
  reopenPage,
  test,
  typeDate,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

/**
 * #6741, mock lane: a select defined in Settings › Properties to hold several
 * values is edited in the block drawer as its items, one chip each, and the
 * items it holds are the ones read back after leaving the page and coming back.
 * A block's lists survive Duplicate, which copies through the Document buffer's
 * `key:: a, "b, c"` line, and `/template`, which copies rows; a ref item stays
 * its block id.
 */

const GS_1 = SEED_IDS.BLOCK_GS_1

function blockRow(page: Page, blockId: string): Locator {
  return page.locator(`[data-testid="sortable-block"][data-block-id="${blockId}"]`)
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

/** Pick `option` in the list's add control, which goes back to its placeholder once added. */
async function addItem(page: Page, sheet: Locator, option: string): Promise<void> {
  await sheet.getByRole('combobox', { name: 'Add an item to Stages', exact: true }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
  await expect(sheet.getByRole('button', { name: `Remove ${option}`, exact: true })).toBeVisible()
}

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test.describe('A property that holds several values @editor', () => {
  test('two items added in the drawer are both there after reopening the page', async ({
    page,
  }) => {
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'Properties')
    const panel = page.locator('[data-testid="settings-panel-properties"]')
    await panel.getByRole('textbox', { name: 'Property key', exact: true }).fill('stages')
    await panel.getByRole('combobox', { name: 'Type', exact: true }).click()
    await page.getByRole('option', { name: 'choice', exact: true }).click()
    await panel
      .getByRole('textbox', { name: 'Options, comma-separated', exact: true })
      .fill('draft, review, final')
    await panel.getByRole('checkbox', { name: 'Holds several values', exact: true }).check()
    await panel.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(panel.locator('ul > li', { hasText: 'Stages' })).toContainText('several values')

    await openPage(page, 'Getting Started')
    let sheet = await openBlockDrawer(page, GS_1)
    await sheet.getByRole('button', { name: 'Add property', exact: true }).click()
    await activePopover(page)
      .getByRole('button', { name: /^Stages/ })
      .click()
    await addItem(page, sheet, 'draft')
    await addItem(page, sheet, 'review')
    await sheet.getByRole('button', { name: 'Close', exact: true }).click()

    await reopenPage(page, 'Getting Started')
    await expect(blockRow(page, GS_1).getByTestId('property-chip')).toHaveText([
      'Stages:draft, review',
    ])
    sheet = await openBlockDrawer(page, GS_1)
    const items = sheet.getByRole('group', { name: 'Stages value', exact: true })
    await expect(items.getByRole('button', { name: /^Remove / })).toHaveCount(2)
    await expect(items.getByRole('button', { name: 'Remove draft', exact: true })).toBeVisible()
    await expect(items.getByRole('button', { name: 'Remove review', exact: true })).toBeVisible()
  })
})

/** The items of the `visits` list of block `GS_1`, or `null` when it has none. */
async function visitsOf(page: Page): Promise<string[] | null> {
  const rows = await ipc<Array<{ key: string; value_list?: string[] | null }>>(
    page,
    'get_properties',
    { blockId: GS_1 },
  )
  return rows.find((row) => row.key === 'visits')?.value_list ?? null
}

/** Define `visits`, a list of dates with times, and pick a day for it in the drawer, with no time. */
async function pickVisit(page: Page): Promise<Locator> {
  await ipc(page, 'create_property_def', {
    spaceId: SEED_IDS.SPACE_PERSONAL,
    key: 'visits',
    valueType: 'datetime',
    options: null,
    multiple: true,
  })
  await openPage(page, 'Getting Started')
  const sheet = await openBlockDrawer(page, GS_1)
  await sheet.getByRole('button', { name: 'Add property', exact: true }).click()
  await activePopover(page)
    .getByRole('button', { name: /^Visits/ })
    .click()
  await typeDate(page, sheet.getByRole('button', { name: /Visits, date$/ }), '2030-01-10')
  return sheet
}

test.describe('A list of dates with times @editor', () => {
  for (const leave of [
    'the next field',
    'a press beside its calendar',
    'closing the drawer',
  ] as const) {
    test(`a day picked alone is kept by ${leave}`, async ({ page }) => {
      const sheet = await pickVisit(page)
      const visits = async () => (await visitsOf(page)) ?? []
      const time = sheet.getByLabel(/Visits, time$/)
      expect(await visits()).toEqual([])
      if (leave === 'the next field') {
        await time.focus()
        await page.keyboard.press('Tab')
        await expect.poll(visits).toHaveLength(1)
      } else if (leave === 'a press beside its calendar') {
        await sheet.getByRole('button', { name: /Visits, date$/ }).click()
        await expect(activePopover(page)).toBeVisible()
        expect(await visits()).toEqual([])
        await sheet.getByText('Block properties').click()
        await expect.poll(visits).toHaveLength(1)
      }
      await sheet.getByRole('button', { name: 'Close', exact: true }).click()
      await expect.poll(visits).toHaveLength(1)

      await reopenPage(page, 'Getting Started')
      await expect(blockRow(page, GS_1).getByTestId('property-chip')).toContainText('2030')
    })
  }

  test('the list deleted while the calendar is open stays deleted', async ({ page }) => {
    const sheet = await pickVisit(page)
    const time = sheet.getByLabel(/Visits, time$/)
    const date = sheet.getByRole('button', { name: /Visits, date$/ })
    // Two days, so that a third wraps to a new line in any font and moves the row's button.
    await time.fill('09:30')
    await time.press('Tab')
    await expect.poll(() => visitsOf(page)).toHaveLength(1)
    await typeDate(page, date, '2030-01-11')
    await time.fill('09:30')
    await time.press('Tab')
    await expect.poll(() => visitsOf(page)).toHaveLength(2)

    await typeDate(page, date, '2030-01-12')
    await date.click()
    await expect(activePopover(page)).toBeVisible()
    // Held as long as a person holds it, for the day's write to come back meanwhile.
    await sheet
      .getByRole('button', { name: 'Delete property Visits', exact: true })
      .click({ delay: 200 })
    await expect(date).toHaveCount(0)
    await sheet.getByRole('button', { name: 'Close', exact: true }).click()
    await reopenPage(page, 'Getting Started')
    expect(await visitsOf(page)).toBeNull()
  })
})

/** As long as a person holds the button: a write the press makes comes back meanwhile. */
const HELD = { delay: 200 }

async function openPageProperties(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Page actions', exact: true }).click()
  await activeMenu(page)
    .getByRole('menuitem', { name: /^Properties/ })
    .click()
  return activeRoleDialog(page)
}

/**
 * Open the properties of `on` (Getting Started's first block, or the page), which hold a `zone`,
 * with an item typed in the new list `authors`: once stored, its row sorts before `zone`'s.
 */
async function typeFirstItem(page: Page, on: 'block' | 'page'): Promise<Locator> {
  const holder = on === 'block' ? GS_1 : SEED_IDS.PAGE_GETTING_STARTED
  for (const [key, multiple] of [
    ['authors', true],
    ['zone', false],
  ]) {
    await ipc(page, 'create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key,
      valueType: 'text',
      options: null,
      multiple,
    })
  }
  await ipc(page, 'set_property', { blockId: holder, key: 'zone', value: { value_text: 'north' } })
  await openPage(page, 'Getting Started')
  const surface =
    on === 'block' ? await openBlockDrawer(page, GS_1) : await openPageProperties(page)
  await surface.getByRole('button', { name: 'Add property', exact: true }).click()
  await activePopover(page)
    .getByRole('button', { name: /^Authors/ })
    .click()
  await surface.getByLabel('Add an item to Authors', { exact: true }).fill('Ana')
  return surface
}

/** The keys `blockId` holds of those these tests write. */
async function heldKeys(page: Page, blockId: string): Promise<string[]> {
  const rows = await ipc<Array<{ key: string }>>(page, 'get_properties', { blockId })
  return rows.map((row) => row.key).filter((key) => key === 'authors' || key === 'zone')
}

const deleteOf = (surface: Locator, name: string) =>
  surface.getByRole('button', { name: `Delete property ${name}`, exact: true })

test.describe('A press right after an item is typed in a new list @editor @pages', () => {
  for (const [on, holder] of [
    ['block', GS_1],
    ['page', SEED_IDS.PAGE_GETTING_STARTED],
  ] as const) {
    for (const press of [HELD, {}]) {
      const how = press === HELD ? 'held' : 'quick'
      test(`deletes the list of a ${on}, ${how}`, async ({ page }) => {
        const surface = await typeFirstItem(page, on)
        await deleteOf(surface, 'Authors').click(press)
        await expect(deleteOf(surface, 'Authors')).toHaveCount(0)
        await expect.poll(() => heldKeys(page, holder)).toEqual(['zone'])
        await surface.getByRole('button', { name: 'Close', exact: true }).click()
        await reopenPage(page, 'Getting Started')
        expect(await heldKeys(page, holder)).toEqual(['zone'])
      })
    }

    test(`deletes another property of a ${on}, and keeps the item`, async ({ page }) => {
      const surface = await typeFirstItem(page, on)
      await deleteOf(surface, 'Zone').click(HELD)
      await expect(deleteOf(surface, 'Zone')).toHaveCount(0)
      await expect.poll(() => heldKeys(page, holder)).toEqual(['authors'])
    })
  }

  test.describe('that a tag suggests', () => {
    const PROJECTS = SEED_IDS.PAGE_PROJECTS
    const PROJ_1 = SEED_IDS.BLOCK_PROJ_1

    /** The properties of a block or page tagged `work`, which offers `authors`, an item typed in its row. */
    async function typeSuggested(page: Page, on: 'block' | 'page'): Promise<Locator> {
      if (on === 'page') {
        await ipc(page, 'add_tag', { blockId: PROJECTS, tagId: SEED_IDS.TAG_WORK })
      }
      await ipc(page, 'create_property_def', {
        spaceId: SEED_IDS.SPACE_PERSONAL,
        key: 'authors',
        valueType: 'text',
        options: null,
        multiple: true,
      })
      await ipc(page, 'set_property', {
        blockId: SEED_IDS.TAG_WORK,
        key: 'tag_properties',
        value: { value_list: ['authors'] },
      })
      await openPage(page, 'Projects')
      const surface =
        on === 'block' ? await openBlockDrawer(page, PROJ_1) : await openPageProperties(page)
      await surface.getByLabel('Add an item to Authors', { exact: true }).fill('Ana')
      return surface
    }

    for (const [on, holder, how, press] of [
      ['block', PROJ_1, 'held', HELD],
      ['block', PROJ_1, 'quick', {}],
      ['page', PROJECTS, 'held', HELD],
    ] as const) {
      test(`takes the item off a ${on} again, ${how}`, async ({ page }) => {
        const sheet = await typeSuggested(page, on)
        await deleteOf(sheet, 'Authors').click(press)
        await expect.poll(() => heldKeys(page, holder)).toEqual([])
        await expect(deleteOf(sheet, 'Authors')).toHaveCount(0)
        await sheet.getByRole('button', { name: 'Close', exact: true }).click()
        await reopenPage(page, 'Projects')
        expect(await heldKeys(page, holder)).toEqual([])
      })
    }

    test('opens Add property, and keeps the item', async ({ page }) => {
      const sheet = await typeSuggested(page, 'block')
      await sheet.getByRole('button', { name: 'Add property', exact: true }).click(HELD)
      await expect(activePopover(page)).toBeVisible()
      await expect.poll(() => heldKeys(page, PROJ_1)).toEqual(['authors'])
    })
  })
})

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
/** One item holds a comma, which the buffer line must quote. */
const STAGE_ITEMS = ['draft', 'review, final']

interface Child {
  id: string
  content: string | null
}

async function children(page: Page, parentId: string): Promise<Child[]> {
  const { items } = await ipc<{ items: Child[] }>(page, 'list_blocks', {
    request: { parentId, limit: 100 },
    scope: SCOPE,
  })
  return items
}

/** The `steps` and `links` lists block `blockId` holds, as the backend stores them. */
async function listsOf(page: Page, blockId: string): Promise<Record<string, unknown>> {
  const rows = await ipc<Array<{ key: string; value_list?: unknown[] | null }>>(
    page,
    'get_properties',
    { blockId },
  )
  const list = (key: string) => rows.find((row) => row.key === key)?.value_list ?? null
  return { steps: list('steps'), links: list('links') }
}

/** Define `steps` (text) and `links` (ref) as lists, and give a new block under `parentId` both. */
async function seedListBlock(page: Page, parentId: string, content: string) {
  for (const [key, valueType] of [
    ['steps', 'text'],
    ['links', 'ref'],
  ]) {
    await ipc(page, 'create_property_def', {
      spaceId: SCOPE.space_id,
      key,
      valueType,
      options: null,
      multiple: true,
    })
  }
  // A seeded page: the mock's minted ids are not ULIDs, which a ref item must be.
  const targetId = SEED_IDS.PAGE_QUICK_NOTES
  const { id } = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'content',
    content,
    parentId,
    index: null,
    scope: SCOPE,
    blockId: null,
  })
  const empty = { value_text: null, value_num: null, value_date: null, value_ref: null }
  for (const [key, items] of [
    ['steps', STAGE_ITEMS],
    ['links', [targetId]],
  ] as const) {
    await ipc(page, 'set_property', {
      blockId: id,
      key,
      value: { ...empty, value_bool: null, value_list: items },
    })
  }
  return { blockId: id, want: { steps: STAGE_ITEMS, links: [targetId] } }
}

test.describe('A block’s lists copied by Duplicate and /template (#6741) @editor @pages', () => {
  test('a duplicated block holds the same lists, its ref list by block id', async ({ page }) => {
    const projects = SEED_IDS.PAGE_PROJECTS
    const { blockId, want } = await seedListBlock(page, projects, 'Listed original')
    await openPage(page, 'Projects')
    const before = await children(page, projects)
    await focusBlockById(page, blockId)
    await page.keyboard.press('Control+Shift+J')
    await expect.poll(async () => (await children(page, projects)).length).toBe(before.length + 1)

    const copies = (await children(page, projects)).filter((c) => c.content === 'Listed original')
    expect(copies).toHaveLength(2)
    for (const copy of copies) expect(await listsOf(page, copy.id)).toEqual(want)
    await reopenPage(page, 'Projects')
    await expect(
      page.getByTestId('sortable-block').filter({ hasText: 'Listed original' }),
    ).toHaveCount(2)
  })

  test('a template block holding the lists is inserted holding them', async ({ page }) => {
    const template = SEED_IDS.PAGE_TMPL_MEETING
    const { want } = await seedListBlock(page, template, 'Listed template line')
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    await typeSlashCommand(page, 'template')
    await page.keyboard.press('Enter')
    await activeRoleDialog(page).getByText('Meeting Notes Template').click()

    const gettingStarted = SEED_IDS.PAGE_GETTING_STARTED
    await expect
      .poll(async () =>
        (await children(page, gettingStarted)).filter((c) => c.content === 'Listed template line'),
      )
      .toHaveLength(1)
    const copy = (await children(page, gettingStarted)).find(
      (c) => c.content === 'Listed template line',
    )
    expect(await listsOf(page, copy?.id ?? '')).toEqual(want)
    await reopenPage(page, 'Getting Started')
    await expect(page.getByText('Listed template line')).toBeVisible()
  })
})
