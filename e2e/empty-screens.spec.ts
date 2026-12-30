/**
 * The drawings on empty screens in every look but Plain (#7594): each stands over the
 * words the screen has anyway, in the colours of the theme that is on. A search with no
 * match has none, and Plain keeps the icon.
 */

import type { Page } from '@playwright/test'

import { expect, navigateToView, test, waitForBoot } from './helpers'

const drawing = (page: Page) => page.locator('[data-empty-picture] svg')

/** A space with no tasks, nothing deleted, and no page but today's. */
async function openEmptySpace(page: Page, look: 'plain' | 'spore') {
  await page.addInitScript((picked) => localStorage.setItem('agaric:look', picked), look)
  await waitForBoot(page)
  await page.getByLabel('Switch space', { exact: true }).click()
  await page.getByRole('option', { name: 'Work' }).click()
}

const SCREENS = [
  { view: 'Trash', words: /^Nothing in trash/ },
  { view: 'Pages', words: 'No pages outside the journal yet.' },
  { view: 'Agenda', words: /^No open tasks/ },
]

test.describe('empty screens @settings @pages @journal', () => {
  test('have a drawing in Spore print, in the ink and paper of the theme', async ({ page }) => {
    await openEmptySpace(page, 'spore')
    for (const { view, words } of SCREENS) {
      await navigateToView(page, view)
      await expect(page.getByText(words), view).toBeVisible()
      await expect(drawing(page), view).toHaveCount(1)
      expect((await drawing(page).boundingBox())?.width, view).toBeCloseTo(176, 0)
    }
    await navigateToView(page, 'Pages')
    await page.getByPlaceholder('Search pages...').fill('zzqqxx')
    await expect(page.getByText('No matching pages')).toBeVisible()
    await expect(drawing(page)).toHaveCount(0)
    await page.getByPlaceholder('Search pages...').fill('')
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await expect
        .poll(() =>
          drawing(page).evaluate((svg) => {
            const root = getComputedStyle(document.documentElement)
            const probe = document.createElement('i')
            document.body.append(probe)
            const painted = (token: string) => {
              probe.style.color = root.getPropertyValue(token)
              return getComputedStyle(probe).color
            }
            const inks = [
              painted('--muted-foreground'),
              painted('--muted'),
              painted('--background'),
            ]
            probe.remove()
            const fills = new Set(
              [...svg.querySelectorAll('[fill]')].map((el) => getComputedStyle(el).fill),
            )
            return [
              getComputedStyle(svg).stroke === inks[0],
              fills.has(inks[1] ?? ''),
              fills.has(inks[2] ?? ''),
            ]
          }),
        )
        .toEqual([true, true, true])
    }
  })

  test('have their icon in Plain', async ({ page }) => {
    await openEmptySpace(page, 'plain')
    for (const { view, words } of SCREENS) {
      await navigateToView(page, view)
      await expect(page.getByText(words), view).toBeVisible()
      await expect(drawing(page), view).toHaveCount(0)
    }
  })
})
