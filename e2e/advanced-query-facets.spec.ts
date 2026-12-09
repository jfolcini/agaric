/**
 * The Advanced query's block facets in its "Add filter" menu: State, Block
 * type, Due date, Scheduled, Created, Links to and Has parent matching, each
 * driven through its editor. They compile to SQL in the query engine, so the
 * spec runs on the real backend (`REAL_BACKEND_SPECS`). Every block it seeds
 * carries one rare word, and the full-text term confines the results to them,
 * so each filter is checked against an exact row set.
 */
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { openQueryForm } from './domain'
import {
  activePopover,
  expect,
  ipc,
  navigateToView,
  seedSearchBlocks,
  test,
  waitForBoot,
} from './helpers'

const WORD = 'zephyrine'
const ALL = ['notebook', 'alpha', 'beta', 'gamma', 'delta', 'epsilon']
/** A client-chosen block id whose ULID time is 2020-01-01. */
const OLD_BLOCK_ID = '01DXF6DT00E2EFACETCREATED0'
/** Seeded, so the chip's title is in the resolve cache the app preloads at boot. */
const LINK_TARGET = 'Getting Started'

/**
 * Seed, all under one word: a page ("notebook"), a TODO due 2030-01-10
 * ("alpha"), a DONE scheduled 2030-02-01 ("beta"), a block linking to
 * the seeded {@link LINK_TARGET} page ("gamma"), a child of the TODO ("delta"),
 * and a block created in 2020 ("epsilon").
 */
async function seed(page: Page): Promise<void> {
  const space = SEED_IDS.SPACE_PERSONAL
  await ipc(page, 'create_page_in_space', {
    parentId: null,
    content: `${WORD} notebook`,
    spaceId: space,
  })
  await ipc(page, 'create_block', {
    blockType: 'content',
    content: `${WORD} epsilon`,
    parentId: SEED_IDS.PAGE_PROJECTS,
    index: null,
    scope: { kind: 'active', space_id: space },
    blockId: OLD_BLOCK_ID,
  })
  const [alpha] = await seedSearchBlocks(page, [
    { content: `${WORD} alpha`, todo: 'TODO', due: '2030-01-10' },
    { content: `${WORD} beta`, todo: 'DONE', scheduled: '2030-02-01' },
    { content: `${WORD} gamma [[${SEED_IDS.PAGE_GETTING_STARTED}]]` },
  ])
  if (alpha === undefined) throw new Error('the TODO block was not created')
  await seedSearchBlocks(page, [{ content: `${WORD} delta`, parentId: alpha }])
}

function resultRows(page: Page): Locator {
  return page.getByRole('listbox', { name: 'Query results' }).getByRole('option')
}

/** The results are exactly the seeded blocks named by `names`. */
async function expectRows(page: Page, names: readonly string[]): Promise<void> {
  await expect(resultRows(page)).toHaveCount(names.length)
  for (const name of names) {
    await expect(resultRows(page).filter({ hasText: `${WORD} ${name}` })).toHaveCount(1)
  }
}

/** The builder's top-level group; a nested one in the has-parent editor comes later in the DOM. */
function root(page: Page): Locator {
  return page.getByRole('group', { name: 'Filter', exact: true }).first()
}

async function openFacet(page: Page, group: Locator, facet: RegExp): Promise<Locator> {
  await group.getByRole('button', { name: 'Add filter', exact: true }).click()
  const pop = activePopover(page)
  await pop.getByRole('button', { name: facet }).click()
  return pop
}

function leaf(page: Page, label: string): Locator {
  return root(page).getByRole('group', { name: label, exact: true })
}

async function removeLeaf(page: Page, label: string): Promise<void> {
  await leaf(page, label).getByRole('button', { name: 'Remove condition' }).click()
  await expect(leaf(page, label)).toHaveCount(0)
  await expectRows(page, ALL)
}

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
  await seed(page)
  await navigateToView(page, 'Advanced query')
  await page.getByRole('searchbox', { name: 'Full-text search' }).fill(WORD)
  await expectRows(page, ALL)
})

test.describe('Advanced query block facets @search', () => {
  test('State with only "No state" keeps the blocks without a state', async ({ page }) => {
    const pop = await openFacet(page, root(page), /^State/)
    await pop.getByRole('checkbox', { name: 'No state (unset)' }).click()
    await pop.getByRole('button', { name: 'Apply', exact: true }).click()

    await expect(leaf(page, 'state: none')).toBeVisible()
    await expectRows(page, ['notebook', 'gamma', 'delta', 'epsilon'])
    await removeLeaf(page, 'state: none')
  })

  test('Block type Page keeps only the page', async ({ page }) => {
    const pop = await openFacet(page, root(page), /^Block type/)
    await pop.getByRole('checkbox', { name: 'Page', exact: true }).click()
    await pop.getByRole('button', { name: 'Apply', exact: true }).click()

    await expect(leaf(page, 'type: page')).toBeVisible()
    await expectRows(page, ['notebook'])
    await removeLeaf(page, 'type: page')
  })

  test('Due date and Scheduled narrow by the condition chosen in the date editor', async ({
    page,
  }) => {
    let pop = await openFacet(page, root(page), /^Due date/)
    await pop.getByRole('combobox', { name: 'Condition' }).selectOption({ label: 'on' })
    await pop.getByLabel('Date', { exact: true }).fill('2030-01-10')
    await pop.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(leaf(page, 'due = 2030-01-10')).toBeVisible()
    await expectRows(page, ['alpha'])
    await removeLeaf(page, 'due = 2030-01-10')

    pop = await openFacet(page, root(page), /^Due date/)
    await pop.getByRole('combobox', { name: 'Condition' }).selectOption({ label: 'is unset' })
    await pop.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(leaf(page, 'due unset')).toBeVisible()
    await expectRows(page, ['notebook', 'beta', 'gamma', 'delta', 'epsilon'])
    await removeLeaf(page, 'due unset')

    pop = await openFacet(page, root(page), /^Scheduled/)
    await pop.getByRole('combobox', { name: 'Condition' }).selectOption({ label: 'between' })
    await pop.getByLabel('From date').fill('2030-01-15')
    await pop.getByLabel('To date').fill('2030-02-15')
    await pop.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(leaf(page, 'scheduled 2030-01-15…2030-02-15')).toBeVisible()
    await expectRows(page, ['beta'])
    await removeLeaf(page, 'scheduled 2030-01-15…2030-02-15')
  })

  test('Created before keeps the old block, and the condition stays after leaving the view', async ({
    page,
  }) => {
    const pop = await openFacet(page, root(page), /^Created/)
    await pop.getByLabel('Created before').fill('2021-01-01')
    await pop.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(leaf(page, 'created before 2021-01-01')).toBeVisible()
    await expectRows(page, ['epsilon'])

    await navigateToView(page, 'Journal')
    await navigateToView(page, 'Advanced query')
    await expectRows(page, ['epsilon'])
    await openQueryForm(page)
    await removeLeaf(page, 'created before 2021-01-01')
  })

  test('Links to, picked by page title, keeps the block that links there', async ({ page }) => {
    const pop = await openFacet(page, root(page), /^Links to/)
    await pop.getByRole('textbox', { name: 'Search pages' }).fill('Getting')
    await pop.getByRole('button', { name: LINK_TARGET, exact: true }).click()

    await expect(leaf(page, `links to ${LINK_TARGET}`)).toBeVisible()
    await expectRows(page, ['gamma'])
    await removeLeaf(page, `links to ${LINK_TARGET}`)
  })

  test('Has parent matching a TODO keeps the TODO’s child', async ({ page }) => {
    const pop = await openFacet(page, root(page), /^Has parent matching/)
    const matcher = pop.getByTestId('has-parent-matching-editor')
    const statePop = await openFacet(page, matcher, /^State/)
    await statePop.getByRole('checkbox', { name: 'TODO', exact: true }).click()
    await statePop.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(matcher.getByRole('group', { name: 'state: TODO', exact: true })).toBeVisible()
    await matcher.getByRole('button', { name: 'Apply', exact: true }).click()

    await expect(leaf(page, 'has parent matching (…)')).toBeVisible()
    await expectRows(page, ['delta'])
    await removeLeaf(page, 'has parent matching (…)')
  })
})
