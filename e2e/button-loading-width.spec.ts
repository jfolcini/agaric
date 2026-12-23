/**
 * A button that is busy keeps its width: the spinner takes the icon's place at
 * the icon's own size, or lies over the label. The gallery draws each button
 * at rest and, right after it, busy.
 */

import { expect, test } from './helpers'

test('a busy button is as wide as it is at rest @settings @editor', async ({ page }) => {
  await page.goto('/?boards=buttons#gallery')
  const busy = page.locator('[data-slot="button"][aria-busy="true"]')
  await expect(busy).toHaveText(['New page', 'New page', 'New page', 'Save'])
  const widths = await busy.evaluateAll((buttons) =>
    buttons.map((button) => {
      const rest = button.previousElementSibling
      return {
        rest: rest?.getAttribute('aria-busy') === 'true' ? 0 : rest?.getBoundingClientRect().width,
        busy: button.getBoundingClientRect().width,
      }
    }),
  )
  for (const width of widths) {
    expect(width.busy).toBeGreaterThan(0)
    expect(width.busy).toBeCloseTo(width.rest ?? 0, 1)
  }
})
