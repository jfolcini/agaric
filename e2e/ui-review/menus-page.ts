import { expect } from '@playwright/test'

import {
  activeAlertDialog,
  activeDialog,
  activeMenu,
  activePopover,
  navigateToView,
  selectEditorRange,
  touchSwipe,
} from '../helpers'
import {
  blockWith,
  dismiss,
  enterText,
  focusText,
  goToPage,
  pageActions,
  ROADMAP,
  type Scene,
  toolbar,
  typeInNewBlock,
} from './app'
import { seedShowcase } from './seed'
import { seedCanvas, seedMedia, seedRich, seedTasks, seedText } from './seed-content'

/** What opens on a page and over its blocks, by itself on a desktop. */
export async function pageMenus({ page, layout, shot }: Scene): Promise<void> {
  await seedShowcase(page)
  const dialog = { crop: activeDialog(page) }
  const popover = { crop: activePopover(page), around: 60 }
  const command = async (name: string, option: RegExp) => {
    await typeInNewBlock(page, layout, `/${name}`)
    await page.getByTestId('suggestion-list').getByRole('option', { name: option }).first().click()
  }

  await shot('markdown-source', async () => {
    await goToPage(page, layout, ROADMAP)
    await pageActions(page).click()
    await page.getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).click()
    await expect(page.getByTestId('page-source-editor')).toBeVisible()
  })
  if (layout === 'desktop') {
    await shot('markdown-changes', async () => {
      await page.getByTestId('page-source-editor').getByText('Goals for the quarter').click()
      await page.keyboard.press('End')
      await page.keyboard.type(', and what we measure')
      await page.getByRole('tab', { name: 'Changes', exact: true }).click()
    })
  }

  await shot(
    'page-properties',
    async () => {
      if (layout === 'desktop') await page.getByRole('tab', { name: 'Edit', exact: true }).click()
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      if (layout === 'desktop')
        await activeAlertDialog(page).getByRole('button', { name: 'Discard', exact: true }).click()
      await pageActions(page).click()
      await page.getByRole('menuitem', { name: 'Properties…', exact: true }).click()
    },
    dialog,
  )
  await dismiss(page, layout)
  await shot(
    'turn-into',
    async () => {
      await focusText(page, 'Audit every screen')
      await toolbar(page).getByRole('button', { name: 'Turn into', exact: true }).click()
    },
    { crop: activeMenu(page), around: 60 },
  )
  await dismiss(page, layout)
  if (layout === 'desktop') {
    await shot(
      'link-edit',
      async () => {
        await focusText(page, 'Interviews surfaced')
        await selectEditorRange(page, 0, 10)
        await page.keyboard.press('Control+k')
      },
      { crop: page.getByTestId('link-edit-popover'), around: 60 },
    )
    await dismiss(page, layout)
    await shot(
      'highlight-colours',
      async () => {
        await focusText(page, 'Dialogs feel cramped')
        await selectEditorRange(page, 0, 7)
        await page
          .getByTestId('selection-bubble-menu')
          .getByRole('button', { name: 'Highlight colour' })
          .click()
      },
      popover,
    )
    await dismiss(page, layout)
  }

  // What these type stays in a block of the page, so they come after its other shots.
  await shot('emoji-picker', () => command('emoji', /^EMOJI/), dialog)
  await dismiss(page, layout)
  await shot('table-grid', () => command('table', /^TABLE/), popover)
  await dismiss(page, layout)
  await shot('template-picker', () => command('template', /^TEMPLATE/), {
    crop: page.getByRole('dialog', { name: 'Select template' }),
    around: 60,
  })
  await dismiss(page, layout)
  await shot(
    'move-to-page',
    async () => {
      // Recent pages to list.
      for (const title of ['Projects', 'Meetings', ROADMAP]) await goToPage(page, layout, title)
      await command('move', /^MOVE/)
    },
    dialog,
  )
  const findPage = async (text: string, row: RegExp) => {
    await enterText(page, layout, text)
    await expect(page.getByRole('option', { name: row })).toBeVisible()
  }
  await shot('move-to-page-results', () => findPage('pro', /“pro”/), dialog)
  await shot('move-to-page-none', () => findPage('ject notes 2027', /2027”/), dialog)
  await dismiss(page, layout)
  await shot('query-builder', () => command('query', /^QUERY/), dialog)
  await dismiss(page, layout)
  if (layout === 'desktop') {
    await shot('block-picker', () => typeInNewBlock(page, layout, '((goal'), {
      crop: page.getByTestId('suggestion-popup').last(),
      around: 60,
    })
    await dismiss(page, layout, 3)
  } else {
    // Last on this page: the row stays open.
    await shot('block-swipe', async () => {
      const { id } = await blockWith(page, 'Usability study')
      await touchSwipe(page, `[data-testid="sortable-block"][data-block-id="${id}"]`, -150)
    })
  }

  if (layout === 'desktop') {
    await shot(
      'link-preview',
      async () => {
        await seedText(page)
        await goToPage(page, layout, 'Field notes')
        await page.getByTestId('external-link').first().hover()
        await expect(page.getByTestId('link-preview-tooltip')).toBeVisible()
      },
      { crop: page.getByTestId('link-preview-tooltip'), around: 60, hover: true },
    )
    await shot(
      'block-peek',
      async () => {
        await page.getByTestId('block-ref-chip').first().hover()
        await expect(page.getByTestId('ref-peek')).toBeVisible()
      },
      { crop: page.getByTestId('ref-peek'), around: 60, hover: true },
    )
    await shot('table-handles', async () => {
      await seedRich(page)
      await goToPage(page, layout, 'Rich blocks')
      await focusText(page, 'A cell long enough')
      await page
        .getByTestId('block-editor')
        .locator('td')
        .filter({ hasText: 'A cell long' })
        .click()
      await page.getByTestId('table-row-handle').click()
    })
    await dismiss(page, layout)
  }
  await shot('lightbox', async () => {
    await seedMedia(page)
    await goToPage(page, layout, 'Media')
    await page.getByRole('button', { name: 'Open image valley.png in full screen' }).click()
  })
  await dismiss(page, layout)
  await shot('pdf-reader', async () => {
    await page.getByRole('button', { name: 'Open file report.pdf' }).click()
    await expect(page.locator('[role="dialog"] canvas').first()).toBeVisible()
  })
  await dismiss(page, layout)
  await shot('canvas-selected', async () => {
    await seedCanvas(page)
    await goToPage(page, layout, 'Launch board')
    await page.getByTestId('canvas-card').first().click()
  })
  await shot('query-table-cell', async () => {
    await seedTasks(page)
    await goToPage(page, layout, 'A table of values')
    await page.getByRole('button', { name: 'Edit Estimate: 12.5' }).click()
  })
  await shot('query-table-list', () =>
    page.getByRole('button', { name: 'Edit People: Ana, Sam, Lee' }).click(),
  )
  await dismiss(page, layout)
  await shot('tag-table', async () => {
    await navigateToView(page, 'Tags')
    await page.getByTestId('tag-item-book').click()
    await expect(page.getByTestId('tagged-table').getByText('Dune')).toBeVisible()
  })
}
