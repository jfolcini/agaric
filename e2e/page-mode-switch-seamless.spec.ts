/**
 * A switch between block mode and page mode draws no frame without the page: block mode's
 * tree stays on screen while page mode reads the page and builds its editor (`ModeSwap`), and the
 * block at the top of the screen holds still as page mode opens (`page-mode-switch.ts`). Every
 * animation frame of each switch is sampled: the page is on screen in all of them, nothing shifts
 * layout, and on the way to page mode that block moves by less than a pixel. Every block's first
 * letter, and what follows the page, stands at the same place in both modes, and the toolbar over
 * an edited block stays drawn from one to the other.
 */

import { devices, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { afterFrame, expect, ipc, test, waitForBoot } from './helpers'
import { seedPage as seedRows } from './page-mode'

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const TITLE = 'Seamless switch'

/** Mixed shapes, long enough to scroll: headings, tasks, nested rows, a long paragraph. */
function rows(): [depth: number, text: string][] {
  const out: [number, string][] = []
  for (let i = 0; i < 36; i++) {
    const shape = i % 6
    if (shape === 0) out.push([0, `## Heading ${i}`])
    else if (shape === 1) out.push([0, `TODO task ${i}`])
    else if (shape === 2) out.push([1, `nested child ${i}`])
    else if (shape === 3) out.push([0, `Long paragraph ${i} `.repeat(14).trim()])
    else out.push([0, `plain ${i}`])
  }
  return out
}

async function seedPage(page: Page): Promise<string[]> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: TITLE,
    spaceId: SCOPE.space_id,
  })
  const ids: string[] = []
  const atDepth: string[] = [pageId]
  for (const [depth, content] of rows()) {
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
  return ids
}

async function openPage(page: Page): Promise<void> {
  await page.keyboard.press('Control+k')
  await page.locator('[cmdk-input]').first().fill(TITLE)
  await page.locator('[cmdk-item]').filter({ hasText: TITLE }).first().waitFor()
  await page.keyboard.press('Enter')
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(TITLE)
  await afterFrame(page)
}

/** Switch by the shortcut, and wait until the mode it leaves is gone. */
async function toMode(page: Page, mode: 'page' | 'blocks'): Promise<void> {
  await page.keyboard.press('Control+e')
  await expect(page.getByTestId('page-mode-editor')).toHaveCount(mode === 'page' ? 1 : 0)
  await expect(page.locator('[data-slot="mode-swap-outgoing"]')).toHaveCount(0)
}

interface Frame {
  /** Where block `id` starts in the viewport, below the room a heading keeps above it; null when not drawn. */
  top: number | null
  /** Rows of the page drawn on screen. */
  drawn: number
  /** Whether block mode's tree is held on screen over page mode as it opens. */
  held: boolean
  /** Where what follows the page's blocks starts. */
  below: number | null
}

/** Sample every animation frame until `stopSampling`, and sum the layout shifts meanwhile. */
async function startSampling(page: Page, id: string): Promise<void> {
  await page.evaluate((blockId) => {
    const w = window as unknown as { __frames: Frame[]; __shift: number; __stop: boolean }
    w.__frames = []
    w.__shift = 0
    w.__stop = false
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & {
        value: number
        hadRecentInput: boolean
      })[])
        if (!entry.hadRecentInput) w.__shift += entry.value
    })
    observer.observe({ type: 'layout-shift' })
    const shown = (el: Element): boolean => {
      const box = el.getBoundingClientRect()
      return (
        box.height > 0 &&
        box.bottom > 0 &&
        box.top < innerHeight &&
        getComputedStyle(el).visibility === 'visible' &&
        el.closest('[data-testid="mode-swap-incoming"]') === null
      )
    }
    const sample = (): void => {
      const all = [...document.querySelectorAll('[data-page-block-id], li[data-block-id]')]
      const drawn = all.filter(shown)
      const mine = drawn.find(
        (row) =>
          (row.getAttribute('data-page-block-id') ?? row.getAttribute('data-block-id')) === blockId,
      )
      const swap = document.querySelector('[data-testid="mode-swap"]')
      w.__frames.push({
        top: (mine?.querySelector('.sortable-block') ?? mine)?.getBoundingClientRect().top ?? null,
        drawn: drawn.length,
        held: document.querySelector('[data-slot="mode-swap-outgoing"]') !== null,
        below: swap?.nextElementSibling?.getBoundingClientRect().top ?? null,
      })
      if (w.__stop) observer.disconnect()
      else requestAnimationFrame(sample)
    }
    // The first sample at once: the page as it was before the switch.
    sample()
  }, id)
}

async function stopSampling(page: Page): Promise<{ frames: Frame[]; shift: number }> {
  return page.evaluate(async () => {
    const w = window as unknown as { __frames: Frame[]; __shift: number; __stop: boolean }
    w.__stop = true
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    return { frames: w.__frames, shift: w.__shift }
  })
}

/** Through the switch the page stays drawn and, if `still`, the block at the top where it was. */
function expectSeamless(
  { frames, shift }: { frames: Frame[]; shift: number },
  still: boolean,
): void {
  expect(frames.length).toBeGreaterThan(1)
  expect(frames.filter((f) => f.drawn === 0)).toEqual([])
  expect(shift).toBe(0)
  // While the tree is held, what follows it stays put: page mode opening under it does not move it.
  const held = frames.filter((f) => f.held)
  expect(held.filter((f) => f.below === null || f.below !== held[0]?.below)).toEqual([])
  if (!still) return
  const top = frames[0]?.top ?? null
  expect(top).not.toBeNull()
  const drift = Math.max(
    ...frames.map((f) => (f.top === null ? Infinity : Math.abs(f.top - (top as number)))),
  )
  expect(drift).toBeLessThan(1)
}

test.describe('switching modes is seamless (#5691) @editor @pages', () => {
  test('a switch both ways keeps the page drawn, and page mode opens with the block at the top still', async ({
    page,
  }) => {
    await waitForBoot(page)
    const ids = await seedPage(page)
    await openPage(page)

    // Block mode's tree and its Add block button keep the page's gap, wrapped for the switch.
    const gap = await page
      .getByRole('button', { name: 'Add block', exact: true })
      .evaluate((button) => {
        const wrap = button.parentElement as HTMLElement
        const above = wrap.previousElementSibling as HTMLElement
        return wrap.getBoundingClientRect().top - above.getBoundingClientRect().bottom
      })
    expect(gap).toBe(12)

    // Scrolled partway down, editing a block in the middle of the screen.
    const id = ids[16] as string
    const row = page.locator(`li[data-block-id="${id}"]`)
    await row.scrollIntoViewIfNeeded()
    await page.evaluate(() => {
      const scroller = document.getElementById('main-content') as HTMLElement
      scroller.scrollTop += 120
    })
    // Off screen it was a placeholder, which no click edits.
    await row.getByTestId('block-static').click()
    await expect(row.locator('.ProseMirror')).toBeFocused()
    // The block at the top of the screen.
    const topId = await page.evaluate(() => {
      const at = (document.getElementById('main-content') as HTMLElement).getBoundingClientRect()
        .top
      const first = [...document.querySelectorAll('li[data-block-id]')].find(
        (el) => el.getBoundingClientRect().bottom > at,
      )
      return first?.getAttribute('data-block-id') as string
    })

    await startSampling(page, topId)
    await page.keyboard.press('Control+e')
    const editor = page.getByTestId('page-mode-editor')
    await expect(editor).toBeFocused()
    await expect(page.locator('[data-slot="mode-swap-outgoing"]')).toHaveCount(0)
    expectSeamless(await stopSampling(page), true)

    await startSampling(page, topId)
    await page.keyboard.press('Control+e')
    await expect(row.locator('.ProseMirror')).toBeFocused()
    // Block mode's tree puts the place back once it has read the page and measured its rows, a
    // few frames on (`page-mode.spec.ts` pins where): drawn all the way, not still all the way.
    expectSeamless(await stopSampling(page), false)
  })
  test('a switch at the top of the page leaves its title where it was and the lines broken where they were', async ({
    page,
  }) => {
    await waitForBoot(page)
    const ids = await seedPage(page)
    await openPage(page)
    /** Where the title starts, and where the text of the long paragraph ends and how high it is. */
    const look = (text: string) =>
      page.evaluate((selector) => {
        const range = document.createRange()
        const el = document.querySelector(selector) as HTMLElement
        range.selectNodeContents(el)
        const title = document.querySelector('[aria-label="Page title"]') as HTMLElement
        return {
          title: title.getBoundingClientRect().top,
          end:
            el.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(el).paddingRight),
          lines: new Set([...range.getClientRects()].map((line) => Math.round(line.top))).size,
        }
      }, text)
    const blocks = await look(`li[data-block-id="${ids[3]}"] [data-testid="block-static"]`)

    await page.keyboard.press('Control+e')
    await expect(page.getByTestId('page-mode-editor')).toBeVisible()
    await expect(page.locator('[data-slot="mode-swap-outgoing"]')).toHaveCount(0)

    expect(await look(`[data-page-block-id="${ids[3]}"] .page-block-content > p`)).toEqual(blocks)
  })
})

/** One of each kind of block: what differs in height or in the room around it between the modes. */
const KINDS: [depth: number, text: string][] = [
  [0, 'a plain line'],
  [1, 'a child'],
  [2, 'a long grandchild '.repeat(20).trim()],
  ...[1, 2, 3, 4, 5, 6].map((n): [number, string] => [0, `${'#'.repeat(n)} heading ${n}`]),
  [0, 'a task'],
  [1, 'its subtask'],
  [0, 'a bullet'],
  [0, 'a second bullet'],
  [0, '> a quote'],
  [0, '> [!NOTE]\n> a callout'],
  [0, '```js\nconst a = 1\n```'],
  [0, '| a cell | b |\n| --- | --- |\n| 1 | 2 |'],
  [0, '---'],
  [0, '$$x^2$$'],
  [0, 'a dated task'],
  [0, '###### a dated heading'],
  [0, '{{query tag:work}}'],
  [0, 'an embed'],
  [0, 'a picture'],
  [0, 'the last line'],
]

async function seedKinds(page: Page): Promise<string[]> {
  const { ids } = await seedRows(page, TITLE, KINDS)
  const id = (text: string): string => ids[KINDS.findIndex(([, t]) => t.endsWith(text))] as string
  for (const text of ['a task', 'its subtask', 'a dated task']) {
    await ipc(page, 'set_todo_state', { blockId: id(text), state: 'TODO' })
  }
  for (const text of ['a bullet', 'a second bullet']) {
    await ipc(page, 'set_property', {
      blockId: id(text),
      key: 'listStyle',
      value: { value_text: 'bullet' },
    })
  }
  await ipc(page, 'set_due_date', { blockId: id('a dated task'), date: '2027-02-15' })
  await ipc(page, 'set_due_date', { blockId: id('a dated heading'), date: '2027-02-15' })
  await ipc(page, 'edit_block', {
    blockId: id('an embed'),
    toText: `{{embed ((${id('a bullet')}))}}`,
  })
  await ipc(page, 'add_attachment_with_bytes', {
    blockId: id('a picture'),
    filename: 'picture.png',
    mimeType: 'image/png',
    bytes: await page.evaluate(() => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 120, height: 80 })
      return canvas.toDataURL('image/png').split(',')[1]
    }),
  })
  return ids
}

/** Where each block's first letter stands (a divider's line, a formula's box), and what follows the page. */
function firstLetters(page: Page): Promise<Record<string, [x: number, y: number]>> {
  return page.evaluate(() => {
    const at: Record<string, [number, number]> = {}
    const px = (n: number): number => Math.round(n)
    for (const row of document.querySelectorAll(
      '#main-content [data-page-block-id], #main-content li[data-block-id]',
    )) {
      if (row.closest('.embed-container')) continue
      const id = (row.getAttribute('data-page-block-id') ??
        row.getAttribute('data-block-id')) as string
      const text = [
        ...row.querySelectorAll(
          ':scope > .page-block-rendered, :scope > .page-block-content, .ProseMirror, [data-testid="block-static"], .embed-container',
        ),
      ].find((el) => el.getClientRects().length > 0)
      if (text === undefined) continue
      let box = text.querySelector('hr, .katex-html')?.getBoundingClientRect()
      const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT)
      while (box === undefined && walker.nextNode()) {
        const node = walker.currentNode as Text
        const from = node.data.search(/\S/)
        // The editor draws a marker and a callout's label without a text of its own.
        if (from < 0 || node.parentElement?.closest('.list-marker, blockquote .text-block-sm'))
          continue
        const range = document.createRange()
        range.setStart(node, from)
        range.setEnd(node, from + 1)
        box = [...range.getClientRects()].find((rect) => rect.height > 0)
      }
      if (box) at[id] = [px(box.left), px(box.top)]
      // Its height alone: page mode draws a chip without a box, so narrower.
      const chip = row.querySelector('.due-date-chip')
      if (chip) at[`${id} date`] = [0, px(chip.getBoundingClientRect().top)]
    }
    let notes = document.querySelector('[data-testid="mode-swap"]')
    while (notes && !notes.nextElementSibling) notes = notes.parentElement
    const below = notes?.nextElementSibling as Element
    at['below'] = [0, px(below.getBoundingClientRect().top)]
    at['in it'] = [0, px(below.firstElementChild?.getBoundingClientRect().top ?? 0)]
    return at
  })
}

const pixel = devices['Pixel 7']
for (const [layout, use] of [
  ['a desktop', { viewport: { width: 1280, height: 2600 } }],
  [
    'a phone',
    {
      viewport: { width: 412, height: 3200 },
      userAgent: pixel.userAgent,
      isMobile: true,
      hasTouch: true,
    },
  ],
] as const) {
  test.describe(`switching modes moves no text on ${layout} @editor @pages`, () => {
    test.use(use)

    for (const size of ['small', 'medium', 'large']) {
      test(`every line stands at the same place, at ${size} text, with the caret in a block and without`, async ({
        page,
      }) => {
        await page.addInitScript((value) => localStorage.setItem('agaric-font-size', value), size)
        await waitForBoot(page)
        const ids = await seedKinds(page)
        await openPage(page)
        await expect(page.getByTestId('block-static')).toHaveCount(KINDS.length - 1)
        await expect(page.locator('.katex-html')).toHaveCount(1)
        // The formula's font changes its height when it comes.
        await page.evaluate(() => document.fonts.ready)
        const editor = page.getByTestId('page-mode-editor')

        const picture = page.locator(`li[data-block-id="${ids.at(-2)}"] img`)
        await expect.poll(() => picture.evaluate((img) => img.clientHeight)).toBeGreaterThan(20)

        const atRest = await firstLetters(page)
        const dated = ids.filter((_, i) => KINDS[i]?.[1].includes('dated'))
        expect(Object.keys(atRest)).toEqual(
          expect.arrayContaining([...ids, ...dated.map((id) => `${id} date`)]),
        )
        await toMode(page, 'page')
        await expect.poll(() => firstLetters(page)).toEqual(atRest)
        await toMode(page, 'blocks')
        await expect.poll(() => firstLetters(page)).toEqual(atRest)

        const line = page.locator(`li[data-block-id="${ids[1]}"]`)
        await line.getByTestId('block-static').click()
        await expect(line.locator('.ProseMirror')).toBeFocused()
        const edited = await firstLetters(page)
        expect(edited).toEqual(atRest)
        await page.keyboard.press('Control+e')
        await expect(editor).toBeFocused()
        await expect.poll(() => firstLetters(page)).toEqual(edited)
        await page.keyboard.press('Control+e')
        await expect(line.locator('.ProseMirror')).toBeFocused()
        await expect.poll(() => firstLetters(page)).toEqual(edited)
      })
    }
  })
}

test.describe('switching a journal day moves no text @editor @journal', () => {
  test('every line stands at the same place, and what follows the day', async ({ page }) => {
    await waitForBoot(page)
    await page.evaluate(() => document.fonts.ready)
    const atRest = await firstLetters(page)
    expect(Object.keys(atRest).length).toBeGreaterThan(3)
    await toMode(page, 'page')
    await expect.poll(() => firstLetters(page)).toEqual(atRest)
    await toMode(page, 'blocks')
    await expect.poll(() => firstLetters(page)).toEqual(atRest)
  })
})

test.describe('the toolbar through a switch of modes @editor @pages', () => {
  test('goes at once when another view is opened in the middle of it', async ({ page }) => {
    await waitForBoot(page)
    const ids = await seedPage(page)
    await openPage(page)
    const row = page.locator(`li[data-block-id="${ids[1]}"]`)
    await row.getByTestId('block-static').click()
    await expect(row.locator('.ProseMirror')).toBeFocused()
    // In the page, between one mode's bar and the other's: Playwright's own click comes too late.
    await page.evaluate(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'e', ctrlKey: true, bubbles: true }),
      )
      while (!document.querySelector('[data-view-toolbar] [inert]')) {
        await new Promise((resolve) => setTimeout(resolve))
      }
      const buttons = [...document.querySelectorAll<HTMLElement>('[data-slot="sidebar"] button')]
      buttons.find((button) => button.textContent?.trim() === 'Settings')?.click()
    })
    await expect(page.getByTestId('mode-swap')).toHaveCount(0)
    await expect(page.locator('[data-view-toolbar] [role="toolbar"]')).toHaveCount(0, {
      timeout: 1000,
    })
  })

  test('stays drawn over an edited block both ways, and goes once nothing is edited', async ({
    page,
  }) => {
    await waitForBoot(page)
    const ids = await seedPage(page)
    await openPage(page)
    const row = page.locator(`li[data-block-id="${ids[1]}"]`)
    await row.getByTestId('block-static').click()
    await expect(row.locator('.ProseMirror')).toBeFocused()
    const toolbar = page.getByRole('toolbar', { name: 'Formatting' })
    await expect(toolbar).toBeVisible()

    /** The frames without the toolbar from a press of the shortcut until `focused` has the focus. */
    const gone = async (focused: string): Promise<number> => {
      await page.evaluate(() => {
        const w = window as unknown as { __bare: number; __stop: boolean }
        w.__bare = 0
        w.__stop = false
        const sample = (): void => {
          if (!document.querySelector('[data-view-toolbar] [role="toolbar"]')) w.__bare += 1
          if (!w.__stop) requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
      })
      await page.keyboard.press('Control+e')
      await expect(page.locator(focused)).toBeFocused()
      await afterFrame(page)
      return page.evaluate(() => {
        const w = window as unknown as { __bare: number; __stop: boolean }
        w.__stop = true
        return w.__bare
      })
    }
    expect(await gone('[data-testid="page-mode-editor"]')).toBe(0)
    expect(await gone(`li[data-block-id="${ids[1]}"] .ProseMirror`)).toBe(0)

    await toolbar.getByRole('button', { name: 'Make this a task' }).click()
    await expect(row.getByTestId('task-checkbox-todo')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(toolbar).toHaveCount(0)
  })
})
