import {
  activeAlertDialog,
  expect,
  focusBlock,
  openPage,
  openPageInNewTab,
  pageTitle,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E coverage for keyboard-driven TAB MANAGEMENT and BLOCK DRAWERS.
 *
 * These shortcut paths were previously covered only by unit tests
 * (src/hooks/__tests__/useAppKeyboardShortcuts.test.ts and friends). This
 * spec asserts the *user-visible* effect of each chord in the running app:
 * the TabBar gaining/losing tabs and moving its active-selection, and the
 * per-block side drawers (properties, history) + the date picker becoming
 * visible for the focused block.
 *
 * Harness conventions reused verbatim from keyboard-shortcuts.spec.ts:
 *   - waitForBoot(page) in beforeEach (loads /, waits for the Journal button).
 *   - openPage(page, title) to enter a page editor, openPageInNewTab(page,
 *     title) to open a second tab through Ctrl+T.
 *   - focusBlock(page, n) to mount the TipTap editor on a block (required for
 *     the drawer/date-picker chords, which gate on a focused, store-owned
 *     block).
 *   - chords pressed as Control-down → key → Control-up so the React/window
 *     keydown listeners see the real modifier state.
 *
 * Viewport: the default project is Desktop Chrome (playwright.config.ts), so
 * `useIsMobile()` is false and the TabBar + tab shortcuts are live (the bar
 * and the openInNewTab/closeActiveTab/nextTab/previousTab handlers are
 * desktop-only — they short-circuit on touch viewports).
 */

// ===========================================================================
// 1. Tab management shortcuts
//
// The TabBar autohides while a single tab is open (TabBar.tsx: `if
// (tabs.length <= 1) return null`), so the bar only renders once a second tab
// exists.
// ===========================================================================

test.describe('Tab management shortcuts @editor @pages @settings', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Ctrl+T opens the page picked in the page search in a new tab, in front', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')
    await expect(page.getByRole('tablist')).toHaveCount(0)

    await page.keyboard.press('Control+t')
    const input = page.getByTestId('command-palette-input')
    await expect(input).toBeFocused()
    await expect(page.getByTestId('palette-footer-hint')).toHaveText(
      /^Enteropen in a new tabTabactionsEscclose$/,
    )

    // Escape changes nothing, and the next Ctrl+K opens in place again.
    await page.keyboard.press('Escape')
    await expect(input).toHaveCount(0)
    await expect(page.getByRole('tablist')).toHaveCount(0)
    await expect(pageTitle(page)).toHaveText('Getting Started')

    await page.keyboard.press('Control+t')
    await input.fill('Quick Notes')
    await expect(
      page.locator('[cmdk-item][aria-selected="true"]').filter({ hasText: 'Quick Notes' }),
    ).toBeVisible()
    await page.keyboard.press('Enter')

    await expect(page.getByRole('tab')).toHaveText(['Getting Started', 'Quick Notes'])
    await expect(page.getByRole('tab', { name: 'Quick Notes' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(pageTitle(page)).toHaveText('Quick Notes')
  })

  test('Escape from Ctrl+T puts the caret back in the block being edited', async ({ page }) => {
    await openPage(page, 'Getting Started')
    const editor = await focusBlock(page)
    await editor.press('End')
    await editor.press('ArrowLeft')
    const text = (await editor.textContent()) ?? ''

    await page.keyboard.press('Control+t')
    await expect(page.getByTestId('command-palette-input')).toBeFocused()
    await page.keyboard.press('Escape')

    await expect(editor).toBeFocused()
    await page.keyboard.type('q')
    await expect(editor).toHaveText(`${text.slice(0, -1)}q${text.slice(-1)}`)
  })

  test('F6 leaves the block being edited for the sidebar, and comes back to its caret', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')
    const editor = await focusBlock(page)
    await editor.press('End')
    await editor.press('ArrowLeft')
    const text = (await editor.textContent()) ?? ''

    await page.keyboard.press('F6')
    await expect(page.locator('[data-slot="sidebar-container"] :focus')).toBeVisible()
    await page.keyboard.press('Shift+F6')
    await page.keyboard.type('q')
    await expect(editor).toHaveText(`${text.slice(0, -1)}q${text.slice(-1)}`)
  })

  test('F6 keeps a new empty line, and the caret in the page’s name', async ({ page }) => {
    await openPage(page, 'Getting Started')
    const blocks = page.getByTestId('sortable-block')
    const count = await blocks.count()
    const editor = await focusBlock(page)
    await editor.press('End')
    await editor.press('Enter')
    await expect(blocks).toHaveCount(count + 1)

    await page.keyboard.press('F6')
    await expect(page.locator('[data-slot="sidebar-container"] :focus')).toBeVisible()
    await page.keyboard.press('Shift+F6')
    await page.keyboard.type('hello')
    await expect(editor).toHaveText('hello')
    await expect(blocks).toHaveCount(count + 1)

    // Left empty and pressed away from, it goes only once the press has landed.
    await editor.press('Enter')
    await expect(blocks).toHaveCount(count + 2)
    await page.keyboard.press('F6')
    await expect(page.locator('[data-slot="sidebar-container"] :focus')).toBeVisible()
    const next = blocks.nth(3)
    const id = await next.getAttribute('data-block-id')
    await next.locator('p, span').first().click({ delay: 150 })
    await expect(blocks).toHaveCount(count + 1)
    await expect(page.locator(`[data-block-id="${id}"] .ProseMirror`)).toBeFocused()

    const title = page.locator('[aria-label="Page title"]')
    await title.click()
    await title.press('End')
    await page.keyboard.type(' two')
    await page.keyboard.press('F6')
    await expect(page.locator('[data-slot="sidebar-container"] :focus')).toBeVisible()
    await page.keyboard.press('Shift+F6')
    await page.keyboard.type('Z')
    await expect(title).toHaveText('Getting Started twoZ')
  })

  test('Ctrl+T makes a page in a new tab when no page has the name', async ({ page }) => {
    await openPage(page, 'Getting Started')

    await page.keyboard.press('Control+t')
    await page.getByTestId('command-palette-input').fill('Harbour walk')
    await page.getByTestId('palette-create-page').click()
    await page.keyboard.press('Enter')

    await expect(pageTitle(page)).toHaveText('Harbour walk')
    await expect(page.getByRole('tab')).toHaveText(['Getting Started', 'Harbour walk'])
  })

  test('Ctrl+T with no page open opens the picked page in the one tab there is', async ({
    page,
  }) => {
    await openPageInNewTab(page, 'Quick Notes')

    // One tab, so no tab bar: the tab that held no page is not left beside it.
    await expect(page.getByRole('tablist')).toHaveCount(0)
  })

  test('Ctrl+W closes the active tab — count drops and focus moves', async ({ page }) => {
    await openPage(page, 'Getting Started')

    // Open a second tab so the bar is visible and there is something to close.
    await openPageInNewTab(page, 'Quick Notes')

    const tabs = page.getByRole('tab')
    await expect(tabs).toHaveCount(2)
    // The second (new) tab is active before we close it.
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')

    // Press Ctrl+W → closeActiveTab removes the active tab.
    await page.keyboard.down('Control')
    await page.keyboard.press('w')
    await page.keyboard.up('Control')

    // Back down to a single tab → the bar autohides again (count drops to 0
    // rendered tabs), proving the active tab was removed and focus collapsed
    // onto the lone remaining tab.
    await expect(page.getByRole('tab')).toHaveCount(0)
    await expect(page.getByRole('tablist')).toHaveCount(0)

    // The page of the tab that is left shows, not a blank view.
    await expect(pageTitle(page)).toHaveText('Getting Started')
  })

  test('Ctrl+Tab advances the active tab to the next one', async ({ page }) => {
    await openPage(page, 'Getting Started')

    // Open a second tab. After openInNewTab the new (index 1) tab is active.
    await openPageInNewTab(page, 'Quick Notes')

    const tabs = page.getByRole('tab')
    await expect(tabs).toHaveCount(2)
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')

    // Press Ctrl+Tab → nextTab wraps from index 1 back to index 0.
    await page.keyboard.down('Control')
    await page.keyboard.press('Tab')
    await page.keyboard.up('Control')

    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true')
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'false')

    // Press Ctrl+Tab again → advances forward from index 0 to index 1.
    await page.keyboard.down('Control')
    await page.keyboard.press('Tab')
    await page.keyboard.up('Control')

    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'false')
  })

  test('Ctrl+Shift+Tab moves the active tab back to the previous one', async ({ page }) => {
    await openPage(page, 'Getting Started')

    // Open a second tab (index 1 active).
    await openPageInNewTab(page, 'Quick Notes')

    const tabs = page.getByRole('tab')
    await expect(tabs).toHaveCount(2)
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')

    // Press Ctrl+Shift+Tab → previousTab wraps from index 1 to index 0.
    await page.keyboard.down('Control')
    await page.keyboard.down('Shift')
    await page.keyboard.press('Tab')
    await page.keyboard.up('Shift')
    await page.keyboard.up('Control')

    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true')
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'false')

    // Press Ctrl+Shift+Tab again → wraps backward from index 0 to index 1.
    await page.keyboard.down('Control')
    await page.keyboard.down('Shift')
    await page.keyboard.press('Tab')
    await page.keyboard.up('Shift')
    await page.keyboard.up('Control')

    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'false')
  })

  test('a property value half typed is saved by the shortcut that leaves its page', async ({
    page,
  }) => {
    await openPage(page, 'Quick Notes')
    await openPageInNewTab(page, 'Meetings')
    const chip = (value: string) => page.getByRole('button', { name: `Context: ${value}` })
    const field = page.getByRole('textbox', { name: 'Edit property' })

    await chip('@office').click()
    await field.fill('@home')
    await page.keyboard.press('Control+Tab')
    await expect(pageTitle(page)).toHaveText('Quick Notes')
    await page.keyboard.press('Control+Tab')
    await chip('@home').click()

    await field.fill('@train')
    await page.keyboard.press('Control+Shift+F')
    await expect(pageTitle(page)).toHaveCount(0)
    await openPage(page, 'Meetings')
    await expect(chip('@train')).toBeVisible()
  })

  test('a question over the page keeps it from Ctrl+Tab, Ctrl+P and Ctrl+Shift+G', async ({
    page,
  }) => {
    await openPage(page, 'Quick Notes')
    await openPageInNewTab(page, 'Getting Started')
    await page.getByRole('button', { name: 'Page actions' }).click()
    await page.getByRole('menuitem', { name: 'Move to Trash' }).click()
    const question = activeAlertDialog(page)
    await expect(question).toContainText('Getting Started')
    await page.keyboard.press('Control+Tab')
    await page.keyboard.press('Control+p')
    await page.keyboard.press('Control+Shift+G')
    await question.getByRole('button', { name: 'Cancel' }).click()
    await expect(question).toHaveCount(0)
    await expect(pageTitle(page)).toHaveText('Getting Started')
    await expect(page.getByTestId('command-palette-input')).toHaveCount(0)

    await page.keyboard.press('Control+Tab')
    await expect(pageTitle(page)).toHaveText('Quick Notes')
  })
})

// ===========================================================================
// 2. Block drawer shortcuts
//
// Each chord is handled while a block is focused: Ctrl+Shift+P / Ctrl+Shift+Y
// are editor KEY_RULES (use-block-keyboard.ts `openPropertiesDrawer` /
// `openBlockHistory`) and Ctrl+Shift+D is the document-level `openDatePicker`
// listener (useBlockTreeKeyboardShortcuts.ts), gated on `storeOwnsBlock`. All
// three require a focused, store-owned block, so each test focuses a block
// first, then asserts the corresponding surface becomes visible.
// ===========================================================================

test.describe('Block drawer shortcuts @editor @pages @settings', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Ctrl+Shift+P opens the block properties drawer', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await focusBlock(page)

    // Press Ctrl+Shift+P → openPropertiesDrawer sets propertyDrawerBlockId,
    // mounting the BlockPropertyDrawerSheet for the focused block.
    await page.keyboard.down('Control')
    await page.keyboard.down('Shift')
    await page.keyboard.press('p')
    await page.keyboard.up('Shift')
    await page.keyboard.up('Control')

    // The drawer (a right-side Sheet) is visible with its "Block properties"
    // title — the user-visible effect for the focused block.
    await expect(page.getByRole('dialog', { name: 'Block properties' })).toBeVisible()
  })

  test('Ctrl+Shift+Y opens the block history drawer', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await focusBlock(page)

    // Press Ctrl+Shift+Y → openBlockHistory sets historyBlockId, mounting the
    // BlockHistorySheet for the focused block.
    await page.keyboard.down('Control')
    await page.keyboard.down('Shift')
    await page.keyboard.press('y')
    await page.keyboard.up('Shift')
    await page.keyboard.up('Control')

    // The history side-sheet is visible with its "Block history" title.
    await expect(page.getByRole('dialog', { name: 'Block history' })).toBeVisible()
  })

  test('Ctrl+Shift+D opens the date picker for the focused block', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await focusBlock(page)

    // Press Ctrl+Shift+D → openDatePicker (document-level handler) opens the
    // floating BlockDatePicker in 'date' mode for the focused, owned block.
    await page.keyboard.down('Control')
    await page.keyboard.down('Shift')
    await page.keyboard.press('d')
    await page.keyboard.up('Shift')
    await page.keyboard.up('Control')

    // The date picker popup is visible (data-testid="date-picker-popup").
    await expect(page.getByTestId('date-picker-popup')).toBeVisible()
  })
})

// The rest of the tab strip from the keyboard: Ctrl+digit selects a
// tab, and a focused tab takes arrows, Home, End, Delete and Backspace.
test.describe('Tab strip keys @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Ctrl+1 and Ctrl+3 … Ctrl+8 switch to that tab', async ({ page }) => {
    await openPage(page, 'Getting Started')
    for (let i = 0; i < 7; i++) await openPageInNewTab(page, 'Quick Notes')
    const tabs = page.getByRole('tab')
    await expect(tabs).toHaveCount(8)
    await expect(tabs.nth(7)).toHaveAttribute('aria-selected', 'true')

    // Ctrl+2 and Ctrl+9 are pressed in `obsidian-keymap.spec.ts`.
    for (const n of [1, 3, 4, 5, 6, 7, 8]) {
      await page.keyboard.press(`Control+${n}`)
      await expect(tabs.nth(n - 1)).toHaveAttribute('aria-selected', 'true')
      await expect(tabs.and(page.locator('[aria-selected="true"]'))).toHaveCount(1)
    }
  })

  test('a focused tab moves with the arrows, Home and End, and Delete or Backspace closes it', async ({
    page,
  }) => {
    const titles = ['Getting Started', 'Quick Notes', 'Projects']
    await openPage(page, titles[0] as string)
    for (const title of titles.slice(1)) {
      await openPageInNewTab(page, title)
    }
    const tabs = page.getByRole('tab')
    await expect(tabs).toHaveText(titles)
    const expectActive = async (i: number) => {
      await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true')
      await expect(tabs.nth(i)).toBeFocused()
      await expect(pageTitle(page)).toHaveText(titles[i] as string)
    }

    await tabs.nth(0).click()
    await expectActive(0)
    await page.keyboard.press('ArrowRight')
    await expectActive(1)
    await page.keyboard.press('End')
    await expectActive(2)
    await page.keyboard.press('Home')
    await expectActive(0)
    await page.keyboard.press('ArrowLeft')
    await expectActive(2)

    await page.keyboard.press('Delete')
    await expect(tabs).toHaveText(titles.slice(0, 2))
    await tabs.nth(0).click()
    await page.keyboard.press('Backspace')
    // One tab left, so the strip hides; its page is the one showing.
    await expect(tabs).toHaveCount(0)
    await expect(pageTitle(page)).toHaveText('Quick Notes')
  })
})
