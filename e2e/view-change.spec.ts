/**
 * A change of view (#7606): the new view is on screen from its first frame and
 * fades in, with no blank one, and the grey placeholders show only when its
 * content takes a while.
 */

import type { Locator, Page } from '@playwright/test'

import { expect, openPage, test, waitForBoot } from './helpers'

const setLatency = (page: Page, ms: number) =>
  page.evaluate(
    (latency) =>
      (window as unknown as { __setMockLatency: (ms: number) => void }).__setMockLatency(latency),
    ms,
  )

interface Frame {
  opacity: number
  placeholder: 'none' | 'hidden' | 'shown'
}

/**
 * Presses `control`, and reads the pane in every frame of the half second after, and on
 * until the fade has ended or, with `untilPlaceholder`, a placeholder shows. Without
 * that the test runs out of time: a slow machine spends the half second on the first frame.
 */
const framesAfter = (control: Locator, { untilPlaceholder = false } = {}) =>
  control.evaluate(
    (button, waits) =>
      new Promise<Frame[]>((resolve) => {
        const frames: Frame[] = []
        const pane = document.querySelector('[data-testid="view-transition-wrapper"]')
        const start = performance.now()
        const read = () => {
          const block = pane?.querySelector('[data-slot="skeleton"]')
          frames.push({
            opacity: Number(pane && getComputedStyle(pane).opacity),
            placeholder: !block
              ? 'none'
              : getComputedStyle(block).visibility === 'hidden'
                ? 'hidden'
                : 'shown',
          })
          const last = frames.at(-1)
          const seen = waits ? last?.placeholder === 'shown' : last?.opacity === 1
          if (!seen || performance.now() - start < 500) requestAnimationFrame(read)
          else resolve(frames)
        }
        ;(button as HTMLElement).click()
        requestAnimationFrame(read)
      }),
    untilPlaceholder,
  )

const nav = (page: Page, name: string) =>
  page.locator('[data-slot="sidebar"]').getByRole('button', { name, exact: true })

test.describe('Changing the view @pages @journal', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a view, a page and the way back are on screen from the first frame', async ({ page }) => {
    await openPage(page, 'Getting Started')
    for (const [name, control] of [
      ['Pages', nav(page, 'Pages')],
      ['back to the page', page.getByRole('button', { name: 'Back' })],
      ['Tags', nav(page, 'Tags')],
      ['Trash', nav(page, 'Trash')],
      ['Journal', nav(page, 'Journal')],
    ] as const) {
      const frames = await framesAfter(control)
      const opacities = frames.map((frame) => frame.opacity)
      expect(Math.min(...opacities), `${name}: the faintest frame`).toBeGreaterThanOrEqual(0.3)
      expect(opacities[0], `${name}: the fade has started`).toBeLessThan(1)
      // It may show later, on a slow machine: that is what it is for.
      const placeholder = frames.find((frame) => frame.placeholder !== 'none')?.placeholder
      expect(placeholder, `${name}: a placeholder's first frame`).not.toBe('shown')
    }
  })

  test('a placeholder shows only once the content is late', async ({ page }) => {
    await setLatency(page, 3000)
    // Ends with the frame that shows it; without one, the test runs out of time.
    const frames = await framesAfter(nav(page, 'Pages'), { untilPlaceholder: true })
    expect(frames.find((frame) => frame.placeholder !== 'none')?.placeholder).toBe('hidden')
  })

  test('with Animations off the view is there at once', async ({ page }) => {
    await page.evaluate(() => localStorage.setItem('agaric-motion', 'off'))
    await page.reload()
    await waitForBoot(page)
    const frames = await framesAfter(nav(page, 'Trash'))
    expect(frames.every((frame) => frame.opacity === 1)).toBe(true)
  })
})

/** Presses `control`, and says whether `wanted` is there in the first frame after it. */
const inFirstFrame = (control: Locator, wanted: string) =>
  control.evaluate(
    (button, selector) =>
      new Promise<boolean>((resolve) => {
        ;(button as HTMLElement).click()
        requestAnimationFrame(() => resolve(document.querySelector(selector) !== null))
      }),
    wanted,
  )

// React shows a part that is still loading 300 ms late, however fast it arrives.
test('the first Agenda and the first calendar after a start are there at once @journal', async ({
  page,
}) => {
  // Once idle, the app loads ahead what a first use would wait for.
  const loaded: string[] = []
  page.on('response', (response) => loaded.push(response.url()))
  await waitForBoot(page)
  for (const part of ['JournalCalendarDropdown', 'AgendaFilterBuilder'])
    await expect.poll(() => loaded.some((url) => url.includes(part)), part).toBe(true)
  await page.evaluate(() => new Promise<void>((done) => requestIdleCallback(() => done())))
  const calendar = page.getByRole('button', { name: /Open calendar picker/ })
  expect(await inFirstFrame(calendar, '[data-testid="calendar-legend"]')).toBe(true)
  await page.keyboard.press('Escape')
  expect(await inFirstFrame(nav(page, 'Agenda'), '[data-testid="agenda-view"]')).toBe(true)
})
