// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activePopover,
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  saveBlock,
  test,
  waitForBoot,
} from './helpers'

/**
 * A tag's page lists what the tag is on: the pages tagged with it and the
 * blocks tagged with it directly, attached or written inline as `#idea`. A
 * block that only inherits the tag, from its page or from a tagged ancestor
 * block, is not listed. The Tags list counts the same set.
 *
 * Seeded through the mock IPC, then tagged through the UI where the UI can:
 *
 *   Tagged Page (page)          idea, from the page header
 *     Under tagged page
 *   Plain Page (page)
 *     Attached                  idea, attached (add_tag)
 *       Under tagged block
 *     Inline                    idea, typed as #idea
 */

const PERSONAL = SEED_IDS.SPACE_PERSONAL

function createPage(page: Page, title: string): Promise<string> {
  return ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: PERSONAL,
  })
}

async function createBlock(page: Page, content: string, parentId: string): Promise<string> {
  const row = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'content',
    content,
    parentId,
    index: null,
    scope: { kind: 'active', space_id: PERSONAL },
    blockId: null,
  })
  return row.id
}

async function openTag(page: Page, name: string): Promise<void> {
  await navigateToView(page, 'Tags')
  await page.getByTestId(`tag-item-${name}`).click()
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(name)
}

test.describe('A tag page lists what the tag is on @pages @editor @search', () => {
  test('pages and directly tagged blocks, not blocks that inherit the tag', async ({ page }) => {
    await waitForBoot(page)
    const taggedPage = await createPage(page, 'Tagged Page')
    await createBlock(page, 'Under tagged page', taggedPage)
    const plainPage = await createPage(page, 'Plain Page')
    const attached = await createBlock(page, 'Attached', plainPage)
    await createBlock(page, 'Under tagged block', attached)
    const inline = await createBlock(page, 'Inline', plainPage)
    const tags = await ipc<{ tag_id: string; name: string }[]>(page, 'list_all_tags_in_space', {
      scope: { kind: 'active', space_id: PERSONAL },
    })
    const idea = tags.find((t) => t.name === 'idea')?.tag_id as string
    await ipc(page, 'add_tag', { blockId: attached, tagId: idea })

    await openPage(page, 'Tagged Page')
    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Add tag', exact: true }).click()
    await activePopover(page).getByLabel('Search tags').fill('idea')
    await activePopover(page).getByRole('button', { name: 'idea', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Remove tag idea', exact: true })).toBeVisible()

    await openPage(page, 'Plain Page')
    const editor = await focusBlockById(page, inline)
    await editor.press('End')
    await page.keyboard.type(' #idea ', { delay: 30 })
    await expect(editor.getByTestId('tag-ref-chip')).toHaveCount(1)
    await saveBlock(page)

    await navigateToView(page, 'Tags')
    // The Tags list counts the tagged page and the two tagged blocks.
    await expect(page.getByTestId('tag-item-idea')).toHaveText('idea3')
    await openTag(page, 'idea')

    const pages = page.getByRole('region', { name: 'Pages', exact: true })
    const blocks = page.getByRole('region', { name: 'Blocks', exact: true })
    await expect(pages.getByRole('listitem')).toHaveText(['Tagged Page'])
    // Newest first: the inline block was created after the attached one.
    await expect(blocks.locator('[data-backlink-item]')).toHaveText([/^Inline/, 'Attached'])
    await expect(blocks.getByRole('link', { name: 'Plain Page', exact: true })).toBeVisible()
    // Under the heading, the page's chevron starts where the heading does.
    const heading = await blocks.getByRole('heading', { name: 'Blocks' }).boundingBox()
    const chevron = await blocks.locator('[data-slot="chevron-toggle"]').first().boundingBox()
    expect(Math.abs((chevron?.x ?? 0) - (heading?.x ?? 0))).toBeLessThanOrEqual(1)
    await expect(blocks.getByText('Under tagged page')).toHaveCount(0)
    await expect(blocks.getByText('Under tagged block')).toHaveCount(0)
    await expect(blocks.getByText('Tagged Page')).toHaveCount(0)

    await blocks.locator(`[data-backlink-item="${attached}"]`).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Plain Page')
    await expect(page.locator(`[data-block-id="${attached}"]`).first()).toBeVisible()
  })

  test('expands a tagged block, and searches everything under the tag', async ({ page }) => {
    await waitForBoot(page)
    const tags = await ipc<{ tag_id: string; name: string }[]>(page, 'list_all_tags_in_space', {
      scope: { kind: 'active', space_id: PERSONAL },
    })
    const idea = tags.find((t) => t.name === 'idea')?.tag_id as string
    const taggedPage = await createPage(page, 'Tagged Page')
    await createBlock(page, 'Under tagged page', taggedPage)
    await ipc(page, 'add_tag', { blockId: taggedPage, tagId: idea })
    const plainPage = await createPage(page, 'Plain Page')
    const attached = await createBlock(page, 'Attached', plainPage)
    await createBlock(page, 'Under tagged block', attached)
    await ipc(page, 'add_tag', { blockId: attached, tagId: idea })
    await createBlock(page, `Inline #[${idea}]`, plainPage)
    await createBlock(page, 'Untagged', plainPage)

    await openTag(page, 'idea')
    const blocks = page.getByRole('region', { name: 'Blocks', exact: true })
    const attachedRow = blocks.locator(`[data-backlink-item="${attached}"]`)
    await attachedRow.getByRole('button', { name: 'Show child blocks' }).click()
    await expect(attachedRow.getByText('Under tagged block')).toBeVisible()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('idea')

    await page.getByRole('button', { name: 'Search everything under #idea' }).click()
    await expect(page.getByPlaceholder('Search blocks...')).toHaveValue('under:#idea')
    const results = page.getByTestId('search-result-region').getByRole('option')
    // The tagged page, the attached and the inline block, and the two blocks
    // that only inherit the tag, the first from its page.
    await expect(results).toHaveCount(5)
    for (const text of ['Tagged Page', 'Under tagged page', 'Attached', 'Under tagged block']) {
      await expect(results.filter({ hasText: text }).first()).toBeVisible()
    }
    await expect(results.filter({ hasText: 'Untagged' })).toHaveCount(0)
  })

  test('says in one line how to use a tag that nothing carries', async ({ page }) => {
    await waitForBoot(page)
    await openTag(page, 'idea')

    const line = page.getByText('Nothing has this tag yet. Write #idea in a note to use it.')
    await expect(line).toBeVisible()
    await expect(
      page.getByRole('region', { name: 'Pages', exact: true }).getByRole('listitem'),
    ).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'Blocks', exact: true })).toHaveCount(0)

    // Written so in a note, it is on that note.
    await openPage(page, 'Meetings')
    const editor = await focusBlockById(page, SEED_IDS.BLOCK_MTG_1)
    await editor.press('End')
    await page.keyboard.type(' #idea ', { delay: 30 })
    await expect(editor.getByTestId('tag-ref-chip')).toHaveCount(1)
    await saveBlock(page)
    await openTag(page, 'idea')
    await expect(
      page
        .getByRole('region', { name: 'Blocks', exact: true })
        .locator(`[data-backlink-item="${SEED_IDS.BLOCK_MTG_1}"]`),
    ).toBeVisible()
    await expect(line).toHaveCount(0)
  })

  test('beside the page of a tagged block, in the side pane, follows what is written there', async ({
    page,
  }) => {
    await waitForBoot(page)
    await openPage(page, 'Meetings')
    const editor = await focusBlockById(page, SEED_IDS.BLOCK_MTG_1)
    await editor.press('End')
    await page.keyboard.type(' #idea ', { delay: 30 })
    await expect(editor.getByTestId('tag-ref-chip')).toHaveCount(1)
    // Enter would open a blank line, and its removal is a change of its own.
    await saveBlock(page, 'Escape')
    await page
      .locator(`#main-content li[data-block-id="${SEED_IDS.BLOCK_MTG_1}"]`)
      .getByTestId('tag-ref-chip')
      .click({ modifiers: ['Shift'] })
    const pane = page.getByRole('complementary', { name: 'Side pane: idea', exact: true })
    const row = pane.locator(`[data-backlink-item="${SEED_IDS.BLOCK_MTG_1}"]`)
    await expect(row).toBeVisible()
    await expect(row).not.toContainText('moved to Friday')

    await (await focusBlockById(page, SEED_IDS.BLOCK_MTG_1)).press('End')
    await page.keyboard.type('moved to Friday')
    await saveBlock(page, 'Escape')
    await expect(row).toContainText('moved to Friday')
  })

  for (const { on, blockId } of [
    { on: 'a page', blockId: SEED_IDS.PAGE_MEETINGS },
    { on: 'blocks only', blockId: SEED_IDS.BLOCK_MTG_1 },
  ])
    test(`a tag on ${on} shows its first row near the top of the window`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await waitForBoot(page)
      const tags = await ipc<{ tag_id: string; name: string }[]>(page, 'list_all_tags_in_space', {
        scope: { kind: 'active', space_id: PERSONAL },
      })
      const idea = tags.find((t) => t.name === 'idea')?.tag_id
      await ipc(page, 'add_tag', { blockId, tagId: idea })
      await openTag(page, 'idea')

      const row = page
        .getByTestId('tagged-items')
        .locator('[data-testid="tagged-page"] li, [data-backlink-item]')
        .first()
      // A list still loading stands above it until it turns out empty.
      await expect.poll(async () => (await row.boundingBox())?.y).toBeLessThanOrEqual(300)
    })

  test('the Tags list count leaves out a template page and its blocks, as the tag page does', async ({
    page,
  }) => {
    await waitForBoot(page)
    const tags = await ipc<{ tag_id: string; name: string }[]>(page, 'list_all_tags_in_space', {
      scope: { kind: 'active', space_id: PERSONAL },
    })
    const idea = tags.find((t) => t.name === 'idea')?.tag_id as string
    const notes = await createPage(page, 'Notes Page')
    const ordinary = await createBlock(page, 'Ordinary', notes)
    await ipc(page, 'add_tag', { blockId: ordinary, tagId: idea })
    const standup = await createPage(page, 'Standup Page')
    const slot = await createBlock(page, 'Slot', standup)
    await ipc(page, 'add_tag', { blockId: slot, tagId: idea })
    await ipc(page, 'add_tag', { blockId: standup, tagId: idea })

    await navigateToView(page, 'Tags')
    await expect(page.getByTestId('tag-item-idea')).toHaveText('idea3')

    await openPage(page, 'Standup Page')
    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await activePopover(page).getByText('Use as template').click()
    await expect(page.getByText('Now a template')).toBeVisible()

    // The badge is the number of rows the tag's page lists.
    await navigateToView(page, 'Tags')
    await expect(page.getByTestId('tag-item-idea')).toHaveText('idea1')
    await openTag(page, 'idea')
    const blocks = page.getByRole('region', { name: 'Blocks', exact: true })
    await expect(blocks.locator('[data-backlink-item]')).toHaveText(['Ordinary'])
    await expect(
      page.getByRole('region', { name: 'Pages', exact: true }).getByRole('listitem'),
    ).toHaveCount(0)
    await expect(page.getByText('Slot')).toHaveCount(0)
  })
})
