// @real-backend
/**
 * E2E coverage for the Spaces flagship feature — switching,
 * creating, renaming, recolouring, deleting, and moving pages between
 * spaces, plus per-space content isolation.
 *
 * Before this spec the ONLY e2e coverage for spaces was
 * `spaces-coverage.spec.ts` (page creation routes through
 * `create_page_in_space`) and a `keyboard-collisions.spec.ts` test that
 * documents Alt+1 as a deliberate no-op because the mock seeded exactly
 * ONE space (`list_spaces` returned a hardcoded `[SPACE_PERSONAL]`
 * array). No spec ever created or switched to a second space, so a
 * regression in the switcher, the space-scoping filter, or the
 * create/rename/recolour/delete/move flows could pass the whole suite.
 *
 * Mock changes required (documented, not faked — see #2684's own
 * adversarial verification, which flagged this as necessary):
 *
 *   - `list_spaces` (src/lib/tauri-mock/handlers.ts) was a hardcoded
 *     one-element array. It now ALSO scans `blocks` for any
 *     `is_space='true'` block, so a space created via `create_space`
 *     during a test is actually discoverable on the next refresh.
 *   - `create_space` wrote `is_space` / `accent_color` to the op log
 *     only, never to the queryable `properties` map `list_spaces` reads.
 *     It now writes both, mirroring every other `set_property`-style
 *     handler in the file.
 *
 * Both changes are purely additive (the handlers were previously
 * write-only / unreachable) and do not touch the seeded `SPACE_PERSONAL`
 * entry's own behaviour, so no other spec's assumptions change.
 */

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeAlertDialog,
  clearConsoleErrors,
  createPageFromPagesView,
  expect,
  getConsoleErrors,
  getInvokeCalls,
  installIpcRecorder,
  ipc,
  navigateToView,
  openPage,
  openSettingsTab,
  settleBackend,
  showJournalPages,
  switchToSpace,
  test,
  waitForBoot,
} from './helpers'

const SWITCH_SPACE = 'Switch space'
const MANAGE_SPACES = 'Manage spaces…'

/** Click the sidebar "Pages" nav button, without asserting on the grid. */
async function clickPagesNav(page: import('@playwright/test').Page) {
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Pages', exact: true })
    .click()
}

/**
 * Open the Pages view and wait for the (non-empty) grid to render. A
 * space with zero pages hides the ARIA grid behind an empty-state
 * placeholder instead — use `clickPagesNav` directly for that case.
 */
async function openPagesView(page: import('@playwright/test').Page) {
  await clickPagesNav(page)
  await expect(page.getByRole('grid')).toBeVisible()
}

/** Open the SpaceSwitcher dropdown and select an option by its accessible name. */
async function selectSwitcherOption(
  page: import('@playwright/test').Page,
  name: string,
): Promise<void> {
  await page.getByRole('combobox', { name: SWITCH_SPACE, exact: true }).click()
  // The trigger wraps a hover Tooltip ("Tip: Alt+1-9 to switch spaces",
  // `delayDuration = 0` — src/components/ui/tooltip.tsx). Clicking the
  // trigger also hovers it, and its Radix popper occasionally renders on top
  // of the now-open SelectContent option list, intercepting the click below
  // (observed flake). Move the mouse off the trigger first so the tooltip
  // closes before selecting an option.
  await page.mouse.move(0, 0)
  await page.getByRole('option', { name, exact: true }).click()
}

/** Open Settings › Spaces from the switcher's *Manage spaces…* item; returns the tab panel. */
async function openSpacesSettings(
  page: import('@playwright/test').Page,
): Promise<import('@playwright/test').Locator> {
  await selectSwitcherOption(page, MANAGE_SPACES)
  const panel = page.getByTestId('settings-panel-spaces')
  await expect(panel).toBeVisible()
  return panel
}

/**
 * Open Settings › Spaces and create a space with the given name via the
 * inline create form (returns the tab panel). The new row's presence is
 * asserted before returning.
 */
async function createSpaceInSettings(
  page: import('@playwright/test').Page,
  name: string,
): Promise<import('@playwright/test').Locator> {
  const panel = await openSpacesSettings(page)
  await panel.getByRole('button', { name: 'Create new space', exact: true }).click()
  await panel.getByPlaceholder('New space name').fill(name)
  await panel.getByRole('button', { name: 'Create', exact: true }).click()
  // The new row's name lives inside an `<input value=…>` (SpaceNameEditor),
  // not a text node — `getByText` never matches it. Assert via the inputs'
  // values instead.
  await expect
    .poll(() =>
      panel
        .getByRole('textbox', { name: 'Rename space' })
        .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value)),
    )
    .toContain(name)
  return panel
}

test.describe('Spaces — create, switch, content isolation @spaces @journal @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('creating a space in Settings › Spaces adds it to the switcher and switching re-scopes the Pages list', async ({
    page,
  }) => {
    // Baseline: the seeded "Getting Started" page is visible in Personal.
    await openPagesView(page)
    await expect(
      page.locator('[data-page-item]').filter({ hasText: 'Getting Started' }),
    ).toBeVisible()

    await createSpaceInSettings(page, 'Side project')

    // The switcher trigger now lists the new space as a selectable option.
    await page.getByRole('combobox', { name: SWITCH_SPACE, exact: true }).click()
    await expect(page.getByRole('option', { name: 'Side project', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')

    await switchToSpace(page, 'Side project')

    // Top accent stripe now reflects the new active space, not the seed.
    await expect(page.getByTestId('space-top-stripe')).not.toHaveAttribute(
      'data-space-id',
      SEED_IDS.SPACE_PERSONAL,
    )

    // Content isolation: Side project is a brand-new space, so the Personal-only
    // seed pages are gone from its Pages list. It has ZERO pages at
    // this point, so the grid itself is hidden behind an empty-state
    // placeholder — use the plain nav click, not `openPagesView`.
    await clickPagesNav(page)
    await expect(
      page.locator('[data-page-item]').filter({ hasText: 'Getting Started' }),
    ).toHaveCount(0)
    await expect(page.locator('[data-page-item]').filter({ hasText: 'Quick Notes' })).toHaveCount(0)

    // A page created while Side project is active lands there, not in Personal.
    await page.getByRole('button', { name: 'Journal', exact: true }).click()
    await expect(page.locator('[data-testid="block-tree"]').first()).toBeVisible()
    const todayStr = await page.evaluate(() => {
      const d = new Date()
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    })
    // Its only page is that journal page, hidden by the default chip, so
    // the grid only renders once the chip is removed.
    await clickPagesNav(page)
    await expect(page.getByText('No pages outside the journal yet.')).toBeVisible()
    await showJournalPages(page)
    await expect(
      page.locator('[data-page-item]').filter({ hasText: new RegExp(todayStr) }),
    ).toBeVisible()

    // Switching back to Personal hides that journal page and restores
    // Personal's seed pages — isolation holds in both directions.
    await switchToSpace(page, 'Personal')
    await openPagesView(page)
    await expect(
      page.locator('[data-page-item]').filter({ hasText: 'Getting Started' }),
    ).toBeVisible()
  })

  // The journal stays mounted across a switch between two
  // spaces that are both on the journal view, and the switch lands in one
  // render with the new space's date. The page map it still holds is the old
  // space's; read as the new space's it created a second page for today.
  test('switching to a space whose journal is on today reuses its existing page', async ({
    page,
  }) => {
    // Noon of the real date, so the clock run below cannot carry the page past
    // midnight: a run begun at 23:59 crossed it and the page lost "today".
    const noon = new Date()
    noon.setHours(12, 0, 0, 0)
    await page.clock.install({ time: noon })
    const dateDisplay = page.locator('[data-testid="date-display"]')
    const { todayStr, yesterdayStr } = await page.evaluate(() => {
      const toIso = (d: Date) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      const today = new Date()
      const yesterday = new Date(today)
      yesterday.setDate(yesterday.getDate() - 1)
      return { todayStr: toIso(today), yesterdayStr: toIso(yesterday) }
    })

    // Personal's journal persisted on yesterday: it boots there, so today's
    // page is never auto-created and Personal's page map lacks today.
    await page.addInitScript(
      (blob) => localStorage.setItem('agaric:journal', blob),
      JSON.stringify({
        state: { currentDateBySpace: { [SEED_IDS.SPACE_PERSONAL]: yesterdayStr }, modeBySpace: {} },
        version: 1,
      }),
    )
    await waitForBoot(page)
    const yesterdayText = (await dateDisplay.textContent()) ?? ''

    // The seeded Work holds no pages; its journal auto-creates today's page on
    // first visit. Leave the journal first, so that visit mounts it fresh.
    await openSpacesSettings(page)
    await switchToSpace(page, 'Work')
    await page.getByRole('button', { name: 'Journal', exact: true }).click()
    await expect(page.locator('[data-testid="block-tree"]').first()).toBeVisible()
    const todayText = (await dateDisplay.textContent()) ?? ''
    expect(todayText).not.toBe(yesterdayText)

    // Back on Personal's journal, still yesterday: nothing auto-creates. The
    // remount happens past the page-map cache TTL (`PAGE_DATES_TTL_MS`), so
    // the map it holds is its own round trip, the one the shortcut trusts.
    await switchToSpace(page, 'Personal')
    await page.clock.runFor(61_000)
    await page.getByRole('button', { name: 'Journal', exact: true }).click()
    await expect(dateDisplay).toHaveText(yesterdayText)

    await installIpcRecorder(page)
    await switchToSpace(page, 'Work')
    await expect(dateDisplay).toHaveText(todayText)
    await expect(page.locator('[data-testid="block-tree"]').first()).toBeVisible()
    // The decision for Work came from Work's own data, not from Personal's map:
    // a probe scoped to Work, or Work's month fetched again by this mount (it
    // lands first when the journal-template lookup holds the decision back).
    const inWork = (calls: Array<Record<string, unknown>>) =>
      calls.filter(
        (c) => (c['scope'] as { space_id?: string } | undefined)?.space_id === SEED_IDS.SPACE_WORK,
      ).length
    await expect
      .poll(
        async () =>
          inWork(await getInvokeCalls(page, 'get_journal_page_by_date')) +
          inWork(await getInvokeCalls(page, 'list_journal_pages_in_range')),
      )
      .toBeGreaterThan(0)
    expect(await getInvokeCalls(page, 'create_page_in_space')).toEqual([])

    // Durable: Work holds exactly one page for today.
    await clickPagesNav(page)
    await showJournalPages(page)
    await expect(
      page.locator('[data-page-item]').filter({ hasText: new RegExp(todayStr) }),
    ).toHaveCount(1)
  })

  // A space with no open page lands on its journal for today, not on
  // an empty page editor saying "No page open".
  test('switching to a space never opened lands on its journal for today @journal', async ({
    page,
  }) => {
    await clickPagesNav(page)
    await switchToSpace(page, 'Work')

    const today = await page.evaluate(() =>
      new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    )
    await expect(page.locator('[data-testid="date-display"]')).toHaveText(today, {
      useInnerText: true,
    })
    await expect(page.locator('[data-testid="block-tree"]').first()).toBeVisible()
    await expect(page.getByText('No page open', { exact: true })).toHaveCount(0)
  })

  test('Alt+2 switches to the second space by alphabetical index', async ({ page }) => {
    // "Personal" < "Work" alphabetically, so Personal is Alt+1 (current
    // space, no-op — see keyboard-collisions.spec.ts) and Work is Alt+2.
    await page.keyboard.press('Alt+2')

    await expect(page.getByRole('combobox', { name: SWITCH_SPACE, exact: true })).toContainText(
      'Work',
    )
    await expect(page.getByTestId('space-top-stripe')).not.toHaveAttribute(
      'data-space-id',
      SEED_IDS.SPACE_PERSONAL,
    )
  })
})

test.describe('Spaces — rename, recolour, delete @spaces', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('renaming and recolouring a space updates the switcher and the top accent stripe', async ({
    page,
  }) => {
    const panel = await openSpacesSettings(page)

    // Rows render alphabetically (list_spaces sorts by name):
    // Personal (0), Work (1).
    const rows = panel.locator('[data-slot="space-manage-row"]')
    const names = () =>
      rows
        .getByRole('textbox', { name: 'Rename space' })
        .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))

    // Recolouring the active space reaches its dot and the stripe with no
    // other change to carry it.
    const personalRow = rows.first()
    await personalRow.getByRole('radio', { name: 'Rose' }).click()
    await expect(page.getByTestId('space-top-stripe')).toHaveAttribute('style', /accent-rose/)
    await expect(page.getByTestId('space-switcher-accent-dot')).toHaveAttribute(
      'style',
      /accent-rose/,
    )

    // Escape leaves a rename without saving it: the re-read below still
    // finds Personal.
    const personalName = personalRow.getByRole('textbox', { name: 'Rename space' })
    await personalName.fill('Never saved')
    await personalName.press('Escape')
    await expect(personalName).toHaveValue('Personal')

    const workRow = rows.nth(1)
    const nameInput = workRow.getByRole('textbox', { name: 'Rename space' })
    await expect(nameInput).toHaveValue('Work')
    await nameInput.fill('Work Renamed')
    await nameInput.press('Enter')
    await expect(nameInput).toHaveValue('Work Renamed')
    const violetSwatch = workRow.getByRole('radio', { name: 'Violet' })
    await violetSwatch.click()
    await expect(violetSwatch).toBeChecked()

    await navigateToView(page, 'Journal')
    await openSpacesSettings(page)
    await expect.poll(names).toEqual(['Personal', 'Work Renamed'])

    await switchToSpace(page, 'Work Renamed')

    // Switcher's accent dot and the top stripe both carry the new token.
    await expect(page.getByTestId('space-switcher-accent-dot')).toHaveAttribute(
      'style',
      /accent-violet/,
    )
    await expect(page.getByTestId('space-top-stripe')).toHaveAttribute('style', /accent-violet/)
  })

  test('deleting a space whose pages are all in the Trash says how many items that strands', async ({
    page,
  }) => {
    // Work is seeded empty: one page, trashed, leaves it with no live page.
    const doomed = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: 'Doomed',
      spaceId: SEED_IDS.SPACE_WORK,
    })
    await ipc(page, 'delete_block', { blockId: doomed })
    await settleBackend(page)

    const panel = await openSpacesSettings(page)
    const rows = panel.locator('[data-slot="space-manage-row"]')
    const workRow = rows.nth(1)
    await expect(workRow.getByRole('textbox', { name: 'Rename space' })).toHaveValue('Work')

    await workRow.getByRole('button', { name: 'Delete space Work', exact: true }).click()
    const dialog = activeAlertDialog(page)
    await expect(dialog).toContainText('1 item in its Trash goes with it.')
    await dialog.getByRole('button', { name: 'Delete space', exact: true }).click()
    await expect(rows).toHaveCount(1)

    await navigateToView(page, 'Journal')
    const reopened = await openSpacesSettings(page)
    await expect(
      reopened.locator('[data-slot="space-manage-row"]').getByRole('textbox', {
        name: 'Rename space',
      }),
    ).toHaveValue('Personal')
  })

  test('deleting a space that holds only saved views says how many go with it (#7696)', async ({
    page,
  }) => {
    const payload = Buffer.from(JSON.stringify({ kind: 'query', spec: {} })).toString('base64url')
    for (const content of ['Open tasks', 'This week']) {
      const view = await ipc<string>(page, 'create_page_in_space', {
        parentId: null,
        content,
        spaceId: SEED_IDS.SPACE_WORK,
      })
      await ipc(page, 'set_property', {
        blockId: view,
        key: 'saved_view',
        value: {
          value_text: `v1:${payload}`,
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
    }
    await settleBackend(page)

    const panel = await openSpacesSettings(page)
    const rows = panel.locator('[data-slot="space-manage-row"]')
    await rows.nth(1).getByRole('button', { name: 'Delete space Work', exact: true }).click()
    const dialog = activeAlertDialog(page)
    await expect(dialog).toContainText(
      "It has no pages. Its 2 saved views are deleted with it. You can't undo this.",
    )
    await dialog.getByRole('button', { name: 'Delete space', exact: true }).click()
    await expect(rows).toHaveCount(1)
  })

  test('delete is blocked for a space holding pages and for the sole space, and deletes an empty one', async ({
    page,
  }) => {
    const panel = await openSpacesSettings(page)
    // Rows render alphabetically: Personal (0), the seeded empty Work (1).
    const rows = panel.locator('[data-slot="space-manage-row"]')
    const personalRow = rows.first()
    const workRow = rows.nth(1)
    await expect(workRow.getByRole('textbox', { name: 'Rename space' })).toHaveValue('Work')
    // Personal holds the seeded pages, so the emptiness probe blocks it.
    await expect(
      personalRow.getByRole('button', { name: 'Delete space Personal', exact: true }),
    ).toBeDisabled()
    await expect(personalRow.getByTestId('space-delete-blocked-hint')).toBeVisible()

    await workRow.getByRole('button', { name: 'Delete space Work', exact: true }).click()
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Delete space', exact: true })
      .click()
    await expect(rows).toHaveCount(1)

    // Sole space: the last-space guard disables Delete and wins over the
    // emptiness probe, so Personal's pages-held hint goes away.
    await expect(
      personalRow.getByRole('button', { name: 'Delete space Personal', exact: true }),
    ).toBeDisabled()
    await expect(personalRow.getByTestId('space-delete-blocked-hint')).toHaveCount(0)

    // Re-read from the store, not the row the delete left behind.
    await navigateToView(page, 'Journal')
    const reopened = await openSpacesSettings(page)
    const reopenedRows = reopened.locator('[data-slot="space-manage-row"]')
    await expect(reopenedRows).toHaveCount(1)
    await expect(reopenedRows.getByRole('textbox', { name: 'Rename space' })).toHaveValue(
      'Personal',
    )
  })
})

test.describe('Spaces — create form and the single-space hint @spaces @settings', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('the create form discards on Escape and Cancel, needs a name, and creates with the picked accent', async ({
    page,
  }) => {
    const panel = await openSpacesSettings(page)
    const open = panel.getByRole('button', { name: 'Create new space', exact: true })
    const nameInput = panel.getByRole('textbox', { name: 'New space name', exact: true })
    const create = panel.getByRole('button', { name: 'Create', exact: true })
    const rows = panel.locator('[data-slot="space-manage-row"]')
    const names = () =>
      rows
        .getByRole('textbox', { name: 'Rename space' })
        .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))

    await open.click()
    await nameInput.fill('Scratch')
    await nameInput.press('Escape')
    await expect(nameInput).toHaveCount(0)
    await open.click()
    await expect(nameInput).toHaveValue('')
    await nameInput.fill('Scratch')
    await panel.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(nameInput).toHaveCount(0)
    await expect(rows).toHaveCount(2)

    await open.click()
    await expect(create).toBeDisabled()
    await nameInput.fill('   ')
    await expect(create).toBeDisabled()
    await nameInput.fill('Amber room')
    // The create form follows the rows, so its swatches are the last ones.
    await panel.getByRole('radio', { name: 'Amber' }).last().click()
    await create.click()
    await expect.poll(names).toEqual(['Amber room', 'Personal', 'Work'])

    await open.click()
    await nameInput.fill('Enter room')
    await nameInput.press('Enter')
    await expect.poll(names).toEqual(['Amber room', 'Enter room', 'Personal', 'Work'])

    await navigateToView(page, 'Journal')
    await openSpacesSettings(page)
    await expect.poll(names).toEqual(['Amber room', 'Enter room', 'Personal', 'Work'])
    await expect(rows.first().getByRole('radio', { name: 'Amber' })).toBeChecked()

    await switchToSpace(page, 'Amber room')
    await expect(page.getByTestId('space-switcher-accent-dot')).toHaveAttribute(
      'style',
      /accent-amber/,
    )
  })

  test('deleting down to one space: Cancel keeps it, then the switcher offers Create another space', async ({
    page,
  }) => {
    const switcher = page.getByRole('combobox', { name: SWITCH_SPACE, exact: true })
    const panel = await openSpacesSettings(page)
    const rows = panel.locator('[data-slot="space-manage-row"]')
    const workRow = rows.nth(1)
    await expect(workRow.getByRole('textbox', { name: 'Rename space' })).toHaveValue('Work')

    await workRow.getByRole('button', { name: 'Delete space Work', exact: true }).click()
    await activeAlertDialog(page).getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await navigateToView(page, 'Journal')
    await switcher.click()
    await expect(page.getByRole('option', { name: 'Work', exact: true })).toBeVisible()
    await expect(page.getByTestId('single-space-create-hint')).toHaveCount(0)
    await page.keyboard.press('Escape')

    await openSpacesSettings(page)
    await workRow.getByRole('button', { name: 'Delete space Work', exact: true }).click()
    await activeAlertDialog(page).getByRole('button', { name: 'Delete space', exact: true }).click()
    await expect(rows).toHaveCount(1)

    await navigateToView(page, 'Journal')
    await expect(panel).toHaveCount(0)
    await selectSwitcherOption(page, 'Create another space…')
    await expect(panel.getByRole('button', { name: 'Create new space', exact: true })).toBeVisible()
    await expect(switcher).toHaveText('Personal')
  })
})

// "Space at startup" is a device preference read by the first space
// reconcile after boot. A reload re-seeds the mock, so the second space is the
// seeded Work, not one made with the create form.
test.describe('Spaces — space at startup @spaces', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a reload opens the default space, not the space last used', async ({ page }) => {
    const switcher = page.getByRole('combobox', { name: SWITCH_SPACE, exact: true })
    await expect(switcher).toContainText('Personal')

    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'General')
    const openOnLaunch = page.getByRole('combobox', { name: 'Space at startup', exact: true })
    await expect(openOnLaunch).toContainText('Last used')
    await openOnLaunch.click()
    await page.getByRole('option', { name: 'Work', exact: true }).click()
    await expect(openOnLaunch).toContainText('Work')
    // Choosing it does not switch now: Personal stays the space last used.
    await expect(switcher).toContainText('Personal')

    await page.reload()

    await expect(page.getByTestId('space-top-stripe')).toHaveAttribute(
      'data-space-id',
      SEED_IDS.SPACE_WORK,
    )
    await expect(switcher).toContainText('Work')
  })
})

test.describe('Spaces — move a page between spaces @spaces @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Move to space relocates a page — it disappears from the origin space and appears in the destination', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')
    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Move to space', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Work', exact: true }).click()
    await expect(page.getByText('Page moved to Work', { exact: true })).toBeVisible()

    // Moving the CURRENTLY-VIEWED page no longer reloads it under
    // the stale old-space scope (which raised a spurious "Failed to load
    // blocks" toast); PageHeader.handleMoveToSpace now navigates back
    // instead, mirroring the delete flow. The editor closes and no error
    // toast appears.
    await expect(page.locator('[aria-label="Page title"]')).not.toBeVisible()
    await expect(page.getByText('Failed to load blocks', { exact: true })).not.toBeVisible()

    // Origin (Personal): the page is gone from the Pages list.
    await openPagesView(page)
    await expect(
      page.locator('[data-page-item]').filter({ hasText: 'Getting Started' }),
    ).toHaveCount(0)

    // Destination (Work): the page now shows up.
    await switchToSpace(page, 'Work')
    await openPagesView(page)
    await expect(
      page.locator('[data-page-item]').filter({ hasText: 'Getting Started' }),
    ).toBeVisible()
  })

  // A space holds a page title once, so a move onto a taken title is
  // refused and says why.
  test('Move to space refuses a page whose title the destination already holds', async ({
    page,
  }) => {
    await switchToSpace(page, 'Work')
    await clickPagesNav(page)
    await createPageFromPagesView(page, 'Getting Started')
    await switchToSpace(page, 'Personal')

    await openPage(page, 'Getting Started')
    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Move to space', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Work', exact: true }).click()
    await expect(
      page.getByText("a page titled 'Getting Started' already exists in this space", {
        exact: true,
      }),
    ).toBeVisible()
    // The refused move is logged as every failed move is; nothing else is.
    expect(getConsoleErrors(page)).toEqual([
      expect.stringContaining('Failed to move page to space'),
    ])
    clearConsoleErrors(page)

    // Away and back: the page is still in Personal, and Work still holds one.
    await page.getByRole('button', { name: 'Journal', exact: true }).click()
    await openPagesView(page)
    await expect(
      page.locator('[data-page-item]').filter({ hasText: 'Getting Started' }),
    ).toHaveCount(1)
    await switchToSpace(page, 'Work')
    await openPagesView(page)
    await expect(
      page.locator('[data-page-item]').filter({ hasText: 'Getting Started' }),
    ).toHaveCount(1)
  })

  // #2803's `handleMoveToSpace` fix closes the page in every tab
  // (tabs.ts `removePages`) instead of reloading under the stale old-space
  // scope. It has two distinct landing branches depending on the ACTIVE
  // TAB's stack at the moment of the move: a stack with another page left
  // lands on its new top entry (the parent page, within the same tab);
  // emptying the only tab switches the navigation view to Pages. The test above only exercises the
  // "editor closes, no error toast" surface — it never asserts WHICH view
  // is landed on. The two tests below pin both landing branches explicitly.
  //
  // Landing-state assertions ALONE do not discriminate this fix: verified
  // empirically (reverting `handleMoveToSpace` back to its pre-#2803
  // `await pageStore.getState().load()` shape) that `page-blocks.ts`'s own
  // `#2802` catch block ALSO calls `goBack()` when that reload's
  // space-membership check rejects — landing on the identical page/view as
  // #2803's direct `removePages` call. The one observable that DOES
  // discriminate: #2802's fallback path additionally fires the
  // `error.pageNotInCurrentSpace` soft notice ("This page was moved to
  // another space") as a side effect of the rejected reload; #2803's direct
  // navigation never calls `load()` in the first place, so that notice never
  // fires. Both tests below assert its absence for that reason — dropping it
  // would let a revert hide behind #2802's safety net and still pass.

  test('moving a page opened from a parent page pops back to the parent within the tab (#2803)', async ({
    page,
  }) => {
    // Stack depth 2: Quick Notes underneath, Getting Started opened on top
    // of it (the `openPage` helper always navigates via the Pages view, so
    // each call pushes one entry onto the active tab's stack via
    // tabs.ts's `navigateToPage`).
    await openPage(page, 'Quick Notes')
    await openPage(page, 'Getting Started')

    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Move to space', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Work', exact: true }).click()
    await expect(page.getByText('Page moved to Work', { exact: true })).toBeVisible()

    // The discriminating assertion — see the block comment above. A plain
    // `.not.toBeVisible()` does NOT work here: Playwright's `.not` matchers
    // retry-poll up to the assertion timeout, and the soft notice is a
    // transient, auto-dismissing toast — polling would just wait it out
    // and pass once it disappears on its own, regardless of whether it
    // ever rendered. Take a single non-retrying snapshot instead, taken
    // immediately after the move toast (both toasts, when the fallback
    // path fires, are queued within the same synchronous-ish handler tick,
    // so this is not a race against the notice's OWN appearance — only
    // against its later auto-dismiss, which this sidesteps entirely).
    expect(
      await page.getByText('This page was moved to another space', { exact: true }).isVisible(),
    ).toBe(false)

    // `removePages` drops the top entry of a 2-deep stack — the new top entry
    // (Quick Notes) is still there, so it lands back on the PARENT page within the
    // same tab, not the Pages view and not a closed tab. No stale-scope
    // reload of the moved page means no error toast either.
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')
    await expect(page.getByText('Failed to load blocks', { exact: true })).not.toBeVisible()
  })

  test('moving a page that is the only entry on the tab stack lands on the Pages view (#2803)', async ({
    page,
  }) => {
    // Stack depth 1: a single `openPage` call from a fresh boot makes the
    // moved page the tab's ONLY stack entry.
    await openPage(page, 'Getting Started')

    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Move to space', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Work', exact: true }).click()
    await expect(page.getByText('Page moved to Work', { exact: true })).toBeVisible()

    // The discriminating assertion — see the block comment above the
    // preceding test (single non-retrying snapshot, not `.not.toBeVisible()`
    // — the notice is a transient auto-dismissing toast that a polling
    // matcher would just wait out and pass regardless of which code path
    // actually ran).
    expect(
      await page.getByText('This page was moved to another space', { exact: true }).isVisible(),
    ).toBe(false)

    // `removePages` empties the only tab, so it takes the "switch to Pages
    // view" path (the sibling "close this tab" path requires a second tab,
    // pinned in `delete-page-tabs.spec.ts`). The editor closes and no error
    // toast appears.
    await expect(page.locator('[aria-label="Page title"]')).not.toBeVisible()
    await expect(page.getByRole('grid')).toBeVisible()
    await expect(page.getByText('Failed to load blocks', { exact: true })).not.toBeVisible()
  })

  test('following a stale old-space reference to a moved page heals with a soft notice, not the raw error toast (#2802)', async ({
    page,
  }) => {
    // Land on Quick Notes first so the tab stack has a sane page underneath,
    // then open Getting Started on top of it: stack = [Quick Notes,
    // Getting Started], and Getting Started enters the recents MRU.
    await openPage(page, 'Quick Notes')
    await openPage(page, 'Getting Started')

    // Move Getting Started to Work. #2803's fix navigates back (goBack) —
    // landing on Quick Notes with NO reload of the moved page (the load
    // only fires when a stale reference is actually FOLLOWED; the pop
    // itself is silent).
    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Move to space', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Work', exact: true }).click()
    await expect(page.getByText('Page moved to Work', { exact: true })).toBeVisible()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')

    // The old space's "Recently visited" strip STILL offers the moved page —
    // exactly the stale old-space reference #2802 is about. Follow it: the
    // navigation pushes the page and its load is rejected by the backend's
    // space-membership check.
    await page
      .getByTestId('quick-access-bar')
      .getByRole('button', { name: 'Getting Started', exact: true })
      .click()

    // The stale reference resolves gracefully — a soft informational
    // notice, NO raw "Failed to load blocks" toast — and the heal pops the
    // stale entry, landing back on Quick Notes (the sane previous view).
    await expect(
      page.getByText('This page was moved to another space', { exact: true }),
    ).toBeVisible()
    await expect(page.getByText('Failed to load blocks', { exact: true })).not.toBeVisible()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')

    // The recents strip no longer offers the moved page (the stale MRU entry
    // was purged by the heal). Scoped to the QuickAccessBar so an unrelated
    // 'Getting Started' control elsewhere can't confuse the assertion; the
    // bar unmounts entirely when no visible recents remain, which also
    // counts as 0.
    await expect(
      page
        .getByTestId('quick-access-bar')
        .getByRole('button', { name: 'Getting Started', exact: true }),
    ).toHaveCount(0)
  })
})
