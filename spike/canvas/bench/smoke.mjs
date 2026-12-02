// Usage: node bench/smoke.mjs <engine> <n> <outPng>
import { chromium } from 'playwright'

const print = (...xs) => process.stdout.write(`${xs.join(' ')}\n`)
const [engine = 'rf', n = '120', out = 'shot.png', extra = ''] = process.argv.slice(2)
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = []
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`)
})
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
await page.goto(`http://localhost:4317/?engine=${engine}&n=${n}${extra}`)
await page
  .waitForFunction(() => window.__bench, null, { timeout: 15000 })
  .catch(() => {
    print(errors.join('\n'))
    process.exit(1)
  })
const mount = await page.evaluate(() => window.__bench.ready)
await page.waitForTimeout(400)
await page.screenshot({ path: out })
print(JSON.stringify({ mount, info: await page.evaluate(() => window.__bench.info()) }))
print(errors.slice(0, 10).join('\n'))
await browser.close()
