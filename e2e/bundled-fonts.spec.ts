/**
 * The fonts the app ships: Inter's own italic rather than its upright slanted,
 * and KaTeX's faces as woff2 alone (`katexWoff2Only`, `vite.config.ts`).
 */
import { expect, focusBlock, openPage, saveBlock, test, waitForBoot } from './helpers'

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  await focusBlock(page)
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Delete')
})

test('italic text is drawn with the italic face of Inter @editor', async ({ page }) => {
  await page.keyboard.type('an *italic* word')
  await saveBlock(page)
  await expect(page.locator('.block-static em').first()).toHaveText('italic')
  const loadedItalics = () =>
    page.evaluate(
      () =>
        [...document.fonts].filter(
          (f) =>
            f.family.includes('Inter Variable') && f.style === 'italic' && f.status === 'loaded',
        ).length,
    )
  await expect.poll(loadedItalics).toBeGreaterThan(0)
})

test('the maths stylesheet names only woff2 files @editor', async ({ page }) => {
  await page.keyboard.type('$a^2$')
  await saveBlock(page)
  await expect(page.locator('.katex').first()).toBeVisible()
  const faces = await page.evaluate(() =>
    [...document.styleSheets]
      .flatMap((sheet) => Array.from(sheet.cssRules))
      .filter((rule) => rule instanceof CSSFontFaceRule && rule.cssText.includes('KaTeX_'))
      .map((rule) => rule.cssText)
      .join('\n'),
  )
  const formats = Array.from(faces.matchAll(/format\("([^"]+)"\)/g), (m) => m[1])
  expect(formats).not.toHaveLength(0)
  expect([...new Set(formats)]).toEqual(['woff2'])
})
