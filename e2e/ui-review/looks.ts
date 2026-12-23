/** The scenes that shoot a few screens again, in the other windows and looks. */

import { expect, type Page } from '@playwright/test'

import { focusBlock, navigateToView, openSettingsTab, pairOnePeer } from '../helpers'
import {
  focusText,
  goToPage,
  journalMode,
  openSidePane,
  ROADMAP,
  type Scene,
  SETTINGS_TABS,
} from './app'
import { seedShowcase } from './seed'
import { seedRich } from './seed-content'
import type { SetName } from './sets'

/** The boards and lists that a theme, or a change to one, breaks first. */
export async function themes({ page, layout, shot }: Scene): Promise<void> {
  await seedShowcase(page)
  await shot('page-roadmap', () => goToPage(page, layout, ROADMAP))
  if (layout === 'phone') return
  await shot('journal-day', () => journalMode(page, layout, 'Day'))
  await shot('content-rich', async () => {
    await seedRich(page)
    await goToPage(page, layout, 'Rich blocks')
    await expect(page.getByTestId('mermaid-diagram').locator('svg')).toBeVisible()
  })
}

type Shots = (scene: Scene) => Promise<void>

const day: Shots = ({ page, shot }) => shot('journal-day', () => navigateToView(page, 'Journal'))
const roadmap: Shots = ({ page, layout, shot }) =>
  shot('page-roadmap', () => goToPage(page, layout, ROADMAP))

const SIZE_SHOTS: Partial<Record<SetName, readonly Shots[]>> = {
  'tablet-light': [
    day,
    roadmap,
    ({ page, shot }) => shot('pages', () => navigateToView(page, 'Pages')),
    ({ page, layout, shot }) =>
      shot('editing', async () => {
        await goToPage(page, layout, ROADMAP)
        await focusBlock(page, 0)
      }),
  ],
  'landscape-light': [
    day,
    ({ page, layout, shot }) =>
      shot('block-focused', async () => {
        await goToPage(page, layout, ROADMAP)
        await focusText(page, 'Audit every screen')
      }),
  ],
  'narrow-light': [roadmap],
  'laptop-light': [
    ({ page, layout, shot }) =>
      shot('side-pane-settings', async () => {
        await goToPage(page, layout, ROADMAP)
        await openSidePane(page)
        await pairOnePeer(page)
        await navigateToView(page, 'Settings')
        await openSettingsTab(page, SETTINGS_TABS.sync)
        await page.locator('.device-peer-item').scrollIntoViewIfNeeded()
      }),
  ],
  'ultrawide-light': [
    roadmap,
    ({ page, layout, shot }) => shot('journal-month', () => journalMode(page, layout, 'Month')),
  ],
  'zoom150-light': [roadmap],
  'phone-large': [roadmap],
}

export const SIZE_SETS = Object.keys(SIZE_SHOTS) as SetName[]

/** Windows other than a phone's and a desktop's, and larger text. */
export async function sizes(scene: Scene): Promise<void> {
  await seedShowcase(scene.page)
  for (const shots of SIZE_SHOTS[scene.set] ?? []) await shots(scene)
}

/**
 * Longer words (German) and accented, padded ones (the pseudo-locale), where a
 * label can be cut. The helpers find things by their English names, so this
 * scene opens Pages by its place in the sidebar.
 */
export async function language({ page, layout, shot }: Scene): Promise<void> {
  await seedShowcase(page)
  await shot('journal-day', () => Promise.resolve())
  await shot('pages', async () => {
    if (layout === 'phone') await page.getByTestId('mobile-sidebar-trigger').click()
    const sidebar = page.locator(
      layout === 'phone' ? '[data-mobile="true"]' : '[data-slot="sidebar"]',
    )
    await sidebar.locator('button:has(.lucide-file-text)').first().click()
    await expect(page.locator('[data-page-title]').first()).toBeVisible()
  })
}

/** The app started, whatever its language. */
export async function bootInAnyLanguage(page: Page): Promise<void> {
  await page.goto('/')
  const sidebar = page.locator('[data-slot="sidebar"]:visible')
  await expect(sidebar.or(page.getByTestId('mobile-sidebar-trigger')).first()).toBeVisible()
}

/** Colours the system forces, and more contrast. */
export async function access({ page, layout, set, shot }: Scene): Promise<void> {
  await seedShowcase(page)
  await shot('page-roadmap', () => goToPage(page, layout, ROADMAP))
  if (set === 'desktop-forced') await shot('journal-day', () => journalMode(page, layout, 'Day'))
}
