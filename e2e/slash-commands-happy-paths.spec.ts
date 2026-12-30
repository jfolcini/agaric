// @real-backend
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { blockRow, expectPersisted, pickDate, runSlashCommand, startEditing } from './domain'
import {
  expect,
  focusBlockById,
  replaceEditorText,
  saveBlock,
  selectEditorRange,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

/**
 * Happy paths for slash commands no other spec drives end to end:
 * `/cancelled`, `/schedule`, `/bullet-list`, `/code`, `/h2` on a list block,
 * `/duplicate`, a command found by an everyday word, typing on after the date picker closes, and
 * the menu's Recent group. Each test runs the command from the `/` menu and reads
 * its effect back from the mock, which shows a failure of each, so it lives
 * in `e2e/`.
 *
 * The clock is pinned so the day picked for `/schedule` has a fixed label.
 */

const PINNED_NOW = new Date('2026-03-11T12:00:00')
const PAGE = 'Getting Started'
// SEED_IDS.BLOCK_GS_1 in src/lib/tauri-mock/seed.ts: a plain "Getting Started" block.
const GS1 = SEED_IDS.BLOCK_GS_1
const BULLET_LIST = 'BULLET LIST — Insert unordered list'

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: PINNED_NOW })
  await waitForBoot(page)
  await startEditing(page, PAGE, GS1)
})

test('/cancelled marks the block CANCELLED and it persists @editor', async ({ page }) => {
  await runSlashCommand(page, 'cancelled', 'CANCELLED — Mark as cancelled')

  const marker = blockRow(page, GS1).getByRole('button', {
    name: /Cancelled$/,
  })
  await expect(marker).toBeVisible()
  await expectPersisted(page, PAGE, marker)
})

test('/schedule: the picked day becomes a scheduled chip that persists @editor @journal', async ({
  page,
}) => {
  await runSlashCommand(page, 'schedule', 'SCHEDULED — Set scheduled date on block')
  await pickDate(page, '2026-03-20')

  const chip = blockRow(page, GS1).getByRole('button', { name: /Scheduled .*March 20/ })
  await expect(chip).toBeVisible()
  await expectPersisted(page, PAGE, chip)
})

test('/task is a TODO: Enter marks the block, though no command is named Task @editor', async ({
  page,
}) => {
  await typeSlashCommand(page, 'task')
  await page.keyboard.press('Enter')

  const marker = blockRow(page, GS1).getByRole('button', { name: /To do$/ })
  await expect(marker).toBeVisible()
  await expectPersisted(page, PAGE, marker)
})

for (const { closes, press, due } of [
  { closes: 'a typed date and Enter', press: ['tomorrow', 'Enter'], due: 1 },
  { closes: 'Escape', press: ['', 'Escape'], due: 0 },
] as const) {
  test(`/due closed by ${closes} leaves the caret where it was, mid-sentence @editor`, async ({
    page,
  }) => {
    const editor = page.locator('[data-testid="block-editor"] [contenteditable="true"]')
    await replaceEditorText(page, 'Call the plumber')
    await selectEditorRange(page, 9, 9)
    await page.keyboard.type('/due', { delay: 30 })
    await page.getByRole('option', { name: 'DUE — Set due date on block' }).click()

    const picker = page.getByTestId('date-picker-popup')
    await expect(picker.getByRole('textbox')).toBeFocused()
    await page.keyboard.type(press[0])
    await page.keyboard.press(press[1])
    await expect(picker).toBeHidden()
    await expect(editor).toBeFocused()
    await page.keyboard.type('old ')

    await saveBlock(page, 'Escape')
    await expectPersisted(
      page,
      PAGE,
      page.locator(`[data-testid="block-static"][data-block-id="${GS1}"]`),
      'Call the old plumber',
    )
    await expect(blockRow(page, GS1).getByRole('button', { name: /Due .*March 12/ })).toHaveCount(
      due,
    )
  })
}

test('/bullet-list gives the block a bullet marker that persists @editor', async ({ page }) => {
  await runSlashCommand(page, 'bullet', BULLET_LIST)

  // Asserted after a reopen, which proves the `listStyle` property persisted.
  await expectPersisted(page, PAGE, blockRow(page, GS1).getByTestId('list-marker'), '•')
})

test('/h2 on a bulleted block makes it a heading and takes its bullet off @editor', async ({
  page,
}) => {
  await runSlashCommand(page, 'bullet', BULLET_LIST)
  await expectPersisted(page, PAGE, blockRow(page, GS1).getByTestId('list-marker'), '•')

  await focusBlockById(page, GS1)
  await runSlashCommand(page, 'h2', 'Heading 2 — Medium heading')

  await expectPersisted(page, PAGE, blockRow(page, GS1).locator('[data-testid="block-static"] h2'))
  await expect(blockRow(page, GS1).getByTestId('list-marker')).toHaveCount(0)
})

test('/code turns the block into a code block that persists @editor', async ({ page }) => {
  await replaceEditorText(page, 'let answer = 42')
  await runSlashCommand(page, 'code', 'CODE — Insert code block')
  await expect(
    page.locator('[data-testid="block-editor"] [contenteditable="true"] pre code'),
  ).toContainText('let answer = 42')

  // Enter inside a code block is a newline; Escape saves and leaves editing.
  await saveBlock(page, 'Escape')
  await expectPersisted(
    page,
    PAGE,
    blockRow(page, GS1).locator('[data-testid="block-static"] pre code'),
    'let answer = 42',
  )
})

test('/footnote puts a number at the caret and the caret in its note at the page’s end; both persist @editor', async ({
  page,
}) => {
  await replaceEditorText(page, 'a claim')
  await runSlashCommand(page, 'footnote', 'FOOTNOTE — Insert a numbered note')
  await expect(page.locator('[data-testid="block-editor"] sup.footnote-ref')).toHaveText('1')
  await page.keyboard.type('its source')
  await saveBlock(page, 'Escape')

  const note = page.getByTestId('block-static').last()
  await expect(blockRow(page, GS1).getByRole('link', { name: 'Footnote 1' })).toBeVisible()
  await expectPersisted(page, PAGE, note, '1its source')
  await expect(blockRow(page, GS1).getByRole('link', { name: 'Footnote 1' })).toBeVisible()
})

test('/duplicate adds a second block with the just-typed text @editor', async ({ page }) => {
  await replaceEditorText(page, 'copy this line')
  await runSlashCommand(page, 'duplicate', 'DUPLICATE — Copy this block and its subtree')
  await saveBlock(page, 'Escape')

  // `duplicateBlock` reloads the page from the backend, so both rows are read back.
  await expect(
    page.locator('[data-testid="block-static"]').filter({ hasText: 'copy this line' }),
  ).toHaveCount(2)
})

test('a used command leads the empty-query menu in a Recent group @editor', async ({ page }) => {
  await runSlashCommand(page, 'quote', 'QUOTE — Insert blockquote')

  const list = await typeSlashCommand(page, '')
  const recent = list.getByRole('group').first()
  await expect(recent).toHaveAccessibleName('Recent')
  await expect(recent.getByRole('option')).toHaveText(['QUOTE — Insert blockquote'])
})
