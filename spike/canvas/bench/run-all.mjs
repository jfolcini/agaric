// Runs the bench matrix in headed Chromium and in WebKitGTK, engines
// interleaved so drift hits both alike. Needs `vite preview` on :4317 and an
// X display (Xvfb :99 here).
// Usage: DISPLAY=:99 node bench/run-all.mjs <out.jsonl> [chromiumReps] [webkitReps]
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'

import { chromium } from 'playwright'

const print = (...xs) => process.stdout.write(`${xs.join(' ')}\n`)

const [out, cReps = '3', wReps = '2'] = process.argv.slice(2)
const base = 'http://localhost:4317'
// SIZES=1000,3000 CULL=1 VARIANT='&minimap=0' narrow the matrix for a follow-up run.
const SIZES = process.env.SIZES ? process.env.SIZES.split(',').map(Number) : [200, 1000, 3000]
const CULL = process.env.CULL ? process.env.CULL.split(',').map((c) => c === '1') : [true, false]
const VARIANT = process.env.VARIANT ?? ''
const ENGINES = ['rf', 'custom']
const url = (engine, n, cull) =>
  `${base}/?engine=${engine}&n=${n}&cull=${cull ? 1 : 0}&hud=0${VARIANT}`
const log = (fields) => {
  const row = VARIANT ? { variant: VARIANT, ...fields } : fields
  appendFileSync(out, `${JSON.stringify(row)}\n`)
  const s = (k) => (row[k] ? `${row[k].fps}fps/p95 ${row[k].p95}` : '-')
  print(
    `${row.browser} ${row.engine} n=${row.n} cull=${row.cull} rep=${row.rep} mount=${row.mountMs} pan=${s('pan')} zoom=${s('zoom')} drag40=${s('drag40')} ${row.error ?? ''}`,
  )
}

const browser = await chromium.launch({
  executablePath: '/opt/pw-browsers/chromium',
  headless: false,
})
for (let rep = 0; rep < Number(cReps); rep++) {
  for (const n of SIZES)
    for (const cull of CULL)
      for (const engine of rep % 2 ? ENGINES.toReversed() : ENGINES) {
        const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
        const page = await ctx.newPage()
        try {
          await page.goto(url(engine, n, cull))
          await page.waitForFunction(() => window.__bench, null, { timeout: 60000 })
          const r = await page.evaluate(() => window.__bench.suite(3000))
          log({ browser: 'chromium', engine, n, cull, rep, ...r })
        } catch (e) {
          log({ browser: 'chromium', engine, n, cull, rep, error: String(e).slice(0, 200) })
        }
        await ctx.close()
      }
}
await browser.close()

for (let rep = 0; rep < Number(wReps); rep++) {
  for (const n of SIZES)
    for (const cull of CULL)
      for (const engine of rep % 2 ? ENGINES.toReversed() : ENGINES) {
        let row
        try {
          const stdout = execFileSync(
            'python3.12',
            ['bench/run-webkitgtk.py', url(engine, n, cull)],
            {
              env: { ...process.env, WEBKIT_DISABLE_DMABUF_RENDERER: '1' },
              stdio: ['ignore', 'pipe', 'ignore'],
              timeout: 300000,
            },
          ).toString()
          const parsed = JSON.parse(stdout.trim().split('\n').at(-1))
          row = parsed.data
            ? { browser: 'webkitgtk', engine, n, cull, rep, ...parsed.data }
            : { browser: 'webkitgtk', engine, n, cull, rep, error: parsed.error }
        } catch (e) {
          row = { browser: 'webkitgtk', engine, n, cull, rep, error: String(e).slice(0, 200) }
        }
        log(row)
      }
}
