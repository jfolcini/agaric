/** The component gallery (`src/gallery/`): one shot per board, or per sheet of boards. */

import { expect, type Page } from '@playwright/test'

import { BOARD_NAMES } from '@/gallery/board-names'

import type { Scene } from './app'

/** The boards with colours of their own, in one sheet: the other themes and more contrast get no more. */
const SHEET = ['buttons', 'fields', 'choices', 'surfaces', 'badges', 'tasks', 'alerts', 'callouts']

async function openBoards(page: Page, boards: readonly string[]): Promise<void> {
  await page.goto(`/?boards=${boards.join(',')}#gallery`)
  await expect(page.getByTestId('gallery')).toBeVisible()
  await forceStates(page)
}

/** Force the pseudo-classes a `data-force` names on its element, a `data-force-button` on its button. */
async function forceStates(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  const { root } = await cdp.send('DOM.getDocument')
  for (const [attribute, target] of [
    ['data-force', ''],
    ['data-force-button', ' > button'],
  ] as const) {
    const states = await page
      .locator(`[${attribute}]`)
      .evaluateAll((els, name) => els.map((el) => el.getAttribute(name) ?? ''), attribute)
    for (const state of new Set(states)) {
      const { nodeIds } = await cdp.send('DOM.querySelectorAll', {
        nodeId: root.nodeId,
        selector: `[${attribute}="${state}"]${target}`,
      })
      for (const nodeId of nodeIds) {
        await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: state.split(' ') })
      }
    }
  }
}

export async function gallery({ page, shot }: Scene): Promise<void> {
  // One load for all: each shot crops to its board.
  let opened: Promise<void> | undefined
  for (const board of BOARD_NAMES) {
    // The `content` scene has a note's text in these sets.
    if (board === 'callouts') continue
    await shot(board, () => (opened ??= openBoards(page, BOARD_NAMES)), {
      crop: page.getByRole('region', { name: board, exact: true }),
      cropPhone: true,
    })
  }
}

export async function gallerySheet({ page, shot }: Scene): Promise<void> {
  await shot('sheet', () => openBoards(page, SHEET))
}
