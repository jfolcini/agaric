import { expect, type Locator, type Page } from '@playwright/test'

/**
 * Wait for the app to fully boot (BootGate resolved, app shell painted).
 *
 * The signal differs by viewport. On desktop the sidebar is pinned and its
 * "Journal" nav button is the shell's first reliably-visible control. On
 * mobile there is NO persistent sidebar at all — the 48px icon rail was
 * retired in favour of the header hamburger, and a closed Sheet mounts
 * nothing — so the hamburger is the mobile equivalent. Accept either, so one
 * helper serves both profiles.
 *
 * `includeHidden`: on a first run the welcome dialog opens over the shell and
 * `aria-hidden`s it, and a role locator then finds no Journal button unless a
 * poll happened to land before the dialog's lazy chunk did.
 */
export async function waitForBoot(page: Page) {
  await page.goto('/')
  const desktopNav = page.getByRole('button', {
    name: 'Journal',
    exact: true,
    includeHidden: true,
  })
  const mobileTrigger = page.getByTestId('mobile-sidebar-trigger')
  await expect(desktopNav.or(mobileTrigger).first()).toBeVisible()
}

/**
 * Open the mobile navigation drawer and return the Sheet locator.
 *
 * Below the 768px breakpoint the sidebar only exists while this Sheet is
 * open. Every mobile spec that needs a sidebar control goes through here.
 */
export async function openMobileSidebar(page: Page): Promise<Locator> {
  const trigger = page.getByTestId('mobile-sidebar-trigger')
  // Back stands in the menu button's place in a Settings section, where it leads to the list, and
  // on an open page, where the way to the drawer is another view.
  if (await phoneMenuOrBack(page)) {
    const toSections = page.getByRole('button', { name: 'Back to all settings', exact: true })
    if (await toSections.isVisible()) await toSections.click()
    else await tapPhoneNavCell(page, 'Journal')
  }
  await expect(trigger).toBeVisible()
  await trigger.click()
  const sheet = page.locator('[data-mobile="true"]')
  await expect(sheet).toBeVisible()
  return sheet
}

/** Waits for the top bar's first button; whether it is a page's Back and not the menu button. */
async function phoneMenuOrBack(page: Page): Promise<boolean> {
  const back = page.locator('[data-bar-back]')
  await expect(
    page.getByTestId('mobile-sidebar-trigger').or(back).filter({ visible: true }),
  ).toBeVisible()
  return back.isVisible()
}

/** What a touch phone's bottom bar goes to; its drawer has the rest. */
const PHONE_NAV_CELLS: ReadonlySet<string> = new Set(['Journal', 'Agenda', 'Pages', 'Search'])

/** A touch phone's bottom bar, once no field's focus hides it, as the keyboard put away leaves it. */
export async function phoneNavBar(page: Page): Promise<Locator> {
  const bar = page.getByTestId('phone-nav-bar')
  // More than once: a menu that closes gives the focus back to the editor a moment later.
  await expect(async () => {
    if (!(await bar.isVisible())) {
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      })
    }
    await expect(bar).toBeVisible({ timeout: 500 })
  }).toPass({ timeout: 15_000 })
  return bar
}

/**
 * One retried step: a page just made focuses its first block late, which hides the bar again.
 * The click's limit is one no click that landed reaches, or a second try would look for the
 * bar behind the sheet the first one opened.
 */
async function tapPhoneNavCell(page: Page, name: string): Promise<void> {
  await expect(async () => {
    const bar = await phoneNavBar(page)
    await bar.getByRole('button', { name, exact: true }).click({ timeout: 5000 })
  }).toPass({ timeout: 20_000 })
}

/**
 * Navigate to a top-level view at mobile widths. A touch phone's bottom bar has
 * Journal, Agenda and Pages, and Search as a sheet that leads on to the view.
 * The rest, and everything in a narrow mouse window: hamburger → drawer → tap
 * the destination → wait for the drawer to dismiss itself.
 *
 * Waiting for the dismissal matters twice over: the drawer covers most of the
 * viewport, so any measurement taken before it closes measures the drawer; and
 * the auto-close IS the contract (`AppSidebar`'s `dismissOnMobile`), so a
 * regression that leaves it open fails here rather than silently downstream.
 */
export async function navigateMobile(page: Page, view: string) {
  await phoneMenuOrBack(page)
  if (PHONE_NAV_CELLS.has(view) && (await page.getByTestId('phone-nav-bar').count()) > 0) {
    const cell = page.getByTestId('phone-nav-bar').locator('button', { hasText: view })
    const there = (await cell.getAttribute('aria-current')) !== null
    // On an open page, scrolled down, the lit cell goes to its top first.
    if (view === 'Pages' && there) {
      await page.locator('#main-content').evaluate((el) => el.scrollTo(0, 0))
    }
    await tapPhoneNavCell(page, view)
    if (view === 'Search' && !there) {
      await page.getByTestId('palette-escalation-footer').click()
      await expect(page.getByTestId('search-sheet')).toHaveCount(0)
    }
    return
  }
  const sheet = await openMobileSidebar(page)
  await sheet.getByRole('button', { name: sidebarItemName(view), exact: true }).click()
  await expect(sheet).toHaveCount(0)
}

/** A sidebar item's accessible name: Trash's gains its item count. */
function sidebarItemName(view: string): string | RegExp {
  return view === 'Trash' ? /^Trash\b/ : view
}

/**
 * Views opened from a Pages header button rather than the sidebar,
 * keyed by label. Matched exactly on the desktop buttons and as a substring in
 * the phone ⋮ menu.
 */
const PAGES_HEADER_VIEWS: Readonly<Record<string, string | RegExp>> = {
  'Advanced query': 'Advanced query',
  Templates: 'Templates',
}

/**
 * Navigate to a view by its label at whatever width the page currently is.
 *
 * Desktop clicks the pinned sidebar; mobile goes through the hamburger. Use
 * this in specs that change viewport size mid-test, or that run at a width
 * near the 768px breakpoint — a hardcoded `[data-slot="sidebar"]` click is
 * simply unreachable below it now that the icon rail is gone. Views outside
 * the sidebar go through their home: `PAGES_HEADER_VIEWS` through
 * Pages, Status through Settings › App health, History through Trash.
 */
export async function navigateToView(page: Page, view: string) {
  const headerButtonName = PAGES_HEADER_VIEWS[view]
  if (headerButtonName !== undefined) {
    await navigateToView(page, 'Pages')
    // A phone's Pages header keeps these in its ⋮ menu.
    const more = page.getByTestId('page-browser-more')
    const button = page
      .locator('.page-browser-header')
      .getByRole('button', { name: headerButtonName, exact: true })
    // Which of the two it is shows only once the header has mounted.
    await more.or(button).first().waitFor()
    if (await more.isVisible()) {
      await more.click()
      await page
        .getByTestId('saved-views-menu')
        .getByRole('button', { name: headerButtonName })
        .click()
      return
    }
    await button.click()
    return
  }
  if (view === 'Status') {
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'App health')
    await expect(page.getByTestId('settings-panel-status')).toBeVisible()
    return
  }
  if (view === 'History') {
    await navigateToView(page, 'Trash')
    await page.getByRole('button', { name: 'Edit history', exact: true }).click()
    return
  }
  // Right after `setViewportSize` the layout may not have switched yet, so a
  // phone width alone routes through the hamburger, which waits for it.
  const phoneWidth = (page.viewportSize()?.width ?? Infinity) < 768
  if (phoneWidth || (await page.getByTestId('mobile-sidebar-trigger').isVisible())) {
    await navigateMobile(page, view)
    return
  }
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: sidebarItemName(view), exact: true })
    .click()
  await afterFrame(page)
}

/**
 * A view, menu or popover that opens takes the focus, or starts to hear presses, a frame later.
 * An observer first reports in the next frame, after the frame's callbacks, and `page.clock`,
 * which holds `requestAnimationFrame`, does not reach it.
 */
export async function afterFrame(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const observer = new IntersectionObserver(() => {
          observer.disconnect()
          resolve()
        })
        observer.observe(document.documentElement)
      }),
  )
}

/**
 * The level-1 heading each top-level view shows once it has switched, keyed by
 * its `navigateToView` label (Status is a Settings tab, so its heading is
 * Settings'; the Journal's is the weekday).
 */
export const VIEW_HEADING = {
  Journal: /^\w+day$/,
  Pages: 'Pages',
  Search: 'Search',
  Tags: 'Tags',
  Settings: 'Settings',
  Graph: 'Graph',
  Templates: 'Templates',
  'Advanced query': 'Advanced query',
  Status: 'Settings',
  History: 'History',
  Trash: 'Trash',
} as const satisfies Record<string, string | RegExp>

export type TopLevelView = keyof typeof VIEW_HEADING

/**
 * The view is the one asked for and has finished loading: its heading shows,
 * and no loading skeleton (`aria-busy`, the app's one loading contract) is left,
 * neither the lazy-chunk fallback nor a view's own data skeleton.
 */
export async function expectViewLoaded(page: Page, view: TopLevelView): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(VIEW_HEADING[view])
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
}

/** Unfold the counters of Settings › App health. */
export async function openHealthDetails(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Expand Details for a bug report' }).click()
}

/**
 * Open a Settings tab on whatever device the page is: a tab of the rail, or on
 * a phone a row of the section list, going Back to the list from another
 * section first.
 */
export async function openSettingsTab(page: Page, name: string) {
  const tab = page.getByRole('tab', { name, exact: true })
  const sections = page.getByRole('navigation', { name: 'Settings', exact: true })
  const back = page.getByRole('button', { name: 'Back to all settings', exact: true })
  const sectionTitle = page
    .locator('[data-slot="header-bar"]')
    .getByRole('heading', { name, level: 2, exact: true })
  await expect(tab.or(sections).or(back)).toBeVisible()
  if (await tab.isVisible()) {
    await tab.click()
    return
  }
  if (await back.isVisible()) {
    if (await sectionTitle.isVisible()) return
    await back.click()
  }
  await sections.getByRole('button', { name, exact: true }).click()
  await expect(sectionTitle).toBeVisible()
}

/** Open Settings → Data and wait for its lazy-loaded import panel. */
export async function navigateToDataSettings(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('tab', { name: 'Data' }).click()
  await expect(page.locator('[data-testid="import-panel-title"]')).toBeVisible()
}

/**
 * Switch the active space through the sidebar SpaceSwitcher. Returns once its list has closed:
 * while the list plays its exit animation it is still a layer, and takes the next Escape.
 */
export async function switchToSpace(page: Page, name: string): Promise<void> {
  const switcher = page.getByRole('combobox', { name: 'Switch space', exact: true })
  await switcher.click()
  await page.getByRole('option', { name, exact: true }).click()
  // The switcher's own list, not any listbox: the view switched to may hold one (query results).
  await expect(switcher).toHaveAttribute('aria-expanded', 'false')
}

export const pageTitle = (page: Page) => page.locator('[aria-label="Page title"]')

/** Navigate to the page editor for a given page title. */
export async function openPage(page: Page, title: string) {
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Pages', exact: true })
    .click()
  // Not the row of recent pages above the list, which may name it too.
  await page.locator('#main-content').getByText(title, { exact: true }).click()
  await expect(page.locator('[aria-label="Page title"]')).toBeVisible()
  await afterFrame(page)
  await expect(page.locator('.block-tree-loading')).toHaveCount(0)
}

/** `Ctrl+T`: pick `title` in the page search it opens, which brings the page up in a new tab. */
export async function openPageInNewTab(page: Page, title: string) {
  await page.keyboard.press('Control+t')
  await page.getByTestId('command-palette-input').fill(title)
  await page
    .getByTestId('command-palette')
    .locator('[cmdk-item][data-value^="page:"]')
    .filter({ hasText: title })
    .first()
    .click()
  await expect(pageTitle(page)).toHaveText(title)
}

/** Open a touch phone's search sheet, on *All pages*, from the bottom bar, and let it slide in. */
export async function openSearchSheet(page: Page): Promise<Locator> {
  await tapPhoneNavCell(page, 'Search')
  const sheet = page.getByTestId('search-sheet')
  await expect(sheet).toBeVisible()
  await expect(page.getByTestId('search-sheet-segment-all-pages')).toHaveAttribute(
    'data-state',
    'on',
  )
  return sheet
}

/**
 * Navigate to the page editor for a given page title at a MOBILE / coarse-
 * pointer viewport (iPhone-class, ≤ md breakpoint).
 *
 * The desktop sidebar (`[data-slot="sidebar"]`) is `hidden` below the `md`
 * breakpoint, so `openPage`'s "click the Pages button, then the page title"
 * path is unreachable on a 390px touch context — its `getByText(title).click()`
 * fails with "element is not visible". The bottom bar's Search instead opens the
 * unified search sheet on its all-pages segment, the command palette, whose
 * page-header result row calls `navigateToPage` exactly like the desktop
 * sidebar click does.
 */
export async function openPageMobile(page: Page, title: string) {
  const sheet = await openSearchSheet(page)

  const paletteInput = page.getByTestId('command-palette-input')
  await expect(paletteInput).toBeVisible()
  await paletteInput.fill(title)

  // The page-header result row (`palette-page-header-<id>`) carries the page
  // title; click the one whose accessible text matches. Navigating closes the
  // sheet and mounts the page editor.
  const pageRow = page
    .locator('[data-testid^="palette-page-header-"]')
    .filter({ hasText: title })
    .first()
  await expect(pageRow).toBeVisible()
  await pageRow.click()

  await expect(sheet).toHaveCount(0)
  await expect(page.locator('[aria-label="Page title"]')).toBeVisible()
  await afterFrame(page)

  // The page-title header mounts a beat before the BlockTree finishes its
  // async fetch+render of the child rows. Under CI parallel load (many specs
  // sharing one Vite dev server) that gap widens, so a caller that immediately
  // queries a block — e.g. `sortable-block` `.nth(2)` — can race an empty list
  // and time out. Wait for the first content row to render so navigation has
  // truly settled before we return. (`first()` is enough; any seeded page that
  // this helper navigates to has at least one block, a row in block mode or a
  // paragraph in page mode, or is a canvas.)
  await expect(
    page
      .locator(
        '[data-testid="sortable-block"], [data-testid="page-mode-editor"] [data-page-block], [data-testid="canvas-viewport"]',
      )
      .first(),
  ).toBeVisible()
}

/**
 * Navigate away and back to force `BlockTree` to re-fetch from the mock backend.
 *
 * Used in undo/redo flows. Block-level undo (`useUndoShortcuts`) calls
 * `undoOp` / `undoPageGroup` against the mock, which mutates the mock's in-memory state,
 * but the frontend's `BlockTree` doesn't auto-refresh on undo. Navigating to
 * Tags and back triggers a full re-render with the post-undo state.
 */
export async function reopenPage(page: Page, title: string) {
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Tags', exact: true })
    .click()
  await expect(page.getByTestId('header-label')).toContainText('Tags')
  await openPage(page, title)
}

/** Open the page titled exactly `title` from Pages, after leaving the current view. */
export async function reopenTitled(page: Page, title: string) {
  await navigateToView(page, 'Tags')
  await navigateToView(page, 'Pages')
  await page.locator(`span[data-page-title="${title}"]`).click()
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
}

/**
 * Create a page called `title` from the Pages view: its header's New
 * Page button opens the New page dialog, Enter creates the page, and the new
 * page opens in the editor. The page must already be on the Pages view.
 * Returns once the page has focused the first block it seeds: that focus lands
 * after the title shows, and dismisses a menu opened in between.
 */
export async function createPageFromPagesView(page: Page, title: string): Promise<void> {
  await page
    .locator('.page-browser-header')
    .getByRole('button', { name: 'New page', exact: true })
    .click()
  // A dialog on desktop, a bottom sheet on a phone: both carry this id.
  const input = page.getByTestId('new-page-dialog').getByRole('textbox', { name: 'New page title' })
  await expect(input).toBeFocused()
  await input.fill(title)
  await input.press('Enter')
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
  await expect(page.locator('[data-testid="block-editor"] [contenteditable="true"]')).toBeFocused()
}

/** The Tags view's field, which finds a tag and offers to create the name none has. */
export function tagField(page: Page): Locator {
  return page.getByRole('textbox', { name: 'Find or create a tag' })
}

/** Creates `name` from the Tags view, which stays open. */
export async function createTagInView(page: Page, name: string): Promise<void> {
  await tagField(page).fill(name)
  await page.getByRole('button', { name: `Create "#${name}"`, exact: true }).click()
}

/** Picks an entry of the ⋮ on `name`'s row in the Tags view. */
export async function pickTagAction(
  page: Page,
  name: string,
  action: 'Set tag color' | 'Rename tag' | 'Delete tag',
): Promise<void> {
  await page.getByRole('button', { name: `Actions for ${name}`, exact: true }).click()
  await page.getByRole('menuitem', { name: action, exact: true }).click()
}

/** List the Agenda without headings, where a row says the date that its heading would. */
export async function ungroupAgenda(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'View', exact: true }).click()
  await page.getByRole('list', { name: 'Group by' }).getByText('None', { exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('agenda-group-header')).toHaveCount(0)
  // While it closes it takes the focus back, and that closes a popover opened meanwhile.
  await expect(page.locator('[data-slot="popover-content"]')).toHaveCount(0)
}

/** Runs a worker's frames one after the other. By message: a timer waits 4 ms. */
const NO_PAUSE = `{
  const later = self.setTimeout
  const steps = []
  const { port1, port2 } = new MessageChannel()
  port1.onmessage = () => steps.shift()()
  self.setTimeout = (run, ms) => {
    if (ms > 17) return later(run, ms)
    steps.push(run)
    port2.postMessage(null)
  }
}
`

/**
 * Let the graph's layout worker take a step every `pause` ms, where the app's takes one a frame: the
 * layout still moves to its rest, in a fraction of the time. A press on a node warms the layout up
 * for as long as it lasts, so without a pause it can come to rest elsewhere. Returns what gives the
 * graphs opened from then on the app's own pace.
 */
export async function quickGraphLayout(
  page: Page,
  { pause = 0 }: { pause?: number } = {},
): Promise<() => Promise<void>> {
  const pace =
    pause === 0
      ? NO_PAUSE
      : `{ const later = self.setTimeout; self.setTimeout = (run, ms) => later(run, Math.min(ms, ${pause})) }\n`
  const worker = '**/assets/graph-worker-*.js'
  await page.route(worker, async (route) => {
    // Node's own: the page's request ends with its test, which may not wait for the layout.
    const script = await (await fetch(route.request().url())).text()
    await route.fulfill({
      contentType: 'text/javascript',
      body: pace + script,
    })
  })
  return () => page.unroute(worker)
}
