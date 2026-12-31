import { devices, type Page } from '@playwright/test'

import { emitMockEvent, expect, focusBlockById, pasteText, test, waitForBoot } from './helpers'
import { openPageByTitle, seedPage } from './page-mode'

/** On touch the message that says how many blocks were pasted covers neither the toolbar nor the cursor. */

const LINES = Array.from({ length: 30 }, (_, i) => `line ${i}`)

/**
 * What the message lies on where it comes to rest. That is read from its toaster: it slides in,
 * and the `finished` of a slide cut short rejects.
 */
const covered = (page: Page) =>
  page.evaluate(() => {
    const message = document.querySelector('[data-sonner-toast]') as HTMLElement
    const bottom = (message.parentElement as Element).getBoundingClientRect().bottom
    const { left, right } = message.getBoundingClientRect()
    const over = { top: bottom - message.offsetHeight, bottom, left, right }
    const lies = (on: DOMRect | undefined) =>
      on === undefined ||
      (on.bottom > over.top &&
        on.top < over.bottom &&
        on.right >= over.left &&
        on.left < over.right)
    return {
      toolbar: lies(
        document.querySelector('.formatting-toolbar[data-pinned]')?.getBoundingClientRect(),
      ),
      cursor: lies(getSelection()?.getRangeAt(0).getBoundingClientRect()),
    }
  })

for (const [name, device] of [
  ['phone', devices['Pixel 7']],
  ['tablet', devices['Galaxy Tab S4 landscape']],
] as const) {
  const { viewport, hasTouch, isMobile, deviceScaleFactor, userAgent } = device

  test.describe(`After a paste on a ${name} @editor @mobile`, () => {
    test.use({ viewport, hasTouch, isMobile, deviceScaleFactor, userAgent })

    test('the message leaves the toolbar and the cursor free', async ({ page }) => {
      await waitForBoot(page)
      const { ids } = await seedPage(page, 'Pasted on touch', [[0, '']])
      await openPageByTitle(page, 'Pasted on touch')
      await focusBlockById(page, ids[0] as string)
      await pasteText(page.locator('[data-testid="block-editor"] .ProseMirror'), LINES.join('\n\n'))

      await expect(page.locator('[data-sonner-toast]')).toContainText('Pasted 30 blocks')
      await expect.poll(() => covered(page)).toEqual({ toolbar: false, cursor: false })
    })
  })
}

/** In French its two buttons take two rows on a narrow phone, and it is that much taller. */
test.describe('After a paste on a 320 px phone in French @editor @mobile', () => {
  const { hasTouch, isMobile, deviceScaleFactor, userAgent } = devices['Pixel 7']
  const viewport = { width: 320, height: 700 }
  test.use({ viewport, hasTouch, isMobile, deviceScaleFactor, userAgent })

  test('the page scrolls its last line clear of the message', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('agaric-language', 'fr'))
    await waitForBoot(page)
    const { pageId, ids } = await seedPage(page, 'Pasted on touch', [[0, '']])
    await emitMockEvent(page, 'deeplink:navigate-to-page', { id: pageId })
    await focusBlockById(page, ids[0] as string)
    await pasteText(page.locator('[data-testid="block-editor"] .ProseMirror'), LINES.join('\n\n'))

    const message = page.locator('[data-sonner-toast]')
    await expect(message).toContainText('30 blocs collés')
    // The end of the page, past where the cursor alone is clear.
    const lineUnderMessage = () =>
      message.evaluate((el: HTMLElement) => {
        const line = [...document.querySelectorAll('li[data-block-id]')].at(-1) as Element
        const scroller = line.closest('[data-slot="scroll-area-viewport"]') as Element
        scroller.scrollTop = scroller.scrollHeight
        const rests = (el.parentElement as Element).getBoundingClientRect().bottom
        return Math.ceil(line.getBoundingClientRect().bottom - (rests - el.offsetHeight))
      })
    await expect.poll(lineUnderMessage).toBeLessThanOrEqual(0)
  })
})
