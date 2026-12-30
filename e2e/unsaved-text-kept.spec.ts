// @real-backend
/**
 * Text typed into a block whose save fails is kept, whichever way the block or
 * the page is left: it stays on screen marked "Not saved", a draft row holds it
 * for start-up recovery, and it is saved once the backend answers again.
 */

import type { Page } from '@playwright/test'

import {
  clearConsoleErrors,
  expect,
  focusBlockById,
  getConsoleErrors,
  ipc,
  navigateToView,
  openPage,
  test,
  waitForBoot,
} from './helpers'
import {
  type SeededPage,
  backendBlocks,
  caret,
  modeSwitch,
  openInPageMode,
  seedPage,
  shownBlocks,
} from './page-mode'

const TITLE = 'Unsaved text'
const TYPED = 'beta typed'
const NOT_SAVED = /This block could not be saved\. Your text stays in it/

interface RefusingWindow {
  __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown, opts?: unknown) => Promise<unknown> }
  __editsAnswer?: boolean
}

/** `edit_block` fails, as on a failing disk, until `answerEdits`. */
async function refuseEdits(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as RefusingWindow
    const { invoke } = w.__TAURI_INTERNALS__
    w.__TAURI_INTERNALS__.invoke = (cmd, args, opts) =>
      cmd === 'edit_block' && !w.__editsAnswer
        ? Promise.reject({ kind: 'database', message: 'disk I/O error' })
        : invoke(cmd, args, opts)
  })
}

/** The first `edit_block` waits, as behind a sync that is writing, until `release`, which awaits its answer. */
async function holdFirstEdit(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as RefusingWindow & { __held?: () => Promise<void> }
    const { invoke } = w.__TAURI_INTERNALS__
    w.__TAURI_INTERNALS__.invoke = async (cmd, args, opts) => {
      if (cmd !== 'edit_block' || w.__held) return invoke(cmd, args, opts)
      let go = () => {}
      const held = new Promise<void>((resolve) => {
        go = resolve
      })
      const answer = held.then(() => invoke(cmd, args, opts))
      w.__held = async () => {
        go()
        await answer
      }
      return answer
    }
  })
  return {
    sent: () => page.waitForFunction(() => '__held' in window),
    release: () =>
      page.evaluate(() => (window as unknown as { __held: () => Promise<void> }).__held()),
  }
}

const answerEdits = (page: Page) =>
  page.evaluate(() => {
    ;(window as unknown as RefusingWindow).__editsAnswer = true
  })

/** The draft rows, as start-up recovery reads them. */
async function drafts(page: Page): Promise<Array<{ block_id: string; content: string }>> {
  const rows = await ipc<Array<{ block_id: string; content: string }>>(page, 'list_drafts', {})
  return rows.map(({ block_id, content }) => ({ block_id, content }))
}

/** What the backend holds for block `id`. */
async function backendText(
  page: Page,
  seeded: SeededPage,
  id: string,
): Promise<string | undefined> {
  return (await backendBlocks(page, seeded.pageId)).find((b) => b.id === id)?.text
}

const row = (page: Page, id: string) =>
  page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)

/** The second block shows the typed text, marked as not saved. */
async function expectKeptInBlock(page: Page, id: string): Promise<void> {
  await expect(row(page, id)).toContainText(TYPED)
  await expect(row(page, id).getByTestId('block-not-saved')).toHaveText('Not saved')
}

/** A page left in page mode opens in it again, and shows the typed text. */
const expectShownInPageMode = (page: Page): Promise<void> =>
  expect.poll(async () => (await shownBlocks(page))[1]?.text).toBe(TYPED)

/** A draft holds the typed text, and the backend still holds the old one. */
async function expectDrafted(page: Page, seeded: SeededPage, id: string): Promise<void> {
  await expect.poll(() => drafts(page)).toEqual([{ block_id: id, content: TYPED }])
  expect(await backendText(page, seeded, id)).toBe('beta')
}

/** The refused saves are the only errors logged; the suite's gate fails on any other. */
function expectOnlyRefusedSaves(page: Page): void {
  expect(getConsoleErrors(page).filter((e) => !e.includes('disk I/O error'))).toEqual([])
  clearConsoleErrors(page)
}

/** Once the backend answers, leaving the page saves the text and drops the draft. */
async function expectSavedOnLeave(
  page: Page,
  seeded: SeededPage,
  id: string,
  mode: 'blocks' | 'page' = 'blocks',
): Promise<void> {
  await answerEdits(page)
  expectOnlyRefusedSaves(page)
  await navigateToView(page, 'Tags')
  await expect.poll(() => backendText(page, seeded, id)).toBe(TYPED)
  await expect.poll(() => drafts(page)).toEqual([])

  await openPage(page, TITLE)
  if (mode === 'page') await expectShownInPageMode(page)
  else await expect(row(page, id)).toContainText(TYPED)
  await expect(page.getByTestId('block-not-saved')).toHaveCount(0)
  // One refused before then may have been logged since.
  expectOnlyRefusedSaves(page)
}

/** Ways of leaving a block that leave it on screen. */
const IN_PLACE: ReadonlyArray<
  readonly [string, (page: Page, seeded: SeededPage) => Promise<void>]
> = [
  ['Escape', (page) => page.keyboard.press('Escape')],
  ['Enter', (page) => page.keyboard.press('Enter')],
  ['the arrow to the next block', (page) => page.keyboard.press('ArrowDown')],
  ['Tab', (page) => page.keyboard.press('Tab')],
  [
    'a click on another block',
    (page, seeded) =>
      page.locator(`[data-testid="block-static"][data-block-id="${seeded.ids[2]}"]`).click(),
  ],
  [
    'a click on empty space',
    async (page) => {
      // Below the page's last block.
      const box = await page.getByTestId('view-transition-wrapper').boundingBox()
      if (box === null) throw new Error('the page pane is not shown')
      await page.mouse.click(box.x + box.width / 2, box.y + box.height - 24)
    },
  ],
]

test.describe('typed text a save could not write is kept @editor @pages', () => {
  let seeded: SeededPage
  let id: string

  /** Type into the second block while the backend refuses its saves. */
  async function typeUnsaved(page: Page): Promise<void> {
    await focusBlockById(page, id)
    await page.keyboard.press('Control+End')
    await refuseEdits(page)
    await page.keyboard.type(' typed')
  }

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    seeded = await seedPage(page, TITLE, [
      [0, 'alpha'],
      [0, 'beta'],
      [0, 'gamma'],
    ])
    id = seeded.ids[1] as string
  })

  for (const [way, leave] of IN_PLACE) {
    test(`a block left with ${way}`, async ({ page }) => {
      await openPage(page, TITLE)
      await typeUnsaved(page)

      await leave(page, seeded)

      await expect(page.getByText(NOT_SAVED)).toBeVisible()
      await expectDrafted(page, seeded, id)
      await expectKeptInBlock(page, id)
      await expectSavedOnLeave(page, seeded, id)
    })
  }

  for (const [way, leave] of [
    ...IN_PLACE,
    ['changing view', (page: Page) => navigateToView(page, 'Tags')],
  ] as const) {
    test(`text taken back while its save waits stays taken back after ${way}`, async ({ page }) => {
      await openPage(page, TITLE)
      await focusBlockById(page, id)
      await page.keyboard.press('Control+End')
      const answer = await holdFirstEdit(page)
      await page.keyboard.type('!')
      await answer.sent()
      await page.keyboard.press('Backspace')

      await leave(page, seeded)
      await answer.release()

      await expect.poll(() => backendText(page, seeded, id)).toBe('beta')
      await openPage(page, TITLE)
      await expect(row(page, id)).toHaveText('beta')
    })
  }

  for (const [way, act, reads] of [
    [
      'Backspace merges the block',
      async (page: Page) => {
        await page.keyboard.press('Home')
        await page.keyboard.press('Backspace')
      },
      ['alphabeta', 'gamma'],
    ],
    [
      'its menu merges the block',
      async (page: Page) => {
        await row(page, id).click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Move & arrange' }).click()
        await page.getByRole('menuitem', { name: 'Merge with previous' }).click()
      },
      ['alphabeta', 'gamma'],
    ],
    [
      'its menu turns the block into a heading',
      async (page: Page) => {
        await row(page, id).click({ button: 'right' })
        await page.getByRole('menuitem', { name: /Turn into/ }).click()
        await page.getByRole('menuitem', { name: 'Heading 1' }).click()
      },
      ['alpha', '# beta', 'gamma'],
    ],
  ] as const) {
    test(`text taken back while its save waits stays taken back when ${way}`, async ({ page }) => {
      await openPage(page, TITLE)
      await focusBlockById(page, id)
      await page.keyboard.press('Control+End')
      const answer = await holdFirstEdit(page)
      await page.keyboard.type('!')
      await answer.sent()
      await page.keyboard.press('Backspace')

      await act(page)
      await answer.release()

      await expect
        .poll(async () => (await backendBlocks(page, seeded.pageId)).map((b) => b.text))
        .toEqual(reads)
    })
  }

  test('text taken back after its save failed stays taken back', async ({ page }) => {
    await openPage(page, TITLE)
    await typeUnsaved(page)
    await expect(page.getByText(NOT_SAVED)).toBeVisible()
    for (let i = 0; i < ' typed'.length; i += 1) await page.keyboard.press('Backspace')
    await answerEdits(page)

    await navigateToView(page, 'Tags')
    await openPage(page, TITLE)
    await expect(row(page, id)).toHaveText('beta')
    await expect(page.getByTestId('block-not-saved')).toHaveCount(0)
    expect(await backendText(page, seeded, id)).toBe('beta')
    await expect.poll(() => drafts(page)).toEqual([])
    expectOnlyRefusedSaves(page)
  })

  test('a block left by changing view, and the page opened again', async ({ page }) => {
    await openPage(page, TITLE)
    await typeUnsaved(page)

    await navigateToView(page, 'Tags')

    await expectDrafted(page, seeded, id)
    await openPage(page, TITLE)
    await expectKeptInBlock(page, id)
    await expectSavedOnLeave(page, seeded, id)
  })

  test('a block left by switching the page to page mode', async ({ page }) => {
    await openPage(page, TITLE)
    await typeUnsaved(page)

    await modeSwitch(page, 'Page').click()

    await expectDrafted(page, seeded, id)
    await expectShownInPageMode(page)
    await expectSavedOnLeave(page, seeded, id, 'page')
  })

  test(
    'a block left with Escape, then the app closed: start-up writes the text',
    { tag: '@real-only' },
    async ({ page }) => {
      await openPage(page, TITLE)
      await typeUnsaved(page)
      await page.keyboard.press('Escape')
      await expectDrafted(page, seeded, id)

      expectOnlyRefusedSaves(page)
      await page.reload()
      await waitForBoot(page)

      await expect.poll(() => backendText(page, seeded, id)).toBe(TYPED)
      expect(await drafts(page)).toEqual([])
    },
  )

  test('page mode: the page left while its save still fails', async ({ page }) => {
    await openInPageMode(page, TITLE, 3)
    await refuseEdits(page)
    await caret(page, 1, 'end')
    await page.keyboard.type(' typed')
    await expect(page.getByText(/could not be saved yet\. Your text is kept/)).toBeVisible()

    await navigateToView(page, 'Tags')

    await expectDrafted(page, seeded, id)
    await openPage(page, TITLE)
    await expectShownInPageMode(page)
    await expectDrafted(page, seeded, id)
    await expectSavedOnLeave(page, seeded, id, 'page')
  })

  test(
    'page mode: the app closed while its save still fails: start-up writes the text',
    { tag: '@real-only' },
    async ({ page }) => {
      await openInPageMode(page, TITLE, 3)
      await refuseEdits(page)
      await caret(page, 1, 'end')
      await page.keyboard.type(' typed')
      await expectDrafted(page, seeded, id)

      expectOnlyRefusedSaves(page)
      await page.reload()
      await waitForBoot(page)

      await expect.poll(() => backendText(page, seeded, id)).toBe(TYPED)
      expect(await drafts(page)).toEqual([])
    },
  )
})
