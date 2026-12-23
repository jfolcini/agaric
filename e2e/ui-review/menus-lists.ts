import { expect, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '@/lib/tauri-mock/seed'

import { selectPageByHold } from '../domain'
import {
  activeAlertDialog,
  activeDialog,
  activeMenu,
  activePopover,
  chooseSelectOption,
  ipc,
  navigateToView,
  openAddFilter,
  openFiltersSheet,
  openSettingsTab,
  pairOnePeer,
  pickFilterRow,
  seedLinksTo,
} from '../helpers'
import { dismiss, goToPage, journalMode, type Scene, SETTINGS_TABS } from './app'
import { seedShowcase } from './seed'
import { answerWith } from './states'

const box = (page: Page, title: string) =>
  page
    .getByRole('row')
    .filter({ has: page.locator(`[data-page-title="${title}"]`) })
    .getByRole('checkbox')

/**
 * Answer the next search with the `blockType` blocks that hold `text`: the
 * mock's own search knows neither the type filter nor a quoted phrase.
 */
async function answerSearch(page: Page, text: string, blockType: string): Promise<void> {
  const { items } = await ipc<{ items: { block_type: string }[] }>(page, 'search_blocks', {
    query: text,
    filter: { scope: { kind: 'all_spaces' } },
    cursor: null,
    limit: 50,
  })
  await answerWith(page, 'search_blocks', {
    items: items.filter((row) => row.block_type === blockType),
    next_cursor: null,
    has_more: false,
    total_count: null,
  })
}

/** Two selected blocks, their bar and what its buttons open. */
async function selectionMenus({ page, layout, shot }: Scene): Promise<void> {
  const row = (id: string) => page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
  const bar = page.getByTestId('batch-toolbar').getByRole('button')
  await shot('blocks-selected', async () => {
    await goToPage(page, layout, 'Getting Started')
    if (layout === 'phone') {
      await row(SEED_IDS.BLOCK_GS_1).click({ button: 'right' })
      await activeMenu(page).getByRole('menuitem', { name: 'Select', exact: true }).click()
      await row(SEED_IDS.BLOCK_GS_3).tap()
    } else
      for (const id of [SEED_IDS.BLOCK_GS_1, SEED_IDS.BLOCK_GS_3])
        await row(id)
          .getByTestId('block-static')
          .click({ modifiers: ['Control'], position: { x: 6, y: 6 } })
  })
  for (const name of ['State', 'Priority', 'Date', 'Tag']) {
    await shot(`blocks-selected-${name.toLowerCase()}`, () =>
      bar.and(page.getByRole('button', { name, exact: true })).click(),
    )
    await page.keyboard.press('Escape')
  }
  await page.getByRole('button', { name: 'Clear selection' }).click()
}

/** What opens over the journal, the lists and the settings, by itself on a desktop. */
export async function listMenus(scene: Scene): Promise<void> {
  const { page, layout, shot } = scene
  await seedShowcase(page)
  const dialog = { crop: activeDialog(page) }
  const popover = { crop: activePopover(page), around: 40 }
  const confirm = { crop: activeAlertDialog(page) }

  await shot(
    'journal-calendar',
    async () => {
      await navigateToView(page, 'Journal')
      await page.getByRole('button', { name: /Open calendar picker$/ }).click()
    },
    popover,
  )
  await dismiss(page, layout)
  if (layout === 'phone') {
    await shot('journal-mode-menu', () =>
      page.getByRole('button', { name: /^Journal view mode/ }).click(),
    )
    await dismiss(page, layout)
  } else {
    for (const [name, typed] of [
      ['palette-tags', '#'],
      ['palette-help', '?'],
    ] as const) {
      await shot(
        name,
        async () => {
          await page.getByTestId('header-search-button').click()
          const input = page.getByTestId('command-palette-input')
          await input.fill(typed)
          if (typed !== '#') return
          await answerSearch(page, 'w', 'tag')
          await input.fill('w')
        },
        dialog,
      )
      await dismiss(page, layout)
    }
    await shot(
      'sidebar-full',
      async () => {
        await pairOnePeer(page)
        // The sync row reads the paired devices as Settings lists them.
        await navigateToView(page, 'Settings')
        await openSettingsTab(page, SETTINGS_TABS.sync)
        await navigateToView(page, 'Journal')
      },
      { crop: page.locator('[data-slot="sidebar"]').first() },
    )
  }
  await shot(
    'agenda-filters',
    async () => {
      await journalMode(page, layout, 'Agenda')
      await openAddFilter(page)
    },
    popover,
  )
  await dismiss(page, layout)
  await shot(
    'date-chip-editor',
    () =>
      page
        .getByTestId('agenda-results-item')
        .getByRole('button', { name: /\bDue / })
        .first()
        .click(),
    popover,
  )
  await dismiss(page, layout)
  await shot(
    'task-row-menu',
    async () => {
      // On a phone too: CDP touch fires no native `contextmenu`.
      await page.getByTestId('agenda-results-item').first().click({ button: 'right' })
    },
    { crop: activeMenu(page), around: 60 },
  )
  await dismiss(page, layout)

  if (layout === 'desktop') {
    await shot(
      'pages-saved-views',
      async () => {
        await navigateToView(page, 'Pages')
        const savedViews = page.getByTestId('saved-views-trigger')
        await savedViews.click()
        await activePopover(page).getByRole('button', { name: 'Save current view…' }).click()
        const named = activeDialog(page)
        await named.getByRole('textbox', { name: 'Name' }).fill('Without the journal')
        await named.getByRole('button', { name: 'Save', exact: true }).click()
        await expect(named).toHaveCount(0)
        await savedViews.click()
      },
      popover,
    )
    await dismiss(page, layout)
  }
  await shot('pages-batch', async () => {
    await navigateToView(page, 'Pages')
    // A phone shows no checkboxes until *Select* in a row's menu ticks one.
    if (layout === 'phone') await selectPageByHold(page, 'Projects')
    else await box(page, 'Projects').click()
    await box(page, 'Reading list').click()
  })
  await dismiss(page, layout)
  // On a phone the selection's bar stands where the navigation is.
  if (layout === 'phone') await page.getByRole('button', { name: 'Clear selection' }).click()

  await selectionMenus(scene)

  const search = page.getByRole('combobox', { name: 'Search blocks' })
  await shot(
    'search-autocomplete',
    async () => {
      await navigateToView(page, 'Search')
      await search.fill('state:')
    },
    { crop: page.getByTestId('autocomplete-popover'), around: 60 },
  )
  await dismiss(page, layout, 1)
  await shot('search-help', () => page.getByTestId('search-help-button').click(), dialog)
  await dismiss(page, layout, 1)
  await shot('search-chips', () => search.fill('review edited:7d edited:soon'))
  if (layout === 'phone') await shot('search-filters-sheet', () => openFiltersSheet(page))
  await shot('search-add-filter', () => page.getByTestId('add-filter-button').click(), popover)
  await shot(
    'search-edited-form',
    async () => {
      await page.getByTestId('add-filter-menu').getByText('Last edited', { exact: true }).click()
      await chooseSelectOption(page, 'Date filter shape', 'Number of days')
      await page.getByRole('spinbutton', { name: 'Number of days' }).fill('0')
    },
    popover,
  )
  await dismiss(page, layout)
  if (layout === 'desktop') {
    await shot('search-replace', async () => {
      await search.fill('kitchen')
      await search.press('Enter')
      await expect(page.getByRole('option').first()).toBeVisible()
      await answerSearch(page, 'kitchen', 'content')
      await page.getByRole('button', { name: 'Replace across pages' }).click()
      await page.getByRole('textbox', { name: 'Replace with' }).fill('bathroom')
    })
    await shot(
      'tag-rename',
      async () => {
        await navigateToView(page, 'Tags')
        const row = page.getByRole('listitem').filter({ has: page.getByTestId('tag-item-work') })
        await row.getByRole('button', { name: 'Rename tag' }).click()
      },
      dialog,
    )
    await dismiss(page, layout)
  }

  await shot('history-diff', async () => {
    await navigateToView(page, 'History')
    await answerWith(page, 'compute_edit_diff', [
      { tag: 'Equal', value: 'Slow start, then ' },
      { tag: 'Delete', value: 'an hour' },
      { tag: 'Insert', value: 'two clear hours' },
      { tag: 'Equal', value: ' before lunch.' },
    ])
    await page
      .locator('[data-history-item]')
      .getByRole('button', { name: 'Diff', exact: true })
      .first()
      .click()
    await expect(page.locator('section[aria-label="Diff content"]')).toBeVisible()
  })
  if (layout === 'desktop') {
    await shot(
      'history-restore',
      () => page.locator('.restore-to-here-btn').first().click(),
      confirm,
    )
    await dismiss(page, layout)
  }
  await shot(
    'trash-empty-confirm',
    async () => {
      await navigateToView(page, 'Trash')
      if (layout === 'phone')
        await page.getByRole('button', { name: 'More Trash options', exact: true }).click()
      await page
        .getByRole('button', { name: 'Empty Trash', exact: true })
        .or(page.getByRole('menuitem', { name: 'Empty Trash', exact: true }))
        .click()
    },
    confirm,
  )
  await dismiss(page, layout)
  await shot('import-result', async () => {
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, SETTINGS_TABS.data)
    await page.getByTestId('import-file-input').setInputFiles({
      name: 'Trip.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('- Pack\n- Book the train\n'),
    })
    await expect(page.getByTestId('import-result')).toContainText('Trip')
  })
  if (layout === 'desktop') {
    await shot(
      'snapshot-restore',
      () => page.getByRole('button', { name: 'Restore…', exact: true }).click(),
      confirm,
    )
    await dismiss(page, layout)
    await shot(
      'agent-new',
      async () => {
        await openSettingsTab(page, SETTINGS_TABS.agent)
        await page.getByRole('button', { name: 'Add agent' }).click()
      },
      dialog,
    )
    await dismiss(page, layout)
  }
  await filterMenus(scene)
}

/** Each view's own *Add filter* menu, and one form of each kind. */
async function filterMenus({ page, layout, shot }: Scene): Promise<void> {
  // One layer on a phone, where the Filters sheet below stays open.
  const close = () => dismiss(page, layout, layout === 'phone' ? 1 : 2)
  const popover = { crop: activePopover(page), around: 40 }
  const shotForm = async (name: string, filter: string, scope: Page | Locator = page) => {
    await shot(name, () => pickFilterRow(page, filter, scope), popover)
    await close()
  }
  const shotMenu = async (name: string, scope: Page | Locator = page) => {
    await shot(name, () => openAddFilter(page, scope), popover)
    await close()
  }
  // On a phone Pages and Graph have theirs in the Filters sheet.
  const inFilters = async (view: string, shots: (scope: Page | Locator) => Promise<void>) => {
    await navigateToView(page, view)
    await shots(layout === 'phone' ? await openFiltersSheet(page) : page)
    if (layout === 'phone') await close()
  }
  await inFilters('Pages', async (scope) => {
    await shotMenu('pages-add-filter', scope)
    await shotForm('filter-form-path', 'Page path', scope)
    await shotForm('filter-form-property', 'Has property', scope)
  })
  await inFilters('Graph', async (scope) => {
    await shotMenu('graph-add-filter', scope)
    await shotForm('filter-form-values', 'Status', scope)
    await shotForm('filter-form-tag', 'Tag', scope)
  })
  await navigateToView(page, 'Advanced query')
  await shotMenu('query-add-filter')
  await shotForm('filter-form-date', 'Due date')
  await seedLinksTo(page, SEED_IDS.PAGE_GETTING_STARTED, 5)
  await goToPage(page, layout, 'Getting Started')
  const references = page.getByTestId('linked-references')
  await shotMenu('references-add-filter', references)
  await shotForm('filter-form-source-page', 'Source page', references)
}
