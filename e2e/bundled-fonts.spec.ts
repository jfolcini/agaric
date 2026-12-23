/**
 * The fonts the app ships: Inter's own italic rather than its upright slanted,
 * the other faces of *Note typeface*, and KaTeX's faces as woff2 alone (`katexWoff2Only`, `vite.config.ts`).
 */
import { expect, focusBlock, openPage, saveBlock, test, waitForBoot } from './helpers'

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  await focusBlock(page)
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Delete')
})

for (const [stored, family] of [
  ['inter', 'Inter Variable'],
  ['literata', 'Literata Variable'],
  ['hyperlegible', 'Atkinson Hyperlegible Next Variable'],
] as const) {
  test(`a note in ${family} is drawn with its own upright and italic files @editor @settings`, async ({
    page,
  }) => {
    await page.evaluate((face) => localStorage.setItem('agaric:note-font', face), stored)
    await page.reload()
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    await page.keyboard.press('Control+a')
    await page.keyboard.type('an *italic* word')
    await saveBlock(page)
    await expect
      .poll(() =>
        page.evaluate(
          (name) =>
            [
              ...new Set(
                [...document.fonts]
                  .filter((f) => f.family.replaceAll('"', '') === name && f.status === 'loaded')
                  .map((f) => f.style),
              ),
            ].toSorted(),
          family,
        ),
      )
      .toEqual(['italic', 'normal'])
  })
}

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
