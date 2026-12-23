/**
 * E2E regression for #215 — a table must stay VISIBLE in read mode.
 *
 * Before the fix, `renderBlock` had no `table` case, so a block whose
 * content parsed to a table rendered as nothing. You could insert a table
 * via `/table`, type into it while the block was focused (the TipTap editor
 * mounts real table nodes), then click away and watch the entire table
 * vanish. This test inserts a table, types into a cell, blurs the editor by
 * focusing the page title (a save, not a discard), and asserts the rendered
 * (view-mode) table is still visible.
 *
 * And its columns never cut a word in half, however long another cell is.
 */
import type { Locator } from '@playwright/test'

import {
  expect,
  expectNoHorizontalOverflow,
  focusBlock,
  focusBlockById,
  openPage,
  saveBlock,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'
import { modeSwitch, openPageByTitle, PAGE_EDITOR, seedPage } from './page-mode'

test.describe('Table view-mode rendering (#215) @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a table inserted via /table renders in read mode after blur', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await focusBlock(page)

    const list = await typeSlashCommand(page, 'table')
    await list.locator('#suggestion-table').click()
    // `/table` opens the size grid on 3×3; Enter inserts that.
    await expect(page.getByRole('grid', { name: 'Insert table' })).toBeFocused()
    await page.keyboard.press('Enter')
    // The caret lands in the first cell.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const node = window.getSelection()?.anchorNode
          const el = node instanceof Element ? node : node?.parentElement
          return (
            el?.closest('[data-testid="block-editor"] td, [data-testid="block-editor"] th') != null
          )
        }),
      )
      .toBe(true)

    // Type recognizable content.
    await page.keyboard.type('Quarter')
    await expect(page.locator('[data-testid="block-editor"] table').first()).toContainText(
      'Quarter',
    )

    // Commit by focusing the page title: the editor saves on blur
    // (serialize → persist). Pressing Enter inside a table cell does
    // table-local things (not a block save), and clicking a sibling block
    // races the blur→remount. Focusing the title input is an unambiguous blur
    // target.
    await page.getByRole('textbox', { name: 'Page title' }).click()

    // Blur saves (serialize → persist → view-mode remount). The visibility
    // assertion below auto-retries until the read-mode table renders, so no
    // fixed sleep is needed to wait out the blur→save→remount.
    const table = page.locator('[data-testid="rich-table"]')
    await expect(table.first()).toBeVisible()
    await expect(table.first()).toContainText('Quarter')
  })

  test('a column is never narrower than its longest word, at rest, edited and in page mode', async ({
    page,
  }) => {
    const prose = 'Look after three days of warm rain, on mossy slopes. '.repeat(8)
    const { ids } = await seedPage(page, 'Whole words', [
      [
        0,
        `| Species | Edible | Substrate | Notes |\n| --- | --- | --- | --- |\n| Chanterelle | Yes | Soil | ${prose} |\n| Lactarius deliciosus | Yes | Pine | ${prose} |`,
      ],
    ])
    const id = ids[0] as string
    await seedPage(page, 'Embedded words', [[0, `{{embed ((${id}))}}`]])
    /** The one-word cells drawn over more than one line, which only a cut word can be. */
    const cutWords = (table: Locator) =>
      table.locator('th, td').evaluateAll((cells) =>
        cells
          .map((cell) => {
            const lines = new Set<number>()
            const words = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
            for (let node = words.nextNode(); node !== null; node = words.nextNode()) {
              const text = document.createRange()
              text.selectNodeContents(node)
              for (const line of text.getClientRects()) lines.add(Math.round(line.top))
            }
            return { word: cell.textContent ?? '', lines: lines.size }
          })
          .filter(({ word, lines }) => !word.includes(' ') && lines > 1),
      )
    const expectWhole = async (table: Locator, where: string) => {
      await expect(table.locator('td').nth(4)).toHaveText('Lactarius deliciosus')
      expect(await cutWords(table), where).toEqual([])
    }

    await openPageByTitle(page, 'Whole words')
    for (const viewport of [
      { width: 1280, height: 800 },
      { width: 390, height: 844 },
    ]) {
      const at = `${viewport.width} px`
      await page.setViewportSize(viewport)
      await expectWhole(page.getByTestId('rich-table'), `at rest, ${at}`)
      await expectNoHorizontalOverflow(page, undefined, `a table, ${at}`)
      await focusBlockById(page, id)
      await expectWhole(page.locator('[data-testid="block-editor"] table'), `edited, ${at}`)
      await expectNoHorizontalOverflow(page, undefined, `an edited table, ${at}`)
      await saveBlock(page, 'Escape')
    }
    await page.setViewportSize({ width: 900, height: 800 })
    await modeSwitch(page, 'Page').click()
    await expectWhole(page.locator(`${PAGE_EDITOR} table`), 'page mode')
    await openPageByTitle(page, 'Embedded words')
    await expectWhole(page.locator('main').getByTestId('rich-table'), 'embedded')
    await modeSwitch(page, 'Page').click()
    await expectWhole(page.locator(PAGE_EDITOR).getByTestId('rich-table'), 'embedded, page mode')
  })
})
