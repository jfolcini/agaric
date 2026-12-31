// @real-backend
/**
 * Page mode against the mock backend, on a 200-block page: the page as
 * one document, its keys, its continuous save read back from the backend, undo
 * restoring a deleted block by id, page-level undo by block and of a restore, the switch back to
 * blocks, and axe. Then
 * what keeps the page whole: changes made elsewhere (an edit, a block created,
 * moved or deleted, one deleted while typed in), cut and paste as a move,
 * paragraphs pasted from outside, Shift+Tab as block mode's, and the text saved
 * before an export and before leaving. A new page taking typing at once. Then
 * what behaves as block mode: chips, the `[[`, `#` and `((` pickers, the switch
 * and its shortcut from a block being edited, and the slash menu and `::` and
 * `{{` pickers.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeDialog,
  activeSuggestionList,
  activeSuggestionPopup,
  axeViolations,
  blurEditors,
  emitMockEvent,
  expect,
  focusBlockById,
  getInvokeCalls,
  installIpcRecorder,
  ipc,
  navigateToView,
  readClipboard,
  reopenPage,
  replaceEditorText,
  runAxe,
  selectEditorRange,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'
import { modeSwitch, openInPageMode, openPageByTitle } from './page-mode'

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const EDITOR = '[data-testid="page-mode-editor"]'
/** A 1×1 PNG, enough for the browser to decode as an image. */
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
/** The mock's seeded `work` tag (`src/lib/tauri-mock/seed.ts`). */
const SEED_TAG_WORK = SEED_IDS.TAG_WORK
/** The mock's seeded first block of Getting Started. */
const SEED_BLOCK_GS_1 = SEED_IDS.BLOCK_GS_1

interface MockWindow {
  __TAURI_INTERNALS__: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> }
}

interface Seeded {
  pageId: string
  /** Block ids in document order. */
  ids: string[]
}

/**
 * A page titled `title` holding `count` blocks, `block 0` … `block N`; every
 * fifth block sits under the one before it.
 */
async function seedPage(page: Page, title: string, count: number): Promise<Seeded> {
  return page.evaluate(
    async ({ title: t, count: n, scope }) => {
      const call = (cmd: string, args: Record<string, unknown>) =>
        (window as unknown as MockWindow).__TAURI_INTERNALS__.invoke(cmd, args)
      const pageId = (await call('create_page_in_space', {
        parentId: null,
        content: t,
        spaceId: scope.space_id,
      })) as string
      const nested = (i: number) => i % 5 === 4
      const top = (await call('create_blocks_batch', {
        specs: Array.from({ length: n }, (_, i) => i)
          .filter((i) => !nested(i))
          .map((i) => ({
            blockType: 'content',
            content: `block ${i}`,
            parentId: pageId,
            position: null,
          })),
      })) as { blocks: Array<{ id: string; content: string }> }
      const byText = new Map(top.blocks.map((b) => [b.content, b.id]))
      const children = (await call('create_blocks_batch', {
        specs: Array.from({ length: n }, (_, i) => i)
          .filter(nested)
          .map((i) => ({
            blockType: 'content',
            content: `block ${i}`,
            parentId: byText.get(`block ${i - 1}`),
            position: null,
          })),
      })) as { blocks: Array<{ id: string; content: string }> }
      for (const b of children.blocks) byText.set(b.content, b.id)
      return {
        pageId,
        ids: Array.from({ length: n }, (_, i) => byText.get(`block ${i}`) as string),
      }
    },
    { title, count, scope: SCOPE },
  )
}

interface DocBlock {
  id: string
  depth: number
  text: string
}

/** The page-mode document as shown: each block's id, depth and text, without its badge or chips. */
function shown(page: Page): Promise<DocBlock[]> {
  return page.locator(`${EDITOR} [data-page-block]`).evaluateAll((els) =>
    els.map((el) => ({
      id: el.getAttribute('data-page-block-id') ?? '',
      depth: Number(el.getAttribute('data-depth')),
      text: el.querySelector('.page-block-content')?.textContent ?? '',
    })),
  )
}

/** The page as the backend holds it now: live blocks in document order, with depth. */
async function backend(page: Page, pageId: string): Promise<DocBlock[]> {
  const { blocks } = await ipc<{
    blocks: Array<{ id: string; parent_id: string; position: number; content: string | null }>
  }>(page, 'load_page_subtree', { rootBlockId: pageId, scope: SCOPE })
  const children = new Map<string, typeof blocks>()
  for (const b of blocks) children.set(b.parent_id, [...(children.get(b.parent_id) ?? []), b])
  const out: DocBlock[] = []
  const walk = (parent: string, depth: number): void => {
    for (const b of (children.get(parent) ?? []).toSorted((x, y) => x.position - y.position)) {
      out.push({ id: b.id, depth, text: b.content ?? '' })
      walk(b.id, depth + 1)
    }
  }
  walk(pageId, 0)
  return out
}

/** Put the cursor `offset` characters into block `index`'s text, and focus the document. */
async function caret(page: Page, index: number, offset: number | 'end'): Promise<void> {
  await page.evaluate(
    ({ selector, index: i, offset: o }) => {
      const dom = document.querySelector(selector) as HTMLElement & {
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
      const { editor } = dom
      let pos = 0
      for (let k = 0; k < i; k += 1) pos += editor.state.doc.child(k).nodeSize
      const length = editor.state.doc.child(i).firstChild.content.size
      editor.commands.setTextSelection(pos + 2 + (o === 'end' ? length : o))
      editor.view.focus()
      // ProseMirror puts its own selection back 20 ms after a focus if the DOM's
      // differs (`editHandlers.focus`). Keys sent at machine speed starve that
      // timer past a later arrow, whose move it then undoes. A 20 ms timer set
      // after the focus runs after ProseMirror's.
      return new Promise((resolve) => setTimeout(resolve, 20))
    },
    { selector: EDITOR, index, offset },
  )
  await expect(page.locator(EDITOR)).toBeFocused()
}

/** The block the cursor is in, and how far into its text. */
function cursor(page: Page): Promise<{ index: number; offset: number }> {
  return page.evaluate((selector) => {
    const { editor } = document.querySelector(selector) as HTMLElement & {
      editor: {
        state: { selection: { $from: { index: (d: number) => number; parentOffset: number } } }
      }
    }
    const { $from } = editor.state.selection
    return { index: $from.index(0), offset: $from.parentOffset }
  }, EDITOR)
}

test.describe('page mode (#5691) @editor @pages', () => {
  let seeded: Seeded

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    seeded = await seedPage(page, 'Page mode spike', 200)
    await openInPageMode(page, 'Page mode spike', 200)
  })

  test('shows the 200 blocks as one document, nested as they are, with no axe violations', async ({
    page,
  }) => {
    const blocks = await shown(page)
    expect(blocks.map((b) => b.id)).toEqual(seeded.ids)
    expect(blocks.filter((b) => b.depth === 1)).toHaveLength(40)
    expect(blocks[4]).toEqual({ id: seeded.ids[4], depth: 1, text: 'block 4' })
    await expect(modeSwitch(page, 'Page')).toHaveAttribute('aria-checked', 'true')

    // The switch may sit in the app header, outside the page's own column.
    for (const selector of ['.page-editor', '[role="radiogroup"]']) {
      const { violations } = await runAxe(page, selector)
      expect(violations.map((v) => ({ id: v.id, count: v.nodes.length }))).toEqual([])
    }
  })

  test('typing saves after a pause, and only the block typed in', async ({ page }) => {
    await installIpcRecorder(page)
    await caret(page, 10, 'end')

    await page.keyboard.type(' more', { delay: 30 })

    await expect
      .poll(async () => (await backend(page, seeded.pageId))[10]?.text)
      .toBe('block 10 more')
    expect(await getInvokeCalls(page, 'edit_block')).toEqual([
      { blockId: seeded.ids[10], toText: 'block 10 more', baseText: 'block 10' },
    ])
  })

  test('Enter, Tab, Shift+Tab and Backspace each reach the backend', async ({ page }) => {
    await caret(page, 20, 3)
    await page.keyboard.press('Enter')
    const split = (await shown(page))[21] as DocBlock
    expect(split.text).toBe('ck 20')
    await expect
      .poll(async () => (await backend(page, seeded.pageId)).slice(20, 22))
      .toEqual([
        { id: seeded.ids[20], depth: 0, text: 'blo' },
        { id: split.id, depth: 0, text: 'ck 20' },
      ])

    await page.keyboard.press('Tab')
    await expect.poll(async () => (await backend(page, seeded.pageId))[21]?.depth).toBe(1)
    await page.keyboard.press('Shift+Tab')
    await expect.poll(async () => (await backend(page, seeded.pageId))[21]?.depth).toBe(0)

    await caret(page, 21, 0)
    await page.keyboard.press('Backspace')
    await expect
      .poll(async () => (await backend(page, seeded.pageId)).slice(20, 22).map((b) => b.id))
      .toEqual([seeded.ids[20], seeded.ids[21]])
    expect((await backend(page, seeded.pageId))[20]?.text).toBe('block 20')
  })

  test('arrows move the cursor across blocks', async ({ page }) => {
    await caret(page, 0, 'end')

    // ProseMirror reads a native caret move on the next `selectionchange`.
    await page.keyboard.press('ArrowDown')
    await expect.poll(async () => (await cursor(page)).index).toBe(1)
    await page.keyboard.press('End')
    await expect.poll(() => cursor(page)).toEqual({ index: 1, offset: 'block 1'.length })
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => cursor(page)).toEqual({ index: 2, offset: 0 })
    await page.keyboard.press('ArrowUp')
    await expect.poll(async () => (await cursor(page)).index).toBe(1)
  })

  test('an undo that brings back a deleted block restores it by its id', async ({ page }) => {
    await installIpcRecorder(page)
    await caret(page, 31, 0)
    await page.keyboard.press('Backspace')
    await expect
      .poll(async () => (await backend(page, seeded.pageId)).map((b) => b.id))
      .not.toContain(seeded.ids[31])

    await page.keyboard.press('Control+z')

    await expect
      .poll(async () => (await backend(page, seeded.pageId)).slice(30, 32))
      .toEqual([
        { id: seeded.ids[30], depth: 0, text: 'block 30' },
        { id: seeded.ids[31], depth: 0, text: 'block 31' },
      ])
    expect(await getInvokeCalls(page, 'restore_block')).toEqual([
      expect.objectContaining({ blockId: seeded.ids[31] }),
    ])
    expect(await getInvokeCalls(page, 'create_block')).toEqual([])
  })

  test('a page-level Ctrl+Z after leaving page mode takes back the restore, not the delete before it', async ({
    page,
  }) => {
    await caret(page, 31, 0)
    await page.keyboard.press('Backspace')
    await expect
      .poll(async () => (await backend(page, seeded.pageId)).map((b) => b.id))
      .not.toContain(seeded.ids[31])
    await page.keyboard.press('Control+z')
    await expect
      .poll(async () => (await backend(page, seeded.pageId)).map((b) => b.id))
      .toContain(seeded.ids[31])

    // The editor's own history goes with it; only the page's undo stack is left. By the shortcut:
    // the button is at the top of the page, and the switch keeps what is on screen in place.
    await page.locator(EDITOR).getByText('block 31', { exact: true }).scrollIntoViewIfNeeded()
    await page.keyboard.press('Control+Shift+M')
    await expect(page.getByText('block 31', { exact: true })).toBeVisible()
    // Block mode puts its editor on the block the cursor was in, a moment after it shows.
    await expect(
      page.locator('[data-testid="block-editor"] [contenteditable="true"]'),
    ).toBeFocused()
    await blurEditors(page)
    await page.keyboard.press('Control+z')

    await expect(page.getByText('block 30block 31', { exact: true })).toBeVisible()
    expect((await backend(page, seeded.pageId)).slice(30, 32).map((b) => b.text)).toEqual([
      'block 30block 31',
      'block 32',
    ])
  })

  test('a page-level Ctrl+Z takes back the last block typed in, not the one left before it', async ({
    page,
  }) => {
    await caret(page, 10, 'end')
    await page.keyboard.type(' A')
    // Leaving the block saves it, with the cursor already in the next one.
    await page.keyboard.press('ArrowDown')
    await expect.poll(async () => (await backend(page, seeded.pageId))[10]?.text).toBe('block 10 A')
    await page.keyboard.press('End')
    await page.keyboard.type(' B')
    await expect.poll(async () => (await backend(page, seeded.pageId))[11]?.text).toBe('block 11 B')

    await blurEditors(page)
    await page.keyboard.press('Control+z')
    await expect(page.getByLabel('Notifications F8').getByText(/Und(one|id)/)).toBeVisible()
    await reopenPage(page, 'Page mode spike')

    await expect(page.getByText('block 10 A', { exact: true })).toBeVisible()
    expect((await backend(page, seeded.pageId)).slice(10, 12).map((b) => b.text)).toEqual([
      'block 10 A',
      'block 11',
    ])
  })

  test('a peer’s edit shows in place, outside undo, and the cursor stays put', async ({ page }) => {
    await caret(page, 5, 3)
    await page.keyboard.type('X')
    await expect.poll(async () => (await backend(page, seeded.pageId))[5]?.text).toBe('bloXck 5')

    await ipc(page, 'edit_block', { blockId: seeded.ids[7], toText: 'block 7, from a peer' })
    await emitMockEvent(page, 'sync:complete', {
      type: 'complete',
      remote_device_id: 'device-b',
      ops_received: 1,
      ops_sent: 0,
      changed_blocks: 1,
      changed_page_ids: [seeded.pageId],
    })

    await expect(page.locator(`[data-page-block-id="${seeded.ids[7]}"]`)).toHaveText(
      'block 7, from a peer',
    )
    expect(await cursor(page)).toEqual({ index: 5, offset: 4 })

    await page.keyboard.press('Control+z')
    await expect(page.locator(`[data-page-block-id="${seeded.ids[5]}"]`)).toHaveText('block 5')
    await expect(page.locator(`[data-page-block-id="${seeded.ids[7]}"]`)).toHaveText(
      'block 7, from a peer',
    )
    await expect.poll(async () => (await backend(page, seeded.pageId))[5]?.text).toBe('block 5')
    expect((await backend(page, seeded.pageId))[7]?.text).toBe('block 7, from a peer')
  })

  test('switching back to blocks saves the text typed just before', async ({ page }) => {
    await caret(page, 2, 'end')
    await page.keyboard.type(' typed')

    await modeSwitch(page, 'Blocks').click()

    // Block mode opens with the block the cursor was in being edited.
    await expect(page.locator('[data-testid="block-editor"] [contenteditable="true"]')).toHaveText(
      'block 2 typed',
    )
    await expect(modeSwitch(page, 'Blocks')).toHaveAttribute('aria-checked', 'true')
    expect((await backend(page, seeded.pageId))[2]?.text).toBe('block 2 typed')
  })
})

/** A page titled `title` holding `rows` (`[depth, text]`), in order; resolves its id and the blocks' ids. */
async function seedRows(
  page: Page,
  title: string,
  rows: ReadonlyArray<[number, string]>,
): Promise<Seeded> {
  return page.evaluate(
    async ({ title: t, rows: r, scope }) => {
      const call = (cmd: string, args: Record<string, unknown>) =>
        (window as unknown as MockWindow).__TAURI_INTERNALS__.invoke(cmd, args)
      const pageId = (await call('create_page_in_space', {
        parentId: null,
        content: t,
        spaceId: scope.space_id,
      })) as string
      const ids: string[] = []
      const atDepth: string[] = []
      for (const [depth, content] of r) {
        const parentId = depth === 0 ? pageId : atDepth[depth - 1]
        const row = (await call('create_block', {
          blockType: 'content',
          content,
          parentId,
          index: null,
          scope,
        })) as { id: string }
        atDepth[depth] = row.id
        ids.push(row.id)
      }
      return { pageId, ids }
    },
    { title, rows, scope: SCOPE },
  )
}

/** What a sync that changed `pageId` tells the app, as `sync-events` delivers it. */
async function syncedPage(page: Page, pageId: string): Promise<void> {
  await emitMockEvent(page, 'sync:complete', {
    type: 'complete',
    remote_device_id: 'device-b',
    ops_received: 1,
    ops_sent: 0,
    changed_blocks: 1,
    changed_page_ids: [pageId],
  })
}

/** The Journal's Agenda lists the open task whose text is `text`, from the backend's task column. */
async function expectInAgenda(page: Page, text: string): Promise<void> {
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Agenda view' }).click()
  await expect(page.getByTestId('agenda-results-item').filter({ hasText: text })).toHaveCount(1)
}

/**
 * Reopen `title` in page mode until `ready` holds: a view the materializer keeps (`tags_cache`,
 * `agenda_cache`, inline tag refs) catches up in the background, and a panel that read before it
 * shows the old answer until it is mounted again.
 */
async function reopenUntil(
  page: Page,
  title: string,
  count: number,
  ready: () => Promise<void>,
): Promise<void> {
  await expect(async () => {
    await openPageByTitle(page, 'Getting Started')
    await openInPageMode(page, title, count)
    await ready()
  }).toPass()
}

/** Select from block `from`'s start to block `to`'s start (or end), as a drag would. */
async function selectBlocks(page: Page, from: number, to: number, toEnd = false): Promise<void> {
  await page.evaluate(
    ({ selector, from: f, to: t, toEnd: end }) => {
      const { editor } = document.querySelector(selector) as HTMLElement & {
        editor: {
          state: { doc: { child: (n: number) => { nodeSize: number; textContent: string } } }
          commands: { setTextSelection: (range: { from: number; to: number }) => boolean }
          view: { focus: () => void }
        }
      }
      const start = (i: number) => {
        let pos = 0
        for (let k = 0; k < i; k += 1) pos += editor.state.doc.child(k).nodeSize
        return pos + 2
      }
      const toPos = start(t) + (end ? editor.state.doc.child(t).textContent.length : 0)
      editor.commands.setTextSelection({ from: start(f), to: toPos })
      editor.view.focus()
    },
    { selector: EDITOR, from, to, toEnd },
  )
}

/** Paste `text` from outside the app: a clipboard holding only plain text. */
async function pasteFromOutside(page: Page, text: string): Promise<void> {
  await page.locator(EDITOR).evaluate((dom, plain) => {
    const data = new DataTransfer()
    data.setData('text/plain', plain)
    dom.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    )
  }, text)
}

test.describe('page mode keeps the page whole (#5691) @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a block a peer created, moved or deleted shows that way, and saves nothing back', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Peers change it', [
      [0, 'alpha'],
      [0, 'beta'],
      [0, 'gamma'],
      [0, 'delta'],
    ])
    await openInPageMode(page, 'Peers change it', 4)

    const created = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content: 'from a peer',
      parentId: pageId,
      index: 1,
      scope: SCOPE,
    })
    await ipc(page, 'move_block', { blockId: ids[0], newParentId: ids[3], newIndex: 0 })
    await ipc(page, 'delete_block', { blockId: ids[2] })
    await syncedPage(page, pageId)

    await expect
      .poll(() => shown(page))
      .toEqual([
        { id: created.id, depth: 0, text: 'from a peer' },
        { id: ids[1], depth: 0, text: 'beta' },
        { id: ids[3], depth: 0, text: 'delta' },
        { id: ids[0], depth: 1, text: 'alpha' },
      ])
    await installIpcRecorder(page)
    await caret(page, 0, 'end')
    await page.keyboard.type('!')
    await expect.poll(async () => (await backend(page, pageId))[0]?.text).toBe('from a peer!')
    expect(await backend(page, pageId)).toEqual(await shown(page))
    for (const cmd of ['create_block', 'move_block', 'delete_block', 'restore_block']) {
      expect(await getInvokeCalls(page, cmd)).toEqual([])
    }
  })

  // The save sends the text page mode last knew the block held, and
  // the backend replays what was typed on the text the peer left.
  test('a block a peer edited while typed in keeps both edits, and shows them', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Both edit it', [
      [0, 'alpha'],
      [0, 'beta'],
    ])
    await openInPageMode(page, 'Both edit it', 2)
    await caret(page, 0, 'end')

    // Inside the save's pause: the typed key is not saved when the peer's edit lands.
    await page.keyboard.type('!')
    await ipc(page, 'edit_block', { blockId: ids[0], toText: 'Peer: alpha' })
    await syncedPage(page, pageId)

    await expect.poll(async () => (await backend(page, pageId))[0]?.text).toBe('Peer: alpha!')
    // The document takes the peer's edit with the next reload, and a key typed then keeps it.
    await syncedPage(page, pageId)
    await expect.poll(async () => (await shown(page))[0]?.text).toBe('Peer: alpha!')
    await page.keyboard.type('?')
    await expect.poll(async () => (await backend(page, pageId))[0]?.text).toBe('Peer: alpha!?')
  })

  test('a block deleted elsewhere while typed in keeps the text, as a new block, and says so', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Deleted under me', [
      [0, 'alpha'],
      [0, 'beta'],
    ])
    await openInPageMode(page, 'Deleted under me', 2)
    await caret(page, 1, 'end')

    await page.keyboard.type(' typed')
    await ipc(page, 'delete_block', { blockId: ids[1] })
    await syncedPage(page, pageId)

    await expect(
      page.getByText(
        'A block you were editing was deleted elsewhere. Your text is kept as a new block.',
      ),
    ).toBeVisible()
    await expect
      .poll(async () => (await backend(page, pageId)).map((b) => b.text))
      .toEqual(['alpha', 'beta typed'])
    const kept = (await backend(page, pageId))[1]
    expect(kept?.id).not.toBe(ids[1])
    expect((await shown(page))[1]).toEqual(kept)
  })

  test('cut and paste moves blocks: their ids, and a reference to one, survive', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Cut and paste', [
      [0, 'alpha'],
      [0, 'beta'],
      [0, 'gamma'],
      [0, 'delta'],
    ])
    await ipc(page, 'edit_block', { blockId: ids[3], toText: `see ((${ids[1]}))` })
    await openInPageMode(page, 'Cut and paste', 4)
    await installIpcRecorder(page)

    await selectBlocks(page, 1, 2)
    await page.keyboard.press('Control+x')
    await expect
      .poll(async () => (await shown(page)).map((b) => b.text))
      .toEqual(['alpha', 'gamma', expect.stringContaining('see')])
    await caret(page, 0, 0)
    await page.keyboard.press('Control+v')

    await expect
      .poll(async () => (await backend(page, pageId)).map((b) => [b.id, b.text]))
      .toEqual([
        [ids[1], 'beta'],
        [ids[0], 'alpha'],
        [ids[2], 'gamma'],
        [ids[3], `see ((${ids[1]}))`],
      ])
    expect(await getInvokeCalls(page, 'create_block')).toEqual([])
    await expect(page.locator(`${EDITOR} [data-testid="block-ref-chip"]`)).toHaveText('beta')
  })

  const seedLiteralMarkers = async (page: Page) => {
    const { pageId, ids } = await seedRows(page, 'Literal markers', [
      [0, 'alpha'],
      [0, '[x] means unknown'],
      [0, 'key:: value'],
      [0, 'a real task'],
      [0, 'omega'],
    ])
    await ipc(page, 'set_todo_state', { blockId: ids[3], state: 'DOING' })
    const states = () =>
      Promise.all(
        ids.map(
          async (blockId) =>
            (await ipc<{ todo_state: string | null }>(page, 'get_block', { blockId })).todo_state,
        ),
      )
    const stored = async () =>
      (await backend(page, pageId)).map((b) => [b.id, b.text.replaceAll('\\', '')])
    // Leaving the page commits what was typed, and coming back waits for that save.
    const reopen = async () => {
      await openPageByTitle(page, 'Getting Started')
      await openInPageMode(page, 'Literal markers', 5)
    }
    const before = await stored()
    await openInPageMode(page, 'Literal markers', 5)
    return { before, stored, states, reopen }
  }

  test('blocks starting with a literal marker keep it, and a task its state, when a cut is undone', async ({
    page,
  }) => {
    const { before, stored, states, reopen } = await seedLiteralMarkers(page)

    await selectBlocks(page, 1, 4)
    await page.keyboard.press('Control+x')
    await expect.poll(stored).toEqual([before[0], before[4]])
    await page.keyboard.press('Control+z')
    await expect.poll(stored).toEqual(before)
    await reopen()
    expect(await stored()).toEqual(before)
    expect(await states()).toEqual([null, null, null, 'DOING', null])
  })

  test('blocks starting with a literal marker keep it, and a task its state, when a cut is pasted', async ({
    page,
  }) => {
    const { before, stored, states, reopen } = await seedLiteralMarkers(page)
    const [alpha, literal, line, task, omega] = before

    await selectBlocks(page, 1, 4)
    await page.keyboard.press('Control+x')
    await expect.poll(stored).toEqual([alpha, omega])
    await caret(page, 0, 0)
    await page.keyboard.press('Control+v')
    await expect.poll(stored).toEqual([literal, line, task, alpha, omega])

    await reopen()
    expect(await stored()).toEqual([literal, line, task, alpha, omega])
    expect(await states()).toEqual([null, null, null, 'DOING', null])
  })

  test('paragraphs pasted from outside become blocks, at the depth pasted into', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Pasted from outside', [
      [0, 'alpha'],
      [1, 'beta'],
    ])
    await openInPageMode(page, 'Pasted from outside', 2)
    await caret(page, 1, 'end')

    await pasteFromOutside(page, 'one\n\ntwo\nthree')

    await expect
      .poll(async () => (await backend(page, pageId)).map((b) => [b.depth, b.text]))
      .toEqual([
        [0, 'alpha'],
        [1, 'beta'],
        [1, 'one'],
        [1, 'two\nthree'],
      ])
    expect((await backend(page, pageId))[1]?.id).toBe(ids[1])
  })

  test('Shift+Tab moves a block out past the blocks after it, as block mode does', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Out past siblings', [
      [0, 'parent'],
      [1, 'first child'],
      [1, 'second child'],
    ])
    await openInPageMode(page, 'Out past siblings', 3)
    await caret(page, 1, 2)

    await page.keyboard.press('Shift+Tab')

    await expect
      .poll(async () => (await backend(page, pageId)).map((b) => [b.id, b.depth]))
      .toEqual([
        [ids[0], 0],
        [ids[2], 1],
        [ids[1], 0],
      ])
    expect(await cursor(page)).toEqual({ index: 2, offset: 2 })
  })

  test('text typed just before an export is in it, and text typed before leaving is saved', async ({
    page,
  }) => {
    const { pageId } = await seedRows(page, 'Export and leave', [[0, 'alpha']])
    await openInPageMode(page, 'Export and leave', 1)
    await caret(page, 0, 'end')

    await page.keyboard.type(' exported')
    await page.keyboard.press('Control+Shift+E')
    await expect.poll(() => readClipboard(page)).toContain('alpha exported')

    await page.keyboard.type(' left')
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Tags', exact: true })
      .click()
    await expect
      .poll(async () => (await backend(page, pageId))[0]?.text)
      .toBe('alpha exported left')
  })
})

test.describe('a new page in page mode (#5691) @editor @pages', () => {
  test('New page, a title and Enter: typing goes into the page, and stays', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('agaric-edit-mode', 'page'))
    await waitForBoot(page)

    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'New page', exact: true })
      .click()
    const title = page
      .getByTestId('new-page-dialog')
      .getByRole('textbox', { name: 'New page title' })
    await expect(title).toBeFocused()
    await title.fill('Fresh in page mode')
    await title.press('Enter')
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Fresh in page mode')
    await expect(page.locator(EDITOR)).toBeFocused()

    // `?` included: away from the document it opens the shortcuts dialog.
    await page.keyboard.type('First line?')

    await expect(page.getByRole('dialog')).toHaveCount(0)
    const pages = await ipc<Array<{ id: string; content: string | null }>>(
      page,
      'list_all_pages_in_space',
      { scope: SCOPE, tagIds: null },
    )
    const pageId = pages.find((p) => p.content === 'Fresh in page mode')?.id as string
    await expect
      .poll(async () => (await backend(page, pageId)).map((b) => b.text))
      .toEqual(['First line?'])
    // Escape leaves the text for the box around it; the palette's Ctrl+K must not reach the text.
    await page.keyboard.press('Escape')
    await expect(page.locator(EDITOR)).not.toBeFocused()
    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, 'Fresh in page mode')
    await expect(page.locator(EDITOR)).toHaveText('First line?')
  })
})

test.describe('page mode behaves as block mode (#5691) @editor @pages @attachments @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a page link chip opens its page, and a reference to a block here moves the cursor to it', async ({
    page,
  }) => {
    const target = await seedRows(page, 'Chip target', [[0, 'over there']])
    const { ids } = await seedRows(page, 'Chips', [
      [0, `go to [[${target.pageId}]]`],
      [0, 'middle'],
      [0, 'the referenced one'],
    ])
    await ipc(page, 'edit_block', { blockId: ids[1], toText: `see ((${ids[2]}))` })
    await openInPageMode(page, 'Chips', 3)

    await page.locator(`${EDITOR} [data-testid="block-ref-chip"]`).dispatchEvent('click')
    await expect.poll(async () => (await cursor(page)).index).toBe(2)

    await page.locator(`${EDITOR} [data-testid="block-link-chip"]`).dispatchEvent('click')
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Chip target')
  })

  test('the [[, # and (( pickers insert chips, which save as block mode writes them', async ({
    page,
  }) => {
    const target = await seedRows(page, 'Picked page', [[0, 'x']])
    const { pageId, ids } = await seedRows(page, 'Pickers', [
      [0, 'one'],
      [0, 'the block to pick'],
    ])
    await openInPageMode(page, 'Pickers', 2)
    await caret(page, 0, 'end')

    // Enter picks the first item once the query's results are in: the real backend answers the
    // `((` search from its FTS index, which a block only just made can still be missing from.
    // The rows can be an earlier key's, and what is typed before the answer drops the pick.
    const pick = async (typed: string, first: string) => {
      await page.keyboard.type(typed)
      await expect(activeSuggestionList(page).getByRole('option').first()).toContainText(first)
      await page.keyboard.press('Enter')
      await expect(activeSuggestionPopup(page)).toBeHidden()
    }
    await pick(' [[Picked pa', 'Picked page')
    await pick(' #work', 'work')
    await pick(' ((block to pi', 'the block to pick')

    await expect
      .poll(async () => (await backend(page, pageId))[0]?.text)
      .toBe(`one [[${target.pageId}]] #[${SEED_TAG_WORK}] ((${ids[1]}))`)
  })

  test('a #name typed and left for the next block becomes the tag, and stays one', async ({
    page,
  }) => {
    // axe reads colours, which a fade in progress makes wrong.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const { pageId, ids } = await seedRows(page, 'Typed tags', [
      [0, 'one'],
      [0, 'two'],
    ])
    await openInPageMode(page, 'Typed tags', 2)
    await caret(page, 0, 'end')

    await page.keyboard.type(' #newtag')
    await expect(activeSuggestionPopup(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(activeSuggestionPopup(page)).toBeHidden()
    await page.keyboard.press('ArrowDown')
    await expect.poll(async () => (await cursor(page)).index).toBe(1)

    const chip = page.locator(
      `${EDITOR} [data-page-block-id="${ids[0]}"] [data-testid="tag-ref-chip"]`,
    )
    await expect(chip).toHaveText('newtag')
    const tags = await ipc<Array<{ tag_id: string; name: string }>>(
      page,
      'list_all_tags_in_space',
      { scope: SCOPE },
    )
    const tagId = tags.find((tag) => tag.name === 'newtag')?.tag_id
    expect((await backend(page, pageId))[0]?.text).toBe(`one #[${tagId}]`)

    // Escape leaves the text for the box around it; the palette's Ctrl+K must not reach the text.
    await page.keyboard.press('Escape')
    await expect(page.locator(EDITOR)).not.toBeFocused()
    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, 'Typed tags')
    await expect(page.locator('.page-editor [data-testid="tag-ref-chip"]')).toHaveText('newtag')
    expect(await axeViolations(page, '.page-editor')).toEqual([])

    // The Tags list reads `tags_cache`, which the materializer fills in the background, and the
    // tag's page lists the block the tag was typed in.
    await expect(async () => {
      await navigateToView(page, 'Journal')
      await navigateToView(page, 'Tags')
      await expect(page.getByTestId('tag-item-newtag')).toBeVisible({ timeout: 2_000 })
    }).toPass()
    await page.getByTestId('tag-item-newtag').click()
    await expect(page.locator(`[data-backlink-item="${ids[0]}"]`)).toBeVisible()
  })

  // A press on the switch keeps the focus in the block being edited: its text is
  // saved, and page mode opens with the cursor where it was in that block.
  test('Page pressed while a block is edited opens page mode with the cursor in that block', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Switch while editing', [
      [0, 'one'],
      [0, 'two'],
    ])
    await openPageByTitle(page, 'Switch while editing')
    await focusBlockById(page, ids[1] as string)
    await replaceEditorText(page, 'two edited')

    await modeSwitch(page, 'Page').click()

    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(2)
    await expect(page.locator(EDITOR)).toBeFocused()
    await expect.poll(() => cursor(page)).toEqual({ index: 1, offset: 'two edited'.length })
    await page.keyboard.type(' x')
    await expect.poll(async () => (await backend(page, pageId))[1]?.text).toBe('two edited x')
  })

  // The shortcut leaves the block focused: within the idle commit its text reaches the
  // backend, but not the page store page mode opens on, unless the switch commits it there
  // first.
  test('Ctrl+Shift+M pressed just after typing opens page mode on that text, which stays', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Shortcut while typing', [
      [0, 'one'],
      [0, 'two'],
    ])
    await openPageByTitle(page, 'Shortcut while typing')
    await focusBlockById(page, ids[1] as string)
    await page.keyboard.press('End')
    await page.keyboard.type(' typed')

    await page.keyboard.press('Control+Shift+M')

    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(2)
    await expect.poll(async () => (await shown(page))[1]?.text).toBe('two typed')
    // The block's first page-mode edit writes over what page mode opened on.
    await expect.poll(() => cursor(page)).toEqual({ index: 1, offset: 'two typed'.length })
    await expect(page.locator(EDITOR)).toBeFocused()
    await page.keyboard.type(' x')
    await expect.poll(async () => (await backend(page, pageId))[1]?.text).toBe('two typed x')
    // Escape leaves the text for the box around it; the palette's Ctrl+K must not reach the text.
    await page.keyboard.press('Escape')
    await expect(page.locator(EDITOR)).not.toBeFocused()
    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, 'Shortcut while typing')
    await expect(page.locator('.page-editor')).toContainText('two typed x')
    expect((await backend(page, pageId))[1]?.text).toBe('two typed x')
  })

  test('a page of tasks opens in page mode; a click, Ctrl+Enter and a typed marker set them, and they stay', async ({
    page,
  }) => {
    // axe reads colours, which a fade in progress makes wrong.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const { pageId, ids } = await seedRows(page, 'Page tasks', [
      [0, 'buy milk'],
      [0, 'call mom'],
      [0, 'shipped'],
      [0, 'plain'],
    ])
    await ipc(page, 'set_todo_state', { blockId: ids[0], state: 'TODO' })
    await ipc(page, 'set_todo_state', { blockId: ids[2], state: 'DONE' })
    await openInPageMode(page, 'Page tasks', 4)
    const marker = (id: string | undefined) =>
      page.locator(`${EDITOR} [data-page-block-id="${id}"] [data-testid="task-marker"]`)
    const state = async (id: string | undefined) =>
      (await ipc<{ todo_state: string | null }>(page, 'get_block', { blockId: id })).todo_state

    await expect(marker(ids[0])).toHaveAttribute('aria-label', 'To do')
    await expect(marker(ids[2])).toHaveAttribute('aria-label', 'Done')
    await expect(marker(ids[3])).toHaveCount(0)
    await expect(
      page.locator(`${EDITOR} [data-page-block-id="${ids[2]}"] .page-block-content`),
    ).toHaveCSS('text-decoration-line', 'line-through')

    await marker(ids[0]).click()
    await expect(marker(ids[0])).toHaveAttribute('aria-label', 'Done')
    await expect.poll(() => state(ids[0])).toBe('DONE')

    await caret(page, 3, 'end')
    await page.keyboard.press('Control+Enter')
    await expect(marker(ids[3])).toHaveAttribute('aria-label', 'To do')
    await expect.poll(() => state(ids[3])).toBe('TODO')

    await caret(page, 1, 0)
    await page.keyboard.type('[ ] ')
    await expect.poll(async () => (await shown(page))[1]?.text).toBe('call mom')
    await expect(marker(ids[1])).toHaveAttribute('aria-label', 'To do')
    expect((await cursor(page)).index).toBe(1)
    await expect.poll(async () => (await backend(page, pageId))[1]?.text).toBe('call mom')
    await expect.poll(() => state(ids[1])).toBe('TODO')

    // Escape leaves the text for the box around it; the palette's Ctrl+K must not reach the text.
    await page.keyboard.press('Escape')
    await expect(page.locator(EDITOR)).not.toBeFocused()
    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, 'Page tasks')
    await expect(marker(ids[0])).toHaveAttribute('aria-label', 'Done')
    await expect(marker(ids[1])).toHaveAttribute('aria-label', 'To do')
    await expect(marker(ids[2])).toHaveAttribute('aria-label', 'Done')
    await expect(marker(ids[3])).toHaveAttribute('aria-label', 'To do')
    expect((await shown(page)).map((b) => b.text)).toEqual([
      'buy milk',
      'call mom',
      'shipped',
      'plain',
    ])
    expect(await axeViolations(page, '.page-editor')).toEqual([])

    // The Agenda lists the open tasks the page set, from what the backend stored.
    await expectInAgenda(page, 'call mom')
  })

  test('a page of priorities and dates opens in page mode; the keys, the badge and the picker set them, and they stay', async ({
    page,
  }) => {
    // axe reads colours, which a fade in progress makes wrong.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const { pageId, ids } = await seedRows(page, 'Page dates', [
      [0, 'pay rent'],
      [0, 'plan trip'],
      [0, 'plain'],
    ])
    await ipc(page, 'set_todo_state', { blockId: ids[0], state: 'TODO' })
    await ipc(page, 'set_priority', { blockId: ids[0], level: '1' })
    await ipc(page, 'set_due_date', { blockId: ids[0], date: '2026-10-20' })
    await ipc(page, 'set_scheduled_date', { blockId: ids[1], date: '2026-11-01' })
    await openInPageMode(page, 'Page dates', 3)
    const inBlock = (id: string | undefined, selector: string) =>
      page.locator(`${EDITOR} [data-page-block-id="${id}"] ${selector}`)
    const badge = (id: string | undefined) => inBlock(id, '[data-testid="priority-badge"]')
    const row = (id: string | undefined) =>
      ipc<{ priority: string | null; due_date: string | null; scheduled_date: string | null }>(
        page,
        'get_block',
        { blockId: id },
      )

    await expect(badge(ids[0])).toHaveText('P1')
    await expect(inBlock(ids[0], '.due-date-chip time')).toHaveAttribute('datetime', '2026-10-20')
    await expect(inBlock(ids[1], '.scheduled-chip time')).toHaveAttribute('datetime', '2026-11-01')
    await expect(inBlock(ids[2], '.block-metadata-row')).toHaveCount(0)
    // Under the text, lined up with it, as block mode draws the row.
    const textBox = await inBlock(ids[0], '.page-block-content').boundingBox()
    const rowBox = await inBlock(ids[0], '.block-metadata-row').boundingBox()
    expect(rowBox?.x).toBe(textBox?.x)
    expect(rowBox?.y).toBeGreaterThanOrEqual((textBox?.y ?? 0) + (textBox?.height ?? 0))

    // The row is not text: the arrows step over it.
    await caret(page, 0, 'end')
    await page.keyboard.press('ArrowDown')
    await expect.poll(async () => (await cursor(page)).index).toBe(1)
    await page.keyboard.press('ArrowUp')
    await expect.poll(async () => (await cursor(page)).index).toBe(0)

    // The priority keys, on the block the caret is in.
    await caret(page, 2, 'end')
    await page.keyboard.press('Control+Shift+2')
    await expect(badge(ids[2])).toHaveText('P2')
    await expect.poll(async () => (await row(ids[2])).priority).toBe('2')

    // The badge cycles, and the caret stays where it was.
    await badge(ids[0]).click()
    await expect(badge(ids[0])).toHaveText('P2')
    await expect.poll(async () => (await row(ids[0])).priority).toBe('2')
    expect(await cursor(page)).toEqual({ index: 2, offset: 5 })

    // A chip opens block mode's date picker; the date typed there is the block's.
    await inBlock(ids[0], '.due-date-chip').click()
    const picker = page.getByTestId('date-picker-popup')
    await picker.getByRole('textbox', { name: 'Type a date' }).fill('2026-12-24')
    await page.keyboard.press('Enter')
    await expect(picker).toHaveCount(0)
    await expect(inBlock(ids[0], '.due-date-chip time')).toHaveAttribute('datetime', '2026-12-24')
    await expect.poll(async () => (await row(ids[0])).due_date).toBe('2026-12-24')
    await expect(page.locator(EDITOR)).toBeFocused()
    expect(await cursor(page)).toEqual({ index: 2, offset: 5 })
    expect((await shown(page)).map((b) => b.text)).toEqual(['pay rent', 'plan trip', 'plain'])

    // Escape leaves the text for the box around it; the palette's Ctrl+K must not reach the text.
    await page.keyboard.press('Escape')
    await expect(page.locator(EDITOR)).not.toBeFocused()
    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, 'Page dates')
    // The switch is the page on screen's: choose Page again.
    await modeSwitch(page, 'Page').click()
    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(3)
    await expect(badge(ids[0])).toHaveText('P2')
    await expect(badge(ids[2])).toHaveText('P2')
    await expect(inBlock(ids[0], '.due-date-chip time')).toHaveAttribute('datetime', '2026-12-24')
    await expect(inBlock(ids[1], '.scheduled-chip time')).toHaveAttribute('datetime', '2026-11-01')
    expect(await row(ids[1])).toMatchObject({ priority: null, scheduled_date: '2026-11-01' })
    expect(await backend(page, pageId)).toEqual(await shown(page))
    expect(await axeViolations(page, '.page-editor')).toEqual([])
  })

  test('a page of properties and a repeating task opens in page mode; a chip and a typed line set them, and they stay', async ({
    page,
  }) => {
    // axe reads colours, which a fade in progress makes wrong.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const { pageId, ids } = await seedRows(page, 'Page properties', [
      [0, 'water plants'],
      [0, 'call mom'],
      [0, 'plain'],
    ])
    const text = (value: string) => ({
      value_text: value,
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    })
    await ipc(page, 'set_todo_state', { blockId: ids[0], state: 'TODO' })
    await ipc(page, 'set_due_date', { blockId: ids[0], date: '2026-10-20' })
    await ipc(page, 'set_property', { blockId: ids[0], key: 'repeat', value: text('+1w') })
    await ipc(page, 'set_property', { blockId: ids[1], key: 'assignee', value: text('Ana') })
    await openInPageMode(page, 'Page properties', 3)
    const inBlock = (id: string | undefined, selector: string) =>
      page.locator(`${EDITOR} [data-page-block-id="${id}"] ${selector}`)
    const chips = (id: string | undefined) => inBlock(id, '[data-testid="property-chip"]')
    const props = async (id: string | undefined) =>
      Object.fromEntries(
        (
          await ipc<Array<{ key: string; value_text: string | null }>>(page, 'get_properties', {
            blockId: id,
          })
        )
          .filter((row) => !['created_at', 'completed_at'].includes(row.key))
          .map((row) => [row.key, row.value_text]),
      )

    await expect(inBlock(ids[0], '.repeat-indicator')).toHaveAttribute(
      'aria-label',
      'Repeats weekly',
    )
    await expect(inBlock(ids[0], '.due-date-chip time')).toHaveAttribute('datetime', '2026-10-20')
    await expect(chips(ids[1])).toHaveAttribute('aria-label', 'Assignee: Ana')
    await expect(inBlock(ids[2], '.block-metadata-row')).toHaveCount(0)

    // The repeat chip opens the block's properties on the rule.
    await inBlock(ids[0], '.repeat-indicator').click()
    await expect(page.getByRole('textbox', { name: 'Repeat value' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)

    // A chip opens block mode's property editor; the value typed there is the block's.
    await caret(page, 2, 'end')
    await chips(ids[1]).getByRole('button', { name: 'Assignee: Ana' }).click()
    const field = page.getByRole('textbox', { name: 'Edit property' })
    await field.fill('Bo')
    await page.keyboard.press('Enter')
    await expect(field).toHaveCount(0)
    await expect(chips(ids[1])).toHaveAttribute('aria-label', 'Assignee: Bo')
    await expect.poll(() => props(ids[1])).toEqual({ assignee: 'Bo' })
    await expect(page.locator(EDITOR)).toBeFocused()
    expect(await cursor(page)).toEqual({ index: 2, offset: 5 })

    // A `key:: value` line typed on a line of its own is the block's property once left.
    await caret(page, 1, 'end')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('status:: done')
    await expect.poll(async () => (await shown(page))[1]?.text).toBe('call momstatus:: done')
    await expect(chips(ids[1])).toHaveCount(1)
    await page.keyboard.press('ArrowDown')
    await expect.poll(async () => (await cursor(page)).index).toBe(2)
    await expect(chips(ids[1])).toHaveCount(2)
    await expect(chips(ids[1]).nth(1)).toHaveAttribute('aria-label', 'Status: done')
    await expect.poll(async () => (await backend(page, pageId))[1]?.text).toBe('call mom')
    await expect.poll(async () => (await shown(page))[1]?.text).toBe('call mom')
    expect(await props(ids[1])).toEqual({ assignee: 'Bo', status: 'done' })

    // Escape leaves the text for the box around it; the palette's Ctrl+K must not reach the text.
    await page.keyboard.press('Escape')
    await expect(page.locator(EDITOR)).not.toBeFocused()
    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, 'Page properties')
    // The switch is the page on screen's: choose Page again.
    await modeSwitch(page, 'Page').click()
    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(3)
    await expect(chips(ids[1]).nth(0)).toHaveAttribute('aria-label', 'Assignee: Bo')
    await expect(chips(ids[1]).nth(1)).toHaveAttribute('aria-label', 'Status: done')
    await expect(inBlock(ids[0], '.repeat-indicator')).toHaveAttribute(
      'aria-label',
      'Repeats weekly',
    )
    expect(await backend(page, pageId)).toEqual(await shown(page))
    expect(await axeViolations(page, '.page-editor')).toEqual([])
  })

  // At a smaller font a date chip is shorter than a property chip; the narrow width covers the phone layout.
  for (const [width, fontSize] of [
    [1280, '16px'],
    [600, '16px'],
    [1280, '14px'],
  ] as const) {
    test(`a long page mounts a block’s controls as it nears the view, and nothing moves as they do, ${width}px wide, ${fontSize} text`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: page.viewportSize()?.height ?? 720 })
      // As Settings › Appearance sets it (`useFontSize`).
      await page.evaluate((size) => {
        document.documentElement.style.setProperty('--agaric-font-size', size)
      }, fontSize)
      // axe reads colours, which a fade in progress makes wrong.
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const count = 200
      const { ids } = await seedPage(page, 'Long tasks', count)
      // Every block a task, TODO and DONE in turn, with a priority and a due date, a due and a
      // scheduled date, a priority, or neither; every eighth from the first and the fourth with a
      // property too.
      const blockIds = (wanted: (i: number) => boolean) => ids.filter((_, i) => wanted(i))
      for (const [key, value, wanted] of [
        ['todo_state', 'TODO', (i: number) => i % 2 === 0],
        ['todo_state', 'DONE', (i: number) => i % 2 === 1],
        ['priority', '1', (i: number) => i % 2 === 0],
        ['due_date', '2026-10-20', (i: number) => i % 4 < 2],
        ['scheduled_date', '2026-10-21', (i: number) => i % 4 === 1],
      ] as const) {
        await ipc(page, 'set_property_batch', { blockIds: blockIds(wanted), key, value })
      }
      for (const blockId of blockIds((i) => i % 8 === 0 || i % 8 === 3)) {
        await ipc(page, 'set_property', {
          blockId,
          key: 'assignee',
          value: {
            value_text: 'Ana',
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        })
      }
      await openInPageMode(page, 'Long tasks', count)
      const block = (i: number) => page.locator(`${EDITOR} [data-page-block-id="${ids[i]}"]`)
      const marker = (i: number) => block(i).locator('[data-testid="task-marker"]')
      const last = count - 1

      await expect(marker(0)).toHaveAttribute('aria-label', 'To do')
      // The bottom is pages away: its controls are empty boxes, the checkbox's naming the state.
      await expect(marker(last)).toHaveCount(0)
      await expect(block(last).locator('.page-block-controls')).toHaveAttribute(
        'aria-label',
        'Done',
      )
      // Where the last blocks sit in the document, and how tall each is, before they mount.
      const from = count - 20
      const geometry = () =>
        page.evaluate(
          ({ selector, from: f }) => {
            const editor = document.querySelector(selector) as HTMLElement
            const top = editor.getBoundingClientRect().top
            return [...editor.querySelectorAll(':scope > [data-page-block]')].slice(f).map((el) => {
              const box = el.getBoundingClientRect()
              return { top: box.top - top, height: box.height }
            })
          },
          { selector: EDITOR, from },
        )
      const before = await geometry()

      await block(last).scrollIntoViewIfNeeded()

      await expect(marker(last)).toHaveAttribute('aria-label', 'Done')
      // Above the view, inside the screen of lead the scroller gives as the observer's root.
      await expect(marker(from)).toHaveAttribute('aria-label', 'To do')
      await expect(
        page.locator(
          `${EDITOR} > [data-page-block]:nth-child(n+${from + 1}) .page-block-metadata:empty`,
        ),
      ).toHaveCount(0)
      expect(await geometry()).toEqual(before)
      // Each as the backend holds it; a block in the middle is still not mounted.
      await expect(block(last - 3).locator('[data-testid="priority-badge"]')).toHaveText('P1')
      await expect(block(last - 3).locator('.due-date-chip time')).toHaveAttribute(
        'datetime',
        '2026-10-20',
      )
      await expect(block(last - 2).locator('.due-date-chip time')).toHaveAttribute(
        'datetime',
        '2026-10-20',
      )
      await expect(block(last - 2).locator('.scheduled-chip time')).toHaveAttribute(
        'datetime',
        '2026-10-21',
      )
      await expect(block(last - 2).locator('[data-testid="priority-badge"]')).toHaveCount(0)
      await expect(block(last - 1).locator('[data-testid="priority-badge"]')).toHaveText('P1')
      await expect(block(last).locator('.page-block-metadata')).toHaveCount(0)
      // A property alone, and with a priority and a due date.
      await expect(block(last - 4).locator('[data-testid="property-chip"]')).toHaveAttribute(
        'aria-label',
        'Assignee: Ana',
      )
      await expect(block(last - 4).locator('[data-testid="priority-badge"]')).toHaveCount(0)
      await expect(block(last - 7).locator('[data-testid="property-chip"]')).toHaveAttribute(
        'aria-label',
        'Assignee: Ana',
      )
      await expect(block(last - 7).locator('[data-testid="priority-badge"]')).toHaveText('P1')
      await expect(marker(count / 2)).toHaveCount(0)

      expect(await axeViolations(page, '.page-editor')).toEqual([])
    })
  }

  test('a page of bullet and numbered blocks opens in page mode; `1. `, Enter and Enter again make and leave a list, and it stays', async ({
    page,
  }) => {
    // axe reads colours, which a fade in progress makes wrong.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const { pageId, ids } = await seedRows(page, 'Page lists', [
      [0, 'buy'],
      [0, 'one'],
      [1, 'sub'],
      [0, 'two'],
      [0, 'notes'],
    ])
    const listStyle = (value: string) => ({
      value_text: value,
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    })
    await ipc(page, 'set_property', {
      blockId: ids[0],
      key: 'listStyle',
      value: listStyle('bullet'),
    })
    for (const id of ids.slice(1, 4)) {
      await ipc(page, 'set_property', {
        blockId: id,
        key: 'listStyle',
        value: listStyle('ordered'),
      })
    }
    const styleOf = async (id: string) =>
      (
        await ipc<Array<{ key: string; value_text: string | null }>>(page, 'get_properties', {
          blockId: id,
        })
      ).find((row) => row.key === 'listStyle')?.value_text ?? null
    const markers = () =>
      page
        .locator(`${EDITOR} [data-page-block]`)
        .evaluateAll((els) =>
          els.map(
            (el) => el.querySelector(':scope > [data-testid="list-marker"]')?.textContent ?? '',
          ),
        )
    await openInPageMode(page, 'Page lists', 5)
    await expect.poll(markers).toEqual(['•', '1.', '1.', '2.', ''])

    // The marker leads the text's first line, left of it, as block mode draws it.
    const line = await page.evaluate((selector) => {
      const block = document.querySelector(`${selector} [data-page-block]:nth-child(2)`)
      const marker = block?.querySelector(':scope > [data-testid="list-marker"]')?.firstChild
      const text = block?.querySelector('.page-block-content p')?.firstChild
      if (!marker || !text) return null
      const glyph = (node: Node) => {
        const range = document.createRange()
        range.setStart(node, 0)
        range.setEnd(node, 1)
        return range.getBoundingClientRect()
      }
      const m = glyph(marker)
      const t = glyph(text)
      return { gap: t.left - m.right, baseline: Math.abs(t.bottom - m.bottom) }
    }, EDITOR)
    expect(line?.gap).toBeGreaterThan(0)
    expect(line?.baseline).toBeLessThan(1)

    await caret(page, 4, 'end')
    await page.keyboard.press('Enter')
    await page.keyboard.type('1. first')
    await page.keyboard.press('Enter')
    await page.keyboard.type('second')
    await expect
      .poll(async () => (await shown(page)).map((b) => b.text))
      .toEqual(['buy', 'one', 'sub', 'two', 'notes', 'first', 'second'])
    await expect.poll(markers).toEqual(['•', '1.', '1.', '2.', '', '1.', '2.'])
    await page.keyboard.press('Enter')
    await expect.poll(markers).toEqual(['•', '1.', '1.', '2.', '', '1.', '2.', '3.'])
    // The empty item's placeholder follows its marker rather than running under it.
    const empty = page.locator(`${EDITOR} [data-page-block]`).nth(7)
    await expect(empty.locator('p.is-editor-empty')).toHaveCount(1)
    const markerBox = await empty.locator(':scope > [data-testid="list-marker"]').boundingBox()
    const emptyBox = await empty.locator('p.is-editor-empty').boundingBox()
    expect(emptyBox?.x).toBeGreaterThanOrEqual((markerBox?.x ?? 0) + (markerBox?.width ?? 0))
    // Enter on the empty third item leaves the list instead of making a fourth.
    await page.keyboard.press('Enter')
    await expect.poll(markers).toEqual(['•', '1.', '1.', '2.', '', '1.', '2.', ''])
    await page.keyboard.type('done')
    await expect
      .poll(async () => (await backend(page, pageId)).map((b) => b.text))
      .toEqual(['buy', 'one', 'sub', 'two', 'notes', 'first', 'second', 'done'])
    const made = (await shown(page)).slice(5).map((b) => b.id)
    await expect.poll(() => Promise.all(made.map(styleOf))).toEqual(['ordered', 'ordered', null])

    // A click on a marker puts the caret at the start of its block's text.
    const clicked = await page
      .locator(`${EDITOR} [data-page-block]`)
      .nth(3)
      .locator(':scope > [data-testid="list-marker"]')
      .boundingBox()
    await page.mouse.click(
      (clicked?.x ?? 0) + (clicked?.width ?? 0) / 2,
      (clicked?.y ?? 0) + (clicked?.height ?? 0) / 2,
    )
    await expect.poll(() => cursor(page)).toEqual({ index: 3, offset: 0 })

    // Escape leaves the text for the box around it; the palette's Ctrl+K must not reach the text.
    await page.keyboard.press('Escape')
    await expect(page.locator(EDITOR)).not.toBeFocused()
    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, 'Page lists')
    // The switch is the page on screen's: choose Page again.
    await modeSwitch(page, 'Page').click()
    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(8)
    await expect.poll(markers).toEqual(['•', '1.', '1.', '2.', '', '1.', '2.', ''])
    expect(await backend(page, pageId)).toEqual(await shown(page))
    expect(await axeViolations(page, '.page-editor')).toEqual([])
  })

  test('a heading carrying a list style shows no marker, and a block is no formatting context of its own', async ({
    page,
  }) => {
    const { ids } = await seedRows(page, 'Page marker room', [
      [0, '###### small'],
      [0, 'after'],
    ])
    for (const id of ids) {
      await ipc(page, 'set_property', {
        blockId: id,
        key: 'listStyle',
        value: {
          value_text: 'bullet',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
    }
    await openInPageMode(page, 'Page marker room', 2)
    // A marker is only for a bullet or numbered block: the heading shows none.
    const blocks = page.locator(`${EDITOR} [data-page-block]`)
    await expect(blocks.nth(1).getByTestId('list-marker')).toHaveText('•')
    await expect(blocks.first().getByTestId('list-marker')).toHaveCount(0)
    // A block that is a formatting context of its own (`flow-root`) WebKit lays out again on
    // every key, so typing slowed with the page's length (`scripts/measure-page-mode-webkit.mjs`).
    const displays = await blocks.evaluateAll((els) =>
      els.map((el) => getComputedStyle(el).display),
    )
    expect(displays).toEqual(['block', 'block'])
  })

  test('a page with attachments opens in page mode; an image opens full screen, a dropped file attaches, and they stay', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const { pageId, ids } = await seedRows(page, 'Page attachments', [
      [0, 'photo'],
      [0, 'notes'],
      [0, 'plain'],
    ])
    await ipc(page, 'add_attachment_with_bytes', {
      blockId: ids[0],
      filename: 'photo.png',
      mimeType: 'image/png',
      bytes: PNG_1X1,
    })
    await ipc(page, 'add_attachment_with_bytes', {
      blockId: ids[1],
      filename: 'notes.txt',
      mimeType: 'text/plain',
      bytes: btoa('hello'),
    })
    await installIpcRecorder(page)
    await openInPageMode(page, 'Page attachments', 3)
    const inBlock = (id: string | undefined, selector: string) =>
      page.locator(`${EDITOR} [data-page-block-id="${id}"] ${selector}`)
    const files = async (id: string | undefined) =>
      (await ipc<Array<{ filename: string }>>(page, 'list_attachments', { blockId: id })).map(
        (row) => row.filename,
      )

    const image = inBlock(ids[0], 'img[alt="photo.png"]')
    await expect(image).toBeVisible()
    await expect(inBlock(ids[1], '[data-testid="markdown-attachment-body"]')).toHaveText('hello')
    await expect(inBlock(ids[0], '[data-testid="attachment-badge"]')).toHaveAttribute(
      'aria-label',
      '1 attachment',
    )
    await expect(inBlock(ids[2], '.page-block-metadata')).toHaveCount(0)
    // The image's size and caption come from the page's one read, not a read per block.
    for (const call of await getInvokeCalls(page, 'get_batch_properties')) {
      expect(call['blockIds']).toHaveLength(3)
    }

    // The image opens full screen, as in block mode.
    await inBlock(ids[0], '[aria-label="Open image photo.png in full screen"]').click()
    const lightbox = page.getByRole('dialog', { name: 'photo.png' })
    await expect(lightbox).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(lightbox).toHaveCount(0)

    // A file dropped on a block is attached to it, as block mode attaches it.
    await inBlock(ids[2], 'p').evaluate((el) => {
      const data = new DataTransfer()
      data.items.add(new File(['dropped'], 'dropped.txt', { type: 'text/plain' }))
      const { left, top } = el.getBoundingClientRect()
      const init = {
        bubbles: true,
        cancelable: true,
        dataTransfer: data,
        clientX: left + 2,
        clientY: top + 2,
      }
      el.dispatchEvent(new DragEvent('dragover', init))
      el.dispatchEvent(new DragEvent('drop', init))
    })
    await expect.poll(() => files(ids[2])).toEqual(['dropped.txt'])
    await expect(inBlock(ids[2], '[data-testid="markdown-attachment-body"]')).toHaveText('dropped')
    expect((await shown(page)).map((block) => block.text)).toEqual(['photo', 'notes', 'plain'])

    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, 'Page attachments')
    // The switch is the page on screen's: choose Page again.
    await modeSwitch(page, 'Page').click()
    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(3)
    await expect(inBlock(ids[0], 'img[alt="photo.png"]')).toBeVisible()
    await expect(inBlock(ids[2], '[data-testid="markdown-attachment-body"]')).toHaveText('dropped')
    expect(await backend(page, pageId)).toEqual(await shown(page))
    expect(await axeViolations(page, '.page-editor')).toEqual([])
  })

  test('a file under a block starts where its text does', async ({ page }) => {
    const { ids } = await seedRows(page, 'Page file chip', [[0, 'notes']])
    await ipc(page, 'add_attachment_with_bytes', {
      blockId: ids[0],
      filename: 'report.zip',
      mimeType: 'application/zip',
      bytes: btoa('zip'),
    })
    await openInPageMode(page, 'Page file chip', 1)
    const block = page.locator(`${EDITOR} [data-page-block-id="${ids[0]}"]`)
    const chip = block.getByRole('button', { name: 'Open file report.zip' })
    await expect(chip).toBeVisible()
    const text = await block.locator('p').evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return range.getBoundingClientRect().left
    })
    expect(await chip.evaluate((el) => el.getBoundingClientRect().left)).toBeCloseTo(text, 0)
  })

  test('an image dragged to a new size keeps it once Tab draws its block anew', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Page image size', [
      [0, 'first'],
      [0, 'photo'],
    ])
    await ipc(page, 'add_attachment_with_bytes', {
      blockId: ids[1],
      filename: 'photo.png',
      mimeType: 'image/png',
      bytes: PNG_1X1,
    })
    await openInPageMode(page, 'Page image size', 2)
    const inPhoto = (selector: string) =>
      page.locator(`${EDITOR} [data-page-block-id="${ids[1]}"] ${selector}`)
    const width = () =>
      inPhoto('[data-testid="image-resize-wrapper"]').evaluate(
        (el) => (el as HTMLElement).style.maxWidth,
      )
    await expect(inPhoto('img[alt="photo.png"]')).toBeVisible()
    expect(await width()).toBe('100%')

    // Centred, the image grows both ways: a quarter of the row is the handle an eighth past its middle.
    const row = await inPhoto('[data-testid="attachment-section"]').boundingBox()
    await inPhoto('[data-testid="image-resize-wrapper"]').hover()
    const handle = await inPhoto('[data-testid="image-resize-handle"]').boundingBox()
    if (row === null || handle === null) throw new Error('the image row has no layout box')
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
    await page.mouse.down()
    await page.mouse.move(row.x + row.width * 0.625, handle.y + handle.height / 2, { steps: 5 })
    await page.mouse.up()
    await expect.poll(width).toBe('25%')
    await expect
      .poll(async () => {
        const rows = await ipc<Array<{ key: string; value_text: string | null }>>(
          page,
          'get_properties',
          { blockId: ids[1] },
        )
        return rows.find((r) => r.key === 'image_width')?.value_text
      })
      .toBe('25')

    await caret(page, 1, 'end')
    await page.keyboard.press('Tab')
    await expect.poll(async () => (await backend(page, pageId))[1]?.depth).toBe(1)
    await expect(inPhoto('img[alt="photo.png"]')).toBeVisible()
    await expect.poll(width).toBe('25%')
  })

  test('a page with a query and an embed opens in page mode; the caret reveals their text, an edited query shows its results, and they stay', async ({
    page,
  }) => {
    const welcome = 'Welcome to Agaric! This is your personal knowledge base.'
    const embed = `{{embed ((${SEED_BLOCK_GS_1}))}}`
    const { pageId, ids } = await seedRows(page, 'Page queries', [
      [0, 'first'],
      [0, '{{query tag:work}}'],
      [0, embed],
      [0, 'last'],
    ])
    /** Where the query's results and the embed are drawn, to the pixel: x, y, width, height. */
    const boxes = () =>
      page.evaluate(() =>
        ['query-result', 'embed-container'].map((id) => {
          const box = document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect()
          return [box?.x, box?.y, box?.width, box?.height].map((v) => Math.round(v ?? -1))
        }),
      )
    await openPageByTitle(page, 'Page queries')
    await expect(page.getByTestId('query-result')).toContainText('4 results')
    await expect(page.getByTestId('embed-container')).toContainText(welcome)
    const inBlockMode = await boxes()
    await modeSwitch(page, 'Page').click()
    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(4)
    const inBlock = (id: string | undefined, selector: string) =>
      page.locator(`${EDITOR} [data-page-block-id="${id}"] ${selector}`)
    const query = inBlock(ids[1], '[data-testid="query-result"]')
    const results = inBlock(ids[1], '[data-testid="query-result-item"]')

    // Block mode's static view: the results and the embedded block, in place of the text.
    await expect(query).toContainText('4 results')
    await expect(results).toHaveCount(4)
    await expect(inBlock(ids[2], '[data-testid="embed-container"]')).toContainText(welcome)
    await expect(inBlock(ids[1], '.page-block-content')).toBeHidden()
    await expect(inBlock(ids[2], '.page-block-content')).toBeHidden()
    // Lined up with the text, as tall as block mode draws them.
    const textLeft = Math.round(
      (await inBlock(ids[0], '.page-block-content').boundingBox())?.x ?? 0,
    )
    expect((await boxes()).map(([x, , , height]) => [x, height])).toEqual(
      inBlockMode.map(([, , , height]) => [textLeft, height]),
    )
    expect(await axeViolations(page, '.page-editor')).toEqual([])

    // The arrows step into the text, which shows in place of the results while the caret is in it.
    await caret(page, 0, 'end')
    await page.keyboard.press('ArrowDown')
    await expect.poll(() => cursor(page)).toEqual({ index: 1, offset: 0 })
    await expect(inBlock(ids[1], '.page-block-content')).toHaveText('{{query tag:work}}')
    await expect(query).toBeHidden()
    await page.keyboard.press('ArrowDown')
    await expect.poll(async () => (await cursor(page)).index).toBe(2)
    await expect(inBlock(ids[2], '.page-block-content')).toBeVisible()
    await expect(query).toBeVisible()
    await page.keyboard.press('ArrowUp')
    await expect.poll(async () => (await cursor(page)).index).toBe(1)

    // An edit of the query shows in its results once the caret leaves it.
    await caret(page, 1, 16)
    for (let i = 0; i < 'work'.length; i += 1) await page.keyboard.press('Backspace')
    await page.keyboard.type('personal')
    await expect(inBlock(ids[1], '.page-block-content')).toHaveText('{{query tag:personal}}')
    await caret(page, 3, 'end')
    await expect(query).toContainText('2 results')
    await expect(results.filter({ hasText: 'Buy groceries' })).toHaveCount(1)
    await expect
      .poll(async () => (await backend(page, pageId)).map((b) => b.text))
      .toEqual(['first', '{{query tag:personal}}', embed, 'last'])

    // Escape leaves the text for the box around it; the palette's Ctrl+K must not reach the text.
    await page.keyboard.press('Escape')
    await expect(page.locator(EDITOR)).not.toBeFocused()
    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, 'Page queries')
    // The switch is the page on screen's: choose Page again.
    await modeSwitch(page, 'Page').click()
    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(4)
    await expect(query).toContainText('2 results')
    await expect(results.filter({ hasText: 'Buy groceries' })).toHaveCount(1)
    await expect(inBlock(ids[2], '[data-testid="embed-container"]')).toContainText(welcome)
    await expect(inBlock(ids[1], '.page-block-content')).toHaveText('{{query tag:personal}}')
    expect(await axeViolations(page, '.page-editor')).toEqual([])
  })

  test('an open picker keeps its arrows beside a query or an embed: the highlight moves, and the caret and the typed name stay', async ({
    page,
  }) => {
    const { pageId } = await seedRows(page, 'Picker beside', [
      [0, 'first'],
      [0, '{{query tag:work}}'],
      [0, `{{embed ((${SEED_BLOCK_GS_1}))}}`],
      [0, 'last'],
    ])
    await openInPageMode(page, 'Picker beside', 4)
    const rows = activeSuggestionPopup(page).locator('[data-testid="suggestion-item"]')
    const highlighted = activeSuggestionPopup(page).locator(
      '[data-testid="suggestion-item"][aria-selected="true"]',
    )
    const tagNames = async () =>
      (await ipc<Array<{ name: string }>>(page, 'list_all_tags_in_space', { scope: SCOPE })).map(
        (tag) => tag.name,
      )

    // A names change landing mid-typing refetches the tags, and a list of another length moves the
    // highlight to its top: let the backend's late events land, and read the full query's list.
    await settleBackend(page)
    // ArrowDown above the query: the picker's, not a step into the query's text.
    await caret(page, 0, 'end')
    await page.keyboard.type(' #wo')
    await expect(rows).toHaveText(['work', 'Create wo'])
    const first = (await highlighted.textContent()) ?? ''
    await page.keyboard.press('ArrowDown')
    await expect(highlighted).not.toHaveText(first)
    expect((await cursor(page)).index).toBe(0)
    await page.keyboard.press('Escape')
    await expect(activeSuggestionPopup(page)).toHaveCount(0)
    await expect.poll(async () => (await backend(page, pageId))[0]?.text).toBe('first #wo')
    expect(await tagNames()).not.toContain('wo')

    // ArrowUp below the embed, likewise. Leaving the first block made its tag.
    await caret(page, 3, 'end')
    await expect.poll(tagNames).toContain('wo')
    await settleBackend(page)
    await page.keyboard.type(' #wo')
    await expect(rows).toHaveText(['wo', 'work'])
    const top = (await highlighted.textContent()) ?? ''
    await page.keyboard.press('ArrowUp')
    await expect(highlighted).not.toHaveText(top)
    expect((await cursor(page)).index).toBe(3)
  })

  test('the slash menu sets a task and gives an undated block its date, the drawer clears one, Escape writes nothing, and they stay', async ({
    page,
  }) => {
    // axe reads colours, which a fade in progress makes wrong.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const { pageId, ids } = await seedRows(page, 'Page slash', [
      [0, 'pay rent'],
      [0, 'plan trip'],
      [0, 'plain'],
    ])
    await ipc(page, 'set_due_date', { blockId: ids[1], date: '2026-11-01' })
    await openInPageMode(page, 'Page slash', 3)
    const inBlock = (id: string | undefined, selector: string) =>
      page.locator(`${EDITOR} [data-page-block-id="${id}"] ${selector}`)
    const marker = (id: string | undefined) => inBlock(id, '[data-testid="task-marker"]')
    const menu = activeSuggestionPopup(page)
    const row = (id: string | undefined) =>
      ipc<{ todo_state: string | null; due_date: string | null }>(page, 'get_block', {
        blockId: id,
      })

    // Escape closes the menu and leaves the caret, writing nothing but the text.
    await caret(page, 2, 'end')
    await page.keyboard.type(' /to')
    await expect(menu.locator('#suggestion-todo')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(page.locator(EDITOR)).toBeFocused()
    await expect.poll(async () => (await backend(page, pageId))[2]?.text).toBe('plain /to')
    expect(await row(ids[2])).toMatchObject({ todo_state: null, due_date: null })
    for (let i = 0; i < ' /to'.length; i += 1) await page.keyboard.press('Backspace')

    // Enter picks from the open menu: the task is the caret's block's, and no block splits.
    await caret(page, 0, 'end')
    await page.keyboard.type(' /todo')
    await expect(menu.locator('#suggestion-todo')).toHaveAttribute('aria-selected', 'true')
    expect(await axeViolations(page, '[data-testid="suggestion-popup"]')).toEqual([])
    await page.keyboard.press('Enter')
    await expect(menu).toHaveCount(0)
    await expect(marker(ids[0])).toHaveAttribute('aria-label', 'To do')
    await expect.poll(async () => (await row(ids[0])).todo_state).toBe('TODO')
    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(3)

    // /due on a block with no date: block mode's picker, and the date is the block's.
    await caret(page, 2, 'end')
    await page.keyboard.type(' /due')
    await menu.locator('#suggestion-due').click()
    const picker = page.getByTestId('date-picker-popup')
    await picker.getByRole('textbox', { name: 'Type a date' }).fill('2026-12-24')
    await page.keyboard.press('Enter')
    await expect(picker).toHaveCount(0)
    await expect(inBlock(ids[2], '.due-date-chip time')).toHaveAttribute('datetime', '2026-12-24')
    await expect.poll(async () => (await row(ids[2])).due_date).toBe('2026-12-24')

    // /attach opens the file dialog as it is picked; the image is the block's, and, as block
    // mode's /attach, not in its text (the rows read at the end).
    await caret(page, 1, 'end')
    await page.keyboard.type(' /attach')
    const chooser = page.waitForEvent('filechooser')
    await menu.locator('#suggestion-attach').click()
    await (
      await chooser
    ).setFiles({
      name: 'trip.png',
      mimeType: 'image/png',
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    })
    await expect
      .poll(async () =>
        (await ipc<Array<{ filename: string }>>(page, 'list_attachments', { blockId: ids[1] })).map(
          (attachment) => attachment.filename,
        ),
      )
      .toEqual(['trip.png'])

    // The drawer clears a date.
    await caret(page, 1, 'end')
    await page.keyboard.press('Control+Shift+P')
    const drawer = page.getByRole('dialog', { name: 'Block properties' })
    await drawer.getByRole('button', { name: 'Clear due date' }).click()
    await expect.poll(async () => (await row(ids[1])).due_date).toBeNull()
    await page.keyboard.press('Escape')
    await expect(drawer).toHaveCount(0)
    await expect(inBlock(ids[1], '.due-date-chip')).toHaveCount(0)
    // The closed drawer gives the focus back a task later; an Escape before that reaches nothing.
    await expect(page.locator(EDITOR)).toBeFocused()

    // Escape leaves the text for the box around it; the palette's Ctrl+K must not reach the text.
    await page.keyboard.press('Escape')
    await expect(page.locator(EDITOR)).not.toBeFocused()
    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, 'Page slash')
    // The switch is the page on screen's: choose Page again.
    await modeSwitch(page, 'Page').click()
    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(3)
    await expect(marker(ids[0])).toHaveAttribute('aria-label', 'To do')
    await expect(inBlock(ids[2], '.due-date-chip time')).toHaveAttribute('datetime', '2026-12-24')
    await expect(inBlock(ids[1], '.due-date-chip')).toHaveCount(0)
    expect(await row(ids[1])).toMatchObject({ todo_state: null, due_date: null })
    expect(await row(ids[2])).toMatchObject({ todo_state: null, due_date: '2026-12-24' })
    expect((await backend(page, pageId)).map((b) => b.text)).toEqual([
      'pay rent ',
      'plan trip ',
      'plain ',
    ])
  })

  test('the :: picker gives a property, and the {{ picker a query whose results show once left, and they stay', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Page pickers', [
      [0, 'first'],
      [0, 'call mom'],
      [0, 'last'],
    ])
    await ipc(page, 'set_property', {
      blockId: ids[0],
      key: 'assignee',
      value: {
        value_text: 'Bo',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
    await openInPageMode(page, 'Page pickers', 3)
    const inBlock = (id: string | undefined, selector: string) =>
      page.locator(`${EDITOR} [data-page-block-id="${id}"] ${selector}`)
    const menu = activeSuggestionPopup(page)

    // `::` lists the keys; the pick is a `key:: ` line, the property once the caret leaves.
    await caret(page, 1, 'end')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('::assi')
    await menu.locator('#suggestion-assignee').click()
    await page.keyboard.type('Ana')
    await expect.poll(async () => (await shown(page))[1]?.text).toBe('call momassignee:: Ana')
    await page.keyboard.press('ArrowDown')
    await expect(inBlock(ids[1], '[data-testid="property-chip"]')).toHaveAttribute(
      'aria-label',
      'Assignee: Ana',
    )
    await expect.poll(async () => (await backend(page, pageId))[1]?.text).toBe('call mom')

    // `{{` then Insert query: block mode's builder, whose query is the block's.
    await caret(page, 2, 'end')
    await page.keyboard.press('Enter')
    await page.keyboard.type('{{')
    await expect(menu.locator('#suggestion-query')).toBeVisible()
    await page.keyboard.press('Enter')
    await page.getByRole('dialog').getByRole('option', { name: 'work', exact: true }).click()
    await page.getByRole('button', { name: 'Insert query' }).click()
    // The builder closes after the block is written, and its close takes the focus: a caret
    // placed before then loses it.
    await expect(activeDialog(page)).toHaveCount(0)
    const added = (await shown(page))[3]?.id
    await expect
      .poll(async () => (await backend(page, pageId))[3]?.text)
      .toBe(`{{query #[${SEED_TAG_WORK}]}}`)
    await caret(page, 0, 'end')
    await expect(inBlock(added, '[data-testid="query-result"]')).toContainText('4 results')

    // Escape leaves the text for the box around it; the palette's Ctrl+K must not reach the text.
    await page.keyboard.press('Escape')
    await expect(page.locator(EDITOR)).not.toBeFocused()
    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, 'Page pickers')
    await modeSwitch(page, 'Page').click()
    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(4)
    await expect(inBlock(ids[1], '[data-testid="property-chip"]')).toHaveAttribute(
      'aria-label',
      'Assignee: Ana',
    )
    await expect(inBlock(added, '[data-testid="query-result"]')).toContainText('4 results')
    expect((await backend(page, pageId)).map((b) => b.text)).toEqual([
      'first',
      'call mom',
      'last',
      `{{query #[${SEED_TAG_WORK}]}}`,
    ])
  })

  test('a slash command leaves the backend as block mode’s does', async ({ page }) => {
    const pages = {
      blocks: await seedRows(page, 'Slash in blocks', [
        [0, 'buy milk'],
        [0, 'call mom'],
      ]),
      page: await seedRows(page, 'Slash in page', [
        [0, 'buy milk'],
        [0, 'call mom'],
      ]),
    }
    const menu = activeSuggestionPopup(page)
    const rows = (seeded: Seeded) =>
      Promise.all(
        seeded.ids.map(async (id) => {
          const row = await ipc<{ content: string; todo_state: string | null }>(page, 'get_block', {
            blockId: id,
          })
          return [row.content, row.todo_state]
        }),
      )

    await openPageByTitle(page, 'Slash in blocks')
    for (const [i, command] of ['todo', 'h2'].entries()) {
      await focusBlockById(page, pages.blocks.ids[i] as string)
      await page.keyboard.press('End')
      await page.keyboard.type(` /${command}`)
      await menu.locator(`#suggestion-${command}`).click()
      await expect(menu).toHaveCount(0)
      await page.keyboard.press('Escape')
    }

    await openPageByTitle(page, 'Slash in page')
    await modeSwitch(page, 'Page').click()
    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(2)
    for (const [i, command] of ['todo', 'h2'].entries()) {
      await caret(page, i, 'end')
      await page.keyboard.type(` /${command}`)
      await menu.locator(`#suggestion-${command}`).click()
      await expect(menu).toHaveCount(0)
    }
    await page.keyboard.press('Escape')

    await expect.poll(() => rows(pages.page)).toEqual(await rows(pages.blocks))
    expect(await rows(pages.blocks)).toEqual([
      ['buy milk ', 'TODO'],
      ['## call mom ', null],
    ])
  })
})

/** Block mode's editor, on the block it is editing. */
const ROVING = '[data-testid="block-editor"] [contenteditable="true"]'

interface Place {
  id: string
  top: number
}

/** Run in the page: the block at the top of the page as shown, either mode's, and how far below the scroller's top it starts. */
function placeShown(): Place | null {
  const at = (document.getElementById('main-content') as HTMLElement).getBoundingClientRect().top
  const rows = document.querySelectorAll(
    '.page-editor [data-page-block-id], .page-editor li[data-block-id]',
  )
  for (const row of rows) {
    const box = row.getBoundingClientRect()
    if (box.bottom > at) {
      const id = row.getAttribute('data-page-block-id') ?? row.getAttribute('data-block-id')
      return { id: id ?? '', top: Math.round(box.top - at) }
    }
  }
  return null
}

function topBlock(page: Page): Promise<Place | null> {
  return page.evaluate(placeShown)
}

/**
 * `topBlock` as the next press of the key `code` reaches the page, before the app handles it:
 * the place the switch that press makes carries. After a scroll, block mode's rows take their
 * measured heights over a few frames, which moves the block at the top until they have.
 */
async function topBlockOnKey(page: Page, code: string): Promise<() => Promise<Place | null>> {
  await page.evaluate(`addEventListener('keydown', function read(event) {
    if (event.code !== '${code}') return
    removeEventListener('keydown', read, true)
    window.placeOnKey = (${placeShown.toString()})()
  }, true)`)
  return () => page.evaluate(() => (window as unknown as { placeOnKey: Place | null }).placeOnKey)
}

test.describe('page mode keeps the keyboard’s place (#5691) @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Tab and Shift+Tab on a chip move the focus on, and leave the blocks where they are', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Tab on a chip', [
      [0, 'one'],
      [0, `two #[${SEED_TAG_WORK}]`],
      [1, 'three'],
      [1, 'four'],
    ])
    await openInPageMode(page, 'Tab on a chip', 4)
    // The caret in a block Tab would move in, and Shift+Tab out.
    await caret(page, 3, 0)
    const chip = page.locator(
      `${EDITOR} [data-page-block-id="${ids[1]}"] [data-testid="tag-ref-chip"]`,
    )

    await chip.focus()
    await page.keyboard.press('Tab')
    await expect(chip).not.toBeFocused()
    expect((await shown(page)).map((b) => b.depth)).toEqual([0, 0, 1, 1])
    await chip.focus()
    await page.keyboard.press('Shift+Tab')
    await expect(chip).not.toBeFocused()
    expect((await shown(page)).map((b) => b.depth)).toEqual([0, 0, 1, 1])
    // Escape leaves the text from a chip as from the caret.
    await chip.focus()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-page-mode-surface]')).toBeFocused()
    // Back in the text, where Escape leaves it for a place the palette's Ctrl+K reaches.
    await caret(page, 0, 0)
    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, 'Tab on a chip')
    expect((await backend(page, pageId)).map((b) => b.depth)).toEqual([0, 0, 1, 1])
  })

  test('Escape saves the text and leaves the focus on the editor’s box, ringed, and Tab goes back to the caret', async ({
    page,
  }) => {
    const { pageId } = await seedRows(page, 'Escape to the box', [
      [0, 'one'],
      [0, 'two'],
      [0, 'three'],
    ])
    await openInPageMode(page, 'Escape to the box', 3)
    await caret(page, 1, 'end')
    await page.keyboard.type(' typed')

    await page.keyboard.press('Escape')

    const surface = page.locator('[data-page-mode-surface]')
    await expect(surface).toBeFocused()
    expect(
      await surface.evaluate(
        (el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle === 'solid',
      ),
    ).toBe(true)
    await expect.poll(async () => (await backend(page, pageId))[1]?.text).toBe('two typed')

    await page.keyboard.press('Tab')

    await expect(page.locator(EDITOR)).toBeFocused()
    await expect.poll(() => cursor(page)).toEqual({ index: 1, offset: 'two typed'.length })
    await page.keyboard.type('!')
    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, 'Escape to the box')
    await expect(page.locator('.page-editor')).toContainText('two typed!')
    expect((await backend(page, pageId))[1]?.text).toBe('two typed!')
  })

  test('a switch either way keeps the caret where it was in its block, and typing goes there', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Switch keeps the caret', [
      [0, 'one'],
      [0, 'two words'],
      [0, 'three'],
    ])
    await openPageByTitle(page, 'Switch keeps the caret')
    const roving = page.locator(ROVING)
    await focusBlockById(page, ids[1] as string)
    await expect(roving).toBeFocused()
    await selectEditorRange(page, 3, 3)

    await modeSwitch(page, 'Page').click()

    await expect(page.locator(EDITOR)).toBeFocused()
    await expect.poll(() => cursor(page)).toEqual({ index: 1, offset: 3 })
    await page.keyboard.type('!')
    await expect.poll(async () => (await shown(page))[1]?.text).toBe('two! words')
    await caret(page, 2, 2)

    await modeSwitch(page, 'Blocks').click()

    await expect(roving).toHaveText('three')
    await expect(roving).toBeFocused()
    await expect
      .poll(() =>
        roving.evaluate(
          (el) =>
            (el as HTMLElement & { editor: { state: { selection: { head: number } } } }).editor
              .state.selection.head,
        ),
      )
      // Inside the paragraph, two characters in.
      .toBe(1 + 2)
    await page.keyboard.type('?')
    await expect(roving).toHaveText('th?ree')
    await page.keyboard.press('Escape')
    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, 'Switch keeps the caret')
    await expect
      .poll(async () => (await backend(page, pageId)).map((b) => b.text))
      .toEqual(['one', 'two! words', 'th?ree'])
  })

  test('Ctrl+E pressed while typing, either way, keeps the caret in its block and the block at the top', async ({
    page,
  }) => {
    const { pageId, ids } = await seedPage(page, 'Ctrl+E keeps the place', 200)
    await openPageByTitle(page, 'Ctrl+E keeps the place')
    const row = (id: string | undefined) => page.locator(`.page-editor li[data-block-id="${id}"]`)
    await expect(row(ids[0])).toBeVisible()
    await row(ids[60]).evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await page.locator('#main-content').evaluate((el) => el.scrollBy(0, -10))
    const roving = page.locator(ROVING)
    await focusBlockById(page, ids[62] as string)
    await expect(roving).toBeFocused()
    await selectEditorRange(page, 3, 3)
    const inBlocks = await topBlock(page)
    expect(inBlocks?.id).toBe(ids[59])

    await page.keyboard.press('Control+e')

    await expect(page.locator(EDITOR)).toBeFocused()
    await expect.poll(() => cursor(page)).toEqual({ index: 62, offset: 3 })
    await expect.poll(() => topBlock(page)).toEqual(inBlocks)
    await page.keyboard.type('!')
    await expect.poll(async () => (await shown(page))[62]?.text).toBe('blo!ck 62')
    await caret(page, 63, 2)
    await page
      .locator(`${EDITOR} [data-page-block-id="${ids[60]}"]`)
      .evaluate((el) => el.scrollIntoView({ block: 'start' }))
    // Past the space between page mode's blocks, into the block above.
    await page.locator('#main-content').evaluate((el) => el.scrollBy(0, -20))
    const inPage = await topBlock(page)
    expect(inPage?.id).toBe(ids[59])

    await page.keyboard.press('Control+e')

    await expect(roving).toHaveText('block 63')
    await expect(roving).toBeFocused()
    await expect
      .poll(() =>
        roving.evaluate(
          (el) =>
            (el as HTMLElement & { editor: { state: { selection: { head: number } } } }).editor
              .state.selection.head,
        ),
      )
      // Inside the paragraph, two characters in.
      .toBe(1 + 2)
    // Block mode's rows take their measured heights as they mount, the browser holding the
    // focused block still, which moves the block at the top by less than a row.
    const topOf = (id: string | undefined) =>
      page.evaluate((rowId) => {
        const at = (document.getElementById('main-content') as HTMLElement).getBoundingClientRect()
        const li = document.querySelector(`.page-editor li[data-block-id="${rowId}"]`)
        return li === null ? null : Math.round(li.getBoundingClientRect().top - at.top)
      }, id)
    await expect
      .poll(async () => Math.abs(((await topOf(ids[59])) ?? Infinity) - (inPage?.top ?? 0)))
      .toBeLessThanOrEqual(32)
    await page.keyboard.type('?')
    await expect(roving).toHaveText('bl?ock 63')
    await page.keyboard.press('Escape')
    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, 'Ctrl+E keeps the place')
    await expect
      .poll(async () => (await backend(page, pageId)).slice(62, 64).map((b) => b.text))
      .toEqual(['blo!ck 62', 'bl?ock 63'])
  })

  // Page mode's editor loads on first use: the page shows a skeleton meanwhile.
  test('the first switch of a session, and the switch back, keep the block at the top where it was', async ({
    page,
  }) => {
    const { ids } = await seedPage(page, 'Switch keeps the place', 200)
    await openPageByTitle(page, 'Switch keeps the place')
    const row = (id: string | undefined) => page.locator(`.page-editor li[data-block-id="${id}"]`)
    await expect(row(ids[0])).toBeVisible()
    await row(ids[60]).evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await page.locator('#main-content').evaluate((el) => el.scrollBy(0, -10))
    // Block mode's rows take their measured heights as they mount, which moves the place.
    let last = ''
    await expect
      .poll(
        async () => {
          const now = JSON.stringify(await topBlock(page))
          const still = now === last
          last = now
          return still
        },
        { intervals: [100] },
      )
      .toBe(true)
    const atSwitch = await topBlockOnKey(page, 'KeyM')

    await page.keyboard.press('Control+Shift+M')

    const inBlocks = await atSwitch()
    expect(inBlocks?.id).toBe(ids[59])
    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(200)
    await expect.poll(() => topBlock(page)).toEqual(inBlocks)

    await page
      .locator(`${EDITOR} [data-page-block-id="${ids[120]}"]`)
      .evaluate((el) => el.scrollIntoView({ block: 'start' }))
    // Past the space between page mode's blocks, into the block above.
    await page.locator('#main-content').evaluate((el) => el.scrollBy(0, -20))
    const inPage = await topBlock(page)
    expect(inPage?.id).toBe(ids[119])

    await page.keyboard.press('Control+Shift+M')

    await expect(row(ids[119])).toBeVisible()
    await expect.poll(async () => (await topBlock(page))?.id).toBe(inPage?.id)
    // Block mode's rows above it take their measured heights as they mount, which moves it a little.
    const back = await topBlock(page)
    expect(Math.abs((back?.top ?? 0) - (inPage?.top ?? 0))).toBeLessThanOrEqual(16)
  })

  test('back from page mode deep in a long page, a heading’s text is where it was', async ({
    page,
  }) => {
    const { ids } = await seedPage(page, 'Heading keeps the place', 200)
    const heading = ids[120] as string
    await ipc(page, 'edit_block', { blockId: heading, toText: '# Chapter' })
    await openPageByTitle(page, 'Heading keeps the place')
    await expect(page.locator(`.page-editor li[data-block-id="${ids[0]}"]`)).toBeVisible()
    await page.keyboard.press('Control+Shift+M')
    const inPage = page.locator(`${EDITOR} [data-page-block-id="${heading}"]`)
    await inPage.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    // A little into the heading, where block mode's rows above it grow as they are drawn.
    await page.locator('#main-content').evaluate((el) => el.scrollBy(0, 10))
    const top = async (el: Locator) => (await el.boundingBox())?.y ?? Infinity
    const before = await top(inPage.locator('.page-block-content'))

    await page.keyboard.press('Control+Shift+M')

    const text = page.locator(`[data-testid="block-static"][data-block-id="${heading}"] h1`)
    // Less than the room a heading keeps above itself.
    await expect.poll(async () => Math.abs((await top(text)) - before)).toBeLessThanOrEqual(8)
  })
})

/** Open Edit as Markdown from the page kebab; resolves the buffer once it took the focus. */
async function openSource(page: Page, shows: string): Promise<Locator> {
  await page.getByRole('button', { name: 'Page actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).click()
  const buffer = page.getByRole('textbox', { name: 'Markdown source', exact: true })
  await expect(buffer).toContainText(shows)
  await expect(buffer).toBeFocused()
  return buffer
}

const texts = async (page: Page): Promise<string[]> => (await shown(page)).map((b) => b.text)

test.describe('page mode after Edit as Markdown (#5691) @editor @pages @markdown', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Cancel, or Save with nothing changed, shows what was typed before, and the next edit keeps it', async ({
    page,
  }) => {
    const { pageId } = await seedRows(page, 'Back from Markdown', [
      [0, 'first'],
      [0, 'second'],
    ])
    await openInPageMode(page, 'Back from Markdown', 2)
    await caret(page, 1, 'end')
    await page.keyboard.type('!')
    await page.keyboard.press('Enter')
    await page.keyboard.type('third')

    await openSource(page, 'third')
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()

    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(3)
    await expect.poll(() => texts(page)).toEqual(['first', 'second!', 'third'])
    await caret(page, 1, 'end')
    await page.keyboard.type('?')
    await expect
      .poll(async () => (await backend(page, pageId)).map((b) => b.text))
      .toEqual(['first', 'second!?', 'third'])

    const buffer = await openSource(page, 'second!?')
    await buffer.press('ControlOrMeta+s')

    await expect(buffer).toHaveCount(0)
    await expect.poll(() => texts(page)).toEqual(['first', 'second!?', 'third'])
    await caret(page, 1, 'end')
    await page.keyboard.type('.')
    await expect
      .poll(async () => (await backend(page, pageId)).map((b) => b.text))
      .toEqual(['first', 'second!?.', 'third'])
    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, 'Back from Markdown')
    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(3)
    expect(await texts(page)).toEqual(['first', 'second!?.', 'third'])
  })

  test('Cancel leaves the focus on the kebab, not on the block page mode first opened on', async ({
    page,
  }) => {
    const { ids } = await seedRows(page, 'Caret after Markdown', [
      [0, 'first'],
      [0, 'second'],
      [0, 'third'],
    ])
    await openPageByTitle(page, 'Caret after Markdown')
    await focusBlockById(page, ids[1] as string)
    await modeSwitch(page, 'Page').click()
    await expect(page.locator(EDITOR)).toBeFocused()
    await expect.poll(async () => (await cursor(page)).index).toBe(1)
    await caret(page, 2, 2)

    await openSource(page, 'third')
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()

    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(3)
    await expect(page.getByRole('button', { name: 'Page actions', exact: true })).toBeFocused()
    await expect(page.locator(EDITOR)).not.toBeFocused()
  })
})

/** The local `YYYY-MM-DD` `days` from today, by the real clock the backend also reads. */
function localDay(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

test.describe('page mode, as the backend’s own views read it (#6926) @editor @pages @journal @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a due date moved to today in page mode reaches today’s Due panel', async ({ page }) => {
    const { ids } = await seedRows(page, 'Due today', [
      [0, 'renew passport'],
      [0, 'plain'],
    ])
    await ipc(page, 'set_todo_state', { blockId: ids[0], state: 'TODO' })
    await ipc(page, 'set_due_date', { blockId: ids[0], date: localDay(1) })
    await openInPageMode(page, 'Due today', 2)
    const chip = page.locator(`${EDITOR} [data-page-block-id="${ids[0]}"] .due-date-chip`)

    await chip.click()
    const picker = page.getByTestId('date-picker-popup')
    await picker.getByRole('textbox', { name: 'Type a date' }).fill(localDay(0))
    await page.keyboard.press('Enter')
    await expect(picker).toHaveCount(0)
    await expect
      .poll(
        async () =>
          (await ipc<{ due_date: string | null }>(page, 'get_block', { blockId: ids[0] })).due_date,
      )
      .toBe(localDay(0))

    // Today's Due panel reads `agenda_cache`, which the materializer fills in the background.
    await expect(async () => {
      await navigateToView(page, 'Tags')
      await navigateToView(page, 'Journal')
      await expect(page.getByTestId('due-panel').locator(`li#block-item-${ids[0]}`)).toBeVisible({
        timeout: 2_000,
      })
    }).toPass()
  })

  test('completing a repeating task in page mode brings in its next occurrence, which stays', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Repeating', [
      [0, 'water plants'],
      [0, 'plain'],
    ])
    await ipc(page, 'set_todo_state', { blockId: ids[0], state: 'DOING' })
    await ipc(page, 'set_due_date', { blockId: ids[0], date: localDay(0) })
    await ipc(page, 'set_property', {
      blockId: ids[0],
      key: 'repeat',
      value: {
        value_text: '+1w',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
    await openInPageMode(page, 'Repeating', 2)
    const marker = (id: string | undefined) =>
      page.locator(`${EDITOR} [data-page-block-id="${id}"] [data-testid="task-marker"]`)

    await marker(ids[0]).click()
    await expect(marker(ids[0])).toHaveAttribute('aria-label', 'Done')
    // The backend makes the next occurrence in the same write; page mode's reload brings it in.
    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(3)
    const next = (await backend(page, pageId)).find(
      (b) => b.text === 'water plants' && b.id !== ids[0],
    )?.id
    await expect(marker(next)).toHaveAttribute('aria-label', 'To do')
    await expect(
      page.locator(`${EDITOR} [data-page-block-id="${next}"] .repeat-indicator`),
    ).toBeVisible()

    await openPageByTitle(page, 'Getting Started')
    await openInPageMode(page, 'Repeating', 3)
    await expect(marker(ids[0])).toHaveAttribute('aria-label', 'Done')
    await expect(marker(next)).toHaveAttribute('aria-label', 'To do')
    expect(
      await ipc<{ todo_state: string | null; due_date: string | null }>(page, 'get_block', {
        blockId: next,
      }),
    ).toMatchObject({ todo_state: 'TODO', due_date: localDay(7) })
  })

  test('a query over a tag typed in page mode, and an embed of its block, show that block', async ({
    page,
  }) => {
    const { ids } = await seedRows(page, 'Query typed tag', [
      [0, 'tagged here'],
      [0, 'holder'],
      [0, 'embedder'],
    ])
    await openInPageMode(page, 'Query typed tag', 3)
    await caret(page, 0, 'end')
    await page.keyboard.type(' #pmquerytag')
    await expect(activeSuggestionPopup(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(activeSuggestionPopup(page)).toBeHidden()
    await page.keyboard.press('ArrowDown')
    await expect.poll(async () => (await cursor(page)).index).toBe(1)
    await expect(
      page.locator(`${EDITOR} [data-page-block-id="${ids[0]}"] [data-testid="tag-ref-chip"]`),
    ).toHaveText('pmquerytag')

    // Written by another surface; the page reads them on opening.
    await ipc(page, 'edit_block', { blockId: ids[1], toText: '{{query tag:pmquerytag}}' })
    await ipc(page, 'edit_block', { blockId: ids[2], toText: `{{embed ((${ids[0]}))}}` })
    const results = page.locator(
      `${EDITOR} [data-page-block-id="${ids[1]}"] [data-testid="query-result-item"]`,
    )
    // The query reads the inline tag the materializer indexes in the background.
    await reopenUntil(page, 'Query typed tag', 3, async () => {
      await expect(results.filter({ hasText: 'tagged here' })).toHaveCount(1, { timeout: 2_000 })
    })
    await expect(
      page.locator(`${EDITOR} [data-page-block-id="${ids[2]}"] [data-testid="embed-container"]`),
    ).toContainText('tagged here')
  })

  test('a block deleted elsewhere with no word of it keeps the text typed in, as a new block', async ({
    page,
  }) => {
    // Deleted through the IPC as an agent or another view does, with no sync: whichever reaches
    // page mode first, the delete's change event or the refusal of the save's `edit_block`, the
    // page is read again and the typed text kept.
    const { pageId, ids } = await seedRows(page, 'Deleted quietly', [
      [0, 'alpha'],
      [0, 'beta'],
    ])
    await openInPageMode(page, 'Deleted quietly', 2)
    await caret(page, 1, 'end')
    await page.keyboard.type(' typed')
    await ipc(page, 'delete_block', { blockId: ids[1] })
    await blurEditors(page)

    await expect(
      page.getByText(
        'A block you were editing was deleted elsewhere. Your text is kept as a new block.',
      ),
    ).toBeVisible()
    await expect
      .poll(async () => (await backend(page, pageId)).map((b) => b.text))
      .toEqual(['alpha', 'beta typed'])
    const kept = (await backend(page, pageId))[1]
    expect(kept?.id).not.toBe(ids[1])

    await openPageByTitle(page, 'Getting Started')
    await openInPageMode(page, 'Deleted quietly', 2)
    expect(await shown(page)).toEqual(await backend(page, pageId))
    expect((await shown(page))[1]).toEqual(kept)
  })
})

test.describe('page mode, as the backend’s derived views read it (#6926) @editor @pages @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a ((ref)) to a block split, typed into and indented in page mode still resolves to it', async ({
    page,
  }) => {
    // Page mode keeps a block's id on its text through every edit: Enter at its start moves the
    // id down with the text, so the new block above is the new one and the ref still resolves.
    const { ids } = await seedRows(page, 'Ref target edits', [
      [0, 'ref line'],
      [0, 'target text'],
    ])
    const target = ids[1] as string
    await ipc(page, 'edit_block', { blockId: ids[0], toText: `ref line ((${target}))` })
    await openInPageMode(page, 'Ref target edits', 2)

    await caret(page, 1, 0)
    await page.keyboard.press('Enter')
    await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(3)
    await caret(page, 1, 0)
    await page.keyboard.type('x')
    await caret(page, 2, 'end')
    await page.keyboard.type(' edited')
    await page.keyboard.press('Tab')
    await expect
      .poll(async () => (await shown(page))[2])
      .toEqual({
        id: target,
        depth: 1,
        text: 'target text edited',
      })
    await modeSwitch(page, 'Blocks').click()
    // Block mode puts its editor on the cursor's block a moment after it shows; the palette's
    // Ctrl+K must not reach that editor.
    await expect(
      page.locator('[data-testid="block-editor"] [contenteditable="true"]'),
    ).toBeFocused()
    await blurEditors(page)

    await openPageByTitle(page, 'Getting Started')
    await openPageByTitle(page, 'Ref target edits')
    await expect(
      page.locator(`[data-testid="sortable-block"][data-block-id="${target}"]`),
    ).toContainText('target text edited')
    const chip = page.locator(
      `[data-testid="sortable-block"][data-block-id="${ids[0]}"] [data-testid="block-ref-chip"]`,
    )
    await expect(chip).toHaveText('target text edited')
    await expect(chip).not.toHaveClass(/block-ref-deleted/)
  })

  test('a word typed in page mode is found by search, and the word it replaced is not', async ({
    page,
  }) => {
    const { pageId, ids } = await seedRows(page, 'Search page mode', [
      [0, 'kept zephyrine'],
      [0, 'edited zephyrine'],
    ])
    const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
    const found = async (word: string) =>
      (
        await ipc<{ items: Array<{ id: string }> }>(page, 'search_blocks', {
          query: word,
          cursor: null,
          limit: 10,
          filter: { scope: { kind: 'spaces', space_ids: [SCOPE.space_id] } },
        })
      ).items
        .map((row) => row.id)
        .toSorted(byCode)
    // The search index is kept in the background: a block is found once it is indexed.
    await expect
      .poll(() => found('zephyrine'))
      .toEqual([ids[0] as string, ids[1] as string].toSorted(byCode))

    await openInPageMode(page, 'Search page mode', 2)
    await caret(page, 1, 'end')
    for (let i = 0; i < 'zephyrine'.length; i += 1) await page.keyboard.press('Backspace')
    await page.keyboard.type('quillonite')
    await expect.poll(async () => (await backend(page, pageId))[1]?.text).toBe('edited quillonite')

    await expect.poll(() => found('quillonite')).toEqual([ids[1]])
    await expect.poll(() => found('zephyrine')).toEqual([ids[0]])
  })

  test('a [[link]] typed in page mode lists its block under the linked page', async ({ page }) => {
    await seedRows(page, 'Linked from page mode', [[0, 'target body']])
    const { pageId, ids } = await seedRows(page, 'Linking page mode', [[0, 'linking']])
    await openInPageMode(page, 'Linking page mode', 1)
    await caret(page, 0, 'end')
    await page.keyboard.type(' [[Linked from page')
    await expect(activeSuggestionList(page).getByRole('option').first()).toContainText(
      'Linked from page mode',
    )
    await page.keyboard.press('Enter')
    await expect(
      page.locator(`${EDITOR} [data-page-block-id="${ids[0]}"] [data-testid="block-link-chip"]`),
    ).toBeVisible()
    await expect
      .poll(async () => (await backend(page, pageId))[0]?.text)
      .toMatch(/^linking \[\[[0-9A-Z]{26}\]\]/)

    // The linked page's references read the link index, which the backend keeps.
    await openPageByTitle(page, 'Linked from page mode')
    await expect(page.locator(`[data-backlink-item="${ids[0]}"]`)).toBeVisible()
  })
})
