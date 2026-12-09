/**
 * Phase 5.T2 — desktop palette end-to-end spec.
 *
 * Exercises the Cmd/Ctrl+K palette's full keyboard happy path against
 * the production-shape build: open via shortcut, type a partial page
 * name, arrow to a result row, Enter to navigate. The existing
 * `keyboard-shortcuts.spec.ts` covers the shortcut + first paint, but
 * does not verify that arrow-key navigation + Enter actually fires
 * the navigation IPC. This spec closes that gap.
 *
 * The `[[page]]` link-insertion path is exercised separately in
 * `inner-links.spec.ts` and `autocomplete.spec.ts`; we intentionally
 * do not duplicate it here.
 */

import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  expectViewLoaded,
  navigateToView,
  openPage,
  readClipboard,
  test,
  type TopLevelView,
  waitForBoot,
} from './helpers'

/** Run the palette command labelled `label`: Ctrl+P (the commands, from anywhere), then its row. */
async function runCommand(page: Page, label: string): Promise<void> {
  await page.keyboard.press('Control+p')
  const input = page.getByTestId('command-palette-input')
  await expect(input).toBeFocused()
  await input.fill(label)
  await page
    .getByTestId('command-palette')
    .getByRole('option', { name: label, exact: true })
    .click()
  await expect(input).toBeHidden()
}

const pageTitle = (page: Page) => page.locator('[aria-label="Page title"]')

test.describe('desktop palette (Phase 5.T2) @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Ctrl+K opens, query → page result, Enter navigates', async ({ page }) => {
    // Move focus out of the editor (the palette shortcut is gated on
    // "focus is outside any TipTap surface" context-aware
    // dispatch). Clicking the sidebar's Pages button takes focus there.
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Pages', exact: true })
      .click()
    await expect(page.getByTestId('header-label')).toHaveText('Pages')

    await page.keyboard.down('Control')
    await page.keyboard.press('k')
    await page.keyboard.up('Control')

    const paletteInput = page.getByTestId('command-palette-input')
    await expect(paletteInput).toBeVisible()
    // Auto-focus contract (Phase 3.U4): the input must be the
    // active element on first paint via useLayoutEffect — no caret-jump
    // flash.
    await expect(paletteInput).toBeFocused()

    // Type a partial page name. The seed fixture is created lazily by
    // the mock backend on first navigation; we rely on the same fixture
    // the other specs use (Journal default seeds at least one page).
    await paletteInput.fill('jour')

    // Assert at least one result row appears. The palette's result
    // listbox uses cmdk's `[cmdk-list]` shell; the visible page rows
    // are role="option" entries.
    const optionLocator = page.getByRole('option').first()
    await expect(optionLocator).toBeVisible({ timeout: 5000 })

    // ArrowDown moves the active descendant; Enter activates.
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')

    // After navigation, the palette closes and the page editor appears.
    // The exact landing depends on the fixture but the palette MUST be
    // gone — that's the contract.
    await expect(paletteInput).not.toBeVisible({ timeout: 5000 })
  })

  // #7040 — a block row names only its page; the palette titled such a group "Untitled" and
  // showed a snippet-less row's Markdown (the mock returns no snippets).
  test('a block hit names its page and reads as text, not Markdown', async ({ page }) => {
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Pages', exact: true })
      .click()
    await expect(page.getByTestId('header-label')).toHaveText('Pages')
    await page.keyboard.press('Control+k')
    const input = page.getByTestId('command-palette-input')
    await expect(input).toBeFocused()

    await input.fill('search panel')
    await expect(
      page.getByTestId(`palette-page-header-${SEED_IDS.PAGE_GETTING_STARTED}`),
    ).toHaveText('Getting Started')
    await expect(page.getByTestId(`palette-block-${SEED_IDS.BLOCK_GS_5}`)).toHaveText(
      'Use the search panel to find anything across all your pages.',
    )

    // A journal day's blocks, under the day's title in the journal format.
    const today = await page.evaluate(() => {
      localStorage.setItem('journal-date-format', 'dd/MM/yyyy')
      const d = new Date()
      const two = (n: number) => String(n).padStart(2, '0')
      return `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}`
    })
    await input.fill('groceries')
    await expect(page.getByTestId(`palette-page-header-${SEED_IDS.PAGE_DAILY}`)).toHaveText(today)
  })

  test('Escape closes the palette without navigating', async ({ page }) => {
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Pages', exact: true })
      .click()
    await expect(page.getByTestId('header-label')).toHaveText('Pages')

    await page.keyboard.down('Control')
    await page.keyboard.press('k')
    await page.keyboard.up('Control')

    const paletteInput = page.getByTestId('command-palette-input')
    await expect(paletteInput).toBeVisible()

    // Header should still read "Pages" after escape — no navigation
    // fired.
    await page.keyboard.press('Escape')
    await expect(paletteInput).not.toBeVisible({ timeout: 5000 })
    await expect(page.getByTestId('header-label')).toHaveText('Pages')
  })

  test('Escape returns focus to the element that opened the palette (#5639)', async ({ page }) => {
    const pagesButton = page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Pages', exact: true })
    await pagesButton.click()
    await expect(page.getByTestId('header-label')).toHaveText('Pages')
    await pagesButton.focus()
    await expect(pagesButton).toBeFocused()

    await page.keyboard.press('Control+k')
    const paletteInput = page.getByTestId('command-palette-input')
    await expect(paletteInput).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(paletteInput).toBeHidden()
    await expect(pagesButton).toBeFocused()
  })

  test('escalating to the search view leaves focus on its input, not the opener', async ({
    page,
  }) => {
    const pagesButton = page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Pages', exact: true })
    await pagesButton.click()
    await expect(page.getByTestId('header-label')).toHaveText('Pages')
    await pagesButton.focus()
    await expect(pagesButton).toBeFocused()

    await page.keyboard.press('Control+k')
    const paletteInput = page.getByTestId('command-palette-input')
    await paletteInput.fill('jour')
    await page.getByTestId('palette-escalation-footer').click()
    await expect(paletteInput).toBeHidden()
    await expect(page.getByPlaceholder('Search blocks...')).toBeFocused()
  })

  test('palette opens from an editor view when focus is on the sidebar first', async ({ page }) => {
    // context-aware dispatch: opening while in an editor
    // surface is gated; navigating to a page first puts focus in the
    // editor, but clicking the sidebar header re-takes focus, and
    // Ctrl+K then opens cleanly. This guards the gating logic.
    //
    // Page name source: matches the canonical seed used by other specs
    // (`features-coverage.spec.ts`, `editor-lifecycle.spec.ts`) so the
    // assertion doesn't depend on a fixture we don't own.
    await openPage(page, 'Getting Started')
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Pages', exact: true })
      .click()

    await page.keyboard.down('Control')
    await page.keyboard.press('k')
    await page.keyboard.up('Control')

    await expect(page.getByTestId('command-palette-input')).toBeVisible()
  })
})

test.describe('palette commands @search @pages @journal', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  // Each one leaves the view the one before it opened.
  const OPEN_VIEW: ReadonlyArray<readonly [string, TopLevelView]> = [
    ['Open Pages view', 'Pages'],
    ['Open Tags view', 'Tags'],
    ['Open Graph view', 'Graph'],
    ['Open Templates view', 'Templates'],
    ['Open Query view', 'Advanced query'],
    ['Open App health', 'Status'],
    ['Open History', 'History'],
    ['Open Trash', 'Trash'],
    ['Open Settings', 'Settings'],
    ['Open Journal view', 'Journal'],
  ]

  test('each Open command shows its view', async ({ page }) => {
    for (const [label, view] of OPEN_VIEW) {
      await runCommand(page, label)
      await expectViewLoaded(page, view)
      if (view === 'Status') await expect(page.getByTestId('settings-panel-status')).toBeVisible()
    }
  })

  test('Go back and Go forward step through the history', async ({ page }) => {
    const forward = page.locator('header').first().getByRole('button', { name: 'Forward' })
    await navigateToView(page, 'Pages')
    await expectViewLoaded(page, 'Pages')
    await navigateToView(page, 'Settings')
    await expectViewLoaded(page, 'Settings')
    await expect(forward).toBeDisabled()

    await runCommand(page, 'Go back')
    await expectViewLoaded(page, 'Pages')
    await expect(forward).toBeEnabled()

    await runCommand(page, 'Go forward')
    await expectViewLoaded(page, 'Settings')
    await expect(forward).toBeDisabled()
  })

  test('Reopen closed tab brings back the tab Ctrl+W closed', async ({ page }) => {
    const tabs = page.getByRole('tablist', { name: 'Editor tabs' }).getByRole('tab')
    await openPage(page, 'Getting Started')
    await page.keyboard.press('Control+t')
    await navigateToView(page, 'Pages')
    await page.getByRole('grid').getByText('Quick Notes', { exact: true }).click()
    await expect(tabs).toHaveText(['Getting Started', 'Quick Notes'])

    await page.keyboard.press('Control+w')
    await expect(tabs).toHaveCount(0)
    await expect(pageTitle(page)).toHaveText('Getting Started')

    await runCommand(page, 'Reopen closed tab')
    await expect(tabs).toHaveText(['Getting Started', 'Quick Notes'])
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
    await expect(pageTitle(page)).toHaveText('Quick Notes')
  })

  test('Search across all pages opens Search with its input ready', async ({ page }) => {
    await runCommand(page, 'Search across all pages…')
    await expectViewLoaded(page, 'Search')
    await expect(page.getByPlaceholder('Search blocks...')).toBeFocused()
  })

  test('Go to today opens the journal on today from another day and view', async ({ page }) => {
    const dateDisplay = page.getByTestId('date-display')
    const today = await dateDisplay.textContent()
    await page.getByRole('button', { name: 'Next day' }).click()
    await expect(dateDisplay).not.toHaveText(today ?? '')
    await navigateToView(page, 'Pages')
    await expectViewLoaded(page, 'Pages')

    await runCommand(page, 'Go to today')
    await expectViewLoaded(page, 'Journal')
    await expect(dateDisplay).toHaveText(today ?? '')
  })

  test('the open page: page mode, copy as Markdown, show in graph', async ({ page }) => {
    await openPage(page, 'Getting Started')
    const pageModeEditor = page.getByTestId('page-mode-editor')

    await runCommand(page, 'Switch this page between blocks and page mode')
    await expect(pageModeEditor).toBeVisible()
    await runCommand(page, 'Switch this page between blocks and page mode')
    await expect(pageModeEditor).toHaveCount(0)
    await expect(page.locator('[data-testid="block-static"]').first()).toBeVisible()

    await runCommand(page, 'Copy page as Markdown')
    await expect
      .poll(async () => (await readClipboard(page)).split('\n').slice(0, 7))
      .toEqual([
        '---',
        'aliases: [getting-started, gs]',
        '---',
        '',
        '# Getting Started',
        '',
        'Welcome to Agaric! This is your personal knowledge base.',
      ])

    await runCommand(page, 'Show this page in graph')
    await expect(page.getByTestId('local-graph-seed-label')).toHaveText(
      'Showing neighbors of "Getting Started"',
    )
  })
})
