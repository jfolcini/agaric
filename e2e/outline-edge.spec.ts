/**
 * The outline on one left edge, on a 1440 px desktop and a phone, in
 * block mode against the mock: the page title, Add block, the references
 * heading and each top-level block's first glyph (its text, or a task's
 * checkbox) start at one x, the grip and the chevron hanging left of it; a
 * child starts one indent step in; a faint guide
 * runs down each nesting level from its block's bullet without taking a click;
 * a parent's chevron sits just clear of its first glyph, folding its children,
 * except on a phone, where it ends its row with a 44 px target and leaves the
 * checkbox's whole hit area to a task. A
 * bullet's dot anchors its guide and, collapsed, wears a ring in place of its
 * resting chevron; hover marks the whole row, grip and chevron inside.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, ipc, openPage, openPageMobile, test, waitForBoot } from './helpers'

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const TITLE = 'Outline edge'

type Row = [depth: number, text: string, todo?: 'TODO']
const ROWS: readonly Row[] = [
  [0, 'A plain line'],
  [0, 'A task', 'TODO'],
  [0, 'A parent'],
  [1, 'A child'],
  [2, 'A grandchild'],
  [0, 'A task parent', 'TODO'],
  [1, 'Its subtask'],
]
const PARENT = 2
const CHILD = 3
const GRANDCHILD = 4
const TASK_PARENT = 5

/** The page, its rows, and a page linking to it, so the references heading shows. */
async function seed(page: Page): Promise<string[]> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: TITLE,
    spaceId: SCOPE.space_id,
  })
  const ids: string[] = []
  const atDepth: string[] = [pageId]
  for (const [depth, content, todo] of ROWS) {
    const row = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: atDepth[depth],
      index: null,
      scope: SCOPE,
    })
    if (todo !== undefined) await ipc(page, 'set_todo_state', { blockId: row.id, state: todo })
    atDepth[depth + 1] = row.id
    ids.push(row.id)
  }
  const linker = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: 'Outline linker',
    spaceId: SCOPE.space_id,
  })
  await ipc(page, 'create_block', {
    blockType: 'content',
    content: `See [[${pageId}]]`,
    parentId: linker,
    index: null,
    scope: SCOPE,
  })
  return ids
}

const row = (page: Page, id: string | undefined): Locator =>
  page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)

/** The left edge of `el`'s first glyph: a task's checkbox, an icon, or its first character. */
function glyphX(locator: Locator): Promise<number> {
  return locator.evaluate((el) => {
    if (el.matches('.task-checkbox')) return el.getBoundingClientRect().left
    const first = el.querySelector('.task-checkbox, svg')
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) =>
        (n.textContent ?? '').trim() === '' || n.parentElement?.closest('.sr-only')
          ? NodeFilter.FILTER_SKIP
          : NodeFilter.FILTER_ACCEPT,
    })
    const text = walker.nextNode()
    let textLeft = Number.POSITIVE_INFINITY
    if (text !== null) {
      const at = (text.textContent ?? '').search(/\S/)
      const range = document.createRange()
      range.setStart(text, at)
      range.setEnd(text, at + 1)
      textLeft = range.getBoundingClientRect().left
    }
    // Whichever comes first on the line: a checkbox or icon leads its text.
    const iconLeft = first === null ? Number.POSITIVE_INFINITY : first.getBoundingClientRect().left
    return Math.min(iconLeft, textLeft)
  })
}

/** A block's first glyph: its checkbox, or its text's first character. */
function blockGlyphX(page: Page, id: string | undefined): Promise<number> {
  return glyphX(
    row(page, id).locator('.task-checkbox, [data-testid="block-static"], .ProseMirror').first(),
  )
}

async function box(locator: Locator) {
  const at = await locator.boundingBox()
  if (at === null) throw new Error('no box')
  return { x: at.x, right: at.x + at.width, y: at.y, height: at.height }
}

const pixel = devices['Pixel 7']
const PROFILES = {
  desktop: { use: { viewport: { width: 1440, height: 900 } } },
  phone: {
    use: {
      viewport: { width: 412, height: 915 },
      userAgent: pixel.userAgent,
      hasTouch: true,
      isMobile: true,
    },
  },
} as const

for (const [name, profile] of Object.entries(PROFILES)) {
  const phone = name === 'phone'
  test.describe(`the outline on one left edge, ${name} @editor @pages${phone ? ' @mobile' : ''}`, () => {
    test.use({ ...profile.use, colorScheme: 'light' })

    let ids: string[] = []
    test.beforeEach(async ({ page }) => {
      await waitForBoot(page)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      ids = await seed(page)
      await (phone ? openPageMobile(page, TITLE) : openPage(page, TITLE))
      await expect(row(page, ids[GRANDCHILD])).toBeVisible()
      await expect(page.getByTestId('linked-references')).toBeVisible()
    })

    test('the title, Add block, the references heading and each top-level block start at one x', async ({
      page,
    }) => {
      const edge = await glyphX(page.locator('[aria-label="Page title"]'))
      // A phone's column spends none of its width on room for a chevron: its top-level one ends the row.
      if (phone) expect(edge, "the title on the pane's padding").toBeCloseTo(16, 0)
      const xs: Record<string, number> = {
        'Add block': await glyphX(page.getByRole('button', { name: 'Add block' })),
        references: await glyphX(page.locator('.linked-references-header')),
      }
      for (const [i, [depth, text]] of ROWS.entries()) {
        if (depth === 0) xs[text] = await blockGlyphX(page, ids[i])
      }
      for (const [what, x] of Object.entries(xs)) {
        expect(Math.abs(x - edge), `${what} at ${x} vs the title at ${edge}`).toBeLessThanOrEqual(1)
      }

      // On a phone the line under the header runs from edge to edge of the screen.
      if (phone) return
      const line = await page.locator('.page-header').evaluate((el) => {
        const { left } = el.getBoundingClientRect()
        const start = left + Number.parseFloat(getComputedStyle(el).paddingLeft)
        return { start, end: start + Number.parseFloat(getComputedStyle(el, '::after').width) }
      })
      const textEnd = await row(page, ids[0])
        .getByTestId('block-static')
        .evaluate(
          (el) =>
            el.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(el).paddingRight),
        )
      expect(Math.abs(line.start - edge), 'the line starts at the title').toBeLessThanOrEqual(1)
      expect(Math.abs(line.end - textEnd), 'and ends with the text').toBeLessThanOrEqual(1)
    })

    test('a child starts one 24 px step in, and a faint guide per level takes no click', async ({
      page,
    }) => {
      const parent = await blockGlyphX(page, ids[PARENT])
      const child = await blockGlyphX(page, ids[CHILD])
      const grandchild = await blockGlyphX(page, ids[GRANDCHILD])
      expect(child - parent, 'child vs parent').toBeCloseTo(24, 0)
      expect(grandchild - child, 'grandchild vs child').toBeCloseTo(24, 0)

      const guides = row(page, ids[GRANDCHILD]).getByTestId('indent-guide')
      await expect(guides, 'one guide per level above the grandchild').toHaveCount(2)
      await expect(row(page, ids[CHILD]).getByTestId('indent-guide')).toHaveCount(1)
      await expect(row(page, ids[PARENT]).getByTestId('indent-guide')).toHaveCount(0)
      const levels = [parent, child]
      for (let level = 0; level < 2; level += 1) {
        const guide = guides.nth(level)
        const at = await box(guide)
        expect(at.right - at.x, `guide ${level}: a hairline`).toBeLessThanOrEqual(1)
        // Down from where its block's bullet sits, a few px past that block's first glyph.
        const glyph = levels[level] ?? 0
        expect(at.x, `guide ${level}: at its block's bullet`).toBeGreaterThanOrEqual(glyph + 3)
        expect(at.x, `guide ${level}: at its block's bullet`).toBeLessThanOrEqual(glyph + 9)
        // Faint: drawn in the border token, at reduced strength.
        const alpha = await guide.evaluate((el) => {
          const c = getComputedStyle(el).backgroundColor
          const m = /\/\s*([\d.]+)\)|rgba\([^)]*,\s*([\d.]+)\)/.exec(c)
          return m === null ? 1 : Number(m[1] ?? m[2])
        })
        expect(alpha, `guide ${level}: faint`).toBeLessThan(1)
        // A press on the guide lands on its row, not the guide.
        const hit = await guide.evaluate((el) => {
          const r = el.getBoundingClientRect()
          const under = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          return {
            guide: under === el,
            row: under?.closest('[data-testid="sortable-block"]')?.getAttribute('data-block-id'),
          }
        })
        expect(hit.guide, `guide ${level}: not the click target`).toBe(false)
        expect(hit.row, `guide ${level}: the press lands on its row`).toBe(ids[GRANDCHILD])
      }
    })

    test("a parent's chevron sits just clear of its first glyph, or ends a phone's row, and folds its children", async ({
      page,
    }) => {
      for (const i of phone ? [] : [PARENT, CHILD, TASK_PARENT]) {
        const parent = row(page, ids[i])
        const chevron = parent.getByTestId('collapse-toggle')
        const glyph = await blockGlyphX(page, ids[i])
        const at = await box(chevron)
        expect(at.right, `${ROWS[i]?.[1]}: chevron clear of its first glyph`).toBeLessThanOrEqual(
          glyph - 1.5,
        )
        expect(at.x, `${ROWS[i]?.[1]}: chevron right beside it`).toBeGreaterThanOrEqual(glyph - 24)
      }
      if (phone) {
        // The cell before the text is too narrow for a 44 px target, so at every
        // level the chevron ends the row, right of its text.
        for (const i of [PARENT, CHILD, TASK_PARENT]) {
          const parent = row(page, ids[i])
          const at = await box(parent.getByTestId('collapse-toggle'))
          const text = await box(parent.getByTestId('block-static'))
          const end = (await box(parent)).right
          const what = ROWS[i]?.[1]
          expect(at.x, `${what}: chevron right of its text`).toBeGreaterThanOrEqual(text.right)
          expect(Math.abs(at.right - end), `${what}: chevron ends the row`).toBeLessThanOrEqual(1)
          expect(at.right - at.x, `${what}: touch target width`).toBeGreaterThanOrEqual(44)
          expect(at.height, `${what}: touch target height`).toBeGreaterThanOrEqual(44)
        }
        // So nothing covers a top-level task's checkbox hit area: a tap anywhere
        // across it cycles the task, one past the screen's edge landing on the edge.
        const marker = row(page, ids[TASK_PARENT]).getByTestId('task-marker')
        const hitWidth = await marker.evaluate((el) => {
          const at = el.getBoundingClientRect()
          const area = getComputedStyle(el, '::before')
          const left = at.left + Number.parseFloat(area.left)
          const y = at.top + at.height / 2
          let width = 0
          for (let x = left; x < left + Number.parseFloat(area.width); x += 1) {
            const under = document.elementFromPoint(Math.max(0, x + 0.5), y)
            if (under !== null && el.contains(under)) width += 1
          }
          return width
        })
        expect(hitWidth, 'a top-level task: checkbox hit area width').toBeGreaterThanOrEqual(44)
      }

      const chevron = row(page, ids[PARENT]).getByTestId('collapse-toggle')
      if (!phone) await row(page, ids[PARENT]).hover()
      await expect(chevron).toHaveAttribute('aria-label', 'Collapse children')
      await chevron.click()
      await expect(row(page, ids[CHILD])).toHaveCount(0)
      await expect(chevron).toHaveAttribute('aria-expanded', 'false')
      await chevron.click()
      await expect(row(page, ids[CHILD])).toBeVisible()
      await expect(row(page, ids[GRANDCHILD])).toBeVisible()
    })
  })
}

test.describe('the outline on one left edge, a touch tablet with the sidebar open @editor @pages @mobile', () => {
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true, colorScheme: 'light' })

  test("a top-level parent's chevron sits clear of its text, its whole 44 px hit area inside the pane", async ({
    page,
  }) => {
    await waitForBoot(page)
    const ids = await seed(page)
    await openPage(page, TITLE)
    const chevron = row(page, ids[PARENT]).getByTestId('collapse-toggle')
    await expect(chevron).toBeVisible()
    const at = await box(chevron)
    expect(at.right, 'chevron clear of its text').toBeLessThanOrEqual(
      (await blockGlyphX(page, ids[PARENT])) - 1.5,
    )
    // Its hit area ends with the chevron and reaches 44 px left, where the column
    // keeps room for it (`--block-room`), so the sidebar takes none of it.
    const hitWidth = await chevron.evaluate((el) => {
      const r = el.getBoundingClientRect()
      let width = 0
      for (let x = r.right - 44; x < r.right; x += 1) {
        const under = document.elementFromPoint(x + 0.5, r.top + r.height / 2)
        if (under !== null && el.contains(under)) width += 1
      }
      return width
    })
    expect(hitWidth, 'chevron hit area width').toBe(44)
  })
})

for (const width of [1440, 820]) {
  test.describe(`the outline on one left edge, the journal at ${width} px @editor @journal`, () => {
    test.use({ viewport: { width, height: 900 }, colorScheme: 'light' })

    test("a day's heading starts where its blocks do", async ({ page }) => {
      await waitForBoot(page)
      const blocks = page.getByTestId('sortable-block')
      await expect(blocks.first()).toBeVisible()
      const heading = await glyphX(page.getByRole('heading', { level: 1 }))
      expect(await glyphX(blocks.first().getByTestId('block-static'))).toBeCloseTo(heading, 0)
    })
  })
}

test.describe('the outline on one left edge, a bullet parent on a desktop @editor @pages', () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' })

  test('its guide drops from its dot, hover marks the whole row, and collapsed its dot wears a ring for its chevron', async ({
    page,
  }) => {
    await waitForBoot(page)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const ids = await seed(page)
    await ipc(page, 'set_property', {
      blockId: ids[PARENT],
      key: 'listStyle',
      value: { value_text: 'bullet' },
    })
    await openPage(page, TITLE)
    const parent = row(page, ids[PARENT])
    const dot = parent.getByTestId('list-marker')
    await expect(dot).toHaveAttribute('data-list-style', 'bullet')
    const dotAt = await dot.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const s = getComputedStyle(el, '::before')
      const left = r.left + Number.parseFloat(s.left)
      return { center: left + Number.parseFloat(s.width) / 2, ring: s.boxShadow }
    })
    expect(dotAt.ring, 'expanded: no ring').toBe('none')
    const guide = await box(row(page, ids[CHILD]).getByTestId('indent-guide'))
    expect(Math.abs(guide.x - dotAt.center), 'the guide under the dot').toBeLessThanOrEqual(1)

    const frame = parent.getByTestId('block-frame')
    const fill = () => frame.evaluate((el) => getComputedStyle(el).backgroundColor)
    const restFill = await fill()
    await parent.hover()
    await expect.poll(fill, 'hover marks the row').not.toBe(restFill)
    const marked = await box(frame)
    const chevron = parent.getByTestId('collapse-toggle')
    expect((await box(chevron)).x - marked.x, 'the chevron inside the mark').toBeGreaterThan(4)
    expect(
      (await box(parent.getByTestId('drag-handle'))).x,
      'the grip inside the mark',
    ).toBeGreaterThanOrEqual(marked.x)

    await chevron.click()
    await expect(chevron).toHaveAttribute('aria-expanded', 'false')
    await expect(row(page, ids[CHILD])).toHaveCount(0)
    await expect
      .poll(() => dot.evaluate((el) => getComputedStyle(el, '::before').boxShadow))
      .not.toBe('none')
    await expect(chevron, 'shown while pointed at').toHaveCSS('opacity', '1')
    await page.mouse.move(1400, 880)
    await expect(chevron, 'the ring stands in for it at rest').toHaveCSS('opacity', '0')
    // A collapsed parent with no dot to ring keeps its chevron at rest.
    const taskParent = row(page, ids[TASK_PARENT])
    await taskParent.hover()
    await taskParent.getByTestId('collapse-toggle').click()
    await expect(taskParent.getByTestId('collapse-toggle')).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    await page.mouse.move(1400, 880)
    await expect(taskParent.getByTestId('collapse-toggle')).toHaveCSS('opacity', '1')
  })
  test('a collapsed embed of a bullet keeps its chevron at rest: the dot is not its own', async ({
    page,
  }) => {
    await waitForBoot(page)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const ids = await seed(page)
    const embedded = ids[GRANDCHILD] as string
    await ipc(page, 'set_property', {
      blockId: embedded,
      key: 'listStyle',
      value: { value_text: 'bullet' },
    })
    await ipc(page, 'edit_block', {
      blockId: ids[TASK_PARENT],
      toText: `{{embed ((${embedded}))}}`,
    })
    await openPage(page, TITLE)
    const host = row(page, ids[TASK_PARENT])
    await expect(host.getByTestId('list-marker')).toHaveAttribute('data-list-style', 'bullet')
    const chevron = host.getByTestId('collapse-toggle').first()
    await host.hover()
    await chevron.click()
    await expect(chevron).toHaveAttribute('aria-expanded', 'false')
    await page.mouse.move(1400, 880)
    await expect(chevron).toHaveCSS('opacity', '1')
  })
})
