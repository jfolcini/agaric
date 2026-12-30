// @real-backend
/**
 * Advanced query happy paths: a nested AND / OR / NOT tree built from
 * filter leaves, and the controls bar's full-text term plus a sort key, on the
 * real backend (the spec is in `REAL_BACKEND_SPECS`), so a builder or controls
 * regression shows up as a wrong result list here.
 *
 * Seed ids pointer: `SEED_IDS` in `src/lib/tauri-mock/seed.ts`.
 */
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { openQueryForm } from './domain'
import {
  chooseSelectOption,
  expect,
  navigateToView,
  pickFilterRow,
  seedSearchBlocks,
  test,
  waitForBoot,
} from './helpers'

const TAG_WORK = SEED_IDS.TAG_WORK

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

async function addTagLeaf(page: Page, group: Locator, tag: string): Promise<void> {
  const pop = await pickFilterRow(page, 'Tag', group)
  await pop.getByRole('option', { name: tag, exact: true }).click()
  await expect(group.getByRole('group', { name: `tag: ${tag}`, exact: true })).toBeVisible()
}

function resultRows(page: Page): Locator {
  return page.getByRole('list', { name: 'Query results' }).getByRole('listitem')
}

test('a nested AND / OR / NOT tree returns exactly the blocks it selects @search', async ({
  page,
}) => {
  // Tagged `work` but DONE: only the NOT leaf can drop it.
  await seedSearchBlocks(page, [
    { content: 'Archived work task', todo: 'DONE', tagIds: [TAG_WORK] },
  ])
  await navigateToView(page, 'Advanced query')

  // The empty builder matches the whole space, so both blocks the tree must
  // drop are in the result set before it is built.
  await expect(resultRows(page).filter({ hasText: 'Archived work task' })).toHaveCount(1)
  await expect(resultRows(page).filter({ hasText: 'Review pull requests' })).toHaveCount(1)

  const root = page.getByRole('group', { name: 'Filter', exact: true })
  const statePop = await pickFilterRow(page, 'State', root)
  await statePop.getByRole('checkbox', { name: 'DONE', exact: true }).click()
  await statePop.getByRole('button', { name: 'Add', exact: true }).click()
  const stateLeaf = root
    .getByTestId('filter-group-leaf')
    .filter({ has: page.getByRole('group', { name: 'state: DONE', exact: true }) })
  await stateLeaf.getByRole('button', { name: 'NOT', exact: true }).click()
  await expect(stateLeaf.getByRole('button', { name: 'NOT', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )

  await root.getByRole('button', { name: 'Add group', exact: true }).click()
  const anyGroup = root.getByRole('group', { name: 'Filter group', exact: true })
  // One border width all round (docs/ux/design-tokens.md, Radius).
  await expect(anyGroup).toHaveCSS('border-left-width', '1px')
  await anyGroup.getByRole('radio', { name: 'Any', exact: true }).click()
  await addTagLeaf(page, anyGroup, 'work')
  await addTagLeaf(page, anyGroup, 'personal')

  // (tag work OR tag personal) AND NOT state DONE, newest block id first.
  // "Review pull requests" (untagged) fails the OR group; "Archived work task"
  // (work, DONE) fails the NOT leaf.
  await expect(resultRows(page)).toHaveText([
    /Weekly standup notes/,
    /Fix login bug/,
    /Ship v2\.0 release/,
    /Buy groceries/,
    /Try tagging blocks/, // types both tags in its text
  ])
})

test('a group just added to an Any query changes nothing until it has a condition @search', async ({
  page,
}) => {
  await navigateToView(page, 'Advanced query')
  const root = page.getByRole('group', { name: 'Filter', exact: true })
  await addTagLeaf(page, root, 'work')
  const work = [/Weekly standup/, /Fix login bug/, /Ship v2\.0 release/, /Try tagging blocks/]
  await expect(resultRows(page)).toHaveText(work)

  await root.getByRole('button', { name: 'Add group', exact: true }).click()
  const group = root.getByRole('group', { name: 'Filter group', exact: true })
  await root.getByRole('radio', { name: 'Any', exact: true }).first().click()
  // The next answer to arrive: with the sort it is the group's, had it asked for one.
  await page.getByRole('button', { name: 'Add sort', exact: true }).click()
  await chooseSelectOption(page, 'Sort field', 'Created')
  await expect(page.getByTestId('advanced-query-summary')).toContainText('sorted by')
  await expect(page.locator('.advanced-query-results [aria-busy="true"]')).toHaveCount(0)
  await expect(resultRows(page)).toHaveCount(work.length)
  await expect(group).toContainText('No conditions yet: this group changes nothing')

  await addTagLeaf(page, group, 'personal')
  await expect(resultRows(page).filter({ hasText: 'Buy groceries' })).toHaveCount(1)
})

test('a full-text term narrows the results and a sort key orders them @search', async ({
  page,
}) => {
  // The sort picker offers no due-date column (`SORT_COLUMNS` in
  // QueryControlsBar.tsx), so priority is the order under test. Equal-length
  // texts tie on relevance, so neither the unsorted order (id descending) nor
  // creation order matches priority order.
  await seedSearchBlocks(page, [
    { content: 'Quokka one', priority: '2' },
    { content: 'Quokka two', priority: '1' },
    { content: 'Quokka six', priority: '3' },
  ])
  await navigateToView(page, 'Advanced query')

  await page.getByRole('searchbox', { name: 'Full-text search' }).fill('quokka')
  await expect(page.getByTestId('advanced-query-total')).toHaveText('3 matching blocks')

  await page.getByRole('button', { name: 'Add sort', exact: true }).click()
  await chooseSelectOption(page, 'Sort field', 'Priority')

  await expect(resultRows(page)).toHaveText([/Quokka two/, /Quokka one/, /Quokka six/])
})

test('a two-character full-text term is found alone and beside a longer word (#6752) @search', async ({
  page,
}) => {
  await seedSearchBlocks(page, [
    { content: 'ink qz pod' },
    { content: 'owl qz hen' },
    { content: 'owl fig hen' },
  ])
  await navigateToView(page, 'Advanced query')
  const term = page.getByRole('searchbox', { name: 'Full-text search' })
  const total = page.getByTestId('advanced-query-total')
  await expect(async () => {
    await navigateToView(page, 'Journal')
    await navigateToView(page, 'Advanced query')
    // From the second pass the term has run, and the form opens folded.
    await openQueryForm(page)
    await term.fill('qz')
    await expect(total).toHaveText('2 matching blocks', { timeout: 2_000 })
  }).toPass()
  await expect(resultRows(page)).toHaveText([/owl qz hen|ink qz pod/, /owl qz hen|ink qz pod/])
  await term.fill('owl qz')
  await expect(total).toHaveText('1 matching block')
  await expect(resultRows(page)).toHaveText([/owl qz hen/])
})

test('an empty query leaves out template pages and their placeholder blocks @search', async ({
  page,
}) => {
  // The seeded "Meeting Notes Template" page is a template whose blocks
  // are placeholders, not notes; the agenda already leaves them out.
  await navigateToView(page, 'Advanced query')

  await expect(resultRows(page).filter({ hasText: 'Review pull requests' })).toHaveCount(1)
  await expect(resultRows(page).filter({ hasText: 'Action items for' })).toHaveCount(0)
  await expect(resultRows(page).filter({ hasText: 'Meeting Notes Template' })).toHaveCount(0)
})
