import { devices } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  afterFrame,
  activePopover,
  activeSuggestionPopup,
  expect,
  focusBlockById,
  getInvokeCalls,
  installIpcRecorder,
  ipc,
  navigateToView,
  openPage,
  openPageMobile,
  openSettingsTab,
  selectEditorRange,
  test,
  waitForBoot,
} from './helpers'
import { backendTexts, caret, modeSwitch, PAGE_EDITOR, seedPage as seedRows } from './page-mode'

/**
 * One formatting toolbar per view, hidden at rest. Block mode's bar
 * sits pinned under the view header in room the view keeps for it, covering
 * no content, so focusing a block, moving between blocks and leaving the editor move no
 * text, and a double-click on a word cannot land on a toolbar button. The
 * view owns the bar, so it stays mounted while the focus moves between blocks,
 * and a journal week or stream view, one tree per day, shows exactly one.
 * Page mode's document hands its bar to the same place while it is edited, on
 * a page and on the journal's day, and its buttons act on the document's selection.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const TEXTS = ['alpha one', 'bravo two', 'charlie three', 'delta four', 'echo five']

const toolbar = (page: Page): Locator => page.getByTestId('formatting-toolbar')
const editor = (page: Page): Locator => page.getByRole('textbox', { name: 'Block editor' })
const rows = (page: Page): Locator => page.locator('[data-testid="sortable-block"]')

/** A page titled `title` holding `texts`, top-level; resolves the blocks' ids. */
async function seedPage(page: Page, title: string, texts: readonly string[]): Promise<string[]> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SCOPE.space_id,
  })
  const ids: string[] = []
  for (const content of texts) {
    const row = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: pageId,
      index: null,
      scope: SCOPE,
    })
    ids.push(row.id)
  }
  return ids
}

/**
 * Every row's box and the box of its first line of text, static or edited, as
 * `top,left`: what a layout shift moves.
 */
function layout(page: Page): Promise<string[]> {
  return rows(page).evaluateAll((els) =>
    els.flatMap((row) => {
      const at = (box: DOMRect) => `${Math.round(box.top)},${Math.round(box.left)}`
      const content = row.querySelector(
        '[data-testid="block-static"], [data-testid="block-editor"] [contenteditable="true"]',
      )
      const walker = document.createTreeWalker(content ?? row, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) =>
          (n.textContent ?? '').trim() === '' ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_ACCEPT,
      })
      const text = walker.nextNode()
      const range = document.createRange()
      if (text) range.selectNodeContents(text)
      return [`row ${at(row.getBoundingClientRect())}`, `text ${at(range.getBoundingClientRect())}`]
    }),
  )
}

/** Click a static row's text, where a user clicks: on the first word. */
async function clickRow(page: Page, text: string): Promise<void> {
  await page
    .locator('[data-testid="block-static"]')
    .filter({ hasText: text })
    .getByText(text.split(' ')[0] as string)
    .click()
  await expect(editor(page)).toBeFocused()
  await expect(editor(page)).toContainText(text)
}

/**
 * Put the caret at the end of the edited block's text: a click leaves it where it landed, and
 * ProseMirror reads a native End too late for the next key.
 */
async function caretAtEnd(page: Page): Promise<void> {
  const length = ((await editor(page).textContent()) ?? '').length
  await selectEditorRange(page, length, length)
}

/** Watch the bar from now on: frames it was missing or hidden in, and whether it is still the same element. */
async function watchBar(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __bar: { el: Element | null; missed: number; on: boolean } }
    w.__bar = {
      el: document.querySelector('[data-testid="formatting-toolbar"]'),
      missed: 0,
      on: true,
    }
    const tick = () => {
      if (!w.__bar.on) return
      const el = document.querySelector('[data-testid="formatting-toolbar"]')
      if (el === null || !el.checkVisibility()) w.__bar.missed += 1
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

async function barWatch(page: Page): Promise<{ missed: number; same: boolean }> {
  return page.evaluate(() => {
    const w = window as unknown as { __bar: { el: Element | null; missed: number; on: boolean } }
    w.__bar.on = false
    const same = document.querySelector('[data-testid="formatting-toolbar"]') === w.__bar.el
    return { missed: w.__bar.missed, same }
  })
}

/** The foot of the open page's header, which scrolls with its text. */
const pageHeaderFoot = async (page: Page): Promise<number> => {
  const box = await page.getByTestId('view-header-outlet').boundingBox()
  return box ? box.y + box.height : Number.NaN
}

/** The main scroller's top edge. */
function scrollportTop(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      (
        document.querySelector(
          '[data-slot="main-content"] [data-slot="scroll-area-viewport"]',
        ) as Element
      ).getBoundingClientRect().top,
  )
}

async function startEmptyDay(page: Page): Promise<void> {
  await navigateToView(page, 'Journal')
  await page.getByRole('button', { name: 'Next day' }).click()
  await page.getByRole('button', { name: 'Add your first block' }).click()
  await expect(editor(page)).toBeFocused()
  for (const [i, text] of TEXTS.entries()) {
    if (i > 0) await page.keyboard.press('Enter')
    await page.keyboard.insertText(text)
  }
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(rows(page)).toHaveText(TEXTS)
}

test.describe('block mode formatting toolbar, one per view (#6562) @editor @pages @journal', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await page.emulateMedia({ reducedMotion: 'reduce' })
  })

  for (const where of ['page', 'journal day'] as const) {
    test(`on a ${where}, focusing, moving between and leaving blocks moves no row and no text`, async ({
      page,
    }) => {
      if (where === 'page') {
        await seedPage(page, 'Still page', TEXTS)
        await openPage(page, 'Still page')
        await expect(rows(page)).toHaveText(TEXTS)
      } else {
        await startEmptyDay(page)
      }
      await expect(toolbar(page)).toHaveCount(0)
      const atRest = await layout(page)

      await clickRow(page, 'bravo two')
      await expect(toolbar(page)).toBeVisible()
      expect(await layout(page)).toEqual(atRest)

      await caretAtEnd(page)
      await page.keyboard.press('ArrowDown')
      await expect(editor(page)).toContainText('charlie three')
      expect(await layout(page)).toEqual(atRest)

      await clickRow(page, 'echo five')
      expect(await layout(page)).toEqual(atRest)

      await page.keyboard.press('Escape')
      await expect(editor(page)).toHaveCount(0)
      await expect(toolbar(page)).toHaveCount(0)
      expect(await layout(page)).toEqual(atRest)
    })
  }

  for (const where of ['page', "today's journal day"] as const) {
    test(`on ${where}, the first block sits the bar's height under the header, and focusing it moves nothing`, async ({
      page,
    }) => {
      if (where === 'page') {
        await seedPage(page, 'Gap page', TEXTS)
        await openPage(page, 'Gap page')
        await expect(rows(page)).toHaveText(TEXTS)
      } else {
        await navigateToView(page, 'Journal')
        await expect(page.locator('section[id^="journal-"]')).toBeVisible()
      }
      // The journal's title has no hairline (#7590), so its header ends 1 px sooner.
      const aboveHairline = where === 'page' ? 9 : 8
      // The header's last row, its hairline and the first row: the gap under the
      // hairline is the bar's room and 8 px under its rule, and 8 px part the hairline from the
      // row above it.
      const gaps = () =>
        page.evaluate(() => {
          const header = document.querySelector('[data-testid="view-header-outlet"] > *')
          const first = document.querySelector('[data-testid="sortable-block"]')
          if (!header?.lastElementChild || !first) throw new Error('no header or row')
          const hairline = header.getBoundingClientRect().bottom
          return {
            aboveHairline: Math.round(
              hairline - header.lastElementChild.getBoundingClientRect().bottom,
            ),
            belowHairline: Math.round(first.getBoundingClientRect().top - hairline),
          }
        })
      expect(await gaps()).toEqual({ aboveHairline, belowHairline: 36 })

      await rows(page).first().locator('[data-testid="block-static"]').click()
      await expect(toolbar(page)).toBeVisible()
      const strip = await toolbar(page).locator('xpath=..').boundingBox()
      expect(strip?.height).toBe(28)
      expect(await gaps()).toEqual({ aboveHairline, belowHairline: 36 })
    })
  }

  test('the bar pins flush under the view header and stays mounted while the focus moves', async ({
    page,
  }) => {
    await seedPage(page, 'Moving page', TEXTS)
    await openPage(page, 'Moving page')
    await clickRow(page, 'alpha one')
    await expect(toolbar(page)).toBeVisible()
    expect((await toolbar(page).boundingBox())?.y).toBe(await pageHeaderFoot(page))

    await watchBar(page)
    await clickRow(page, 'bravo two')
    await clickRow(page, 'charlie three')
    await clickRow(page, 'delta four')
    await caretAtEnd(page)
    await page.keyboard.press('ArrowDown')
    await expect(editor(page)).toContainText('echo five')
    await clickRow(page, 'alpha one')
    for (const next of ['bravo two', 'charlie three']) {
      await caretAtEnd(page)
      await page.keyboard.press('ArrowDown')
      await expect(editor(page)).toContainText(next)
    }
    expect(await barWatch(page)).toEqual({ missed: 0, same: true })
  })

  for (const width of [1280, 700]) {
    test(`at ${width} px the bar covers no content at scroll-top, on a page and in the week view`, async ({
      page,
    }) => {
      // The strip the bar sits in, its border included, against the first content under it.
      const barBottom = async (): Promise<number> => {
        const box = await toolbar(page).locator('xpath=..').boundingBox()
        return box ? box.y + box.height : Number.NaN
      }
      const top = async (locator: Locator): Promise<number> =>
        (await locator.boundingBox())?.y ?? Number.NaN
      // Polled: both still move while the app takes in a new width.
      const expectClear = (content: Locator) =>
        expect
          .poll(async () => (await top(content)) - (await barBottom()))
          .toBeGreaterThanOrEqual(0)

      await seedPage(page, 'Room page', TEXTS)
      await openPage(page, 'Room page')
      // Navigation goes through the sidebar, which collapses below `md`.
      await page.setViewportSize({ width, height: 800 })
      await clickRow(page, 'bravo two')
      await expectClear(rows(page).first())

      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await page.setViewportSize({ width: 1280, height: 800 })
      // The shell swaps the drawer trigger for the sidebar a frame after the resize.
      await expect(page.getByTestId('mobile-sidebar-trigger')).toHaveCount(0)
      await navigateToView(page, 'Journal')
      await page.getByRole('tab', { name: 'Weekly view' }).click()
      await page.setViewportSize({ width, height: 800 })
      const day = page.locator('section[id^="journal-"]', { hasText: 'Nothing written on' }).first()
      await day.getByRole('button', { name: 'Add block', exact: true }).click()
      await expect(editor(page)).toBeFocused()
      await page.evaluate(() => {
        const viewport = document.querySelector(
          '[data-slot="main-content"] [data-slot="scroll-area-viewport"]',
        ) as Element
        viewport.scrollTop = 0
      })
      await expect(toolbar(page)).toBeVisible()
      await expectClear(page.locator('section[id^="journal-"]').first())
    })
  }

  test('with Tab moving focus, Shift+Tab reaches the bar, Tab goes back, and leaving the bar ends the edit', async ({
    page,
  }) => {
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'Editor')
    await page.getByRole('switch', { name: 'Tab indents blocks' }).click()
    await seedPage(page, 'Keys page', TEXTS)
    await openPage(page, 'Keys page')
    await clickRow(page, 'bravo two')
    await caretAtEnd(page)
    await page.keyboard.insertText(' edited')
    // The click's second focus is a frame late, and would take it back from the bar.
    await afterFrame(page)

    await page.keyboard.press('Shift+Tab')
    await expect(toolbar(page).locator(':focus')).toHaveCount(1)
    await page.keyboard.press('Tab')
    await expect(editor(page)).toBeFocused()
    await expect(editor(page)).toHaveText('bravo two edited')

    await page.keyboard.press('Shift+Tab')
    await expect(toolbar(page).locator(':focus')).toHaveCount(1)
    // With the button's tooltip up, the click below starts no line.
    await expect(page.getByRole('tooltip')).toBeVisible()
    const pane = await page.locator('[data-slot="main-content"]').boundingBox()
    await page.mouse.click((pane?.x ?? 0) + 40, (pane?.y ?? 0) + (pane?.height ?? 0) - 40)
    await expect(editor(page)).toHaveCount(0)
    await expect(toolbar(page)).toHaveCount(0)
    await expect(rows(page)).toHaveText([TEXTS[0] as string, 'bravo two edited', ...TEXTS.slice(2)])
  })

  test('a double-click on a word in an unfocused block selects it, writes nothing and opens no picker', async ({
    page,
  }) => {
    const line = 'the quick brown fox jumps over the lazy dog and runs far away'
    await seedPage(page, 'Double page', [...TEXTS, line])
    await openPage(page, 'Double page')
    await installIpcRecorder(page)

    // The second press of a double-click lands after the first one has mounted the editor.
    for (const word of ['quick', 'jumps', 'lazy', 'runs', 'away']) {
      const box = await page
        .locator('[data-testid="block-static"]')
        .filter({ hasText: line })
        .evaluate((el, w) => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
          let text = walker.nextNode() as Text
          while (!(text.textContent ?? '').includes(w)) text = walker.nextNode() as Text
          const at = (text.textContent ?? '').indexOf(w)
          const range = document.createRange()
          range.setStart(text, at)
          range.setEnd(text, at + w.length)
          const r = range.getBoundingClientRect()
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
        }, word)
      await page.mouse.move(box.x, box.y)
      await page.mouse.down()
      await page.mouse.up()
      await expect(editor(page)).toBeFocused()
      // A real second press comes 60 ms or more later: after ProseMirror puts its selection back
      // 20 ms after the focus, as `editBlock` in `helpers.ts` waits.
      await editor(page).evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 20))),
      )
      await page.mouse.down({ clickCount: 2 })
      await page.mouse.up({ clickCount: 2 })
      await expect(editor(page)).toHaveText(line)
      await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe(word)
      await expect(activeSuggestionPopup(page)).toHaveCount(0)
      await expect(activePopover(page)).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(editor(page)).toHaveCount(0)
      await page.keyboard.press('Escape')
    }

    const writes = await page.evaluate(() =>
      ((window as unknown as { __ipcCalls__?: Array<{ cmd: string }> }).__ipcCalls__ ?? [])
        .map((c) => c.cmd)
        .filter((cmd) => /^(edit|create|delete|move|set|add|remove)_/.test(cmd)),
    )
    expect(writes).toEqual([])
    expect(await getInvokeCalls(page, 'edit_block')).toEqual([])
  })

  test('the journal week view shows one bar, acting on whichever day has the focus', async ({
    page,
  }) => {
    await navigateToView(page, 'Journal')
    await page.getByRole('tab', { name: 'Weekly view' }).click()
    const emptyDays = page.locator('section[id^="journal-"]', { hasText: 'Nothing written on' })
    const [upperId, lowerId] = await Promise.all([
      emptyDays.nth(0).getAttribute('id'),
      emptyDays.nth(1).getAttribute('id'),
    ])
    const upper = page.locator(`section[id="${upperId}"]`)
    const lower = page.locator(`section[id="${lowerId}"]`)

    await lower.scrollIntoViewIfNeeded()
    await lower.getByRole('button', { name: 'Add block', exact: true }).click()
    await expect(lower.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
    await page.keyboard.insertText('lower day')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(toolbar(page)).toHaveCount(0)

    await upper.scrollIntoViewIfNeeded()
    await upper.getByRole('button', { name: 'Add block', exact: true }).click()
    await expect(upper.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
    await page.keyboard.insertText('upper day')
    await expect(toolbar(page)).toHaveCount(1)
    await expect(upper.getByTestId('formatting-toolbar')).toHaveCount(0)

    await lower.locator('[data-testid="block-static"]').getByText('lower').click()
    await expect(lower.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
    await expect(toolbar(page)).toHaveCount(1)
    await toolbar(page).getByRole('button', { name: 'Make this a task', exact: true }).click()
    // In the notes: a day lists its tasks from other pages too.
    const ticks = (day: Locator) => day.getByTestId('block-tree').getByTestId('task-checkbox-todo')
    await expect(ticks(lower)).toHaveCount(1)
    await expect(ticks(upper)).toHaveCount(0)
  })

  test('the journal stream view shows one bar', async ({ page }) => {
    await navigateToView(page, 'Journal')
    await page.getByRole('tab', { name: 'Continuous stream view' }).click()
    const day = page.locator('section[id^="journal-"]').first()
    await day
      .getByRole('button', { name: /Add (your first )?block/ })
      .first()
      .click()
    await expect(editor(page)).toBeFocused()
    await page.keyboard.insertText('streamed')
    await expect(toolbar(page)).toHaveCount(1)
    await expect(day.getByTestId('formatting-toolbar')).toHaveCount(0)
  })

  test('at a narrow width the bar folds its overflow into More and stays on screen', async ({
    page,
  }) => {
    await seedPage(page, 'Narrow page', TEXTS)
    await openPage(page, 'Narrow page')
    await page.setViewportSize({ width: 480, height: 800 })
    await clickRow(page, 'alpha one')
    await expect(toolbar(page).getByRole('button', { name: 'More', exact: true })).toBeVisible()
    const bar = await toolbar(page).boundingBox()
    const lastButton = await toolbar(page)
      .getByRole('button', { name: 'More', exact: true })
      .boundingBox()
    expect(bar && lastButton && lastButton.x + lastButton.width <= bar.x + bar.width).toBe(true)
    expect(bar && bar.x + bar.width <= 480).toBe(true)
    expect(bar?.y).toBe(await pageHeaderFoot(page))
  })

  test('page mode pins its bar flush under the top bar once the title is away', async ({
    page,
  }) => {
    await seedPage(
      page,
      'Long page',
      Array.from({ length: 40 }, (_, i) => `line ${i}`),
    )
    await openPage(page, 'Long page')
    await modeSwitch(page, 'Page').click()
    await expect(page.locator(`${PAGE_EDITOR} [data-page-block]`)).toHaveCount(40)
    await caret(page, 0, 'end')
    await expect(toolbar(page)).toBeVisible()
    await page.evaluate(() => {
      const viewport = document.querySelector(
        '[data-slot="main-content"] [data-slot="scroll-area-viewport"]',
      ) as Element
      viewport.scrollTop = 600
    })
    await expect
      .poll(async () => (await toolbar(page).boundingBox())?.y)
      .toBe(await scrollportTop(page))
  })
})

test.describe('page mode’s formatting toolbar in the view’s slot (#5691) @editor @pages @journal', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await page.emulateMedia({ reducedMotion: 'reduce' })
  })

  const pageText = (page: Page): Locator => page.locator(`${PAGE_EDITOR} .page-block-content`)
  /** The document's frame: the box around its text, and its footer. */
  const frame = (page: Page): Locator => page.locator('[data-page-mode-surface]').locator('..')
  const firstLineTop = (page: Page): Promise<number> =>
    pageText(page)
      .first()
      .evaluate((el) => el.getBoundingClientRect().top)

  for (const where of ['page', 'journal day'] as const) {
    test(`on a ${where}, the bar shows in the view’s slot while the document is edited, and focusing it moves no text`, async ({
      page,
    }) => {
      if (where === 'page') {
        await seedPage(page, 'Page mode bar', TEXTS)
        await openPage(page, 'Page mode bar')
      } else {
        await startEmptyDay(page)
      }
      await modeSwitch(page, 'Page').click()
      await expect(pageText(page)).toHaveText(TEXTS)
      await expect(toolbar(page)).toHaveCount(0)
      // At the scroll's top, where the room is: further down the bar covers what scrolls under it.
      await page.evaluate(() => {
        const viewport = document.querySelector(
          '[data-slot="main-content"] [data-slot="scroll-area-viewport"]',
        ) as Element
        viewport.scrollTop = 0
      })
      const atRest = await firstLineTop(page)

      await pageText(page).nth(1).click()
      await expect(page.locator(PAGE_EDITOR)).toBeFocused()
      await expect(
        page.locator('[data-view-toolbar]').getByTestId('formatting-toolbar'),
      ).toBeVisible()
      await expect(frame(page).getByTestId('formatting-toolbar')).toHaveCount(0)
      expect(await firstLineTop(page)).toBe(atRest)
      // In the room the view keeps for it: the bar's strip covers none of the frame.
      const strip = await toolbar(page).locator('xpath=..').boundingBox()
      const frameTop = (await frame(page).boundingBox())?.y ?? Number.NaN
      expect((strip?.y ?? Number.NaN) + (strip?.height ?? Number.NaN)).toBeLessThanOrEqual(frameTop)
    })
  }

  test('its buttons act on the document’s selection, which keeps the focus, and the edits are saved', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Page mode bold', [
      [0, 'alpha beta'],
      [0, 'gamma'],
    ])
    await openPage(page, 'Page mode bold')
    await modeSwitch(page, 'Page').click()
    await expect(pageText(page)).toHaveText(['alpha beta', 'gamma'])

    // A mark, which the bar runs on the editor itself.
    await caret(page, 0, 0, { index: 0, offset: 5 })
    await toolbar(page).getByRole('button', { name: 'Format', exact: true }).click()
    await page
      .getByRole('toolbar', { name: 'Format', exact: true })
      .getByRole('button', { name: 'Bold' })
      .click()
    await expect(pageText(page).first().locator('strong')).toHaveText('alpha')
    await expect(page.locator(PAGE_EDITOR)).toBeFocused()

    // A block command, which reaches page mode through the block command bus.
    await caret(page, 1, 'end')
    await toolbar(page).getByRole('button', { name: 'Make this a task', exact: true }).click()
    await expect(
      page.locator(`${PAGE_EDITOR} [data-page-block-id="${ids[1]}"] [data-testid="task-marker"]`),
    ).toHaveCount(1)
    await expect(page.locator(PAGE_EDITOR)).toBeFocused()

    await expect.poll(() => backendTexts(page, pageId)).toEqual(['**alpha** beta', 'gamma'])
    await expect
      .poll(
        async () =>
          (await ipc<{ todo_state: string | null }>(page, 'get_block', { blockId: ids[1] }))
            .todo_state,
      )
      .toBe('TODO')
  })

  test('the bar goes once the focus leaves the document', async ({ page }) => {
    await seedRows(page, 'Page mode leave', [
      [0, 'first'],
      [0, 'second'],
    ])
    await openPage(page, 'Page mode leave')
    await modeSwitch(page, 'Page').click()
    await expect(pageText(page)).toHaveText(['first', 'second'])

    await caret(page, 1, 'end')
    await expect(toolbar(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-page-mode-surface]')).toBeFocused()
    const pane = await page.locator('[data-slot="main-content"]').boundingBox()
    // Beside the title: a click below the text goes on writing.
    await page.mouse.click((pane?.x ?? 0) + 10, (pane?.y ?? 0) + 10)
    await expect(page.locator('[data-page-mode-surface]')).not.toBeFocused()
    await expect(toolbar(page)).toHaveCount(0)
  })

  test('back in blocks from the text, the bar is block mode’s and goes with its edit', async ({
    page,
  }) => {
    const { ids } = await seedRows(page, 'Page mode to blocks', [
      [0, 'first'],
      [0, 'second'],
    ])
    await openPage(page, 'Page mode to blocks')
    await modeSwitch(page, 'Page').click()
    await expect(pageText(page)).toHaveText(['first', 'second'])

    await caret(page, 1, 'end')
    await expect(toolbar(page)).toBeVisible()
    await page.keyboard.press('Control+e')
    await expect(page.locator(PAGE_EDITOR)).toHaveCount(0)
    // Block mode edits the cursor's block, under its own bar.
    await expect(editor(page)).toBeFocused()
    await expect(toolbar(page)).toHaveAttribute('aria-controls', `editor-${ids[1]}`)
    await page.keyboard.press('Escape')
    await expect(editor(page)).toHaveCount(0)
    await expect(toolbar(page)).toHaveCount(0)
  })

  test('with Tab moving focus, Shift+Tab from the text reaches the bar and Tab goes back', async ({
    page,
  }) => {
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'Editor')
    await page.getByRole('switch', { name: 'Tab indents blocks' }).click()
    await seedRows(page, 'Page mode keys', [
      [0, 'first'],
      [0, 'second'],
    ])
    await openPage(page, 'Page mode keys')
    await modeSwitch(page, 'Page').click()
    await expect(pageText(page)).toHaveText(['first', 'second'])

    await caret(page, 1, 'end')
    await page.keyboard.press('Shift+Tab')
    await expect(toolbar(page).locator(':focus')).toHaveCount(1)
    await page.keyboard.press('Tab')
    await expect(page.locator(PAGE_EDITOR)).toBeFocused()
    await page.keyboard.type('!')
    await expect(pageText(page)).toHaveText(['first', 'second!'])
  })
})

test.describe('the formatting toolbar on a phone (#6562) @editor @mobile @pages', () => {
  const phone = devices['Pixel 7']
  test.use({
    viewport: phone.viewport,
    hasTouch: phone.hasTouch,
    isMobile: phone.isMobile,
    deviceScaleFactor: phone.deviceScaleFactor,
    userAgent: phone.userAgent,
  })

  test('the bar is pinned above the keyboard and focusing a block moves no row', async ({
    page,
  }) => {
    await waitForBoot(page)
    const ids = await seedPage(page, 'Phone page', TEXTS)
    await openPageMobile(page, 'Phone page')
    await expect(page.locator('[data-testid="block-static"]')).toHaveText(TEXTS)
    const atRest = await layout(page)

    await focusBlockById(page, ids[1] as string)
    await expect(toolbar(page)).toHaveAttribute('data-pinned', 'true')
    await expect(toolbar(page)).toHaveCSS('position', 'fixed')
    const bar = await toolbar(page).boundingBox()
    expect(bar && Math.round(bar.y + bar.height)).toBe(phone.viewport.height)
    expect(await layout(page)).toEqual(atRest)
  })

  test('page mode pins its bar above the keyboard too, from the view’s slot, and a tap moves no text', async ({
    page,
  }) => {
    await waitForBoot(page)
    await seedPage(page, 'Phone page mode', TEXTS)
    await openPageMobile(page, 'Phone page mode')
    await page.getByRole('button', { name: 'Page actions', exact: true }).tap()
    await page.getByRole('menuitem', { name: 'Edit as page', exact: true }).tap()
    const text = page.locator(`${PAGE_EDITOR} .page-block-content`)
    await expect(text).toHaveText(TEXTS)
    await expect(toolbar(page)).toHaveCount(0)
    const top = () => text.first().evaluate((el) => el.getBoundingClientRect().top)
    const atRest = await top()

    await text.nth(1).tap()
    await expect(page.locator(PAGE_EDITOR)).toBeFocused()
    await expect(
      page.locator('[data-view-toolbar]').getByTestId('formatting-toolbar'),
    ).toHaveAttribute('data-pinned', 'true')
    const bar = await toolbar(page).boundingBox()
    expect(bar && Math.round(bar.y + bar.height)).toBe(phone.viewport.height)
    expect(await top()).toBe(atRest)
  })
})
