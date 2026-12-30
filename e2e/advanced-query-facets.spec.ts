// @real-backend
/**
 * The Advanced query's block facets in its "Add filter" menu: State, Block
 * type, Due date, Scheduled, Created, Page path, Links to,
 * On a page that… and its siblings, and Has parent matching, each
 * driven through its editor. They compile to SQL in the query engine, so the
 * spec runs on the real backend (`REAL_BACKEND_SPECS`). Every block it seeds
 * carries one rare word, and the full-text term confines the results to them,
 * so each filter is checked against an exact row set.
 */
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { openQueryForm } from './domain'
import {
  chooseSelectOption,
  expect,
  ipc,
  navigateToView,
  pickFilterRow,
  seedSearchBlocks,
  test,
  typeDate,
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
 * and a block created in 2020 ("epsilon"), whose `client` is {@link LINK_TARGET}.
 * Returns the page's id.
 */
async function seed(page: Page): Promise<string> {
  const space = SEED_IDS.SPACE_PERSONAL
  const notebook = await ipc<string>(page, 'create_page_in_space', {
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
  await ipc(page, 'create_property_def', {
    spaceId: space,
    key: 'client',
    valueType: 'ref',
    options: null,
  })
  await ipc(page, 'set_property', {
    blockId: OLD_BLOCK_ID,
    key: 'client',
    value: { value_ref: SEED_IDS.PAGE_GETTING_STARTED },
  })
  const [alpha] = await seedSearchBlocks(page, [
    { content: `${WORD} alpha`, todo: 'TODO', due: '2030-01-10' },
    { content: `${WORD} beta`, todo: 'DONE', scheduled: '2030-02-01' },
    { content: `${WORD} gamma [[${SEED_IDS.PAGE_GETTING_STARTED}]]` },
  ])
  if (alpha === undefined) throw new Error('the TODO block was not created')
  await seedSearchBlocks(page, [{ content: `${WORD} delta`, parentId: alpha }])
  return notebook
}

function resultRows(page: Page): Locator {
  return page.getByRole('list', { name: 'Query results' }).getByRole('listitem')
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

function leaf(page: Page, label: string): Locator {
  return root(page).getByRole('group', { name: label, exact: true })
}

async function removeLeaf(page: Page, label: string): Promise<void> {
  await leaf(page, label).getByRole('button', { name: 'Remove condition' }).click()
  await expect(leaf(page, label)).toHaveCount(0)
  await expectRows(page, ALL)
}

let notebook: string

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
  notebook = await seed(page)
  await navigateToView(page, 'Advanced query')
  await page.getByRole('searchbox', { name: 'Full-text search' }).fill(WORD)
  await expectRows(page, ALL)
})

test.describe('Advanced query block facets @search', () => {
  test('State with only "No state" keeps the blocks without a state', async ({ page }) => {
    const pop = await pickFilterRow(page, 'State', root(page))
    await pop.getByRole('checkbox', { name: 'No state (unset)' }).click()
    await pop.getByRole('button', { name: 'Add', exact: true }).click()

    await expect(leaf(page, 'state: none')).toBeVisible()
    await expectRows(page, ['notebook', 'gamma', 'delta', 'epsilon'])
    await removeLeaf(page, 'state: none')
  })

  test('Block type Page keeps only the page', async ({ page }) => {
    const pop = await pickFilterRow(page, 'Block type', root(page))
    await pop.getByRole('checkbox', { name: 'Page', exact: true }).click()
    await pop.getByRole('button', { name: 'Add', exact: true }).click()

    await expect(leaf(page, 'type: page')).toBeVisible()
    await expectRows(page, ['notebook'])
    await removeLeaf(page, 'type: page')
  })

  test('Due date narrows to a day, chosen in the date editor', async ({ page }) => {
    const pop = await pickFilterRow(page, 'Due date', root(page))
    await chooseSelectOption(page, 'Condition', 'on')
    await typeDate(page, pop.getByLabel('Date', { exact: true }), '2030-01-10')
    await pop.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(leaf(page, 'due = 2030-01-10')).toBeVisible()
    await expectRows(page, ['alpha'])
    await removeLeaf(page, 'due = 2030-01-10')
  })

  test('Due date narrows to the blocks without one', async ({ page }) => {
    const pop = await pickFilterRow(page, 'Due date', root(page))
    await chooseSelectOption(page, 'Condition', 'is unset')
    await pop.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(leaf(page, 'due unset')).toBeVisible()
    await expectRows(page, ['notebook', 'beta', 'gamma', 'delta', 'epsilon'])
    await removeLeaf(page, 'due unset')
  })

  test('Scheduled narrows to the days between two', async ({ page }) => {
    const pop = await pickFilterRow(page, 'Scheduled', root(page))
    await chooseSelectOption(page, 'Condition', 'between')
    await typeDate(page, pop.getByLabel('From date'), '2030-01-15')
    await typeDate(page, pop.getByLabel('To date'), '2030-02-15')
    await pop.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(leaf(page, 'scheduled 2030-01-15…2030-02-15')).toBeVisible()
    await expectRows(page, ['beta'])
    await removeLeaf(page, 'scheduled 2030-01-15…2030-02-15')
  })

  test('Created before keeps the old block, and the condition stays after leaving the view', async ({
    page,
  }) => {
    const pop = await pickFilterRow(page, 'Created', root(page))
    await typeDate(page, pop.getByLabel('Created before'), '2021-01-01')
    await pop.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(leaf(page, 'created before 2021-01-01')).toBeVisible()
    await expectRows(page, ['epsilon'])

    await navigateToView(page, 'Journal')
    await navigateToView(page, 'Advanced query')
    await expectRows(page, ['epsilon'])
    await openQueryForm(page)
    await removeLeaf(page, 'created before 2021-01-01')
  })

  test('Page path takes a name as it is typed, in any case, and leaves it out with NOT', async ({
    page,
  }) => {
    const pop = await pickFilterRow(page, 'Page path', root(page))
    await pop.getByRole('textbox', { name: 'Page path' }).fill('Zephyrine Note*')
    await pop.getByRole('button', { name: 'Add', exact: true }).click()
    const named = leaf(page, 'path: Zephyrine Note*')
    await expect(named).toBeVisible()
    await expectRows(page, ['notebook'])

    await navigateToView(page, 'Journal')
    await navigateToView(page, 'Advanced query')
    await expectRows(page, ['notebook'])
    await openQueryForm(page)
    await root(page)
      .getByTestId('filter-group-leaf')
      .getByRole('button', { name: 'NOT', exact: true })
      .click()
    await expectRows(page, ['alpha', 'beta', 'gamma', 'delta', 'epsilon'])
    await removeLeaf(page, 'path: Zephyrine Note*')
  })

  test('Links to, picked by page title, keeps the block that links there', async ({ page }) => {
    const pop = await pickFilterRow(page, 'Links to', root(page))
    await pop.getByRole('textbox', { name: 'Search pages' }).fill('Getting')
    await pop.getByRole('button', { name: LINK_TARGET, exact: true }).click()

    await expect(leaf(page, `links to ${LINK_TARGET}`)).toBeVisible()
    await expectRows(page, ['gamma'])
    await removeLeaf(page, `links to ${LINK_TARGET}`)
  })

  test('On a page that holds a name keeps the page of that name', async ({ page }) => {
    const pop = await pickFilterRow(page, 'On a page that…', root(page))
    const matcher = pop.getByTestId('matcher-editor')
    const pathPop = await pickFilterRow(page, 'Page path', matcher)
    await pathPop.getByRole('textbox', { name: 'Page path' }).fill('Zephyrine Note')
    await pathPop.getByRole('button', { name: 'Add', exact: true }).click()
    await matcher.getByRole('button', { name: 'Add', exact: true }).click()

    await expect(leaf(page, 'on a page that: path: Zephyrine Note')).toBeVisible()
    await expectRows(page, ['notebook'])
    await removeLeaf(page, 'on a page that: path: Zephyrine Note')
  })

  for (const { row, property, chip, found } of [
    { row: 'Links to a page that…', chip: 'links to a page that', found: 'gamma' },
    { row: 'Linked from a page that…', chip: 'linked from a page that', found: 'notebook' },
    {
      row: 'Property is a page that…',
      property: 'Client',
      chip: 'Client is a page that',
      found: 'epsilon',
    },
  ]) {
    test(`${row} holds a name keeps what that page is tied to`, async ({ page }) => {
      await seedSearchBlocks(page, [
        { content: `see [[${notebook}]]`, parentId: SEED_IDS.PAGE_GETTING_STARTED },
      ])
      const pop = await pickFilterRow(page, row, root(page))
      if (property) await chooseSelectOption(page, 'Property key', property)
      const matcher = pop.getByTestId('matcher-editor')
      const pathPop = await pickFilterRow(page, 'Page path', matcher)
      await pathPop.getByRole('textbox', { name: 'Page path' }).fill(LINK_TARGET)
      await pathPop.getByRole('button', { name: 'Add', exact: true }).click()
      await matcher.getByRole('button', { name: 'Add', exact: true }).click()

      await expect(leaf(page, `${chip}: path: ${LINK_TARGET}`)).toBeVisible()
      await expectRows(page, [found])
    })
  }

  test('Has parent matching a TODO keeps the TODO’s child', async ({ page }) => {
    const pop = await pickFilterRow(page, 'Has parent matching', root(page))
    const matcher = pop.getByTestId('matcher-editor')
    const statePop = await pickFilterRow(page, 'State', matcher)
    await statePop.getByRole('checkbox', { name: 'TODO', exact: true }).click()
    await statePop.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(matcher.getByRole('group', { name: 'state: TODO', exact: true })).toBeVisible()
    await matcher.getByRole('button', { name: 'Add', exact: true }).click()

    await expect(leaf(page, 'parent: state: TODO')).toBeVisible()
    await expectRows(page, ['delta'])
    await removeLeaf(page, 'parent: state: TODO')
  })

  test('Has a block below without a state keeps the TODO over it', async ({ page }) => {
    const pop = await pickFilterRow(page, 'Has a block below that…', root(page))
    const matcher = pop.getByTestId('matcher-editor')
    const statePop = await pickFilterRow(page, 'State', matcher)
    await statePop.getByRole('checkbox', { name: 'No state (unset)' }).click()
    await statePop.getByRole('button', { name: 'Add', exact: true }).click()
    await matcher.getByRole('button', { name: 'Add', exact: true }).click()

    await expect(leaf(page, 'has below: state: none')).toBeVisible()
    await expectRows(page, ['alpha'])
    await removeLeaf(page, 'has below: state: none')
  })
})
