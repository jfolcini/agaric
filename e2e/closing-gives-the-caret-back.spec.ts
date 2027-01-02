// @real-backend
/**
 * Whatever is opened while writing, Escape brings the caret back to the letter it was at: the
 * next keys land there. The lines are typed and read back, never the focus alone, because a
 * focused editor whose caret went to its start looks the same.
 */
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { runSlashCommand, startEditing } from './domain'
import {
  activeRoleDialog,
  blurEditors,
  expect,
  focusBlockById,
  ipc,
  openPage,
  runPaletteCommand,
  selectedCheckboxes,
  selectEditorRange,
  test,
  waitForBoot,
} from './helpers'
import {
  PAGE_EDITOR,
  backendTexts,
  caret,
  openInPageMode,
  openPageByTitle,
  seedPage,
} from './page-mode'

const LINE = SEED_IDS.BLOCK_GS_1
const TEXT = 'Welcome to Agaric! This is your personal knowledge base.'

const blockMenu = (page: Page): Locator => page.getByRole('menu', { name: 'Block actions' })
const menuRow = (page: Page, name: string) => blockMenu(page).getByRole('menuitem', { name })
const editor = (page: Page): Locator =>
  page.locator(`[data-testid="block-editor"][data-block-id="${LINE}"] [contenteditable="true"]`)

/** Puts the caret behind *Welcome*. */
async function writeInTheLine(page: Page): Promise<void> {
  await startEditing(page, 'Getting Started', LINE)
  await selectEditorRange(page, 7, 7)
}

/** What is typed now lands behind *Welcome*, with the space that would page down elsewhere. */
async function expectWritingGoesOn(page: Page): Promise<void> {
  await page.keyboard.type(' back')
  await expect(editor(page)).toHaveText(TEXT.replace('Welcome', 'Welcome back'))
}

/** Opens the palette's menu on its row of *Quick Notes*. */
async function openRowMenu(page: Page): Promise<void> {
  await page.keyboard.press('Control+o')
  await page.getByTestId('command-palette-input').fill('Quick')
  const row = page.getByRole('option', { name: /Quick Notes/ }).first()
  await expect(row).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('palette-action-open')).toBeFocused()
}

const LAYERS: {
  name: string
  open: (page: Page) => Promise<void>
  shown: (page: Page) => Locator
}[] = [
  {
    name: 'find in page',
    open: (page) => page.keyboard.press('Control+f'),
    shown: (page) => page.getByTestId('in-page-find-input'),
  },
  {
    name: 'the block’s properties',
    open: (page) => page.keyboard.press('Control+Shift+p'),
    shown: activeRoleDialog,
  },
  {
    name: 'the block’s history',
    open: (page) => page.keyboard.press('Control+Shift+y'),
    shown: activeRoleDialog,
  },
  {
    name: 'New page',
    open: (page) => page.keyboard.press('Control+n'),
    shown: activeRoleDialog,
  },
  {
    name: 'the command palette',
    open: (page) => page.keyboard.press('Control+p'),
    shown: activeRoleDialog,
  },
  {
    name: 'New page over a row menu of the palette',
    open: async (page) => {
      await openRowMenu(page)
      await page.keyboard.press('Control+n')
      await expect(page.getByTestId('command-palette')).toHaveCount(0)
    },
    shown: activeRoleDialog,
  },
  {
    name: 'the block menu',
    open: (page) => page.keyboard.press('Shift+F10'),
    shown: blockMenu,
  },
  {
    name: 'the properties picked in the block menu',
    open: async (page) => {
      await page.keyboard.press('Shift+F10')
      await menuRow(page, 'Properties').click()
      await expect(blockMenu(page)).toHaveCount(0)
    },
    shown: activeRoleDialog,
  },
  ...['Keyboard shortcuts', 'Quick capture', 'Create new page'].map((command) => ({
    name: `“${command}” run from the palette`,
    open: (page: Page) => runPaletteCommand(page, command),
    shown: activeRoleDialog,
  })),
]

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

for (const { name, open, shown } of LAYERS) {
  test(`Escape in ${name} goes on where the caret was @editor @pages @search`, async ({ page }) => {
    await writeInTheLine(page)
    await open(page)
    await expect(shown(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expectWritingGoesOn(page)
  })
}

test('Ctrl+Shift+F from a row menu of the palette goes to the Search box @editor @pages @search', async ({
  page,
}) => {
  await writeInTheLine(page)
  await openRowMenu(page)
  await page.keyboard.press('Control+Shift+F')
  await expect(page.getByPlaceholder('Search blocks...')).toBeFocused()
})

for (const [name, key] of [
  ['New page', 'Control+n'],
  ['find in page', 'Control+f'],
  ['the command palette', 'Control+p'],
] as const) {
  test(`Escape in ${name} goes on in the new line it was opened from @editor @pages @search`, async ({
    page,
  }) => {
    const { pageId, ids } = await seedPage(page, 'Garden', [
      [0, 'roses'],
      [0, 'herbs'],
    ])
    await openPageByTitle(page, 'Garden')
    await focusBlockById(page, ids[0] as string)
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['roses', '', 'herbs'])
    await page.keyboard.press(key)
    const field = page.locator('input:focus')
    await expect(field).toBeVisible()
    await field.press('Escape')
    await page.keyboard.type('mint')
    await page.keyboard.press('Escape')
    await expect.poll(() => backendTexts(page, pageId)).toEqual(['roses', 'mint', 'herbs'])
  })
}

test('a new line left empty as the palette has faded out is not kept @editor @pages @search', async ({
  page,
}) => {
  const { pageId, ids } = await seedPage(page, 'Garden', [[0, 'roses']])
  await openPageByTitle(page, 'Garden')
  await focusBlockById(page, ids[0] as string)
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect.poll(() => backendTexts(page, pageId)).toEqual(['roses', ''])
  // The fade lasts until the key that leaves the line ends it.
  await page.addStyleTag({
    content: '[role="dialog"][data-state="closed"] { animation-duration: 60s !important }',
  })
  await page.keyboard.press('Control+o')
  await expect(page.getByTestId('command-palette-input')).toBeFocused()
  await page.keyboard.press('Escape')
  const fading = page.locator('[role="dialog"][data-state="closed"]')
  await expect(fading).toHaveCount(1)
  await expect(page.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
  await fading.evaluate((el) =>
    document.addEventListener(
      'keydown',
      () => {
        for (const animation of el.getAnimations()) animation.finish()
      },
      { capture: true, once: true },
    ),
  )
  await page.keyboard.press('Escape')
  await expect(fading).toHaveCount(0)
  await expect.poll(() => backendTexts(page, pageId)).toEqual(['roses'])
  await expect(page.getByTestId('block-editor')).toHaveCount(0)
})

test('a new line left empty for another page is not kept @editor @pages @search', async ({
  page,
}) => {
  const { pageId, ids } = await seedPage(page, 'Garden', [[0, 'roses']])
  await openPageByTitle(page, 'Garden')
  await focusBlockById(page, ids[0] as string)
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect.poll(() => backendTexts(page, pageId)).toEqual(['roses', ''])
  await openPageByTitle(page, 'Quick Notes')
  await expect.poll(() => backendTexts(page, pageId)).toEqual(['roses'])
})

// Typing the command moves the caret to the line's end, so that is where it was.
for (const [query, option] of [
  ['query', 'QUERY — '],
  ['meeting', 'MEETING — '],
  ['voice', 'VOICE — '],
] as const) {
  test(`Escape in the /${query} window goes on where the command was @editor @search @attachments`, async ({
    page,
  }) => {
    await writeInTheLine(page)
    await runSlashCommand(page, query, option)
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    await page.keyboard.type('and more')
    await expect(editor(page)).toHaveText(`${TEXT} and more`)
  })
}

test('Escape in the window of a property’s value goes on where the caret was @editor', async ({
  page,
}) => {
  const value = { value_text: 'Ana', value_num: null, value_date: null, value_ref: null }
  await ipc(page, 'set_property', { blockId: LINE, key: 'assignee', value })
  await writeInTheLine(page)
  await page.getByRole('button', { name: 'Assignee: Ana' }).click()
  const field = page.getByRole('textbox', { name: 'Edit property' })
  await expect(field).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(field).toHaveCount(0)
  await expectWritingGoesOn(page)
})

test('Escape in New page goes on where the caret was in page mode @editor @pages', async ({
  page,
}) => {
  await seedPage(page, 'Written in one piece', [
    [0, 'first line'],
    [0, 'second line'],
  ])
  await openInPageMode(page, 'Written in one piece', 2)
  await caret(page, 1, 6)
  await page.keyboard.press('Control+n')
  await expect(activeRoleDialog(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.type(' new')
  await expect(page.locator(PAGE_EDITOR)).toContainText('second new line')
})

test('a click beside the block menu only closes it @editor', async ({ page }) => {
  await writeInTheLine(page)
  await page.keyboard.press('Shift+F10')
  await expect(blockMenu(page)).toBeVisible()
  const other = page.locator(`[data-block-id="${SEED_IDS.BLOCK_GS_5}"]`).first()
  const box = await other.boundingBox()
  if (!box) throw new Error('no box')
  await page.mouse.click(box.x + box.width - 6, box.y + box.height / 2)
  await expect(blockMenu(page)).toHaveCount(0)
  await expectWritingGoesOn(page)
})

test('Escape in the menu of ticked blocks keeps them ticked @editor', async ({ page }) => {
  await openPage(page, 'Getting Started')
  await blurEditors(page)
  const rows = page.locator('[data-testid="block-static"]')
  await rows.nth(0).click({ modifiers: ['ControlOrMeta'] })
  await rows.nth(1).click({ modifiers: ['ControlOrMeta'] })
  await expect(selectedCheckboxes(page)).toHaveCount(2)
  await rows.nth(0).click({ button: 'right' })
  await expect(blockMenu(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(blockMenu(page)).toHaveCount(0)
  await expect(selectedCheckboxes(page)).toHaveCount(2)
})
