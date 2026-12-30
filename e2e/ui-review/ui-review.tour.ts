/**
 * The UI review tour: every view, overlay and state the app has, for a person to
 * judge. It asserts nothing; run it through `just ui-review`, which also
 * compares two builds.
 *
 * Extending it:
 * - a screen, dialog, menu or state: add a `shot(name, open)` line to the scene
 *   it belongs to, here or in `menus*.ts`, `states.ts` or `looks.ts`. `open` puts
 *   the app in the state to shoot, whatever the shot before it left; the shot is
 *   taken once it settles. With `crop`, a desktop shoots only that element: use
 *   it for whatever is judged by itself rather than by its place on the screen.
 * - a component, or one of its states: add it to its board in `src/gallery/`.
 * - a view or a Settings tab: `npm run typecheck` fails until `VIEW_SHOTS` or
 *   `SETTINGS_TABS` names it.
 * - a scene: add an entry to `SCENES`, with the sets (`<window>-<look>`) it
 *   runs in: one only where it can differ. Each scene starts on a fresh boot.
 * - a device, a window size, a theme or a language: add it to `sets.ts`.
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

import { expect, type Locator, type Page, test } from '@playwright/test'

import type { SettingsTab } from '@/types/settings-tab'
import type { View } from '@/types/view'

import {
  activeMenu,
  answerUpdateCheck,
  chooseSelectOption,
  deleteBlockViaContextMenu,
  navigateToView,
  openMobileSidebar,
  openSearchSheet,
  openSettingsTab,
  touchLongPress,
  waitForBoot,
} from '../helpers'
import {
  blockMenu,
  caretIn,
  closeDrawer,
  dismiss,
  editAs,
  focusText,
  goToPage,
  JOURNAL_TABS,
  type JournalMode,
  journalMode,
  type Layout,
  openCapture,
  openSidePane,
  pageActions,
  ROADMAP,
  type Scene,
  SETTINGS_TABS,
  toolbar,
  typeInNewBlock,
} from './app'
import { gallery, gallerySheet } from './gallery'
import { access, bootInAnyLanguage, language, SIZE_SETS, sizes, themes } from './looks'
import { menus } from './menus'
import { listMenus } from './menus-lists'
import { pageMenus } from './menus-page'
import { PICTURES, pictures } from './pictures'
import { NOW, seedShowcase } from './seed'
import {
  seedCanvas,
  seedMedia,
  seedRich,
  seedTasks,
  seedText,
  seedWorstCase,
  WORST_TITLE,
} from './seed-content'
import {
  EVERY_SET,
  LIGHT_SETS,
  type Look,
  type LookName,
  LOOKS,
  type ProfileName,
  PROFILES,
  type SetName,
  THEMES,
} from './sets'
import { boot, events, firstRun, states } from './states'

const OUT = resolve(process.env['UI_REVIEW_OUT'] ?? 'ui-review-out/shots/current')

// ── Scenes ─────────────────────────────────────────────────────────────

type ViewShot = readonly [name: string, open: (scene: Scene) => Promise<unknown>, only?: Layout]

const view =
  (name: string) =>
  ({ page }: Scene) =>
    navigateToView(page, name)

const VIEW_SHOTS = {
  journal: (Object.keys(JOURNAL_TABS) as JournalMode[]).map(
    (mode) =>
      [
        `journal-${mode.toLowerCase()}`,
        ({ page, layout }: Scene) => journalMode(page, layout, mode),
      ] as const,
  ),
  pages: [['pages', view('Pages')]],
  'page-editor': [
    ['page-roadmap', ({ page, layout }) => goToPage(page, layout, ROADMAP)],
    ['side-pane', ({ page }) => openSidePane(page), 'desktop'],
    [
      'canvas',
      async ({ page, layout }) => {
        if (layout === 'desktop')
          await page.getByRole('button', { name: 'Close side pane' }).click()
        await seedCanvas(page)
        await goToPage(page, layout, 'Launch board')
      },
    ],
  ],
  search: [
    ['search-empty', view('Search')],
    [
      'search-results',
      async ({ page }) => {
        const search = page.getByRole('combobox', { name: 'Search blocks' })
        await search.fill('the tag:#work ')
        await search.press('Enter')
      },
    ],
    [
      'search-tasks',
      async ({ page }) => {
        const search = page.getByRole('combobox', { name: 'Search blocks' })
        await search.fill('release')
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
  query: [
    [
      'query',
      async ({ page }) => {
        await navigateToView(page, 'Advanced query')
        await page.getByPlaceholder('Search block text').fill('the')
      },
    ],
    [
      'query-board',
      async ({ page }) => {
        await chooseSelectOption(page, 'Group by', 'State')
        await page.getByRole('radio', { name: 'Board' }).click()
        // Folded, or a phone shows no more than the builder.
        await page.getByRole('button', { name: 'Edit query', exact: true }).click()
      },
    ],
    [
      'query-tasks',
      async ({ page }) => {
        const builder = page.getByRole('button', { name: 'Edit query', exact: true })
        await builder.click()
        await chooseSelectOption(page, 'Group by', 'None')
        await page.getByPlaceholder('Search block text').fill('release')
        await builder.click()
      },
    ],
  ],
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
    // Last, as the second tab stays.
    [
      'tabs',
      async ({ page, layout }) => {
        await goToPage(page, layout, ROADMAP)
        const bookmarks = page.getByTestId('sidebar-bookmarks').getByRole('listitem')
        await bookmarks.nth(1).click({ button: 'middle' })
        await expect(page.getByRole('tablist', { name: 'Editor tabs' })).toBeVisible()
      },
      'desktop',
    ],
    ['tabs-away', view('Tags'), 'desktop'],
  ],
} satisfies Record<View, readonly ViewShot[]>

async function views(scene: Scene): Promise<void> {
  await seedShowcase(scene.page)
  for (const [name, open, only] of Object.values<readonly ViewShot[]>(VIEW_SHOTS).flat()) {
    if (only && only !== scene.layout) continue
    await scene.shot(name, () => open(scene))
  }
}

/** Whole pages, their references included, in a window as tall as they are. */
async function content({ page, layout, shot }: Scene): Promise<void> {
  await seedShowcase(page)
  await shot('roadmap', () => goToPage(page, layout, ROADMAP))
  await shot('projects', () => goToPage(page, layout, 'Projects'))
  await shot('text', async () => {
    await seedText(page)
    await goToPage(page, layout, 'Field notes')
  })
  await shot('rich', async () => {
    await seedRich(page)
    await goToPage(page, layout, 'Rich blocks')
    await expect(page.getByTestId('mermaid-diagram').locator('svg')).toBeVisible()
  })
  await shot('media', async () => {
    // Without a connection an issue's link shows no state.
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, SETTINGS_TABS.integrations)
    await page.getByLabel('Access token', { exact: true }).fill('ghp_tour')
    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    await seedMedia(page)
    await goToPage(page, layout, 'Media')
  })
  await shot('tasks', async () => {
    await seedTasks(page)
    await goToPage(page, layout, 'Task board')
  })
  await shot('worst-case', async () => {
    await seedWorstCase(page)
    await goToPage(page, layout, WORST_TITLE)
  })
}

/** Settings has no Keyboard tab where no keyboard has shown itself, and no Agent access on a phone. */
const DESKTOP_TABS: readonly string[] = ['keyboard', 'agent'] satisfies SettingsTab[]

async function settings({ page, layout, shot }: Scene): Promise<void> {
  await seedShowcase(page)
  await navigateToView(page, 'Settings')
  const find = page.getByRole('combobox', { name: 'Find a setting' })
  await shot('find', () => find.fill('import'))
  await shot('find-nothing', () => find.fill('fnt'))
  await shot('find-landed', async () => {
    await find.fill('font')
    await find.press('Enter')
    await expect(page.locator('[data-landed]')).toBeVisible()
  })
  for (const [tab, label] of Object.entries(SETTINGS_TABS)) {
    if (layout === 'phone' && DESKTOP_TABS.includes(tab)) continue
    await shot(label.toLowerCase().replace(/[^a-z]+/g, '-'), async () => {
      await openSettingsTab(page, label)
      if (tab === 'help' && layout === 'desktop') {
        // The mock has no updater, which About reports as a failed check.
        await answerUpdateCheck(page, null)
        await page.getByRole('button', { name: /^(Try again|Check for updates now)$/ }).click()
        // Its toast would sit on the next tab's shot too.
        await page.locator('[data-sonner-toast] [data-close-button]').click()
        await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
      }
    })
    if (tab === 'notifications') {
      await shot('tasks-reminders-on', async () => {
        await page.getByRole('switch', { name: 'Remind me about due tasks' }).click()
        await page.mouse.move(0, 0)
      })
    }
  }
}

async function openDeletePage(page: Page): Promise<void> {
  await pageActions(page).click()
  await page.getByRole('menuitem', { name: /Move to Trash/ }).click()
}

/** One overlay of each kind on the whole screen, for its place, size and scrim. */
async function overlays({ page, layout, shot }: Scene): Promise<void> {
  await seedShowcase(page)
  if (layout === 'phone') {
    await shot('drawer', () => openMobileSidebar(page))
    await shot('search-sheet-all-pages', async () => {
      await closeDrawer(page)
      await openSearchSheet(page)
      await page.getByTestId('command-palette-input').fill('ro')
    })
  } else {
    await shot('space-switcher', () =>
      page.getByRole('combobox', { name: 'Switch space', exact: true }).click(),
    )
    await dismiss(page, layout)
    await shot('command-palette-typed', async () => {
      await page.getByTestId('header-search-button').click()
      await page.getByTestId('command-palette-input').fill('ro')
    })
  }
  await dismiss(page, layout)
  await shot('block-menu', async () => {
    await goToPage(page, layout, ROADMAP)
    await blockMenu(page, layout, 'Usability study')
  })
  await shot('block-properties', () =>
    activeMenu(page)
      .getByRole('menuitem', { name: /Properties/ })
      .click(),
  )
  await dismiss(page, layout)
  await shot('task-state-menu', async () => {
    const marker = `[data-testid="sortable-block"]:has-text("Fix the overdue badge") [data-testid="task-marker"]`
    if (layout === 'phone') await touchLongPress(page, marker)
    else await page.locator(marker).first().click({ button: 'right' })
  })
  await dismiss(page, layout)
  await shot('delete-page-confirm', () => openDeletePage(page))
  await dismiss(page, layout)
  if (layout === 'phone') {
    await shot('block-focused', () => focusText(page, 'Audit every screen'))
  } else {
    await shot('selection-bubble', async () => {
      await focusText(page, 'Ship a mobile-first')
      await page.keyboard.press('Control+Home')
      await page.keyboard.press('Shift+End')
    })
  }
  await shot('date-picker', async () => {
    if (layout === 'phone') {
      await toolbar(page).getByRole('button', { name: 'More' }).click()
    } else {
      await focusText(page, 'Audit every screen')
      await toolbar(page).getByRole('button', { name: 'Date', exact: true }).click()
    }
    const menu = layout === 'phone' ? 'toolbar-overflow-menu' : 'toolbar-date-menu'
    await page.getByTestId(menu).getByRole('button', { name: 'Set due date' }).click()
  })
  await dismiss(page, layout)
  // These two write: the typed `/` stays in a block, the capture on today's page.
  await shot('slash-menu', () => typeInNewBlock(page, layout, '/'))
  await dismiss(page, layout)
  const captured = 'Call the dentist tomorrow'
  if (layout === 'phone') {
    await shot('quick-capture-typed', async () => {
      // The slash menu closes on a tap elsewhere, here the header's middle.
      await page.touchscreen.tap(200, 28)
      await navigateToView(page, 'Journal')
      await openCapture(page, layout, captured)
    })
  }
  await shot('toast', async () => {
    if (layout === 'desktop') {
      await navigateToView(page, 'Journal')
      await openCapture(page, layout, captured)
    }
    await page
      .getByTestId('quick-capture-dialog')
      .getByRole('button', { name: 'Capture', exact: true })
      .click()
  })
  await shot('undo-nothing-left', async () => {
    const toasts = page.locator('[data-sonner-toast]')
    await toasts.locator('[data-close-button]').click()
    await expect(toasts).toHaveCount(0)
    // A page this scene has not written to: the fixed clock stamps those writes with the visit's start.
    await goToPage(page, layout, 'Meetings')
    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByText('Undo last page action').click()
  })
  await shot('undo-named', async () => {
    await deleteBlockViaContextMenu(page, page.getByTestId('sortable-block').first())
    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByText('Undo last page action').click()
    await expect(page.getByText(/^Undid delete: /)).toBeVisible()
  })
  await shot('redo-named', async () => {
    // Not the message's own button: the shot before can outlast its five seconds.
    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByText('Redo last page action').click()
    await expect(page.getByText(/^Redid delete: /)).toBeVisible()
  })
}

/**
 * The frame around what is being edited, and how the row around it holds up:
 * block mode's one editing block with its neighbours, and page mode's whole page.
 */
async function editing({ page, layout, shot }: Scene): Promise<void> {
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
      await goToPage(page, layout, ROADMAP)
      await focusText(page, 'Goals for the quarter')
    },
    row,
  )
  await shot('task', () => focusText(page, 'Fix the overdue badge'), row)
  await shot('properties', () => focusText(page, 'Usability study'), row)
  await shot('nested', () => focusText(page, 'Most participants'), row)
  await dismiss(page, layout)
  await shot(
    'code-block',
    async () => {
      await seedRich(page)
      await goToPage(page, layout, 'Rich blocks')
      await focusText(page, 'def area')
    },
    row,
  )
  await dismiss(page, layout)
  await shot('page-mode', async () => {
    await goToPage(page, layout, ROADMAP)
    await editAs(page, layout, 'Page')
  })
  await shot('page-mode-caret', () => caretIn(page, 'Most participants'))
  await dismiss(page, layout)
  await shot(
    'day-task',
    async () => {
      await editAs(page, layout, 'Blocks')
      await navigateToView(page, 'Journal')
      await focusText(page, 'Buy groceries')
    },
    row,
  )
  await dismiss(page, layout)
  await shot('day-page-mode', () => editAs(page, layout, 'Page'))
}

interface SceneDef {
  run: (scene: Scene) => Promise<void>
  sets: readonly SetName[]
  /** Grow the window until the view stops scrolling, so one shot holds all of it. */
  tall?: true
  firstRun?: true
  /** Waits for the app to have started; `waitForBoot` when absent. */
  boot?: (page: Page) => Promise<unknown>
}

const TOUR: Record<string, SceneDef> = {
  views: { run: views, sets: EVERY_SET },
  content: { run: content, sets: EVERY_SET, tall: true },
  settings: { run: settings, sets: LIGHT_SETS, tall: true },
  overlays: { run: overlays, sets: EVERY_SET },
  menus: { run: menus, sets: LIGHT_SETS },
  'menus-page': { run: pageMenus, sets: LIGHT_SETS },
  'menus-lists': { run: listMenus, sets: LIGHT_SETS },
  editing: { run: editing, sets: EVERY_SET },
  states: { run: states, sets: LIGHT_SETS },
  events: { run: events, sets: LIGHT_SETS },
  boot: { run: boot, sets: LIGHT_SETS, boot: () => Promise.resolve() },
  'first-run': { run: firstRun, sets: EVERY_SET, firstRun: true },
  gallery: {
    run: gallery,
    sets: ['desktop-light', 'desktop-dark', 'phone-light'],
    tall: true,
    boot: () => Promise.resolve(),
  },
  'gallery-sheet': {
    run: gallerySheet,
    sets: [...THEMES.map((look) => `desktop-${look}` as const), 'desktop-contrast'],
    tall: true,
    boot: () => Promise.resolve(),
  },
  themes: {
    run: themes,
    sets: THEMES.flatMap((look) => [`desktop-${look}`, `phone-${look}`] as const),
    tall: true,
  },
  sizes: { run: sizes, sets: SIZE_SETS },
  language: {
    run: language,
    sets: ['phone-de', 'phone-en-XA', 'desktop-de', 'desktop-en-XA'],
    boot: bootInAnyLanguage,
  },
  access: { run: access, sets: ['desktop-forced', 'desktop-contrast'] },
}

/** `just pictures` names the pictures to take; the tour leaves them out. */
const wanted = process.env['UI_REVIEW_PICTURES'] as keyof typeof PICTURES | undefined
const SCENES: Record<string, SceneDef> = wanted
  ? { [wanted]: { run: pictures, sets: PICTURES[wanted].map((picture) => picture.set) } }
  : TOUR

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
    const window = page.viewportSize()
    const hidden = await hiddenHeight(page)
    if (!window || hidden === 0) return
    await page.setViewportSize({ width: window.width, height: window.height + hidden })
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

function shooter(page: Page, dir: string, layout: Layout, tall: boolean): Scene['shot'] {
  const window = page.viewportSize()
  return async (name, open, { crop, cropPhone, around = 24, hover } = {}) => {
    try {
      if (tall && window) await page.setViewportSize(window)
      await open()
      if (!hover) await page.mouse.move(0, 0)
      await settle(page)
      if (tall) await growToFit(page)
      // A bare phone shows no keyboard UI: hints, shortcut chips, focus rings.
      if (layout === 'phone')
        await expect(page.locator('html')).not.toHaveAttribute('data-keyboard')
      const cropped = crop && (layout === 'desktop' || cropPhone)
      await page.screenshot({
        path: join(dir, `${name}.png`),
        animations: 'disabled',
        caret: 'hide',
        // One fades out a while after the scroll that showed it.
        style: '[data-slot="scroll-area-scrollbar"] { visibility: hidden }',
        ...(cropped ? { clip: await clipTo(page, crop, around) } : {}),
      })
    } catch (err) {
      writeFileSync(join(dir, `${name}.failed.txt`), `${String(err)}\n`)
      await page
        .screenshot({ path: join(dir, `${name}.failed.png`) })
        .catch((shotErr: unknown) => console.warn(`ui-review: ${name}: ${String(shotErr)}`))
      await dismiss(page, layout).catch((keyErr: unknown) => console.warn(String(keyErr)))
    }
  }
}

const SETS = (Object.keys(PROFILES) as ProfileName[]).flatMap((profile) =>
  (Object.keys(LOOKS) as LookName[]).map((look) => ({ profile, look })),
)

for (const { profile, look } of SETS) {
  const set: SetName = `${profile}-${look}`
  const scenes = Object.entries(SCENES).filter(([, scene]) => scene.sets.includes(set))
  if (scenes.length === 0) continue
  const { layout, ...window } = PROFILES[profile]
  const { settings: stored = {}, colorScheme = 'light', ...media }: Look = LOOKS[look]
  test.describe(`${profile} ${look}`, () => {
    test.use({ ...window, colorScheme })

    for (const [name, scene] of scenes) {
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
        if ('hasTouch' in window) {
          await page.addInitScript(() => {
            Reflect.deleteProperty(Navigator.prototype, 'keyboard')
          })
        }
        const seen = scene.firstRun
          ? {}
          : { 'agaric-onboarding-done': 'true', 'agaric-gesture-coachmark-seen': 'true' }
        await page.addInitScript(
          (entries) => {
            for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value)
          },
          { ...seen, ...stored },
        )
        await page.emulateMedia({ reducedMotion: 'reduce', ...media })
        const shot = shooter(page, dir, layout, scene.tall ?? false)
        // What throws outside a shot, such as the boot or the seed, ends the
        // scene; the report lists it rather than the run dying.
        try {
          await (scene.boot ?? waitForBoot)(page)
          await scene.run({ page, set, layout, shot })
        } catch (err) {
          writeFileSync(join(dir, '_scene.failed.txt'), `${String(err)}\n`)
        }
      })
    }
  })
}
