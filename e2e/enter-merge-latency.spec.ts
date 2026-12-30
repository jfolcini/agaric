import type { Page } from '@playwright/test'

import {
  caretSettled,
  clearConsoleErrors,
  createPageFromPagesView,
  expect,
  getConsoleErrors,
  ipc,
  navigateToView,
  reopenPage,
  selectEditorRange,
  test,
  waitForBoot,
  holdFrames,
  setMockLatency,
} from './helpers'

/**
 * Keys typed while Enter, a Backspace merge or Add block is saving land where
 * they would with an instant backend. The mock answers every command 50 ms late
 * here (`__setMockLatency`); with no delay these keys never raced the saves.
 * Each test types with no pause, then reads the rows, and again after leaving
 * the surface and coming back. The journal day and the page editor each mount
 * their own block tree. A merge from the block menu moves the caret once it is
 * saved, unless the user has gone to another block by then.
 */

const rows = (page: Page) => page.locator('[data-testid="sortable-block"]')
const editor = (page: Page) => page.getByRole('textbox', { name: 'Block editor' })

interface Surface {
  /** Open the surface with one empty block, its editor focused. */
  open: (page: Page) => Promise<void>
  /** Leave the surface and come back, so its rows are read again. */
  reopen: (page: Page) => Promise<void>
}

const journalDay: Surface = {
  open: async (page) => {
    await waitForBoot(page)
    await navigateToView(page, 'Journal')
    await page.getByRole('button', { name: 'Next day' }).click()
    await page.getByRole('button', { name: 'Add your first block' }).click()
    await expect(editor(page)).toBeFocused()
  },
  reopen: async (page) => {
    await navigateToView(page, 'Pages')
    await navigateToView(page, 'Journal')
  },
}

const PAGE_TITLE = 'Typed under latency'

const newPage: Surface = {
  open: async (page) => {
    await waitForBoot(page)
    await navigateToView(page, 'Pages')
    await createPageFromPagesView(page, PAGE_TITLE)
  },
  reopen: (page) => reopenPage(page, PAGE_TITLE),
}

async function expectRows(
  page: Page,
  surface: Surface,
  texts: Array<string | RegExp>,
): Promise<void> {
  await expect(rows(page)).toHaveText(texts)
  await surface.reopen(page)
  await expect(rows(page)).toHaveText(texts)
}

async function typeAcrossEnters(page: Page, surface: Surface): Promise<void> {
  await surface.open(page)
  await setMockLatency(page, 50)
  await page.keyboard.type('a')
  await page.keyboard.press('Enter')
  await page.keyboard.type('b')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('c')
  // The blank block the second Enter made is dropped when the caret leaves it.
  await expectRows(page, surface, ['a', 'b', 'c'])
}

async function typeAcrossSplit(page: Page, surface: Surface): Promise<void> {
  await surface.open(page)
  await page.keyboard.type('abcd')
  await expect(editor(page)).toHaveText('abcd')
  await selectEditorRange(page, 2, 2)
  await setMockLatency(page, 50)
  await page.keyboard.press('Enter')
  await page.keyboard.type('x')
  await expectRows(page, surface, ['ab', 'xcd'])
}

async function typeAcrossMerge(page: Page, surface: Surface): Promise<void> {
  await surface.open(page)
  await page.keyboard.type('one')
  await page.keyboard.press('Enter')
  await page.keyboard.type('two')
  await expect(rows(page)).toHaveText(['one', 'two'])
  await selectEditorRange(page, 0, 0)
  await setMockLatency(page, 50)
  await page.keyboard.press('Backspace')
  await page.keyboard.type('xyz')
  await expectRows(page, surface, ['onexyztwo'])
}

/** Add block while a block is edited: what is typed next goes to the new block. */
async function typeAcrossAddBlock(page: Page, surface: Surface): Promise<void> {
  await surface.open(page)
  await page.keyboard.type('one')
  await expect(editor(page)).toHaveText('one')
  await setMockLatency(page, 50)
  const drawFrames = await holdFrames(page)
  await page.getByRole('button', { name: 'Add block', exact: true }).click()
  await page.keyboard.type('two')
  await expect(editor(page)).toHaveText('two')
  await drawFrames()
  await expectRows(page, surface, ['one', 'two'])
}

/**
 * Press `key` in the block editor from inside the page and report whether the
 * editor still has the focus once the handler returns. A key the user types
 * next is dispatched as its own task, which can run before the next frame.
 */
function editorFocusedRightAfter(page: Page, key: string): Promise<boolean> {
  return page.evaluate((k) => {
    const selector = '[data-testid="block-editor"] [contenteditable="true"]'
    document
      .querySelector(selector)
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
    return document.activeElement?.matches(selector) ?? false
  }, key)
}

async function focusKeptAcrossEnterAndMerge(page: Page, surface: Surface): Promise<void> {
  await surface.open(page)
  await page.keyboard.type('one')
  await expect(editor(page)).toHaveText('one')
  expect(await editorFocusedRightAfter(page, 'Enter')).toBe(true)
  await page.keyboard.type('two')
  await expect(rows(page)).toHaveText(['one', 'two'])
  await selectEditorRange(page, 0, 0)
  expect(await editorFocusedRightAfter(page, 'Backspace')).toBe(true)
  await expectRows(page, surface, ['onetwo'])
}

test.describe('keys typed while a journal day saves Enter, a merge or Add block @editor @journal', () => {
  test('a second Enter is kept and the keys around both land in their blocks', ({ page }) =>
    typeAcrossEnters(page, journalDay))
  test('keys typed after Enter mid-line go to the split-off block', ({ page }) =>
    typeAcrossSplit(page, journalDay))
  test('keys typed after a Backspace merge go to the join', ({ page }) =>
    typeAcrossMerge(page, journalDay))
  test('the editor keeps the focus straight through Enter and a merge', ({ page }) =>
    focusKeptAcrossEnterAndMerge(page, journalDay))
  test('keys typed after Add block go to the new block', ({ page }) =>
    typeAcrossAddBlock(page, journalDay))
})

test.describe('keys typed while a page saves Enter, a merge or Add block @editor', () => {
  test('a second Enter is kept and the keys around both land in their blocks', ({ page }) =>
    typeAcrossEnters(page, newPage))
  test('keys typed after Enter mid-line go to the split-off block', ({ page }) =>
    typeAcrossSplit(page, newPage))
  test('keys typed after a Backspace merge go to the join', ({ page }) =>
    typeAcrossMerge(page, newPage))
  test('keys typed after Add block go to the new block', ({ page }) =>
    typeAcrossAddBlock(page, newPage))
})

test.describe('a merge or Enter that saves slowly @editor', () => {
  async function openThreeRows(page: Page): Promise<void> {
    await newPage.open(page)
    await page.keyboard.type('one')
    await page.keyboard.press('Enter')
    await page.keyboard.type('two')
    await page.keyboard.press('Enter')
    await page.keyboard.type('three')
    await expect(rows(page)).toHaveText(['one', 'two', 'three'])
  }

  async function mergeFromMenu(page: Page): Promise<void> {
    await rows(page).nth(1).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Move & arrange' }).click()
    await page.getByRole('menuitem', { name: 'Merge with previous' }).click()
  }

  async function mergeSecondRow(page: Page): Promise<void> {
    await openThreeRows(page)
    await setMockLatency(page, 600)
    await mergeFromMenu(page)
  }

  const FAILED_AFTER_MOVING_ON = [
    { by: 'a merge from the menu', command: 'merge_blocks', start: mergeFromMenu },
    {
      by: 'a Backspace merge',
      command: 'merge_blocks',
      start: async (page: Page) => {
        await selectEditorRange(page, 0, 0)
        await page.keyboard.press('Backspace')
      },
    },
    {
      by: 'an Enter mid-line',
      command: 'split_block',
      start: async (page: Page) => {
        await selectEditorRange(page, 3, 3)
        await page.keyboard.press('Enter')
      },
    },
  ]

  test('puts the caret in the merged block', async ({ page }) => {
    await mergeSecondRow(page)
    await expect(editor(page)).toHaveText('onetwo')
    await expect(editor(page)).toBeFocused()
  })

  test('leaves the caret in the block the user went to meanwhile', async ({ page }) => {
    await mergeSecondRow(page)
    await rows(page).filter({ hasText: 'three' }).click()
    await expect(editor(page)).toBeFocused()
    await page.keyboard.press('End')
    // The merge answers within this pause between keys.
    await page.keyboard.type('xyz', { delay: 400 })
    await setMockLatency(page, 0)
    await expectRows(page, newPage, ['onetwo', 'threexyz'])
  })

  const failCommand = (page: Page, command: string) =>
    page.evaluate(
      (cmd) =>
        (
          window as unknown as { __injectMockError: (cmd: string, message: string) => void }
        ).__injectMockError(cmd, 'disk full'),
      command,
    )

  for (const { by, command, start } of FAILED_AFTER_MOVING_ON) {
    test(`${by} that fails once the user went to another block keeps what they and a peer had typed`, async ({
      page,
    }) => {
      await openThreeRows(page)
      await rows(page).nth(1).click()
      await expect(editor(page)).toHaveText('two')
      await page.keyboard.press('End')
      await page.keyboard.type(' unsaved')
      await setMockLatency(page, 600)
      await failCommand(page, command)
      const id = await rows(page).nth(1).getAttribute('data-block-id')
      await start(page)
      await rows(page).filter({ hasText: 'three' }).click()
      // Only the refused command is late: the save it leads to is not in a race with the reopen.
      await setMockLatency(page, 0)
      await ipc(page, 'edit_block', { blockId: id, toText: 'PEER two' })
      await expectRows(page, newPage, ['one', 'PEER two unsaved', 'three'])
      expect(getConsoleErrors(page).join()).toContain('disk full')
      clearConsoleErrors(page)
    })
  }

  test('an Enter that fails once the user went back to its block keeps what they typed there', async ({
    page,
  }) => {
    await openThreeRows(page)
    await rows(page).nth(1).click()
    await expect(editor(page)).toBeFocused()
    await caretSettled(page)
    await page.keyboard.press('End')
    await page.keyboard.type(' unsaved')
    await setMockLatency(page, 2000)
    await failCommand(page, 'split_block')
    await selectEditorRange(page, 3, 3)
    await page.keyboard.press('Enter')
    await rows(page).filter({ hasText: /^two$/ }).click()
    await expect(editor(page)).toHaveText('two')
    await page.keyboard.press('End')
    await page.keyboard.type('XYZ')
    await setMockLatency(page, 0)
    await expect.poll(() => getConsoleErrors(page).join()).toContain('disk full')
    clearConsoleErrors(page)
    await expectRows(page, newPage, ['one', 'twoXYZ', 'three'])
  })
})
