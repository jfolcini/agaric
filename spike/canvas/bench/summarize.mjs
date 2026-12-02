// Median and min–max (the noise band) per browser × size × culling × engine.
// Usage: node bench/summarize.mjs results.jsonl
import { readFileSync } from 'node:fs'

const print = (...xs) => process.stdout.write(`${xs.join(' ')}\n`)

const rows = readFileSync(process.argv[2], 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l))
const VARIANTS = [...new Set(rows.map((r) => r.variant ?? ''))]
const SCEN = ['pan', 'zoom', 'overviewPan', 'drag1', 'drag40']
const med = (xs) => {
  const s = xs.toSorted((a, b) => a - b)
  const m = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
  return Math.round(m * 10) / 10
}
const band = (xs) => (xs.length > 1 ? `${Math.min(...xs)}–${Math.max(...xs)}` : `${xs[0]}`)

const groups = new Map()
for (const r of rows) {
  const key = `${r.browser}|${r.n}|${r.cull}|${r.engine}${r.variant ?? ''}`
  if (!groups.has(key)) groups.set(key, [])
  groups.get(key).push(r)
}

const errors = rows.filter((r) => r.error)
if (errors.length > 0)
  console.warn(
    'errors:',
    errors.map((r) => `${r.browser} ${r.engine} n=${r.n} cull=${r.cull}: ${r.error}`),
  )

for (const browser of ['chromium', 'webkitgtk']) {
  print(`\n## ${browser}: median fps (min–max over reps), p95 frame ms, mount ms\n`)
  print(
    `| cards | cull | engine | mount ms | ${SCEN.map((s) => `${s} fps`).join(' | ')} | ${SCEN.map((s) => `${s} p95`).join(' | ')} | DOM nodes | heap MB |`,
  )
  print(`|${' --- |'.repeat(4 + SCEN.length * 2 + 2)}`)
  for (const n of [200, 1000, 3000])
    for (const cull of [true, false])
      for (const engine of ['rf', 'custom'])
        for (const variant of VARIANTS) {
          const rs = (groups.get(`${browser}|${n}|${cull}|${engine}${variant}`) ?? []).filter(
            (r) => !r.error,
          )
          if (rs.length === 0) continue
          const fps = SCEN.map((s) => {
            const xs = rs.map((r) => r[s].fps)
            return `${med(xs)} (${band(xs)})`
          })
          const p95 = SCEN.map((s) => `${med(rs.map((r) => r[s].p95))}`)
          const mount = rs.map((r) => r.mountMs)
          const heap = rs.map((r) => r.before.heapMb).filter((x) => x != null)
          print(
            `| ${n} | ${cull ? 'on' : 'off'} | ${engine === 'rf' ? 'React Flow' : 'custom'}${variant ? ` ${variant.replace(/^&/, '')}` : ''} | ${med(mount)} (${band(mount)}) | ${fps.join(' | ')} | ${p95.join(' | ')} | ${med(rs.map((r) => r.before.domNodes))} | ${heap.length > 0 ? med(heap) : '–'} |`,
          )
        }
}
