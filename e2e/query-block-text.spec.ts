// @real-backend
import type { Locator, Page } from '@playwright/test'

import {
  expect,
  focusBlock,
  openPage,
  pickFilterRow,
  reopenPage,
  replaceEditorText,
  saveBlock,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

/**
 * A query block written in the search box's syntax: the text runs on
 * the query engine and stays the text as typed. A block that reads as the
 * older query text keeps its results.
 *
 * Seed (`src/lib/tauri-mock/seed.ts`): the tag `work` is attached to
 * BLOCK_PROJ_1 ("Ship v2.0 release", TODO), BLOCK_PROJ_2 ("Fix login bug",
 * DOING) and BLOCK_MTG_1 ("Weekly standup notes"); BLOCK_GS_4 writes it inline.
 */

const PAGE = 'Getting Started'

/** Make the first block of the page the query `text`; returns its result widget. */
async function writeQuery(page: Page, text: string): Promise<Locator> {
  await focusBlock(page)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type(`{{query ${text}}}`, { delay: 20 })
  await saveBlock(page)
  return page
    .locator('[data-testid="sortable-block"]')
    .first()
    .locator('[data-testid="query-result"]')
}

test.describe('Query blocks in the search syntax @editor @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, PAGE)
  })

  test('runs, and holds the text as typed after navigating away and back', async ({ page }) => {
    const result = await writeQuery(page, 'tag:#work state:TODO')
    const items = result.getByTestId('query-result-item')
    await expect(result).toContainText('1 result')
    await expect(items).toHaveText([/Ship v2\.0 release/])

    await reopenPage(page, PAGE)
    await expect(result).toContainText('1 result')
    await expect(items).toHaveText([/Ship v2\.0 release/])
    // A click on the header edits the block.
    await result.getByText('state:TODO', { exact: true }).click()
    await expect(page.locator('[data-testid="block-editor"] [contenteditable="true"]')).toHaveText(
      '{{query tag:#work state:TODO}}',
    )
  })

  test('a token the parser refuses shows the error naming it', async ({ page }) => {
    const result = await writeQuery(page, 'state:TODO due:<2026-0')
    const alert = result.getByRole('alert')
    await expect(alert).toContainText('due:<2026-0')
    await expect(result.getByTestId('query-result-item')).toHaveCount(0)
    await alert.getByRole('button', { name: 'Edit query' }).click()
    await expect(page.locator('[data-testid="block-editor"] [contenteditable="true"]')).toHaveText(
      '{{query state:TODO due:<2026-0}}',
    )
  })

  // What the search box runs, a query block runs.
  test('runs free text, a page name, under: and a relative date', async ({ page }) => {
    // The block writes the tag inline: `tag:` finds it, and `under:` too.
    await expect(
      (await writeQuery(page, 'tag:#work tagging')).getByTestId('query-result-item'),
    ).toHaveText([/Try tagging blocks/])
    await expect(
      (await writeQuery(page, 'under:#work tagging')).getByTestId('query-result-item'),
    ).toHaveText([/Try tagging blocks/])

    // The seed's overdue task is due yesterday, whatever day this runs.
    await expect(
      (await writeQuery(page, 'state:TODO due:overdue')).getByTestId('query-result-item'),
    ).toHaveText([/Submit report/])

    // The block that looks for a word holds it too, and is no result of its own.
    await expect(
      (await writeQuery(page, 'standup notes')).getByTestId('query-result-item'),
    ).toHaveText([/Weekly standup notes/, /Morning standup notes/])

    // Free text narrowed to a page: the one block on Meetings holding the word.
    const result = await writeQuery(page, 'path:Meetings standup')
    const items = result.getByTestId('query-result-item')
    await expect(items).toHaveText([/Weekly standup notes/])

    await reopenPage(page, PAGE)
    await expect(items).toHaveText([/Weekly standup notes/])
    await result.getByText('path:Meetings', { exact: true }).click()
    await expect(page.locator('[data-testid="block-editor"] [contenteditable="true"]')).toHaveText(
      '{{query path:Meetings standup}}',
    )
  })

  // OR between filters, the implicit AND binding tighter.
  test('runs an OR of filters, holds it, and the builder reopens it as its groups', async ({
    page,
  }) => {
    const result = await writeQuery(page, 'state:TODO tag:#work OR state:DONE')
    const items = result.getByTestId('query-result-item')
    const expected = [/Update dependencies/, /Ship v2\.0 release/, /Write documentation/]
    await expect(items).toHaveText(expected)

    await reopenPage(page, PAGE)
    await expect(items).toHaveText(expected)
    await result.getByRole('button', { name: 'Edit query' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByTestId('advanced-filter-count')).toHaveText('3 filters')
    await dialog.getByRole('button', { name: 'Update query' }).click()
    await expect(items).toHaveText(expected)
  })

  test('the builder leaves a text it has no control for to the block', async ({ page }) => {
    const result = await writeQuery(page, 'state:TODO standup')
    await result.getByRole('button', { name: 'Edit query' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('It can only be edited as text')
    await expect(dialog.getByRole('button', { name: /query$/ })).toBeDisabled()
  })

  test('the older text still matches tags by name prefix, inline ones too', async ({ page }) => {
    // `tag:work` without `#` reads as the older text: the three blocks the tag
    // is attached to and the one naming it inline. `tag:#work`, the search
    // syntax, lists the same four, newest first.
    const legacy = await writeQuery(page, 'tag:work')
    await expect(legacy).toContainText('4 results')

    const search = await writeQuery(page, 'tag:#work')
    await expect(search).toContainText('4 results')
    await expect(search.getByTestId('query-result-item')).toHaveText([
      /Weekly standup notes/,
      /Fix login bug/,
      /Ship v2\.0 release/,
      /Try tagging blocks/,
    ])
  })

  test('the builder saves an AND of filters as text, and reopens it', async ({ page }) => {
    await focusBlock(page)
    await replaceEditorText(page, '')
    await typeSlashCommand(page, 'query')
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('tab', { name: 'Advanced', exact: true }).click()
    const root = dialog.getByRole('group', { name: 'Filter', exact: true })
    const state = await pickFilterRow(page, 'State', root)
    await state.getByRole('checkbox', { name: 'TODO', exact: true }).click()
    await state.getByRole('button', { name: 'Add', exact: true }).click()
    const tag = await pickFilterRow(page, 'Tag', root)
    await tag.getByRole('option', { name: 'work', exact: true }).click()
    await dialog.getByRole('button', { name: 'Insert query' }).click()

    const result = page
      .locator('[data-testid="sortable-block"]')
      .first()
      .locator('[data-testid="query-result"]')
    const items = result.getByTestId('query-result-item')
    await expect(items).toHaveText([/Ship v2\.0 release/])

    await reopenPage(page, PAGE)
    await expect(items).toHaveText([/Ship v2\.0 release/])
    await result.getByRole('button', { name: 'Edit query' }).click()
    await expect(page.getByRole('dialog').getByTestId('advanced-filter-count')).toHaveText(
      '2 filters',
    )
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()

    // The block holds the text, its tag a chip (which draws its own `#`).
    await result.getByText('state:TODO', { exact: true }).click()
    await expect(page.locator('[data-testid="block-editor"] [contenteditable="true"]')).toHaveText(
      '{{query state:TODO work}}',
    )
  })
})
