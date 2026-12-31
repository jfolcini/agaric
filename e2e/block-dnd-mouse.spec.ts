import {
  centerOf,
  clearInvokeCalls,
  dndClickGuardLifted,
  dragBlock,
  dragBlockWithOffset,
  expect,
  focusBlockById,
  getInvokeCalls,
  installIpcRecorder,
  openPage,
  renderedFrame,
  reopenPage,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E for MOUSE drag-and-drop of blocks (reorder / indent / nest).
 *
 * Seed: "Getting Started" → GS_1…GS_5 at positions 0..4, ULID-ascending ids.
 *
 * As with the keyboard spec, correctness is asserted on the recorded
 * `move_block` IPC payload — since #400 a 0-based `newIndex` slot (slot 0 =
 * "first child" / "top"). The four original bugs are fixed at the root, so the
 * specs assert the CORRECT slot (and faithful visual order where the mock
 * reproduces it). See src/lib/__tests__/dnd-pipeline.test.ts.
 */

const PAGE = 'Getting Started'

/** Open the seeded page once its five blocks render: `blockIds` reads the rows once. */
async function openSeededPage(page: import('@playwright/test').Page): Promise<void> {
  await openPage(page, PAGE)
  await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(5)
}

async function blockIds(page: import('@playwright/test').Page): Promise<string[]> {
  return page
    .locator('[data-testid="sortable-block"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-block-id') ?? ''))
}

async function moveCalls(
  page: import('@playwright/test').Page,
): Promise<Array<{ blockId?: string; newParentId?: string | null; newIndex?: number }>> {
  return (await getInvokeCalls(page, 'move_block')) as never
}

/** Hover a block row and return its visible drag handle locator. */
async function handleFor(page: import('@playwright/test').Page, index: number) {
  const block = page.locator('[data-testid="sortable-block"]').nth(index)
  await block.hover()
  const handle = block.locator('[data-testid="drag-handle"]')
  await expect(handle).toBeVisible()
  return handle
}

test.describe('Block drag-and-drop (mouse) @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await installIpcRecorder(page)
  })

  test('dragging a block to the TOP sends slot 0, the previously-rejected case', async ({
    page,
  }) => {
    await openSeededPage(page)
    const ids = await blockIds(page)
    const gs2 = ids[1] as string

    await clearInvokeCalls(page)
    const handle = await handleFor(page, 1) // GS_2
    const target = page.locator('[data-testid="sortable-block"]').nth(0) // onto GS_1 (top)
    await dragBlock(page, handle, target)

    await expect.poll(async () => (await moveCalls(page)).length).toBeGreaterThan(0)
    const calls = await moveCalls(page)
    const mine = calls.find((c) => c.blockId === gs2) ?? calls.at(-1)
    // "move to top" is slot 0. Pre-#400 this computed firstPos - 1 = 0/-1,
    // which the real backend rejected as `position <= 0`.
    expect(mine?.newIndex).toBe(0)
  })

  test('a downward drag lands the block at the target slot (off-by-one fixed)', async ({
    page,
  }) => {
    await openSeededPage(page)
    const ids = await blockIds(page)
    const [gs1] = ids

    await clearInvokeCalls(page)
    const handle = await handleFor(page, 0) // GS_1
    const target = page.locator('[data-testid="sortable-block"]').nth(2) // drag down onto GS_3
    await dragBlock(page, handle, target)

    // The projection-adjusted index is fed to computeDropIndex, so GS_1
    // lands at/after GS_3 (visual index 2), not one slot short.
    await expect.poll(async () => (await blockIds(page)).indexOf(gs1 as string)).toBe(2)

    // …and the slot it sent is 2 (after GS_3 in the post-removal order), no
    // longer a 1-based position colliding with a sibling.
    const calls = await moveCalls(page)
    const mine = calls.find((c) => c.blockId === gs1)
    expect(mine?.newIndex).toBe(2)
  })

  test('drag-to-indent: pushing a block right nests it under the previous sibling', async ({
    page,
  }) => {
    await openSeededPage(page)
    const ids = await blockIds(page)
    const gs2 = ids[1] as string
    const gs3 = ids[2] as string

    await clearInvokeCalls(page)
    const handle = await handleFor(page, 2) // GS_3
    const ownRow = page.locator('[data-testid="sortable-block"]').nth(2)
    // Drag in place (over itself) + push right ~2 indent levels → child of GS_2.
    await dragBlockWithOffset(page, handle, ownRow, 50)

    await expect
      .poll(async () => {
        const calls = await moveCalls(page)
        return calls.find((c) => c.blockId === gs3)?.newParentId
      })
      .toBe(gs2)
    const calls = await moveCalls(page)
    const mine = calls.find((c) => c.blockId === gs3)
    expect(mine?.newIndex).toBe(0) // #400: first child of GS_2 = slot 0
  })

  test('dropped to the right under a line, a block becomes that line’s child', async ({ page }) => {
    await openSeededPage(page)
    const [first, second, third, ...rest] = await blockIds(page)
    const rows = page.getByTestId('sortable-block')
    await rows.nth(0).hover()
    const from = await centerOf(await handleFor(page, 0), 'the grip')
    const target = await rows.nth(2).boundingBox()
    if (!target) throw new Error('no GS_3 bounding box')
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + 44, target.y + target.height * 0.8, { steps: 20 })
    await page.mouse.up()
    await dndClickGuardLifted(page)

    await reopenPage(page, PAGE)
    const levels = () =>
      page
        .locator('li[data-block-id]')
        .evaluateAll((all) =>
          all.map((li) => [li.getAttribute('data-block-id'), li.getAttribute('aria-level')]),
        )
    await expect
      .poll(levels)
      .toEqual([[second, '1'], [third, '1'], [first, '2'], ...rest.map((id) => [id, '1'])])
  })

  test('a block carried away and back onto its own row does not move', async ({ page }) => {
    await openSeededPage(page)
    const before = await blockIds(page)
    const from = await centerOf(await handleFor(page, 1), 'the grip')

    await clearInvokeCalls(page)
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x, from.y + 80, { steps: 10 })
    const overlay = page.getByTestId('sortable-block-overlay')
    await expect(overlay).toBeVisible()
    await page.mouse.move(from.x, from.y, { steps: 10 })
    await renderedFrame(page)
    await page.mouse.up()

    // The drop sends its move as it takes the overlay away.
    await expect(overlay).toHaveCount(0)
    expect(await moveCalls(page)).toEqual([])
    expect(await blockIds(page)).toEqual(before)
  })

  // A one-slot downward drag SWAPS the two blocks (dnd-kit arrayMove semantics).
  // Pre-#400 this computed a no-op position (the block's own), so the order was
  // unchanged; #400 fixes the off-by-one so the swap actually happens.
  test('dragging a block down one slot swaps it with the next', async ({ page }) => {
    await openSeededPage(page)
    const ids = await blockIds(page)
    const gs1 = ids[0] as string

    const handle = await handleFor(page, 0) // GS_1
    const target = page.locator('[data-testid="sortable-block"]').nth(1) // onto GS_2
    await dragBlock(page, handle, target)

    // GS_1 swaps below GS_2 → index 1.
    await expect.poll(async () => (await blockIds(page)).indexOf(gs1)).toBe(1)
  })
})

/**
 * #923 f2 — VISUAL drag-layer assertions.
 *
 * The reorder/IPC suite above only checks the recorded `move_block` payload and
 * final order. These tests instead inspect the IN-FLIGHT visual layer that
 * @dnd-kit renders while a drag is held (overlay ghost, indent guides, the
 * per-row drop indicator) and the Esc-to-abort contract (no move + focus
 * restored). They drive the pointer manually and DELIBERATELY do not release
 * mid-drag, so they cannot reuse `dragBlock` (which always ends with mouse-up).
 */
test.describe('Drag visual layer (#923 f2) @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await installIpcRecorder(page)
  })

  /** Press the drag handle of block `index` and move partway WITHOUT releasing. */
  async function beginDrag(page: import('@playwright/test').Page, index: number) {
    const handle = await handleFor(page, index)
    const box = await handle.boundingBox()
    if (!box) throw new Error('no handle bounding box')
    const sx = box.x + box.width / 2
    const sy = box.y + box.height / 2
    await page.mouse.move(sx, sy)
    await page.mouse.down()
    // Travel down ~1.5 rows in small steps so the {distance:8} sensor latches
    // and a real over-row is established — but never release.
    for (let i = 1; i <= 12; i++) {
      await page.mouse.move(sx, sy + (60 * i) / 12)
    }
    return { sx, sy }
  }

  test('an in-flight drag renders the overlay ghost and indent guides', async ({ page }) => {
    await openSeededPage(page)
    await beginDrag(page, 0) // lift GS_1

    // The card of the row that follows the cursor (Notion/Logseq style).
    await expect(page.locator('[data-testid="sortable-block-overlay"]')).toBeVisible()
    // Indent guides paint only while a drag is active (activeId !== null).
    await expect(page.locator('[data-testid="drag-indent-guides"]')).toBeVisible()
    // A drop indicator bar marks the projected landing edge on the over-row.
    await expect(page.locator('.drop-indicator').first()).toBeVisible()

    // Clean up: release so the afterEach/console gate isn't left mid-gesture.
    await page.mouse.up()
  })

  test('pressing Escape aborts the drag — order unchanged, no move emitted', async ({ page }) => {
    await openSeededPage(page)
    const before = await blockIds(page)

    await clearInvokeCalls(page)
    await beginDrag(page, 0) // lift GS_1
    await expect(page.locator('[data-testid="sortable-block-overlay"]')).toBeVisible()

    // Esc cancels the @dnd-kit pointer drag → handleDragCancel.
    await page.keyboard.press('Escape')
    await page.mouse.up()

    // Overlay torn down, no move emitted, order preserved — the Esc-abort
    // contract.
    await expect(page.locator('[data-testid="sortable-block-overlay"]')).toHaveCount(0)
    expect((await getInvokeCalls(page, 'move_block')).length).toBe(0)
    expect(await blockIds(page)).toEqual(before)
  })

  test('Escape after a handle drag gives the focus back to the block being edited (#923)', async ({
    page,
  }) => {
    await openSeededPage(page)
    const edited = (await blockIds(page))[2] as string
    await focusBlockById(page, edited)

    await beginDrag(page, 0) // lift GS_1
    await expect(page.locator('[data-testid="sortable-block-overlay"]')).toBeVisible()
    await page.keyboard.press('Escape')
    await page.mouse.up()

    await expect(page.locator('[data-testid="sortable-block-overlay"]')).toHaveCount(0)
    await expect(
      page.locator(
        `[data-testid="block-editor"][data-block-id="${edited}"] [contenteditable="true"]`,
      ),
    ).toBeFocused()
  })

  test('the drop indicator renders at the projected depth when nudged right', async ({ page }) => {
    await openSeededPage(page)
    const ids = await blockIds(page)
    const [, , gs3, gs4] = ids

    // The per-row drop indicator only renders on the OVER row, never on the
    // active drag row itself (`SortableBlockWrapper`: `overId === block.id &&
    // activeId !== block.id`). So holding a block over its OWN row — as the
    // drag-to-indent IPC test does — projects depth for the payload but paints
    // no visible bar. To assert the VISUAL indent we must drag onto a DIFFERENT
    // row whose projection can go deep: lift GS_3 and hold over GS_4. The drop
    // lands after GS_4 (depth 0), so the projection's `maxDepth` is 1 and a
    // rightward nudge indents the indicator under it.
    const handle = await handleFor(page, 2) // GS_3
    const box = await handle.boundingBox()
    if (!box) throw new Error('no handle bounding box')
    const targetBox = await page
      .locator('[data-testid="sortable-block"]')
      .nth(3) // GS_4
      .boundingBox()
    if (!targetBox) throw new Error('no GS_4 bounding box')
    const sx = box.x + box.width / 2
    const sy = box.y + box.height / 2
    const ty = targetBox.y + targetBox.height / 2

    await page.mouse.move(sx, sy)
    await page.mouse.down()
    // Travel down onto GS_4 to establish it as the over-row, then push right to
    // project depth +1 under GS_4.
    for (let i = 1; i <= 12; i++) await page.mouse.move(sx, sy + ((ty - sy) * i) / 12)
    for (let i = 1; i <= 12; i++) await page.mouse.move(sx + (50 * i) / 12, ty)

    // The drop-indicator bar paints on GS_4's row (the over-row), indented to
    // depth 1. It is a sibling of <SortableBlock> inside GS_4's wrapper <li>
    // (the row's `data-block-id` is on the <li>).
    const overRow = page.locator(`li[data-block-id="${gs4}"]`)
    const bar = overRow.locator('.drop-indicator').first()
    await expect(bar).toBeVisible()
    // It starts where the text will, read once the block has landed.
    const barLeft = (await bar.boundingBox())?.x ?? Number.NaN

    // The whole over-row carries the committed faint tint (Notion/Logseq
    // landing-row idiom), not just the 5px bar. The class resolves to a
    // non-transparent background-color while the drag is in flight.
    await expect(overRow).toHaveClass(/bg-\(--accent-blue\)\/5/)

    await page.mouse.up()

    // …and the tint is dropped once the drag ends (no over-target).
    await expect(overRow).not.toHaveClass(/bg-\(--accent-blue\)\/5/)

    const landed = page.locator(`li[data-block-id="${gs3}"]`)
    await expect(landed).toHaveAttribute('aria-level', '2')
    await expect
      .poll(() =>
        landed.getByTestId('block-static').evaluate((el) => {
          const inset = Number.parseFloat(getComputedStyle(el).paddingLeft)
          return el.getBoundingClientRect().left + inset
        }),
      )
      .toBeCloseTo(barLeft, 0)
  })
})
