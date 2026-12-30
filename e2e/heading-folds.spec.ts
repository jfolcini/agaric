import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  dragBlock,
  expect,
  expect44,
  focusBlockById,
  ipc,
  openPage,
  openPageMobile,
  reopenPage,
  test,
  waitForBoot,
} from './helpers'

/**
 * #7040 S5b — a heading's fold hides its children, then the blocks after it at
 * its depth, up to the next heading of the same or a higher level; a nested
 * heading's stops at the end of its parent. Folds keep block folds' state: a
 * folded H1's unfold shows each fold inside it as it was.
 */

const PAGE = 'Heading Folds'
const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }

type Ids = Record<
  | 'pageId'
  | 'alpha'
  | 'intro'
  | 'beta'
  | 'betaOne'
  | 'betaChild'
  | 'gamma'
  | 'gammaOne'
  | 'lone'
  | 'delta'
  | 'outer'
  | 'nested'
  | 'nestedOne'
  | 'tail',
  string
>

async function add(page: Page, parentId: string, content: string): Promise<string> {
  const row = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'content',
    content,
    parentId,
    index: null,
    scope: SCOPE,
    blockId: null,
  })
  return row.id
}

/**
 * The page:
 *
 *     # Alpha
 *     intro
 *     ## Beta
 *     beta one
 *       beta child zulu
 *     ## Gamma
 *     gamma one
 *     ### Lone
 *     # Delta
 *     outer
 *       ## Nested
 *       nested one
 *     tail
 */
async function seed(page: Page): Promise<Ids> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: PAGE,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  const alpha = await add(page, pageId, '# Alpha')
  const intro = await add(page, pageId, 'intro')
  const beta = await add(page, pageId, '## Beta')
  const betaOne = await add(page, pageId, 'beta one')
  const betaChild = await add(page, betaOne, 'beta child zulu')
  const gamma = await add(page, pageId, '## Gamma')
  const gammaOne = await add(page, pageId, 'gamma one')
  const lone = await add(page, pageId, '### Lone')
  const delta = await add(page, pageId, '# Delta')
  const outer = await add(page, pageId, 'outer')
  const nested = await add(page, outer, '## Nested')
  const nestedOne = await add(page, outer, 'nested one')
  const tail = await add(page, pageId, 'tail')
  return {
    pageId,
    alpha,
    intro,
    beta,
    betaOne,
    betaChild,
    gamma,
    gammaOne,
    lone,
    delta,
    outer,
    nested,
    nestedOne,
    tail,
  }
}

const row = (page: Page, id: string): Locator => page.locator(`li[data-block-id="${id}"]`)

/** The ids of the rows shown, in order. */
function shown(page: Page): Promise<string[]> {
  return page
    .locator('[data-testid="sortable-block"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-block-id') ?? ''))
}

/** The ids the backend holds under `parentId`, in stored order. */
async function stored(page: Page, parentId: string): Promise<string[]> {
  const resp = await ipc<{ items: { id: string }[] }>(page, 'list_blocks', {
    request: { parentId, limit: 100 },
    scope: SCOPE,
  })
  return resp.items.map((item) => item.id)
}

/** Fold or unfold block `id` by its chevron. */
async function toggle(page: Page, id: string): Promise<void> {
  const target = row(page, id)
  await target.hover()
  await target.getByTestId('collapse-toggle').click()
}

test.describe('Heading folds @editor @search', () => {
  let ids: Ids
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    ids = await seed(page)
    await openPage(page, PAGE)
    await expect(row(page, ids.tail)).toBeVisible()
  })

  test('folding an H2 hides its section up to the next H2 and stops there', async ({ page }) => {
    await toggle(page, ids.beta)
    await expect(row(page, ids.beta).getByTestId('collapse-toggle')).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    await expect
      .poll(() => shown(page))
      .toEqual([
        ids.alpha,
        ids.intro,
        ids.beta,
        ids.gamma,
        ids.gammaOne,
        ids.lone,
        ids.delta,
        ids.outer,
        ids.nested,
        ids.nestedOne,
        ids.tail,
      ])
  })

  test('the page menu folds every heading and unfolds them, in blocks and as one page', async ({
    page,
  }) => {
    const all = await shown(page)
    const choose = async (name: string) => {
      await page.getByRole('button', { name: 'Page actions', exact: true }).click()
      await page.getByRole('menuitem', { name, exact: true }).click()
    }
    await choose('Collapse all headings')
    await expect.poll(() => shown(page)).toEqual([ids.alpha, ids.delta])

    await page.getByRole('radio', { name: 'Page', exact: true }).click()
    const lines = page.locator('[data-page-block-id]:not(.page-block-hidden)')
    await expect(lines).toHaveCount(2)
    await choose('Expand all headings')
    await expect(lines).toHaveCount(all.length)

    await page.getByRole('radio', { name: 'Blocks', exact: true }).click()
    await expect.poll(() => shown(page)).toEqual(all)
  })

  test('the palette folds the section being written in, and the caret goes to its heading', async ({
    page,
  }) => {
    await focusBlockById(page, ids.betaOne)
    await page.keyboard.press('Control+p')
    await page.keyboard.type('Collapse all headings')
    await page.locator('[cmdk-item]').filter({ hasText: 'Collapse all headings' }).click()

    await expect.poll(() => shown(page)).toEqual([ids.alpha, ids.delta])
    await expect(row(page, ids.alpha).locator('.ProseMirror')).toBeFocused()
    await page.keyboard.type('My ')
    await expect(row(page, ids.alpha)).toContainText('My Alpha')
    await expect.poll(() => shown(page)).toEqual([ids.alpha, ids.delta])
  })

  test('a heading with nothing to fold has no chevron', async ({ page }) => {
    await row(page, ids.lone).hover()
    await expect(row(page, ids.gamma).getByTestId('collapse-toggle')).toHaveCount(1)
    await expect(row(page, ids.lone).getByTestId('collapse-toggle')).toHaveCount(0)
  })

  test("a folded H1 hides its H2 sections, and its unfold restores the H2's and an inner fold", async ({
    page,
  }) => {
    await toggle(page, ids.betaOne)
    await toggle(page, ids.gamma)
    await toggle(page, ids.alpha)
    await expect
      .poll(() => shown(page))
      .toEqual([ids.alpha, ids.delta, ids.outer, ids.nested, ids.nestedOne, ids.tail])

    await toggle(page, ids.alpha)
    await expect
      .poll(() => shown(page))
      .toEqual([
        ids.alpha,
        ids.intro,
        ids.beta,
        ids.betaOne,
        ids.gamma,
        ids.delta,
        ids.outer,
        ids.nested,
        ids.nestedOne,
        ids.tail,
      ])
  })

  test("a nested heading's fold stays within its parent", async ({ page }) => {
    await toggle(page, ids.nested)
    await expect
      .poll(() => shown(page))
      .toEqual([
        ids.alpha,
        ids.intro,
        ids.beta,
        ids.betaOne,
        ids.betaChild,
        ids.gamma,
        ids.gammaOne,
        ids.lone,
        ids.delta,
        ids.outer,
        ids.nested,
        ids.tail,
      ])
  })

  test('folding a heading while editing a block in its section hides that block', async ({
    page,
  }) => {
    await focusBlockById(page, ids.gammaOne)
    await toggle(page, ids.gamma)
    await expect(row(page, ids.gammaOne)).toHaveCount(0)
    await expect(row(page, ids.delta)).toBeVisible()
  })

  test('the collapse shortcut folds the heading being edited', async ({ page }) => {
    await focusBlockById(page, ids.gamma)
    await page.keyboard.press('Control+.')
    await expect(row(page, ids.gammaOne)).toHaveCount(0)
    await expect(row(page, ids.lone)).toHaveCount(0)
    await expect(row(page, ids.delta)).toBeVisible()
  })

  test('Enter at the end of a folded heading unfolds it and starts its section with a new block', async ({
    page,
  }) => {
    await toggle(page, ids.beta)
    await expect(row(page, ids.betaOne)).toHaveCount(0)

    await focusBlockById(page, ids.beta)
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')

    const editor = page.locator('[data-testid="block-editor"] [contenteditable="true"]')
    await expect(editor).toHaveText('')
    await expect(editor).toBeFocused()
    const created = await editor.evaluate(
      (el) => el.closest('[data-block-id]')?.getAttribute('data-block-id') ?? '',
    )
    await expect(row(page, ids.betaOne)).toBeVisible()
    const order = await shown(page)
    expect(order.slice(order.indexOf(ids.beta), order.indexOf(ids.beta) + 3)).toEqual([
      ids.beta,
      created,
      ids.betaOne,
    ])

    // Unfolded for good, not only shown while the caret is in the section.
    await focusBlockById(page, ids.tail)
    await expect(row(page, ids.betaOne)).toBeVisible()
    await expect(row(page, ids.beta).getByTestId('collapse-toggle')).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })

  test('Enter at the end of a folded heading with a child makes the new block its first child', async ({
    page,
  }) => {
    const kid = await add(page, ids.gamma, 'gamma kid')
    await reopenPage(page, PAGE)
    await toggle(page, ids.gamma)
    await expect(row(page, ids.gammaOne)).toHaveCount(0)

    await focusBlockById(page, ids.gamma)
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')

    const editor = page.locator('[data-testid="block-editor"] [contenteditable="true"]')
    await expect(editor).toHaveText('')
    const created = await editor.evaluate(
      (el) => el.closest('[data-block-id]')?.getAttribute('data-block-id') ?? '',
    )
    await expect.poll(() => stored(page, ids.gamma)).toEqual([created, kid])
    expect(await stored(page, ids.pageId)).toEqual([
      ids.alpha,
      ids.intro,
      ids.beta,
      ids.betaOne,
      ids.gamma,
      ids.gammaOne,
      ids.lone,
      ids.delta,
      ids.outer,
      ids.tail,
    ])
    await expect(row(page, ids.gammaOne)).toBeVisible()
  })

  test('Ctrl+Shift+↑/↓ moves a folded heading with its section over a folded neighbour', async ({
    page,
  }) => {
    const order = [
      ids.alpha,
      ids.intro,
      ids.beta,
      ids.betaOne,
      ids.gamma,
      ids.gammaOne,
      ids.lone,
      ids.delta,
      ids.outer,
      ids.tail,
    ]
    await toggle(page, ids.beta)
    await toggle(page, ids.gamma)
    await focusBlockById(page, ids.gamma)

    await page.keyboard.press('Control+Shift+ArrowUp')
    await expect
      .poll(() => stored(page, ids.pageId))
      .toEqual([
        ids.alpha,
        ids.intro,
        ids.gamma,
        ids.gammaOne,
        ids.lone,
        ids.beta,
        ids.betaOne,
        ids.delta,
        ids.outer,
        ids.tail,
      ])
    await expect
      .poll(() => shown(page))
      .toEqual([
        ids.alpha,
        ids.intro,
        ids.gamma,
        ids.beta,
        ids.delta,
        ids.outer,
        ids.nested,
        ids.nestedOne,
        ids.tail,
      ])

    await page.keyboard.press('Control+Shift+ArrowDown')
    await expect.poll(() => stored(page, ids.pageId)).toEqual(order)
  })

  test('a block moved into a folded section unfolds it, for good', async ({ page }) => {
    await toggle(page, ids.beta)
    await focusBlockById(page, ids.intro)
    await page.keyboard.press('Control+Shift+ArrowDown')
    await expect
      .poll(() => stored(page, ids.pageId))
      .toEqual([
        ids.alpha,
        ids.beta,
        ids.betaOne,
        ids.intro,
        ids.gamma,
        ids.gammaOne,
        ids.lone,
        ids.delta,
        ids.outer,
        ids.tail,
      ])

    await focusBlockById(page, ids.tail)
    await expect(row(page, ids.intro)).toBeVisible()
    await expect(row(page, ids.betaOne)).toBeVisible()
    await reopenPage(page, PAGE)
    await expect(row(page, ids.tail)).toBeVisible()
    await expect(row(page, ids.intro)).toBeVisible()
    await expect(row(page, ids.beta).getByTestId('collapse-toggle')).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })

  test('a block dropped into a folded section unfolds it', async ({ page }) => {
    await toggle(page, ids.beta)
    const source = page.locator(`[data-testid="sortable-block"][data-block-id="${ids.intro}"]`)
    await source.hover()
    await dragBlock(
      page,
      source.locator('[data-testid="drag-handle"]'),
      page.locator(`[data-testid="sortable-block"][data-block-id="${ids.beta}"]`),
    )
    await expect.poll(async () => (await stored(page, ids.pageId)).indexOf(ids.intro)).toBe(3)

    await focusBlockById(page, ids.tail)
    await expect(row(page, ids.intro)).toBeVisible()
    await expect(row(page, ids.beta).getByTestId('collapse-toggle')).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })

  test('a heading moved above a folded one unfolds it as its own section joins it', async ({
    page,
  }) => {
    await toggle(page, ids.beta)
    await focusBlockById(page, ids.gamma)
    await page.keyboard.press('Control+Shift+ArrowUp')
    await expect.poll(async () => (await stored(page, ids.pageId)).indexOf(ids.gamma)).toBe(2)

    await focusBlockById(page, ids.tail)
    await expect(row(page, ids.gammaOne)).toBeVisible()
    await expect(row(page, ids.beta).getByTestId('collapse-toggle')).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })

  test('a block indented into a folded section unfolds it', async ({ page }) => {
    await toggle(page, ids.gamma)
    await focusBlockById(page, ids.delta)
    await page.keyboard.press('Tab')
    await expect.poll(() => stored(page, ids.lone)).toEqual([ids.delta])

    // Above the section: a block focused in it would show it either way.
    await focusBlockById(page, ids.alpha)
    await expect(row(page, ids.delta)).toBeVisible()
    await expect(row(page, ids.gamma).getByTestId('collapse-toggle')).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })

  test('find reveals a match inside a folded section', async ({ page }) => {
    await toggle(page, ids.beta)
    await expect(page.getByText('beta child zulu')).toHaveCount(0)

    await page.keyboard.down('Control')
    await page.keyboard.press('f')
    await page.keyboard.up('Control')
    await page.getByTestId('in-page-find-input').fill('zulu')
    await expect(page.getByTestId('in-page-find-counter')).toHaveText('1 of 1')
    await expect(page.getByText('beta child zulu')).toBeInViewport()
  })

  test('the fold survives navigating away and back', async ({ page }) => {
    await toggle(page, ids.beta)
    await expect(row(page, ids.betaOne)).toHaveCount(0)

    await reopenPage(page, PAGE)
    await expect(row(page, ids.tail)).toBeVisible()
    await expect(row(page, ids.betaOne)).toHaveCount(0)
    await expect(row(page, ids.gamma)).toBeVisible()
    await expect(row(page, ids.beta).getByTestId('collapse-toggle')).toHaveAttribute(
      'aria-expanded',
      'false',
    )
  })
})

const iPhone13 = devices['iPhone 13']

test.describe('Heading folds on a phone @editor @mobile', () => {
  test.use({
    viewport: iPhone13.viewport,
    userAgent: iPhone13.userAgent,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    isMobile: iPhone13.isMobile,
    hasTouch: iPhone13.hasTouch,
  })

  test("a top-level heading's chevron folds its section from a 44 px target", async ({ page }) => {
    await waitForBoot(page)
    const ids = await seed(page)
    await openPageMobile(page, PAGE)
    const chevron = row(page, ids.beta).getByTestId('collapse-toggle')
    await expect(chevron).toBeVisible()
    await expect44(chevron, 'heading chevron')

    await chevron.tap()
    await expect(row(page, ids.betaOne)).toHaveCount(0)
    await expect(row(page, ids.gamma)).toBeVisible()
  })
})
