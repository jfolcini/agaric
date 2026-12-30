import { devices, type Page } from '@playwright/test'

import { expect, focusBlockById, pasteText, test, waitForBoot } from './helpers'
import { openPageByTitle, seedPage } from './page-mode'

/** On touch the message that says how many blocks were pasted covers neither the toolbar nor the cursor. */

const LINES = Array.from({ length: 30 }, (_, i) => `line ${i}`)

/** What the message lies on, once it has come to rest. */
const covered = (page: Page) =>
  page.evaluate(async () => {
    const message = document.querySelector('[data-sonner-toast]') as Element
    await Promise.all(message.getAnimations().map((a) => a.finished))
    const over = message.getBoundingClientRect()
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
