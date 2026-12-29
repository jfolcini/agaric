// @real-backend
/**
 * E2E coverage for the path-style `<Breadcrumb>` primitive.
 *
 * Two consumer surfaces use the primitive — both must keep working through
 * The visual redesign (text-link styling, `aria-current="page"` on
 * the final crumb):
 *
 * 1. **`BlockZoomBar`** — the zoom trail (`Home › Ancestor › … › Current`)
 *    that appears above the editor when a block is zoomed via the context
 *    menu's "Zoom in" action. We build a 3-deep nested block hierarchy out
 *    of the seeded "Getting Started" page (using the documented
 *    `Ctrl+Shift+ArrowRight` indent shortcut), zoom into the leaf, and
 *    assert: (a) the breadcrumb `<nav>` renders with Home + 3 ancestor
 *    crumbs (4 visible crumbs total — Home is the leading icon), (b) the
 * Final crumb carries `aria-current="page"` per (c) clicking
 *    an intermediate `[data-zoom-crumb]` element navigates the zoom level
 *    to that ancestor (the new active crumb's id matches the clicked
 *    ancestor's block id).
 *
 * 2. **`PageHeader` namespace breadcrumb** — stands above the title of a page
 *    inside a folder (`Work/Project/Page A`). A folder opens the page with that
 *    title, or Pages at the folder when there is none.
 *
 * Selectors:
 *   - `[data-zoom-crumb]`        — every crumb in the BlockZoomBar trail
 * (preserved by the primitive)
 *   - `[data-breadcrumb-crumb]`  — every crumb across both surfaces
 * `[aria-current="page"]` — final crumb, ARIA value
 *
 * Pre- the breadcrumb had no e2e coverage at all
 * (`grep -ri "breadcrumb\|zoom-crumb\|data-breadcrumb" e2e/` returned empty);
 * this spec is the first.
 */

import {
  createPageFromPagesView,
  expect,
  focusBlockById,
  navigateToView,
  openPage,
  test,
  waitForBoot,
} from './helpers'

test.describe('Breadcrumb navigation — BlockZoomBar zoom trail @pages @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('zoom into a deeply-nested block renders Home + ancestor crumbs', async ({ page }) => {
    await openPage(page, 'Getting Started')

    // The seeded "Getting Started" page has 5 sibling content blocks
    // (GS_1…GS_5), all at depth 1. Build a 3-deep hierarchy by indenting
    // GS_3 under GS_2, then GS_4 twice so it lands as a grandchild.
    //
    // Ctrl+Shift+ArrowRight is the documented indent shortcut
    // (`src/editor/use-block-keyboard.ts:152`). Each press makes the
    // focused block a child of its preceding sibling.

    const blocks = page.locator('[data-testid="sortable-block"]')

    // Capture every block's id up-front. `[data-testid="sortable-block"]`
    // wrappers always render regardless of focus state (the inner
    // EditableBlock toggles between StaticBlock and the roving editor),
    // so this list is stable through the indent sequence below — unlike
    // `[data-testid="block-static"]`-by-nth, which shifts when one
    // block is in editor mode.
    const blockIds = await blocks.evaluateAll((els) =>
      els.map((el) => el.getAttribute('data-block-id') ?? ''),
    )
    expect(blockIds).toHaveLength(5)
    const [, , gs3Id, gs4Id] = blockIds

    // Step 1: indent GS_3 once → child of GS_2.
    //
    // `focusBlock(page, 2)` would also work for the first focus call
    // (no other block is focused yet), but we use the explicit
    // block-id selector throughout the test so the second focus
    // (`focusBlock(page, …)` after another block is focused) doesn't
    // hit the static-block index-shift case.
    await focusBlockById(page, gs3Id ?? '')
    await page.keyboard.press('Control+Shift+ArrowRight')
    // Wait for indentation to apply (paddingLeft increases on the indented
    // block). Use the same polling style as keyboard-shortcuts.spec.ts.
    await expect
      .poll(async () =>
        Number.parseInt(
          await blocks.nth(2).evaluate((el) => window.getComputedStyle(el).paddingLeft),
          10,
        ),
      )
      .toBeGreaterThan(0)

    // Step 2: indent GS_4 twice → first to depth 2 (under GS_2 alongside
    // GS_3), then to depth 3 (under GS_3, the leaf). Switching focus
    // from GS_3 to GS_4 has to go via Escape first: clicking a
    // block-static while another block holds the roving editor fires
    // the previous editor's blur AND the new block's focus in the same
    // pointer-down/click pair, and the order in which `setFocused(null)`
    // (from blur) vs. `mount(newId)` (from focus) settle is not
    // race-stable — Escape lets us drain the blur path deterministically
    // before clicking the new target.
    await page.keyboard.press('Escape')
    await focusBlockById(page, gs4Id ?? '')
    await page.keyboard.press('Control+Shift+ArrowRight')
    await page.keyboard.press('Control+Shift+ArrowRight')

    // Confirm GS_4 is now strictly more indented than GS_3 (the depth-2
    // sibling). Both have non-zero paddingLeft; GS_4's must exceed GS_3's.
    await expect
      .poll(async () => {
        const gs3 = Number.parseInt(
          await blocks.nth(2).evaluate((el) => window.getComputedStyle(el).paddingLeft),
          10,
        )
        const gs4 = Number.parseInt(
          await blocks.nth(3).evaluate((el) => window.getComputedStyle(el).paddingLeft),
          10,
        )
        return gs4 - gs3
      })
      .toBeGreaterThan(0)

    // Capture GS_3's block id — a non-leaf in our hierarchy, which is what
    // we zoom into. Zoom works on any block now (the menu's "Zoom in" is
    // ungated as of 2026-06-20), so GS_3 vs GS_4 is arbitrary here; we keep
    // GS_3 because the breadcrumb-trail behaviour the test exercises (Home +
    // every ancestor + the zoomed block as the active crumb) reads most
    // clearly with at least one ancestor between it and the leaf.
    const leafBlock = blocks.nth(2)
    const leafId = await leafBlock.getAttribute('data-block-id')
    expect(leafId).toBe(gs3Id)

    // Blur the editor before right-clicking so the BlockContextMenu's
    // own contextmenu handler wins over any in-editor context handler
    // — without this the right-click can land on the still-focused
    // ProseMirror surface, which suppresses the BlockContextMenu and
    // leaves our `[role="menu"]` lookup to time out.
    await page.keyboard.press('Escape')

    // Right-click the zoom target and choose "Zoom in" from the
    // context menu.
    await leafBlock.click({ button: 'right' })
    const menu = page.locator('[role="menu"]')
    await expect(menu).toBeVisible()
    await menu.locator('[role="menuitem"]', { hasText: 'Zoom in' }).click()

    // BlockZoomBar should now be visible with the breadcrumb trail.
    const breadcrumbNav = page.getByRole('navigation', { name: /zoom breadcrumbs/i })
    await expect(breadcrumbNav).toBeVisible()

    // Trail walks GS_3 → GS_2 (GS_2's parent is the page itself, which
    // is not in the per-page block list, so the loop stops there).
    // BlockZoomBar prepends the Home icon, so the visible trail has
    // 3 `[data-zoom-crumb]` elements: Home + 2 ancestor crumbs.
    const crumbs = breadcrumbNav.locator('[data-zoom-crumb]')
    await expect(crumbs).toHaveCount(3)

    // The final crumb is the active one — it must be a span with
    // Aria-current="page" (visual smoke check).
    const activeCrumb = breadcrumbNav.locator('[aria-current="page"]')
    await expect(activeCrumb).toBeVisible()
    await expect(activeCrumb).toHaveAttribute('data-zoom-crumb', leafId ?? '')

    // The active crumb is rendered as a <span>, not a <button>.
    const activeTag = await activeCrumb.evaluate((el) => el.tagName.toLowerCase())
    expect(activeTag).toBe('span')

    // Click an intermediate ancestor (one level up from the zoom target —
    // the crumb at index 1 in the visible trail: Home, [GS_2], [GS_3 active]).
    const ancestorCrumb = crumbs.nth(1) // GS_2
    const ancestorId = await ancestorCrumb.getAttribute('data-zoom-crumb')
    expect(ancestorId).toBeTruthy()
    await ancestorCrumb.click()

    // After click, the zoom level moves to the ancestor — its crumb is
    // now the active one (`aria-current="page"`).
    await expect(breadcrumbNav.locator('[aria-current="page"]')).toHaveAttribute(
      'data-zoom-crumb',
      ancestorId ?? '',
    )
  })
})

test.describe('Breadcrumb navigation — PageHeader namespace path @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('the path stands above the title, also in Focus mode, and a folder opens as its page or in Pages', async ({
    page,
  }) => {
    await navigateToView(page, 'Pages')
    await createPageFromPagesView(page, 'Work/Project')
    await navigateToView(page, 'Pages')
    await createPageFromPagesView(page, 'Work/Project/Page A')

    const path = page.getByRole('navigation', { name: 'Page breadcrumb' })
    const title = page.locator('.page-header').getByRole('textbox', { name: 'Page title' })
    const aboveTitle = async () => {
      const [pathBox, titleBox] = [await path.boundingBox(), await title.boundingBox()]
      return pathBox !== null && titleBox !== null && pathBox.y + pathBox.height <= titleBox.y
    }
    await expect.poll(aboveTitle).toBe(true)
    await expect(path.locator('[aria-current="page"]')).toHaveText('Page A')

    await page.keyboard.press('F11')
    await expect(page.getByRole('button', { name: 'Exit Focus mode' })).toBeVisible()
    await expect.poll(aboveTitle).toBe(true)
    await page.keyboard.press('F11')

    // `Work/Project` is a page.
    await path.getByRole('button', { name: 'Project', exact: true }).click()
    await expect(title).toHaveText('Work/Project')

    // `Work` is only a folder. The last search in Pages would hide what it holds.
    await navigateToView(page, 'Pages')
    await page.getByPlaceholder('Search pages...').fill('Page A')
    await page
      .locator('[data-page-item]')
      .getByRole('button', { name: /Page A/ })
      .first()
      .click()
    await expect(title).toHaveText('Work/Project/Page A')
    await path.getByRole('button', { name: 'Work', exact: true }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Pages' })).toBeVisible()
    await expect(page.locator('[data-page-item]')).toHaveText([/Project/, /Page A/])
  })

  test('at phone width the parts of a long path keep apart and inside the screen', async ({
    page,
  }) => {
    await navigateToView(page, 'Pages')
    await createPageFromPagesView(
      page,
      'A folder with quite a long name/Second level folder here/Third one/A page with a long title',
    )
    await page.setViewportSize({ width: 390, height: 844 })

    const parts = page
      .getByRole('navigation', { name: 'Page breadcrumb' })
      .locator('[data-breadcrumb-crumb]')
    await expect(parts).toHaveCount(4)
    await expect
      .poll(() =>
        parts.evaluateAll((els) => {
          const boxes = els.map((el) => el.getBoundingClientRect())
          return boxes.every((box, i) => box.right <= (boxes[i + 1]?.left ?? innerWidth))
        }),
      )
      .toBe(true)
  })
})
