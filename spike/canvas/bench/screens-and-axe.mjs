// Screenshots (light, dark, zoomed out) of both engines and an axe-core scan
// of each. Usage: node bench/screens-and-axe.mjs <outDir> [baseUrl]
import { createRequire } from 'node:module'

import { chromium } from 'playwright'

const print = (...xs) => process.stdout.write(`${xs.join(' ')}\n`)

const require = createRequire(import.meta.url)
const axeSource = require('node:fs').readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8')
const [outDir, base = 'http://localhost:4317'] = process.argv.slice(2)
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' })

async function open(engine, theme, n = 300) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  })
  await page.goto(`${base}/?engine=${engine}&n=${n}&theme=${theme}`)
  await page.waitForFunction(() => window.__bench)
  await page.evaluate(() => window.__bench.ready)
  await page.waitForTimeout(400)
  return page
}

for (const engine of ['rf', 'custom']) {
  for (const theme of ['light', 'dark']) {
    const page = await open(engine, theme)
    await page.screenshot({ path: `${outDir}/${engine}-${theme}.png` })
    await page.close()
  }
  // Zoomed out: semantic zoom shows titles only.
  const page = await open(engine, 'light')
  await page.evaluate(() => window.__bench.view(0.3))
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${outDir}/${engine}-far.png` })
  await page.close()
}

const axe = {}
for (const engine of ['rf', 'custom']) {
  const page = await open(engine, 'light', 120)
  await page.addScriptTag({ content: axeSource })
  const r = await page.evaluate(async () => {
    const res = await window.axe.run(document, { resultTypes: ['violations'] })
    return res.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      nodes: v.nodes.length,
      help: v.help,
    }))
  })
  axe[engine] = r
  await page.close()
}
print(JSON.stringify(axe, null, 1))
await browser.close()
