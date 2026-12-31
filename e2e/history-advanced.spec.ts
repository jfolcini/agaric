// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeAlertDialog,
  attachFile,
  chooseSelectOption,
  clearConsoleErrors,
  clearInvokeCalls,
  expect,
  failNext,
  focusBlock,
  getInvokeCalls,
  installIpcRecorder,
  ipc,
  navigateToView,
  openPage,
  replaceEditorText,
  saveBlock,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

// Same risk profile as history-revert.spec.ts (shared mock op-log mutated
// and asserted within a describe) — run serially to avoid interleaving
// under fullyParallel.
test.describe.configure({ mode: 'serial' })

/**
 * E2E tests for HistoryView surfaces beyond batch revert.
 *
 * history-revert.spec.ts covers only multi-select batch revert. This file
 * extends coverage to 'Restore to here', the word-level diff toggle, the
 * op-type filter, and the op-log compaction card.
 *
 *  - There is no separate "user vs agent" or "date range" filter control in
 *    `HistoryFilterBar` today (only the op-type Select) — a per-row
 *    `is_replicated` badge exists, but it is not wired to a filter. Nothing
 *    to test there beyond what's covered below.
 */

test.describe('HistoryView — restore to here @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await installIpcRecorder(page)
  })

  test('confirmation dialog shows and Cancel leaves state intact', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await page.getByRole('button', { name: 'Add block' }).click()
    await expect(page.locator('[data-testid="sortable-block"]').last()).toBeVisible()

    await navigateToView(page, 'History')
    const firstItem = page.locator('[data-history-item]').first()
    await expect(firstItem).toBeVisible({ timeout: 5000 })

    await clearInvokeCalls(page)
    await firstItem.locator('.restore-to-here-btn').click()

    // Confirmation dialog appears with the restore-to timestamp copy.
    await expect(activeAlertDialog(page)).toBeVisible()
    await expect(page.getByText(/^Go back to .+\?$/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Go back', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible()

    // Cancel dismisses without calling the IPC.
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(activeAlertDialog(page)).not.toBeVisible()
    expect(await getInvokeCalls(page, 'restore_page_to_op')).toHaveLength(0)
  })

  test('confirming fires restore_page_to_op with the entry target and shows a toast', async ({
    page,
  }) => {
    // An empty block added on the page would be deleted on leaving it, perhaps after History
    // was read, and the entry chosen below would not be the newest one.
    await ipc(page, 'edit_block', { blockId: SEED_IDS.BLOCK_GS_1, toText: 'the newest change' })

    await navigateToView(page, 'History')
    const firstItem = page.locator('[data-history-item]').first()
    await expect(firstItem).toBeVisible({ timeout: 5000 })

    // Extract the entry's seq from the checkbox's accessible name
    // ("Select operation create_block #<seq>") so we can assert the
    // exact wire args below without hardcoding a seq value.
    const checkboxLabel = await firstItem.getByRole('checkbox').getAttribute('aria-label')
    const seqMatch = checkboxLabel?.match(/#(\d+)/)
    expect(seqMatch).not.toBeNull()
    const expectedSeq = Number(seqMatch?.[1])

    await clearInvokeCalls(page)
    await firstItem.locator('.restore-to-here-btn').click()
    await expect(activeAlertDialog(page)).toBeVisible()
    await page.getByRole('button', { name: 'Go back', exact: true }).click()
    await expect(activeAlertDialog(page)).not.toBeVisible()

    const calls = await getInvokeCalls(page, 'restore_page_to_op')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.['pageId']).toBe('__all__')
    expect(calls[0]?.['targetSeq']).toBe(expectedSeq)
    expect(typeof calls[0]?.['targetDeviceId']).toBe('string')

    // This restores to the NEWEST entry, so the sweep finds no op newer than
    // its target and reverts nothing. The rollback path itself is pinned by
    // `restore_page_to_op.json`, which targets an older op.
    await expect(page.getByText('0 operations reverted successfully')).toBeVisible()
  })
})

/** Block `blockId`'s stored text, or `null` once it is deleted (`get_block` refuses it). */
function storedText(page: Page, blockId: string): Promise<string | null> {
  return ipc<{ content: string }>(page, 'get_block', { blockId }).then(
    (row) => row.content,
    () => null,
  )
}

// History restores the whole space (`restore_page_to_op('__all__', …)`): every op after the
// chosen one is reverted, an edit and a create alike, and the page read again shows it.
test('restoring to an edit takes back every later op of the space, durably @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  const gs1 = SEED_IDS.BLOCK_GS_1
  await ipc(page, 'edit_block', { blockId: gs1, toText: 'the restore point' })
  await ipc(page, 'edit_block', { blockId: gs1, toText: 'an edit after it' })
  const { id: created } = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'content',
    content: 'a block made after it',
    parentId: SEED_IDS.PAGE_GETTING_STARTED,
    index: null,
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
  })

  await navigateToView(page, 'History')
  // The two edits are one row until it is opened.
  await page.getByRole('button', { name: '2 edits', exact: true }).click()
  await page
    .locator('[data-history-item]')
    .filter({
      has: page.locator('[data-testid="history-type-badge"][data-op-type="edit_block"]'),
    })
    .filter({ hasText: 'the restore point' })
    .locator('.restore-to-here-btn')
    .click()
  await activeAlertDialog(page).getByRole('button', { name: 'Go back', exact: true }).click()
  await expect(page.getByText(/operations reverted successfully/)).toBeVisible()

  await openPage(page, 'Getting Started')
  const row = (id: string) => page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
  await expect(row(gs1)).toHaveText('the restore point')
  await expect(row(created)).toHaveCount(0)
  expect(await storedText(page, gs1)).toBe('the restore point')
  expect(await storedText(page, created)).toBeNull()
})

test.describe('HistoryView — diff toggle @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('diff toggle renders word-level insert/delete for an edit_block entry', async ({ page }) => {
    await openPage(page, 'Getting Started')
    const editor = await focusBlock(page, 0)
    await editor.press('Control+a')
    await editor.pressSequentially('Updated welcome message')
    // Commit via blur (clicking the page title), NOT Enter (which splits
    // off a trailing empty block and would push a `create_block` op ahead
    // of the `edit_block` we want at index 0).
    await page.locator('[aria-label="Page title"]').click()
    await expect(page.locator('[data-testid="block-static"]').first()).toContainText(
      'Updated welcome message',
    )

    await navigateToView(page, 'History')
    const firstItem = page.locator('[data-history-item]').first()
    await expect(firstItem).toBeVisible({ timeout: 5000 })
    await expect(firstItem.getByTestId('history-type-badge')).toHaveText('Edit')

    await firstItem.getByRole('button', { name: 'Diff' }).click()

    const diffRegion = firstItem.locator('section[aria-label="Diff content"]')
    await expect(diffRegion).toBeVisible()
    // The real backend diffs word by word, so a change spans several `<ins>` /
    // `<del>` runs with unchanged spaces between them; the mock emits one run
    // each. Compared without whitespace, both name the same characters.
    const runs = (tag: 'ins' | 'del') => async (): Promise<string> =>
      (await diffRegion.locator(tag).allTextContents()).join('').replaceAll(/\s/g, '')
    await expect.poll(runs('ins')).toBe('Updatedwelcomemessage')
    await expect.poll(runs('del')).toBe('WelcometoAgaric!Thisisyourpersonalknowledgebase.')
  })
})

test.describe('HistoryView — filter bar @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('op type filter narrows the list to edit rows; clearing it brings create rows back', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')
    await focusBlock(page, 0)
    await replaceEditorText(page, 'Filtered edit marker')
    await saveBlock(page, 'Escape')
    await page.getByRole('button', { name: 'Add block' }).click()
    await expect(page.locator('[data-testid="sortable-block"]').last()).toBeVisible()

    await navigateToView(page, 'History')
    const badges = '[data-history-item] [data-testid="history-type-badge"]'
    const createBadges = page.locator(`${badges}[data-op-type="create_block"]`)
    await expect(createBadges.first()).toBeVisible()

    await chooseSelectOption(page, 'Filter by operation type', 'Edit')
    await expect(createBadges).toHaveCount(0)
    await expect(page.locator(`${badges}:not([data-op-type="edit_block"])`)).toHaveCount(0)
    await expect(
      page.locator('[data-history-item]', { hasText: 'Filtered edit marker' }),
    ).toBeVisible()

    await page.getByTestId('history-filter-clear').click()
    await expect(createBadges.first()).toBeVisible()
  })
})

/** Each op type option of the History filter, by its label, but Deleted for good: `history-purge.spec.ts`. */
const OP_TYPE_OPTIONS = [
  ['Edit', 'edit_block'],
  ['Create', 'create_block'],
  ['Delete', 'delete_block'],
  ['Restore', 'restore_block'],
  ['Move', 'move_block'],
  ['Add tag', 'add_tag'],
  ['Remove tag', 'remove_tag'],
  ['Add alias', 'add_page_alias'],
  ['Remove alias', 'remove_page_alias'],
  ['Set property', 'set_property'],
  ['Delete property', 'delete_property'],
  ['Property definition', 'set_property_def'],
  ['Property renamed', 'rename_property_key'],
  ['Property option renamed', 'rename_property_option'],
  ['Properties rewritten', 'rewrite_properties'],
  ['Add attachment', 'add_attachment'],
  ['Remove attachment', 'delete_attachment'],
  ['Rename attachment', 'rename_attachment'],
] as const

/** Append at least one op of every type in `OP_TYPE_OPTIONS` to Personal, through the real commands. */
async function appendOneOpOfEachType(page: Page): Promise<void> {
  const spaceId = SEED_IDS.SPACE_PERSONAL
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: 'Op Types',
    spaceId,
  })
  const child = async (content: string): Promise<string> =>
    (
      await ipc<{ id: string }>(page, 'create_block', {
        blockType: 'content',
        content,
        parentId: pageId,
        index: null,
        scope: { kind: 'active', space_id: spaceId },
        blockId: null,
      })
    ).id
  const block = await child('op target')
  await ipc(page, 'edit_block', { blockId: block, toText: 'op target edited' })
  const moved = await child('op moved')
  await ipc(page, 'move_block', { blockId: moved, newParentId: pageId, newIndex: 0 })
  const restored = await child('op restored')
  const { deleted_at } = await ipc<{ deleted_at: number }>(page, 'delete_block', {
    blockId: restored,
  })
  await ipc(page, 'restore_block', { blockId: restored, deletedAtRef: deleted_at })
  await ipc(page, 'add_tag', { blockId: block, tagId: SEED_IDS.TAG_WORK })
  await ipc(page, 'remove_tag', { blockId: block, tagId: SEED_IDS.TAG_WORK })
  await ipc(page, 'set_page_aliases', { pageId, aliases: ['op alias'] })
  await ipc(page, 'set_page_aliases', { pageId, aliases: [] })
  const def = (key: string, valueType: string, options: string | null) =>
    ipc(page, 'create_property_def', {
      spaceId,
      key,
      valueType,
      options,
      multiple: null,
      description: null,
    })
  await def('op_note', 'text', null)
  await ipc(page, 'set_property', { blockId: block, key: 'op_note', value: { value_text: 'x' } })
  await ipc(page, 'delete_property', { blockId: block, key: 'op_note' })
  await ipc(page, 'rename_property_key', { spaceId, oldKey: 'op_note', newKey: 'op_remark' })
  await def('op_stage', 'select', '["draft","final"]')
  await ipc(page, 'rename_property_option', {
    spaceId,
    key: 'op_stage',
    oldOption: 'draft',
    newOption: 'sketch',
  })
  await def('op_from', 'text', null)
  await def('op_into', 'text', null)
  const acknowledged = await ipc(page, 'preview_property_merge', {
    spaceId,
    fromKey: 'op_from',
    intoKey: 'op_into',
  })
  await ipc(page, 'merge_property_key', {
    spaceId,
    fromKey: 'op_from',
    intoKey: 'op_into',
    acknowledged,
  })
  const kept = await attachFile(page, block, 'kept.txt', 'text/plain', 'kept')
  await ipc(page, 'rename_attachment', { attachmentId: kept.id, newFilename: 'renamed.txt' })
  const removed = await attachFile(page, block, 'removed.txt', 'text/plain', 'removed')
  await ipc(page, 'delete_attachment', { attachmentId: removed.id })
  await settleBackend(page)
}

for (const [name, options] of [
  ['a block, its tags and its aliases', OP_TYPE_OPTIONS.slice(0, 9)],
  ['properties and attachments', OP_TYPE_OPTIONS.slice(9)],
] as const) {
  test(`each op type option of ${name} lists only that type, and All types brings the others back @pages`, async ({
    page,
  }) => {
    await waitForBoot(page)
    await appendOneOpOfEachType(page)
    await navigateToView(page, 'History')

    const badges = '[data-history-item] [data-testid="history-type-badge"]'
    const pick = (label: string) => chooseSelectOption(page, 'Filter by operation type', label)
    for (const [label, opType] of options) {
      await test.step(label, async () => {
        await pick(label)
        await expect(page.locator(`${badges}:not([data-op-type="${opType}"])`)).toHaveCount(0)
        await expect(page.locator(badges).first()).toHaveAttribute('data-op-type', opType)
      })
    }

    // The list is virtualized, so only its newest rows are read: the last ops appended.
    await pick('All types')
    for (const [i, opType] of [
      'delete_attachment',
      'add_attachment',
      'rename_attachment',
    ].entries()) {
      await expect(page.locator(badges).nth(i)).toHaveAttribute('data-op-type', opType)
    }
  })
}

test(
  'Retry after a failed load lists the history @pages',
  { tag: '@mock-only' },
  async ({ page }) => {
    await waitForBoot(page)
    await page.evaluate(() => {
      ;(
        window as unknown as { __injectMockError: (cmd: string, error: unknown) => void }
      ).__injectMockError('list_page_history', { kind: 'database', message: 'disk I/O error' })
    })
    await navigateToView(page, 'History')
    const banner = page.getByRole('alert').filter({ hasText: "Couldn't load the history" })
    await expect(banner).toBeVisible()
    await expect(page.locator('[data-history-item]')).toHaveCount(0)

    await page.evaluate(() => {
      ;(window as unknown as { __clearMockErrors: () => void }).__clearMockErrors()
    })
    await banner.getByRole('button', { name: 'Retry' }).click()
    await expect(banner).toHaveCount(0)
    await expect(page.locator('[data-history-item]').first()).toBeVisible()
    // The failed load is logged with `logger.error`, as the error path must be.
    clearConsoleErrors(page)
  },
)

test.describe('HistoryView — op log compaction @pages @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await installIpcRecorder(page)
  })

  // On the bridge every op was written by a command, now, so none is past the
  // 90-day window: Remove… removes nothing, and the ops stay.
  test('compaction card shows live total ops and Remove… keeps fresh ops', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await page.getByRole('button', { name: 'Add block' }).click()
    await expect(page.locator('[data-testid="sortable-block"]').last()).toBeVisible()

    await navigateToView(page, 'History')

    // The card opens collapsed, whatever its status reports: History
    // leads with the operations, not with a destructive button.
    const toggle = page.getByRole('button', { name: 'Remove old history' })
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByRole('button', { name: 'Remove…' })).toBeHidden()
    await toggle.click()
    const totalOps = page.getByTestId('compaction-total-ops')
    await expect(totalOps).toBeVisible()
    await expect(totalOps).not.toHaveText('0')
    await expect(page.getByTestId('compaction-eligible-ops')).toHaveText('0')
    const totalBefore = await totalOps.textContent()

    await clearInvokeCalls(page)
    await page.getByRole('button', { name: 'Remove…' }).click()
    await expect(activeAlertDialog(page)).toBeVisible()
    await expect(page.getByText('Remove history older than 90 days?')).toBeVisible()

    await page.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(activeAlertDialog(page)).not.toBeVisible()

    expect(await getInvokeCalls(page, 'compact_op_log_cmd')).toHaveLength(1)
    await expect(page.getByText('Removed 0 old changes')).toBeVisible()
    await expect(totalOps).toHaveText(totalBefore ?? '')
  })

  test('a failed status load shows in the card, and Retry brings the stats', async ({ page }) => {
    await failNext(page, 'get_compaction_status', 'database is locked')
    await navigateToView(page, 'History')
    await page.getByRole('button', { name: 'Remove old history' }).click()

    const error = page.getByTestId('compaction-load-error')
    await expect(error).toContainText("Couldn't check the old history")
    await error.getByRole('button', { name: 'Retry' }).click()
    await expect(page.getByTestId('compaction-total-ops')).toHaveText(/^[1-9]\d*$/)
    await expect(error).toHaveCount(0)
  })
})

test('a deletion names what was deleted, and says so once that is gone for good @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  const scope = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: 'Trip ideas',
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  const { id: blockId } = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'content',
    content: 'pack the tent',
    parentId: SEED_IDS.PAGE_GETTING_STARTED,
    index: null,
    scope,
  })
  await ipc(page, 'delete_block', { blockId: pageId })
  await ipc(page, 'delete_block', { blockId })

  const deletions = page
    .locator('[data-history-item]')
    .filter({ has: page.locator('[data-op-type="delete_block"]') })
  await navigateToView(page, 'History')
  await expect(deletions.nth(0)).toContainText('pack the tent')
  await expect(deletions.nth(1)).toContainText('Trip ideas')
  await expect(page.getByText('(deleted for good)')).toHaveCount(0)

  await ipc(page, 'purge_block', { blockId: pageId })
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'History')
  await expect(deletions.nth(0)).toContainText('pack the tent')
  await expect(deletions.nth(1)).toContainText('(deleted for good)')
})
