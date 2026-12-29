// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  blurEditors,
  clearConsoleErrors,
  expect,
  focusBlockById,
  ipc,
  openPage,
  reopenPage,
  selectEditorRange,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

/**
 * E2E — a save sent while an earlier save of the block is unanswered keeps a peer's edit (#7625).
 *
 * The backend replays a save's change on the text the block holds, from the text the save
 * started from. Which text that is, a later save knows only once the earlier one has
 * answered: that save's text when it was stored, else the text before it.
 *
 * Real backend: the rebase and the stored text are its own.
 */

const PAGE = 'Getting Started'
const BLOCK = SEED_IDS.BLOCK_GS_2
const NEXT = SEED_IDS.BLOCK_GS_3

type Outcome = 'stored' | 'failed'

/**
 * Hold the answer of the first edit of `BLOCK` whose text ends in `!`, stored or failed,
 * until `answer`; `sent` resolves once the backend has dealt with it. `later` are the texts
 * of the block's edits stored since.
 */
async function holdFirstSave(page: Page, outcome: Outcome) {
  await page.evaluate(
    ({ id, fails }) => {
      type Invoke = (cmd: string, args?: unknown, options?: unknown) => Promise<unknown>
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: Invoke }
        __firstSave: { sent: boolean; later: string[]; answer: () => void }
      }
      const original = w.__TAURI_INTERNALS__.invoke
      let answer: () => void = () => undefined
      const answered = new Promise<void>((resolve) => {
        answer = resolve
      })
      w.__firstSave = { sent: false, later: [], answer }
      let first = true
      w.__TAURI_INTERNALS__.invoke = async (cmd, args, options) => {
        const { blockId, toText } = (args ?? {}) as { blockId?: string; toText?: string }
        if (!first || cmd !== 'edit_block' || blockId !== id || !toText?.endsWith('!')) {
          const response = await original(cmd, args, options)
          if (cmd === 'edit_block' && blockId === id && toText) w.__firstSave.later.push(toText)
          return response
        }
        first = false
        const stored = fails ? null : await original(cmd, args, options)
        w.__firstSave.sent = true
        await answered
        if (fails) throw new Error('disk I/O error')
        return stored
      }
    },
    { id: BLOCK, fails: outcome === 'failed' },
  )
  interface Held {
    __firstSave: { sent: boolean; later: string[]; answer: () => void }
  }
  return {
    sent: () =>
      expect
        .poll(() => page.evaluate(() => (window as unknown as Held).__firstSave.sent))
        .toBe(true),
    answer: () => page.evaluate(() => (window as unknown as Held).__firstSave.answer()),
    later: () => page.evaluate(() => (window as unknown as Held).__firstSave.later),
  }
}

async function storedContent(page: Page, blockId: string): Promise<string> {
  return (await ipc<{ content: string }>(page, 'get_block', { blockId })).content
}

/** The page's live rows, in order, from the backend. */
async function storedRows(page: Page): Promise<string[]> {
  const { blocks } = await ipc<{ blocks: Array<{ content: string | null }> }>(
    page,
    'load_page_subtree',
    {
      rootBlockId: SEED_IDS.PAGE_GETTING_STARTED,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    },
  )
  return blocks.map((block) => block.content ?? '')
}

const peerEdits = (page: Page, toText: string) =>
  ipc(page, 'edit_block', { blockId: BLOCK, toText, baseText: null })

test.describe('a save sent under an unanswered one keeps a peer’s edit (#7625) @editor @sync', () => {
  let text: string
  let next: string

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, PAGE)
    text = await storedContent(page, BLOCK)
    next = await storedContent(page, NEXT)
  })

  // A failed save is logged as an error; the test's own checks have run by now.
  test.afterEach(({ page }, { title }) => {
    if (title.endsWith('failed')) clearConsoleErrors(page)
  })

  /** Type `!`, have a peer edit the block's start, and wait for the idle commit to go out. */
  async function firstSaveUnanswered(page: Page, outcome: Outcome) {
    const save = await holdFirstSave(page, outcome)
    await focusBlockById(page, BLOCK)
    await page.keyboard.press('End')
    await page.keyboard.type('!')
    await peerEdits(page, `Peer: ${text}`)
    await save.sent()
    return save
  }

  for (const outcome of ['stored', 'failed'] as const) {
    test(`leaving the block, the first save ${outcome}`, async ({ page }) => {
      const save = await firstSaveUnanswered(page, outcome)

      await blurEditors(page)
      await save.answer()

      await expect.poll(() => storedContent(page, BLOCK)).toBe(`Peer: ${text}!`)
      await expect(page.locator(`li[data-block-id="${BLOCK}"]`)).toContainText(
        /^Peer: Use the .* tips\.!$/,
      )
      await reopenPage(page, PAGE)
      expect(await storedContent(page, BLOCK)).toBe(`Peer: ${text}!`)
    })

    test(`one more key, then leaving, the first save ${outcome}`, async ({ page }) => {
      const save = await firstSaveUnanswered(page, outcome)

      await page.keyboard.type('?')
      await blurEditors(page)
      await save.answer()

      await expect.poll(() => storedContent(page, BLOCK)).toBe(`Peer: ${text}!?`)
      await reopenPage(page, PAGE)
      expect(await storedContent(page, BLOCK)).toBe(`Peer: ${text}!?`)
    })

    test(`Enter in the block, the first save ${outcome}`, async ({ page }) => {
      const save = await firstSaveUnanswered(page, outcome)

      await selectEditorRange(page, 5, 5)
      await page.keyboard.press('Enter')
      await save.answer()

      await expect.poll(() => storedRows(page)).toContain(`${text.slice(5)}!`)
      const rows = await storedRows(page)
      expect(rows[rows.indexOf(`${text.slice(5)}!`) - 1]).toBe(`Peer: ${text.slice(0, 5)}`)
    })

    test(`the next block merged into it, the first save ${outcome}`, async ({ page }) => {
      const save = await firstSaveUnanswered(page, outcome)

      await focusBlockById(page, NEXT)
      await page.keyboard.press('Home')
      await page.keyboard.press('Backspace')
      await save.answer()

      await expect.poll(() => storedContent(page, BLOCK)).toBe(`Peer: ${text}!${next}`)
      expect(await storedRows(page)).not.toContain(next)
    })
  }

  test('one more key, then leaving the page', async ({ page }) => {
    const save = await firstSaveUnanswered(page, 'stored')

    await page.keyboard.type('?')
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Tags', exact: true })
      .click()
    await expect(page.getByTestId('header-label')).toContainText('Tags')
    await save.answer()

    await expect.poll(() => storedContent(page, BLOCK)).toBe(`Peer: ${text}!?`)
    await openPage(page, PAGE)
    await expect(page.locator(`li[data-block-id="${BLOCK}"]`)).toContainText(
      /^Peer: Use the .* tips\.!\?$/,
    )
  })

  test('a slash command after two saves', async ({ page }) => {
    const save = await firstSaveUnanswered(page, 'stored')

    await page.clock.install()
    await page.keyboard.type(' two')
    const list = await typeSlashCommand(page, 'heading')
    const heading = list.getByTestId('suggestion-item').filter({ hasText: 'Heading 1' })
    await expect(heading).toBeVisible()
    // Past the idle commit, which waits for the first save.
    await page.clock.runFor(1000)
    await heading.click()
    await expect(page.getByTestId('block-editor').locator('h1')).toBeVisible()
    await save.answer()

    await expect.poll(() => save.later()).toContain(`${text}! two /heading`)
    // The marker goes after what the peer put at the same place.
    await expect.poll(() => storedContent(page, BLOCK)).toBe(`Peer: # ${text}! two `)
    await blurEditors(page)
    await reopenPage(page, PAGE)
    expect(await storedContent(page, BLOCK)).toBe(`Peer: # ${text}! two `)
  })

  test('a peer’s edit that lands between the two saves', async ({ page }) => {
    const save = await holdFirstSave(page, 'stored')
    await focusBlockById(page, BLOCK)
    await page.keyboard.press('End')
    await page.keyboard.type('!')
    await save.sent()
    await peerEdits(page, `Peer: ${text}!`)

    await page.keyboard.type('?')
    await blurEditors(page)
    await save.answer()

    await expect.poll(() => storedContent(page, BLOCK)).toBe(`Peer: ${text}!?`)
  })
})
