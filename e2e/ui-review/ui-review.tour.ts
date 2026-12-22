/**
 * The UI review tour: every view, overlay and state the app has, for a person to
 * judge. It asserts nothing; run it through `just ui-review`, which also
 * compares two builds.
 *
 * Extending it:
 * - a screen, dialog, menu or state: add a `shot(name, open)` line to the scene
 *   it belongs to. `open` puts the app in the state to shoot, whatever the shot
 *   before it left; the shot is taken once it settles. With `crop`, a desktop
 *   shoots only that element: use it for whatever is judged by itself rather
 *   than by its place on the screen.
 * - a view or a Settings tab: `npm run typecheck` fails until `VIEW_SHOTS` or
 *   `SETTINGS_TABS` names it.
 * - a scene: add an entry to `SCENES`, with the sets (profile and theme) it
 *   runs in: dark only where dark can differ. Each scene starts on a fresh boot.
 * - a device or window size: add an entry to `PROFILES`.
 *
 * A shot whose `open` throws leaves `<name>.failed.txt` (and what the screen
 * showed, `<name>.failed.png`) instead of its PNG, and the scene goes on: on an
 * older build a newer screen is missing, not fatal. A step that can throw goes
 * inside an `open`, so what it costs has a name. The clock is fixed, so the same
 * build shoots the same pixels; a build's own timing (the graph's settling) can
 * still differ between two runs.
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { devices, expect, type Locator, type Page, test } from '@playwright/test'

import type { SettingsTab } from '@/types/settings-tab'
import type { View } from '@/types/view'

import {
  activeMenu,
  answerUpdateCheck,
  chooseSelectOption,
  emitMockEvent,
  focusBlockById,
  navigateToView,
  openAddFilter,
  openMobileSidebar,
  openPageMobile,
  openSettingsTab,
  touchLongPress,
  waitForBoot,
} from '../helpers'
import { NOW, seedShowcase } from './seed'

const OUT = resolve(process.env['UI_REVIEW_OUT'] ?? 'ui-review-out/shots/current')

const pixel = devices['Pixel 7']
const PROFILES = {
  phone: {
    viewport: pixel.viewport,
    userAgent: pixel.userAgent,
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  },
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
} as const
type Profile = keyof typeof PROFILES
const THEMES = ['light', 'dark'] as const
type SetName = `${Profile}-${(typeof THEMES)[number]}`

const EVERY_SET = ['phone-light', 'phone-dark', 'desktop-light', 'desktop-dark'] as const
/** For what the same parts already show in dark elsewhere: forms, menus, states. */
const LIGHT_SETS = ['phone-light', 'desktop-light'] as const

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

interface Scene {
  page: Page
  profile: Profile
  shot: (name: string, open: () => Promise<unknown>, options?: ShotOptions) => Promise<void>
}

// ── Getting around ─────────────────────────────────────────────────────

const JOURNAL_TABS = {
  Day: 'Daily view',
  Week: 'Weekly view',
  Month: 'Monthly view',
  Stream: 'Continuous stream view',
  Agenda: 'Agenda view',
} as const
type JournalMode = keyof typeof JOURNAL_TABS

async function journalMode(page: Page, profile: Profile, mode: JournalMode): Promise<void> {
  await navigateToView(page, 'Journal')
  if (profile === 'phone') {
    await page.getByRole('button', { name: /^Journal view mode/ }).click()
    await page.getByRole('button', { name: mode, exact: true }).click()
    return
  }
  await page
    .getByRole('tablist', { name: 'Journal view mode' })
    .getByRole('tab', { name: JOURNAL_TABS[mode] })
    .click()
}

async function goToPage(page: Page, profile: Profile, title: string): Promise<void> {
  if (profile === 'phone') {
    await openPageMobile(page, title)
    return
  }
  await navigateToView(page, 'Pages')
  // The row's own title: a bookmark in the sidebar says the same words.
  await page.locator(`[data-page-title="${title}"]`).first().click()
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
}

async function switchSpace(page: Page, profile: Profile, name: string): Promise<void> {
  if (profile === 'phone') await openMobileSidebar(page)
  // A Select on desktop, a bottom-sheet menu on a phone.
  await page.getByLabel('Switch space', { exact: true }).click()
  await page.getByRole(profile === 'phone' ? 'button' : 'option', { name, exact: true }).click()
  if (profile === 'phone') await closeDrawer(page)
}

async function closeDrawer(page: Page): Promise<void> {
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
async function dismiss(page: Page, profile: Profile, presses = 2): Promise<void> {
  const layers = page.locator(
    '[data-slot$="-overlay"][data-state="open"], [data-radix-popper-content-wrapper]',
  )
  for (let i = 0; i < presses; i++) {
    if (profile === 'desktop') {
      await page.keyboard.press('Escape')
      continue
    }
    const open = await layers.count()
    if (open === 0) return
    // A tap while the layer still slides in can miss: up to three.
    const closed = expect(async () => {
      await page.touchscreen.tap(PROFILES.phone.viewport.width - 3, 2)
      await expect.poll(() => layers.count(), { timeout: 1_500 }).toBeLessThan(open)
    }).toPass({ timeout: 4_000 })
    await closed.catch((err: unknown) => console.warn(`ui-review: dismiss: ${String(err)}`))
  }
}

/**
 * Enter `text` in the focused field as a soft keyboard does: committed text,
 * no keydown, on a phone; key presses on desktop.
 */
async function enterText(page: Page, profile: Profile, text: string): Promise<void> {
  if (profile === 'desktop') {
    await page.keyboard.type(text, { delay: 30 })
    return
  }
  for (const char of text) {
    await page.keyboard.insertText(char)
    await page.waitForTimeout(30)
  }
}

/** The rendered block that holds `text`. */
async function blockWith(page: Page, text: string): Promise<{ id: string; selector: string }> {
  const block = page.getByTestId('block-static').filter({ hasText: text }).first()
  const id = (await block.getAttribute('data-block-id')) ?? ''
  return { id, selector: `[data-testid="block-static"][data-block-id="${id}"]` }
}

async function focusText(page: Page, text: string): Promise<Locator> {
  return focusBlockById(page, (await blockWith(page, text)).id)
}

async function blockMenu(page: Page, profile: Profile, text: string): Promise<void> {
  const { selector } = await blockWith(page, text)
  if (profile === 'phone') await touchLongPress(page, selector)
  else await page.locator(selector).click({ button: 'right', position: { x: 8, y: 8 } })
  await expect(activeMenu(page)).toBeVisible()
}

/** A new block under the page's first paragraph, holding `text` as typed. */
async function typeInNewBlock(page: Page, profile: Profile, text: string): Promise<void> {
  const block = await focusText(page, 'Ship a mobile-first')
  // The caret to the end of the text, as a tap there puts it: a phone has no End key.
  await block.evaluate((el) => document.getSelection()?.collapse(el, el.childNodes.length))
  await page.keyboard.press('Enter')
  await enterText(page, profile, text)
}

async function typeNewPageTitle(page: Page, profile: Profile, title: string): Promise<void> {
  await navigateToView(page, 'Pages')
  await page
    .locator('.page-browser-header')
    .getByRole('button', { name: 'New page', exact: true })
    .click()
  await expect(page.getByRole('textbox', { name: 'New page title' })).toBeFocused()
  await enterText(page, profile, title)
}

async function openCapture(page: Page, profile: Profile, text: string): Promise<void> {
  if (profile === 'phone') {
    await page.getByTestId('quick-capture-fab').click()
    await expect(page.getByTestId('quick-capture-dialog').getByRole('textbox')).toBeFocused()
    await enterText(page, profile, text)
    return
  }
  await emitMockEvent(page, 'deeplink:capture', { kind: 'prefill', text })
}

/** Switch the open page or journal day between block mode and page mode. */
async function editAs(page: Page, profile: Profile, mode: 'Blocks' | 'Page'): Promise<void> {
  if (profile === 'phone') {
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
async function caretIn(page: Page, text: string): Promise<void> {
  await page.locator('[data-testid="page-mode-editor"]').getByText(text).first().click()
}

type Hooks = Window & {
  __setMockLatency: (ms: number) => void
  __injectMockError: (cmd: string, error: string) => void
}

// ── Scenes ─────────────────────────────────────────────────────────────

const ROADMAP = 'Product Roadmap Q1'

type ViewShot = readonly [name: string, open: (scene: Scene) => Promise<unknown>, only?: Profile]

const view =
  (name: string) =>
  ({ page }: Scene) =>
    navigateToView(page, name)

const VIEW_SHOTS = {
  journal: (Object.keys(JOURNAL_TABS) as JournalMode[]).map(
    (mode) =>
      [
        `journal-${mode.toLowerCase()}`,
        ({ page, profile }: Scene) => journalMode(page, profile, mode),
      ] as const,
  ),
  pages: [['pages', view('Pages')]],
  'page-editor': [['page-roadmap', ({ page, profile }) => goToPage(page, profile, ROADMAP)]],
  search: [
    ['search-empty', view('Search')],
    [
      'search-results',
      async ({ page }) => {
        const search = page.getByRole('combobox', { name: 'Search blocks' })
        await search.fill('review')
        await search.press('Enter')
      },
    ],
  ],
  tags: [
    ['tags', view('Tags')],
    ['tag-page-work', ({ page }) => page.getByTestId('tag-item-work').click()],
  ],
  templates: [['templates', view('Templates')]],
  graph: [
    [
      'graph',
      async ({ page }) => {
        await navigateToView(page, 'Graph')
        await expect(page.getByTestId('graph-svg')).toBeVisible()
      },
    ],
  ],
  query: [['query', view('Advanced query')]],
  history: [['history', view('History')]],
  trash: [['trash', view('Trash')]],
  // A desktop's rail stands beside every tab of the `settings` scene.
  settings: [
    [
      'settings',
      async ({ page }) => {
        await navigateToView(page, 'Settings')
        const back = page.getByRole('button', { name: 'Back to all settings', exact: true })
        const list = page.getByRole('navigation', { name: 'Settings', exact: true })
        await expect(back.or(list)).toBeVisible()
        if (await back.isVisible()) await back.click()
        await expect(list).toBeVisible()
      },
      'phone',
    ],
  ],
} satisfies Record<View, readonly ViewShot[]>

async function views(scene: Scene): Promise<void> {
  await seedShowcase(scene.page)
  for (const [name, open, only] of Object.values<readonly ViewShot[]>(VIEW_SHOTS).flat()) {
    if (only && only !== scene.profile) continue
    await scene.shot(name, () => open(scene))
  }
}

/** Whole pages, their references included, in a window as tall as they are. */
async function content({ page, profile, shot }: Scene): Promise<void> {
  await seedShowcase(page)
  await shot('roadmap', () => goToPage(page, profile, ROADMAP))
  await shot('projects', () => goToPage(page, profile, 'Projects'))
}

const SETTINGS_TABS = {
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

/** Settings has no Keyboard tab where no keyboard has shown itself, and no Agent access on a phone. */
const DESKTOP_TABS: readonly string[] = ['keyboard', 'agent'] satisfies SettingsTab[]

async function settings({ page, profile, shot }: Scene): Promise<void> {
  await seedShowcase(page)
  await navigateToView(page, 'Settings')
  for (const [tab, label] of Object.entries(SETTINGS_TABS)) {
    if (profile === 'phone' && DESKTOP_TABS.includes(tab)) continue
    await shot(label.toLowerCase().replace(/[^a-z]+/g, '-'), async () => {
      await openSettingsTab(page, label)
      if (tab === 'help' && profile === 'desktop') {
        // The mock has no updater, which About reports as a failed check.
        await answerUpdateCheck(page, null)
        await page.getByRole('button', { name: 'Check for updates now' }).click()
        // Its toast would sit on the next tab's shot too.
        await page.locator('[data-sonner-toast] [data-close-button]').click()
        await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
      }
    })
  }
}

const toolbar = (page: Page) => page.getByTestId('formatting-toolbar')
const pageActions = (page: Page) => page.getByRole('button', { name: 'Page actions' })

async function openDeletePage(page: Page): Promise<void> {
  await pageActions(page).click()
  await page.getByRole('menuitem', { name: /Delete page/ }).click()
}

/** One overlay of each kind on the whole screen, for its place, size and scrim. */
async function overlays({ page, profile, shot }: Scene): Promise<void> {
  await seedShowcase(page)
  if (profile === 'phone') {
    await shot('drawer', () => openMobileSidebar(page))
    await closeDrawer(page)
    await shot('search-sheet-all-pages', async () => {
      await page.getByTestId('search-sheet-trigger').click()
      await page.getByTestId('search-sheet-segment-all-pages').click()
      await page.getByTestId('command-palette-input').fill('ro')
    })
  } else {
    await shot('space-switcher', () =>
      page.getByRole('combobox', { name: 'Switch space', exact: true }).click(),
    )
    await dismiss(page, profile)
    await shot('command-palette-typed', async () => {
      await page.getByTestId('header-search-button').click()
      await page.getByTestId('command-palette-input').fill('ro')
    })
  }
  await dismiss(page, profile)
  await shot('block-menu', async () => {
    await goToPage(page, profile, ROADMAP)
    await blockMenu(page, profile, 'Usability study')
  })
  await shot('block-properties', () =>
    activeMenu(page)
      .getByRole('menuitem', { name: /Properties/ })
      .click(),
  )
  await dismiss(page, profile)
  await shot('delete-page-confirm', () => openDeletePage(page))
  await dismiss(page, profile)
  if (profile === 'phone') {
    await shot('block-focused', () => focusText(page, 'Audit every screen'))
  } else {
    await shot('selection-bubble', async () => {
      await focusText(page, 'Ship a mobile-first')
      await page.keyboard.press('Control+Home')
      await page.keyboard.press('Shift+End')
    })
  }
  await shot('date-picker', async () => {
    if (profile === 'phone') {
      await toolbar(page).getByRole('button', { name: 'More' }).click()
    } else {
      await focusText(page, 'Audit every screen')
      await toolbar(page).getByRole('button', { name: 'Date', exact: true }).click()
    }
    const menu = profile === 'phone' ? 'toolbar-overflow-menu' : 'toolbar-date-menu'
    await page.getByTestId(menu).getByRole('button', { name: 'Set due date' }).click()
  })
  await dismiss(page, profile)
  // These two write: the typed `/` stays in a block, the capture on today's page.
  await shot('slash-menu', () => typeInNewBlock(page, profile, '/'))
  await dismiss(page, profile)
  const captured = 'Call the dentist tomorrow'
  if (profile === 'phone') {
    await shot('quick-capture-typed', async () => {
      await navigateToView(page, 'Journal')
      await openCapture(page, profile, captured)
    })
  }
  await shot('toast', async () => {
    if (profile === 'desktop') {
      await navigateToView(page, 'Journal')
      await openCapture(page, profile, captured)
    }
    await page
      .getByTestId('quick-capture-dialog')
      .getByRole('button', { name: 'Capture', exact: true })
      .click()
  })
}

/** Search's filter suggestions, chips and *Add filter* menu and form. */
async function searchFilter({ page, profile, shot }: Scene): Promise<void> {
  const search = page.getByRole('combobox', { name: 'Search blocks' })
  await shot('edited-suggestions', async () => {
    await navigateToView(page, 'Search')
    await search.click()
    await enterText(page, profile, 'edited:')
    await expect(page.getByRole('option', { name: 'this-week' })).toBeVisible()
  })
  await shot('edited-chips', () => search.fill('review edited:7d edited:soon'))
  await shot('add-filter', () => page.getByTestId('add-filter-button').click())
  await shot('edited-form', async () => {
    await page.getByTestId('filter-helper-menu').getByText('Last edited', { exact: true }).click()
    await chooseSelectOption(page, 'Date filter shape', 'Number of days')
    await page.getByRole('spinbutton', { name: 'Number of days' }).fill('0')
  })
}

/** Every other menu, popover and dialog, by itself on a desktop. */
async function menus({ page, profile, shot }: Scene): Promise<void> {
  await seedShowcase(page)
  const dialog = { crop: page.locator('[role="dialog"]').last() }
  const menu = { crop: activeMenu(page) }
  const picker = { crop: page.getByTestId('suggestion-popup').last(), around: 60 }
  if (profile === 'phone') {
    await shot('drawer-space-switcher', async () => {
      await openMobileSidebar(page)
      await page.getByLabel('Switch space', { exact: true }).click()
    })
    await dismiss(page, profile)
    await shot('search-sheet', () => page.getByTestId('search-sheet-trigger').click())
    await dismiss(page, profile)
    await shot('day-menu', () => pageActions(page).click())
    await dismiss(page, profile)
  } else {
    await shot(
      'quick-capture',
      () => openCapture(page, profile, 'Call the dentist tomorrow'),
      dialog,
    )
    await dismiss(page, profile)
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
    await dismiss(page, profile)
    await shot('sidebar-collapsed', () =>
      page.getByRole('button', { name: 'Collapse sidebar' }).click(),
    )
    await shot(
      'tabs',
      async () => {
        await page.getByRole('button', { name: 'Expand sidebar' }).click()
        await goToPage(page, profile, 'Reading list')
        await page.keyboard.press('Control+t')
        await goToPage(page, profile, ROADMAP)
        await page.keyboard.press('Control+t')
        await goToPage(page, profile, 'Projects')
      },
      { crop: page.getByRole('tablist', { name: 'Editor tabs' }) },
    )
    await shot(
      'tab-switcher',
      () => page.getByRole('button', { name: 'Switch tab', exact: true }).click(),
      { crop: page.locator('[data-slot="popover-content"]').last() },
    )
    await dismiss(page, profile)
    // After some pages: an empty palette lists the recent ones.
    await shot('command-palette', () => page.getByTestId('header-search-button').click(), dialog)
    await shot(
      'command-palette-commands',
      () => page.getByTestId('command-palette-input').fill('>'),
      dialog,
    )
    await dismiss(page, profile)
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
  await dismiss(page, profile)
  await shot('new-page-dialog', () => typeNewPageTitle(page, profile, 'Meeting notes'), dialog)
  await dismiss(page, profile)
  await shot(
    'pages-filter',
    async () => {
      await navigateToView(page, 'Pages')
      await openAddFilter(page)
    },
    { crop: page.locator('[data-slot="popover-content"]').last() },
  )
  await dismiss(page, profile)
  if (profile === 'phone') {
    await shot('pages-more-menu', () => page.getByTestId('page-browser-more').click())
    await dismiss(page, profile)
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
  await dismiss(page, profile, 1)
  await shot(
    'settings-property-sheet',
    async () => {
      await navigateToView(page, 'Settings')
      await openSettingsTab(page, 'Properties')
      await page.getByRole('button', { name: 'Edit property project', exact: true }).click()
    },
    dialog,
  )
  await dismiss(page, profile)

  await shot(
    'page-menu',
    async () => {
      await goToPage(page, profile, ROADMAP)
      await pageActions(page).click()
    },
    menu,
  )
  await shot('outline', () => page.getByRole('menuitem', { name: 'Open outline' }).click(), dialog)
  await dismiss(page, profile)
  await shot(
    'block-history',
    async () => {
      await blockMenu(page, profile, 'Usability study')
      await activeMenu(page)
        .getByRole('menuitem', { name: /History/ })
        .click()
    },
    dialog,
  )
  await dismiss(page, profile)
  if (profile === 'desktop') {
    await shot('multi-select', async () => {
      for (const text of ['Audit every', 'Define the', 'Write the onboarding']) {
        const { selector } = await blockWith(page, text)
        await page.locator(selector).click({ modifiers: ['Control'], position: { x: 6, y: 6 } })
      }
    })
    await dismiss(page, profile)
    await shot(
      'in-page-find',
      async () => {
        await page.keyboard.press('Control+f')
        await expect(page.getByTestId('in-page-find-toolbar').getByRole('textbox')).toBeFocused()
        await page.keyboard.type('screen')
      },
      { crop: page.getByTestId('in-page-find-toolbar') },
    )
    await dismiss(page, profile)
    await shot(
      'toolbar-date-menu',
      async () => {
        await focusText(page, 'Audit every screen')
        await toolbar(page).getByRole('button', { name: 'Date', exact: true }).click()
      },
      { crop: page.getByTestId('toolbar-date-menu') },
    )
    await dismiss(page, profile)
  }
  await shot(
    'toolbar-more',
    async () => {
      await focusText(page, 'Audit every screen')
      await toolbar(page).getByRole('button', { name: 'More', exact: true }).click()
    },
    { crop: page.getByTestId('toolbar-overflow-menu') },
  )
  await dismiss(page, profile)
  // What these type stays in a block, so they come after every other shot of the page.
  await shot('tag-picker', () => typeInNewBlock(page, profile, '@de'), picker)
  await dismiss(page, profile)
  await shot('link-picker', () => typeInNewBlock(page, profile, '[[pro'), picker)
  await dismiss(page, profile, 3)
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

/**
 * The frame around what is being edited, and how the row around it holds up:
 * block mode's one editing block with its neighbours, and page mode's whole page.
 */
async function editing({ page, profile, shot }: Scene): Promise<void> {
  await seedShowcase(page)
  const row = {
    crop: page
      .getByTestId('sortable-block')
      .filter({ has: page.getByTestId('block-editor') })
      .first(),
    cropPhone: true,
    around: 90,
  } as const
  await shot(
    'heading',
    async () => {
      await goToPage(page, profile, ROADMAP)
      await focusText(page, 'Goals for the quarter')
    },
    row,
  )
  await shot('task', () => focusText(page, 'Fix the overdue badge'), row)
  await shot('properties', () => focusText(page, 'Usability study'), row)
  await shot('nested', () => focusText(page, 'Most participants'), row)
  await dismiss(page, profile)
  await shot('page-mode', () => editAs(page, profile, 'Page'))
  await shot('page-mode-caret', () => caretIn(page, 'Most participants'))
  await dismiss(page, profile)
  await shot(
    'day-task',
    async () => {
      await editAs(page, profile, 'Blocks')
      await navigateToView(page, 'Journal')
      await focusText(page, 'Buy groceries')
    },
    row,
  )
  await dismiss(page, profile)
  await shot('day-page-mode', () => editAs(page, profile, 'Page'))
}

/** What a view shows with nothing in it, while it loads and when it fails. */
async function states({ page, profile, shot }: Scene): Promise<void> {
  await shot('empty-journal', () => switchSpace(page, profile, 'Work'))
  await shot('empty-pages', () => navigateToView(page, 'Pages'))
  await shot('empty-tags', () => navigateToView(page, 'Tags'))
  await shot('empty-trash', () => navigateToView(page, 'Trash'))
  await shot('empty-templates', () => navigateToView(page, 'Templates'))
  await shot('empty-query', () => navigateToView(page, 'Advanced query'))
  await shot('empty-graph', () => navigateToView(page, 'Graph'))
  await shot('empty-agenda', () => journalMode(page, profile, 'Agenda'))
  await shot('search-no-results', async () => {
    await navigateToView(page, 'Search')
    const search = page.getByRole('combobox', { name: 'Search blocks' })
    await search.fill('zzqqxx')
    await search.press('Enter')
  })
  await shot('new-empty-page', async () => {
    await typeNewPageTitle(page, profile, 'Blank page')
    await page.keyboard.press('Enter')
  })
  await dismiss(page, profile)
  await shot('loading-pages', async () => {
    await switchSpace(page, profile, 'Personal')
    await navigateToView(page, 'Journal')
    await page.evaluate(() => (window as unknown as Hooks).__setMockLatency(5000))
    await navigateToView(page, 'Pages')
  })
  await shot('error-tags', async () => {
    await page.evaluate(() => {
      const hooks = window as unknown as Hooks
      hooks.__setMockLatency(0)
      hooks.__injectMockError('list_all_tags_in_space', 'database is locked')
    })
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0, { timeout: 15_000 })
    await navigateToView(page, 'Tags')
    await expect(page.getByText('Failed to load tags').first()).toBeVisible()
  })
}

async function firstRun({ page, shot }: Scene): Promise<void> {
  await shot('welcome', () =>
    expect(page.getByRole('button', { name: 'Get started' })).toBeVisible(),
  )
}

interface SceneDef {
  run: (scene: Scene) => Promise<void>
  sets: readonly SetName[]
  /** Grow the window until the view stops scrolling, so one shot holds all of it. */
  tall?: true
  firstRun?: true
}

const SCENES: Record<string, SceneDef> = {
  views: { run: views, sets: EVERY_SET },
  content: { run: content, sets: EVERY_SET, tall: true },
  settings: { run: settings, sets: LIGHT_SETS, tall: true },
  overlays: { run: overlays, sets: EVERY_SET },
  'search-filter': { run: searchFilter, sets: EVERY_SET },
  menus: { run: menus, sets: LIGHT_SETS },
  editing: { run: editing, sets: EVERY_SET },
  states: { run: states, sets: LIGHT_SETS },
  'first-run': { run: firstRun, sets: EVERY_SET, firstRun: true },
}

// ── The runner ─────────────────────────────────────────────────────────

/** Let the screen settle: no loading skeleton, fonts in, two frames painted. */
async function settle(page: Page): Promise<void> {
  await expect(page.locator('[aria-busy="true"]'))
    .toHaveCount(0, { timeout: 4_000 })
    .catch(() => undefined)
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  })
  // Debounced work (search, pickers) lands within 300 ms of the last input.
  await page.waitForTimeout(350)
}

/** How far the tallest scrolling box, the view's own, scrolls. */
function hiddenHeight(page: Page): Promise<number> {
  return page.evaluate(() => {
    const boxes = [
      ...document.querySelectorAll('main, [data-slot="scroll-area-viewport"]'),
    ].toSorted((a, b) => b.clientHeight - a.clientHeight)
    const scroller = boxes.find((el) => el.scrollHeight > el.clientHeight)
    return scroller ? scroller.scrollHeight - scroller.clientHeight : 0
  })
}

async function growToFit(page: Page): Promise<void> {
  // A block off screen is a placeholder of a guessed height until it is on it.
  for (let i = 0; i < 4; i++) {
    const { width, height } = page.viewportSize() ?? PROFILES.desktop.viewport
    const hidden = await hiddenHeight(page)
    if (hidden === 0) return
    await page.setViewportSize({ width, height: height + hidden })
    await settle(page)
  }
}

async function clipTo(page: Page, crop: Locator, around: number) {
  await expect(crop).toBeVisible()
  const box = await crop.boundingBox()
  const window = page.viewportSize()
  if (!box || !window) throw new Error('ui-review: the crop has no box')
  const x = Math.max(0, Math.floor(box.x - 24))
  const y = Math.max(0, Math.floor(box.y - around))
  return {
    x,
    y,
    width: Math.min(window.width, Math.ceil(box.x + box.width + 24)) - x,
    height: Math.min(window.height, Math.ceil(box.y + box.height + around)) - y,
  }
}

function shooter(page: Page, dir: string, profile: Profile, tall: boolean): Scene['shot'] {
  return async (name, open, { crop, cropPhone, around = 24, hover } = {}) => {
    try {
      if (tall) await page.setViewportSize(PROFILES[profile].viewport)
      await open()
      if (!hover) await page.mouse.move(0, 0)
      await settle(page)
      if (tall) await growToFit(page)
      // A bare phone shows no keyboard UI: hints, shortcut chips, focus rings.
      if (profile === 'phone')
        await expect(page.locator('html')).not.toHaveAttribute('data-keyboard')
      const cropped = crop && (profile === 'desktop' || cropPhone)
      await page.screenshot({
        path: join(dir, `${name}.png`),
        animations: 'disabled',
        caret: 'hide',
        ...(cropped ? { clip: await clipTo(page, crop, around) } : {}),
      })
    } catch (err) {
      writeFileSync(join(dir, `${name}.failed.txt`), `${String(err)}\n`)
      await page
        .screenshot({ path: join(dir, `${name}.failed.png`) })
        .catch((shotErr: unknown) => console.warn(`ui-review: ${name}: ${String(shotErr)}`))
      await dismiss(page, profile).catch((keyErr: unknown) => console.warn(String(keyErr)))
    }
  }
}

for (const profile of Object.keys(PROFILES) as Profile[]) {
  for (const theme of THEMES) {
    const set: SetName = `${profile}-${theme}`
    test.describe(`${profile} ${theme}`, () => {
      test.use({ ...PROFILES[profile], colorScheme: theme })

      for (const [name, scene] of Object.entries(SCENES)) {
        if (!scene.sets.includes(set)) continue
        test(name, async ({ page }) => {
          // Its own folder only: a run picked with `--grep` keeps the others' shots.
          const dir = join(OUT, set, name)
          rmSync(dir, { recursive: true, force: true })
          mkdirSync(dir, { recursive: true })
          await page.clock.setFixedTime(NOW)
          // The emulated phone runs on desktop Chromium, whose Keyboard Map API
          // reports the host's keyboard; Android's WebView has none, so keyboard
          // hints stay hidden until the scene's first key press
          // (`useHasHardwareKeyboard`).
          if (profile === 'phone') {
            await page.addInitScript(() => {
              Reflect.deleteProperty(Navigator.prototype, 'keyboard')
            })
          }
          if (!scene.firstRun) {
            await page.addInitScript(() => {
              localStorage.setItem('agaric-onboarding-done', 'true')
              localStorage.setItem('agaric-gesture-coachmark-seen', 'true')
            })
          }
          await page.emulateMedia({ reducedMotion: 'reduce' })
          const shot = shooter(page, dir, profile, scene.tall ?? false)
          // What throws outside a shot, such as the boot or the seed, ends the
          // scene; the report lists it rather than the run dying.
          try {
            await waitForBoot(page)
            await scene.run({ page, profile, shot })
          } catch (err) {
            writeFileSync(join(dir, '_scene.failed.txt'), `${String(err)}\n`)
          }
        })
      }
    })
  }
}
