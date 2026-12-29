import { devices, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeDialog,
  activeSheet,
  attachFile,
  centerOf,
  expect,
  fingerTap,
  focusBlockById,
  ipc,
  openPage,
  openPageMobile,
  pinPdfComment,
  renderedFrame,
  replaceEditorText,
  saveBlock,
  settleBackend,
  test,
  waitForBoot,
  withTouch,
} from './helpers'

/**
 * The PDF viewer's page keys (`PdfViewerDialog`): ArrowRight / PageDown go to
 * the next page, ArrowLeft / PageUp to the previous one, Home / End to the
 * first and last. The page indicator shows where the viewer is. Escape ends the
 * tool in use first, and closing with marks that are not saved asks.
 * On a phone, a finger pulling at the top of page 1 is reading, and closes nothing (#8015).
 *
 * Seed data (tauri-mock): BLOCK_GS_1, the first child of "Getting Started".
 */

const BLOCK_GS_1 = SEED_IDS.BLOCK_GS_1

/** A valid PDF of `pages` pages, page N reading "Page N". */
function pdfOfPages(pages: number): Buffer {
  const objects: string[] = []
  const pageIds = Array.from({ length: pages }, (_, i) => 3 + i)
  const contentId = (i: number) => 3 + pages + i
  const fontId = 3 + 2 * pages
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>'
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages} >>`
  for (let i = 0; i < pages; i++) {
    objects[3 + i] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents ${contentId(i)} 0 R ` +
      `/Resources << /Font << /F1 ${fontId} 0 R >> >> >>`
    const stream = `BT /F1 24 Tf 40 100 Td (Page ${i + 1}) Tj ET`
    objects[contentId(i)] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  }
  objects[fontId] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'

  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = out.length
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`
  }
  const xref = out.length
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`
  for (let id = 1; id < objects.length; id++) {
    out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`
  }
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(out, 'latin1')
}

test('PDF viewer: arrow, Page and Home / End keys move between pages @attachments', async ({
  page,
}) => {
  await waitForBoot(page)
  await attachFile(page, BLOCK_GS_1, 'three.pdf', 'application/pdf', pdfOfPages(3))
  await openPage(page, 'Getting Started')
  await page.getByRole('button', { name: 'Open file three.pdf' }).click()

  const indicator = page.getByTestId('pdf-page-indicator')
  await expect(indicator).toHaveText('Page 1 / 3', { timeout: 15000 })

  const steps: Array<[string, string]> = [
    ['ArrowRight', 'Page 2 / 3'],
    ['PageDown', 'Page 3 / 3'],
    ['ArrowLeft', 'Page 2 / 3'],
    ['PageUp', 'Page 1 / 3'],
    ['End', 'Page 3 / 3'],
    ['Home', 'Page 1 / 3'],
  ]
  for (const [key, expected] of steps) {
    await page.keyboard.press(key)
    await expect(indicator, `after ${key}`).toHaveText(expected)
  }
})

test('Ctrl+Z in the reader is the reader’s, and the page behind keeps its last edit @attachments @editor', async ({
  page,
}) => {
  const second = SEED_IDS.BLOCK_GS_2
  await waitForBoot(page)
  await attachFile(page, BLOCK_GS_1, 'a.pdf', 'application/pdf', pdfOfPages(1))
  await openPage(page, 'Getting Started')
  const text = async () =>
    (await ipc<{ content: string }>(page, 'get_block', { blockId: second })).content
  const before = await text()
  await focusBlockById(page, second)
  await replaceEditorText(page, 'Written a moment ago')
  await saveBlock(page, 'Escape')
  await expect.poll(text).toBe('Written a moment ago')

  await page.getByRole('button', { name: 'Open file a.pdf' }).click()
  await expect(activeDialog(page).getByText('Page 1', { exact: true })).toBeVisible()
  await page.getByTestId('pdf-tool-comment').click()
  await pinPdfComment(page, 1, 'Ask Ana')
  const comment = activeDialog(page).locator('.freeTextEditor')
  // Leaves the comment's own field, whose keys are its text's.
  await page.getByTestId('pdf-tool-comment').focus()
  for (const [key, comments] of [
    ['z', 0],
    ['z', 0],
    ['y', 1],
    ['z', 0],
  ] as const) {
    await page.keyboard.press(`Control+${key}`)
    await expect(comment).toHaveCount(comments)
    await settleBackend(page)
    expect(await text(), `after Ctrl+${key}`).toBe('Written a moment ago')
  }

  // The page's edit is still the next one to undo once the reader is closed.
  await activeDialog(page).getByRole('button', { name: 'Close' }).click()
  await expect(activeDialog(page)).toHaveCount(0)
  await page.keyboard.press('Control+z')
  await expect.poll(text).toBe(before)
})

test.describe('Closing the PDF reader keeps what was marked in it @attachments', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await attachFile(page, BLOCK_GS_1, 'report.pdf', 'application/pdf', pdfOfPages(2))
    await openPage(page, 'Getting Started')
    await page.getByRole('button', { name: 'Open file report.pdf' }).click()
    await expect(page.getByTestId('pdf-page-indicator')).toContainText('1 / 2', { timeout: 15000 })
  })

  const question = (page: Page) =>
    page.getByRole('alertdialog', { name: 'Save your highlights and comments?' })

  test('Escape ends the comment, then asks, and Save keeps it', async ({ page }) => {
    await page.getByTestId('pdf-tool-comment').click()
    await pinPdfComment(page, 1, 'Ask Ana')

    await page.keyboard.press('Escape')
    await expect(page.getByTestId('pdf-tool-comment')).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('.freeTextEditor')).toHaveText('Ask Ana')
    await expect(question(page)).toBeHidden()

    await page.keyboard.press('Escape')
    await question(page).getByRole('button', { name: 'Keep reading' }).click()
    await expect(question(page)).toBeHidden()
    await expect(page.locator('.freeTextEditor')).toHaveText('Ask Ana')

    await page.keyboard.press('Escape')
    await question(page).getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('dialog')).toBeHidden()
    const rows = await ipc<Array<{ filename: string }>>(page, 'list_attachments', {
      blockId: BLOCK_GS_1,
    })
    expect(rows.map((r) => r.filename)).toEqual(['report (annotated).pdf'])

    // The saved comment is no change of its own: nothing to ask about.
    await page.getByRole('button', { name: 'Open file report (annotated).pdf' }).click()
    await expect(page.getByTestId('pdf-page-indicator')).toContainText('1 / 2', { timeout: 15000 })
    await page.getByTestId('pdf-tool-comment').click()
    await expect(page.locator('.freeTextEditor')).toHaveText('Ask Ana')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toBeHidden()
  })

  test('the keys of the reader and of its marks work with a comment that is not saved', async ({
    page,
  }) => {
    await page.getByTestId('pdf-tool-comment').click()
    await pinPdfComment(page, 1, 'Ask Ana')
    await page.keyboard.press('Escape')
    const indicator = page.getByTestId('pdf-page-indicator')
    await page.keyboard.press('PageDown')
    await expect(indicator).toHaveText('Page 2 / 2')
    await page.keyboard.press('PageUp')
    await expect(indicator).toHaveText('Page 1 / 2')

    await page.getByTestId('pdf-tool-comment').click()
    await expect(page.locator('.annotationEditorLayer.freetextEditing').first()).toBeVisible()
    await page.keyboard.press('Control+z')
    await expect(page.locator('.freeTextEditor')).toHaveCount(0)
  })

  test('Back does not take the page away under a comment that is not saved', async ({ page }) => {
    await page.getByTestId('pdf-tool-comment').click()
    await pinPdfComment(page, 1, 'Ask Ana')
    await page.keyboard.press('Control+Alt+ArrowLeft')
    await expect(page.locator('.freeTextEditor')).toHaveText('Ask Ana')

    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(question(page)).toBeVisible()
    await page.keyboard.press('Control+Alt+ArrowLeft')
    await page.evaluate(() =>
      document.body.dispatchEvent(new MouseEvent('mouseup', { button: 3, bubbles: true })),
    )
    await question(page).getByRole('button', { name: 'Keep reading' }).click()
    await expect(page.locator('.freeTextEditor')).toHaveText('Ask Ana')
  })

  test('a press beside the reader with a comment being typed asks', async ({ page }) => {
    await page.getByTestId('pdf-tool-comment').click()
    await pinPdfComment(page, 1, 'Ask Ana')
    await page.mouse.click(5, 5)
    await question(page).getByRole('button', { name: 'Discard' }).click()
    await expect(page.getByRole('dialog')).toBeHidden()
    const rows = await ipc<Array<{ filename: string }>>(page, 'list_attachments', {
      blockId: BLOCK_GS_1,
    })
    expect(rows.map((r) => r.filename)).toEqual(['report.pdf'])
  })
})

test.describe('PDF viewer on a phone @attachments @mobile', () => {
  const { viewport, hasTouch, isMobile, deviceScaleFactor, userAgent } = devices['Pixel 7']
  test.use({ viewport, hasTouch, isMobile, deviceScaleFactor, userAgent })

  test('a pull at the top of its first page leaves it open', async ({ page }) => {
    await waitForBoot(page)
    await attachFile(page, BLOCK_GS_1, 'three.pdf', 'application/pdf', pdfOfPages(3))
    await openPageMobile(page, 'Getting Started')
    await fingerTap(page, page.getByRole('button', { name: 'Open file three.pdf' }))
    await expect(page.getByTestId('pdf-page-indicator')).toHaveText('Page 1 / 3', {
      timeout: 15000,
    })
    const pages = page.getByTestId('pdf-viewer-container')
    const { x, y } = await centerOf(pages, 'pages')
    const pullDown = () =>
      withTouch(page, async (touch) => {
        await touch.start(x, y - 200)
        for (let i = 1; i <= 10; i++) {
          await touch.move(x, y - 200 + i * 40)
          await renderedFrame(page)
        }
        await touch.end()
      })
    // It opens a little below its top.
    await pullDown()
    await expect.poll(() => pages.evaluate((el) => el.scrollTop)).toBe(0)
    await pullDown()
    await renderedFrame(page)
    await expect(activeSheet(page)).toHaveAttribute('data-state', 'open')
    expect(await activeSheet(page).evaluate((el) => el.style.translate)).toBe('')
  })
})
