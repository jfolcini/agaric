/**
 * A page lists what its blocks link to, under the page each target
 * lives on, and a row jumps to the linking block. The section shows only while
 * the page links somewhere, its header counts the links, and a save that adds
 * or drops a `[[page]]` link or a `((block))` ref updates it in place.
 *
 * Seed (`src/lib/tauri-mock/seed.ts`): GS_2, on "Getting Started", links to
 * "Quick Notes"; QN_1, on "Quick Notes", links back. GS_1 is "Welcome to
 * Agaric! …". The tests that need a page linking nowhere make their own.
 */

import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeSuggestionList,
  expect,
  focusBlock,
  focusBlockById,
  ipc,
  openPage,
  reopenPage,
  replaceEditorText,
  saveBlock,
  seedSearchBlocks,
  settleBackend,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const ISLAND = 'Outgoing island'

const section = (page: Page) => page.getByTestId('outgoing-links')
const header = (page: Page) => section(page).locator('.outgoing-links-header')
const referencesLabel = (page: Page) =>
  page.locator('.page-references').getByRole('heading', { name: 'References' })
const group = (page: Page, title: string) =>
  section(page).getByRole('list', { name: `Links to ${title}` })

/** A page of `contents`, one block each, in Personal; returns the block ids. */
async function seedPage(page: Page, title: string, contents: string[]): Promise<string[]> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  const ids: string[] = []
  for (const content of contents) {
    const row = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: pageId,
      index: null,
      scope: SCOPE,
      blockId: null,
    })
    ids.push(row.id)
  }
  await settleBackend(page)
  return ids
}

/** Type `query` after `opener` at the end of the edited block, and pick the first suggestion. */
async function pickLink(page: Page, opener: '[[' | '((', query: string): Promise<void> {
  await page.keyboard.press('End')
  await page.keyboard.type(` ${opener}${query}`, { delay: 30 })
  await expect(
    activeSuggestionList(page).locator('[data-testid="suggestion-item"]').first(),
  ).toBeVisible()
  await page.keyboard.press('Enter')
  // Picked: the picker waits for the results of the last letter typed, and has the keys till then.
  await expect(activeSuggestionList(page)).toHaveCount(0)
}

async function expand(page: Page): Promise<void> {
  await header(page).click()
  await expect(header(page)).toHaveAttribute('aria-expanded', 'true')
}

test.describe('Outgoing links @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a page that links nowhere shows none, and a typed page link brings the section with its count', async ({
    page,
  }) => {
    await seedPage(page, ISLAND, ['Nothing links from here yet.'])
    await openPage(page, ISLAND)
    await expect(page.getByText('Nothing links from here yet.')).toBeVisible()
    // Nothing links here or mentions it either, so the References group is gone too.
    await expect(section(page)).toHaveCount(0)
    await expect(page.getByTestId('linked-references')).toHaveCount(0)
    await expect(referencesLabel(page)).toBeHidden()

    await focusBlock(page, 0)
    await pickLink(page, '[[', 'Projects')
    await saveBlock(page, 'Escape')

    await expect(header(page)).toHaveText('Outgoing links 1')
    await expect(header(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(referencesLabel(page)).toBeVisible()
    await expand(page)
    await expect(group(page, 'Projects').getByRole('button')).toHaveCount(1)
    await expect(group(page, 'Projects')).toContainText('Nothing links from here yet.')

    await reopenPage(page, ISLAND)
    await expect(header(page)).toHaveText('Outgoing links 1')
  })

  test('a typed block ref counts, and lists under the page its target lives on', async ({
    page,
  }) => {
    await seedPage(page, ISLAND, ['Quoting the first line'])
    await openPage(page, ISLAND)
    await expect(page.getByText('Quoting the first line')).toBeVisible()
    await expect(section(page)).toHaveCount(0)

    await focusBlock(page, 0)
    await pickLink(page, '((', 'Welcome')
    await saveBlock(page, 'Escape')

    await expect(header(page)).toHaveText('Outgoing links 1')
    await expand(page)
    const toGettingStarted = group(page, 'Getting Started')
    await expect(toGettingStarted.getByRole('button')).toHaveCount(1)
    await expect(toGettingStarted).toContainText('Quoting the first line')

    await reopenPage(page, ISLAND)
    await expect(header(page)).toHaveText('Outgoing links 1')
  })

  test('a second link updates the open section’s count and rows, and survives a revisit', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')
    await expect(header(page)).toHaveText('Outgoing links 1')
    await expand(page)
    await expect(group(page, 'Quick Notes').getByRole('button')).toHaveCount(1)
    await expect(group(page, 'Projects')).toHaveCount(0)

    await focusBlockById(page, SEED_IDS.BLOCK_GS_3)
    await pickLink(page, '[[', 'Projects')
    await saveBlock(page, 'Escape')

    await expect(header(page)).toHaveText('Outgoing links 2')
    await expect(group(page, 'Projects').getByRole('button')).toHaveCount(1)
    await expect(group(page, 'Quick Notes').getByRole('button')).toHaveCount(1)

    await reopenPage(page, 'Getting Started')
    await expect(header(page)).toHaveText('Outgoing links 2')
  })

  test('removing the last link hides the section, the References heading with it', async ({
    page,
  }) => {
    const [blockId] = await seedPage(page, ISLAND, [`Plans live in [[${SEED_IDS.PAGE_PROJECTS}]]`])
    await openPage(page, ISLAND)
    await expect(header(page)).toHaveText('Outgoing links 1')
    await expand(page)
    await expect(group(page, 'Projects').getByRole('button')).toHaveCount(1)
    await expect(referencesLabel(page)).toBeVisible()

    await focusBlockById(page, blockId as string)
    await replaceEditorText(page, 'Plans live nowhere now.')
    await saveBlock(page, 'Escape')

    await expect(page.getByText('Plans live nowhere now.')).toBeVisible()
    await expect(section(page)).toHaveCount(0)
    await expect(referencesLabel(page)).toBeHidden()

    await reopenPage(page, ISLAND)
    await expect(page.getByText('Plans live nowhere now.')).toBeVisible()
    await expect(section(page)).toHaveCount(0)
  })

  test('the kind toggle narrows the rows and the count to page links or block refs', async ({
    page,
  }) => {
    // Six links, from which the toggle shows.
    await seedPage(page, ISLAND, [
      ...Array.from({ length: 4 }, () => `Plans live in [[${SEED_IDS.PAGE_PROJECTS}]]`),
      ...Array.from({ length: 2 }, () => `Quoting ((${SEED_IDS.BLOCK_GS_1}))`),
    ])
    await openPage(page, ISLAND)
    await expect(header(page)).toHaveText('Outgoing links 6')
    await expand(page)
    const kinds = section(page).getByRole('radiogroup', {
      name: 'Filter by link kind',
      exact: true,
    })
    await expect(group(page, 'Projects').getByRole('button')).toHaveCount(4)
    await expect(group(page, 'Getting Started').getByRole('button')).toHaveCount(2)

    await kinds.getByRole('radio', { name: 'Page links', exact: true }).click()
    await expect(header(page)).toHaveText('Outgoing links 4')
    await expect(group(page, 'Projects').getByRole('button')).toHaveCount(4)
    await expect(group(page, 'Getting Started')).toHaveCount(0)

    await kinds.getByRole('radio', { name: 'Block refs', exact: true }).click()
    await expect(header(page)).toHaveText('Outgoing links 2')
    await expect(group(page, 'Getting Started').getByRole('button')).toHaveCount(2)
    await expect(group(page, 'Projects')).toHaveCount(0)

    await kinds.getByRole('radio', { name: 'All', exact: true }).click()
    await expect(header(page)).toHaveText('Outgoing links 6')
  })

  test('a link to a trashed page groups under Unresolved, with no link to open', async ({
    page,
  }) => {
    const doomed = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: 'Doomed target',
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    await seedPage(page, ISLAND, [
      `Once pointed at [[${doomed}]]`,
      `Plans live in [[${SEED_IDS.PAGE_PROJECTS}]]`,
    ])
    await ipc(page, 'delete_block', { blockId: doomed })
    await settleBackend(page)

    await openPage(page, ISLAND)
    await expect(header(page)).toHaveText('Outgoing links 2')
    await expand(page)
    const unresolved = group(page, 'Unresolved')
    await expect(unresolved.getByRole('button')).toHaveCount(1)
    await expect(unresolved).toContainText('Once pointed at')
    const groupHeader = (title: string) =>
      section(page).locator('.outgoing-links-group-header', { hasText: title })
    // Unresolved groups last; a resolved group's title opens its page.
    await expect(section(page).locator('.outgoing-links-group-header')).toHaveText([
      /^Projects/,
      /^Unresolved/,
    ])
    await expect(groupHeader('Projects').getByRole('link', { name: 'Projects' })).toHaveCount(1)
    await expect(groupHeader('Unresolved').getByRole('link')).toHaveCount(0)
  })

  test('a row jumps to the linking block', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await expand(page)
    await group(page, 'Quick Notes').getByRole('button').click()
    await expect(
      page.locator(`[data-block-id="${SEED_IDS.BLOCK_GS_2}"] [contenteditable="true"]`),
    ).toBeFocused()
  })

  test('another page opens the section collapsed, on every kind', async ({ page }) => {
    // The link kinds show from six links up, on both pages.
    const more = (parentId: string, target: string) =>
      Array.from({ length: 5 }, (_, i) => ({ content: `More ${i} [[${target}]]`, parentId }))
    await seedSearchBlocks(page, [
      ...more(SEED_IDS.PAGE_GETTING_STARTED, SEED_IDS.PAGE_PROJECTS),
      ...more(SEED_IDS.PAGE_QUICK_NOTES, SEED_IDS.PAGE_MEETINGS),
    ])
    await openPage(page, 'Getting Started')
    await expand(page)
    await section(page)
      .getByRole('radiogroup', { name: 'Filter by link kind', exact: true })
      .getByRole('radio', { name: 'Block refs', exact: true })
      .click()
    await expect(group(page, 'Quick Notes')).toHaveCount(0)

    // Quick Notes links back to Getting Started, so it has a section of its own.
    await page.locator('[data-testid="block-link-chip"]', { hasText: 'Quick Notes' }).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')
    await expect(header(page)).toHaveText('Outgoing links 6')
    await expect(header(page)).toHaveAttribute('aria-expanded', 'false')
    await expand(page)
    await expect(
      section(page)
        .getByRole('radiogroup', { name: 'Filter by link kind', exact: true })
        .getByRole('radio', { name: 'All', exact: true }),
    ).toBeChecked()
    await expect(group(page, 'Getting Started').getByRole('button')).toHaveCount(1)
  })
})

/** A day of this month other than today, so the date picker opens on its month. */
function otherDayThisMonth(): string {
  const d = new Date()
  d.setDate(d.getDate() === 1 ? 2 : d.getDate() - 1)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

test.describe('Outgoing links on a journal day @journal @editor', () => {
  test('a /date link lists under the day it is on, and the linked day lists it back', async ({
    page,
  }) => {
    const target = otherDayThisMonth()
    await waitForBoot(page)
    await page.getByRole('tab', { name: 'Daily view' }).click()
    await expect(page.getByText('Morning standup notes go here')).toBeVisible()
    await expect(section(page)).toHaveCount(0)

    await focusBlockById(page, SEED_IDS.BLOCK_DAILY_1)
    await typeSlashCommand(page, 'date')
    await page.keyboard.press('Enter')
    const popup = page.getByTestId('date-picker-popup')
    await expect(popup).toBeVisible()
    await popup.locator(`[role="gridcell"][data-day="${target}"] button`).click()
    await expect(popup).toBeHidden()
    await expect(page.locator('[data-testid="block-link-chip"]', { hasText: target })).toBeVisible()
    await saveBlock(page, 'Escape')

    await expect(header(page)).toHaveText('Outgoing links 1')
    await expand(page)
    await expect(group(page, target)).toContainText('Morning standup notes go here')

    // The group's title, the day in the journal's format, opens the linked day,
    // whose incoming links list the block.
    await section(page).locator('.outgoing-links-group-header').getByRole('link').click()
    await expect(page.getByTestId('linked-references')).toContainText(
      'Morning standup notes go here',
    )

    await page.getByRole('button', { name: 'Go to today', exact: true }).click()
    await expect(page.getByText('Morning standup notes go here')).toBeVisible()
    await expect(header(page)).toHaveText('Outgoing links 1')
  })
})
