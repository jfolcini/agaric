// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  childIds,
  emitMockEvent,
  expect,
  focusBlockById,
  ipc,
  openPage,
  reopenPage,
  test,
  waitForBoot,
} from './helpers'

/**
 * A key typed right after Enter while a peer's edits are pulled in.
 *
 * A pull ends in `reloadChangedPageStores`, which reloads the open page. A reload whose snapshot
 * was read before an Enter's create, and answered after it, dropped the block Enter had just made,
 * and the roving editor with it: the next key went to `<body>`. Here the window is held open: the
 * page's next read is answered only once Enter's block is made, its snapshot taken when it was
 * asked for. The peer's edit is written as a command and announced with the
 * `sync:complete` a pull ends in.
 */

const PAGE = 'Peer pulled page'
const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }

interface HeldReads {
  asked: number
  answered: number
  /** The other commands still without an answer. */
  others: number
  release: () => void
}

/**
 * Hold the answer of every `load_page_subtree` of `pageId` until `release`, each the snapshot the
 * backend read when it was asked.
 */
async function holdReads(page: Page, pageId: string): Promise<void> {
  await page.evaluate((id) => {
    type Invoke = (cmd: string, args?: unknown, options?: unknown) => Promise<unknown>
    const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } })
      .__TAURI_INTERNALS__
    let held = true
    const state: HeldReads = { asked: 0, answered: 0, others: 0, release: () => {} }
    const released = new Promise<void>((resolve) => {
      state.release = () => {
        held = false
        resolve()
      }
    })
    ;(window as unknown as { __heldReads: HeldReads }).__heldReads = state
    const original = internals.invoke
    internals.invoke = (cmd, args, options) => {
      const read =
        held &&
        cmd === 'load_page_subtree' &&
        (args as { rootBlockId?: unknown } | undefined)?.rootBlockId === id
      if (!read) {
        state.others++
        return original(cmd, args, options).finally(() => {
          state.others--
        })
      }
      state.asked++
      const snapshot = original(cmd, args, options)
      return released
        .then(() => snapshot)
        .finally(() => {
          state.answered++
        })
    }
  }, pageId)
}

const heldReads = (page: Page) =>
  page.evaluate(() => {
    const { asked, answered, others } = (window as unknown as { __heldReads: HeldReads })
      .__heldReads
    return { asked, answered, others }
  })

test('a key typed after Enter lands in the block Enter made while a pull reads the page again @sync @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: PAGE,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  const create = (content: string) =>
    ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: pageId,
      index: null,
      scope: SCOPE,
      blockId: null,
    })
  const { id: keptId } = await create('kept line')
  const { id: editedId } = await create('peer line before')
  await openPage(page, PAGE)
  await focusBlockById(page, keptId)

  await holdReads(page, pageId)
  await ipc(page, 'edit_block', { blockId: editedId, toText: 'peer line after', baseText: null })
  await emitMockEvent(page, 'sync:complete', {
    type: 'complete',
    remote_device_id: 'device-b',
    ops_received: 1,
    ops_sent: 0,
    changed_blocks: 1,
    changed_page_ids: [pageId],
  })
  await expect.poll(async () => (await heldReads(page)).asked).toBeGreaterThan(0)

  await page.keyboard.press('Enter')
  const editor = page.locator('[data-testid="block-editor"] [contenteditable="true"]')
  await expect(editor).toHaveText('')
  // Enter's block is stored and its answer in, so the snapshots that lack it land after it.
  await expect.poll(async () => (await childIds(page, pageId)).length).toBe(3)
  await expect.poll(async () => (await heldReads(page)).others).toBe(0)
  // In one step: a read that starts later is not held, and counts in neither number.
  const asked = await page.evaluate(() => {
    const { __heldReads: reads } = window as unknown as { __heldReads: HeldReads }
    reads.release()
    return reads.asked
  })
  await expect.poll(async () => (await heldReads(page)).answered).toBe(asked)
  await expect(page.getByText('peer line after', { exact: true })).toBeVisible()

  // The focus stayed in the block Enter made, so the key lands there.
  await page.keyboard.type('typed after enter')
  await page.keyboard.press('Escape')
  await reopenPage(page, PAGE)
  await expect(page.getByTestId('block-static')).toHaveText([
    'kept line',
    'typed after enter',
    'peer line after',
  ])
})
