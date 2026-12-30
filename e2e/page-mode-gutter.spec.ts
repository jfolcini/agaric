// @real-backend
/**
 * Page mode's gutter against the mock backend: the editor's one grip,
 * on the block under the pointer, and a block's chevron, left of its text on
 * its first line, revealed as the pointer reaches the block (and kept while it walks to
 * them), with no axe violations; a drag by the grip moving its block with the
 * blocks under it, read back from the backend and again after leaving the page
 * and coming back, its drop shown where the block's text then starts and following a peer's new block; Escape, or the window losing focus, cancelling a drag; the
 * chevron's collapse, which block mode shows too; Enter and Backspace around a
 * collapsed block; and the grip's block menu, with the menu key's at the
 * caret, the keys on a focused chevron left to it, and a press beside the grip
 * putting the caret on its line.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  axeViolations,
  emitMockEvent,
  expect,
  ipc,
  readClipboard,
  test,
  waitForBoot,
} from './helpers'
import { modeSwitch, openInPageMode, openPageByTitle } from './page-mode'

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const EDITOR = '[data-testid="page-mode-editor"]'

type Row = [depth: number, text: string]

async function seedRows(page: Page, title: string, rows: readonly Row[]) {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SCOPE.space_id,
  })
  const ids: string[] = []
  const atDepth: string[] = [pageId]
  for (const [depth, content] of rows) {
    const row = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: atDepth[depth],
      index: null,
      scope: SCOPE,
    })
    atDepth[depth + 1] = row.id
    ids.push(row.id)
  }
  return { pageId, ids }
}

/** Leave the page and come back to it, which reads it from the backend again. */
async function reopen(page: Page, title: string, count: number): Promise<void> {
  await openPageByTitle(page, 'Getting Started')
  await openInPageMode(page, title, count)
}

const block = (page: Page, id: string | undefined): Locator =>
  page.locator(`${EDITOR} [data-page-block-id="${id}"]`)
/** The editor's one grip, wherever the pointer put it. */
const grip = (page: Page): Locator => page.locator('[data-page-grip]')
const chevron = (page: Page, id: string | undefined): Locator =>
  block(page, id).locator(':scope > .page-block-gutter > [data-testid="collapse-toggle"]')
const menu = (page: Page) => page.getByRole('menu', { name: 'Block actions' })

/** The page as the backend holds it: live blocks in document order, as `[text, depth]`. */
async function backend(page: Page, pageId: string): Promise<Array<[string, number]>> {
  const { blocks } = await ipc<{
    blocks: Array<{ id: string; parent_id: string; position: number; content: string | null }>
  }>(page, 'load_page_subtree', { rootBlockId: pageId, scope: SCOPE })
  const out: Array<[string, number]> = []
  const walk = (parent: string, depth: number): void => {
    for (const b of blocks
      .filter((x) => x.parent_id === parent)
      .toSorted((x, y) => x.position - y.position)) {
      out.push([b.content ?? '', depth])
      walk(b.id, depth + 1)
    }
  }
  walk(pageId, 0)
  return out
}

/** The document as shown: each block's text and depth, hidden ones included. */
const shown = (page: Page) =>
  page
    .locator(`${EDITOR} [data-page-block]`)
    .evaluateAll((els) =>
      els.map((el) => [
        el.querySelector('.page-block-content')?.textContent ?? '',
        Number(el.getAttribute('data-depth')),
      ]),
    )

/** Put the cursor at the end (or the `start`) of block `index`'s text, and focus the document. */
async function caretAtEnd(page: Page, index: number, start = false): Promise<void> {
  await page.evaluate(
    ({ selector, index: i, start: atStart }) => {
      const { editor } = document.querySelector(selector) as HTMLElement & {
        editor: {
          state: {
            doc: {
              child: (n: number) => { nodeSize: number; firstChild: { content: { size: number } } }
            }
          }
          commands: { setTextSelection: (pos: number) => boolean }
          view: { focus: () => void }
        }
      }
      let pos = 0
      for (let k = 0; k < i; k += 1) pos += editor.state.doc.child(k).nodeSize
      const length = atStart ? 0 : editor.state.doc.child(i).firstChild.content.size
      editor.commands.setTextSelection(pos + 2 + length)
      editor.view.focus()
    },
    { selector: EDITOR, index, start },
  )
  await expect(page.locator(EDITOR)).toBeFocused()
}

/** Point at block `id`, and wait for the grip to follow the pointer there. */
async function pointAt(page: Page, id: string | undefined): Promise<void> {
  await block(page, id).hover()
  await expect(block(page, id)).toHaveAttribute('data-page-grip-on', '')
}

async function center(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox()
  if (box === null) throw new Error('no box')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/**
 * Point at block `id`, press the grip there and move the pointer down or up to
 * `y`, `dx` right of where it pressed, in steps past the drag's start
 * distance, as a hand does; released unless `hold`.
 */
async function drag(
  page: Page,
  id: string | undefined,
  y: number,
  { dx = 0, hold = false } = {},
): Promise<void> {
  await pointAt(page, id)
  const from = await center(grip(page))
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x, from.y + 12, { steps: 3 })
  await page.mouse.move(from.x + dx, y, { steps: 8 })
  if (!hold) await page.mouse.up()
}

/** How far down the page the lower half of block `id` is. */
async function lowerHalf(page: Page, id: string | undefined): Promise<number> {
  const box = await block(page, id).boundingBox()
  if (box === null) throw new Error('no box')
  return box.y + box.height * 0.75
}

test.describe('page mode gutter (#5691) @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    // A drag's edge scroll, and the fades axe would read colours through.
    await page.emulateMedia({ reducedMotion: 'reduce' })
  })

  test('the grip and the chevron sit on the block under the pointer, in the frame left of its text, on its first line, and pass axe', async ({
    page,
  }) => {
    // On the middle of the line in Inter; Literata has its marks lower, on its capitals
    // (`gutter-alignment.spec.ts`).
    await page.evaluate(() => localStorage.setItem('agaric:note-font', 'inter'))
    await page.reload()
    await waitForBoot(page)
    const { ids } = await seedRows(page, 'Gutter place', [
      [0, 'parent'],
      [1, 'child'],
    ])
    await openInPageMode(page, 'Gutter place', 2)
    const box = async (locator: Locator) => {
      const at = await locator.boundingBox()
      if (at === null) throw new Error('no box')
      return { ...at, right: at.x + at.width, middle: at.y + at.height / 2 }
    }
    // The bordered frame around the text and the footer.
    const frame = await box(page.locator('[data-page-mode-surface]').locator('..'))
    const text = (id: string | undefined) => box(block(page, id).locator('.page-block-content'))

    await block(page, ids[0]).hover()
    await expect(grip(page)).toBeVisible()
    await expect(chevron(page, ids[0])).toHaveCSS('opacity', '1')
    const parentText = await text(ids[0])
    const parentGrip = await box(grip(page))
    const parentChevron = await box(chevron(page, ids[0]))
    // In the frame, the grip just left of the chevron, the chevron just clear of the text, on its line.
    expect(parentGrip.x).toBeGreaterThanOrEqual(frame.x)
    expect(parentChevron.x - parentGrip.right).toBeCloseTo(0, 0)
    expect(parentChevron.right).toBeLessThanOrEqual(parentText.x - 1.5)
    expect(Math.abs(parentGrip.middle - parentText.middle)).toBeLessThanOrEqual(1)
    expect(Math.abs(parentChevron.middle - parentText.middle)).toBeLessThanOrEqual(1)
    // A block with no chevron has its grip as far left of its text as one with a chevron.
    await block(page, ids[1]).hover()
    await expect(chevron(page, ids[1])).toHaveCount(0)
    const childText = await text(ids[1])
    await expect
      .poll(async () => (await box(grip(page))).right)
      .toBe(parentGrip.right + childText.x - parentText.x)
    expect(Math.abs((await box(grip(page))).middle - childText.middle)).toBeLessThanOrEqual(1)

    expect(await axeViolations(page, '.page-editor')).toEqual([])
  })

  test('one grip, outside the text, however many blocks: it follows the pointer and hides as the pointer leaves', async ({
    page,
  }) => {
    const rows: Row[] = Array.from({ length: 30 }, (_, i) => [0, `line ${i}`])
    const { ids } = await seedRows(page, 'Gutter one', rows)
    await openInPageMode(page, 'Gutter one', 30)

    for (const index of [0, 7, 12]) {
      const row = block(page, ids[index])
      await row.hover()
      const box = await row.boundingBox()
      if (box === null) throw new Error('no box')
      // On that block's row, wherever it was before.
      await expect
        .poll(async () => {
          const at = await grip(page).boundingBox()
          return at !== null && at.y >= box.y && at.y + at.height <= box.y + box.height
        })
        .toBe(true)
    }
    await expect(grip(page)).toHaveCount(1)
    await expect(page.locator(`${EDITOR} [data-page-grip]`)).toHaveCount(0)
    await expect(page.locator(`${EDITOR} .page-block-gutter`)).toHaveCount(0)

    await page.mouse.move(0, 0)
    await expect(grip(page)).toBeHidden()
  })

  test('a drag by the grip moves the block with the blocks under it, sideways nests it, and the moves stay', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Gutter drag', [
      [0, 'alpha'],
      [0, 'beta'],
      [1, 'beta child'],
      [0, 'gamma'],
    ])
    await openInPageMode(page, 'Gutter drag', 4)

    await drag(page, ids[1], await lowerHalf(page, ids[3]), { hold: true })
    await expect(page.getByTestId('page-drop-indicator')).toBeVisible()
    await expect(block(page, ids[2])).toHaveClass(/page-block-dragging/)
    // Not following the pointer over the blocks it passes while the drag lasts.
    await expect(grip(page)).toBeHidden()
    await page.mouse.up()

    await expect(page.getByTestId('page-drop-indicator')).toHaveCount(0)
    // The release's click is the drag's: no block menu opens.
    await expect(menu(page)).toHaveCount(0)
    await expect
      .poll(() => backend(page, pageId))
      .toEqual([
        ['alpha', 0],
        ['gamma', 0],
        ['beta', 0],
        ['beta child', 1],
      ])

    // Two indents right of where it was pressed, where it is: as deep as the block before allows.
    await drag(page, ids[3], await lowerHalf(page, ids[0]), { dx: 72 })
    await expect
      .poll(() => backend(page, pageId))
      .toEqual([
        ['alpha', 0],
        ['gamma', 1],
        ['beta', 0],
        ['beta child', 1],
      ])

    await reopen(page, 'Gutter drag', 4)
    expect(await shown(page)).toEqual([
      ['alpha', 0],
      ['gamma', 1],
      ['beta', 0],
      ['beta child', 1],
    ])
  })

  test("a drag nesting a block under a task shows the drop where the block's text then starts", async ({
    page,
  }) => {
    const { ids } = await seedRows(page, 'Gutter drop task', [
      [0, 'a task'],
      [0, 'plain'],
    ])
    await ipc(page, 'set_todo_state', { blockId: ids[0], state: 'TODO' })
    await openInPageMode(page, 'Gutter drop task', 2)
    const left = async (locator: Locator) => (await locator.boundingBox())?.x ?? Number.NaN
    const taskText = await left(block(page, ids[0]).locator('.page-block-content'))

    await pointAt(page, ids[1])
    await grip(page).hover()
    await expect(page.getByRole('tooltip')).toContainText('drag to move')

    await drag(page, ids[1], await lowerHalf(page, ids[0]), { dx: 72, hold: true })
    const bar = page.getByTestId('page-drop-indicator')
    await expect(bar).toBeVisible()
    const step = await page.evaluate(() =>
      Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue('--indent-width'),
      ),
    )
    // One indent step past the task's text, as the block's text lands, to the text's end.
    expect(await left(bar)).toBeCloseTo(taskText + step, 0)
    const right = async (locator: Locator) => {
      const box = await locator.boundingBox()
      return (box?.x ?? Number.NaN) + (box?.width ?? 0)
    }
    expect(await right(bar)).toBeCloseTo(
      await right(block(page, ids[0]).locator('.page-block-content')),
      0,
    )
    await page.mouse.up()

    await expect(block(page, ids[1])).toHaveAttribute('data-depth', '1')
    expect(await left(block(page, ids[1]).locator('.page-block-content'))).toBeCloseTo(
      taskText + step,
      0,
    )
  })

  test('Escape, or the window losing focus, cancels a drag, and the release then moves nothing', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Gutter cancel', [
      [0, 'one'],
      [0, 'two'],
    ])
    await openInPageMode(page, 'Gutter cancel', 2)

    await drag(page, ids[0], await lowerHalf(page, ids[1]), { hold: true })
    await expect(page.getByTestId('page-drop-indicator')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('page-drop-indicator')).toHaveCount(0)
    await page.mouse.up()

    // Alt+Tab with the button down: the window blurs and no release reaches the page.
    await drag(page, ids[0], await lowerHalf(page, ids[1]), { hold: true })
    await expect(page.getByTestId('page-drop-indicator')).toBeVisible()
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await expect(page.getByTestId('page-drop-indicator')).toHaveCount(0)
    await page.mouse.up()

    await expect(block(page, ids[0])).not.toHaveClass(/page-block-dragging/)
    expect(await shown(page)).toEqual([
      ['one', 0],
      ['two', 0],
    ])
    await reopen(page, 'Gutter cancel', 2)
    expect(await backend(page, pageId)).toEqual([
      ['one', 0],
      ['two', 0],
    ])
  })

  test('a block a peer adds while the pointer holds still moves the drop to where the pointer now is', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Gutter peer', [
      [0, 'one'],
      [0, 'two'],
      [0, 'three'],
    ])
    await openInPageMode(page, 'Gutter peer', 3)
    await drag(page, ids[0], await lowerHalf(page, ids[2]), { hold: true })

    // Tall enough that the pointer, over 'three' until now, is in its upper half.
    const tall = 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj'
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: tall,
      parentId: pageId,
      index: 0,
      scope: SCOPE,
    })
    await emitMockEvent(page, 'sync:complete', {
      type: 'complete',
      remote_device_id: 'device-b',
      ops_received: 1,
      ops_sent: 0,
      changed_blocks: 1,
      changed_page_ids: [pageId],
    })
    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(4)
    await page.mouse.up()

    await expect
      .poll(() => backend(page, pageId))
      .toEqual([
        ['one', 0],
        [tall, 0],
        ['two', 0],
        ['three', 0],
      ])
  })

  test('the grip and chevron stay shown while the pointer walks to them from the text', async ({
    page,
  }) => {
    const { ids } = await seedRows(page, 'Gutter walk', [
      [0, 'parent'],
      [1, 'child'],
    ])
    await openInPageMode(page, 'Gutter walk', 2)
    await page.mouse.move(0, 0)
    const text = await block(page, ids[0]).locator('.page-block-content').boundingBox()
    if (text === null) throw new Error('no box')
    await page.mouse.move(text.x + 20, text.y + 4)
    await expect(grip(page)).toBeVisible()
    const handle = await grip(page).boundingBox()
    if (handle === null) throw new Error('no box')
    const y = handle.y + handle.height / 2

    // A few pixels at a time, across the gap between the text and the gutter.
    for (let x = text.x + 20; x >= handle.x + handle.width / 2; x -= 3) {
      await page.mouse.move(x, y)
      await expect(grip(page)).toBeVisible()
      await expect(chevron(page, ids[0])).toHaveCSS('opacity', '1')
    }
    expect(await grip(page).boundingBox()).toEqual(handle)
  })

  test('the chevron collapses a block, which block mode then shows collapsed, and the other way round', async ({
    page,
  }) => {
    const { ids } = await seedRows(page, 'Gutter fold', [
      [0, 'parent'],
      [1, 'child'],
      [0, 'after'],
    ])
    await openInPageMode(page, 'Gutter fold', 3)
    await expect(block(page, ids[1])).toBeVisible()

    await block(page, ids[0]).hover()
    await chevron(page, ids[0]).click()

    await expect(block(page, ids[1])).toBeHidden()
    await expect(block(page, ids[2])).toBeVisible()
    await expect(chevron(page, ids[0])).toHaveAttribute('aria-expanded', 'false')
    await reopen(page, 'Gutter fold', 3)
    await expect(block(page, ids[1])).toBeHidden()

    await modeSwitch(page, 'Blocks').click()
    const rows = page.locator('[data-testid="sortable-block"]')
    await expect(rows).toHaveCount(2)
    await rows.first().getByTestId('collapse-toggle').click()
    await expect(rows).toHaveCount(3)

    await modeSwitch(page, 'Page').click()
    await expect(block(page, ids[1])).toBeVisible()
    await expect(chevron(page, ids[0])).toHaveAttribute('aria-expanded', 'true')
  })

  test('Enter at the end of a collapsed block adds the block after what it hides, which stays under it', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Gutter enter', [
      [0, 'parent'],
      [1, 'child'],
    ])
    await openInPageMode(page, 'Gutter enter', 2)
    await block(page, ids[0]).hover()
    await chevron(page, ids[0]).click()
    await expect(block(page, ids[1])).toBeHidden()

    await caretAtEnd(page, 0)
    await page.keyboard.press('Enter')
    await page.keyboard.type('next')

    await expect
      .poll(() => backend(page, pageId))
      .toEqual([
        ['parent', 0],
        ['child', 1],
        ['next', 0],
      ])
    await expect(block(page, ids[1])).toBeHidden()
  })

  test('Backspace at the start of the block after a collapsed block joins that block, which keeps what it hides', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Gutter backspace', [
      [0, 'parent'],
      [1, 'child'],
      [0, 'next'],
    ])
    await openInPageMode(page, 'Gutter backspace', 3)
    await block(page, ids[0]).hover()
    await chevron(page, ids[0]).click()
    await expect(block(page, ids[1])).toBeHidden()

    await caretAtEnd(page, 2, true)
    await page.keyboard.press('Backspace')
    // The cursor is where the two texts met.
    await page.keyboard.type('!')

    await expect
      .poll(() => backend(page, pageId))
      .toEqual([
        ['parent!next', 0],
        ['child', 1],
      ])
    await expect(block(page, ids[1])).toBeHidden()
    await expect(chevron(page, ids[0])).toHaveAttribute('aria-expanded', 'false')
  })

  test('a click on the grip opens the menu of the block under the pointer; the menu key opens the caret’s; a press beside the grip puts the caret on its line', async ({
    page,
  }) => {
    const { ids } = await seedRows(page, 'Gutter menu', [
      [0, 'first'],
      [0, 'second'],
    ])
    await openInPageMode(page, 'Gutter menu', 2)
    await caretAtEnd(page, 0)

    await pointAt(page, ids[1])
    await grip(page).click()
    await expect(menu(page)).toBeVisible()
    await menu(page).getByRole('menuitem', { name: 'Copy as' }).click()
    await menu(page).getByRole('menuitem', { name: 'Block reference' }).click()
    await expect.poll(() => readClipboard(page)).toBe(`((${ids[1]}))`)
    await expect(menu(page)).toHaveCount(0)

    // No tab stop: the keys open the menu at the caret, whichever block the grip is on.
    await expect(grip(page)).toHaveAttribute('tabindex', '-1')
    await caretAtEnd(page, 0)
    await block(page, ids[1]).hover()
    await page.keyboard.press('Shift+F10')
    await menu(page).getByRole('menuitem', { name: 'Copy as' }).click()
    await menu(page).getByRole('menuitem', { name: 'Block reference' }).click()
    await expect.poll(() => readClipboard(page)).toBe(`((${ids[0]}))`)
    await expect(page.locator(EDITOR)).toBeFocused()

    // In the second block's lane, left of where the grip sits on it, inside the frame.
    await pointAt(page, ids[1])
    const second = await block(page, ids[1]).boundingBox()
    const handle = await grip(page).boundingBox()
    if (second === null || handle === null) throw new Error('no box')
    await page.mouse.click(handle.x - 2, second.y + second.height / 2)
    await page.keyboard.type('!')
    expect(await shown(page)).toEqual([
      ['first', 0],
      ['!second', 0],
    ])
  })

  test('a focused chevron folds on Enter and Space and keeps the focus; Tab and Shift+Tab on it move the focus, not the cursor’s block', async ({
    page,
  }) => {
    const { ids } = await seedRows(page, 'Gutter keys', [
      [0, 'one'],
      [0, 'two'],
      [1, 'child'],
    ])
    await openInPageMode(page, 'Gutter keys', 3)
    const layout = [
      ['one', 0],
      ['two', 0],
      ['child', 1],
    ]

    await chevron(page, ids[1]).focus()
    await page.keyboard.press('Enter')
    await expect(block(page, ids[2])).toBeHidden()
    await expect(chevron(page, ids[1])).toBeFocused()
    await page.keyboard.press('Space')
    await expect(block(page, ids[2])).toBeVisible()
    await expect(chevron(page, ids[1])).toBeFocused()

    // With the cursor in "two", the editor's Tab would indent it under "one", and its
    // Shift+Tab would do nothing; with it in "child", Shift+Tab would outdent that.
    await caretAtEnd(page, 1)
    await chevron(page, ids[1]).focus()
    await page.keyboard.press('Tab')
    await expect(chevron(page, ids[1])).not.toBeFocused()
    await caretAtEnd(page, 2)
    await chevron(page, ids[1]).focus()
    await page.keyboard.press('Shift+Tab')
    await expect(chevron(page, ids[1])).not.toBeFocused()
    expect(await shown(page)).toEqual(layout)
  })
})
