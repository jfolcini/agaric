/**
 * A task ticked by hand fills its box and draws its check mark (#7606), in a
 * note and in a list row; one that is already done when it is shown, or that
 * Undo and Redo change, has nothing moving. The animations are held at their
 * first frame, so nothing here depends on catching a tenth of a second.
 */

import type { Locator, Page } from '@playwright/test'

import { blockRow } from './domain'
import { expect, openPage, seedSearchBlocks, test, waitForBoot } from './helpers'

const TASK = 'Repot the basil'

const holdTick = (page: Page) =>
  page.addStyleTag({
    content: '.task-marker, .task-marker * { animation-play-state: paused !important; }',
  })

/** What runs in the checkbox: each animation's length in ms. */
const moving = (marker: Locator) =>
  marker.evaluate((el) =>
    Object.fromEntries(
      el
        .getAnimations({ subtree: true })
        .filter((animation) => animation instanceof CSSAnimation)
        .map((animation) => [
          (animation as CSSAnimation).animationName,
          animation.effect?.getComputedTiming().duration,
        ]),
    ),
  )

const endAll = (marker: Locator) =>
  marker.evaluate((el) => {
    for (const animation of el.getAnimations({ subtree: true })) animation.finish()
  })

async function openTask(page: Page): Promise<Locator> {
  await waitForBoot(page)
  const [id] = await seedSearchBlocks(page, [{ content: TASK, todo: 'TODO', due: 0 }])
  await openPage(page, 'Projects')
  return blockRow(page, id as string).getByTestId('task-marker')
}

test.describe('A tick is drawn @editor', () => {
  test('by a click, once, and not by Undo and Redo', async ({ page }) => {
    const marker = await openTask(page)
    const done = marker.getByTestId('task-checkbox-done')
    await holdTick(page)

    await marker.click()
    await expect(done).toBeVisible()
    expect(await moving(marker)).toEqual({ 'task-fill': 100, 'icon-draw': 150 })
    await endAll(marker)
    await expect(marker).not.toHaveClass(/task-ticked/)
    expect(await moving(marker)).toEqual({})

    await page.keyboard.press('Control+z')
    await expect(marker.getByTestId('task-checkbox-todo')).toBeVisible()
    await page.keyboard.press('Control+Shift+z')
    await expect(done).toBeVisible()
    expect(await moving(marker)).toEqual({})
  })

  test('not on a page that opens with a task done', async ({ page }) => {
    const marker = await openTask(page)
    await marker.click()
    await expect(marker.getByTestId('task-checkbox-done')).toBeVisible()
    await openPage(page, 'Getting Started')
    await holdTick(page)
    await page.getByTestId('quick-access-bar').getByRole('button', { name: 'Projects' }).click()

    await expect(marker.getByTestId('task-checkbox-done')).toBeVisible()
    expect(await moving(marker)).toEqual({})
  })

  test('at once with Animations off', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('agaric-motion', 'off'))
    const marker = await openTask(page)

    await marker.click()
    await expect(marker.getByTestId('task-checkbox-done')).toBeVisible()
    await expect(marker).not.toHaveClass(/task-ticked/)
    expect(await moving(marker)).toEqual({})
  })
})
