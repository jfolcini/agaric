import { SEED_IDS } from '../src/lib/tauri-mock/seed'
/**
 * E2E for in-page find (Ctrl+F) — #2710.
 *
 * `e2e/keyboard-shortcuts.spec.ts` only asserts the toolbar becomes visible
 * after Ctrl+F. This spec covers the rest of the interaction surface: typing
 * a query that has multiple matches, the match counter, next/previous
 * navigation (including wraparound), that matches are actually painted via
 * the CSS Custom Highlight registry (`CSS.highlights` — real in Chromium,
 * see `src/lib/in-page-find/highlighter.ts`), and Escape closing the bar and
 * clearing highlights.
 *
 * Seed data (`src/lib/tauri-mock/seed.ts`) — "Getting Started" page:
 *   GS_1 "Welcome to Agaric! This is your personal knowledge base."
 *   GS_2 "Use the sidebar to navigate between pages, tags, and search. See
 *        [[Quick Notes]] for tips."
 *   GS_3 "Create new blocks by pressing Enter at the end of any block."
 *   GS_4 "Try tagging blocks with #[work] or #[personal] to organize your
 *        notes."
 *   GS_5 "**Use the search panel** to find anything across all your pages."
 *
 * Find searches the page's block text, not the chrome around it, so
 * the case-insensitive substring "block" turns up 3 times: "blocks"+"block"
 * in GS_3 and "blocks" in GS_4. The "Add block" button below the tree and the
 * "Block refs" toggle in Linked References do not count.
 */
import {
  emitMockEvent,
  expect,
  focusBlock,
  ipc,
  navigateToView,
  openPage,
  openPageMobile,
  test,
  waitForBoot,
} from './helpers'

declare global {
  interface Window {
    CSS: typeof CSS & {
      highlights?: { get(name: string): { size: number } | undefined }
    }
  }
}

/** Read the live size of a named CSS Custom Highlight (0 when unset). */
function highlightSize(page: import('@playwright/test').Page, name: string): Promise<number> {
  return page.evaluate((n) => window.CSS.highlights?.get(n)?.size ?? 0, name)
}

/** The text of the current-match highlight's ranges. */
function currentMatchText(page: import('@playwright/test').Page): Promise<string> {
  return page.evaluate(() => {
    const highlight = (
      window.CSS as unknown as { highlights?: Map<string, Iterable<Range>> }
    ).highlights?.get('find-match-current')
    return highlight ? [...highlight].map((range) => range.toString()).join('|') : ''
  })
}

/** Where two buttons' looks differ: inset line, fill and ink, or `same`. */
async function cueDiff(
  a: import('@playwright/test').Locator,
  b: import('@playwright/test').Locator,
): Promise<string> {
  const cue = (btn: import('@playwright/test').Locator) =>
    btn.evaluate((el) => {
      const style = getComputedStyle(el)
      return `${style.boxShadow} ${style.backgroundColor} ${style.color}`
    })
  const [left, right] = [await cue(a), await cue(b)]
  return left === right ? 'same' : `${left} | ${right}`
}

async function openFind(page: import('@playwright/test').Page) {
  await page.keyboard.down('Control')
  await page.keyboard.press('f')
  await page.keyboard.up('Control')
  const toolbar = page.getByRole('toolbar', { name: /find/i })
  await expect(toolbar).toBeVisible()
  return toolbar
}

/** Whether the current match has come to rest on the screen with the find bar not over it. */
function inSight(page: import('@playwright/test').Page): Promise<boolean> {
  return page.evaluate(async () => {
    const places = () => {
      const [range] = (
        window.CSS as unknown as { highlights: Map<string, Iterable<Range>> }
      ).highlights.get('find-match-current') ?? [null]
      const bar = document.querySelector('[data-testid="in-page-find-toolbar"]')
      const view = document.getElementById('main-content')
      return [range, bar, view].map((it) => it?.getBoundingClientRect() ?? new DOMRect())
    }
    let now = places()
    for (let still = 0; still < 20;) {
      await new Promise(requestAnimationFrame)
      const next = places()
      still = JSON.stringify(next) === JSON.stringify(now) ? still + 1 : 0
      now = next
    }
    const [match, bar, view] = now as [DOMRect, DOMRect, DOMRect]
    const clear = match.top >= bar.bottom || match.right <= bar.left || match.left >= bar.right
    return match.height > 0 && clear && match.top >= view.top && match.bottom <= view.bottom
  })
}

test.describe('In-page find (Ctrl+F) @pages @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('typing a multi-match query updates the counter and paints highlights', async ({ page }) => {
    await openFind(page)

    const input = page.getByTestId('in-page-find-input')
    await expect(input).toBeFocused()
    const counter = page.getByTestId('in-page-find-counter')

    // Empty query → the empty-state counter, no highlights.
    await expect(counter).toHaveText('0 of 0')

    await input.fill('block')

    // 3 case-insensitive matches in block text (see the header).
    await expect(counter).toHaveText('1 of 3')

    // The matcher paints via `CSS.highlights`. `paint()`
    // (`src/lib/in-page-find/highlighter.ts`) pulls the ACTIVE match out of
    // `find-match` into its own `find-match-current` overlay rather than
    // double-painting it, so of the 3 total matches, 2 land in `find-match`
    // and exactly 1 (the active one) lands in `find-match-current`.
    await expect.poll(() => highlightSize(page, 'find-match')).toBe(2)
    await expect.poll(() => highlightSize(page, 'find-match-current')).toBe(1)
  })

  test('matches paint the search match’s yellow pair and the current match that pair inverted', async ({
    page,
  }) => {
    await openFind(page)
    await page.getByTestId('in-page-find-input').fill('block')
    await expect.poll(() => highlightSize(page, 'find-match-current')).toBe(1)

    // Not the hover fill, which a hovered row hid, nor the primary, a white slab in dark.
    const paint = await page.evaluate(() => {
      const highlights = (window.CSS as unknown as { highlights?: Map<string, Iterable<Range>> })
        .highlights
      const fill = (name: string) => {
        const [range] = [...(highlights?.get(name) ?? [])]
        const el = range?.startContainer.parentElement
        return el ? getComputedStyle(el, `::highlight(${name})`).backgroundColor : null
      }
      const token = (name: string) => {
        const probe = document.createElement('span')
        probe.style.backgroundColor = `var(${name})`
        document.body.append(probe)
        const color = getComputedStyle(probe).backgroundColor
        probe.remove()
        return color
      }
      return {
        match: fill('find-match'),
        current: fill('find-match-current'),
        pair: token('--status-pending'),
        pairText: token('--status-pending-foreground'),
      }
    })
    expect(paint.match).toBe(paint.pair)
    expect(paint.current).toBe(paint.pairText)
  })

  test('next/previous navigation moves the active match and wraps', async ({ page }) => {
    await openFind(page)
    const input = page.getByTestId('in-page-find-input')
    const counter = page.getByTestId('in-page-find-counter')
    const next = page.getByTestId('in-page-find-next')
    const previous = page.getByTestId('in-page-find-previous')

    await input.fill('block')
    await expect(counter).toHaveText('1 of 3')

    await next.click()
    await expect(counter).toHaveText('2 of 3')
    await next.click()
    await expect(counter).toHaveText('3 of 3')
    // Next from the last match wraps back to the first.
    await next.click()
    await expect(counter).toHaveText('1 of 3')

    // Previous from the first match wraps to the last.
    await previous.click()
    await expect(counter).toHaveText('3 of 3')
    await previous.click()
    await expect(counter).toHaveText('2 of 3')

    // The "current" highlight always stays a singleton as the index moves;
    // `find-match` holds the other 2 (see the painting note above).
    await expect.poll(() => highlightSize(page, 'find-match-current')).toBe(1)
    await expect.poll(() => highlightSize(page, 'find-match')).toBe(2)
  })

  test('Enter/Shift+Enter in the input also cycle matches', async ({ page }) => {
    await openFind(page)
    const input = page.getByTestId('in-page-find-input')
    const counter = page.getByTestId('in-page-find-counter')

    await input.fill('block')
    await expect(counter).toHaveText('1 of 3')

    await input.press('Enter')
    await expect(counter).toHaveText('2 of 3')

    await input.press('Shift+Enter')
    await expect(counter).toHaveText('1 of 3')
  })

  test('Ctrl+H on the open bar keeps the matches, so Replace all can be pressed', async ({
    page,
  }) => {
    await openFind(page)
    const counter = page.getByTestId('in-page-find-counter')
    await page.getByTestId('in-page-find-input').fill('block')
    await expect(counter).toHaveText('1 of 3')
    await page.getByTestId('in-page-find-next').click()
    await page.keyboard.press('Control+h')
    await expect(page.getByRole('button', { name: 'Replace all' })).toBeEnabled()
    await expect(counter).toHaveText('2 of 3')
    await page.keyboard.press('F3')
    await expect(counter).toHaveText('3 of 3')
  })

  test('Ctrl+F on the open bar keeps the matches and selects the words', async ({ page }) => {
    await openFind(page)
    const input = page.getByTestId('in-page-find-input')
    const counter = page.getByTestId('in-page-find-counter')
    await input.fill('block')
    await expect(counter).toHaveText('1 of 3')
    await input.press('End')
    await openFind(page)
    await expect(counter).toHaveText('1 of 3')
    await page.keyboard.type('sidebar')
    await expect(input).toHaveValue('sidebar')
  })

  test('Ctrl+F finds the selected text with its spaces as they are', async ({ page }) => {
    await focusBlock(page, 0)
    await page.keyboard.press('Control+a')
    await page.keyboard.type('alpha needle   omega')
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Control+f')
    await expect(page.getByTestId('in-page-find-counter')).toHaveText('1 of 1')
  })

  test('Escape closes the toolbar and clears highlights', async ({ page }) => {
    await openFind(page)
    const input = page.getByTestId('in-page-find-input')
    await input.fill('block')
    await expect(page.getByTestId('in-page-find-counter')).toHaveText('1 of 3')
    await expect.poll(() => highlightSize(page, 'find-match')).toBe(2)

    await input.press('Escape')

    await expect(page.getByRole('toolbar', { name: /find/i })).toBeHidden()
    // Closing tears down the matcher effect, which clears the registry.
    await expect.poll(() => highlightSize(page, 'find-match')).toBe(0)
    await expect.poll(() => highlightSize(page, 'find-match-current')).toBe(0)
  })

  test('the close button also closes the toolbar and clears highlights', async ({ page }) => {
    await openFind(page)
    await page.getByTestId('in-page-find-input').fill('block')
    await expect(page.getByTestId('in-page-find-counter')).toHaveText('1 of 3')

    await page.getByTestId('in-page-find-close').click()

    await expect(page.getByRole('toolbar', { name: /find/i })).toBeHidden()
    await expect.poll(() => highlightSize(page, 'find-match')).toBe(0)
  })

  test('a drawn rule sets the match modes apart from Replace', async ({ page }) => {
    const toolbar = await openFind(page)
    const rule = await toolbar.locator('[data-slot="separator"]').boundingBox()
    expect(rule?.height).toBe(16)
  })

  test('Replace takes the mode toggles’ cue: plain while closed, outlined while open', async ({
    page,
  }) => {
    const toolbar = await openFind(page)
    const mode = toolbar.getByTestId('search-toggle-case-sensitive')
    const replace = toolbar.getByTestId('in-page-find-toggle-replace')
    await expect.poll(() => cueDiff(replace, mode)).toBe('same')
    await mode.click()
    await replace.click()
    await page.mouse.move(0, 0)
    await expect(mode).toHaveAttribute('aria-pressed', 'true')
    await expect(replace).toHaveAttribute('aria-expanded', 'true')
    await expect.poll(() => cueDiff(replace, mode)).toBe('same')
  })

  test('the replace row neither moves nor widens the open bar, before a replace and after', async ({
    page,
  }) => {
    const toolbar = await openFind(page)
    await page.getByTestId('in-page-find-input').fill('block')
    await expect(page.getByTestId('in-page-find-counter')).toHaveText('1 of 3')
    const span = async () => {
      const box = await toolbar.boundingBox()
      return [box?.x, box?.width]
    }
    const before = await span()

    await toolbar.getByTestId('in-page-find-toggle-replace').click()
    await expect(page.getByTestId('in-page-replace-row')).toBeVisible()
    expect(await span()).toEqual(before)

    await page.getByTestId('in-page-replace-all').click()
    await expect(page.getByTestId('in-page-replace-row')).toContainText('3 replaced')
    // The count itself went from “1 of 3” to “0 of 0”, as wide.
    expect(await span()).toEqual(before)
  })

  test('in page mode the lines under the page’s notes are not searched', async ({ page }) => {
    await openPage(page, 'Quick Notes')
    await page
      .getByRole('radiogroup', { name: 'Editing mode' })
      .getByRole('radio', { name: 'Page', exact: true })
      .click()
    await expect(page.getByTestId('page-mode-editor')).toBeVisible()
    const linked = page.locator('[data-slot="below-notes"]')
    await expect(linked).toContainText('sidebar')
    await openFind(page)
    const counter = page.getByTestId('in-page-find-counter')
    await page.getByTestId('in-page-find-input').fill('quick thoughts')
    // The next count is an answer, not the empty bar's.
    await expect(counter).toHaveText('1 of 1')
    await page.getByTestId('in-page-find-input').fill('sidebar')
    await expect(counter).toHaveText('0 of 0')
  })

  test('the open bar moves nothing and covers no control', async ({ page }) => {
    const toolbar = page.getByRole('toolbar', { name: /find/i })
    const topBar = page.locator('[data-slot="sidebar-inset"] > header')
    const modeSwitch = page.getByRole('radiogroup', { name: 'Editing mode' })
    const blocks = page.locator('#main-content [data-block-id]')
    const button = (name: string) => topBar.getByRole('button', { name, exact: true })
    const views = [
      [
        button('Go to today'),
        topBar.getByTestId('header-search-button'),
        page.getByRole('button', { name: 'Bookmark this page', exact: true }),
        page.getByRole('button', { name: 'Page actions', exact: true }),
        modeSwitch.getByRole('radio', { name: 'Blocks', exact: true }),
        modeSwitch.getByRole('radio', { name: 'Page', exact: true }),
      ],
      [
        button('Previous day'),
        topBar.getByTestId('date-display'),
        button('Next day'),
        button('Go to today'),
        topBar.getByTestId('header-search-button'),
      ],
    ]
    for (const [index, controls] of views.entries()) {
      if (index === 1) await navigateToView(page, 'Journal')
      for (const width of [768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        const tops = () =>
          Promise.all(
            [topBar.getByRole('button', { name: 'Back', exact: true }), blocks.first()].map(
              async (at) => (await at.boundingBox())?.y,
            ),
          )
        const before = await tops()
        await openFind(page)
        expect(await tops()).toEqual(before)
        for (const control of controls) {
          // A trial click fails when another element would take the click.
          await control.click({ trial: true, timeout: 2000 })
        }
        await toolbar.getByRole('button', { name: 'Close', exact: true }).click({ trial: true })
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        )
        expect(overflow).toBe(0)
        await page.keyboard.press('Escape')
      }
    }
  })

  test('on a phone the open bar floats below the header', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 915 })
    const toolbar = await openFind(page)
    // Polled: the bar leaves the header once the app has seen the new width.
    await expect
      .poll(() =>
        toolbar.evaluate((bar) => {
          const header = document.querySelector('[data-slot="sidebar-inset"] > header')
          return bar.getBoundingClientRect().top - (header?.getBoundingClientRect().bottom ?? NaN)
        }),
      )
      .toBeGreaterThanOrEqual(0)
  })
})

/**
 * Find matches the page store's block text, not the DOM, so rows the
 * viewport paints as placeholders, rows past the mount cap and children of a
 * collapsed block all count, and chrome around the blocks does not.
 */
const LONG_PAGE = 'Find Long Page'
const LONG_PAGE_ROWS = 200

async function seedLongPage(page: import('@playwright/test').Page): Promise<string> {
  return page.evaluate(
    async ({ title, rows, spaceId }) => {
      const internals = (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] as {
        invoke: (cmd: string, args: unknown) => Promise<unknown>
      }
      const invoke = (cmd: string, args: Record<string, unknown>) => internals.invoke(cmd, args)
      const pageId = await invoke('create_page_in_space', {
        parentId: null,
        content: title,
        spaceId,
      })
      // `needle` in every fifth row, the last one included: 40 rows.
      const content = (i: number): string => {
        if (i === 1) return '**bold**tail'
        if (i === rows - 1) return `row ${i} needle zebraquartz`
        return `row ${i}${i % 5 === 4 ? ' needle' : ''}`
      }
      const created = (await invoke('create_blocks_batch', {
        specs: Array.from({ length: rows }, (_, i) => ({
          blockType: 'content',
          content: content(i),
          parentId: pageId,
          position: null,
        })),
      })) as { blocks: Array<{ id: string }> }
      await invoke('create_blocks_batch', {
        specs: [
          {
            blockType: 'content',
            content: 'hiddenchild',
            parentId: created.blocks[2]?.id,
            position: null,
          },
        ],
      })
      return pageId as string
    },
    { title: LONG_PAGE, rows: LONG_PAGE_ROWS, spaceId: SEED_IDS.SPACE_PERSONAL },
  )
}

// `openPage` goes through Pages, which registers nothing to search, so only a direct move
// shows the view being left taking the new one's registration with it.
test.describe('In-page find after a direct move between views @pages @journal @search', () => {
  test('finds in a page opened from the journal', async ({ page }) => {
    await waitForBoot(page)
    await page.keyboard.press('Control+k')
    const palette = page.getByTestId('command-palette-input')
    await expect(palette).toBeFocused()
    await palette.fill('Getting Started')
    await page.getByRole('option', { name: 'Getting Started' }).first().click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Getting Started')

    await openFind(page)
    await page.getByTestId('in-page-find-input').fill('block')
    await expect(page.getByTestId('in-page-find-counter')).toHaveText('1 of 3')
  })

  test('finds in the journal opened from a page', async ({ page }) => {
    await waitForBoot(page)
    await page.getByRole('button', { name: 'Next day' }).click()
    await page.getByRole('button', { name: 'Add your first block' }).click()
    await expect(page.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
    await page.keyboard.type('water the ferns')
    await page.keyboard.press('Escape')
    await openPage(page, 'Getting Started')

    await navigateToView(page, 'Journal')
    await expect(page.getByTestId('block-static').first()).toHaveText('water the ferns')
    await openFind(page)
    await page.getByTestId('in-page-find-input').fill('ferns')
    await expect(page.getByTestId('in-page-find-counter')).toHaveText('1 of 1')
  })
})

test.describe('In-page find on a long page @pages @search', () => {
  let pageId = ''
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    pageId = await seedLongPage(page)
    await openPage(page, LONG_PAGE)
  })

  test('counts every row and reaches the last one', async ({ page }) => {
    await openFind(page)
    const input = page.getByTestId('in-page-find-input')
    const counter = page.getByTestId('in-page-find-counter')

    await input.fill('needle')
    await expect(counter).toHaveText('1 of 40')

    // Previous from the first match wraps to the last row's match.
    await input.press('Shift+Enter')
    await expect(counter).toHaveText('40 of 40')
    const lastRow = page.locator('li[data-block-id]').filter({ hasText: 'zebraquartz' })
    await expect(lastRow).toBeInViewport()
    await expect.poll(() => highlightSize(page, 'find-match-current')).toBe(1)

    // A phrase only the last row holds.
    await input.fill('zebraquartz')
    await expect(counter).toHaveText('1 of 1')
    await expect(lastRow).toBeInViewport()
    await expect.poll(() => currentMatchText(page)).toBe('zebraquartz')
  })

  test('matches across a mark boundary and never matches chrome', async ({ page }) => {
    await openFind(page)
    const input = page.getByTestId('in-page-find-input')
    const counter = page.getByTestId('in-page-find-counter')

    // The "Add block" button below the tree is chrome.
    await input.fill('Add block')
    await expect(counter).toHaveText('0 of 0')

    await input.fill('boldtail')
    await expect(counter).toHaveText('1 of 1')
    await expect.poll(() => currentMatchText(page)).toBe('boldtail')
  })

  test('counts a match under a collapsed block and expands it on navigate', async ({ page }) => {
    const parentRow = page.locator('li[data-block-id]').filter({ hasText: /^row 2$/ })
    const chevron = parentRow.getByTestId('collapse-toggle')
    await parentRow.hover()
    await chevron.click()
    await expect(chevron).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByText('hiddenchild')).toHaveCount(0)

    await openFind(page)
    await page.getByTestId('in-page-find-input').fill('hiddenchild')
    await expect(page.getByTestId('in-page-find-counter')).toHaveText('1 of 1')
    await expect(page.getByText('hiddenchild')).toBeInViewport()
    await expect.poll(() => currentMatchText(page)).toBe('hiddenchild')
  })

  test('the count follows a block edit while the bar is open', async ({ page }) => {
    await openFind(page)
    const counter = page.getByTestId('in-page-find-counter')
    await page.getByTestId('in-page-find-input').fill('zebraquartz')
    await expect(counter).toHaveText('1 of 1')

    // A peer's edit, so the bar keeps focus and nothing but the page store changes.
    const lastRow = page.locator('li[data-block-id]').filter({ hasText: 'zebraquartz' })
    const blockId = await lastRow.getAttribute('data-block-id')
    await ipc(page, 'edit_block', { blockId, toText: 'zebraquartz and zebraquartz' })
    await emitMockEvent(page, 'sync:complete', {
      type: 'complete',
      remote_device_id: 'device-b',
      ops_received: 1,
      ops_sent: 0,
      changed_blocks: 1,
      changed_page_ids: [pageId],
    })
    await expect(counter).toHaveText('1 of 2')
  })
})

const row = (page: import('@playwright/test').Page, text: string) =>
  page.locator('li[data-block-id]').filter({ hasText: new RegExp(`^${text}$`) })

/** Put row `n` of the long page at the top of what is visible. */
async function scrollToRow(page: import('@playwright/test').Page, n: number) {
  // By its place: a row that was never near the viewport is an empty placeholder.
  // One more than `n`, for the child of row 2.
  const place = page.locator('li[data-block-id]').nth(n + 1)
  await expect(async () => {
    await place.evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }))
    await expect(place).toHaveText(new RegExp(`^row ${n}\\b`), { timeout: 500 })
    await expect(place).toBeInViewport({ timeout: 500 })
  }).toPass()
}

test.describe('In-page find starts and ends where you are @pages @editor @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await seedLongPage(page)
    await openPage(page, LONG_PAGE)
  })

  test('starts at the first match in view, and goes back there when the words go', async ({
    page,
  }) => {
    await scrollToRow(page, 91)
    await openFind(page)
    const input = page.getByTestId('in-page-find-input')
    const counter = page.getByTestId('in-page-find-counter')
    // Letter by letter: each one starts from the same place, not from the last match.
    await input.pressSequentially('needle')
    await expect(counter).toHaveText('19 of 40')
    await expect(row(page, 'row 94 needle')).toBeInViewport()

    await input.fill('zebraquartz')
    await expect(row(page, 'row 199 needle zebraquartz')).toBeInViewport()
    await input.fill('zebraquartzes')
    await expect(counter).toHaveText('0 of 0')
    await expect(row(page, 'row 91')).toBeInViewport()
    await input.fill('needle zebra')
    await expect(row(page, 'row 199 needle zebraquartz')).toBeInViewport()
    await input.fill('')
    await expect(row(page, 'row 91')).toBeInViewport()
  })

  test('starts at the caret, and goes on from a match stepped to', async ({ page }) => {
    await focusBlock(page, 6)
    await openFind(page)
    const input = page.getByTestId('in-page-find-input')
    const counter = page.getByTestId('in-page-find-counter')
    await input.fill('need')
    await expect(counter).toHaveText('2 of 40')
    await input.press('Enter')
    await expect(counter).toHaveText('3 of 40')
    await input.fill('needle')
    await expect(counter).toHaveText('3 of 40')
  })

  test('a caret scrolled out of view does not take find back to it', async ({ page }) => {
    await focusBlock(page, 0)
    await scrollToRow(page, 91)
    await openFind(page)
    await page.getByTestId('in-page-find-input').fill('needle')
    await expect(page.getByTestId('in-page-find-counter')).toHaveText('19 of 40')
  })

  for (const close of ['Escape', '×'] as const) {
    test(`${close} leaves the match selected in its block`, async ({ page }) => {
      await focusBlock(page, 0)
      await openFind(page)
      const input = page.getByTestId('in-page-find-input')
      await input.fill('needle')
      await input.press('Enter')
      await expect(page.getByTestId('in-page-find-counter')).toHaveText('2 of 40')
      if (close === 'Escape') await input.press('Escape')
      else await page.getByTestId('in-page-find-close').click()
      await expect(page.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
      await page.keyboard.type('thread')
      await expect(row(page, 'row 9 thread')).toBeVisible()
    })
  }

  test('Escape without a match goes back to the caret', async ({ page }) => {
    await focusBlock(page, 6)
    await page.keyboard.press('Home')
    await openFind(page)
    await page.getByTestId('in-page-find-input').fill('nowhere')
    await page.getByTestId('in-page-find-input').press('Escape')
    await expect(page.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
    await page.keyboard.type('old ')
    await expect(row(page, 'old row 5')).toBeVisible()
  })

  test('Escape in Page mode leaves the match selected and the page where it is', async ({
    page,
  }) => {
    await page
      .getByRole('radiogroup', { name: 'Editing mode' })
      .getByRole('radio', { name: 'Page', exact: true })
      .click()
    const editor = page.getByTestId('page-mode-editor')
    await editor.getByText('row 3', { exact: true }).click()
    await openFind(page)
    const input = page.getByTestId('in-page-find-input')
    await input.fill('zebraquartz')
    const last = editor.locator('[data-page-block]').last()
    await expect(last).toBeInViewport()
    await input.press('Escape')
    await expect(editor).toBeFocused()
    await page.keyboard.type('thread')
    await expect(last).toHaveText('row 199 needle thread')
    await expect(last).toBeInViewport()
  })
})

test.describe('The current match and the find bar @pages @search', () => {
  /** A page whose first line and whose one block higher than the view hold the word. */
  const LONG = [
    'lantern first',
    `lantern start ${'the tide turns '.repeat(400)} lantern end`,
    'last',
  ]
  async function seedHarbourLog(page: import('@playwright/test').Page, lines: readonly string[]) {
    const pageId = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: 'Harbour log',
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    for (const content of lines) {
      await ipc(page, 'create_block', {
        blockType: 'content',
        content,
        parentId: pageId,
        index: null,
        scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      })
    }
  }

  for (const [name, device] of [
    ['a phone', { viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true }],
    ['a narrow window', { viewport: { width: 768, height: 800 } }],
    ['a wide window', { viewport: { width: 1280, height: 800 } }],
  ] as const) {
    test.describe(name, () => {
      test.use(device)

      test('shows each match clear of the bar', async ({ page }) => {
        await waitForBoot(page)
        await seedHarbourLog(page, LONG)
        await ('isMobile' in device ? openPageMobile : openPage)(page, 'Harbour log')
        const first = page.getByTestId('sortable-block').first()
        const before = await first.evaluate((el) => el.getBoundingClientRect().top)
        await openFind(page)
        const input = page.getByTestId('in-page-find-input')
        await input.fill('lantern')
        for (const n of [1, 2, 3]) {
          await expect(page.getByTestId('in-page-find-counter')).toHaveText(`${n} of 3`)
          await expect.poll(() => inSight(page), { message: `match ${n}` }).toBe(true)
          await input.press('Enter')
        }
        await expect(page.getByTestId('in-page-find-counter')).toHaveText('1 of 3')
        await expect.poll(() => inSight(page)).toBe(true)
        await page.getByTestId('in-page-find-close').click()
        // The page has its own top again, with nothing added over its first line.
        const top = () =>
          first.evaluate((el) => {
            document.getElementById('main-content')?.scrollTo({ top: 0, behavior: 'instant' })
            return el.getBoundingClientRect().top
          })
        await expect.poll(top).toBeCloseTo(before, 0)
      })

      test('shows a match in a table at the top clear of the bar, from further down', async ({
        page,
      }) => {
        await waitForBoot(page)
        const table = '| lantern | oil |\n| --- | --- |\n| wick | brass |'
        const lines = Array.from({ length: 12 }, (_, i) => `line ${i}`)
        await seedHarbourLog(page, [table, ...lines, 'lantern last'])
        await ('isMobile' in device ? openPageMobile : openPage)(page, 'Harbour log')
        await openFind(page)
        const input = page.getByTestId('in-page-find-input')
        await input.fill('lantern last')
        await expect(page.getByTestId('in-page-find-counter')).toHaveText('1 of 1')
        await expect.poll(() => inSight(page)).toBe(true)
        await input.fill('lantern')
        await expect(page.getByTestId('in-page-find-counter')).toHaveText('1 of 2')
        await expect.poll(() => inSight(page)).toBe(true)
      })
    })
  }
})
