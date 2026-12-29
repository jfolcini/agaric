// @real-backend
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeSuggestionList,
  expect,
  focusBlock,
  focusBlockById,
  ipc,
  openPage,
  pasteText,
  reopenPage,
  replaceEditorText,
  test,
  waitForBoot,
} from './helpers'

/**
 * Leaving a block in block mode commits every kind of metadata typed into it,
 * as page mode does: the task marker, the `key:: value` line and the `#name`
 * all on the one leave, not one kind per leave. Read back from the backend
 * after navigating away and back.
 */

const PAGE = 'Getting Started'
const TAG_REF = /^call mom #\[([0-9A-Z]{26})\]$/

interface BlockRow {
  content: string
  todo_state: string | null
}

interface PropertyRow {
  key: string
  value_text: string | null
}

interface TagRow {
  tag_id: string
  name: string
}

test('a task marker, a property line and a tag typed in a block all commit on one leave @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, PAGE)
  const first = await focusBlock(page, 0)
  await first.press('End')
  await first.press('Enter')
  const editor = page.locator('[data-testid="block-editor"] [contenteditable="true"]')
  await expect(editor.locator('p.is-editor-empty')).toBeVisible()
  const blockId = (await page
    .locator('[data-testid="block-editor"]')
    .getAttribute('data-block-id')) as string

  // A pasted task line keeps its marker in the text until the block is left.
  await pasteText(editor, '- [ ] call mom')
  await expect(editor.locator('p[data-todo-state="TODO"]')).toBeVisible()
  await page.keyboard.type(' #work', { delay: 30 })
  // Escape closes the tag picker; pressed before the picker shows, it leaves the block.
  await expect(activeSuggestionList(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(editor.locator('[data-testid="tag-ref-chip"]')).toHaveCount(0)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('status:: done', { delay: 30 })
  await expect(editor).toContainText('status:: done')

  // Leave it for the block above.
  await focusBlock(page, 0)

  const block = () => ipc<BlockRow>(page, 'get_block', { blockId })
  await expect.poll(async () => (await block()).content).toMatch(TAG_REF)

  await reopenPage(page, PAGE)
  const row = page.locator(`[data-testid="sortable-block"][data-block-id="${blockId}"]`)
  await expect(row.getByTestId('task-checkbox-todo')).toBeVisible()
  await expect(row.getByTestId('property-chip').filter({ hasText: 'done' })).toBeVisible()

  const stored = await block()
  expect(stored.todo_state).toBe('TODO')
  const [, tagId] = TAG_REF.exec(stored.content) as RegExpExecArray
  const tags = await ipc<TagRow[]>(page, 'list_all_tags_in_space', {
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
  })
  expect(tags.find((tag) => tag.tag_id === tagId)?.name).toBe('work')
  const properties = await ipc<PropertyRow[]>(page, 'get_properties', { blockId })
  expect(properties.find((prop) => prop.key === 'status')?.value_text).toBe('done')
})

// A leave that commits a property line used to write its text only once the
// property was set; a block reopened before that mounted the old text, and the
// next save wrote it over the reword.
test('a reword left with a property line survives reopening the block before the property is set @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, PAGE)
  // `set_property` answers only when the test lets it.
  await page.evaluate(() => {
    const w = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => Promise<unknown> }
      __releaseSetProperty: () => void
    }
    const internals = w.__TAURI_INTERNALS__
    const invoke = internals.invoke.bind(internals)
    const released = new Promise<void>((resolve) => {
      w.__releaseSetProperty = resolve
    })
    internals.invoke = async (cmd, ...rest) => {
      if (cmd === 'set_property') await released
      return invoke(cmd, ...rest)
    }
  })

  const editor = await focusBlock(page, 0)
  const blockId = (await page
    .locator('[data-testid="block-editor"]')
    .getAttribute('data-block-id')) as string
  await replaceEditorText(page, 'reworded text')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('size:: big', { delay: 30 })
  await expect(editor).toContainText('size:: big')
  await page.keyboard.press('Escape')

  const row = page.locator(`[data-testid="sortable-block"][data-block-id="${blockId}"]`)
  await expect(row.getByTestId('block-static')).toHaveText('reworded text')
  const reopened = await focusBlockById(page, blockId)
  await expect(reopened).toHaveText('reworded text')
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' X', { delay: 30 })
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    ;(window as unknown as { __releaseSetProperty: () => void }).__releaseSetProperty()
  })

  const block = () => ipc<BlockRow>(page, 'get_block', { blockId })
  await expect.poll(async () => (await block()).content).toBe('reworded text X')
  await expect
    .poll(async () => {
      const properties = await ipc<PropertyRow[]>(page, 'get_properties', { blockId })
      return properties.find((prop) => prop.key === 'size')?.value_text
    })
    .toBe('big')
  await reopenPage(page, PAGE)
  await expect(row.getByTestId('block-static')).toHaveText('reworded text X')
})

test('a due date typed as a property shows its chip the moment the block is left @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, PAGE)
  await focusBlockById(page, SEED_IDS.BLOCK_GS_2)
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('due-date:: 2027-03-15', { delay: 30 })
  await page.keyboard.press('Escape')

  const row = page.locator(`[data-testid="sortable-block"][data-block-id="${SEED_IDS.BLOCK_GS_2}"]`)
  await expect(row.locator('.due-date-chip')).toContainText('Mar 15')
  await reopenPage(page, PAGE)
  await expect(row.locator('.due-date-chip')).toContainText('Mar 15')
})
