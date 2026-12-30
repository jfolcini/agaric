import { expect, navigateToView, scrollerOf, test, waitForBoot } from './helpers'

/**
 * `AgendaResults` virtualizes its list with `@tanstack/react-virtual`.
 * The unit test (`AgendaResults.test.tsx`) mocks the virtualizer entirely
 * because jsdom has no scroll geometry, so *which* rows render at a given
 * offset — and that rows recycle on scroll — is only observable in a real
 * browser. These specs cover that gap.
 *
 * The agenda's default filter is `todo_state IN (TODO, DOING)`, so the seeded
 * items (`__addMockAgendaItems` creates TODO blocks with staggered due dates)
 * all show up. We seed far more items than fit the viewport so the rendered
 * DOM window must be a small slice of the total.
 */

const SEEDED = 60

async function openAgendaWithItems(page: import('@playwright/test').Page) {
  await waitForBoot(page)
  await page.evaluate((n) => {
    ;(window as unknown as { __addMockAgendaItems: (c: number) => string[] }).__addMockAgendaItems(
      n,
    )
  }, SEEDED)
  await page.getByRole('tab', { name: 'Agenda view' }).click()
  await expect(page.locator('[data-testid="agenda-view"]')).toBeVisible()
  // Wait until the virtualizer has rendered the first window of rows.
  await expect(page.locator('[data-testid="agenda-results-item"]').first()).toBeVisible()
}

/** The `data-index` values currently mounted for agenda item rows. */
async function renderedItemIndices(page: import('@playwright/test').Page): Promise<number[]> {
  return page.$$eval('[data-testid="agenda-results-item"]', (els) =>
    els.map((el) => Number(el.getAttribute('data-index'))).filter((n) => Number.isFinite(n)),
  )
}

test.describe('Agenda list virtualization (#548) @journal', () => {
  test('renders only a windowed slice of a long list, not every item', async ({ page }) => {
    await openAgendaWithItems(page)

    // The spacer <ul> is sized for ALL rows, so its height dwarfs the viewport.
    const list = page.locator('.agenda-results-list')
    const listHeight = await list.evaluate((el) => (el as HTMLElement).offsetHeight)
    // The page scrolls it: a box inside the page would trap the wheel.
    expect(await scrollerOf(list)).toBe('main-content')
    const viewportHeight = await page
      .locator('#main-content')
      .evaluate((el) => (el as HTMLElement).clientHeight)
    expect(listHeight).toBeGreaterThan(viewportHeight)

    // Only a window (viewport + overscan) of the 60 items is in the DOM.
    const rendered = await page.locator('[data-testid="agenda-results-item"]').count()
    expect(rendered).toBeGreaterThan(0)
    expect(rendered).toBeLessThan(SEEDED)
  })

  test('recycles rows as the list scrolls: offscreen items unmount, new ones mount', async ({
    page,
  }) => {
    await openAgendaWithItems(page)

    const before = await renderedItemIndices(page)
    const minBefore = Math.min(...before)
    const maxBefore = Math.max(...before)
    // `data-index` spans both group-header and item rows, so the first item's
    // index is whatever the agenda's grouping puts ahead of it — assert on the
    // shift, not an absolute starting index.

    // Scroll the page to the bottom.
    const viewport = page.locator('#main-content')
    await viewport.evaluate((el) => {
      ;(el as HTMLElement).scrollTop = (el as HTMLElement).scrollHeight
    })

    // After scrolling, a higher index than anything visible before must now be
    // mounted (new rows appeared)...
    await expect
      .poll(async () => Math.max(...(await renderedItemIndices(page))))
      .toBeGreaterThan(maxBefore)

    // ...and the rows that were at the top must have unmounted (rows recycled,
    // not merely appended).
    const after = await renderedItemIndices(page)
    expect(Math.min(...after)).toBeGreaterThan(minBefore)
    expect(after).not.toContain(minBefore)
  })

  test('Home shows the first task and the heading over it (#8049)', async ({ page }) => {
    await openAgendaWithItems(page)
    const heading = page.getByTestId('agenda-group-header').first()
    const name = (await heading.textContent()) ?? ''
    const rows = page.getByTestId('agenda-results-item')
    await rows.first().focus()
    await page.keyboard.press('End')
    await expect(page.getByRole('heading', { name })).not.toBeInViewport()

    await page.keyboard.press('Home')

    await expect(page.locator('[data-row-index="0"]')).toBeFocused()
    await expect(page.getByRole('heading', { name })).toBeInViewport({ ratio: 1 })
  })

  test('comes back where it was scrolled to, not at its top', async ({ page }) => {
    await openAgendaWithItems(page)
    const rows = page.getByTestId('agenda-results-item')
    await page.locator('#main-content').evaluate((el) => {
      el.scrollTop = 600
    })
    const inMiddle = () =>
      rows.evaluateAll(
        (all) =>
          all.find((row) => row.getBoundingClientRect().bottom > window.innerHeight / 2)
            ?.textContent,
      )
    await expect(rows.first()).not.toHaveAttribute('data-row-index', '0')
    // A row names its page once that is read.
    await expect(rows.filter({ hasText: 'Untitled' })).toHaveCount(0)
    const text = await inMiddle()

    await navigateToView(page, 'Pages')
    await navigateToView(page, 'Journal')
    // The day opens first, at its own top, and is as long once its tasks have loaded.
    const main = page.locator('#main-content')
    await expect.poll(() => main.evaluate((el) => el.scrollHeight)).toBeGreaterThan(2000)
    expect(await main.evaluate((el) => el.scrollTop)).toBe(0)
    await page.getByRole('tab', { name: 'Agenda view' }).click()

    await expect(rows.filter({ hasText: text ?? '' })).toBeInViewport()
  })

  test('a day picked from a row’s menu far down leaves the list where it is', async ({ page }) => {
    await openAgendaWithItems(page)
    const main = page.locator('#main-content')
    const scrolled = (): Promise<number> => main.evaluate((el) => el.scrollTop)
    await main.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    const rows = page.getByTestId('agenda-results-item')
    await expect(rows.first()).not.toHaveAttribute('data-row-index', '0')
    const row = rows.last()
    const name = (await row.locator('.agenda-results-text').textContent()) ?? ''
    await row.click({ button: 'right' })
    const before = await scrolled()
    expect(before).toBeGreaterThan(2000)

    await page.getByRole('menuitem', { name: /^Tomorrow/ }).click()

    await expect(rows.filter({ hasText: name })).not.toBeInViewport()
    // The row it left is gone, which can take its own height off the end of the page.
    await expect.poll(scrolled).toBeGreaterThan(before - 100)
    await main.hover()
    await page.mouse.wheel(0, -5000)
    await expect(rows.filter({ hasText: name })).toBeInViewport()
  })
})
