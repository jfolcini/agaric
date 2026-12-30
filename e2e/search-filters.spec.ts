// @real-backend
/**
 * E2E — search-view filters: the Add filter builder, chip
 * lifecycle, each structured-DSL token narrowing the rendered
 * results, seeded with blocks the filter must keep and must drop,
 * and tags combined by AND, OR and `not-tag:`.
 */

import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  expectSearchListed,
  ipc,
  navigateToView,
  openSearchView,
  pickFilterRow,
  searchResultIds,
  type SearchSeed,
  seedSearchBlocks,
  settleBackend,
  submitSearch,
  test,
  typeDate,
} from './helpers'

// ===========================================================================
// Add filter builder popover
// ===========================================================================

test.describe('Filter helper popover @search', () => {
  test.beforeEach(async ({ page }) => {
    await openSearchView(page)
  })

  test('opens the category menu', async ({ page }) => {
    await page.getByTestId('add-filter-button').click()
    await expect(page.getByTestId('add-filter-menu')).toBeVisible()
    await expect(page.getByText('Page path (include)')).toBeVisible()
    await expect(page.getByText('Page path (exclude)')).toBeVisible()
  })

  test('adds a tag filter via the tag picker → chip', async ({ page }) => {
    const tagPicker = await pickFilterRow(page, 'Tag')
    // Seed tags (work / personal / idea) come from `list_all_tags_in_space`.
    // The tag items are `role="option"` (combobox/listbox a11y), not buttons.
    await tagPicker.getByRole('option', { name: 'work', exact: true }).click()
    // The popover closes and a `tag:#work` chip appears in the chip bar.
    await expect(page.getByTestId('filter-chip-bar')).toContainText('tag:#work')
    await expect(page.getByPlaceholder('Search blocks...')).toHaveValue(/tag:#work/)
  })

  test('the tag picker finds any part of a name, and says when there are more (#7492)', async ({
    page,
  }) => {
    for (const name of ['project/quartz', 'quartz-top']) await createTag(page, name)
    const tagPicker = await pickFilterRow(page, 'Tag')
    const field = tagPicker.getByRole('combobox', { name: 'Search tags...' })
    await field.fill('quartz')
    await expect(tagPicker.getByRole('option')).toHaveText(['quartz-top', 'project/quartz'])
    await expect(tagPicker.getByText('There are more tags.')).toHaveCount(0)
    await page.keyboard.press('Escape')

    // One more than the picker lists.
    for (let i = 0; i < 49; i++) await createTag(page, `quartz-${i}`)
    // The picker reads the tag list once per text, and the backend rebuilds that list later.
    await settleBackend(page)
    await pickFilterRow(page, 'Tag')
    await field.fill('quartz')
    await expect(tagPicker.getByRole('option')).toHaveCount(50)
    await expect(
      tagPicker.getByText('There are more tags. Type more of the name to find them.'),
    ).toBeVisible()
    await field.fill('t/quartz')
    await tagPicker.getByRole('option', { name: 'project/quartz', exact: true }).click()
    await expect(page.getByTestId('filter-chip-bar')).toContainText('tag:#project/quartz')
  })

  test('adds a path:include filter via the text form → chip', async ({ page }) => {
    const form = await pickFilterRow(page, 'Page path (include)')
    await form.getByRole('textbox').fill('Journal/2026-*')
    await form.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page.getByTestId('filter-chip-bar')).toContainText('path:Journal/2026-*')
  })

  test('adds a not-path:exclude filter via the text form → chip', async ({ page }) => {
    const form = await pickFilterRow(page, 'Page path (exclude)')
    await form.getByRole('textbox').fill('Archive/**')
    await form.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page.getByTestId('filter-chip-bar')).toContainText('not-path:Archive/**')
  })
})

// ===========================================================================
// Chip lifecycle
// ===========================================================================

test.describe('Filter chip lifecycle @search', () => {
  test.beforeEach(async ({ page }) => {
    await openSearchView(page)
  })

  test('typing a structured token renders a chip', async ({ page }) => {
    const input = page.getByPlaceholder('Search blocks...')
    await input.fill('state:TODO hello')
    const bar = page.getByTestId('filter-chip-bar')
    await expect(bar).toBeVisible()
    await expect(bar).toContainText('state:TODO')
  })

  test('removing a chip drops the token from the query string', async ({ page }) => {
    const input = page.getByPlaceholder('Search blocks...')
    await input.fill('tag:#work foo')
    const bar = page.getByTestId('filter-chip-bar')
    await expect(bar).toContainText('tag:#work')
    // FilterPill renders a remove control labelled "Remove filter <token>".
    await bar.getByRole('button', { name: /Remove filter tag:#work/ }).click()
    await expect(bar).not.toContainText('tag:#work')
    // Free text survives the removal.
    await expect(input).toHaveValue(/foo/)
  })

  test('clear-all removes every chip but keeps the live free text', async ({ page }) => {
    const input = page.getByPlaceholder('Search blocks...')
    await input.fill('tag:#work state:TODO keepme')
    const bar = page.getByTestId('filter-chip-bar')
    await expect(bar).toContainText('tag:#work')
    await expect(bar).toContainText('state:TODO')
    await bar.getByRole('button', { name: 'Clear all' }).click()
    await expect(bar).not.toContainText('tag:#work')
    await expect(bar).not.toContainText('state:TODO')
    // Clear-all preserves the just-typed free text.
    await expect(input).toHaveValue(/keepme/)
  })

  test('an unparseable structured token renders an invalid chip', async ({ page }) => {
    const input = page.getByPlaceholder('Search blocks...')
    // `due:` with a garbage value is classified as an invalid filter token →
    // red invalid chip carrying the typed error in its group label.
    await input.fill('due:notadate')
    const bar = page.getByTestId('filter-chip-bar')
    await expect(bar).toBeVisible()
    // The invalid chip exposes the localised "Invalid filter: <label> — <error>"
    // accessible name on its group wrapper (#2262 carries the parser error in
    // the name, not just "invalid").
    await expect(bar.getByRole('group', { name: /Invalid filter/ })).toBeVisible()
  })
})

// ===========================================================================
// Structured DSL filters narrow the rendered results
// ===========================================================================

const MARK = 'quokka'
const TAG_WORK_ID = SEED_IDS.TAG_WORK
const TAG_PERSONAL_ID = SEED_IDS.TAG_PERSONAL
const PAGE_MEETINGS = SEED_IDS.PAGE_MEETINGS

type Seed = Omit<SearchSeed, 'content'>

/** Seed `keep` and `drop` blocks that all hold `MARK`; `<token> MARK` must render exactly `keep`. */
async function expectFilterKeeps(
  page: Page,
  token: string,
  keep: Seed[],
  drop: Seed[],
): Promise<void> {
  const ids = await seedSearchBlocks(
    page,
    [...keep, ...drop].map((seed, i) => Object.assign({ content: `${MARK} ${i}` }, seed)),
  )
  await submitSearch(page, `${token} ${MARK}`)
  await expect.poll(() => searchResultIds(page)).toEqual(ids.slice(0, keep.length).toSorted())
}

test.describe('Structured DSL filters narrow the results @search', () => {
  test.beforeEach(async ({ page }) => {
    await openSearchView(page)
  })

  test('state: keeps blocks in that state', async ({ page }) => {
    await expectFilterKeeps(page, 'state:TODO', [{ todo: 'TODO' }], [{ todo: 'DONE' }, {}])
  })

  test('path: keeps blocks on pages whose title matches the glob', async ({ page }) => {
    await expectFilterKeeps(page, 'path:Proj*', [{}], [{ parentId: PAGE_MEETINGS }])
  })

  test('due: bucket keeps blocks due in it', async ({ page }) => {
    await expectFilterKeeps(page, 'due:today', [{ due: 0 }], [{ due: 1 }, {}])
  })

  test('due:this-week follows the week-start setting: Sunday to Saturday', async ({ page }) => {
    const sundayOffset = await page.evaluate(() => {
      localStorage.setItem('week-start-preference', '0')
      return -new Date().getDay()
    })
    await expectFilterKeeps(
      page,
      'due:this-week',
      [{ due: sundayOffset }, { due: sundayOffset + 6 }],
      [{ due: sundayOffset - 1 }, { due: sundayOffset + 7 }],
    )
  })

  test('due: comparison keeps blocks due on or after the date', async ({ page }) => {
    await expectFilterKeeps(
      page,
      'due:>=2026-01-01',
      [{ due: '2026-01-01' }, { due: '2026-03-01' }],
      [{ due: '2025-12-31' }, {}],
    )
  })

  test('prop: keeps blocks with that key and value', async ({ page }) => {
    await expectFilterKeeps(
      page,
      'prop:project=alpha',
      [{ props: { project: 'alpha' } }],
      [{ props: { project: 'beta' } }, {}],
    )
  })

  for (const token of ['prop:school="ÉCOLE DU NORD"', 'prop:school~=éCOLE']) {
    test(`${token} takes the text in any case of its letters`, async ({ page }) => {
      await expectFilterKeeps(
        page,
        token,
        [{ props: { school: 'École du Nord' } }, { props: { school: 'école du Nord' } }],
        [{ props: { school: 'Ecole du Nord' } }],
      )
    })
  }

  // A key with no definition holds a day as text, and the value's shape cannot say which.
  test('prop: with a day keeps the block holding it as text', async ({ page }) => {
    await expectFilterKeeps(
      page,
      'prop:deadline=2026-03-04',
      [{ props: { deadline: '2026-03-04' } }],
      [{ props: { deadline: '2026-03-05' } }, {}],
    )
  })

  test('tag: keeps blocks carrying the named tag', async ({ page }) => {
    await expectFilterKeeps(
      page,
      'tag:#work',
      [{ tagIds: [TAG_WORK_ID] }],
      [{ tagIds: [TAG_PERSONAL_ID] }, {}],
    )
  })

  // Negated filters keep the NULL bucket (`NOT IN` is NULL-inclusive).
  test('not-state: drops blocks in that state and keeps stateless ones', async ({ page }) => {
    await expectFilterKeeps(page, 'not-state:DONE', [{ todo: 'TODO' }, {}], [{ todo: 'DONE' }])
  })

  test('not-priority: drops blocks at that priority and keeps unprioritised ones', async ({
    page,
  }) => {
    await expectFilterKeeps(page, 'not-priority:3', [{ priority: '1' }, {}], [{ priority: '3' }])
  })

  test('not-prop: drops blocks with that key and value', async ({ page }) => {
    await expectFilterKeeps(
      page,
      'not-prop:archived=true',
      [{ props: { archived: 'false' } }, {}],
      [{ props: { archived: 'true' } }],
    )
  })

  // `scheduled:` parallels `due:`.
  test('scheduled: bucket keeps blocks scheduled in it', async ({ page }) => {
    await expectFilterKeeps(page, 'scheduled:today', [{ scheduled: 0 }], [{ scheduled: 1 }, {}])
  })

  test('scheduled: comparison keeps blocks scheduled on or after the date', async ({ page }) => {
    await expectFilterKeeps(
      page,
      'scheduled:>=2026-01-01',
      [{ scheduled: '2026-01-01' }, { scheduled: '2026-03-01' }],
      [{ scheduled: '2025-12-31' }, {}],
    )
  })

  test('not-path: drops blocks on pages whose title matches the glob', async ({ page }) => {
    await expectFilterKeeps(page, 'not-path:Proj*', [{ parentId: PAGE_MEETINGS }], [{}])
  })

  // OR between filters, the implicit AND binding tighter: a block
  // tagged work at priority 1, or a done one.
  test('OR keeps what either side keeps', async ({ page }) => {
    await expectFilterKeeps(
      page,
      '(priority:1 tag:#work OR state:DONE)',
      [{ priority: '1', tagIds: [TAG_WORK_ID] }, { todo: 'DONE' }],
      [{ tagIds: [TAG_WORK_ID] }, { priority: '1' }, { todo: 'TODO' }, {}],
    )
  })

  // A trailing `=` filters on key presence. The key has no
  // definition: a declared select such as `status` offers its options, and
  // Enter picks the first.
  test('prop: with an empty value keeps blocks that have the key', async ({ page }) => {
    await expectFilterKeeps(page, 'prop:mood=', [{ props: { mood: 'calm' } }], [{}])
  })
})

// ===========================================================================
// The Add filter forms build the token the typed DSL gives
// ===========================================================================

/** Pick `option` from the Select labelled `label` inside the open Add filter popover. */
async function pickInForm(page: Page, label: string, option: string) {
  await page.getByRole('combobox', { name: label, exact: true }).click()
  await page
    .locator('[data-slot="select-content"]')
    .getByRole('option', { name: option, exact: true })
    .click()
  await expect(page.getByRole('combobox', { name: label, exact: true })).toHaveText(option)
}

/**
 * Seed `keep` and `drop` blocks holding `mark`, type `mark`, run `build` (an Add filter form);
 * the form's `chip` must show and the results must be exactly `keep`, as typing `chip mark` gives.
 */
async function expectFormKeeps(
  page: Page,
  { mark, chip, keep, drop }: { mark: string; chip: string; keep: Seed[]; drop: Seed[] },
  build: () => Promise<void>,
): Promise<void> {
  const ids = await seedSearchBlocks(
    page,
    [...keep, ...drop].map((seed, i) => Object.assign({ content: `${mark} ${i}` }, seed)),
  )
  const kept = ids.slice(0, keep.length).toSorted()
  await page.getByRole('combobox', { name: 'Search blocks' }).fill(mark)
  await build()
  await expect(page.getByTestId('add-filter-menu')).toBeHidden()
  await expect(page.getByTestId('filter-chip-bar')).toContainText(chip)
  await expect.poll(() => searchResultIds(page)).toEqual(kept)
  await expectSearchListed(page, `${chip} ${mark}`, kept)
}

test.describe('Add filter forms build the typed token (#7343) @search', () => {
  test.beforeEach(async ({ page }) => {
    await openSearchView(page)
  })

  test('State: Back returns to the menu, and Exclude DONE narrows like not-state:DONE', async ({
    page,
  }) => {
    await pickFilterRow(page, 'State')
    const form = page.getByTestId('state-filter-form')
    await expect(form).toBeVisible()
    await page.getByRole('button', { name: 'Back to all filters' }).click()
    await expect(form).toBeHidden()
    await expect(page.getByTestId('add-filter-menu')).toBeVisible()
    await page.keyboard.press('Escape')

    await expectFormKeeps(
      page,
      {
        mark: 'wombat',
        chip: 'not-state:DONE',
        keep: [{ todo: 'TODO' }, {}],
        drop: [{ todo: 'DONE' }],
      },
      async () => {
        await pickFilterRow(page, 'State')
        await form.getByRole('radio', { name: 'Exclude' }).click()
        await pickInForm(page, 'State value', 'DONE')
        await form.getByRole('button', { name: 'Add', exact: true }).click()
      },
    )
  })

  test('Priority: 2 narrows like priority:2', async ({ page }) => {
    const form = page.getByTestId('priority-filter-form')
    await expectFormKeeps(
      page,
      {
        mark: 'numbat',
        chip: 'priority:2',
        keep: [{ priority: '2' }],
        drop: [{ priority: '1' }, {}],
      },
      async () => {
        await pickFilterRow(page, 'Priority')
        await pickInForm(page, 'Priority value', '2')
        await form.getByRole('button', { name: 'Add', exact: true }).click()
      },
    )
  })

  test('Due date takes a named range and Scheduled date a comparison, each from the shape Select', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const form = page.getByTestId('date-filter-form')
    await pickFilterRow(page, 'Due date')
    await page.getByRole('button', { name: 'Back to all filters' }).click()
    await expect(page.getByTestId('add-filter-menu')).toBeVisible()
    await page.keyboard.press('Escape')

    await expectFormKeeps(
      page,
      { mark: 'bilby', chip: 'due:yesterday', keep: [{ due: -1 }], drop: [{ due: 0 }, {}] },
      async () => {
        await pickFilterRow(page, 'Due date')
        await pickInForm(page, 'Date filter shape', 'Comparison')
        await expect(form.getByRole('combobox', { name: 'Comparison operator' })).toBeVisible()
        await pickInForm(page, 'Date filter shape', 'Named range')
        await pickInForm(page, 'Named date range', 'yesterday')
        await form.getByRole('button', { name: 'Add', exact: true }).click()
      },
    )

    await expectFormKeeps(
      page,
      {
        mark: 'potoroo',
        chip: 'scheduled:<2026-01-01',
        keep: [{ scheduled: '2025-12-31' }],
        drop: [{ scheduled: '2026-01-01' }, {}],
      },
      async () => {
        await pickFilterRow(page, 'Scheduled date')
        await pickInForm(page, 'Date filter shape', 'Comparison')
        await pickInForm(page, 'Comparison operator', '<')
        await typeDate(page, form.getByLabel('Date', { exact: true }), '2026-01-01')
        await form.getByRole('button', { name: 'Add', exact: true }).click()
      },
    )
  })

  test('Property: key and value narrow like prop:key=value', async ({ page }) => {
    const form = page.getByTestId('prop-filter-form')
    await expectFormKeeps(
      page,
      {
        mark: 'quoll',
        chip: 'prop:project=alpha',
        keep: [{ props: { project: 'alpha' } }],
        drop: [{ props: { project: 'beta' } }, {}],
      },
      async () => {
        await pickFilterRow(page, 'Property')
        await pickInForm(page, 'Property key', 'project')
        await form.getByRole('textbox', { name: 'Property value' }).fill('alpha')
        await form.getByRole('button', { name: 'Add', exact: true }).click()
      },
    )
  })
})

// ===========================================================================
// Tags combined: AND, OR and not-tag:, filter-only
// ===========================================================================

/** Create a tag in the Personal space; returns its id. */
async function createTag(page: Page, name: string): Promise<string> {
  const { id } = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'tag',
    content: name,
    parentId: null,
    index: null,
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    blockId: null,
  })
  return id
}

/**
 * Blocks tagged `<prefix>a` only, `<prefix>b` only, both, `<prefix>a` and
 * `<prefix>b/child` (a tag nested under `<prefix>b`), and neither; returns
 * their ids by those names.
 */
async function seedTagCombinations(page: Page, prefix: string) {
  const a = await createTag(page, `${prefix}a`)
  const b = await createTag(page, `${prefix}b`)
  const child = await createTag(page, `${prefix}b/child`)
  const [aOnly, bOnly, both, aAndChild, neither] = await seedSearchBlocks(page, [
    { content: `${prefix} a only`, tagIds: [a] },
    { content: `${prefix} b only`, tagIds: [b] },
    { content: `${prefix} a and b`, tagIds: [a, b] },
    { content: `${prefix} a and b child`, tagIds: [a, child] },
    { content: `${prefix} untagged` },
  ])
  return { aOnly, bOnly, both, aAndChild, neither } as Record<string, string>
}

test.describe('Tags combined in a filter-only search @search', () => {
  test.beforeEach(async ({ page }) => {
    await openSearchView(page)
  })

  // The trailing space puts the caret outside the last tag token, so Enter
  // runs the search instead of accepting a tag suggestion.
  test('not-tag: drops the blocks carrying the tag or one nested under it', async ({ page }) => {
    const ids = await seedTagCombinations(page, 'nt')
    const query = 'tag:#nta not-tag:#ntb '
    await expectSearchListed(page, query, [ids['aOnly'] ?? ''])

    await navigateToView(page, 'Journal')
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Search', exact: true })
      .click()
    await expectSearchListed(page, query, [ids['aOnly'] ?? ''])
  })

  test('two tags AND-combine, and OR keeps either', async ({ page }) => {
    const ids = await seedTagCombinations(page, 'ao')
    // `tag:#aob` keeps a block carrying `aob/child` too.
    await expectSearchListed(page, 'tag:#aoa tag:#aob ', [
      ids['both'] ?? '',
      ids['aAndChild'] ?? '',
    ])
    await expectSearchListed(page, 'tag:#aoa OR tag:#aob ', [
      ids['aOnly'] ?? '',
      ids['bOnly'] ?? '',
      ids['both'] ?? '',
      ids['aAndChild'] ?? '',
    ])
  })
})
