import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  axeViolations,
  expect,
  focusBlockById,
  navigateToView,
  openPage,
  openPageInNewTab,
  runPaletteCommand,
  seedLinksTo,
  test,
  waitForBoot,
} from './helpers'
import { SCOPE, seedPage } from './page-mode'

/**
 * Focus mode (#7600): the title, its tags and the notes, with everything around them hidden. What
 * hides it is one CSS rule over the shell, and Escape passes through every other owner of the key
 * first, so both are seen only in a browser.
 */

const GS_1 = SEED_IDS.BLOCK_GS_1
const GS_LINK_BLOCK = SEED_IDS.BLOCK_GS_2

const exitButton = (page: Page) => page.getByRole('button', { name: 'Exit Focus mode' })
const row = (page: Page, id: string) => page.locator(`#main-content li[data-block-id="${id}"]`)
const editor = (page: Page) => page.locator('#main-content [contenteditable="true"].ProseMirror')
const zoomTrail = (page: Page) => page.getByRole('navigation', { name: /zoom breadcrumbs/i })
const sidePane = (page: Page) => page.getByRole('complementary', { name: /^Side pane: / })
const findBar = (page: Page) => page.getByTestId('in-page-find-toolbar')
const toast = (page: Page) =>
  page.locator('[data-sonner-toast]').filter({ hasText: 'Press Esc or F11 to leave.' })

const sidebar = (page: Page) => page.locator('[data-slot="sidebar"]')
const topBar = (page: Page) => page.locator('[data-slot="app-header"]')
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Editor tabs' })
const recents = (page: Page) => page.getByTestId('quick-access-bar')
const references = (page: Page) => page.getByTestId('linked-references')
const textBar = (page: Page) => page.getByRole('toolbar', { name: 'Formatting', exact: true })

async function enter(page: Page): Promise<void> {
  await page.keyboard.press('F11')
  await expect(exitButton(page)).toBeVisible()
}

/**
 * Not halfway through the toast's fade, where its text has too little contrast. The animation of
 * what leaves the page meanwhile, a loading skeleton, is cancelled and not finished.
 */
async function axeOnceDrawn(page: Page): Promise<string[]> {
  await expect(toast(page)).toBeVisible()
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)))
  return axeViolations(page)
}

async function expectOff(page: Page): Promise<void> {
  await expect(exitButton(page)).toHaveCount(0)
  await expect(topBar(page)).toBeVisible()
}

/** The elements Tab stops at, once around the page. */
async function tabStops(page: Page): Promise<string[]> {
  const stops: string[] = []
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press('Tab')
    const stop = await page.evaluate(() => {
      const el = document.activeElement
      if (el === null || el === document.body || el.hasAttribute('data-tab-seen')) return null
      el.setAttribute('data-tab-seen', '')
      const box = el.closest(
        '[data-slot="sidebar"], [data-slot="app-header"], [data-slot="tab-bar"], [data-slot="title-actions"], [data-slot="below-notes"], [data-recents]',
      )
      return box?.getAttribute('data-slot') ?? (box ? 'recents' : 'notes')
    })
    if (stop === null) break
    stops.push(stop)
  }
  return stops
}

async function openInPane(page: Page): Promise<void> {
  await row(page, GS_LINK_BLOCK)
    .locator('[data-type="block-link"]')
    .click({ modifiers: ['Shift'] })
  await expect(sidePane(page)).toBeVisible()
}

test.describe('Focus mode @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('the palette and F11 turn it on, and Tab reaches only the notes', async ({ page }) => {
    await seedLinksTo(page, SEED_IDS.PAGE_GETTING_STARTED, 1)
    await openPage(page, 'Getting Started')
    await openPageInNewTab(page, 'Quick Notes')
    await tabs(page)
      .getByRole('tab', { name: /Getting Started/ })
      .click()
    const around = [sidebar(page), topBar(page), tabs(page), references(page)]
    for (const part of around) await expect(part).toBeVisible()
    const bookmark = page.locator('.page-header').getByRole('button', { name: /bookmark/i })
    await expect(bookmark).toBeVisible()

    await runPaletteCommand(page, 'Focus mode')
    await expect(exitButton(page)).toBeVisible()
    await expect(toast(page)).toBeVisible()
    for (const part of [...around, bookmark]) await expect(part).toBeHidden()
    await expect(page.locator('[aria-label="Page title"]')).toBeVisible()
    await expect(row(page, GS_1)).toBeVisible()
    await expectCentred(page.locator('.page-header'))
    await expect(toast(page)).toHaveCSS('opacity', '1')
    expect(await axeOnceDrawn(page)).toEqual([])
    expect(new Set(await tabStops(page))).toEqual(new Set(['notes']))

    await page.keyboard.press('F11')
    await expectOff(page)
    await expect(toast(page)).toHaveCount(0)
    for (const part of [...around, bookmark]) await expect(part).toBeVisible()
  })

  test('the recent pages go, and the text bar while a block is typed in', async ({ page }) => {
    await openPage(page, 'Quick Notes')
    await openPage(page, 'Getting Started')
    await expect(recents(page)).toBeVisible()
    await focusBlockById(page, GS_1)
    await expect(textBar(page)).toBeVisible()
    await page.keyboard.press('End')
    await page.keyboard.type(' one')

    await enter(page)
    await expect(recents(page)).toHaveCount(0)
    await expect(textBar(page)).toBeHidden()
    await expect(editor(page)).toBeFocused()
    await page.keyboard.type(' two')

    // While typing, the key leaves at once and the caret stays.
    await page.keyboard.press('F11')
    await expectOff(page)
    await expect(editor(page)).toBeFocused()
    await page.keyboard.type(' three')
    await expect(editor(page)).toContainText('one two three')
  })

  test('Escape does one thing a press, and leaving comes last', async ({ page }) => {
    const { ids } = await seedPage(page, 'Outline', [
      [0, 'Parent'],
      [1, `Child ((${GS_1}))`],
    ])
    const [parent = '', child = ''] = ids
    await openPage(page, 'Outline')
    await row(page, parent).click({ button: 'right', position: { x: 60, y: 10 } })
    await page.getByRole('menuitem', { name: 'Zoom in' }).click()
    await expect(zoomTrail(page)).toBeVisible()
    const inner = row(page, child)
    await enter(page)

    // A menu.
    await inner.click({ button: 'right' })
    await expect(page.getByRole('menu')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(zoomTrail(page)).toBeVisible()
    await expect(exitButton(page)).toBeVisible()

    // A reference's preview, opened from the keyboard.
    await inner.getByTestId('block-ref-chip').focus()
    await page.keyboard.press('Alt+ArrowDown')
    await expect(page.getByTestId('ref-peek')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('ref-peek')).toHaveCount(0)
    await expect(zoomTrail(page)).toBeVisible()
    await expect(exitButton(page)).toBeVisible()

    // The palette.
    await page.keyboard.press('Control+p')
    await expect(page.getByTestId('command-palette-input')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('command-palette')).toHaveCount(0)
    await expect(exitButton(page)).toBeVisible()

    // A block, then its selection, then the zoom, then the block it leaves selected, then Focus mode.
    await focusBlockById(page, child)
    await page.keyboard.press('Escape')
    await expect(editor(page)).toHaveCount(0)
    await expect(exitButton(page)).toBeVisible()
    await expect(inner).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(inner).not.toBeFocused()
    await expect(zoomTrail(page)).toBeVisible()
    await expect(exitButton(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(zoomTrail(page)).toHaveCount(0)
    await expect(row(page, parent)).toBeFocused()
    await expect(exitButton(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(row(page, parent)).not.toBeFocused()
    await expect(exitButton(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expectOff(page)
  })

  test("Escape on a property's values, a link's preview and a drag ends only that", async ({
    page,
  }) => {
    await openPage(page, 'Meetings')
    await enter(page)
    await page.locator('.property-chip-value', { hasText: 'alpha' }).first().click()
    const values = page.getByTestId('select-options-dropdown')
    await expect(values).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(values).toHaveCount(0)
    await expect(exitButton(page)).toBeVisible()
    await page.keyboard.press('F11')

    const { ids } = await seedPage(page, 'Outline', [
      [0, 'See [the guide](https://example.com/guide)'],
      [0, 'Second'],
    ])
    await openPage(page, 'Outline')
    await enter(page)
    await page.getByTestId('external-link').first().hover()
    const preview = page.getByTestId('link-preview-tooltip')
    await expect(preview).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(preview).toHaveCount(0)
    await expect(exitButton(page)).toBeVisible()

    const second = row(page, ids[1] ?? '')
    await second.hover()
    await second.getByTestId('drag-handle').hover()
    await page.mouse.down()
    await page.mouse.move(400, 500, { steps: 5 })
    await expect(page.getByTestId('sortable-block-overlay')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('sortable-block-overlay')).toHaveCount(0)
    await expect(exitButton(page)).toBeVisible()
    await page.mouse.up()
    await page.keyboard.press('Escape')
    await expectOff(page)
  })

  test("a tag's page keeps its notes and hides its lists", async ({ page }) => {
    await navigateToView(page, 'Tags')
    await page.getByTestId('tag-item-idea').click()
    const search = page.getByRole('button', { name: 'Search everything under #idea' })
    const fields = page.getByText('Fields and bulk edit')
    await expect(search).toBeVisible()
    await expect(fields).toBeVisible()
    await page.getByRole('button', { name: 'Add notes about this tag', exact: true }).click()
    await expect(editor(page)).toBeFocused()
    await enter(page)
    await page.keyboard.type('What an idea is')
    await expect(page.getByTestId('tag-notes')).toContainText('What an idea is')
    await expect(search).toBeHidden()
    await expect(fields).toBeHidden()
  })

  test('find in page floats over the notes, and Escape closes it first', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await enter(page)
    await page.keyboard.press('Control+f')
    await expect(findBar(page)).toBeVisible()
    await page.keyboard.type('welcome')
    await expect(findBar(page)).toContainText(/1 of \d/)
    // From the text, not from the field, which has its own Escape.
    await page.locator('#main-content').focus()
    await page.keyboard.press('Escape')
    await expect(findBar(page)).toHaveCount(0)
    await expect(exitButton(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expectOff(page)
  })

  test('Escape in the side pane closes only the pane', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await openInPane(page)
    await enter(page)
    await expect(sidePane(page)).toBeVisible()
    await expect(sidebar(page)).toBeHidden()
    expect(await axeOnceDrawn(page)).toEqual([])
    await sidePane(page).getByRole('separator', { name: 'Resize side pane' }).focus()
    await page.keyboard.press('Escape')
    await expect(sidePane(page)).toHaveCount(0)
    await expect(exitButton(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expectOff(page)
  })

  test('Escape in Edit as Markdown closes that first', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await page.getByRole('button', { name: 'Page actions' }).click()
    await page.getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).click()
    const source = page.getByRole('textbox', { name: /markdown/i })
    await expect(source).toBeFocused()
    await enter(page)
    await page.keyboard.press('Escape')
    await expect(source).toHaveCount(0)
    await expect(exitButton(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expectOff(page)
  })

  test('a collapsed sidebar is collapsed afterwards, and Ctrl+B leaves without moving it', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')
    await page.keyboard.press('Control+b')
    await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed')
    await enter(page)
    await exitButton(page).click()
    await expectOff(page)
    await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed')
    await enter(page)
    await page.keyboard.press('Control+b')
    await expectOff(page)
    await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed')
  })

  test('a link keeps it on, Settings and a phone-wide window turn it off', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await enter(page)
    await row(page, GS_LINK_BLOCK).locator('[data-type="block-link"]').click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')
    await expect(exitButton(page)).toBeVisible()
    await page.keyboard.press('Control+Alt+ArrowLeft')
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Getting Started')
    await expect(exitButton(page)).toBeVisible()

    await runPaletteCommand(page, 'Open Settings')
    await expectOff(page)
    await page.keyboard.press('F11')
    await expect(page.getByText(/Focus mode works on a page/)).toBeVisible()
    await expect(exitButton(page)).toHaveCount(0)

    await openPage(page, 'Getting Started')
    await enter(page)
    await page.setViewportSize({ width: 700, height: 900 })
    await expect(exitButton(page)).toHaveCount(0)
    await page.setViewportSize({ width: 1280, height: 720 })
    await expectOff(page)
  })

  test('the place in the text stays, through another width and back', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 })
    const words = 'a line of words that wraps to a different height in a wider column '
    const seeded = await seedPage(
      page,
      'Long read',
      Array.from({ length: 60 }, (_, i) => [0, `${i} ${words.repeat(6)}`] as const),
    )
    await openPage(page, 'Long read')
    const id = seeded.ids[30] ?? ''
    // As in WebKit, which has no scroll anchoring to do it.
    await page.addStyleTag({ content: '#main-content { overflow-anchor: none !important; }' })
    const target = row(page, id)
    await scrollToTop(target)
    const before = await fromTop(target)
    // Focus mode's wider pane sets each block on fewer lines.
    await enter(page)
    await expect.poll(async () => Math.abs((await fromTop(target)) - before)).toBeLessThan(4)
    await page.keyboard.press('F11')
    await expectOff(page)
    await expect.poll(async () => Math.abs((await fromTop(target)) - before)).toBeLessThan(4)
  })

  test('the bars that come back do not push the caret out of view', async ({ page }) => {
    const seeded = await seedPage(
      page,
      'Long list',
      Array.from({ length: 60 }, (_, i) => [0, `Line ${i}`] as const),
    )
    await openPage(page, 'Long list')
    await enter(page)
    const id = seeded.ids[40] ?? ''
    await row(page, id).evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await focusBlockById(page, id)
    await expect(editor(page)).toBeFocused()
    const roomBelow = () =>
      editor(page).evaluate((el) => {
        const bottom = document.getElementById('main-content')?.getBoundingClientRect().bottom
        return (bottom ?? Number.NaN) - el.getBoundingClientRect().bottom
      })
    await expect(async () => {
      const room = await roomBelow()
      await page.locator('#main-content').evaluate((el, by) => el.scrollBy(0, by), -room)
      expect(Math.abs(await roomBelow())).toBeLessThan(2)
    }).toPass()
    await page.keyboard.press('F11')
    await expectOff(page)
    await expect(editor(page)).toBeFocused()
    await expect.poll(roomBelow).toBeGreaterThanOrEqual(0)
  })

  test('what is written keeps a third of the window under it, on the last line too', async ({
    page,
  }) => {
    const seeded = await seedPage(
      page,
      'Long list',
      Array.from({ length: 60 }, (_, i) => [0, `Line ${i}`] as const),
    )
    await openPage(page, 'Long list')
    await enter(page)
    const roomBelow = () =>
      editor(page).evaluate((el) => 1 - el.getBoundingClientRect().bottom / window.innerHeight)
    await focusBlockById(page, seeded.ids[0] ?? '')
    for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowDown')
    await expect(editor(page)).toHaveText('Line 30')
    await expect.poll(roomBelow).toBeGreaterThan(0.3)

    const last = seeded.ids[59] ?? ''
    await row(page, last).scrollIntoViewIfNeeded()
    await focusBlockById(page, last)
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('The end')
    await expect(editor(page)).toHaveText('The end')
    await expect.poll(roomBelow).toBeGreaterThan(0.3)
  })

  test('a page at its top is at its top afterwards', async ({ page }) => {
    await seedPage(
      page,
      'Long list',
      Array.from({ length: 60 }, (_, i) => [0, `Line ${i}`] as const),
    )
    await openPage(page, 'Long list')
    await enter(page)
    await page.keyboard.press('F11')
    await expectOff(page)
    expect(await page.locator('#main-content').evaluate((el) => el.scrollTop)).toBe(0)
  })
})

/** The text stands in the middle of the window. */
async function expectCentred(column: Locator): Promise<void> {
  await expect
    .poll(() =>
      column.evaluate((el) => {
        const { left, right } = el.getBoundingClientRect()
        return Math.abs((left + right) / 2 - window.innerWidth / 2)
      }),
    )
    // The gutter that only the left side of the blocks needs.
    .toBeLessThan(24)
}

/** How far below the scroller's top the row starts. */
function fromTop(target: Locator): Promise<number> {
  return target.evaluate(
    (el) =>
      el.getBoundingClientRect().top -
      (document.getElementById('main-content')?.getBoundingClientRect().top ?? 0),
  )
}

/** Scroll the row to the top, its first line half gone: the place Focus mode keeps is this row. */
async function scrollToTop(target: Locator): Promise<void> {
  await expect(async () => {
    await target.evaluate((el) => {
      const box = document.getElementById('main-content')
      if (box)
        box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top + 12
    })
    // Rows that come near are drawn a frame later, and may be taller than their placeholders.
    await target.evaluate(async () => {
      for (let i = 0; i < 5; i++) await new Promise((next) => requestAnimationFrame(next))
    })
    expect(Math.abs((await fromTop(target)) + 12)).toBeLessThan(2)
  }).toPass()
}

test.describe('Focus mode in the journal @journal', () => {
  test('Day, Week and Stream: the notes without their tasks; Month turns it off', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1680, height: 1000 })
    await waitForBoot(page)
    await navigateToView(page, 'Journal')
    const tasks = page.getByTestId('day-tasks')
    await expect(tasks).toBeVisible()
    await enter(page)
    await expect(tasks).toBeHidden()
    await expectCentred(page.locator('[data-slot="feature-page-header"]'))
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await page.keyboard.press('F11')
    await expectOff(page)
    await expect(tasks).toBeVisible()

    await page.getByRole('tab', { name: 'Weekly view' }).click()
    const columns = page.locator('[data-week-columns]')
    await expect(columns).toBeVisible()
    await enter(page)
    // The columns hold tasks and one line of each day's notes: the list has the notes.
    await expect(columns).toHaveCount(0)
    await expect(page.locator('[id^="journal-20"]')).toHaveCount(7)
    // Today's tasks from other pages, the undated ones' heading and today's ⋮.
    await expect(page.getByTestId('day-task').first()).toBeAttached()
    await expect(page.getByTestId('day-task').first()).toBeHidden()
    await expect(page.locator('section[aria-label="No date"]')).toBeAttached()
    await expect(page.locator('section[aria-label="No date"]')).toBeHidden()
    await expect(page.locator('[data-slot="title-actions"] button').first()).toBeHidden()
    await page.keyboard.press('F11')
    await expectOff(page)
    await expect(columns).toBeVisible()

    await page.getByRole('tab', { name: 'Stream view' }).click()
    await enter(page)
    await page.keyboard.press('Escape')
    await expectOff(page)

    await page.getByRole('tab', { name: 'Monthly view' }).click()
    await page.keyboard.press('F11')
    await expect(page.getByText(/Focus mode works on a page/)).toBeVisible()
    await expect(topBar(page)).toBeVisible()
  })

  test('the place in the text stays in Stream', async ({ page }) => {
    await waitForBoot(page)
    const words = 'a line of words that wraps to a different height in a wider column '
    const ids = await page.evaluate(
      async ({ parentId, scope, text }) => {
        const w = window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args: object) => Promise<{ id: string }> }
        }
        const made: string[] = []
        for (let i = 0; i < 40; i++) {
          const block = await w.__TAURI_INTERNALS__.invoke('create_block', {
            blockType: 'content',
            content: `${i} ${text}`,
            parentId,
            index: null,
            scope,
          })
          made.push(block.id)
        }
        return made
      },
      { parentId: SEED_IDS.PAGE_DAILY, scope: SCOPE, text: words.repeat(6) },
    )
    await navigateToView(page, 'Journal')
    await page.getByRole('tab', { name: 'Stream view' }).click()
    await page.setViewportSize({ width: 900, height: 700 })
    // As in WebKit, which has no scroll anchoring to do it.
    await page.addStyleTag({ content: '#main-content { overflow-anchor: none !important; }' })
    const target = row(page, ids[25] ?? '')
    await scrollToTop(target)
    const before = await fromTop(target)
    await enter(page)
    await expect.poll(async () => Math.abs((await fromTop(target)) - before)).toBeLessThan(4)
    await page.keyboard.press('F11')
    await expectOff(page)
    await expect.poll(async () => Math.abs((await fromTop(target)) - before)).toBeLessThan(4)
  })
})

test.describe('Focus mode on a touch tablet @editor @mobile', () => {
  const tablet = devices['iPad Pro 11 landscape']
  test.use({ viewport: tablet.viewport, hasTouch: true, isMobile: tablet.isMobile })

  test('the bar over the keyboard stays, and the button leaves with the caret kept', async ({
    page,
  }) => {
    // Chromium reports a keyboard layout even when emulating a tablet; a bare one has none.
    await page.addInitScript(() => Reflect.deleteProperty(Navigator.prototype, 'keyboard'))
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await page.getByTestId('header-search-button').tap()
    // `fill` presses no key, which would be a keyboard at the tablet.
    await page.getByTestId('command-palette-input').fill('focus mode')
    await page.getByTestId('palette-cmd-toggle-focus-mode').tap()
    await expect(page.getByText('Leave with the button at the top right.')).toBeVisible()
    await row(page, GS_1).tap()
    await expect(editor(page)).toBeFocused()
    await expect(textBar(page)).toBeVisible()
    // Over the hidden sidebar's place too.
    expect(
      await page.locator('[data-pinned="true"]').evaluate((el) => el.getBoundingClientRect().left),
    ).toBe(0)
    await exitButton(page).tap()
    await expectOff(page)
    await expect(editor(page)).toBeFocused()
  })
})
