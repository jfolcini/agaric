// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { answerHeld, expect, holdAnswer, ipc, navigateToView, test, waitForBoot } from './helpers'

/** The editor takes the focus a frame after it shows, and a key sent before that goes nowhere. */
async function typeOnceFocused(page: Page, text: string): Promise<void> {
  await expect(page.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
  await page.keyboard.type(text)
}

/**
 * "Add block" on a day whose last block is already empty focuses that block
 * instead of minting a second one.
 *
 * A fresh day is seeded with one empty block (BlockTree's
 * `autoCreateFirstBlock`). Once the caret has left it, the blur cleanup keeps
 * it, because it is the day's only block; a second empty block from "Add
 * block" then stranded it above the one the user types into, and no later
 * focus change ever revisits it. Leaving the journal and coming back reads what
 * the backend kept.
 */
test('Add block focuses the empty seed block of a fresh day @editor @journal', async ({ page }) => {
  await waitForBoot(page)
  await navigateToView(page, 'Journal')
  await page.getByRole('button', { name: 'Next day' }).click()
  await page.getByRole('button', { name: 'Add your first block' }).click()

  const rows = page.locator('[data-testid="sortable-block"]')
  const editor = page.locator('[data-testid="block-editor"]')
  await expect(rows).toHaveCount(1)
  await expect(editor).toBeVisible()
  const seedId = await editor.getAttribute('data-block-id')
  expect(seedId).not.toBeNull()

  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)

  await page.getByRole('button', { name: 'Add block', exact: true }).click()
  await expect(editor).toHaveAttribute('data-block-id', seedId as string)
  await expect(rows).toHaveCount(1)

  // What the backend kept: the typed text on the seed, and no empty block left over.
  await typeOnceFocused(page, 'typed into the seed')
  await page.keyboard.press('Escape')
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await expect(rows).toHaveCount(1)
  await expect(page.locator('[data-testid="block-static"]')).toHaveAttribute(
    'data-block-id',
    seedId as string,
  )
  await expect(page.locator('[data-testid="block-static"]')).toHaveText('typed into the seed')
})

test('what is typed on a day that a sync has just made goes on in its blank line @editor @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  await navigateToView(page, 'Journal')
  await page.getByRole('button', { name: 'Next day' }).click()
  await expect(page.getByRole('button', { name: 'Add your first block' })).toBeVisible()
  // Another device's page for the day, which the journal has not read yet.
  await holdAnswer(page, 'list_journal_pages_in_range')
  const day = await page.locator('section[id^="journal-"]').getAttribute('id')
  const parentId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: day?.replace('journal-', ''),
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  for (const content of ['from the other device', ''])
    await ipc(page, 'create_block', {
      blockType: 'content',
      content,
      parentId,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      blockId: null,
    })

  await page.keyboard.type('and from this one')
  await expect(page.getByRole('textbox', { name: 'Block editor' })).toHaveText('and from this one')
  await answerHeld(page)
  await page.keyboard.press('Escape')

  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await expect(page.locator('[data-testid="block-static"]')).toHaveText([
    'from the other device',
    'and from this one',
  ])
})

test('a click on the empty part below a day starts a line, or takes its empty last one @editor @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  await navigateToView(page, 'Journal')
  await page.getByRole('button', { name: 'Next day' }).click()
  await page.getByRole('button', { name: 'Add your first block' }).click()
  const rows = page.locator('[data-testid="sortable-block"]')
  const editor = page.locator('[data-testid="block-editor"]')
  await typeOnceFocused(page, 'first')
  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)

  const main = (await page.locator('#main-content').boundingBox()) as {
    x: number
    y: number
    width: number
    height: number
  }
  const clickBelow = () => page.mouse.click(main.x + main.width / 2, main.y + main.height - 40)
  await clickBelow()
  await expect(editor).toBeVisible()
  await expect(rows).toHaveCount(2)
  // The line it is on already is the one to write in.
  await clickBelow()
  await expect(rows).toHaveCount(2)
  await typeOnceFocused(page, 'second')
  await expect(editor).toHaveText('second')
  // Out of a line with text, to a new one.
  await clickBelow()
  await expect(rows).toHaveCount(3)
  await typeOnceFocused(page, 'third')
  await page.keyboard.press('Escape')

  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await expect(page.locator('[data-testid="block-static"]')).toHaveText([
    'first',
    'second',
    'third',
  ])
})

/** Two lines written one after the other below the first, before the backend answers for either. */
async function writesOnWhileCreatesAreOut(page: Page, press: 'click' | 'tap'): Promise<void> {
  await waitForBoot(page)
  await navigateToView(page, 'Journal')
  await page.getByRole('button', { name: 'Next day' }).click()
  await page.getByRole('button', { name: 'Add your first block' }).click()
  const rows = page.locator('[data-testid="sortable-block"]')
  const editor = page.locator('[data-testid="block-editor"]')
  await typeOnceFocused(page, 'first')
  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)

  await page.evaluate(() => {
    const w = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => Promise<unknown> }
      __answerCreates: () => void
    }
    const answered = new Promise<void>((resolve) => {
      w.__answerCreates = resolve
    })
    const { invoke } = w.__TAURI_INTERNALS__
    w.__TAURI_INTERNALS__.invoke = async (cmd, ...rest) => {
      const result = await invoke(cmd, ...rest)
      if (cmd === 'create_block') await answered
      return result
    }
  })

  const main = page.locator('#main-content')
  const box = (await main.boundingBox()) as { height: number }
  // In the margin, above the toolbar a touch screen has at the bottom.
  const pressBelow = () => main[press]({ position: { x: 60, y: box.height - 120 } })
  await pressBelow()
  await expect(rows).toHaveCount(2)
  await typeOnceFocused(page, 'second')
  await pressBelow()
  await expect(rows).toHaveCount(3)
  await expect(editor).toHaveText('')
  await typeOnceFocused(page, 'third')
  await page.evaluate(() =>
    (window as unknown as { __answerCreates: () => void }).__answerCreates(),
  )
  await page.keyboard.press('Escape')

  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await expect(page.locator('[data-testid="block-static"]')).toHaveText([
    'first',
    'second',
    'third',
  ])
}

test('a click below a line just written starts the next while the backend has not answered for it @editor @journal', async ({
  page,
}) => {
  await writesOnWhileCreatesAreOut(page, 'click')
})

test.describe('on touch @editor @journal @mobile', () => {
  test.use({ hasTouch: true })

  // The tap leaves the line's editor open, so its text is not in the store yet.
  test('a tap below a line just written starts the next too', async ({ page }) => {
    await writesOnWhileCreatesAreOut(page, 'tap')
  })
})
