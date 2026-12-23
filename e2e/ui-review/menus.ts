import { expect } from '@playwright/test'

import {
  activeMenu,
  navigateToView,
  openAddFilter,
  openFiltersSheet,
  openMobileSidebar,
  openPageInNewTab,
  openSearchSheet,
  openSettingsTab,
} from '../helpers'
import {
  blockMenu,
  blockWith,
  dismiss,
  focusText,
  goToPage,
  openCapture,
  pageActions,
  ROADMAP,
  type Scene,
  toolbar,
  typeInNewBlock,
  typeNewPageTitle,
} from './app'
import { seedShowcase } from './seed'

/** Every other menu, popover and dialog, by itself on a desktop. */
export async function menus({ page, layout, shot }: Scene): Promise<void> {
  await seedShowcase(page)
  const dialog = { crop: page.locator('[role="dialog"]').last() }
  const menu = { crop: activeMenu(page) }
  const picker = { crop: page.getByTestId('suggestion-popup').last(), around: 60 }
  if (layout === 'phone') {
    await shot('drawer-space-switcher', async () => {
      await openMobileSidebar(page)
      await page.getByLabel('Switch space', { exact: true }).click()
    })
    await dismiss(page, layout)
    await shot('search-sheet', () => openSearchSheet(page))
    await dismiss(page, layout)
    await shot('day-menu', () => pageActions(page).click())
    await dismiss(page, layout)
  } else {
    await shot(
      'quick-capture',
      () => openCapture(page, layout, 'Call the dentist tomorrow'),
      dialog,
    )
    await dismiss(page, layout)
    await shot(
      'tooltip',
      async () => {
        const button = page.getByTestId('header-search-button')
        await button.blur()
        await button.hover()
        await expect(page.getByRole('tooltip')).toBeVisible()
      },
      { crop: page.getByRole('tooltip'), around: 60, hover: true },
    )
    await shot(
      'shortcuts',
      async () => {
        await navigateToView(page, 'Pages')
        await page.locator('body').click({ position: { x: 1, y: 1 } })
        await page.keyboard.type('?')
      },
      dialog,
    )
    await dismiss(page, layout)
    await shot('sidebar-collapsed', () =>
      page.getByRole('button', { name: 'Collapse sidebar' }).click(),
    )
    await shot(
      'tabs',
      async () => {
        await page.getByRole('button', { name: 'Expand sidebar' }).click()
        await goToPage(page, layout, 'Reading list')
        await openPageInNewTab(page, ROADMAP)
        await openPageInNewTab(page, 'Projects')
      },
      { crop: page.getByRole('tablist', { name: 'Editor tabs' }) },
    )
    await shot(
      'tab-switcher',
      () => page.getByRole('button', { name: 'Switch tab', exact: true }).click(),
      { crop: page.locator('[data-slot="popover-content"]').last() },
    )
    await dismiss(page, layout)
    // After some pages: an empty palette lists the recent ones.
    await shot('command-palette', () => page.getByTestId('header-search-button').click(), dialog)
    await shot(
      'command-palette-commands',
      () => page.getByTestId('command-palette-input').fill('>'),
      dialog,
    )
    await dismiss(page, layout)
    await shot('command-palette-new-tab', () => page.keyboard.press('Control+t'), dialog)
    await dismiss(page, layout)
  }

  await shot(
    'bug-report',
    () =>
      page.evaluate(() =>
        window.dispatchEvent(
          new CustomEvent('agaric:report-bug', { detail: { message: 'Something broke' } }),
        ),
      ),
    dialog,
  )
  await dismiss(page, layout)
  await shot('new-page-dialog', () => typeNewPageTitle(page, layout, 'Meeting notes'), dialog)
  await shot(
    'new-page-start-from',
    () => page.getByRole('combobox', { name: 'Start from' }).click(),
    { crop: page.locator('[role="dialog"]').last(), around: 120 },
  )
  await dismiss(page, layout)
  await dismiss(page, layout)
  if (layout === 'phone') {
    await shot('pages-filters-sheet', async () => {
      await navigateToView(page, 'Pages')
      await openFiltersSheet(page)
    })
  }
  await shot(
    'pages-filter',
    async () => {
      if (layout === 'desktop') await navigateToView(page, 'Pages')
      await openAddFilter(page)
    },
    { crop: page.locator('[data-slot="popover-content"]').last() },
  )
  await dismiss(page, layout)
  if (layout === 'phone') {
    await shot('pages-more-menu', () => page.getByTestId('page-browser-more').click())
    await dismiss(page, layout)
  }
  await shot(
    'tag-color',
    async () => {
      await navigateToView(page, 'Tags')
      const row = page.getByRole('listitem').filter({ has: page.getByTestId('tag-item-work') })
      await row.hover()
      await row.getByRole('button', { name: 'Set tag color', exact: true }).click()
    },
    dialog,
  )
  await dismiss(page, layout, 1)
  await shot(
    'settings-property-sheet',
    async () => {
      await navigateToView(page, 'Settings')
      await openSettingsTab(page, 'Properties')
      await page.getByRole('button', { name: 'Edit property project', exact: true }).click()
    },
    dialog,
  )
  await dismiss(page, layout)

  await shot(
    'page-menu',
    async () => {
      await goToPage(page, layout, ROADMAP)
      await pageActions(page).click()
    },
    menu,
  )
  await shot('outline', () => page.getByRole('menuitem', { name: 'Open outline' }).click(), dialog)
  await dismiss(page, layout)
  await shot(
    'block-history',
    async () => {
      await blockMenu(page, layout, 'Usability study')
      await activeMenu(page)
        .getByRole('menuitem', { name: /History/ })
        .click()
    },
    dialog,
  )
  await dismiss(page, layout)
  if (layout === 'desktop') {
    await shot('multi-select', async () => {
      for (const text of ['Audit every', 'Define the', 'Write the onboarding']) {
        const { selector } = await blockWith(page, text)
        await page.locator(selector).click({ modifiers: ['Control'], position: { x: 6, y: 6 } })
      }
    })
    await dismiss(page, layout)
    await shot(
      'in-page-find',
      async () => {
        await page.keyboard.press('Control+f')
        await expect(page.getByTestId('in-page-find-toolbar').getByRole('textbox')).toBeFocused()
        await page.keyboard.type('screen')
      },
      { crop: page.getByTestId('in-page-find-toolbar') },
    )
    await dismiss(page, layout)
    await shot(
      'toolbar-date-menu',
      async () => {
        await focusText(page, 'Audit every screen')
        await toolbar(page).getByRole('button', { name: 'Date', exact: true }).click()
      },
      { crop: page.getByTestId('toolbar-date-menu') },
    )
    await dismiss(page, layout)
  }
  await shot(
    'toolbar-more',
    async () => {
      await focusText(page, 'Audit every screen')
      await toolbar(page).getByRole('button', { name: 'More', exact: true }).click()
    },
    { crop: page.getByTestId('toolbar-overflow-menu') },
  )
  await dismiss(page, layout)
  // What these type stays in a block, so they come after every other shot of the page.
  await shot('tag-picker', () => typeInNewBlock(page, layout, '@de'), picker)
  await dismiss(page, layout)
  await shot('link-picker-empty', () => typeInNewBlock(page, layout, '[['), picker)
  await dismiss(page, layout, 3)
  await shot('link-picker', () => typeInNewBlock(page, layout, '[[pro'), picker)
  await dismiss(page, layout, 3)
  // Last: its dialog keeps the focus Escape would need.
  await shot(
    'pair-device',
    async () => {
      await navigateToView(page, 'Settings')
      await openSettingsTab(page, 'Sync & devices')
      await page.getByRole('button', { name: /pair new device/i }).click()
    },
    dialog,
  )
}
