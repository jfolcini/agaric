/**
 * `vitest-axe`'s `axe` is replaced in `src/test-setup.ts` by one with the
 * `aria-hidden-focus` rule off, so every import of it ignores the focus-guard
 * sentinels Radix overlays render.
 */

import { expect, it, onTestFinished } from 'vitest'
import { axe } from 'vitest-axe'

function focusGuardSentinel(): HTMLElement {
  const container = document.createElement('div')
  container.innerHTML = '<span data-radix-focus-guard tabindex="0" aria-hidden="true"></span>'
  document.body.append(container)
  onTestFinished(() => container.remove())
  return container
}

it('ignores a Radix focus-guard sentinel when imported straight from vitest-axe', async () => {
  expect(await axe(focusGuardSentinel())).toHaveNoViolations()
})

it('still reports aria-hidden-focus when a test turns the rule back on', async () => {
  const results = await axe(focusGuardSentinel(), {
    rules: { 'aria-hidden-focus': { enabled: true } },
  })
  expect(results.violations.map((v) => v.id)).toEqual(['aria-hidden-focus'])
})
