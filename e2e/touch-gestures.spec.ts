/**
 * E2E — touch gestures on block rows.
 *
 * Runs under an iPhone-class coarse-pointer + touch context so the product's
 * touch-only surfaces and gesture hooks are live:
 *
 *   (a) hold a block and let go → BlockContextMenu. Zoom in is available for
 *       any block, and the structural ops (Indent / Dedent / Move) live behind
 *       the "Move & arrange" disclosure — `useBlockTouchLongPress`.
 *   (b) zoom into a block via the context-menu "Zoom in" item (the inline zoom
 *       bullet was removed 2026-06-20; zoom is menu-only now).
 *   (c) swipe-left-to-delete past the 200 px auto-delete threshold fires the
 *       delete + the Gmail-style "Undo" toast — `useBlockSwipeActions` +
 *       `SortableBlock`'s `handleSwipeDelete`.
 *   (d) History and Delete (moved off the gutter, 2026-06-20) are reachable
 *       from the hold-and-release context menu.
 *
 * The hold is a real touch through CDP (`touchLongPress` in helpers) because
 * the row's TouchSensor shares it; the swipe is dispatched as `TouchEvent`s
 * (`touchSwipe`) straight to the React `onTouch*` handlers.
 */

import { devices } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  ipc,
  openPageMobile,
  test,
  touchLongPress,
  touchSwipe,
  waitForBoot,
} from './helpers'

const PAGE = 'Getting Started'

const iPhone13 = devices['iPhone 13']

type Page = import('@playwright/test').Page

async function blockIds(page: Page): Promise<string[]> {
  return page
    .locator('[data-testid="sortable-block"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-block-id') ?? ''))
}

/** The block's parent as the backend holds it. */
async function parentOf(page: Page, blockId: string): Promise<string | null> {
  return (await ipc<{ parent_id: string | null }>(page, 'get_block', { blockId })).parent_id
}

/** The live children of `parentId` as the backend holds them. */
async function childIds(page: Page, parentId: string | null): Promise<string[]> {
  const { items } = await ipc<{ items: Array<{ id: string }> }>(page, 'list_blocks', {
    request: { parentId, limit: 100 },
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
  })
  return items.map((b) => b.id)
}

test.describe('Touch gestures (iPhone viewport) @editor @mobile', () => {
  test.use({
    viewport: iPhone13.viewport,
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPageMobile(page, PAGE)
  })

  // (a) — a hold released without moving opens the menu. Zoom in is available for any block, and
  // the structural ops live behind the "Move & arrange" disclosure. We expand
  // that disclosure to reach Indent and drive it (nesting GS_2 under GS_1) via
  // a pure touch path.
  test('hold-and-release opens BlockContextMenu with Zoom + Move & arrange (Indent/Dedent/Move)', async ({
    page,
  }) => {
    const ids = await blockIds(page)
    const gs1 = ids[0] as string
    const gs2 = ids[1] as string

    // Scope to the ACTIVE (last-mounted) menu. The BlockContextMenu unmounts
    // via a fade/zoom animation, so when one menu is dismissed and the next is
    // held open the two portals can briefly coexist — a root-level
    // `getByRole('menu')` then trips strict-mode ("resolved to 2 elements").
    // `.last()` always picks the freshly-opened menu (mirrors the `activeMenu`
    // helper in helpers.ts).
    const activeMenu = () => page.getByRole('menu', { name: 'Block actions' }).last()

    // Leaf block: Zoom in is available (ungated, 2026-06-20). The structural ops
    // (Indent / Dedent / Move) are collapsed behind the "Move & arrange"
    // disclosure; expand it to reveal them.
    await touchLongPress(page, `[data-testid="block-static"][data-block-id="${gs1}"]`)
    let menu = activeMenu()
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Zoom in' })).toBeVisible()
    await menu.getByRole('menuitem', { name: 'Move & arrange' }).click()
    await expect(menu.getByRole('menuitem', { name: 'Indent' })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Dedent' })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Move up' })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Move down' })).toBeVisible()

    // Dismiss this menu before opening the next (the spec never clicked an
    // action on GS_1's menu, so it would otherwise stay open and collide with
    // GS_2's menu). Escape → `onClose`; wait for full unmount.
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu', { name: 'Block actions' })).toHaveCount(0)

    // Make GS_1 a parent: hold GS_2 → Move & arrange → Indent (nests it).
    await touchLongPress(page, `[data-testid="block-static"][data-block-id="${gs2}"]`)
    menu = activeMenu()
    await expect(menu).toBeVisible()
    await menu.getByRole('menuitem', { name: 'Move & arrange' }).click()
    await menu.getByRole('menuitem', { name: 'Indent' }).click()
    await expect.poll(() => parentOf(page, gs2)).toBe(gs1)
  })

  // (b) — zooming into a block via the context-menu "Zoom in" item swaps the
  // visible block set to the block's own subtree, so the BlockZoomBar
  // breadcrumb trail appears. Zoom is available for any block (the old inline
  // zoom bullet was removed 2026-06-20).
  test('zooming via the context-menu Zoom in item shows the breadcrumb trail', async ({ page }) => {
    const ids = await blockIds(page)
    const gs1 = ids[0] as string
    const activeMenu = () => page.getByRole('menu', { name: 'Block actions' }).last()

    await touchLongPress(page, `[data-testid="block-static"][data-block-id="${gs1}"]`)
    const menu = activeMenu()
    await expect(menu).toBeVisible()
    await menu.getByRole('menuitem', { name: 'Zoom in' }).click()

    await expect(page.getByRole('navigation', { name: /zoom breadcrumbs/i })).toBeVisible()
  })

  // (c) — a long left swipe past the 200 px auto-delete threshold deletes the
  // block and shows the recoverable "Undo" toast.
  test('swipe-left past the threshold deletes the block and shows the Undo toast', async ({
    page,
  }) => {
    const ids = await blockIds(page)
    const gs1 = ids[0] as string
    const pageId = await parentOf(page, gs1)
    const before = await childIds(page, pageId)
    expect(before).toContain(gs1)

    // 220 px left swipe > AUTO_DELETE_THRESHOLD (200) → immediate delete.
    await touchSwipe(page, `[data-testid="sortable-block"][data-block-id="${gs1}"]`, -220)

    // The Gmail-style undo toast ("Block deleted" + "Undo") is the recoverability net.
    const toasts = page.getByLabel('Notifications alt+T')
    await expect(toasts.getByText('Block deleted')).toBeVisible()
    await expect(toasts.getByRole('button', { name: 'Undo' })).toBeVisible()

    // The backend no longer lists it under its page.
    await expect.poll(() => childIds(page, pageId)).toEqual(before.filter((id) => id !== gs1))
  })

  // (e) — a right swipe past the indent threshold nests the block under the one above; a short
  // left swipe takes it out again; a longer left swipe reveals Delete, which a tap runs.
  test('swipe right indents, a short swipe left outdents, and the revealed Delete deletes', async ({
    page,
  }) => {
    const [gs1, gs2] = (await blockIds(page)) as [string, string]
    const row = `[data-testid="sortable-block"][data-block-id="${gs2}"]`
    const pageId = await parentOf(page, gs1)

    // Past INDENT_THRESHOLD right; inside the OUTDENT_THRESHOLD..OUTDENT_MAX band left
    // (`use-block-swipe-actions.ts`).
    await touchSwipe(page, row, 80)
    await expect.poll(() => parentOf(page, gs2)).toBe(gs1)
    await touchSwipe(page, row, -80)
    await expect.poll(() => parentOf(page, gs2)).toBe(pageId)

    // Past OUTDENT_MAX and short of AUTO_DELETE_THRESHOLD: Delete is revealed.
    await touchSwipe(page, row, -150)
    await page
      .getByTestId('swipe-delete-action')
      .getByRole('button', { name: 'Delete block' })
      .tap()
    await expect.poll(() => childIds(page, pageId)).not.toContain(gs2)
  })

  test('a right swipe on a row showing Delete closes it, and does not indent', async ({ page }) => {
    const [gs1, gs2] = (await blockIds(page)) as [string, string]
    const row = `[data-testid="sortable-block"][data-block-id="${gs2}"]`
    const pageId = await parentOf(page, gs1)
    const deleteButton = page
      .getByTestId('swipe-delete-action')
      .getByRole('button', { name: 'Delete block' })

    await touchSwipe(page, row, -150)
    await expect(deleteButton).toBeVisible()
    await touchSwipe(page, row, 80)
    await expect(deleteButton).toHaveCount(0)

    expect(await parentOf(page, gs2)).toBe(pageId)
    // Closed, the row indents again.
    await touchSwipe(page, row, 80)
    await expect.poll(() => parentOf(page, gs2)).toBe(gs1)
  })

  // (d) — History and Delete moved off the gutter (2026-06-20) into the
  // context menu. Assert both are reachable there on touch.
  test('hold-and-release menu surfaces History and Delete', async ({ page }) => {
    const ids = await blockIds(page)
    const gs1 = ids[0] as string
    const activeMenu = () => page.getByRole('menu', { name: 'Block actions' }).last()

    await touchLongPress(page, `[data-testid="block-static"][data-block-id="${gs1}"]`)
    const menu = activeMenu()
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'History' })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Delete' })).toBeVisible()
  })
})
