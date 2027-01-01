/**
 * Printing a page: the page kebab's *Print…* opens the webview's print
 * dialog, and the print stylesheet leaves out the app chrome (the sidebar, the
 * header, the page toolbar), lets the page run past one screen instead of
 * clipping it to the scroll area, prints on the light palette whatever the
 * theme, keeps a heading with what follows it, and prints a link's address.
 * Page mode renders every block; block mode fills in its off-screen
 * placeholders on `beforeprint`. *Print…* waits for what those rows then read:
 * properties, files, queries and diagrams (`src/lib/print-fill.ts`).
 *
 * What is on the paper is read out of the PDF (`printed`): a box measured in the
 * page looked right while the sheets had lost it.
 *
 * Whether the desktop webviews open a print dialog, and fire `beforeprint`, is
 * not something this lane can show; see the issue.
 */

import type { Page } from '@playwright/test'
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { activeMenu, attachFile, expect, ipc, setMockLatency, test, waitForBoot } from './helpers'

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const ROWS = 80
const LAST = `Block number ${ROWS}`
const HEADED_ROWS = 120
const END = 'The end of the page'
const LINK_URL = 'https://example.com/a'

async function seedLongPage(page: Page, title: string): Promise<void> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SCOPE.space_id,
  })
  const target = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: 'Linked target',
    spaceId: SCOPE.space_id,
  })
  const firstRows = [`See [[${target}]]`, '## Section', `[the site](${LINK_URL})`]
  for (let n = 1; n <= ROWS; n++) {
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: firstRows[n - 1] ?? `Block number ${n}`,
      parentId: pageId,
      index: null,
      scope: SCOPE,
    })
  }
}

/** Row `n` of the page with headings: each heading leads five lines. */
function headedRow(n: number): string {
  return n % 6 === 1 ? `Section ${n}.` : `Line ${n}.`
}

/** `title`, holding the first `HEADED_ROWS` of `headedRow`. */
async function seedHeadedPage(page: Page, title: string): Promise<void> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SCOPE.space_id,
  })
  for (let n = 1; n <= HEADED_ROWS; n++) {
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: n % 6 === 1 ? `## ${headedRow(n)}` : headedRow(n),
      parentId: pageId,
      index: null,
      scope: SCOPE,
    })
  }
}

async function openSeeded(page: Page, title: string): Promise<void> {
  await page.keyboard.press('Control+k')
  await page.locator('[cmdk-input]').first().fill(title)
  await page.locator('[cmdk-item]').filter({ hasText: title }).first().waitFor()
  await page.keyboard.press('Enter')
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
}

async function openInPageMode(page: Page, title: string): Promise<void> {
  await openSeeded(page, title)
  await page
    .getByRole('radiogroup', { name: 'Editing mode' })
    .getByRole('radio', { name: 'Page' })
    .click()
  await expect(page.locator('[data-testid="page-mode-editor"] [data-page-block]')).toHaveCount(ROWS)
}

interface Paper {
  sheets: number
  /** The words, each run of blanks and line ends as one space. */
  text: string
  /** The width and height of each picture, in pixels. */
  pictures: string[]
  /** Every colour a shape or a letter is filled with, as `#rrggbb`. */
  fills: Set<string>
}

/** What `page.pdf()` put on paper: with backgrounds off, as a print dialog starts, or on, as WebKitGTK prints. */
async function printed(page: Page, printBackground = false): Promise<Paper> {
  const data = new Uint8Array(await page.pdf({ format: 'A4', printBackground }))
  const pdf = await getDocument({ data, verbosity: 0 }).promise
  const paper: Paper = { sheets: pdf.numPages, text: '', pictures: [], fills: new Set() }
  for (let n = 1; n <= pdf.numPages; n++) {
    const sheet = await pdf.getPage(n)
    for (const item of (await sheet.getTextContent()).items) {
      if ('str' in item) paper.text += item.hasEOL ? `${item.str} ` : item.str
    }
    const { fnArray, argsArray } = await sheet.getOperatorList()
    for (const [i, fn] of fnArray.entries()) {
      if (fn === OPS.paintImageXObject) paper.pictures.push(argsArray[i].slice(1).join('x'))
      if (fn === OPS.setFillRGBColor) paper.fills.add(String(argsArray[i][0]))
    }
  }
  paper.text = paper.text.replace(/\s+/g, ' ')
  return paper
}

/** Choose *Print…* in the page menu, and read what is on paper as the print dialog would take it. */
async function printFromMenu(page: Page): Promise<Paper> {
  let took: (paper: Paper) => void = () => {}
  const paper = new Promise<Paper>((resolve) => {
    took = resolve
  })
  await page.exposeFunction('takePaper', async () => took(await printed(page)))
  await page.evaluate(() => {
    window.print = () => (window as unknown as { takePaper: () => void }).takePaper()
  })
  await page.getByRole('button', { name: 'Page actions' }).click()
  await activeMenu(page).getByRole('menuitem', { name: 'Export', exact: true }).click()
  await activeMenu(page).getByRole('menuitem', { name: 'Print…' }).click()
  return await paper
}

/** Open a page of `ROWS` plain rows with `last` under them, further down than its first screens. */
async function openLongPage(page: Page, last: string): Promise<void> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: 'One part',
    spaceId: SCOPE.space_id,
  })
  for (let n = 1; n <= ROWS + 1; n++) {
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: n > ROWS ? last : `Block number ${n}`,
      parentId: pageId,
      index: null,
      scope: SCOPE,
    })
  }
  await openSeeded(page, 'One part')
}

/** The colour a `var(--token)` of the light palette has on paper. */
function lightColour(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const { classList, dataset } = document.documentElement
    const [dark, look] = [classList.contains('dark'), dataset['look']]
    classList.remove('dark')
    dataset['look'] = 'plain'
    const probe = document.createElement('canvas').getContext('2d')
    if (probe === null) throw new Error('no canvas')
    probe.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(name)
    probe.fillRect(0, 0, 1, 1)
    classList.toggle('dark', dark)
    if (look === undefined) delete dataset['look']
    else dataset['look'] = look
    const rgb = [...probe.getImageData(0, 0, 1, 1).data].slice(0, 3)
    return `#${rgb.map((part) => part.toString(16).padStart(2, '0')).join('')}`
  }, token)
}

const PICTURE = { width: 300, height: 200 }

/** A picture of `PICTURE`'s size, painted by the browser. */
async function paintPicture(page: Page): Promise<Buffer> {
  const jpeg = await page.evaluate((size) => {
    const canvas = Object.assign(document.createElement('canvas'), size)
    canvas.getContext('2d')?.fillText('Figure', 20, 20)
    return canvas.toDataURL('image/jpeg').split(',')[1] ?? ''
  }, PICTURE)
  return Buffer.from(jpeg, 'base64')
}

/** `title`: `ROWS` lines, then a bullet, a done task and a block of each kind that loads late. */
async function seedLateParts(page: Page, title: string): Promise<void> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SCOPE.space_id,
  })
  const add = async (content: string): Promise<string> => {
    const made = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: pageId,
      index: null,
      scope: SCOPE,
    })
    return made.id
  }
  for (let n = 1; n <= ROWS; n++) await add(`Block number ${n}`)
  const bullet = await add('A bullet')
  await ipc(page, 'set_property', {
    blockId: bullet,
    key: 'listStyle',
    value: { value_text: 'bullet' },
  })
  const task = await add('Water the ferns')
  await ipc(page, 'set_todo_state', { blockId: task, state: 'DONE' })
  await ipc(page, 'set_priority', { blockId: task, level: '1' })
  await add(`==Marked words== after ((${SEED_IDS.BLOCK_QN_2}))`)
  await attachFile(page, await add('A picture'), 'far.jpg', 'image/jpeg', await paintPicture(page))
  await attachFile(page, await add('A file'), 'far.md', 'text/markdown', 'Words in the file')
  await add('{{query ferns state:DONE}}')
  await add('```mermaid\ngraph TD; Spore-->Mycelium\n```')
  await add('```js\nconst spore = 1\n```')
  await add(END)
}

/** Whether an ancestor with clipping overflow cuts `text` off. */
function clipped(page: Page, text: string): Promise<boolean> {
  return page.getByText(text, { exact: true }).evaluate((el) => {
    const box = el.getBoundingClientRect()
    for (let up = el.parentElement; up !== null; up = up.parentElement) {
      const style = getComputedStyle(up)
      if (style.overflowY === 'visible' && style.overflowX === 'visible') continue
      const frame = up.getBoundingClientRect()
      if (box.bottom > frame.bottom + 1 || box.top < frame.top - 1) return true
    }
    return false
  })
}

test.describe('printing a page @pages @editor', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('theme-preference', 'dark'))
    await waitForBoot(page)
  })

  test('hides the chrome, runs past one screen and prints light', async ({ page }) => {
    await seedLongPage(page, 'Print me')
    await openInPageMode(page, 'Print me')
    await page.emulateMedia({ media: 'print' })
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')))

    await expect(page.locator('[data-slot="sidebar"]')).toBeHidden()
    await expect(page.locator('[data-slot="sidebar-inset"] > header')).toBeHidden()
    await expect(page.getByRole('radiogroup', { name: 'Editing mode' })).toBeHidden()
    await expect(page.locator('[data-slot="sidebar-inset"] [role="toolbar"]')).toBeHidden()
    await expect(page.locator('[aria-label="Page title"]')).toBeVisible()
    await expect(page.getByText(LAST, { exact: true })).toBeVisible()
    expect(await clipped(page, LAST)).toBe(false)

    // The light palette: dark text on a light ground, and link chips darker than mid-grey.
    const lightness = (selector: string, property: 'color' | 'backgroundColor') =>
      page
        .locator(selector)
        .first()
        .evaluate((el, prop) => {
          const probe = document.createElement('canvas').getContext('2d')
          if (probe === null) throw new Error('no canvas')
          probe.fillStyle = getComputedStyle(el)[prop]
          probe.fillRect(0, 0, 1, 1)
          const [r, g, b] = probe.getImageData(0, 0, 1, 1).data
          return ((r ?? 0) + (g ?? 0) + (b ?? 0)) / 3
        }, property)
    expect(await lightness('body', 'backgroundColor')).toBeGreaterThan(200)
    expect(await lightness('[data-page-block]', 'color')).toBeLessThan(100)
    expect(await lightness('[data-testid="block-link-chip"]', 'color')).toBeLessThan(128)

    // A heading stays with what follows it, and a link's address is on the paper.
    expect(
      await page.locator('[data-page-block] h2').evaluate((el) => getComputedStyle(el).breakAfter),
    ).toBe('avoid')
    const address = () =>
      page
        .locator('[data-testid="external-link"]')
        .evaluate((el) => getComputedStyle(el, '::after').content)
    expect(await address()).toContain(LINK_URL)

    // More than one sheet of paper, with every block on one.
    const paper = await printed(page)
    expect(paper.sheets).toBeGreaterThan(1)
    expect(paper.text).toContain(LAST)

    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
    await page.emulateMedia({ media: 'screen' })
    await expect(page.locator('html')).toHaveClass(/\bdark\b/)
    expect(await address()).not.toContain(LINK_URL)
  })

  test('block mode fills in its off-screen rows for the print and drops them after', async ({
    page,
  }) => {
    await seedLongPage(page, 'Print blocks')
    await openSeeded(page, 'Print blocks')
    const placeholders = page.locator('li[data-placeholder]')
    await expect(placeholders).not.toHaveCount(0)
    await expect(page.getByText(LAST, { exact: true })).toHaveCount(0)

    // Read in the task that dispatches `beforeprint`: a real print lays the page
    // out as that event returns, with no frame for the observer to fill rows in.
    const leftAtPrint = await page.evaluate(() => {
      window.dispatchEvent(new Event('beforeprint'))
      return document.querySelectorAll('li[data-placeholder]').length
    })
    expect(leftAtPrint).toBe(0)
    await page.emulateMedia({ media: 'print' })
    await expect(page.getByText(LAST, { exact: true })).toBeVisible()
    expect(await clipped(page, LAST)).toBe(false)
    expect(
      await page
        .locator('[data-testid="external-link"]')
        .evaluate((el) => getComputedStyle(el, '::after').content),
    ).toContain(LINK_URL)
    // No blank room after the address, where the hidden icon sat.
    expect(
      await page
        .locator('[data-testid="external-link"]')
        .evaluate((el) => getComputedStyle(el).paddingInlineEnd),
    ).toBe('0px')

    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
    await page.emulateMedia({ media: 'screen' })
    await expect(placeholders).not.toHaveCount(0)
  })

  test('the page menu’s Export submenu has Print…, which opens the print dialog and closes the menu', async ({
    page,
  }) => {
    await page.evaluate(() => {
      const counter = window as unknown as { printCalls: number }
      counter.printCalls = 0
      window.print = () => {
        counter.printCalls += 1
      }
    })
    await openSeeded(page, 'Getting Started')
    await page.getByRole('button', { name: 'Page actions' }).click()
    await activeMenu(page).getByRole('menuitem', { name: 'Export', exact: true }).click()

    await activeMenu(page).getByRole('menuitem', { name: 'Print…' }).click()

    await expect(activeMenu(page)).toHaveCount(0)
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { printCalls: number }).printCalls))
      .toBe(1)
  })

  test('every line of a page with headings is on paper', async ({ page }) => {
    await seedHeadedPage(page, 'Headed')
    await openSeeded(page, 'Headed')
    await expect(page.getByText(headedRow(1), { exact: true })).toBeVisible()

    const { text } = await printed(page)
    const rows = Array.from({ length: HEADED_ROWS }, (_, i) => headedRow(i + 1))
    expect(rows.filter((row) => !text.includes(row))).toEqual([])
  })

  for (const mode of ['Blocks', 'Page'] as const) {
    test(`${mode}: Print… puts on paper what the reader has not scrolled to`, async ({ page }) => {
      await seedLateParts(page, 'Late parts')
      await openSeeded(page, 'Late parts')
      await page.getByRole('radio', { name: mode }).click()
      await expect(page.getByText('Block number 1', { exact: true })).toBeVisible()

      const paper = await printFromMenu(page)

      expect(paper.pictures).toEqual([`${PICTURE.width}x${PICTURE.height}`])
      expect(paper.text).toContain('Words in the file')
      expect(paper.text).toContain('after Jot down quick thoughts')
      expect(paper.text).toContain('1 result')
      expect(paper.text).toContain('Mycelium')
      expect(paper.text).toContain(END)
      // Drawn as backgrounds, which a print dialog leaves out: the highlight, and the ground of
      // P1, which keeps its light letters only where that prints too.
      for (const token of ['--highlight', '--priority-urgent-foreground']) {
        expect(paper.fills, token).toContain(await lightColour(page, token))
      }
      // Colours the sheet holds for another reason too: the bullet's dot, the done task's box, P1
      // of the query's results apart from the task's own, and the ground of code.
      await page.emulateMedia({ media: 'print' })
      const drawnAsGrounds = [
        '.list-marker[data-list-style="bullet"]',
        '.task-checkbox-done',
        '.priority-badge:not(.block-metadata-row *)',
        ...(mode === 'Blocks' ? ['.block-metadata-row', '.block-static .bg-muted:has(pre)'] : []),
      ]
      for (const selector of drawnAsGrounds) {
        const drawn = page.locator(selector).first()
        const style = () =>
          drawn.evaluate((el) => getComputedStyle(el, '::before').printColorAdjust)
        expect(await style(), selector).toBe('exact')
      }
      await page.emulateMedia({ media: 'screen' })
      if (mode === 'Blocks') await expect(page.locator('li[data-placeholder]')).not.toHaveCount(0)
    })
  }

  for (const mode of ['Blocks', 'Page'] as const) {
    test(`${mode}: a folded section prints, and what is there to press does not`, async ({
      page,
    }) => {
      const pageId = await ipc<string>(page, 'create_page_in_space', {
        parentId: null,
        content: 'Folded',
        spaceId: SCOPE.space_id,
      })
      const add = async (content: string, parentId: string): Promise<string> => {
        const made = await ipc<{ id: string }>(page, 'create_block', {
          blockType: 'content',
          content,
          parentId,
          index: null,
          scope: SCOPE,
        })
        return made.id
      }
      const chapter = await add('Chapter', pageId)
      const words = await add('Folded away', chapter)
      await ipc(page, 'set_property', {
        blockId: chapter,
        key: 'listStyle',
        value: { value_text: 'bullet' },
      })
      const figure = await add('Figure', pageId)
      await attachFile(page, figure, 'figure.jpg', 'image/jpeg', await paintPicture(page))
      await ipc(page, 'add_tag', { blockId: figure, tagId: SEED_IDS.TAG_WORK })
      await add(`Links here: [[${pageId}]]`, SEED_IDS.PAGE_QUICK_NOTES)
      await openSeeded(page, 'Folded')
      await page.getByRole('radio', { name: mode }).click()
      const child = page.locator(`[data-block-id="${words}"], [data-page-block-id="${words}"]`)
      await expect(child.first()).toBeVisible()
      await page.getByText('Chapter', { exact: true }).hover()
      await page.getByRole('button', { name: 'Collapse children' }).click()
      await expect(child.filter({ visible: true })).toHaveCount(0)
      await expect(page.getByText('Links here:')).toBeVisible()
      const toPress = [
        page.getByPlaceholder('Add a caption'),
        page.getByTestId('image-resize-handle'),
        page.getByRole('button', { name: 'Remove tag work' }),
        ...(mode === 'Blocks'
          ? [page.getByRole('button', { name: 'Add block' }), page.getByTestId('attachment-badge')]
          : []),
      ]
      for (const control of toPress) await expect(control).toBeVisible()

      const { text } = await printed(page)

      expect(text).toContain('Folded away')
      expect(text).not.toContain('Links here')
      await page.emulateMedia({ media: 'print' })
      for (const control of toPress) await expect(control).toBeHidden()
      // Its children are on the paper, so the bullet is not drawn as folded.
      const bullet = page.locator('.list-marker[data-list-style="bullet"]')
      await expect(bullet).toHaveCount(1)
      expect(await bullet.evaluate((el) => getComputedStyle(el, '::before').boxShadow)).toBe('none')
      await page.emulateMedia({ media: 'screen' })
      await expect(child.filter({ visible: true })).toHaveCount(0)
    })
  }

  test('Page: Print… chosen before the editor is there still prints an embed further down', async ({
    page,
  }) => {
    await page.route(/assets\/PageModeEditor-.*\.js/, async (route) => {
      await page.getByText('Getting the page ready to print…').waitFor()
      await route.continue()
    })
    await openLongPage(page, `{{embed ((${SEED_IDS.PAGE_MEETINGS}))}}`)
    await page.getByRole('radio', { name: 'Page' }).click()

    const { text } = await printFromMenu(page)

    expect(text).toContain('Weekly standup notes')
  })

  // Each on a page of its own: the wait for one part gives another the time to come too.
  for (const [part, content, words, notYet] of [
    [
      'an embed',
      `{{embed ((${SEED_IDS.PAGE_MEETINGS}))}}`,
      'Weekly standup notes',
      'Loading embedded content',
    ],
    ['a formula', 'Half is $\\frac{a}{b}$', 'Half is', 'frac'],
    ['a diagram', '```mermaid\ngraph TD; Spore-->Mycelium\n```', 'Mycelium', 'Rendering'],
  ] as const) {
    for (const mode of ['Blocks', 'Page'] as const) {
      test(`${mode}: Print… waits for ${part} further down`, async ({ page }) => {
        // What draws a formula or a diagram comes once the print waits, as on its first use, and
        // later than the rows' own reads, which would hold the print for it.
        await page.route(/assets\/(KatexMath|MermaidDiagram)-.*\.js/, async (route) => {
          await page.getByText('Getting the page ready to print…').waitFor()
          await new Promise((resolve) => setTimeout(resolve, 1500))
          await route.continue()
        })
        await openLongPage(page, content)
        await page.getByRole('radio', { name: mode }).click()
        await expect(page.getByText('Block number 1', { exact: true })).toBeVisible()
        await setMockLatency(page, 200)

        const { text } = await printFromMenu(page)

        expect(text).toContain(words)
        expect(text).not.toContain(notYet)
      })
    }
  }

  test('with two tabs and backgrounds on, the page is alone on white paper (#8308)', async ({
    page,
  }) => {
    await openSeeded(page, 'Getting Started')
    await page
      .locator('#main-content [data-type="block-link"]')
      .filter({ hasText: 'Quick Notes' })
      .first()
      .click({ button: 'middle' })
    const tabs = page.getByRole('tablist', { name: 'Editor tabs' })
    await expect(tabs.getByRole('tab')).toHaveCount(2)
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')))

    const { text, fills } = await printed(page, true)

    // Title and what stands under it: a tab bar would put its tabs' names first.
    expect(text).toMatch(/^Getting Started Also known as/)
    expect(fills).not.toContain(await lightColour(page, '--background'))
  })

  test('Print… draws a diagram of a dark page in light colours', async ({ page }) => {
    await openLongPage(page, '```mermaid\ngraph TD; Spore-->Mycelium\n```')
    await page.getByText('Block number 1', { exact: true }).waitFor()
    const boxes = (await printFromMenu(page)).fills
    expect(boxes).toContain(await lightColour(page, '--muted'))
    // The end of the print puts the page's own colours back.
    await expect(page.locator('html')).toHaveClass(/\bdark\b/)
  })

  test('the page in the side pane and the menu *Print…* sits in stay off the paper', async ({
    page,
  }) => {
    await openSeeded(page, 'Getting Started')
    await page
      .locator('#main-content [data-type="block-link"]')
      .filter({ hasText: 'Quick Notes' })
      .first()
      .click({ modifiers: ['Shift'] })
    const pane = page.getByRole('complementary', { name: 'Side pane: Quick Notes' })
    const words = 'Jot down quick thoughts and ideas here.'
    await expect(pane.getByText(words)).toBeVisible()

    const { text } = await printFromMenu(page)

    expect(text).toContain('Getting Started')
    expect(text).not.toContain(words)
    expect(text).not.toContain('Save as Markdown file')
  })
})
