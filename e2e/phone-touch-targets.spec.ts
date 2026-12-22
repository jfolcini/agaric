/**
 * E2E — phone touch targets: on a 390 × 844 touch phone every control
 * below takes a tap anywhere in a 44 × 44 box around its centre, and the
 * drawer's nav rows line up with its header controls. A tap is probed
 * with `elementFromPoint`, so a pseudo-element hit area counts and a
 * neighbour drawn over the control does not.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activePopover,
  activeSheet,
  attachFile,
  expect,
  expect44,
  fingerTap,
  hits44,
  ipc,
  navigateToView,
  openMobileSidebar,
  openPage,
  openPageMobile,
  openSettingsTab,
  pageTitle,
  test,
  waitForBoot,
  withTouch,
} from './helpers'

const iPhone13 = devices['iPhone 13']

async function left(el: Locator): Promise<number> {
  return Math.round((await el.boundingBox())?.x ?? Number.NaN)
}

test.describe('phone touch targets @mobile @search @editor @attachments', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  test('drawer rows are 44 px and line up with the header controls', async ({ page }) => {
    await waitForBoot(page)
    const sheet = await openMobileSidebar(page)
    const newPage = sheet.getByRole('button', { name: 'New page', exact: true })
    const rows = [
      newPage,
      ...['Journal', 'Agenda', 'Pages', 'Search', 'Tags'].map((name) =>
        sheet.getByRole('button', { name, exact: true }),
      ),
      sheet.getByTestId('sidebar-bookmarks-toggle'),
    ]
    for (const row of rows) await expect44(row, (await row.textContent()) ?? 'drawer row')

    const gutter = await left(sheet.getByRole('button', { name: 'Switch space', exact: true }))
    expect(await left(newPage), 'New page').toBe(gutter)
    for (const name of ['Journal', 'Tags', 'Sync']) {
      expect(await left(sheet.getByRole('button', { name, exact: true })), name).toBe(gutter)
    }
  })

  // On a desktop pointer the same buttons draw 16 px glyphs (`icon-button-sizes.spec.ts`).
  test("an icon button's glyph grows to 20 px with its 44 px box", async ({ page }) => {
    await waitForBoot(page)
    await openPageMobile(page, 'Getting Started')
    const glyph = (button: Locator) =>
      button.locator('svg').evaluate((icon) => {
        const { width, height } = icon.getBoundingClientRect()
        return `${width}x${height}`
      })
    const search = page.getByTestId('search-sheet-trigger')
    const pageActions = page.getByRole('button', { name: 'Page actions', exact: true })
    await expect44(search, 'search (icon-xs)')
    await expect44(pageActions, 'page actions (icon-sm)')
    expect(await glyph(search)).toBe('20x20')
    expect(await glyph(pageActions)).toBe('20x20')
  })

  // The search sheet's palette mode chip, a ghost `Button` now, not a bare chip.
  test("the palette's mode chip", async ({ page }) => {
    await waitForBoot(page)
    await page.getByTestId('search-sheet-trigger').click()
    const sheet = page.getByTestId('search-sheet')
    await sheet.evaluate((el) => Promise.all(el.getAnimations().map((slide) => slide.finished)))
    await page.getByTestId('search-sheet-segment-all-pages').click()
    await expect44(page.getByTestId('palette-mode-chip'), 'palette mode chip')
  })

  test('page rows in Pages, top-level and nested', async ({ page }) => {
    await waitForBoot(page)
    for (const title of ['Area', 'Area/One', 'Area/Two', 'Folder/Leaf']) {
      await ipc(page, 'create_page_in_space', {
        parentId: null,
        content: title,
        spaceId: SEED_IDS.SPACE_PERSONAL,
      })
    }
    await navigateToView(page, 'Pages')
    const grid = page.getByRole('grid')
    for (const title of ['Meetings', 'Area', 'Area/One', 'Area/Two', 'Folder/Leaf']) {
      const row = grid.getByRole('button').filter({
        has: page.locator(`[data-page-title="${title}"]`),
      })
      await expect44(row, title)
    }
    for (const name of ['Toggle Area (hybrid namespace)', 'Toggle Folder namespace']) {
      await expect44(grid.getByRole('button', { name, exact: true }), name)
    }
  })

  // An input is a button's 36 px and cannot carry a hit area, so it trades 8 px
  // of tap height to line up with the button beside it.
  test('the Tags and Templates name inputs are as tall as their buttons', async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Tags')
    const tagName = page.getByRole('textbox', { name: 'New tag name' })
    expect((await tagName.boundingBox())?.height).toBe(36)
    expect((await page.getByRole('button', { name: 'Add tag' }).boundingBox())?.height).toBe(36)
    await navigateToView(page, 'Templates')
    const templateName = page.getByRole('textbox', { name: 'New template name' })
    expect((await templateName.boundingBox())?.height).toBe(36)
  })

  test("an attachment's rename and delete", async ({ page }) => {
    await waitForBoot(page)
    await attachFile(page, SEED_IDS.BLOCK_GS_1, 'notes.pdf', 'application/pdf', new Uint8Array(64))
    await openPageMobile(page, 'Getting Started')
    await page.getByRole('button', { name: '1 attachment', exact: true }).tap()
    const list = page.getByRole('list', { name: 'Attachments' })
    await expect44(list.getByRole('button', { name: 'Rename attachment notes.pdf' }), 'rename')
    await expect44(list.getByRole('button', { name: 'Delete attachment notes.pdf' }), 'delete')
  })

  test("Advanced query's NOT toggle", async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Advanced query')
    const root = page.getByRole('group', { name: 'Filter', exact: true })
    await root.getByRole('button', { name: 'Add filter', exact: true }).click()
    const pop = activeSheet(page)
    await pop.getByRole('button', { name: /^State/ }).click()
    await pop.getByRole('checkbox', { name: 'DONE', exact: true }).click()
    await pop.getByRole('button', { name: 'Apply', exact: true }).click()
    const leaf = root.getByTestId('filter-group-leaf')
    await expect(leaf).toHaveCount(1)
    await expect44(leaf.getByRole('button', { name: 'NOT', exact: true }), 'leaf NOT')
  })

  test("References' Collapse group", async ({ page }) => {
    await waitForBoot(page)
    await openPageMobile(page, 'Getting Started')
    const refs = page.getByTestId('linked-references')
    const collapse = refs.getByRole('button', { name: 'Collapse group' }).first()
    await expect44(collapse, 'Collapse group')
    // It stays inside its header row, whose pressed background it sits on.
    expect(await left(collapse)).toBe(
      await left(refs.locator('.linked-references-group-header').first()),
    )
  })

  test("References' sort toggle is as tall as its field picker", async ({ page }) => {
    await waitForBoot(page)
    await openPageMobile(page, 'Getting Started')
    const sort = page
      .getByTestId('linked-references')
      .getByRole('group', { name: 'Sort references' })
    const picker = await sort.getByRole('combobox').boundingBox()
    const toggle = sort.getByTestId('backlink-sort-direction')
    expect((await toggle.boundingBox())?.height, 'toggle height').toBe(picker?.height)
    await expect44(toggle, 'sort direction')
  })

  // A phone keeps no strip (S4, #7040); a touch tablet at one tab still does.
  test("a touch tablet's recent-pages strip has chips as tall as a button", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 })
    await waitForBoot(page)
    await openPage(page, 'Projects')
    await openPage(page, 'Getting Started')
    const chip = page.getByTestId('quick-access-bar').getByRole('button', { name: 'Projects' })
    expect((await chip.boundingBox())?.height).toBe(36)
    await expect44(chip, 'recent page chip')
  })

  test("Agenda's status filter chip", async ({ page }) => {
    await waitForBoot(page)
    await page
      .locator('header')
      .first()
      .getByRole('button', { name: /^Journal view mode/ })
      .click()
    await page.getByRole('button', { name: 'Agenda', exact: true }).click()
    // The agenda opens on its default status filter.
    const chip = page
      .getByTestId('agenda-filter-builder')
      .getByRole('button', { name: /^Edit Status: .* filter$/ })
    await expect44(chip, 'status chip')
  })

  test("Settings › Properties' Task cycle help", async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'Properties')
    await expect44(page.getByRole('button', { name: 'Task cycle help' }), 'Task cycle help')
  })
})

// The journal's day headings and their count chips sit side by side on
// one 20 px row, and the agenda's date chip under its row's title: each reaches
// 44 px as a hit area, so the rows keep their height and a tap on one never
// lands on its neighbour.
test.describe('journal headings and chips on a 360 px touch phone @mobile @journal', () => {
  test.use({
    viewport: { width: 360, height: 780 },
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  async function chooseMode(page: Page, mode: RegExp): Promise<void> {
    await page.getByRole('button', { name: /^Journal view mode/ }).click()
    await activePopover(page).getByRole('button', { name: mode }).click()
  }

  async function expectSmallBox(el: Locator, name: string): Promise<void> {
    expect((await el.boundingBox())?.height, `${name}: drawn height`).toBeLessThan(30)
  }

  test('week and stream headings, count chips and the agenda date chip', async ({ page }) => {
    // A Wednesday, so the seed's yesterday, today and tomorrow share a week.
    await page.clock.setFixedTime(new Date('2026-10-21T10:00:00'))
    // Mount every day's tree at once instead of on scroll (DaySection).
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
    // A reference to today's journal page, for its refs chip.
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: 'See [[00000000000000000000PAGE03]]',
      parentId: SEED_IDS.PAGE_GETTING_STARTED,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    })

    await chooseMode(page, /^Week/)
    const today = page.locator('section[id="journal-2026-10-21"]')
    const heading = today.getByRole('button', { name: /^Go to daily view for/ })
    const refs = today.getByRole('button', { name: /references?, click to view$/ })
    for (const [el, name] of [
      [heading, 'week heading'],
      [refs, 'refs chip'],
    ] as const) {
      await expect44(el, name)
      await expectSmallBox(el, name)
    }
    await expect44(today.getByRole('button', { name: /^Actions for/ }), 'day menu')

    await chooseMode(page, /^Stream/)
    const streamHeading = page.getByRole('button', { name: /^Go to daily view for/ }).first()
    const due = today.getByRole('button', { name: /Due items?, click to view$/ })
    // At 360 px this one wraps under the heading.
    const scheduled = today.getByRole('button', { name: /Scheduled items?, click to view$/ })
    for (const [el, name] of [
      [streamHeading, 'stream heading'],
      [due, 'due chip'],
      [scheduled, 'scheduled chip'],
    ] as const) {
      await expect44(el, name)
      await expectSmallBox(el, name)
    }

    await chooseMode(page, /^Agenda/)
    const dateChip = page
      .getByTestId('agenda-results-item')
      .getByRole('button', { name: /, Due / })
      .first()
    await expectSmallBox(dateChip, 'agenda date chip')
  })

  // A task's dates sit right under its title and right above the next row. Chrome
  // gives a tap that covers both to the date, so the date's area starts at its own
  // top edge and is 32 px tall, not 44 (`touch-hit-below`).
  for (const view of ['Agenda', 'Due panel'] as const) {
    test(`a tap on a task's title opens the task, and one on its date the date (${view})`, async ({
      page,
    }) => {
      const editor = page.getByRole('textbox', { name: 'Type a date' })
      const row = page
        .getByTestId(view === 'Agenda' ? 'agenda-results-item' : 'due-panel-item')
        .filter({ hasText: 'Ship v2.0 release' })
      const chip = row.getByRole('button', { name: /, Due / })
      await waitForBoot(page)
      if (view === 'Agenda') await chooseMode(page, /^Agenda/)

      await fingerTap(page, chip)
      await expect(editor).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(editor).toBeHidden()

      const title = await row.getByText('Ship v2.0 release').boundingBox()
      const date = await chip.boundingBox()
      if (!title || !date) throw new Error('the row has no box')
      // Mid-title, above the date, which sits left under it.
      await withTouch(page, async (touch) => {
        await touch.start(date.x + date.width / 2, title.y + title.height / 2)
        await touch.end()
      })
      await expect(pageTitle(page)).toHaveText('Projects')
      await expect(editor).toBeHidden()
    })
  }
})

// A tag chip on its own row's line (the Tags browser, agenda and task
// rows) reaches 44 px tall as a hit area, so the row keeps its height; side by
// side, chips grow only vertically, so a tap between two lands on neither. A
// chip in block text keeps its drawn size: there the area would take taps and
// caret placement from the lines above and below.
test.describe('tag chips on the rows of a 360 px touch phone @mobile @journal @pages', () => {
  test.use({
    viewport: { width: 360, height: 780 },
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  const BUY_GROCERIES = SEED_IDS.BLOCK_DAILY_3
  const TRY_TAGGING = SEED_IDS.BLOCK_GS_4

  /** Whether a tap 21 px above and below the centre of `el` reaches it. */
  async function hitsAboveBelow(el: Locator): Promise<boolean[]> {
    const [, , top, bottom] = await hits44(el)
    return [top ?? false, bottom ?? false]
  }

  async function expectDrawnUnder30(el: Locator, name: string): Promise<void> {
    expect((await el.boundingBox())?.height, `${name}: drawn height`).toBeLessThan(30)
  }

  test('the Tags browser chip', async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Tags')
    const chip = page.getByTestId('tag-item-work')
    await expect44(chip, 'Tags browser chip')
    await expectDrawnUnder30(chip, 'Tags browser chip')
  })

  test("an agenda row's chips, and not a block's", async ({ page }) => {
    await waitForBoot(page)
    // One-letter names, so both chips are narrower than 44 px. Created in the
    // Tags view, which tells the chips their names.
    await navigateToView(page, 'Tags')
    const nameInput = page.getByRole('textbox', { name: 'New tag name' })
    for (const name of ['a', 'b']) {
      await nameInput.fill(name)
      await nameInput.press('Enter')
      await expect(page.getByTestId(`tag-item-${name}`)).toBeVisible()
    }
    const tags = await ipc<Array<{ tag_id: string; name: string }>>(
      page,
      'list_all_tags_in_space',
      { scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL } },
    )
    const idOf = (name: string) => tags.find((tag) => tag.name === name)?.tag_id
    await ipc(page, 'edit_block', {
      blockId: BUY_GROCERIES,
      toText: `Buy groceries #[${idOf('a')}] #[${idOf('b')}]`,
    })

    await navigateToView(page, 'Agenda')
    const row = page.getByTestId('agenda-results-item').filter({ hasText: 'Buy groceries' })
    const chipA = row.getByTestId('tag-ref-chip').filter({ hasText: /^a$/ })
    const chipB = row.getByTestId('tag-ref-chip').filter({ hasText: /^b$/ })
    for (const [chip, name] of [
      [chipA, 'chip a'],
      [chipB, 'chip b'],
    ] as const) {
      expect(await hitsAboveBelow(chip), `${name}: top, bottom of a 44 px box`).toEqual([
        true,
        true,
      ])
      await expectDrawnUnder30(chip, name)
    }
    // Just past each chip and midway between them, at their middle.
    const between = await chipA.evaluate(
      (a, b) => {
        const l = a.getBoundingClientRect()
        const r = (b as Element).getBoundingClientRect()
        const y = l.top + l.height / 2
        return [l.right + 1, (l.right + r.left) / 2, r.left - 1].map((x) => {
          const hit = document.elementFromPoint(x, y)
          if (a.contains(hit)) return 'chip a'
          if ((b as Element).contains(hit)) return 'chip b'
          return a.closest('li')?.contains(hit) ? 'row' : String(hit?.tagName)
        })
      },
      await chipB.elementHandle(),
    )
    expect(between, 'taps between the chips').toEqual(['row', 'row', 'row'])

    await openPageMobile(page, 'Getting Started')
    const inText = page
      .locator(`[data-block-id="${TRY_TAGGING}"]`)
      .getByTestId('tag-ref-chip')
      .filter({ hasText: 'work' })
    expect(await hitsAboveBelow(inText), 'chip in block text: top, bottom').toEqual([false, false])
  })

  // Where a row's text wraps, a chip sits right above another, and each one's
  // area reaches over the other's line: a tap on a chip must still be its own.
  test("a wrapped agenda row's chips keep their own taps", async ({ page }) => {
    await waitForBoot(page)
    const tags = await ipc<Array<{ tag_id: string; name: string }>>(
      page,
      'list_all_tags_in_space',
      { scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL } },
    )
    const work = tags.find((tag) => tag.name === 'work')?.tag_id
    await ipc(page, 'edit_block', {
      blockId: BUY_GROCERIES,
      toText: `Buy ${Array.from({ length: 12 }, () => `#[${work}]`).join(' ')}`,
    })

    await navigateToView(page, 'Agenda')
    const row = page.getByTestId('agenda-results-item').filter({ hasText: 'Buy' })
    await expect(row.getByTestId('tag-ref-chip')).toHaveCount(12)
    // Which chip a tap 2 px inside each chip's top and bottom edge reaches.
    // The bottom edges of the last line are left out: the due-date chip's own
    // area, on the line below, reaches them.
    const taps = await row.evaluate((li) => {
      const chips = [...li.querySelectorAll('[data-testid="tag-ref-chip"]')]
      const boxes = chips.map((chip) => chip.getBoundingClientRect())
      const lastLine = Math.max(...boxes.map((box) => box.top))
      const chipAt = (x: number, y: number) =>
        chips.findIndex((chip) => chip.contains(document.elementFromPoint(x, y)))
      return boxes.map((box, i) => {
        const x = box.left + box.width / 2
        const bottom = box.top === lastLine ? i : chipAt(x, box.bottom - 2)
        return { line: box.top, top: chipAt(x, box.top + 2), bottom }
      })
    })
    expect(new Set(taps.map((tap) => tap.line)).size, 'lines of chips').not.toBe(1)
    expect(taps.map(({ top, bottom }) => [top, bottom])).toEqual(taps.map((_, i) => [i, i]))
  })
})
