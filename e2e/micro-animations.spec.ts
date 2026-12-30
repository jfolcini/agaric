/**
 * The small motions that say what a control does, and the loading state that
 * holds a panel's place: the bin's lid lifts on Delete, a URL's arrow leaves
 * its box, refresh and the settings cog turn once, each sidebar row's icon
 * makes one move of its own, a fold's chevron turns into place in both
 * editing modes, a popover grows from its trigger, the graph's skeleton shows
 * its bar and canvas, and the journal pages a month on without its loading
 * skeleton.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  afterFrame,
  activeMenu,
  activePopover,
  expect,
  ipc,
  navigateToView,
  openPage,
  pageTitle,
  test,
  waitForBoot,
} from './helpers'

test.use({ viewport: { width: 1440, height: 900 } })

/** The clockwise turn of `el`'s computed transform, in whole degrees. */
function turn(el: Locator): Promise<number> {
  return el.evaluate((node) => {
    const { a, b } = new DOMMatrix(getComputedStyle(node).transform)
    return Math.round((Math.atan2(b, a) * 180) / Math.PI)
  })
}

/** From now on, records each CSS animation that starts on the page, for `started` to read. */
function recordAnimations(page: Page): Promise<void> {
  return page.evaluate(() => {
    const w = window as unknown as { __animationsStarted: AnimationEvent[] }
    w.__animationsStarted = []
    document.addEventListener('animationstart', (e) => {
      // One with no length ends as it starts: nothing moved.
      if (parseFloat(getComputedStyle(e.target as Element).animationDuration) > 0) {
        w.__animationsStarted.push(e)
      }
    })
  })
}

/**
 * The CSS animations that have started on `el` since `recordAnimations`, by name. Not the ones
 * running: a short one can end before a read after the input lands, on a loaded runner.
 */
function started(el: Locator): Promise<string[]> {
  return el.evaluate((node) =>
    (window as unknown as { __animationsStarted: AnimationEvent[] }).__animationsStarted
      .filter((e) => e.target === node)
      .map((e) => e.animationName),
  )
}

async function openTrashRow(page: Page): Promise<Locator> {
  await openPage(page, 'Getting Started')
  await page.getByRole('button', { name: 'Page actions', exact: true }).click()
  const row = activeMenu(page).getByRole('menuitem', { name: 'Move to Trash' })
  await expect(row).toBeVisible()
  await afterFrame(page)
  return row
}

test.describe('micro-animations @editor @graph @journal @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a new view fades in, and so does each page after another', async ({ page }) => {
    await openPage(page, 'Getting Started')
    const view = page.getByTestId('view-transition-wrapper')
    await recordAnimations(page)
    await view.locator('[data-type="block-link"]', { hasText: 'Quick Notes' }).first().click()
    await expect(pageTitle(page)).toHaveText('Quick Notes')
    await expect.poll(() => started(view)).toEqual(['view-appear'])
    await page.keyboard.press('Control+Alt+ArrowLeft')
    await expect(pageTitle(page)).toHaveText('Getting Started')
    await expect.poll(() => started(view)).toEqual(['view-appear', 'view-appear'])
  })

  test("the bin's lid lifts while Move to Trash is pointed at, and rests again after @pages", async ({
    page,
  }) => {
    const row = await openTrashRow(page)
    const lid = row.locator('svg path[d="M3 6h18"]')
    await expect.poll(() => turn(lid), 'at rest').toBe(0)
    await row.hover()
    await expect.poll(() => turn(lid), 'pointed at').toBe(14)
    await page.mouse.move(0, 0)
    await expect.poll(() => turn(lid), 'left').toBe(0)
  })

  test("a sidebar row's icon moves at half the pace of the same icon elsewhere @pages", async ({
    page,
  }) => {
    const row = await openTrashRow(page)
    const lidTime = (el: Locator) =>
      el
        .locator('svg path[d="M3 6h18"]')
        .evaluate((node) => parseFloat(getComputedStyle(node).transitionDuration))
    const sidebarTrash = page.locator('[data-sidebar="menu-button"]').filter({ hasText: /^Trash/ })
    const menu = await lidTime(row)
    expect(menu).toBeGreaterThan(0)
    expect(await lidTime(sidebarTrash)).toBe(2 * menu)
  })

  test('a plain transition eases with the curve of the overlays @pages', async ({ page }) => {
    await expect(page.getByTestId('header-search-button')).toHaveCSS(
      'transition-timing-function',
      /^cubic-bezier\(0\.16, 1, 0\.3, 1\)/,
    )
  })

  test("the bin's lid lifts when the keyboard reaches Move to Trash @pages", async ({ page }) => {
    const row = await openTrashRow(page)
    const lid = row.locator('svg path[d="M3 6h18"]')
    await page.keyboard.press('End')
    await expect(row).toBeFocused()
    await expect.poll(() => turn(lid)).toBe(14)
  })

  test("a URL's arrow leaves its box, and refresh and the settings cog turn once, while pointed at @editor", async ({
    page,
  }) => {
    await ipc(page, 'edit_block', {
      blockId: SEED_IDS.BLOCK_GS_2,
      toText: 'Read [the docs](https://example.com) today',
    })
    await openPage(page, 'Getting Started')
    const link = page.getByTestId('external-link').first()
    const arrow = link.locator('svg')
    const offset = () =>
      arrow.evaluate((node) => {
        const m = new DOMMatrix(getComputedStyle(node).transform)
        return { right: m.e > 0, up: m.f < 0 }
      })
    await expect.poll(offset, 'at rest').toEqual({ right: false, up: false })
    await link.hover()
    await expect.poll(offset, 'pointed at').toEqual({ right: true, up: true })

    const sync = page.getByRole('button', { name: /^Sync/ }).first()
    await recordAnimations(page)
    await sync.hover()
    // The sync at the start may turn it as well, by a move of its own.
    const turns = async () =>
      (await started(sync.locator('svg').first())).filter((move) => move !== 'spin')
    await expect.poll(turns).toEqual(['icon-half-turn'])

    const settings = page.getByRole('button', { name: 'Settings', exact: true })
    await settings.hover()
    await expect.poll(() => started(settings.locator('svg').first())).toEqual(['icon-half-turn'])
  })

  test("the sidebar's New page plus turns a quarter while pointed at, and no other Add button's does @journal", async ({
    page,
  }) => {
    const addBlock = page.getByRole('button', { name: 'Add block', exact: true }).first()
    const newPage = page.locator('[data-sidebar="menu-button"]', { hasText: 'New page' })
    await recordAnimations(page)
    await addBlock.hover()
    await newPage.hover()
    await expect.poll(() => started(newPage.locator('svg').first())).toEqual(['icon-quarter-turn'])
    // Animations start in hover order, so Add block's has had its chance.
    expect(await started(addBlock.locator('svg').first())).toEqual([])
  })

  test("each sidebar row's icon makes its own move while pointed at, and ends as drawn @graph @journal @pages @search", async ({
    page,
  }) => {
    const row = (name: string) =>
      page.locator('[data-sidebar="menu-button"]').filter({ hasText: new RegExp(`^${name}$`) })
    const icon = (name: string) => row(name).locator('svg').first()
    const moves: [string, Locator, string][] = [
      ['Journal', icon('Journal').locator('path[d^="M3 9l"]'), 'icon-rip-off'],
      ['Journal', icon('Journal').locator('path[d="M8 2v3"]'), 'icon-ring-tug'],
      ['Agenda', icon('Agenda').locator('path[d="m9 11 3 3L22 4"]'), 'icon-draw'],
      ['Pages', icon('Pages').locator('path[d="M16 17H8"]'), 'icon-draw'],
      ['Search', icon('Search'), 'icon-look-around'],
      ['Tags', icon('Tags'), 'icon-swing'],
      ['Graph', icon('Graph').locator('rect[x="9"]'), 'icon-fill'],
      ['Graph', icon('Graph').locator('circle'), 'icon-walk'],
      ['Graph', icon('Graph').locator('rect[x="16"]'), 'icon-fill'],
    ]
    await recordAnimations(page)
    for (const [name, el, move] of moves) {
      // The row, which stands still: a hover on the icon would wait for its move to end.
      await row(name).hover()
      // Some moves begin after others: asked often, or the next look comes a second late.
      await expect.poll(() => started(el), { message: name, intervals: [50] }).toEqual([move])
    }

    // A node that filled empties again, and the walking dot and the torn sheet end hidden.
    // Taken to its end rather than waited for; one that never ends throws.
    const atRest = (el: Locator, read: 'fillOpacity' | 'opacity') =>
      el.evaluate((node, key) => {
        for (const move of node.getAnimations()) move.finish()
        return getComputedStyle(node)[key]
      }, read)
    const graph = icon('Graph')
    expect(await atRest(graph.locator('rect[x="16"]'), 'fillOpacity')).toBe('0')
    expect(await atRest(graph.locator('circle'), 'opacity')).toBe('0')
    expect(await atRest(icon('Journal').locator('path[d^="M3 9l"]'), 'opacity')).toBe('0')

    // A stroke drawn again keeps its end.
    const drawnAtRest = (el: Locator) =>
      el.evaluate((node) => {
        const running = node.getAnimations()
        for (const move of running) move.finish()
        return running.length > 0 ? getComputedStyle(node).strokeDashoffset : 'not drawn'
      })
    await row('Agenda').hover()
    await expect
      .poll(() => drawnAtRest(icon('Agenda').locator('path[d="m9 11 3 3L22 4"]')))
      .toBe('0px')
  })

  test("a fold's chevron turns into place when toggled, in both modes, and stands still on load @editor @pages", async ({
    page,
  }) => {
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: 'A child, so its parent has a chevron',
      parentId: SEED_IDS.BLOCK_GS_1,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      blockId: null,
    })
    await recordAnimations(page)
    await openPage(page, 'Getting Started')
    const row = page.locator(
      `[data-testid="sortable-block"][data-block-id="${SEED_IDS.BLOCK_GS_1}"]`,
    )
    const toggle = row.getByTestId('collapse-toggle')
    await row.hover()
    expect(await started(toggle.locator('svg')), 'on load').toEqual([])
    await toggle.click()
    await expect
      .poll(() => started(toggle.locator('svg')), 'folded')
      .toEqual(['chevron-turn-closed'])
    await toggle.click()
    await expect
      .poll(() => started(toggle.locator('svg')), 'unfolded')
      .toEqual(['chevron-turn-open'])

    await page
      .getByRole('radiogroup', { name: 'Editing mode' })
      .getByRole('radio', { name: 'Page' })
      .click()
    const editor = page.getByTestId('page-mode-editor')
    await editor.locator('[data-page-block]').first().hover()
    const pageToggle = editor.getByTestId('collapse-toggle').first()
    expect(await started(pageToggle.locator('svg')), 'page mode, on load').toEqual([])
    await pageToggle.click()
    await expect
      .poll(() => started(pageToggle.locator('svg')), 'page mode, folded')
      .toEqual(['chevron-turn-closed'])
  })

  test('a popover grows from its trigger, not from its own middle @journal', async ({ page }) => {
    await page
      .getByRole('button', { name: /^Group/ })
      .first()
      .click()
    const popover = activePopover(page)
    await expect(popover).toBeVisible()
    // The layout width: the box's on-screen width shrinks while it zooms in.
    const { x, y, width } = await popover.evaluate((el: HTMLElement) => {
      const [left, top] = getComputedStyle(el).transformOrigin.split(' ').map(parseFloat)
      return { x: left, y: top, width: el.offsetWidth }
    })
    // It opens below its trigger, aligned to the trigger's end: its top right corner.
    expect(Math.round(x ?? -1), 'the right edge').toBe(Math.round(width))
    expect(y, 'the top edge').toBe(0)
  })

  test("the journal's date picker enters as the popovers do, from its top right @journal", async ({
    page,
  }) => {
    await page.getByRole('button', { name: 'Open calendar picker' }).click()
    const picker = page.getByRole('dialog', { name: 'Date picker' })
    await expect(picker).toBeVisible()
    expect(await picker.evaluate((el) => getComputedStyle(el).animationName)).toBe('enter')
    // The layout width: the box's on-screen width shrinks while it zooms in.
    const { x, y, width } = await picker.evaluate((el: HTMLElement) => {
      const [left, top] = getComputedStyle(el).transformOrigin.split(' ').map(parseFloat)
      return { x: left, y: top, width: el.offsetWidth }
    })
    expect(Math.round(x ?? -1), 'the right edge').toBe(Math.round(width))
    expect(y, 'the top edge').toBe(0)
  })

  test('the Month view pages to the next month at once, never through the loading skeleton @journal', async ({
    page,
  }) => {
    // Keeps the journal ranges the app has been answered.
    await page.evaluate(() => {
      const w = window as unknown as {
        __answeredRanges: { startDate: string; endDate: string }[]
        __TAURI_INTERNALS__: { invoke: (...a: unknown[]) => Promise<unknown> }
      }
      const invoke = w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__)
      w.__answeredRanges = []
      w.__TAURI_INTERNALS__.invoke = async (...a: unknown[]) => {
        const answer = await invoke(...a)
        if (a[0] === 'list_journal_pages_in_range')
          w.__answeredRanges.push(a[1] as { startDate: string; endDate: string })
        return answer
      }
    })
    const isAnswered = (offset: number) =>
      page.evaluate((months) => {
        const now = new Date()
        const day = (date: number) =>
          new Date(Date.UTC(now.getFullYear(), now.getMonth() + months, date))
            .toISOString()
            .slice(0, 10)
        return (
          window as unknown as { __answeredRanges: { startDate: string; endDate: string }[] }
        ).__answeredRanges.some((r) => r.startDate <= day(1) && r.endDate >= day(28))
      }, offset)
    const monthLabel = (offset: number) => {
      const now = new Date()
      return new Date(now.getFullYear(), now.getMonth() + offset, 1).toLocaleDateString('en-US', {
        month: 'short',
        year: 'numeric',
      })
    }
    await page.getByRole('tab', { name: 'Monthly view' }).click()
    await expect(page.getByRole('grid', { name: 'Monthly calendar' })).toBeVisible()
    await page.getByRole('button', { name: 'Next month' }).click()
    await expect(page.getByTestId('date-display')).toHaveText(monthLabel(1))
    // The month after it has been asked for and answered.
    await expect.poll(() => isAnswered(2)).toBe(true)

    const skeletonFrames = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          let seen = 0
          const start = performance.now()
          const tick = () => {
            if (document.querySelector('[data-testid="loading-skeleton"]')) seen++
            if (performance.now() - start < 300) requestAnimationFrame(tick)
            else resolve(seen)
          }
          // A round trip as long as a slow device's, which the skeleton would stand for.
          ;(window as unknown as { __setMockLatency: (ms: number) => void }).__setMockLatency(150)
          document.querySelector<HTMLElement>('button[aria-label="Next month"]')?.click()
          requestAnimationFrame(tick)
        }),
    )
    await expect(page.getByTestId('date-display')).toHaveText(monthLabel(2))
    expect(skeletonFrames, 'frames that showed the loading skeleton').toBe(0)
  })

  test("the graph's skeleton is a filter bar over a canvas that fills the view @graph", async ({
    page,
  }) => {
    await page.evaluate(() => {
      ;(window as unknown as { __setMockLatency: (ms: number) => void }).__setMockLatency(5000)
    })
    await navigateToView(page, 'Graph')
    const shapes = page
      .getByRole('status', { name: 'Loading' })
      .locator('xpath=..')
      .locator('[data-slot="skeleton"]')
    await expect(shapes).toHaveCount(2)
    const [bar, canvas] = await Promise.all([
      shapes.nth(0).boundingBox(),
      shapes.nth(1).boundingBox(),
    ])
    expect(bar?.height ?? 0, 'a bar one control high').toBeLessThan(48)
    expect(canvas?.height ?? 0, 'a canvas most of the view high').toBeGreaterThan(500)
  })
})
