// @real-backend
/**
 * Settings › Appearance › Font size scales a block's text together
 * with its row controls (the task checkbox, the due-date chip's icon), keeps
 * Medium at today's pixels, and leaves the app chrome (a sidebar icon) fixed.
 * A table's cells, a code block, a callout's label and a block's chips are
 * note text too, a step or two smaller, and grow with it, and so does
 * a block's text in a list (the due panel, search, references, history, trash,
 * query results), an embed and a reference peek, while the list's own words
 * stay fixed.
 * This is geometry, which happy-dom cannot measure.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  openSearchView,
  replaceEditorText,
  saveBlock,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

const PAGE = 'Projects'
const TASK = 'Fix login bug'
/** `FONT_SIZE_PX` in `src/hooks/useFontSize.ts`. */
const TEXT_PX = { small: 14, medium: 16, large: 18 } as const
/** Today's sizes at Medium: the 16px checkbox and the 14px chip icon. */
const MEDIUM = { text: 16, checkbox: 16, chipIcon: 14 } as const
/** A table cell, a code block and a callout's label at Medium: `text-sm`. */
const MEDIUM_SMALL_TEXT = 14
/** At Medium: chip text (`text-xs`), a chip's height, a property chip's icon, and page mode's chip text. */
const MEDIUM_CHIP = { text: 12, height: 20, propertyIcon: 10, pageText: 11 } as const
/** The sidebar nav icon: the nav row's `size-4`, chrome, the same at every setting. */
const SIDEBAR_ICON_PX = 16

/** A list row's block text at Medium: `text-sm`, 14 px on a 20 px line. */
const MEDIUM_LIST_TEXT = { size: 14, line: 20 } as const

/** Its font size and line height, which sets a text row's height. */
function textBox(locator: Locator): Promise<string> {
  return locator.evaluate((el) => {
    const style = getComputedStyle(el)
    return `${style.fontSize} / ${style.lineHeight}`
  })
}

function fontSize(locator: Locator): Promise<string> {
  return locator.evaluate((el) => getComputedStyle(el).fontSize)
}

/** A page of `contents` blocks, returning their ids. */
async function seedPage(page: Page, title: string, contents: string[]): Promise<string[]> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  const ids: string[] = []
  for (const content of contents) {
    const { id } = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: pageId,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    })
    ids.push(id)
  }
  return ids
}

function blockRow(page: Page, id: string): Locator {
  return page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
}

async function height(locator: Locator): Promise<number> {
  const box = await locator.boundingBox()
  expect(box, 'element must have a layout box').not.toBeNull()
  return box?.height ?? Number.NaN
}

async function width(locator: Locator): Promise<number> {
  const box = await locator.boundingBox()
  expect(box, 'element must have a layout box').not.toBeNull()
  return box?.width ?? Number.NaN
}

/**
 * How far the letters of `name`, a cut line, reach out of the box that cuts it:
 * the font's own height, so any name shows it. `scrollHeight` rounds it away.
 */
function clippedPx(name: Locator): Promise<number> {
  return name.evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    const text = range.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    return Math.max(0, box.top - text.top, text.bottom - box.bottom)
  })
}

for (const [size, textPx] of Object.entries(TEXT_PX)) {
  test.describe(`font size ${size} @settings @editor @journal @pages @search`, () => {
    test.use({ viewport: { width: 1440, height: 900 } })

    test.beforeEach(async ({ page }) => {
      await page.addInitScript((s) => localStorage.setItem('agaric-font-size', s), size)
      await waitForBoot(page)
      await openPage(page, PAGE)
    })

    test('row controls keep their ratio to the block text; the sidebar does not move', async ({
      page,
    }, testInfo) => {
      const row = page.locator('[data-testid="sortable-block"]', { hasText: TASK })
      const text = row.getByTestId('block-static')
      await expect(text).toBeVisible()
      expect(await text.evaluate((el) => getComputedStyle(el).fontSize)).toBe(`${textPx}px`)

      const scale = textPx / MEDIUM.text
      const checkbox = await width(row.getByTestId('task-checkbox-doing'))
      expect(checkbox, 'checkbox').toBeCloseTo(MEDIUM.checkbox * scale, 1)
      const chipIcon = await width(row.getByRole('button', { name: /\bDue / }).locator('svg'))
      expect(chipIcon, 'due-date chip icon').toBeCloseTo(MEDIUM.chipIcon * scale, 1)

      const sidebarIcon = page
        .locator('[data-slot="sidebar"]')
        .getByRole('button', { name: 'Pages', exact: true })
        .locator('svg')
      expect(await width(sidebarIcon), 'sidebar icon').toBeCloseTo(SIDEBAR_ICON_PX, 1)

      if (size === 'large') {
        await testInfo.attach('page-at-large', {
          body: await page.screenshot(),
          contentType: 'image/png',
        })
      }
    })

    test('a table and a code block keep their ratio to the block text, read and edited', async ({
      page,
    }) => {
      const title = `Small text ${size}`
      const [table = '', code = ''] = await seedPage(page, title, [
        '| Screen | Owner |\n| --- | --- |\n| Journal | Ana |',
        '```ts\nconst step = 4\n```',
      ])
      await openPage(page, title)

      const small = `${(MEDIUM_SMALL_TEXT * textPx) / MEDIUM.text}px`
      await expect(blockRow(page, table).getByRole('cell', { name: 'Ana' })).toBeVisible()
      expect(
        await fontSize(blockRow(page, table).getByRole('cell', { name: 'Ana' })),
        'table cell',
      ).toBe(small)
      expect(await fontSize(blockRow(page, code).locator('pre')), 'code block').toBe(small)

      await focusBlockById(page, table)
      const editor = page.locator('[data-testid="block-editor"] .ProseMirror')
      expect(await fontSize(editor.getByRole('cell', { name: 'Ana' })), 'edited table cell').toBe(
        small,
      )
      await focusBlockById(page, code)
      const pre = editor.locator('pre')
      expect(await fontSize(pre), 'edited code block').toBe(small)
      // Its revealed fences, on lines of their own in the room its margins leave.
      await expect(pre).toHaveClass(/md-reveal-block-syntax/)
      const fence = await pre.evaluate((el) => {
        const style = getComputedStyle(el, '::before')
        return {
          size: style.fontSize,
          line: style.lineHeight,
          margin: getComputedStyle(el).marginTop,
        }
      })
      expect(fence.size, 'code fence').toBe(small)
      expect(fence.margin, "the fence's room").toBe(fence.line)
    })

    test('chip text and a callout label keep their ratio to the block text', async ({ page }) => {
      const title = `Chips ${size}`
      const [task = '', study = '', callout = ''] = await seedPage(page, title, [
        'Ship the release',
        'Usability study',
        '> [!NOTE] Decision\n> Use bottom sheets.',
      ])
      await seedPage(page, `${title} refs`, [`See ((${task}))`])
      await ipc(page, 'set_todo_state', { blockId: task, state: 'TODO' })
      await ipc(page, 'set_priority', { blockId: task, level: '1' })
      await ipc(page, 'set_due_date', { blockId: task, date: '2030-01-15' })
      await ipc(page, 'set_property', {
        blockId: task,
        key: 'repeat',
        value: {
          value_text: '+1w',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
      await ipc(page, 'set_property', {
        blockId: study,
        key: 'effort',
        value: {
          value_text: '1d',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
      await openPage(page, title)

      const scale = textPx / MEDIUM.text
      const chipText = `${MEDIUM_CHIP.text * scale}px`
      const chipHeight = MEDIUM_CHIP.height * scale
      const priority = blockRow(page, task).getByTestId('priority-badge').locator('span')
      await expect(priority).toHaveText('P1')
      expect(await fontSize(priority), 'priority badge').toBe(chipText)
      expect(await height(priority), 'priority badge height').toBeCloseTo(chipHeight, 1)
      const due = blockRow(page, task).getByRole('button', { name: /\bDue / })
      expect(await fontSize(due), 'due chip').toBe(chipText)
      expect(await height(due), 'due chip height').toBeCloseTo(chipHeight, 1)
      const repeat = blockRow(page, task).locator('.repeat-indicator')
      expect(await fontSize(repeat), 'repeat chip').toBe(chipText)
      expect(await height(repeat), 'repeat chip height').toBeCloseTo(chipHeight, 1)
      const refCount = blockRow(page, task).getByTestId('ref-count-chip')
      await expect(refCount).toHaveText('1')
      expect(await fontSize(refCount), 'reference count').toBe(chipText)

      const property = blockRow(page, study).getByTestId('property-chip')
      expect(await fontSize(property), 'property chip').toBe(chipText)
      expect(await height(property), 'property chip height').toBeCloseTo(chipHeight, 1)
      expect(await width(property.locator('svg')), 'property chip icon').toBeCloseTo(
        MEDIUM_CHIP.propertyIcon * scale,
        1,
      )

      const label = blockRow(page, callout)
        .getByTestId('callout-block')
        .getByText('Note', { exact: true })
      expect(await fontSize(label), 'callout label').toBe(
        `${(MEDIUM_SMALL_TEXT * textPx) / MEDIUM.text}px`,
      )

      // Page mode draws them as smaller text, which grows as well.
      await page
        .getByRole('radiogroup', { name: 'Editing mode' })
        .getByRole('radio', { name: 'Page' })
        .click()
      const pagePriority = page
        .locator(`[data-page-block-id="${task}"] [data-testid="priority-badge"]`)
        .locator('span')
      await expect(pagePriority).toHaveText('P1')
      expect(await fontSize(pagePriority), 'page-mode priority').toBe(
        `${MEDIUM_CHIP.pageText * scale}px`,
      )
    })

    test("a tag chip is as tall as the dates beside it and shows its name's letters whole", async ({
      page,
    }) => {
      const title = `Tag chips ${size}`
      const [tagged = ''] = await seedPage(page, `${title} source`, ['Water the beds'])
      await ipc(page, 'add_tag', { blockId: tagged, tagId: SEED_IDS.TAG_PERSONAL })
      await ipc(page, 'set_due_date', { blockId: tagged, date: '2030-01-15' })
      await seedPage(page, title, [`{{embed ((${tagged}))}}`])

      const chipHeight = MEDIUM_CHIP.height * (textPx / MEDIUM.text)
      const check = async (row: Locator, where: string) => {
        const chip = row.locator('[data-variant="tag"]')
        await expect(chip).toHaveText('personal')
        expect(await height(chip), `${where}: height`).toBeCloseTo(chipHeight, 1)
        expect(await height(row.locator('.due-date-chip')), `${where}: date`).toBeCloseTo(
          chipHeight,
          1,
        )
        expect(await clippedPx(chip.getByText('personal')), `${where}: letters cut off`).toBe(0)
      }
      await openPage(page, title)
      await check(page.getByTestId('embed-tree'), 'embed')
      await openPage(page, `${title} source`)
      await check(blockRow(page, tagged), 'block')
    })

    test.describe('block text wherever it shows keeps its ratio to the block text', () => {
      const scale = textPx / MEDIUM.text
      const listText = `${MEDIUM_LIST_TEXT.size * scale}px / ${MEDIUM_LIST_TEXT.line * scale}px`

      test('the due panel, search results and the alias card', async ({ page }) => {
        await navigateToView(page, 'Journal')
        const due = page.locator('.due-panel-item-text').first()
        await expect(due).toBeVisible()
        expect(await textBox(due), 'due panel row').toBe(listText)

        await openSearchView(page)
        const input = page.getByPlaceholder('Search blocks...')
        await input.fill('Review')
        await input.press('Enter')
        const result = page.locator('[data-testid^="search-result-row-"] > div > span').first()
        await expect(result).toBeVisible()
        expect(await textBox(result), 'search result').toBe(listText)

        await input.fill('gs')
        await input.press('Enter')
        const alias = page.getByTestId('alias-match').locator('.line-clamp-2')
        await expect(alias).toContainText('Getting Started')
        expect(await textBox(alias), 'alias card').toBe(listText)
      })

      test('incoming links, incoming mentions and outgoing links', async ({ page }) => {
        await seedPage(page, `Mentions ${size}`, ['About Quick Notes'])
        await settleBackend(page)
        await openPage(page, 'Quick Notes')
        const linked = page.locator('.linked-reference-item-text').first()
        await expect(linked).toBeVisible()
        expect(await textBox(linked), 'linked reference').toBe(listText)

        const unlinked = page.getByTestId('unlinked-references')
        await unlinked.locator('.unlinked-references-header').click()
        const mentionRow = unlinked
          .locator('.unlinked-reference-item-text')
          .filter({ hasText: 'About Quick Notes' })
        await expect(mentionRow).toBeVisible()
        expect(await textBox(mentionRow), 'incoming mention').toBe(listText)

        await openPage(page, 'Getting Started')
        const outgoing = page.locator('[data-testid="outgoing-links"]')
        await outgoing.locator('.outgoing-links-header').click()
        const link = outgoing
          .getByRole('list', { name: 'Links to Quick Notes' })
          .getByRole('button')
        await expect(link).toHaveCount(1)
        expect(await textBox(link), 'outgoing link').toBe(listText)
      })

      test('block history and the trash', async ({ page }) => {
        await openPage(page, 'Getting Started')
        await focusBlockById(page, SEED_IDS.BLOCK_GS_1)
        await replaceEditorText(page, 'An edit to keep')
        await saveBlock(page, 'Escape')
        await focusBlockById(page, SEED_IDS.BLOCK_GS_1)
        await page.keyboard.press('Control+Shift+Y')
        const sheet = page.getByRole('dialog', { name: 'Block history' })
        const row = sheet.locator('[data-testid^="block-history-item-"]').first()
        const preview = row.locator('.history-item-preview')
        await expect(preview).toContainText('An edit to keep')
        expect(await textBox(preview), 'history row').toBe(listText)
        await row.click()
        const expanded = sheet.getByTestId('block-history-preview-0')
        await expect(expanded).toBeVisible()
        expect(await textBox(expanded), 'history preview').toBe(listText)
        await sheet.getByTestId('block-history-diff-mode-just-0').click()
        const diff = sheet.locator('.diff-display')
        await expect(diff).toBeVisible()
        expect(await fontSize(diff), 'history diff').toBe(`${MEDIUM_LIST_TEXT.size * scale}px`)
        expect(
          await diff.evaluate((el) => {
            const style = getComputedStyle(el)
            return Number.parseFloat(style.lineHeight) / Number.parseFloat(style.fontSize)
          }),
          "the diff's own leading-relaxed",
        ).toBeCloseTo(1.625, 2)
        await page.keyboard.press('Escape')

        const [gone = ''] = await seedPage(page, `Trashed ${size}`, ['Thrown away'])
        await ipc(page, 'delete_block', { blockId: gone })
        await navigateToView(page, 'Trash')
        const trashed = page.locator('.trash-item-text').filter({ hasText: 'Thrown away' })
        await expect(trashed).toBeVisible()
        expect(await textBox(trashed), 'trash row').toBe(listText)
      })

      test('query results', async ({ page }) => {
        const title = `Query ${size}`
        await seedPage(page, title, ['{{query state:DOING}}'])
        await openPage(page, title)
        const item = page.getByTestId('query-result-item').filter({ hasText: TASK })
        await expect(item).toBeVisible()
        expect(await textBox(item.locator('span.truncate').first()), 'query result').toBe(listText)
      })

      test('an embedded block and a reference peek', async ({ page }) => {
        const title = `Embeds ${size}`
        const [target = ''] = await seedPage(page, `${title} source`, ['Embedded words'])
        await seedPage(page, title, [`{{embed ((${target}))}}`, `See ((${target}))`])
        await openPage(page, title)
        const embed = page.locator('.embed-row').filter({ hasText: 'Embedded words' })
        await expect(embed).toBeVisible()
        expect(await textBox(embed), 'embedded block').toBe(listText)

        await page.locator('[data-testid="block-static"] [data-testid="block-ref-chip"]').hover()
        const peek = page.getByTestId('ref-peek').locator('.ref-peek-content')
        await expect(peek).toContainText('Embedded words')
        expect(await textBox(peek), 'reference peek').toBe(listText)
      })
    })
  })
}
