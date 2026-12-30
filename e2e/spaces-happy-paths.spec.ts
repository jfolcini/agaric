// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  navigateToView,
  openPage,
  openSettingsTab,
  saveBlock,
  switchToSpace,
  test,
  waitForBoot,
} from './helpers'

/**
 * Spaces happy paths: the "Space at startup" setting, per-space tabs /
 * recents / journal date restored on a switch, the journal adding a block to
 * the new space's day, and the collapsed sidebar's accent badge cycling the
 * active space. Each is frontend state over the mock's `list_spaces`, so the
 * mock-backed build can show each failing.
 *
 * The second space is the seeded `SPACE_WORK` ("Work", `accent-blue`;
 * `src/lib/tauri-mock/seed.ts`), next to `SPACE_PERSONAL` ("Personal",
 * `accent-emerald`), as the backend's first boot makes them.
 */

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

async function openSettings(page: Page, section: string): Promise<void> {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, section)
}

async function openSpacesSettings(page: Page): Promise<Locator> {
  await openSettings(page, 'Spaces')
  const panel = page.getByTestId('settings-panel-spaces')
  await expect(panel).toBeVisible()
  return panel
}

const pageTitle = (page: Page) => page.locator('[aria-label="Page title"]')
const dateDisplay = (page: Page) => page.getByTestId('date-display')
const editorTabs = (page: Page) =>
  page.getByRole('tablist', { name: 'Editor tabs' }).getByRole('tab')
const recentChips = (page: Page) =>
  page.getByTestId('quick-access-bar').locator('[data-slot="recent-page-chip"]')

/** The palette's recent pages, newest first: the strip is gone while a second tab is open. */
async function paletteRecents(page: Page): Promise<Locator> {
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByTestId('command-palette-input')).toBeVisible()
  return page
    .getByTestId('palette-recents-group')
    .locator('[data-testid^="palette-recent-"]:not([data-testid^="palette-recent-bookmark-"])')
}

async function closePalette(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('command-palette-input')).toBeHidden()
}

test('Space at startup keeps the chosen space, and falls back to Last used once a peer deletes it @spaces @sync', async ({
  page,
}) => {
  await openSettings(page, 'General')
  const openOnLaunch = page.getByRole('combobox', { name: 'Space at startup', exact: true })
  await openOnLaunch.click()
  await page.getByRole('option', { name: 'Work', exact: true }).click()
  await expect(openOnLaunch).toHaveText('Work')

  await navigateToView(page, 'Journal')
  await openSettings(page, 'General')
  await expect(openOnLaunch).toHaveText('Work')

  // Work is deleted on another device: the mock store loses the space block,
  // then `sync:complete` refreshes the list.
  await page.evaluate(async (workId) => {
    const w = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
      __emitMockEvent: (event: string, payload?: unknown) => Promise<void>
    }
    await w.__TAURI_INTERNALS__.invoke('delete_block', { blockId: workId })
    await w.__emitMockEvent('sync:complete', {
      type: 'complete',
      remote_device_id: 'device-b',
      ops_received: 1,
      ops_sent: 0,
      changed_blocks: 1,
      changed_page_ids: [workId],
    })
  }, SEED_IDS.SPACE_WORK)
  const panel = await openSpacesSettings(page)
  await expect(panel.locator('[data-slot="space-manage-row"]')).toHaveCount(1)

  await openSettings(page, 'General')
  await expect(openOnLaunch).toHaveText('Last used')
})

test('switching spaces restores each space its own tabs, recent pages and journal date @spaces @journal @pages', async ({
  page,
}) => {
  await expect(dateDisplay(page)).toBeVisible()
  const todayText = (await dateDisplay(page).textContent()) ?? ''

  // Work's journal moves to yesterday.
  await switchToSpace(page, 'Work')
  await navigateToView(page, 'Journal')
  await expect(dateDisplay(page)).toHaveText(todayText)
  await page.getByRole('button', { name: 'Previous day', exact: true }).click()
  await expect(dateDisplay(page)).not.toHaveText(todayText)
  const yesterdayText = (await dateDisplay(page).textContent()) ?? ''

  // Personal's journal is still on today; then two tabs and two recents.
  await switchToSpace(page, 'Personal')
  await expect(dateDisplay(page)).toHaveText(todayText)
  for (const title of ['Getting Started', 'Quick Notes', 'Projects']) {
    await openPage(page, title)
    await expect(pageTitle(page)).toHaveText(title)
  }
  await expect(recentChips(page)).toHaveText(['Quick Notes', 'Getting Started'])
  await page
    .getByTestId('quick-access-bar')
    .getByRole('button', { name: 'Quick Notes', exact: true })
    .click({ modifiers: ['ControlOrMeta'] })
  await expect(editorTabs(page)).toHaveCount(2)
  await expect(page.getByTestId('quick-access-bar')).toHaveCount(0)

  await switchToSpace(page, 'Work')
  await expect(dateDisplay(page)).toHaveText(yesterdayText)
  await expect(editorTabs(page)).toHaveCount(0)
  await expect(await paletteRecents(page)).toHaveCount(0)
  await closePalette(page)

  await switchToSpace(page, 'Personal')
  await expect(editorTabs(page)).toHaveText([/Projects/, /Quick Notes/])
  await expect(editorTabs(page).first()).toHaveAttribute('aria-selected', 'true')
  await expect(pageTitle(page)).toHaveText('Projects')
  // Without Projects, the page on screen.
  await expect(await paletteRecents(page)).toHaveText([/Quick Notes/, /Getting Started/])
  await closePalette(page)
})

// The journal kept the day page it created in one space and showed it in the
// next, so a block added there after a switch landed in the old space.
test("a journal block added after a space switch is the new space's @spaces @journal", async ({
  page,
}) => {
  const rows = page.locator('[data-testid="sortable-block"]')
  const lastEditor = () =>
    rows.last().locator('[data-testid="block-editor"] [contenteditable="true"]')
  const typeLine = async (text: string) => {
    await page.keyboard.type(text)
    await saveBlock(page, 'Escape')
  }
  const line = (text: string) => page.locator('[data-testid="block-static"]', { hasText: text })

  // Work's today is new: switching to it opens the journal, which makes
  // the day with one empty block, focused.
  await switchToSpace(page, 'Work')
  await expect(rows).toHaveCount(1)
  await expect(lastEditor()).toBeFocused()
  await typeLine('work line')
  // Personal's today is the seed's daily page; "Add block" adds a sixth.
  await switchToSpace(page, 'Personal')
  await navigateToView(page, 'Journal')
  await expect(rows).toHaveCount(5)
  await page.getByRole('button', { name: 'Add block', exact: true }).click()
  await expect(rows).toHaveCount(6)
  await expect(lastEditor()).toBeFocused()
  await typeLine('personal line')
  await expect(line('work line')).toHaveCount(0)

  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await expect(line('personal line')).toBeVisible()
  await switchToSpace(page, 'Work')
  await expect(line('work line')).toBeVisible()
  await expect(line('personal line')).toHaveCount(0)
})

test('every space visited gets its own page for today @spaces @journal', async ({ page }) => {
  const panel = await openSpacesSettings(page)
  await panel.getByRole('button', { name: 'Create new space', exact: true }).click()
  await panel.getByPlaceholder('New space name').fill('Third')
  await panel.getByRole('button', { name: 'Create', exact: true }).click()
  await navigateToView(page, 'Journal')

  // Neither has today's page yet: switching there opens the journal, which makes it, with one
  // block, focused.
  for (const space of ['Work', 'Third']) {
    await switchToSpace(page, space)
    const rows = page.getByTestId('sortable-block')
    await expect(rows).toHaveCount(1)
    await expect(rows.locator('[contenteditable="true"]')).toBeFocused()
    await page.keyboard.type(`${space} line`)
    await saveBlock(page, 'Escape')
    await expect(rows).toHaveText([`${space} line`])
  }
})

test('in the collapsed sidebar, the space badge switches to the next space @spaces @pages', async ({
  page,
}) => {
  await navigateToView(page, 'Pages')
  await expect(
    page.locator('[data-page-item]').filter({ hasText: 'Getting Started' }),
  ).toBeVisible()

  const sidebar = page.locator('[data-slot="sidebar"]')
  await sidebar.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()
  await expect(sidebar).toHaveAttribute('data-state', 'collapsed')

  // Resolve an accent token the way the stripe's `var()` does.
  const tokenColour = (token: string) =>
    page.evaluate((t) => {
      const probe = document.createElement('div')
      probe.style.backgroundColor = `var(--${t})`
      document.body.append(probe)
      const colour = getComputedStyle(probe).backgroundColor
      probe.remove()
      return colour
    }, token)
  const stripe = page.getByTestId('space-top-stripe')
  const stripeColour = () => stripe.evaluate((el) => getComputedStyle(el).backgroundColor)
  await expect.poll(stripeColour).toBe(await tokenColour('accent-emerald'))

  await sidebar
    .getByRole('button', { name: 'Personal space — click to switch', exact: true })
    .click()

  // Work's seeded accent is `accent-blue`, as the backend's first boot gives it.
  await expect.poll(stripeColour).toBe(await tokenColour('accent-blue'))
  await expect(stripe).toHaveAttribute('data-space-id', SEED_IDS.SPACE_WORK)
  await expect(
    sidebar.getByRole('button', { name: 'Work space — click to switch', exact: true }),
  ).toBeVisible()
  await sidebar.getByRole('button', { name: 'Pages', exact: true }).click()
  await expect(page.getByText('No pages outside the journal yet.', { exact: true })).toBeVisible()
  await expect(page.locator('[data-page-item]')).toHaveCount(0)
})
