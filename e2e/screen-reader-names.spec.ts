/**
 * What a screen reader hears where a page repeats a control or shows a title:
 * each block's handle and checkbox with the block's own text, and the page's
 * title as its heading.
 */
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { attachFile, expect, focusBlock, openPage, test, waitForBoot } from './helpers'

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test('a block names its handle and its checkbox, links by their titles, edited or not @editor @tasks', async ({
  page,
}) => {
  await openPage(page, 'Getting Started')
  // "Use the sidebar to navigate … See [[Quick Notes]] for tips."
  const row = page.getByTestId('sortable-block').nth(1)
  await focusBlock(page, 1)
  await page.keyboard.press('Control+Enter')

  const text =
    'Use the sidebar to navigate between pages, tags, and search. See Quick Notes for tips.'
  const handle = row.getByRole('button', { name: `Reorder block (drag or use keyboard) ${text}` })
  const checkbox = row.getByRole('button', { name: `Task: TODO. Click to cycle. ${text}` })
  await expect(handle).toHaveCount(1)
  await expect(checkbox).toHaveCount(1)

  await page.keyboard.press('Escape')
  await expect(row.getByTestId('block-static')).toBeVisible()
  await expect(handle).toHaveCount(1)
  await expect(checkbox).toHaveCount(1)
})

test('an attachment shown under a block is not part of its handle’s name @editor @attachments', async ({
  page,
}) => {
  await attachFile(page, SEED_IDS.BLOCK_GS_1, 'notes.md', 'text/markdown', '# Release notes')
  await openPage(page, 'Getting Started')
  const row = page.getByTestId('sortable-block').first()
  await expect(row.getByTestId('markdown-attachment-body')).toBeVisible()
  await expect(row.getByTestId('drag-handle')).toHaveAccessibleName(
    'Reorder block (drag or use keyboard) Welcome to Agaric! This is your personal knowledge base.',
  )
})

test('the page title is the heading, and still a text box @pages', async ({ page }) => {
  await openPage(page, 'Getting Started')
  const heading = page.getByRole('heading', { level: 1 })
  await expect(heading).toHaveText('Getting Started')
  await expect(heading.getByRole('textbox', { name: 'Page title' })).toBeVisible()
})
