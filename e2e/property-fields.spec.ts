// @real-backend
/**
 * #8018: a property is filled in without losing what was typed, by mouse, keyboard or finger, from
 * its chip, the block's drawer, the page's Properties and a query table's cell. What is typed is
 * stored when the field is left, or a message says why not; only Escape drops it.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { blockRow } from './domain'
import {
  activeMenu,
  activePopover,
  activeSheet,
  afterFrame,
  expect,
  ipc,
  keepBackChannel,
  openPage,
  openPageMobile,
  openPageProperties,
  pageTitle,
  pressBack,
  settleBackend,
  test,
  waitForBoot,
  writeQueryBlock,
} from './helpers'
import { openInPageMode, seedPage } from './page-mode'

const BLOCK = SEED_IDS.BLOCK_GS_5
const PAGE = 'Getting Started'
const PAGE_ID = SEED_IDS.PAGE_GETTING_STARTED
const EMPTY = {
  value_text: null,
  value_num: null,
  value_date: null,
  value_ref: null,
  value_bool: null,
}
const STAGES = { options: JSON.stringify(['idea', 'draft', 'review']) }

interface Row {
  key: string
  value_text: string | null
  value_num: number | null
  value_date: string | null
  value_ref: string | null
  value_list?: unknown[] | null
}

const define = (page: Page, key: string, valueType: string, more: object = {}) =>
  ipc(page, 'create_property_def', {
    spaceId: SEED_IDS.SPACE_PERSONAL,
    key,
    valueType,
    options: null,
    ...more,
  })

const set = (page: Page, key: string, value: object, blockId: string = BLOCK) =>
  ipc(page, 'set_property', { blockId, key, value: { ...EMPTY, ...value } })

async function stored(page: Page, key: string, blockId: string = BLOCK): Promise<unknown> {
  const rows = await ipc<Row[]>(page, 'get_properties', { blockId })
  const row = rows.find((r) => r.key === key)
  if (!row) return null
  return row.value_list ?? row.value_text ?? row.value_num ?? row.value_date ?? row.value_ref
}

const chipValue = (page: Page, name: string) =>
  blockRow(page, BLOCK).getByRole('button', { name, exact: true })
/** A date's chip by the whole date in its name: its text may be "Tomorrow", or leave the year out. */
const dateChip = (page: Page, key: string, date: string) => {
  const day = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(
    new Date(date),
  )
  return blockRow(page, BLOCK).getByRole('button', { name: new RegExp(`^${key}: .*${day}`) })
}
const chipName = (page: Page, name: string) =>
  blockRow(page, BLOCK).getByRole('button', { name: `Edit property ${name}`, exact: true })
const chipField = (page: Page) => page.getByRole('textbox', { name: 'Edit property', exact: true })

async function open(page: Page): Promise<void> {
  await settleBackend(page)
  await openPage(page, PAGE)
}

async function openDrawer(page: Page): Promise<Locator> {
  await open(page)
  await blockRow(page, BLOCK).locator('[data-block-id]').first().click({ button: 'right' })
  await activeMenu(page)
    .getByRole('menuitem', { name: /^Properties/ })
    .click()
  const sheet = activeSheet(page)
  await expect(sheet.getByRole('heading', { name: 'Block properties' })).toBeVisible()
  return sheet
}

/** The row of `BLOCK` in a table of the blocks that hold `key`, written in Quick Notes. */
async function openTable(page: Page, key: string): Promise<Locator> {
  await settleBackend(page)
  await openPage(page, 'Quick Notes')
  const table = await writeQueryBlock(page, `type:property key:${key} table:true`)
  const row = table.locator('tr[data-query-result]').first()
  await expect(row).toBeVisible()
  return row
}

test.describe('Property fields keep what is typed @editor @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('the wheel over an open number cell leaves the number alone', async ({ page }) => {
    await define(page, 'stars', 'number')
    await set(page, 'stars', { value_num: 5 })
    const row = await openTable(page, 'stars')
    await row.getByRole('button', { name: 'Edit Stars: 5' }).click()
    const field = row.getByLabel('Stars value')
    await expect(field).toBeFocused()
    await field.hover()
    await page.mouse.wheel(0, 120)
    // A wheel turned over the title is handled after the one before it.
    await pageTitle(page).hover()
    await page.mouse.wheel(0, 1)
    await afterFrame(page)
    await expect(field).toHaveValue('5')
  })

  test('a number cell reads a comma, and keeps its value when the text is no number', async ({
    page,
  }) => {
    await define(page, 'stars', 'number')
    await set(page, 'stars', { value_num: 5 })
    const row = await openTable(page, 'stars')
    await row.getByRole('button', { name: 'Edit Stars: 5' }).click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('4e')
    await page.keyboard.press('Enter')
    await expect(page.getByText('Invalid number value')).toBeVisible()
    await expect(row.getByRole('button', { name: 'Edit Stars: 5' })).toBeFocused()
    expect(await stored(page, 'stars')).toBe(5)

    await page.keyboard.press('Enter')
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('4,5')
    await page.keyboard.press('Enter')
    await expect.poll(() => stored(page, 'stars')).toBe(4.5)
  })

  test('a page cell takes the name typed, on Enter', async ({ page }) => {
    await define(page, 'writer', 'ref')
    await set(page, 'writer', { value_ref: SEED_IDS.PAGE_MEETINGS })
    const row = await openTable(page, 'writer')
    await row.getByRole('button', { name: 'Edit Writer: Meetings' }).click()
    const search = page.getByRole('textbox', { name: 'Search pages' })
    await expect(search).toBeFocused()
    // Nothing typed, nothing picked: the first row is only the first by title.
    await expect(page.getByRole('button', { name: 'Projects', exact: true }).last()).toBeVisible()
    await page.keyboard.press('Enter')
    await afterFrame(page)
    await expect(search).toBeVisible()

    await page.keyboard.type('Proj')
    await page.keyboard.press('Enter')
    await expect.poll(() => stored(page, 'writer')).toBe(SEED_IDS.PAGE_PROJECTS)
    await expect(row.getByRole('button', { name: 'Edit Writer: Projects' })).toBeFocused()
  })

  test('arrows move through the pages, and Create is the last stop', async ({ page }) => {
    await define(page, 'owner', 'ref')
    await set(page, 'owner', { value_ref: SEED_IDS.PAGE_MEETINGS })
    const sheet = await openDrawer(page)
    await sheet.getByRole('button', { name: 'Owner value' }).click()
    await page.getByRole('textbox', { name: 'Search pages' }).fill('Project')
    await expect(page.getByTestId('ref-picker-create-page')).toBeVisible()
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Enter')
    await expect(sheet.getByRole('button', { name: 'Owner value' })).toHaveText('Project')
    expect(await stored(page, 'owner')).not.toBe(SEED_IDS.PAGE_PROJECTS)
  })

  for (const way of ['the ✕', 'a click outside', 'another field'] as const) {
    test(`an item typed in a list is kept on ${way}`, async ({ page }) => {
      await define(page, 'people', 'text', { multiple: true })
      await set(page, 'people', { value_list: ['Ana'] })
      await set(page, 'memo', { value_text: 'x' })
      const sheet = await openDrawer(page)
      await sheet.getByPlaceholder('Add an item').fill('Bob')
      if (way === 'the ✕') await sheet.getByRole('button', { name: 'Close' }).click()
      else if (way === 'another field') await sheet.getByLabel('Memo value').click()
      else await page.mouse.click(300, 500)
      await expect.poll(() => stored(page, 'people')).toEqual(['Ana', 'Bob'])
    })
  }

  test('a list takes the typed item and then the removal clicked right after it', async ({
    page,
  }) => {
    await define(page, 'people', 'text', { multiple: true })
    await set(page, 'people', { value_list: ['Ana', 'Sam'] })
    const sheet = await openDrawer(page)
    await sheet.getByPlaceholder('Add an item').fill('Bob')
    await sheet.getByRole('button', { name: 'Remove Ana', exact: true }).click()
    await expect.poll(() => stored(page, 'people')).toEqual(['Sam', 'Bob'])
  })

  test('an item typed in a table’s list cell is kept on a click beside it', async ({ page }) => {
    await define(page, 'genres', 'text', { multiple: true })
    await set(page, 'genres', { value_list: ['classics'] })
    const row = await openTable(page, 'genres')
    const cell = row.getByRole('button', { name: 'Edit Genres: classics' })
    await cell.click()
    await page.getByPlaceholder('Add an item').fill('space opera')
    await pageTitle(page).click()
    await expect(page.getByPlaceholder('Add an item')).toHaveCount(0)
    await expect.poll(() => stored(page, 'genres')).toEqual(['classics', 'space opera'])

    await row.getByRole('button', { name: 'Edit Genres: classics, space opera' }).click()
    await page.getByPlaceholder('Add an item').fill('dropped')
    await page.keyboard.press('Escape')
    await expect(page.getByPlaceholder('Add an item')).toHaveCount(0)
    expect(await stored(page, 'genres')).toEqual(['classics', 'space opera'])
  })

  test('a date chip reads "tomorrow"', async ({ page }) => {
    await define(page, 'starts', 'date')
    await set(page, 'starts', { value_date: '2026-12-01' })
    await open(page)
    await dateChip(page, 'Starts', '2026-12-01').click()
    await page.getByRole('textbox', { name: 'Type a date' }).fill('tomorrow')
    await page.keyboard.press('Enter')
    const tomorrow = await page.evaluate(() => {
      const day = new Date()
      day.setDate(day.getDate() + 1)
      return new Intl.DateTimeFormat('sv-SE').format(day)
    })
    await expect.poll(() => stored(page, 'starts')).toBe(tomorrow)
    await expect(dateChip(page, 'Starts', tomorrow)).toBeFocused()
  })

  test('a date and time chip opens both fields, and its date editor does not close it', async ({
    page,
  }) => {
    await define(page, 'begins', 'datetime')
    await set(page, 'begins', { value_date: '2026-12-01T08:30Z' })
    await open(page)
    await dateChip(page, 'Begins', '2026-12-01').click()
    const editor = page.getByRole('dialog', { name: 'Edit property' })
    await editor.getByRole('button', { name: /date$/i }).click()
    await page.getByRole('textbox', { name: 'Type a date' }).fill('2026-12-05')
    await page.keyboard.press('Enter')
    await expect.poll(() => stored(page, 'begins')).toMatch(/^2026-12-05T/)
  })

  test('a value refused from a chip stays in its field, with the reason under it', async ({
    page,
  }) => {
    await define(page, 'guests', 'number')
    await set(page, 'guests', { value_num: 12 })
    await open(page)
    await chipValue(page, 'Guests: 12').click()
    await chipField(page).fill('1h')
    await page.keyboard.press('Enter')
    await expect(chipField(page)).toHaveValue('1h')
    await expect(chipField(page)).toHaveAccessibleDescription('Invalid number value')
    // Clicking away takes the text as Enter does, so it is refused as well.
    await chipField(page).fill('2h')
    await pageTitle(page).click()
    await expect(chipField(page)).toHaveValue('2h')
    await chipField(page).fill('14')
    await page.keyboard.press('Enter')
    await expect.poll(() => stored(page, 'guests')).toBe(14)
    await expect(chipValue(page, 'Guests: 14')).toBeFocused()
  })

  test('Escape in a drawer field puts its value back, and the next one closes', async ({
    page,
  }) => {
    await define(page, 'people', 'text', { multiple: true })
    await set(page, 'people', { value_list: ['Ana'] })
    await set(page, 'memo', { value_text: 'before' })
    const sheet = await openDrawer(page)
    const memo = sheet.getByRole('textbox', { name: 'Memo value' })
    await memo.fill('after')
    await page.keyboard.press('Escape')
    await expect(memo).toHaveValue('before')
    const add = sheet.getByPlaceholder('Add an item')
    await add.fill('Bob')
    await page.keyboard.press('Escape')
    await expect(add).toHaveValue('')
    await expect(sheet).toHaveAttribute('data-state', 'open')
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    expect(await stored(page, 'memo')).toBe('before')
    expect(await stored(page, 'people')).toEqual(['Ana'])
  })

  test('Escape in the page’s Properties puts the value back, and the next one closes', async ({
    page,
  }) => {
    await set(page, 'memo', { value_text: 'before' }, PAGE_ID)
    await open(page)
    const dialog = await openPageProperties(page)
    const memo = dialog.getByRole('textbox', { name: 'Memo value' })
    await memo.fill('after')
    await page.keyboard.press('Escape')
    await expect(memo).toHaveValue('before')
    await expect(dialog).toHaveAttribute('data-state', 'open')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(await stored(page, 'memo', PAGE_ID)).toBe('before')
  })

  test('a chip with fixed choices is set by keys alone, and the focus stays on it', async ({
    page,
  }) => {
    await define(page, 'phase', 'select', STAGES)
    await set(page, 'phase', { value_text: 'idea' })
    await open(page)
    await chipValue(page, 'Phase: idea').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('select-options-dropdown')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect.poll(() => stored(page, 'phase')).toBe('draft')
    await expect(chipValue(page, 'Phase: draft')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('select-options-dropdown')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(chipValue(page, 'Phase: draft')).toBeFocused()
  })

  test('name, Enter, value, Enter adds a property, in the drawer and in the page’s Properties', async ({
    page,
  }) => {
    await define(page, 'memo', 'text')
    await define(page, 'guests', 'number')
    await set(page, 'mood', { value_text: 'x' }, PAGE_ID)
    const sheet = await openDrawer(page)
    await sheet.getByRole('button', { name: 'Add property', exact: true }).click()
    await expect(activePopover(page).getByRole('textbox')).toBeFocused()
    await page.keyboard.type('memo')
    await page.keyboard.press('Enter')
    await expect(sheet.getByRole('textbox', { name: 'Memo value' })).toBeFocused()
    await page.keyboard.type('call back')
    await page.keyboard.press('Enter')
    await expect.poll(() => stored(page, 'memo')).toBe('call back')
    await sheet.getByRole('button', { name: 'Close' }).click()

    const dialog = await openPageProperties(page)
    await dialog.getByRole('button', { name: 'Add property', exact: true }).click()
    await expect(activePopover(page).getByRole('textbox')).toBeFocused()
    await page.keyboard.type('gue')
    await page.keyboard.press('Enter')
    await expect(dialog.getByRole('textbox', { name: 'Guests value' })).toBeFocused()
    await page.keyboard.type('7')
    await page.keyboard.press('Enter')
    await expect.poll(() => stored(page, 'guests', PAGE_ID)).toBe(7)
  })

  test('an added property left empty is dropped by a click, which still lands', async ({
    page,
  }) => {
    await define(page, 'memo', 'text')
    const sheet = await openDrawer(page)
    const add = sheet.getByRole('button', { name: 'Add property', exact: true })
    await add.click()
    await page.keyboard.type('memo')
    await page.keyboard.press('Enter')
    await expect(sheet.getByRole('textbox', { name: 'Memo value' })).toBeFocused()
    await expect(page.locator('[data-slot="popover-content"]')).toHaveCount(0)
    await add.click()
    await expect(sheet.getByRole('textbox', { name: 'Memo value' })).toHaveCount(0)
    await expect(activePopover(page).getByRole('textbox')).toBeFocused()
  })

  test('the drawer offers a property’s fixed choices, and its ✕ names it', async ({ page }) => {
    await define(page, 'phase', 'select', STAGES)
    await set(page, 'memo', { value_text: 'x' })
    const sheet = await openDrawer(page)
    await sheet.getByRole('button', { name: 'Add property', exact: true }).click()
    await activePopover(page).getByRole('textbox').fill('phase')
    await page.keyboard.press('Enter')
    const phase = sheet.getByRole('combobox', { name: 'Phase value' })
    await expect(phase).toBeFocused()
    await page.keyboard.press('Enter')
    await page.getByRole('option', { name: 'draft' }).click()
    await expect.poll(() => stored(page, 'phase')).toBe('draft')
    await phase.click()
    await page.getByRole('option', { name: '—' }).click()
    await expect.poll(() => stored(page, 'phase')).toBeNull()
    await sheet.getByRole('button', { name: 'Delete property Memo', exact: true }).click()
    await expect.poll(() => stored(page, 'memo')).toBeNull()
  })

  test('renaming a chip to a name the line has keeps both values', async ({ page }) => {
    await set(page, 'memo', { value_text: 'call back' })
    await set(page, 'website', { value_text: 'https://example.com' })
    await open(page)
    await chipName(page, 'Memo').click()
    const field = page.getByRole('textbox', { name: 'Rename property', exact: true })
    await field.fill('website')
    await page.keyboard.press('Enter')
    await expect(field).toHaveAccessibleDescription('This line already has Website.')
    await expect(field).toHaveValue('website')
    expect(await stored(page, 'website')).toBe('https://example.com')
    expect(await stored(page, 'memo')).toBe('call back')
  })

  test('a chip renamed by keys keeps the focus under its new name, twice in a row', async ({
    page,
  }) => {
    await set(page, 'memo', { value_text: 'call back' })
    await open(page)
    await chipName(page, 'Memo').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('textbox', { name: 'Rename property', exact: true })).toBeFocused()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('note')
    await page.keyboard.press('Enter')
    await expect(chipName(page, 'Note')).toBeFocused()
    expect(await stored(page, 'note')).toBe('call back')

    // At once again, by the same keys.
    await page.keyboard.press('Enter')
    await expect(page.getByRole('textbox', { name: 'Rename property', exact: true })).toBeFocused()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('hint')
    await page.keyboard.press('Enter')
    await expect(chipName(page, 'Hint')).toBeFocused()
    expect(await stored(page, 'hint')).toBe('call back')
  })

  test('page mode stays where it was scrolled to after a chip’s edit', async ({ page }) => {
    const lines = Array.from({ length: 40 }, (_, i) => [0, `line ${i}`] as const)
    const { ids } = await seedPage(page, 'Long page', lines)
    await set(page, 'memo', { value_text: 'call back' }, ids[30])
    await openInPageMode(page, 'Long page', lines.length)
    const line = page.getByText('line 30', { exact: true })
    await line.click()
    const top = async () => Math.round((await line.boundingBox())?.y ?? -1)
    const before = await top()
    await page.getByRole('button', { name: 'Memo: call back', exact: true }).click()
    await chipField(page).fill('call Ana')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('button', { name: 'Memo: call Ana', exact: true })).toBeVisible()
    await afterFrame(page)
    expect(await top()).toBe(before)
  })

  test('the editor of a chip opens under the chip', async ({ page }) => {
    await set(page, 'memo', { value_text: 'call back' })
    await set(page, 'website', { value_text: 'somewhere' })
    await open(page)
    for (const [target, name] of [
      [chipValue(page, 'Website: somewhere'), 'Edit property'],
      [chipName(page, 'Website'), 'Rename property'],
    ] as const) {
      const chipBox = blockRow(page, BLOCK)
        .getByTestId('property-chip')
        .filter({ hasText: 'Website' })
      await target.click()
      const editor = page.getByRole('dialog', { name })
      const gap = async () => {
        const box = await editor.boundingBox()
        const chip = await chipBox.boundingBox()
        return box && chip && [box.x - chip.x, box.y - chip.y - chip.height].map(Math.round)
      }
      await expect.poll(gap).toEqual([0, 4])
      await page.keyboard.press('Escape')
      await expect(editor).toHaveCount(0)
    }
  })

  test('the drawer’s fields stand in one column', async ({ page }) => {
    await define(page, 'phase', 'select', STAGES)
    await define(page, 'guests', 'number')
    await define(page, 'people', 'text', { multiple: true })
    await set(page, 'phase', { value_text: 'idea' })
    await set(page, 'guests', { value_num: 12 })
    await set(page, 'people', { value_list: ['Ana'] })
    await set(page, 'a-rather-long-property-name', { value_text: 'x' })
    const sheet = await openDrawer(page)
    const fields = [
      sheet.getByLabel('Phase value'),
      sheet.getByLabel('Guests value'),
      sheet.getByRole('group', { name: 'People value' }),
      sheet.getByLabel('A Rather Long Property Name value'),
    ]
    const lefts = new Set<number | undefined>()
    for (const field of fields) lefts.add((await field.boundingBox())?.x)
    expect(lefts.size).toBe(1)
    expect((await sheet.getByLabel('Phase value').boundingBox())?.height).toBe(28)
  })
})

const phone = devices['Pixel 7']

test.describe('Property chips on a phone @editor @mobile', () => {
  test.use({
    viewport: phone.viewport,
    hasTouch: phone.hasTouch,
    isMobile: phone.isMobile,
    deviceScaleFactor: phone.deviceScaleFactor,
    userAgent: phone.userAgent,
  })

  test.beforeEach(async ({ page }) => {
    await keepBackChannel(page)
    await waitForBoot(page)
  })

  test('Android’s Back keeps what is typed in a chip and in a list', async ({ page }) => {
    await define(page, 'people', 'text', { multiple: true })
    await set(page, 'people', { value_list: ['Ana'] }, PAGE_ID)
    await set(page, 'memo', { value_text: 'call back' })
    await settleBackend(page)
    await openPageMobile(page, PAGE)
    await chipValue(page, 'Memo: call back').tap()
    const sheet = activeSheet(page)
    await sheet.getByRole('textbox').fill('call Ana')
    await pressBack(page)
    await expect(sheet).toHaveCount(0)
    await expect.poll(() => stored(page, 'memo')).toBe('call Ana')

    const dialog = await openPageProperties(page)
    await dialog.getByPlaceholder('Add an item').fill('Bob')
    await pressBack(page)
    await expect(dialog).toHaveCount(0)
    await expect.poll(() => stored(page, 'people', PAGE_ID)).toEqual(['Ana', 'Bob'])
  })

  test('a long address stays inside the page with its open button', async ({ page }) => {
    const url = `https://example.com/${'a-long-path/'.repeat(8)}spec`
    await set(page, 'website', { value_text: url })
    await settleBackend(page)
    await openPageMobile(page, PAGE)
    const chip = blockRow(page, BLOCK).getByTestId('property-chip')
    await expect(chip.getByRole('button', { name: `Open ${url}` })).toBeInViewport({ ratio: 1 })
    // Cut sideways only, or the line height of 1 takes the descenders.
    await expect(chip.getByText(url)).toHaveCSS('overflow-y', 'visible')
    const box = await chip.boundingBox()
    expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0)
  })

  test('a chip’s value and its name are edited in a sheet that names the property', async ({
    page,
  }) => {
    await set(page, 'memo', { value_text: 'call back' })
    await settleBackend(page)
    await openPageMobile(page, PAGE)
    await chipValue(page, 'Memo: call back').tap()
    let sheet = activeSheet(page)
    await expect(sheet.getByRole('heading', { name: 'Memo' })).toBeVisible()
    await expect(sheet.getByRole('textbox')).toBeFocused()
    await sheet.getByRole('textbox').fill('call Ana')
    // The page above the sheet: a tap there saves, as a click elsewhere does on a desktop.
    await page.touchscreen.tap(200, 60)
    await expect(sheet).toHaveCount(0)
    await expect.poll(() => stored(page, 'memo')).toBe('call Ana')

    await chipName(page, 'Memo').tap()
    sheet = activeSheet(page)
    await expect(sheet.getByRole('heading', { name: 'Rename property' })).toBeVisible()
    await sheet.getByRole('textbox').fill('note')
    await page.keyboard.press('Enter')
    await expect(sheet).toHaveCount(0)
    await expect.poll(() => stored(page, 'note')).toBe('call Ana')
    expect(await stored(page, 'memo')).toBeNull()
  })

  test('a property added on a phone takes the caret', async ({ page }) => {
    await define(page, 'memo', 'text')
    await set(page, 'mood', { value_text: 'x' }, PAGE_ID)
    await settleBackend(page)
    await openPageMobile(page, PAGE)
    const dialog = await openPageProperties(page)
    await dialog.getByRole('button', { name: 'Add property', exact: true }).tap()
    const picker = activeSheet(page).filter({ hasText: 'Add property' }).last()
    await picker.getByRole('textbox').fill('memo')
    await page.keyboard.press('Enter')
    await expect(dialog.getByRole('textbox', { name: 'Memo value' })).toBeFocused()
  })
})
