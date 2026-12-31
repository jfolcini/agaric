import { expect, type Locator, type Page } from '@playwright/test'

import { UNDO_GROUP_WINDOW_MS } from '@/lib/constants'
import type { TodoState } from '@/lib/task-states'

import { settleBackend } from './backend'
import { afterFrame, waitForBoot } from './navigation'

/**
 * Click into a static block's right padding, level with its last line, to enter
 * edit mode. The box centre is a tag or page chip on a block like GS_4 once the
 * reading width narrows the box, and a chip click navigates instead.
 * The caret goes where the click lands, so this point leaves it at the
 * end of the text. The point is measured from the box's top, not its bottom: a
 * chips row that renders after the measure drops the box's bottom padding
 * (`index.css`, `:has(+ .block-metadata-row)`) and then covers the old bottom
 * edge, but the text stays put.
 */
async function clickIntoStaticBlock(block: Locator): Promise<void> {
  // A query block is edited by its header; its results open.
  const query = block.getByTestId('query-result')
  if ((await query.count()) > 0) return query.click({ position: { x: 16, y: 16 } })
  const box = await block.boundingBox()
  if (!box) throw new Error('clickIntoStaticBlock: the block has no layout box')
  const y = await block.evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    const last = [...range.getClientRects()].at(-1)
    const top = el.getBoundingClientRect().top
    return last ? last.bottom - top - 2 : el.getBoundingClientRect().height / 2
  })
  await block.click({ position: { x: box.width - 6, y } })
}

/** Click a block to enter edit mode and wait for the TipTap editor. */
export async function focusBlock(page: Page, index = 0) {
  return editBlock(page, page.locator('[data-testid="block-static"]').nth(index))
}

/**
 * Click the block-static element with the given block id and wait for the
 * TipTap editor to mount. Use this instead of `focusBlock(page, n)` when:
 *
 *   - Another block may already be in editor mode (the bare `block-static`
 *     locator collapses to N-1 elements while one block is focused, so
 *     `nth(n)` no longer maps to the n-th sibling in document order).
 *   - The test needs to focus a specific block by its ULID rather than by
 *     visual position.
 */
export async function focusBlockById(page: Page, blockId: string) {
  return editBlock(page, page.locator(`[data-testid="block-static"][data-block-id="${blockId}"]`))
}

/** Boot with the editor's code held back until the function returned is called. */
export async function holdEditor(page: Page): Promise<() => void> {
  let load = () => {}
  const held = new Promise<void>((resolve) => (load = resolve))
  await page.route('**/assets/RovingEditorHost-*.js', async (route) => {
    await held
    await route.continue()
  })
  await waitForBoot(page)
  return load
}

/**
 * Wait until a focused editor's caret is its user's. The mount focuses a frame later (TipTap's
 * delayed `focus`) and ProseMirror puts its selection back 20 ms after a focus; either undoes a
 * caret that keys sent meanwhile have moved, since Chrome holds `selectionchange` back while keys
 * stream in. A frame callback queued now runs after the mount's, and a 20 ms timer queued in it
 * runs after ProseMirror's.
 */
export function caretSettled(page: Page): Promise<void> {
  return page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => setTimeout(resolve, 20))
      }),
  )
}

/** Click `block` into edit mode and return its editor once the caret has settled. */
async function editBlock(page: Page, block: Locator) {
  await clickIntoStaticBlock(block)
  const editor = page.locator('[data-testid="block-editor"] [contenteditable="true"]')
  await expect(editor).toBeVisible()
  await editor.focus()
  await caretSettled(page)
  return editor
}

/**
 * Replace the focused block editor's text with `text`; `''` empties it. Not
 * `locator.fill`: ProseMirror reads its native select-all only on a later
 * `selectionchange`, so fill's Delete can act on the old caret, and the
 * editor's own selection sync shortly after a focus can undo the select-all
 * before fill's text goes in, appending instead. The select-all here goes
 * through ProseMirror's state, and not by Mod-a, which a mobile profile's
 * iPhone user agent maps to Meta.
 */
export async function replaceEditorText(page: Page, text: string): Promise<void> {
  const editor = page.locator('[data-testid="block-editor"] [contenteditable="true"]')
  // It takes the focus a frame after it shows, and a key sent before that goes nowhere.
  await expect(editor).toBeFocused()
  await editor.evaluate((el) =>
    (
      el as HTMLElement & { editor: { commands: { selectAll: () => boolean } } }
    ).editor.commands.selectAll(),
  )
  await page.keyboard.press('Delete')
  if (text !== '') await page.keyboard.insertText(text)
}

/**
 * Select a character range inside the currently-focused TipTap editor
 * through ProseMirror's own state, mapping the offsets to positions via the
 * DOM.
 *
 * Prefer this over `Arrow` / `Shift+Arrow` keypress loops. The browser
 * moves a key-driven caret natively, and ProseMirror only takes it in on
 * the next `selectionchange`, which fires a moment later (and may be
 * coalesced), so an action dispatched straight after the last press still
 * sees the earlier selection.
 *
 * Not a bare DOM selection either: ProseMirror can decline to read one, and
 * its next transaction then draws its own selection back over it. Just after
 * a focus it takes a caret at the document's start for Chrome's focus reset.
 *
 * `from` / `to` are character offsets into the block's own text, counted from
 * the start: text inside a `contenteditable="false"` widget or chip (the list
 * marker, markdown-reveal's markers, a tag or ref chip's label) is not counted.
 * Walks the text nodes in document order and maps offsets to the correct
 * `(Text, offset)` pair so the helper works for blocks that contain multiple
 * inline spans (e.g. links, inline marks).
 */
export async function selectEditorRange(page: Page, from: number, to: number): Promise<void> {
  await page.evaluate(
    ({ from: fromOff, to: toOff }) => {
      const root = document.querySelector('[data-testid="block-editor"] [contenteditable="true"]')
      if (!root) throw new Error('selectEditorRange: focused editor not found')
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: (text) =>
          text.parentElement?.closest('[contenteditable="false"]')
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_ACCEPT,
      })
      const textNodes: Text[] = []
      let node: Node | null = walker.nextNode()
      while (node !== null) {
        textNodes.push(node as Text)
        node = walker.nextNode()
      }
      if (textNodes.length === 0) throw new Error('selectEditorRange: no text nodes in editor')
      const locate = (offset: number): [Text, number] => {
        let acc = 0
        for (const t of textNodes) {
          if (acc + t.length >= offset) return [t, offset - acc]
          acc += t.length
        }
        const last = textNodes.at(-1) as Text
        return [last, last.length]
      }
      const [startNode, startOff] = locate(fromOff)
      const [endNode, endOff] = locate(toOff)
      const { editor } = root as Element & {
        editor: {
          view: { posAtDOM: (node: Node, offset: number, bias: number) => number }
          commands: { setTextSelection: (range: { from: number; to: number }) => boolean }
        }
      }
      // Bias 1, as ProseMirror reads a DOM selection.
      editor.commands.setTextSelection({
        from: editor.view.posAtDOM(startNode, startOff, 1),
        to: editor.view.posAtDOM(endNode, endOff, 1),
      })
    },
    { from, to },
  )
}

/** The bottom of the caret, and the top of the toolbar pinned on the keyboard. */
export function caretAndToolbar(page: Page): Promise<{ caret: number; toolbar: number }> {
  return page.evaluate(() => {
    const caret = window.getSelection()?.getRangeAt(0).getBoundingClientRect().bottom
    const bar = document.querySelector('[data-testid="formatting-toolbar"][data-pinned]')
    return { caret: caret ?? Infinity, toolbar: bar?.getBoundingClientRect().top ?? -Infinity }
  })
}

/**
 * Escape any `contentEditable` / input focus so the next Ctrl+Z is handled
 * by `useUndoShortcuts` (which skips `contentEditable` targets) instead of
 * ProseMirror's in-editor undo.
 *
 * Used to disambiguate the two-tier undo model in E2E flows:
 *   - In-editor: ProseMirror undoes within the focused block.
 *   - Page-level: `useUndoShortcuts` reverses the last block-level op.
 *
 * Presses Escape, then programmatically blurs the active element (so focus
 * lands on `document.body`), and finally polls until the active element is
 * `document.body` or any non-editable / non-input element.
 *
 * The Escape leaves the edited block selected, so a Ctrl+Click on that
 * block next deselects it.
 */
export async function blurEditors(page: Page) {
  await page.keyboard.press('Escape')
  // Programmatically blur the active element so focus is on document.body
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
  })
  // Wait until no contenteditable or input is focused
  await page.waitForFunction(
    () => {
      const el = document.activeElement
      return (
        !el ||
        el === document.body ||
        (!(el as HTMLElement).isContentEditable &&
          el.tagName !== 'INPUT' &&
          el.tagName !== 'TEXTAREA')
      )
    },
    { timeout: 2000 },
  )
}

/**
 * Writes closer than the undo group window join one undo step: the page's own entries by the
 * browser's clock, and the positional undo that an agent's or a peer's write falls back to by
 * the backend's op stamps, which `page.clock` does not reach. A write shows before it is
 * answered, and its entry is stamped at the answer: this waits for that, and then the window out
 * in real time, so the next write is a step of its own on both.
 */
export async function outlastUndoGroup(page: Page): Promise<void> {
  await settleBackend(page)
  await passUndoGroupWindow()
}

/** The window alone, for a test that holds an answer back. */
export async function passUndoGroupWindow(): Promise<void> {
  const from = Date.now()
  await expect.poll(() => Date.now() - from).toBeGreaterThan(UNDO_GROUP_WINDOW_MS)
}

/**
 * Save the current block by pressing Enter and wait for the editor to commit.
 *
 * The product's Enter handler flushes the currently-edited block and moves
 * the roving editor to a newly-created sibling below (see `handleEnterSave`
 * in `useBlockKeyboardHandlers`). This means there is ALWAYS an editor
 * visible after a save — just on the new sibling, not on the block that
 * was being edited. The old `not.toBeVisible()` check for any
 * `[contenteditable]` is therefore wrong and the pre- helper was
 * effectively waiting for a timeout on every call.
 *
 * We identify the specific block that was being edited via its
 * `data-block-id`, press Enter, and then wait for that exact block to
 * show its `data-testid="block-static"` render — i.e. the editor has left
 * that block, regardless of whether it re-mounted somewhere else.
 *
 * Falls back to a short fixed wait (frame flush) if we can't locate an
 * editing block (e.g. caller already blurred the editor, or tests that
 * don't use a TipTap editor at all).
 */
export async function saveBlock(page: Page, via: 'Enter' | 'Escape' = 'Enter') {
  const editingBlock = page
    .locator('[data-testid="sortable-block"]:has([data-testid="block-editor"])')
    .first()
  const blockId = await editingBlock.getAttribute('data-block-id').catch(() => null)
  // A popover closing hands the focus back a frame later, and a key sent before that is lost.
  if (blockId) await expect(editingBlock.locator(':focus')).toBeAttached()
  // Enter inside a listItem now splits the item (a pasted multi-item
  // list must be able to gain items) instead of flushing the block. Specs
  // that end with the caret inside a list commit via Escape — the universal
  // exit gesture for container nodes (code blocks, tables, lists) — and so do
  // those that end with text selected, which Enter replaces.
  await page.keyboard.press(via)
  if (blockId) {
    await expect(
      page.locator(
        `[data-testid="sortable-block"][data-block-id="${blockId}"] [data-testid="block-static"]`,
      ),
    ).toBeVisible()
  }
  // The block Enter opens takes the focus a frame later, from a menu opened before that too.
  await afterFrame(page)
}

/** Run no animation frame until the returned function is called: what a slow device does to a quick user. */
export async function holdFrames(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const draw = window.requestAnimationFrame
    const held: FrameRequestCallback[] = []
    window.requestAnimationFrame = (callback) => held.push(callback)
    Object.assign(window, {
      __drawFrames: () => {
        window.requestAnimationFrame = draw
        for (const callback of held) draw(callback)
      },
    })
  })
  return () =>
    page.evaluate(() => (window as unknown as { __drawFrames: () => void }).__drawFrames())
}

/**
 * Type a slash command filter inside the currently focused editor.
 * Moves to end of line, types ` /`, waits for the suggestion list to appear,
 * then types the query. Waiting between the two keeps the query from being
 * typed before the picker has opened. The command is never run: selection is
 * explicit (Enter or click), the slash extension has no auto-execute.
 */
export async function typeSlashCommand(page: Page, command: string) {
  await page.keyboard.press('End')
  await page.keyboard.type(' /', { delay: 30 })
  const list = page.locator('[data-testid="suggestion-list"]')
  await expect(list).toBeVisible()
  if (command) {
    await page.keyboard.type(command, { delay: 30 })
  }
  return list
}

/** Dispatch a native paste of `text` as `text/plain` onto `editor`. */
export async function pasteText(editor: Locator, text: string): Promise<void> {
  await editor.evaluate((el, value) => {
    const data = new DataTransfer()
    data.setData('text/plain', value)
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    )
  }, text)
}

/** Dispatch a native paste of one file, its bytes given as base64, onto `editor`. */
export async function pasteFile(
  editor: Locator,
  file: { name: string; type: string; base64: string },
): Promise<void> {
  await editor.evaluate((el, { name, type, base64 }) => {
    const data = new DataTransfer()
    data.items.add(
      new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], name, { type }),
    )
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    )
  }, file)
}

/** The open page's row of the block whose text holds `text`. */
export function rowOf(page: Page, text: string): Locator {
  return page
    .locator('li[data-block-id]')
    .filter({ has: page.locator('[data-testid="block-static"]', { hasText: text }) })
}

/**
 * Wait until the BlockTree has FULLY settled at `expectedRows` hydrated content
 * rows — the count must REACH `expectedRows` AND then hold STILL across
 * consecutive samples (with no loading skeleton present) before we return.
 *
 * Why this exists: `BlockTree` renders a loading skeleton with ZERO
 * `sortable-block` rows until the per-page store's first `load()` answers (a
 * reload of a loaded store keeps its rows). The mobile navigation path
 * can fire a SECOND `load()` shortly AFTER the first
 * content row paints (a re-mount of `PageEditor`/`BlockTree` as the search
 * sheet tears down and the tab settles, giving a fresh store whose initial
 * `loading: true` blanks the tree again). Under the GH runner's parallel/
 * headless contention on one shared Vite dev server that second blank window
 * widens, so a test that reads `sortable-block.nth(2)` right after
 * `openPageMobile` (which only awaits the FIRST row) can capture the tree
 * during the transient empty render and the drag lands on nothing — the #968
 * "rows render then vanish mid-test" flake.
 *
 * `expect.poll` auto-waits and retries, and the `block-tree-loading` skeleton
 * absence check ensures we are not sampling a count of 0 that merely hasn't
 * repainted yet. Requiring the count to repeat (`stableSamples` identical
 * reads) guards against catching a value mid-transition.
 *
 * On `expectedRows`: this is the number of HYDRATED `sortable-block` rows the
 * caller needs, NOT the page's seed-child count. `SortableBlockWrapper`
 * virtualizes the tree — off-screen blocks render as empty `block-placeholder`
 * <li>s and only promote to `sortable-block` rows once on-screen — so a 5-child
 * page on a phone viewport hydrates only the rows that fit (e.g. 3). The caller
 * passes that on-screen count.
 *
 * Why this changed: the helper previously asserted a bare
 * `>= expectedRows` MINIMUM on a 15000ms budget. Under CI parallelism the rows
 * hydrate incrementally and the resource-starved GH runner was observed at only
 * 2 of the expected 3 still climbing when the 15s budget expired — a partial
 * paint that the `>=` check on a too-short budget could neither satisfy nor
 * outlast. We now (a) keep polling until the count REACHES `expectedRows`
 * (`last < expectedRows` returns the partial count, which fails the assertion
 * and keeps the poll going), then require it to hold steady, so an incremental
 * 1→2→3 paint settles to 3 before returning; and (b) raise the timeout to
 * 30000ms — twice the old 15s budget, grounded in the CI observation of the
 * count still climbing at 15s — with longer polling intervals so we keep
 * retrying across the full budget instead of burning it in the first seconds.
 * Callers must allow a per-test timeout above 30s for this budget to be usable.
 */
export async function waitForStableBlockRows(page: Page, expectedRows = 1): Promise<void> {
  const rows = page.locator('[data-testid="sortable-block"]')
  const skeleton = page.locator('.block-tree-loading')
  const stableSamples = 3

  await expect
    .poll(
      async () => {
        // A visible loading skeleton means a store is on its first load → the
        // row list is empty; treat as not-yet-stable.
        if ((await skeleton.count()) > 0) return -1
        let last = await rows.count()
        // Not yet fully painted: keep polling until every expected row has
        // hydrated. Returning the partial count fails the assertion below and
        // lets `expect.poll` retry across the full budget.
        if (last < expectedRows) return last
        // Re-sample: the count must hold across consecutive reads, otherwise we
        // may be observing a value that is about to be blanked by a pending
        // `load()` or that is still climbing as more rows hydrate. A short
        // settle between reads lets a queued re-render commit.
        for (let i = 0; i < stableSamples; i++) {
          await page.waitForTimeout(60)
          if ((await skeleton.count()) > 0) return -1
          const next = await rows.count()
          if (next !== last) {
            last = next
            i = -1 // restart the stability window on any change
          }
        }
        return last
      },
      { timeout: 30000, intervals: [200, 400, 800, 1000] },
    )
    .toBeGreaterThanOrEqual(expectedRows)

  // Belt-and-braces: the last expected row must still be attached + visible at
  // the moment this helper returns.
  await expect(rows.nth(expectedRows - 1)).toBeVisible()
}

/** The checked multi-select checkboxes under `scope`: a selected block shows only its checkbox. */
export function selectedCheckboxes(scope: Page | Locator): Locator {
  return scope.getByRole('checkbox', { name: 'Select block', checked: true })
}

/**
 * Choose `choice` in the *State* or *Priority* menu of the bar of selected blocks: a popover, on a
 * phone a bottom sheet.
 */
export async function chooseForSelection(
  page: Page,
  menu: 'State' | 'Priority',
  choice: string,
): Promise<void> {
  await page.getByTestId('batch-toolbar').getByRole('button', { name: menu, exact: true }).click()
  const choices = page.getByRole('dialog', { name: menu, exact: true })
  await choices.getByRole('button', { name: choice, exact: true }).click()
  await expect(choices).toHaveCount(0)
}

/**
 * Delete a block through the right-click / long-press context menu.
 *
 * The hover "Delete block" gutter button was removed (2026-06-20); Delete now
 * lives only in `BlockContextMenu`. `block` should be a `sortable-block`
 * locator. Right-clicks to open the menu, then clicks its "Delete" item.
 */
export async function deleteBlockViaContextMenu(page: Page, block: Locator): Promise<void> {
  await block.click({ button: 'right' })
  const menu = page.getByRole('menu', { name: 'Block actions' }).last()
  // Substring (non-exact) match: the menu item's accessible name carries its
  // shortcut hint ("Delete … (when empty)"), so an exact "Delete" matches
  // nothing. This helper is only used single-block (no active selection), so
  // "Delete" is unambiguous — the bulk "Delete N selected" label never renders.
  await menu.getByRole('menuitem', { name: 'Delete' }).click()
}

/** What a task checkbox is called in each state: its accessible name, after the block's text. */
export const TASK_STATE_NAME: Record<TodoState, string> = {
  TODO: 'To do',
  DOING: 'In progress',
  DONE: 'Done',
  CANCELLED: 'Cancelled',
}
