/**
 * E2E — menu / popover / dropdown open → item → Escape → focus-restore flows.
 *
 * These non-touch surfaces have unit coverage but no end-to-end proof
 * that, in the real app shell, the trigger opens the overlay, an item inside
 * fires, and dismissal (Escape / outside-click / select) both closes the
 * overlay AND restores focus to the trigger. We assert on rendered DOM only —
 * a visible popover, a checked item, `toBeFocused()` — never component
 * internals.
 *
 * Surfaces covered:
 *   1. TabBar tab switcher               (src/components/layout/TabBar.tsx)
 *   2. The Add filter menu               (src/components/filters/AddFilterMenu.tsx)
 *   3. Add filter in Search              (src/components/search/FilterHelperPopover.tsx)
 *   4. JournalCalendarDropdown           (src/components/journal/JournalCalendarDropdown.tsx)
 *
 * Harness: the established `./helpers` exports (`waitForBoot`, `openPage`,
 * `openSearchView`, `activePopover`) — no bespoke scaffolding.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activePopover,
  afterFrame,
  deleteBlockViaContextMenu,
  expect,
  focusBlock,
  ipc,
  navigateToView,
  openAddFilter,
  openPage,
  openPageInNewTab,
  openSearchView,
  pickFilterRow,
  renderedFrame,
  seedLinksTo,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

// ===========================================================================
// 1. TabBar tab switcher
// ===========================================================================
//
// The TabBar renders on a desktop viewport with two or more tabs; Ctrl+T
// opens a page in a second tab. The caret left of the tabs
// opens the switcher (its filter flow is in tab-switcher.spec.ts).

test.describe('TabBar tab switcher (#1171 surface 1) @pages', () => {
  test('open → switch tab → Escape closes and restores focus to the caret', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await openPageInNewTab(page, 'Getting Started')

    const tablist = page.getByRole('tablist', { name: 'Editor tabs' })
    await expect(tablist.getByRole('tab', { selected: true })).toHaveCount(1)
    const caret = page.getByRole('button', { name: 'Switch tab', exact: true })
    const switcher = page.getByRole('dialog', { name: 'Switch tab' })

    await caret.click()
    const rows = switcher.getByRole('option')
    await expect(rows).toHaveCount(2)
    await rows.nth(0).click()
    await expect(switcher).toHaveCount(0)
    await expect(tablist.getByRole('tab').nth(0)).toHaveAttribute('aria-selected', 'true')

    await caret.click()
    await expect(switcher).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(switcher).toHaveCount(0)
    await expect(caret).toBeFocused()
  })
})

// ===========================================================================
// 2. The Add filter menu: a row with a form, the way back, and Escape
// ===========================================================================

test.describe('The Add filter menu (#7603) @pages @search', () => {
  test('a row opens its form, the arrow leads back to that row, and Escape restores the button', async ({
    page,
  }) => {
    await waitForBoot(page)
    await seedLinksTo(page, SEED_IDS.PAGE_GETTING_STARTED, 5)
    await openPage(page, 'Getting Started')
    const refs = page.getByTestId('linked-references')
    const trigger = refs.getByRole('button', { name: 'Add filter', exact: true })

    await trigger.click()
    const rows = page.getByTestId('add-filter-menu').getByRole('button')
    await expect(rows.first()).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(rows.nth(1)).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    await expect(rows.last()).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(rows).toHaveCount(0)

    const pop = await pickFilterRow(page, 'Source page', refs)
    await expect(pop.getByRole('heading', { name: 'Source page' })).toBeVisible()
    const back = pop.getByRole('button', { name: 'Back to all filters' })
    await expect(back).toBeFocused()
    await back.press('Enter')
    await expect(pop.getByRole('button', { name: /^Source page/ })).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(pop).toHaveCount(0)
    await expect(trigger).toBeFocused()

    // It opens on the menu again, and a page picked in the form closes it.
    await pickFilterRow(page, 'Source page', refs)
    await pop.getByRole('button', { name: /^Quick Notes/ }).click()
    await expect(pop).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await expect(refs.getByRole('group', { name: /source page is Quick Notes/ })).toBeVisible()
  })
})

// ===========================================================================
// The room between a menu or a label and the window's edge
// ===========================================================================

test("a right-click menu and a button's label keep 8 px off the window's edge @pages", async ({
  page,
}) => {
  // Low enough for a row's menu to reach the window's foot.
  await page.setViewportSize({ width: 1280, height: 400 })
  await waitForBoot(page)
  const room = (box: Locator) =>
    box.evaluate((el) => {
      const { right, bottom } = el.getBoundingClientRect()
      return Math.round(Math.min(innerWidth - right, innerHeight - bottom))
    })
  await page.getByRole('button', { name: /^Go to…/ }).hover()
  const label = page.locator('[data-slot="tooltip-content"]')
  await expect(label).toBeVisible()
  await expect.poll(() => room(label)).toBe(8)

  await navigateToView(page, 'Pages')
  const last = page.getByRole('row').filter({ hasText: /\w/ }).last()
  await last.scrollIntoViewIfNeeded()
  await last.click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await expect.poll(() => room(menu)).toBe(8)
})

test('a right-click menu taller than the window scrolls to its last row @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  await page.setViewportSize({ width: 1280, height: 70 })
  // Not a click: a window this low shows nothing of the title to press.
  await page.getByLabel('Page title', { exact: true }).dispatchEvent('contextmenu')
  const menu = page.getByRole('menu')
  const last = menu.getByRole('menuitem').last()
  await expect(menu).toBeInViewport({ ratio: 1 })
  await expect(last).not.toBeInViewport({ ratio: 1 })
  await menu.hover()
  await page.mouse.wheel(0, 1000)
  await expect(last).toBeInViewport({ ratio: 1 })
})

// ===========================================================================
// What lies over a message
// ===========================================================================

test.describe('a message in the corner @editor @pages', () => {
  const message = (page: Page) => page.locator('[data-sonner-toast]')
  const row = (page: Page, id: string) =>
    page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
  const boxOf = async (of: Locator) => {
    const box = await of.boundingBox()
    if (!box) throw new Error('it is not on the page')
    return box
  }
  /** Whether `opened`, not the message, hears a press where the two meet. */
  const hearsThePress = async (page: Page, opened: Locator) => {
    const [a, b] = [await boxOf(opened), await boxOf(message(page))]
    const left = Math.max(a.x, b.x)
    const right = Math.min(a.x + a.width, b.x + b.width)
    const top = Math.max(a.y, b.y)
    const foot = Math.min(a.y + a.height, b.y + b.height)
    expect(Math.min(right - left, foot - top), 'the two overlap').toBeGreaterThan(8)
    return opened.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), [
      (left + right) / 2,
      (top + foot) / 2,
    ] as const)
  }

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await deleteBlockViaContextMenu(page, row(page, SEED_IDS.BLOCK_GS_1))
    await expect(message(page)).toHaveAttribute('data-mounted', 'true')
  })

  test('the block menu opened over it takes the press', async ({ page }) => {
    await row(page, SEED_IDS.BLOCK_GS_2).click({ button: 'right' })
    const menu = page.getByRole('menu', { name: 'Block actions' })
    await expect(menu.getByRole('menuitem').last()).toBeInViewport({ ratio: 1 })
    expect(await hearsThePress(page, menu)).toBe(true)
  })

  test('the page’s menu opened over it takes the press', async ({ page }) => {
    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    const menu = activePopover(page)
    await expect(menu).toBeInViewport({ ratio: 1 })
    expect(await hearsThePress(page, menu)).toBe(true)
  })

  test('the list of commands opened over it takes the press', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 640 })
    await focusBlock(page, 1)
    await page.keyboard.press('End')
    await typeSlashCommand(page, '')
    expect(await hearsThePress(page, page.getByTestId('suggestion-popup'))).toBe(true)
  })

  test('a button’s label still up as a dialog opens is under its scrim', async ({ page }) => {
    await page.getByRole('button', { name: /^Go to…/ }).hover()
    const label = page.locator('[data-slot="tooltip-content"]')
    await expect(label).toBeVisible()
    await page.keyboard.press('Control+p')
    await expect(page.getByTestId('command-palette')).toBeVisible()
    // It hears no press, so what paints on top is read from the two styles.
    const level = (el: Element) => Number(getComputedStyle(el).zIndex)
    const scrim = await page.locator('[data-slot="dialog-overlay"]').evaluate(level)
    const wrapper = page.locator('[data-radix-popper-content-wrapper]').filter({ has: label })
    expect(await wrapper.evaluate(level)).toBeLessThanOrEqual(scrim)
  })

  test('it stays over a dialog’s scrim, where its button works', async ({ page }) => {
    await page.keyboard.press('Control+p')
    await expect(page.getByTestId('command-palette')).toBeVisible()
    await message(page).getByRole('button', { name: 'Undo', exact: true }).click({ timeout: 2000 })
    await expect(row(page, SEED_IDS.BLOCK_GS_1)).toBeVisible()
  })
})

// ===========================================================================
// 3. Add filter in Search
// ===========================================================================

test.describe('Add filter in Search (#1171 surface 3) @search', () => {
  test.beforeEach(async ({ page }) => {
    await openSearchView(page)
  })

  test('picking a tag in its form adds the token and closes the menu', async ({ page }) => {
    const pop = await pickFilterRow(page, 'Tag')
    await pop.getByRole('option', { name: 'work', exact: true }).click()
    await expect(pop).toHaveCount(0)
    await expect(page.getByTestId('filter-chip-bar')).toContainText('tag:#work')
  })

  test('Escape in the tag form closes the menu', async ({ page }) => {
    const pop = await pickFilterRow(page, 'Tag')
    await pop.getByRole('combobox').press('Escape')
    await expect(pop).toHaveCount(0)
    await expect(page.getByTestId('add-filter-button')).toBeFocused()
  })

  test('a press outside closes the menu', async ({ page }) => {
    const pop = await openAddFilter(page)
    await page.getByPlaceholder('Search blocks...').click()
    await expect(pop).toHaveCount(0)
  })
})

// ===========================================================================
// 4. JournalCalendarDropdown (journal date picker)
// ===========================================================================
//
// The date chip in JournalControls opens the calendar, a Popover holding a
// role="dialog" labelled "Date picker". The app boots into the journal daily
// view, so the chip is present without extra navigation.

test.describe('JournalCalendarDropdown (#1171 surface 4) @journal', () => {
  test('open → pick a date → dropdown closes and focus restores to the calendar button', async ({
    page,
  }) => {
    await waitForBoot(page)

    const calBtn = page.getByRole('button', { name: 'Open calendar picker' })
    await expect(calBtn).toBeVisible()
    await calBtn.click()

    // The dropdown is a role="dialog" labelled "Date picker".
    const dropdown = page.getByRole('dialog', { name: 'Date picker' })
    await expect(dropdown).toBeVisible()
    await expect(calBtn).toHaveAttribute('aria-expanded', 'true')

    // The week numbers and the caption's month and year pickers render.
    await expect(dropdown.getByRole('button', { name: /Go to week/ }).first()).toBeVisible()
    await expect(dropdown.getByRole('button', { name: / · Choose month$/ })).toBeVisible()
    await expect(dropdown.getByRole('button', { name: / · Choose year$/ })).toBeVisible()

    // Pick a real, in-month, non-selected day. react-day-picker renders each
    // day as a role="gridcell" with data-selected/data-outside markers
    // (DayPicker grid); the inner <button> is the click target. Selecting the
    // already-selected day would deselect (onSelect receives undefined → our
    // guard `day && onSelectDate(day)` no-ops), so we deliberately avoid
    // [data-today]/[data-selected]/[data-outside].
    const day = dropdown
      .locator(
        '[role="gridcell"]:not([data-outside]):not([data-selected]):not([data-today]) button',
      )
      .first()
    await expect(day).toBeVisible()
    await day.click()

    // Selecting a date closes the calendar and focus returns to the opener.
    await expect(page.getByRole('dialog', { name: 'Date picker' })).toHaveCount(0)
    await expect(calBtn).toBeFocused()
  })

  test('Escape closes the JournalCalendarDropdown and restores focus', async ({ page }) => {
    await waitForBoot(page)

    const calBtn = page.getByRole('button', { name: 'Open calendar picker' })
    await calBtn.click()
    await expect(page.getByRole('dialog', { name: 'Date picker' })).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'Date picker' })).toHaveCount(0)
    await expect(calBtn).toBeFocused()
  })

  test('an outside click closes the JournalCalendarDropdown', async ({ page }) => {
    await waitForBoot(page)

    const calBtn = page.getByRole('button', { name: 'Open calendar picker' })
    await calBtn.click()
    const dropdown = page.getByRole('dialog', { name: 'Date picker' })
    await expect(dropdown).toBeVisible()

    // Radix hears outside presses from a timer it sets as the calendar takes the focus.
    await expect(dropdown.locator(':focus')).toBeVisible()
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)))
    // The top-left corner, away from the calendar at the top-right.
    await page.mouse.click(8, 8)
    await expect(page.getByRole('dialog', { name: 'Date picker' })).toHaveCount(0)
  })

  test('the click that closes the calendar also presses the control it lands on', async ({
    page,
  }) => {
    await waitForBoot(page)
    const dateDisplay = page.getByTestId('date-display')
    const before = await dateDisplay.textContent()

    await page.getByRole('button', { name: 'Open calendar picker' }).click()
    await expect(page.getByRole('dialog', { name: 'Date picker' })).toBeVisible()

    await page.getByRole('button', { name: 'Previous day' }).click()
    await expect(page.getByRole('dialog', { name: 'Date picker' })).toHaveCount(0)
    await expect(dateDisplay).not.toHaveText(before ?? '')
  })
})

// ===========================================================================
// 5. The page menu and the page under it
// ===========================================================================

test('a scroll that takes the page menu’s button away closes the menu and stays where it is @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  await page.setViewportSize({ width: 1280, height: 400 })
  await page.getByRole('button', { name: 'Page actions', exact: true }).click()
  const menu = page.getByRole('menu', { name: 'Page actions' })
  await expect(menu).toBeVisible()

  const title = page.locator('[aria-label="Page title"]')
  const top = async () => (await title.boundingBox())?.y ?? 0
  const before = await top()
  await page.mouse.move(300, 300)
  await page.mouse.wheel(0, 80)
  await expect(menu).toHaveCount(0)
  // The focus goes back to the button out of view, without a scroll to it.
  await afterFrame(page)
  expect(await top()).toBeLessThan(before - 32)
})

// ===========================================================================
// 6. A menu opened while the editor of the page's first line loads
// ===========================================================================

test.describe('while the editor of a page without text loads @pages @editor', () => {
  /** Holds back the app's file `name` until the function returned is called. */
  async function holdBack(page: Page, name: string): Promise<() => void> {
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(new RegExp(`/assets/${name}-.*\\.js$`), async (route) => {
      await held
      await route.continue()
    })
    return release
  }

  /** Opens a page without text that six blocks link to. */
  async function openEmptyPage(page: Page): Promise<void> {
    await waitForBoot(page)
    const target = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: 'Late editor',
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    await seedLinksTo(page, target, 6)
    await openPage(page, 'Late editor')
    await expect(page.locator('li[data-block-id]')).toHaveCount(1)
  }

  /** The line with the edit whose editor is not there yet. */
  const waitingLine = (page: Page) => page.locator('.block-active:not(:has(.ProseMirror))')

  async function pickStateRow(menu: Locator): Promise<void> {
    await menu.getByText('State', { exact: true }).click()
    await expect(menu.getByRole('button', { name: 'None', exact: true })).toBeVisible()
  }

  test('the line has the caret once it is there', async ({ page }) => {
    const release = await holdBack(page, 'RovingEditorHost')
    await openEmptyPage(page)
    release()
    await expect(page.getByTestId('block-editor').locator('.ProseMirror')).toBeFocused()
  })

  test('the line has what was typed before it was there', async ({ page }) => {
    const release = await holdBack(page, 'RovingEditorHost')
    await openEmptyPage(page)
    await expect(waitingLine(page)).toHaveCount(1)
    await page.keyboard.type('first ')
    await waitingLine(page).click()
    await page.keyboard.type('line')
    release()
    await expect(page.getByTestId('block-editor').locator('.ProseMirror')).toHaveText('first line')
  })

  test('a menu opened then stays open', async ({ page }) => {
    const release = await holdBack(page, 'RovingEditorHost')
    await openEmptyPage(page)
    const menu = await openAddFilter(page, page.getByTestId('linked-references'))
    await expect(menu.locator(':focus')).toHaveCount(1)

    await expect(waitingLine(page)).toHaveCount(1)
    release()
    await expect(waitingLine(page)).toHaveCount(0)
    // An editor that takes the focus asks for it once more a frame later.
    await renderedFrame(page)
    await pickStateRow(menu)
  })

  test('the title keeps what is typed in it, and Enter goes on to the line', async ({ page }) => {
    const release = await holdBack(page, 'RovingEditorHost')
    await openEmptyPage(page)
    const title = page.getByRole('textbox', { name: 'Page title' })
    await title.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' ren')

    await expect(waitingLine(page)).toHaveCount(1)
    release()
    await expect(waitingLine(page)).toHaveCount(0)
    // An editor that takes the focus asks for it once more a frame later.
    await renderedFrame(page)
    await page.keyboard.type('amed')
    await expect(title).toHaveText('Late editor renamed')
    await page.keyboard.press('Enter')
    await page.keyboard.type('first line')
    await expect(page.getByTestId('block-editor').locator('.ProseMirror')).toHaveText('first line')
  })
  test('a menu opened while page mode loads stays open', async ({ page }) => {
    const release = await holdBack(page, 'PageModeEditor')
    await openEmptyPage(page)
    await page
      .getByRole('radiogroup', { name: 'Editing mode' })
      .getByRole('radio', { name: 'Page' })
      .click()
    const menu = await openAddFilter(page, page.getByTestId('linked-references'))
    await expect(menu.locator(':focus')).toHaveCount(1)

    release()
    await expect(page.getByTestId('page-mode-editor')).toBeVisible()
    await renderedFrame(page)
    await pickStateRow(menu)
  })
})
