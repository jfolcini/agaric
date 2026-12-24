/**
 * A code block's syntax colours sit on `bg-muted`. Happy-dom computes no colours, so
 * axe in a real browser is where every shipped theme is measured, light ones included.
 */

import type { Locator } from '@playwright/test'

import {
  expect,
  focusBlockById,
  navigateToView,
  runAxe,
  seedSearchBlocks,
  storeTheme,
  test,
  waitForBoot,
} from './helpers'

const THEMES = [
  'light',
  'dark',
  'spore-light',
  'spore-dark',
  'fly-agaric-light',
  'fly-agaric-dark',
  'foxfire-light',
  'foxfire-dark',
  'solarized-light',
  'solarized-dark',
  'dracula',
  'one-dark-pro',
] as const

// Between them these reach every token class `src/index.css` colours.
const BLOCKS = [
  '```js\n// a muted comment\nconst re = /ab+c/g\nfunction greet(n) { console.log("hi", 42, true, this) }\nclass A extends B {}\n```',
  '```python\n# a comment\n@dec\ndef f(self): return None\n```',
  '```css\na.b#c > p::after { color: red; }\n@media print {}\n```',
  '```html\n<div class="x" id="y">hi</div>\n```',
  '```markdown\n## Section\n> a quote\n- a bullet\n**bold** *emphasis*\n```',
  '```json\n{ "key": [1, true, null] }\n```',
  '```sql\nSELECT name FROM t WHERE id = 1 -- note\n```',
  '```diff\n+ added\n- removed\n```',
]

// One token per block above that proves the block is highlighted (comments are counted apart).
const HIGHLIGHTED = [
  '.hljs-regexp',
  '.hljs-title.function_',
  '.hljs-selector-pseudo',
  '.hljs-name',
  '.hljs-section',
  '.hljs-literal',
  '.hljs-addition',
  '.hljs-deletion',
]

for (const theme of THEMES) {
  test(`every syntax colour in a code block clears 4.5:1 in the ${theme} theme @editor`, async ({
    page,
  }) => {
    // axe reads colours, which a fade in progress makes wrong.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    // Tall, so every block is in view and rendered.
    await page.setViewportSize({ width: 1280, height: 3200 })
    await page.addInitScript(storeTheme, theme)
    await waitForBoot(page)
    await seedSearchBlocks(
      page,
      BLOCKS.map((content) => ({ content })),
    )
    await navigateToView(page, 'Pages')
    await page.getByText('Projects', { exact: true }).click()
    // Blocks highlight one after another; axe on a block still plain would pass vacuously.
    await expect(page.locator('.hljs-comment')).toHaveCount(3)
    for (const token of HIGHLIGHTED) await expect(page.locator(token).first()).toBeVisible()

    const result = await runAxe(page, 'body', { runOnly: ['color-contrast'] })

    // Only the code blocks are under test here.
    const inCode = (n: { html: string }) => n.html.includes('hljs')
    expect(result.violations.flatMap((v) => v.nodes.filter(inCode).map((n) => n.html))).toEqual([])
    expect(result.incomplete.flatMap((r) => r.nodes.filter(inCode).map((n) => n.html))).toEqual([])
    // A measured pass on the comment itself, not a skipped node.
    expect(result.passes.flatMap((r) => r.nodes).some((n) => n.html.includes('hljs-comment'))).toBe(
      true,
    )
  })
}

for (const theme of [
  'dark',
  'spore-dark',
  'fly-agaric-dark',
  'foxfire-dark',
  'solarized-dark',
  'dracula',
  'one-dark-pro',
]) {
  test(`this is painted as a keyword in the ${theme} theme @editor`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1200 })
    await page.addInitScript(storeTheme, theme)
    await waitForBoot(page)
    await seedSearchBlocks(page, [{ content: '```js\nconst a = this\n```' }])
    await navigateToView(page, 'Pages')
    await page.getByText('Projects', { exact: true }).click()
    const colorOf = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((el) => getComputedStyle(el).color)
    await expect(page.locator('.hljs-keyword').first()).toBeVisible()
    expect(await colorOf('.hljs-variable.language_')).toBe(await colorOf('.hljs-keyword'))
  })
}

/** The colour of each character of the code in `root`, spaces left out. */
const inkOf = (root: Locator) =>
  root.evaluate((el) => {
    const inks: string[] = []
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const text = walker.currentNode
      const color = getComputedStyle(text.parentElement ?? el).color
      for (const char of text.textContent ?? '')
        if (char.trim() !== '') inks.push(`${char} ${color}`)
    }
    return inks
  })

// The static block nests one span in another; the editor puts both classes on one span.
test('code keeps its colours when its block is edited @editor', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.addInitScript(storeTheme, 'dracula')
  await waitForBoot(page)
  const ids = await seedSearchBlocks(page, [
    { content: '```json\n{ "key": [1, true, null] }\n```' },
    { content: '```js\n/** @param {string} n */\nconst s = `a ${n + 42} ${f(1)}`\n```' },
    { content: '```css\na[data-x="1"] { color: red; }\n```' },
    { content: '```bash\necho "in $f"\n```' },
  ])
  await navigateToView(page, 'Pages')
  await page.getByText('Projects', { exact: true }).click()

  for (const id of ids) {
    const still = page.locator(`[data-testid="block-static"][data-block-id="${id}"] pre code`)
    await expect(still.locator('[class^="hljs-"]').first()).toBeVisible()
    const atRest = await inkOf(still)
    const edited = (await focusBlockById(page, id)).locator('pre code')
    await expect(edited.locator('[class^="hljs-"]').first()).toBeVisible()
    expect(await inkOf(edited)).toEqual(atRest)
  }
})
