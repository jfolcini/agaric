/** Getting around the app, for the scenes of the UI review tour. */

import { expect, type Locator, type Page } from '@playwright/test'

import type { SettingsTab } from '@/types/settings-tab'

import {
  activeMenu,
  activePopover,
  emitMockEvent,
  focusBlockById,
  navigateToView,
  openMobileSidebar,
  openPageMobile,
  touchLongPress,
} from '../helpers'
import type { SetName } from './sets'

/** Which of the app's two layouts a window gets (`usePhoneLayout`). */
export type Layout = 'phone' | 'desktop'

export const ROADMAP = 'Product Roadmap Q1'

interface ShotOptions {
  /** Shoot only this element and a margin around it, on a desktop: a phone's sheets fill it. */
  crop?: Locator
  /** Crop on a phone too. */
  cropPhone?: true
  /** The crop's margin above and below, in px, to show neighbours. */
  around?: number
  /** Leave the pointer where `open` put it. */
  hover?: true
}

export interface Scene {
  page: Page
  /** The set being shot, `<profile>-<look>`. */
  set: SetName
  layout: Layout
  shot: (name: string, open: () => Promise<unknown>, options?: ShotOptions) => Promise<void>
}

export const SETTINGS_TABS = {
  general: 'General',
  appearance: 'Appearance',
  editor: 'Editor',
  keyboard: 'Keyboard',
  notifications: 'Tasks & reminders',
  spaces: 'Spaces',
  properties: 'Properties',
  agent: 'Agent access',
  integrations: 'GitHub & GitLab',
  sync: 'Sync & devices',
  data: 'Data',
  help: 'About',
  status: 'App health',
} satisfies Record<SettingsTab, string>

// ── Getting around ─────────────────────────────────────────────────────

export const JOURNAL_TABS = {
  Day: 'Daily view',
  Week: 'Weekly view',
  Month: 'Monthly view',
  Stream: 'Continuous stream view',
  Agenda: 'Agenda view',
} as const
export type JournalMode = keyof typeof JOURNAL_TABS

export async function journalMode(page: Page, layout: Layout, mode: JournalMode): Promise<void> {
  await navigateToView(page, 'Journal')
  if (layout === 'phone') {
    await page.getByRole('button', { name: /^Journal view mode/ }).click()
    await activePopover(page).getByRole('button', { name: mode, exact: true }).click()
    return
  }
  await page
    .getByRole('tablist', { name: 'Journal view mode' })
    .getByRole('tab', { name: JOURNAL_TABS[mode] })
    .click()
}

export async function goToPage(page: Page, layout: Layout, title: string): Promise<void> {
  if (layout === 'phone') {
    await openPageMobile(page, title)
    return
  }
  await navigateToView(page, 'Pages')
  // The list draws only the rows in view.
  await page.getByLabel('Search pages...', { exact: true }).fill(title)
  // The row's own title: a bookmark in the sidebar says the same words.
  await page.locator(`[data-page-title="${title}"]`).first().click()
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
}

export async function switchSpace(page: Page, layout: Layout, name: string): Promise<void> {
  if (layout === 'phone') await openMobileSidebar(page)
  // A Select on desktop, a bottom-sheet menu on a phone.
  await page.getByLabel('Switch space', { exact: true }).click()
  await page.getByRole(layout === 'phone' ? 'button' : 'option', { name, exact: true }).click()
  if (layout === 'phone') await closeDrawer(page)
}

export async function closeDrawer(page: Page): Promise<void> {
  const drawer = page.locator('[data-mobile="true"]')
  if (await drawer.isVisible()) {
    await drawer.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()
  }
  await expect(drawer).toHaveCount(0)
}

/**
 * Close what is open: Escape on desktop; on a phone, which has no Escape key, a
 * tap in the top right corner, which no drawer, sheet, dialog, menu or select
 * reaches. A picker in the editor closes when the next step taps elsewhere. It
 * runs between shots, so a layer that stays open is the next shot's to report.
 */
export async function dismiss(page: Page, layout: Layout, presses = 2): Promise<void> {
  const layers = page.locator(
    '[data-slot$="-overlay"][data-state="open"], [data-radix-popper-content-wrapper], [role="presentation"].inset-0, [data-testid="suggestion-popup"]',
  )
  for (let i = 0; i < presses; i++) {
    const open = await layers.count()
    if (layout === 'desktop') {
      await page.keyboard.press('Escape')
      // A layer that is still closing takes the next press too.
      if (open > 0) {
        await expect
          .poll(() => layers.count(), { timeout: 1_500 })
          .toBeLessThan(open)
          .catch((err: unknown) => console.warn(`ui-review: dismiss: ${String(err)}`))
      }
      continue
    }
    if (open === 0) return
    // A tap while the layer still slides in can miss: up to three.
    const closed = expect(async () => {
      await page.touchscreen.tap((page.viewportSize()?.width ?? 0) - 3, 2)
      await expect.poll(() => layers.count(), { timeout: 1_500 }).toBeLessThan(open)
    }).toPass({ timeout: 4_000 })
    await closed.catch((err: unknown) => console.warn(`ui-review: dismiss: ${String(err)}`))
  }
}

/**
 * Enter `text` in the focused field as a soft keyboard does: committed text,
 * no keydown, on a phone; key presses on desktop.
 */
export async function enterText(page: Page, layout: Layout, text: string): Promise<void> {
  if (layout === 'desktop') {
    await page.keyboard.type(text, { delay: 30 })
    return
  }
  for (const char of text) {
    await page.keyboard.insertText(char)
    await page.waitForTimeout(30)
  }
}

/** The rendered block that holds `text`. */
export async function blockWith(
  page: Page,
  text: string,
): Promise<{ id: string; selector: string }> {
  const block = page.getByTestId('block-static').filter({ hasText: text }).first()
  const id = (await block.getAttribute('data-block-id')) ?? ''
  return { id, selector: `[data-testid="block-static"][data-block-id="${id}"]` }
}

export async function focusText(page: Page, text: string): Promise<Locator> {
  return focusBlockById(page, (await blockWith(page, text)).id)
}

export async function blockMenu(page: Page, layout: Layout, text: string): Promise<void> {
  const { selector } = await blockWith(page, text)
  if (layout === 'phone') await touchLongPress(page, selector)
  else await page.locator(selector).click({ button: 'right', position: { x: 8, y: 8 } })
  await expect(activeMenu(page)).toBeVisible()
}

/** A new block under the page's first paragraph, holding `text` as typed. */
export async function typeInNewBlock(page: Page, layout: Layout, text: string): Promise<void> {
  const block = await focusText(page, 'Ship a mobile-first')
  // The caret to the end of the text, as a tap there puts it: a phone has no End key.
  await block.evaluate((el) => document.getSelection()?.collapse(el, el.childNodes.length))
  await page.keyboard.press('Enter')
  await enterText(page, layout, text)
}

export async function typeNewPageTitle(page: Page, layout: Layout, title: string): Promise<void> {
  await navigateToView(page, 'Pages')
  await page
    .locator('.page-browser-header')
    .getByRole('button', { name: 'New page', exact: true })
    .click()
  await expect(page.getByRole('textbox', { name: 'New page title' })).toBeFocused()
  await enterText(page, layout, title)
}

export async function openCapture(page: Page, layout: Layout, text: string): Promise<void> {
  if (layout === 'phone') {
    await page.getByTestId('phone-nav-capture').click()
    await expect(page.getByTestId('quick-capture-dialog').getByRole('textbox')).toBeFocused()
    await enterText(page, layout, text)
    return
  }
  await emitMockEvent(page, 'deeplink:capture', { kind: 'prefill', text })
}

/** Switch the open page or journal day between block mode and page mode. */
export async function editAs(page: Page, layout: Layout, mode: 'Blocks' | 'Page'): Promise<void> {
  if (layout === 'phone') {
    await page.getByRole('button', { name: 'Page actions' }).click()
    await page
      .getByRole('menuitem', { name: mode === 'Page' ? 'Edit as page' : 'Edit as blocks' })
      .click()
    return
  }
  await page
    .getByRole('radiogroup', { name: 'Editing mode' })
    .getByRole('radio', { name: mode })
    .click()
}

/** Put page mode's caret in the paragraph that starts with `text`. */
export async function caretIn(page: Page, text: string): Promise<void> {
  await page.locator('[data-testid="page-mode-editor"]').getByText(text).first().click()
}

export type Hooks = Window & {
  __setMockLatency: (ms: number) => void
  __injectMockError: (cmd: string, error: string) => void
  __addMockQuarantinedSlot: (fields: Record<string, unknown>) => unknown
}

export const toolbar = (page: Page) => page.getByTestId('formatting-toolbar')
export const pageActions = (page: Page) => page.getByRole('button', { name: 'Page actions' })

/** Shift+click on a page link opens its page beside the view. */
export async function openSidePane(page: Page): Promise<void> {
  const link = page.getByTestId('block-tree').getByRole('link', { name: 'Projects' }).first()
  await link.click({ modifiers: ['Shift'] })
  await expect(page.getByRole('complementary', { name: 'Side pane: Projects' })).toBeVisible()
}
