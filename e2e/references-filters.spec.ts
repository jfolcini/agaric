// @real-backend
/**
 * The References panel's filters, all added from Add filter: State, Priority,
 * Has tag, Property, and Source page's include ("is") and exclude ("is not").
 *
 * A task's state and priority live in their `blocks` columns, so the builder
 * must send `TodoState` / `Priority`; a property filter on `todo` / `priority`
 * matches nothing ("Showing 0 of 5"). A source page is a pill like the rest,
 * so Clear all drops it too. Here because the mock shows each failure; its
 * filter evaluation is pinned to the backend by
 * `conformance/fixtures/query_backlinks_grouped_filters.json`.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  chooseSelectOption,
  expect,
  ipc,
  openPage,
  pickFilterRow,
  reopenPage,
  seedSearchBlocks,
  test,
  typeDate,
  waitForBoot,
} from './helpers'

// `SEED_IDS` in src/lib/tauri-mock/seed.ts. Quick Notes' seeded block already
// links to Getting Started, so the panel lists six references, the least that brings its filters.
const GETTING_STARTED = SEED_IDS.PAGE_GETTING_STARTED
const MEETINGS = SEED_IDS.PAGE_MEETINGS
const TAG_WORK = SEED_IDS.TAG_WORK

/** Tasks on Projects (A, B, C, E) and Meetings (D), each linking to Getting Started. */
async function seedTasks(page: Page): Promise<void> {
  const link = `[[${GETTING_STARTED}]]`
  await seedSearchBlocks(page, [
    { content: `Filter task A on ${link}`, todo: 'TODO', priority: '1' },
    { content: `Filter task B on ${link}`, todo: 'TODO', priority: '2' },
    { content: `Filter task C on ${link}`, todo: 'DONE', priority: '1' },
    { content: `Filter task D on ${link}`, todo: 'TODO', priority: '1', parentId: MEETINGS },
    { content: `Filter task E on ${link}`, todo: 'DONE', priority: '3' },
  ])
}

async function addFilter(page: Page, references: Locator, filter: string, value: string) {
  const form = await pickFilterRow(page, filter, references)
  await form.getByRole('button', { name: value, exact: true }).click()
}

/** Add filter › Source page, `op` and the page titled `title`. */
async function addSourcePage(
  page: Page,
  references: Locator,
  op: 'is' | 'is not',
  title: string,
): Promise<void> {
  const form = await pickFilterRow(page, 'Source page', references)
  await form.getByRole('radio', { name: op, exact: true }).click()
  await form.getByRole('button', { name: new RegExp(`^${title}`) }).click()
}

test.describe('References filters @pages @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await seedTasks(page)
  })

  test('State, Priority and a source-page exclude narrow the references', async ({ page }) => {
    await openPage(page, 'Getting Started')
    const references = page.getByTestId('linked-references')
    // Groups sort by page title: Meetings, Projects, Quick Notes.
    const rows = references.getByText(/Filter task [A-E]|complement the/)
    const showing = references.getByText(/^Showing \d+ of \d+ links$/)
    await expect(rows).toHaveText([/task D/, /task A/, /task B/, /task C/, /task E/, /complement/])

    await addFilter(page, references, 'State', 'TODO')
    await expect(rows).toHaveText([/task D/, /task A/, /task B/])
    await expect(showing).toHaveText('Showing 3 of 6 links')

    await addSourcePage(page, references, 'is not', 'Meetings')
    await expect(rows).toHaveText([/task A/, /task B/])
    await expect(showing).toHaveText('Showing 2 of 6 links')

    await addFilter(page, references, 'Priority', '1')
    await expect(rows).toHaveText([/task A/])
    await expect(showing).toHaveText('Showing 1 of 6 links')

    // Clear all drops the source-page pill with the rest.
    await references.getByRole('button', { name: 'Clear all', exact: true }).click()
    await expect(references.locator('[data-slot="filter-pill"]')).toHaveCount(0)
    await expect(rows).toHaveText([/task D/, /task A/, /task B/, /task C/, /task E/, /complement/])
    await expect(showing).toHaveCount(0)
  })

  test('a Source page pill narrows to its page, flips to "is not", and goes when removed', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')
    const references = page.getByTestId('linked-references')
    const rows = references.getByText(/Filter task [A-E]|complement the/)
    const pills = references.locator('[data-slot="filter-pill"]')
    const everyRow = [/task D/, /task A/, /task B/, /task C/, /task E/, /complement/]
    await expect(rows).toHaveText(everyRow)

    await addSourcePage(page, references, 'is', 'Projects')
    await expect(pills).toHaveText(['source page is Projects'])
    await expect(rows).toHaveText([/task A/, /task B/, /task C/, /task E/])

    // The same page with "is not" flips its pill rather than adding a second.
    await addSourcePage(page, references, 'is not', 'Projects')
    await expect(pills).toHaveText(['source page is not Projects'])
    await expect(rows).toHaveText([/task D/, /complement/])

    await references
      .getByRole('button', { name: 'Remove filter source page is not Projects' })
      .click()
    await expect(pills).toHaveCount(0)
    await expect(rows).toHaveText(everyRow)

    // Filters belong to the page: away and back, the pill is gone.
    await addSourcePage(page, references, 'is', 'Meetings')
    await expect(rows).toHaveText([/task D/])
    await reopenPage(page, 'Getting Started')
    await expect(rows).toHaveText(everyRow)
    await expect(pills).toHaveCount(0)
  })

  test("a journal source page is named and found in the user's date format, and found by its title", async ({
    page,
  }) => {
    await seedSearchBlocks(page, [
      { content: `Filter task F on [[${GETTING_STARTED}]]`, parentId: SEED_IDS.PAGE_DAILY },
    ])
    const title = await page.evaluate(async (blockId) => {
      localStorage.setItem('journal-date-format', 'dd/MM/yyyy')
      const { invoke } = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__
      return ((await invoke('get_block', { blockId })) as { content: string }).content
    }, SEED_IDS.PAGE_DAILY)
    const shown = title.split('-').toReversed().join('/')
    await openPage(page, 'Getting Started')
    const references = page.getByTestId('linked-references')
    const form = await pickFilterRow(page, 'Source page', references)
    const search = form.getByRole('textbox', { name: 'Search source pages' })
    const pages = form.getByRole('button', { name: /\(\d+\)$/ })
    for (const typed of [shown.slice(0, 5), title]) {
      await search.fill(typed)
      await expect(pages).toHaveText([`${shown}(1)`])
    }
    await pages.click()
    await expect(
      references.getByRole('group', { name: `Filter: source page is ${shown}` }),
    ).toBeVisible()
    await expect(references.getByText(/Filter task [A-F]|complement the/)).toHaveText([/task F/])
  })
})

test.describe('References tag and property filters @pages @search', () => {
  test('Has tag and a Property filter narrow the references, each on its own', async ({ page }) => {
    await waitForBoot(page)
    const link = `[[${GETTING_STARTED}]]`
    await seedSearchBlocks(page, [
      { content: `Tagged E on ${link}`, tagIds: [TAG_WORK], props: { context: 'office' } },
      { content: `Tagged F on ${link}`, tagIds: [TAG_WORK] },
      { content: `Untagged G on ${link}`, props: { context: 'office' } },
      { content: `Untagged H on ${link}` },
      { content: `Untagged I on ${link}` },
    ])
    await openPage(page, 'Getting Started')
    const references = page.getByTestId('linked-references')
    const rows = references.getByText(/(Tagged|Untagged) [E-I] on|complement the/)
    const showing = references.getByText(/^Showing \d+ of \d+ links$/)
    await expect(rows).toHaveText([/E on/, /F on/, /G on/, /H on/, /I on/, /complement/])
    // A block in edit mode would take the first click on Add filter.
    await expect(page.getByTestId('block-editor')).toHaveCount(0)

    const tags = await pickFilterRow(page, 'Has tag', references)
    await tags.getByRole('option', { name: 'work', exact: true }).click()
    await expect(rows).toHaveText([/E on/, /F on/])
    await expect(showing).toHaveText('Showing 2 of 6 links')

    const property = await pickFilterRow(page, 'Property', references)
    await chooseSelectOption(page, 'Property key', 'Context')
    await property.getByRole('textbox', { name: 'Value' }).fill('office')
    await property.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(rows).toHaveText([/E on/])
    await expect(showing).toHaveText('Showing 1 of 6 links')

    // Without the tag pill the property filter alone admits G.
    await references.getByRole('button', { name: /^Remove filter has tag/ }).click()
    await expect(rows).toHaveText([/E on/, /G on/])
    await expect(showing).toHaveText('Showing 2 of 6 links')
  })
})

/**
 * State and Priority `none`, and a Contains term under three characters. `none` is
 * `Not(Or(<every state or level>))`, which the backend compiles as `NOT COALESCE((inner), 0)` so a
 * NULL column joins the complement; Contains reads the FTS index, which dropped a term under three
 * characters until #6752.
 */
test.describe('References none and short Contains filters (#5736) @pages @search', () => {
  // `+1` is a two-character term no other word here contains.
  const SOURCES = {
    todoHigh: { content: 'Ref todo-high +1', todo: 'TODO', priority: '1' },
    todoMedium: { content: 'Ref todo-medium', todo: 'TODO', priority: '2' },
    doneHigh: { content: 'Ref done-high', todo: 'DONE', priority: '1' },
    // A state but no priority, so State none and Priority none differ.
    todoBare: { content: 'Ref todo-bare', todo: 'TODO' },
    doneBare: { content: 'Ref done-bare', todo: 'DONE' },
    plain: { content: 'Ref plain +1' },
  }
  type Source = keyof typeof SOURCES

  test('none and a two-character Contains list exactly the sources they select', async ({
    page,
  }) => {
    await waitForBoot(page)
    const target = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: 'Ref target',
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    await seedSearchBlocks(
      page,
      Object.values(SOURCES).map((s) =>
        Object.assign({}, s, { content: `${s.content} [[${target}]]` }),
      ),
    )
    await openPage(page, 'Ref target')
    // The empty page's first block takes the focus once its editor has loaded, which closes a menu
    // opened before that.
    await expect(page.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
    const references = page.getByTestId('linked-references')
    const rows = references.locator('li[data-backlink-item] .linked-reference-item-text')
    const showing = references.getByText(/^Showing \d+ of \d+ links$/)
    // Each filter is added only once Clear all has settled: an Add filter opened before that
    // closes again under it.
    const clearFilters = async () => {
      await references.getByRole('button', { name: 'Clear all', exact: true }).click()
      await expect(showing).toHaveCount(0)
      await expect(rows).toHaveCount(6)
    }
    const expectListed = async (sources: Source[], count: string) => {
      await expect(showing).toHaveText(count)
      await expect(rows).toHaveText(
        sources.map((s) => new RegExp(SOURCES[s].content.replace('+', '\\+'))),
      )
    }
    await expect(rows).toHaveCount(6)

    await addFilter(page, references, 'State', 'None')
    await expectListed(['plain'], 'Showing 1 of 6 links')
    await clearFilters()
    await addFilter(page, references, 'Priority', 'None')
    await expectListed(['todoBare', 'doneBare', 'plain'], 'Showing 3 of 6 links')
    await clearFilters()

    const addContains = async (text: string) => {
      const form = await pickFilterRow(page, 'Contains', references)
      await form.getByLabel('Contains text').fill(text)
      await form.getByRole('button', { name: 'Add', exact: true }).click()
    }
    await addContains('+1')
    await expectListed(['todoHigh', 'plain'], 'Showing 2 of 6 links')
    await clearFilters()
    await addContains('+1 todo')
    await expectListed(['todoHigh'], 'Showing 1 of 6 links')
  })
})

/**
 * Created date sends `CreatedInRange`, which the backend compares against the time in each
 * block's ULID, a bound being that day's UTC midnight. The mock's ids carry no time, so only the
 * real backend runs this.
 */
test.describe(
  'References Created date filter (#5736) @pages @search',
  { tag: '@real-only' },
  () => {
    /** `YYYY-MM-DD` of the UTC day `days` from now: two either side brackets every block made now. */
    function utcDay(days: number): string {
      return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
    }

    test('lists the sources created inside a Created date range and none outside it', async ({
      page,
    }) => {
      await waitForBoot(page)
      const target = await ipc<string>(page, 'create_page_in_space', {
        parentId: null,
        content: 'Created target',
        spaceId: SEED_IDS.SPACE_PERSONAL,
      })
      await seedSearchBlocks(
        page,
        ['one', 'two', 'three', 'four', 'five', 'six'].map((n) => ({
          content: `Created ${n} [[${target}]]`,
        })),
      )
      await openPage(page, 'Created target')
      const references = page.getByTestId('linked-references')
      const rows = references.locator('li[data-backlink-item] .linked-reference-item-text')
      const showing = references.getByText(/^Showing \d+ of \d+ links$/)
      await expect(rows).toHaveCount(6)

      const addCreated = async (after: string | null, before: string | null) => {
        const form = await pickFilterRow(page, 'Created date', references)
        if (after !== null) await typeDate(page, form.getByLabel('Created after'), after)
        if (before !== null) await typeDate(page, form.getByLabel('Created before'), before)
        await form.getByRole('button', { name: 'Add', exact: true }).click()
      }
      const clearFilters = async () => {
        await references.getByRole('button', { name: 'Clear all', exact: true }).click()
        await expect(showing).toHaveCount(0)
        await expect(rows).toHaveCount(6)
      }

      await addCreated(utcDay(-2), utcDay(2))
      await expect(showing).toHaveText('Showing 6 of 6 links')
      await expect(rows).toHaveCount(6)
      await clearFilters()
      await addCreated(null, utcDay(-2))
      await expect(showing).toHaveText('Showing 0 of 6 links')
      await clearFilters()
      await addCreated(utcDay(2), null)
      await expect(showing).toHaveText('Showing 0 of 6 links')
    })
  },
)
