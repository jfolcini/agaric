#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────
// ui-review.mjs — shoot every view, state and component of the app, in the
// windows and looks each can differ in, and report what changed against
// another ref (#7040).
//
//   node scripts/ui-review.mjs                      # shoot this checkout (against the last base)
//   node scripts/ui-review.mjs --base origin/main   # shoot both, report the change
//   node scripts/ui-review.mjs --report-only        # rebuild the report from the shots
//   node scripts/ui-review.mjs --base main -- --grep "phone light"
//   node scripts/ui-review.mjs --report-only --notes notes.json
//   node scripts/ui-review.mjs --pictures readme    # take the README's pictures again, or `appimagehub` or `stores` (`just pictures`)
//
// Each tree is built with the e2e mock (`VITE_E2E=1 vite build`), served by
// `vite preview` on a free port and toured by `e2e/ui-review/ui-review.tour.ts`
// — this checkout's tour for both, so a screen the base lacks shows as new.
// The base is built in a temporary `git worktree` that borrows this checkout's
// node_modules. Arguments after `--` go to `playwright test`; a run with any
// reshoots only the scenes they pick and keeps the other shots, the base's as
// long as it is the commit they were taken of. It exits 1 when a shot of this
// checkout, or a whole scene of the base, failed.
//
// Output, in `ui-review-out/` (gitignored; `--out` moves it):
//   shots/before|after/<window>-<look>/<scene>/<shot>.png   the raw shots
//   report/index.html   one row per shot, its windows and looks side by side,
//                       with a before, after and diff where it changed
//
// Under each changed pair the report says in one line what changed: the first
// pattern in the `--notes` JSON file (`{ "<set>/<scene>/<shot>": "<line>" }`,
// `*` matching within one path segment) that matches the shot, or else where
// on the screen the changed pixels are.
// ─────────────────────────────────────────────────────────────────────

import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { chromium } from '@playwright/test'

const ROOT = resolve(import.meta.dirname, '..')
const CONFIG = 'e2e/ui-review/playwright.config.ts'
/** Where the pictures of `e2e/ui-review/pictures.ts` are kept. */
const PICTURE_DIRS = {
  readme: 'docs/screenshots',
  appimagehub: 'packaging/appimagehub/screenshots',
  stores: 'ui-review-out/stores',
}
const CLOUD_CHROMIUM = '/opt/pw-browsers/chromium'

function parseArgs(argv) {
  const opts = {
    base: null,
    out: 'ui-review-out',
    notes: null,
    pictures: null,
    reportOnly: false,
    playwright: [],
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') {
      opts.playwright = argv.slice(i + 1)
      break
    }
    if (arg === '--base') opts.base = argv[++i]
    else if (arg === '--out') opts.out = argv[++i]
    else if (arg === '--notes') opts.notes = argv[++i]
    else if (arg === '--pictures') opts.pictures = argv[++i]
    else if (arg === '--report-only') opts.reportOnly = true
    else
      throw new Error(`ui-review: unknown argument ${arg} (arguments for Playwright go after --)`)
  }
  if (opts.base === undefined || opts.out === undefined || opts.notes === undefined) {
    throw new Error('ui-review: --base, --out and --notes each take a value')
  }
  if (opts.pictures !== null && !(opts.pictures in PICTURE_DIRS)) {
    throw new Error(`ui-review: --pictures takes ${Object.keys(PICTURE_DIRS).join(' or ')}`)
  }
  return opts
}

function run(cmd, args, options) {
  const result = spawnSync(cmd, args, { stdio: 'inherit', ...options })
  if (result.error) throw result.error
  return result.status ?? 1
}

function must(cmd, args, options) {
  const status = run(cmd, args, options)
  if (status !== 0) throw new Error(`ui-review: ${cmd} ${args.join(' ')} exited ${status}`)
}

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer()
    server.once('error', fail)
    server.listen(0, () => {
      const { port } = /** @type {import('node:net').AddressInfo} */ (server.address())
      server.close(() => done(port))
    })
  })
}

async function waitForServer(url, child) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`ui-review: vite preview exited ${child.exitCode}`)
    try {
      if ((await fetch(url)).ok) return
    } catch {
      // Not listening yet.
    }
    await new Promise((done) => setTimeout(done, 500))
  }
  throw new Error(`ui-review: nothing answered at ${url} within a minute`)
}

/** Build the app in `tree` into `dist`, with the e2e mock in the bundle. */
function build(tree, dist) {
  must('npx', ['vite', 'build', '--outDir', dist, '--emptyOutDir'], {
    cwd: tree,
    env: { ...process.env, VITE_E2E: '1' },
  })
}

/** The commit `ref` names. */
function refCommit(ref) {
  const { status, stdout } = spawnSync('git', ['rev-parse', '--verify', `${ref}^{commit}`], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  if (status !== 0) throw new Error(`ui-review: --base ${ref} names no commit`)
  return stdout.trim()
}

/** Check `ref` out into a temporary worktree, build it into `dist`, remove the worktree. */
function buildRef(ref, dist) {
  const tree = mkdtempSync(join(tmpdir(), 'agaric-ui-review-'))
  must('git', ['worktree', 'add', '--detach', tree, ref], { cwd: ROOT })
  try {
    symlinkSync(join(ROOT, 'node_modules'), join(tree, 'node_modules'))
    build(tree, dist)
  } finally {
    run('git', ['worktree', 'remove', '--force', tree], { cwd: ROOT })
  }
}

/** Serve `dist`, tour it into `shots`; returns Playwright's exit status. */
async function tour(dist, shots, playwrightArgs, env = {}) {
  // Arguments pick some scenes; each clears its own folder, and the rest stay.
  if (playwrightArgs.length === 0) rmSync(shots, { recursive: true, force: true })
  const port = await freePort()
  const server = spawn(
    'npx',
    ['vite', 'preview', '--outDir', dist, '--port', String(port), '--strictPort'],
    {
      cwd: ROOT,
      env: { ...process.env, VITE_E2E: '1' },
      stdio: ['ignore', 'ignore', 'inherit'],
      detached: true,
    },
  )
  try {
    const url = `http://localhost:${port}`
    await waitForServer(url, server)
    return run('npx', ['playwright', 'test', '-c', CONFIG, ...playwrightArgs], {
      cwd: ROOT,
      env: { ...process.env, UI_REVIEW_URL: url, UI_REVIEW_OUT: shots, ...env },
    })
  } finally {
    stop(server)
  }
}

/** Stop `child` and its group: npx's own child is the server. */
function stop(child) {
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ESRCH') throw err
  }
}

/** `<window>-<look>/<scene>/<shot>` → { png?, failed?, time } for one run's shots. */
function readShots(dir) {
  const shots = new Map()
  if (!existsSync(dir)) return shots
  for (const set of readdirSync(dir)) {
    if (set.startsWith('.')) continue
    for (const scene of readdirSync(join(dir, set))) {
      for (const file of readdirSync(join(dir, set, scene))) {
        const failed = file.endsWith('.failed.txt')
        if (!failed && (!file.endsWith('.png') || file.endsWith('.failed.png'))) continue
        const name = file.replace(/\.failed\.txt$|\.png$/, '')
        const key = `${set}/${scene}/${name}`
        const time = statSync(join(dir, set, scene, file)).mtimeMs
        const entry = shots.get(key) ?? { set, scene, name, time }
        if (failed) entry.failed = readFileSync(join(dir, set, scene, file), 'utf8').trim()
        else entry.png = join(dir, set, scene, file)
        shots.set(key, entry)
      }
    }
  }
  return shots
}

/**
 * Runs in the page: decode the two PNGs, count the pixels that differ, and
 * return WebP copies plus a diff (the after shot faded, changed pixels red). Two
 * shots of one build differ by a level or two; the app's surfaces sit as little
 * as 2 apart, so a higher bar would call a changed design token the same.
 * Shots of different sizes, such as a menu that gained a row, are compared
 * aligned top left, and what only one of them covers counts as changed.
 *
 * @param {{ before: string | null, after: string | null }} shots
 */
async function compareInPage({ before, after }) {
  /** @param {string | null} b64 */
  const decode = async (b64) => {
    if (!b64) return null
    const img = new Image()
    img.src = `data:image/png;base64,${b64}`
    await img.decode()
    return img
  }
  /** @param {HTMLImageElement} img @param {number} width @param {number} height */
  const draw = (img, width, height) => {
    const canvas = Object.assign(document.createElement('canvas'), { width, height })
    const ctx = /** @type {CanvasRenderingContext2D} */ (
      canvas.getContext('2d', { willReadFrequently: true })
    )
    ctx.drawImage(img, 0, 0)
    return { canvas, ctx }
  }
  /** @param {HTMLImageElement} img */
  const copy = (img) => webp(draw(img, img.naturalWidth, img.naturalHeight).canvas)
  /** @param {HTMLCanvasElement} canvas */
  const webp = (canvas) => canvas.toDataURL('image/webp', 0.82).split(',')[1]
  const imgA = await decode(before)
  const imgB = await decode(after)
  /**
   * @type {{
   *   ratio: number | null,
   *   before: string | null | undefined,
   *   after: string | null | undefined,
   *   diff: string | null | undefined,
   *   box: { top: number, bottom: number, left: number, right: number } | null,
   *   sizes: number[][] | null,
   * }}
   */
  const result = {
    ratio: null,
    before: imgA && copy(imgA),
    after: imgB && copy(imgB),
    diff: null,
    box: null,
    sizes: null,
  }
  if (!imgA || !imgB) return result
  if (imgA.naturalWidth !== imgB.naturalWidth || imgA.naturalHeight !== imgB.naturalHeight) {
    result.sizes = [
      [imgA.naturalWidth, imgA.naturalHeight],
      [imgB.naturalWidth, imgB.naturalHeight],
    ]
  }
  const width = Math.max(imgA.naturalWidth, imgB.naturalWidth)
  const height = Math.max(imgA.naturalHeight, imgB.naturalHeight)
  const a = draw(imgA, width, height)
  const b = draw(imgB, width, height)
  const pa = a.ctx.getImageData(0, 0, width, height).data
  const pb = b.ctx.getImageData(0, 0, width, height).data
  const out = b.ctx.createImageData(width, height)
  /** @param {Uint8ClampedArray} data @param {number} i */
  const at = (data, i) => data[i] ?? 0
  let changed = 0
  const box = { top: height, bottom: 0, left: width, right: 0 }
  for (let i = 0; i < pb.length; i += 4) {
    const delta = Math.max(
      Math.abs(at(pa, i) - at(pb, i)),
      Math.abs(at(pa, i + 1) - at(pb, i + 1)),
      Math.abs(at(pa, i + 2) - at(pb, i + 2)),
      Math.abs(at(pa, i + 3) - at(pb, i + 3)),
    )
    if (delta > 3) {
      changed++
      const x = (i / 4) % width
      const y = Math.floor(i / 4 / width)
      box.top = Math.min(box.top, y)
      box.bottom = Math.max(box.bottom, y + 1)
      box.left = Math.min(box.left, x)
      box.right = Math.max(box.right, x + 1)
      out.data.set([230, 30, 40, 255], i)
    } else {
      const grey = (at(pb, i) + at(pb, i + 1) + at(pb, i + 2)) / 3
      const faded = 255 - (255 - grey) * 0.25
      out.data.set([faded, faded, faded, 255], i)
    }
  }
  // The edges of text and of the logo differ by a few pixels between two runs of one build.
  if (changed < 20) changed = 0
  result.ratio = changed / (width * height)
  if (changed > 0) {
    b.ctx.putImageData(out, 0, 0)
    result.diff = webp(b.canvas)
    result.box = {
      top: box.top / height,
      bottom: box.bottom / height,
      left: box.left / width,
      right: box.right / width,
    }
  } else {
    result.before = null
  }
  return result
}

/** `--notes` as [matcher, line] pairs, in the file's order. */
function readNotes(file) {
  if (file === null) return []
  const notes = JSON.parse(readFileSync(resolve(ROOT, file), 'utf8'))
  return Object.entries(notes).map(([pattern, line]) => {
    const source = pattern
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('[^/]*')
    return [new RegExp(`^${source}$`), String(line)]
  })
}

/** Where on the screen a change is, for a pair nobody wrote a note for. */
function describeChange({ box, sizes }) {
  if (sizes) {
    const [[w0, h0], [w1, h1]] = sizes
    return `The shot's size changed: ${w0}×${h0} → ${w1}×${h1} px.`
  }
  if (!box) return null
  const pct = (f) => Math.round(f * 100)
  let across = 'in the middle'
  if (box.right - box.left > 0.8) across = 'across the width'
  else if (box.left >= 0.5) across = 'on the right'
  else if (box.right <= 0.5) across = 'on the left'
  return `Pixels changed ${pct(box.top)}–${pct(box.bottom)}% down the screen, ${across}.`
}

async function launchBrowser() {
  try {
    return await chromium.launch()
  } catch (err) {
    if (!existsSync(CLOUD_CHROMIUM)) throw err
    return chromium.launch({ executablePath: CLOUD_CHROMIUM })
  }
}

/** What a shot that did not fail is, against the base. */
function statusOf(before, after, ratio) {
  if (!before?.png) return 'new'
  if (!after?.png) return 'gone'
  return ratio > 0 ? 'changed' : 'same'
}

async function writeReport(out, hasBase, notes) {
  const before = hasBase ? readShots(join(out, 'shots', 'before')) : new Map()
  const after = readShots(join(out, 'shots', 'after'))
  const reportDir = join(out, 'report')
  rmSync(reportDir, { recursive: true, force: true })
  mkdirSync(join(reportDir, 'img'), { recursive: true })
  const browser = await launchBrowser()
  const page = await browser.newPage()
  const entries = []
  // By when each was shot, which is the tour's order within a set's scene.
  const time = (key) => (after.get(key) ?? before.get(key)).time
  const keys = [...new Set([...before.keys(), ...after.keys()])].toSorted(
    (x, y) => time(x) - time(y),
  )
  for (const key of keys) {
    const b = before.get(key)
    const a = after.get(key)
    const { set, scene, name } = a ?? b
    // A scene never shot here, by a filtered run, is not gone.
    if (!a && !existsSync(join(out, 'shots', 'after', set, scene))) continue
    const read = (shot) => (shot?.png ? readFileSync(shot.png).toString('base64') : null)
    const cmp = await page.evaluate(compareInPage, { before: read(b), after: read(a) })
    // A failure only the base has is its scene's: its shots are missing, not new here.
    const failed = a?.failed ?? (!a && b.failed ? `On the base: ${b.failed}` : null)
    const status = failed ? 'failed' : hasBase ? statusOf(b, a, cmp.ratio) : 'shot'
    const stem = `${set}--${scene}--${name}`
    const img = {}
    for (const kind of ['before', 'after', 'diff']) {
      if (!cmp[kind]) continue
      img[kind] = `img/${stem}.${kind}.webp`
      writeFileSync(join(reportDir, img[kind]), Buffer.from(cmp[kind], 'base64'))
    }
    entries.push({
      set,
      scene,
      name,
      status,
      ratio: cmp.ratio,
      img,
      failed,
      baseFailed: b?.failed ?? null,
      note:
        status === 'changed' || status === 'new'
          ? (notes.find(([re]) => re.test(key))?.[1] ?? null)
          : null,
      where: status === 'changed' ? describeChange(cmp) : null,
    })
  }
  await browser.close()
  const template = readFileSync(join(ROOT, 'e2e/ui-review/report.html'), 'utf8')
  const data = JSON.stringify({ hasBase, entries }).replace(/</g, '\\u003c')
  writeFileSync(
    join(reportDir, 'index.html'),
    template.replace('__UI_REVIEW_DATA__', () => data),
  )
  return entries
}

function readIfThere(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return null
    throw err
  }
}

/** A GIF of the frames of `demo.ts`, each named `demo-<nth>-<ms it stays>`. */
function makeDemo(frames, dir, gif) {
  const list = join(dir, 'demo.txt')
  const lines = frames
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map(({ name, png }) => `file '${resolve(png)}'\nduration ${Number(name.split('-')[2]) / 1000}`)
  // The list's last duration is only kept when a frame follows it.
  lines.push(lines.at(-1).split('\n')[0])
  writeFileSync(list, `ffconcat version 1.0\n${lines.join('\n')}\n`)
  const palette = '[0]split[a][b];[a]palettegen=stats_mode=full[p];[b][p]paletteuse=dither=none'
  const input = ['-loglevel', 'error', '-y', '-safe', '0', '-f', 'concat', '-i', list]
  must('ffmpeg', [...input, '-filter_complex', palette, '-fps_mode', 'passthrough', gif])
  console.log(`ui-review: ${gif} ${Math.round(statSync(gif).size / 1024)} KiB`)
}

/** Take one set of `pictures.ts`, and put it in its folder in 256 colours. */
async function takePictures(kind, out) {
  if (spawnSync('pngquant', ['--version']).error) {
    throw new Error('ui-review: --pictures needs pngquant (apt install pngquant)')
  }
  const dist = join(out, 'build', 'pictures')
  const shots = join(out, 'shots', 'pictures')
  build(ROOT, dist)
  const status = await tour(dist, shots, [], { UI_REVIEW_PICTURES: kind })
  const taken = [...readShots(shots).values()]
  const failed = taken.filter((shot) => shot.failed)
  if (status !== 0 || failed.length > 0 || taken.length === 0) {
    throw new Error(
      `ui-review: no picture replaced: ${failed.map((s) => `${s.name}: ${s.failed}`).join('\n')}`,
    )
  }
  const frames = taken.filter(({ name }) => name.startsWith('demo-'))
  mkdirSync(join(ROOT, PICTURE_DIRS[kind]), { recursive: true })
  if (frames.length > 0) makeDemo(frames, shots, join(ROOT, PICTURE_DIRS[kind], 'demo.gif'))
  for (const { name, png } of taken.filter((shot) => !frames.includes(shot))) {
    const picture = join(ROOT, PICTURE_DIRS[kind], `${name}.png`)
    must('pngquant', ['--force', '--strip', '--speed', '1', '--output', picture, '256', png])
    console.log(`ui-review: ${picture} ${Math.round(statSync(picture).size / 1024)} KiB`)
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const out = resolve(ROOT, opts.out)
  if (opts.pictures !== null) {
    await takePictures(opts.pictures, out)
    return
  }
  let status = 0
  if (!opts.reportOnly) {
    mkdirSync(out, { recursive: true })
    if (opts.base !== null) {
      const shots = join(out, 'shots', 'before')
      const stamp = join(out, 'shots', 'before-ref.txt')
      const commit = refCommit(opts.base)
      // A filtered run keeps this checkout's other shots, which need a base of the
      // same commit too: the one already shot, or else a whole new one.
      const kept = readIfThere(stamp) === commit
      const whole = !kept && existsSync(join(out, 'shots', 'after'))
      rmSync(stamp, { force: true })
      console.log(`ui-review: building ${String(opts.base)}`)
      buildRef(opts.base, join(out, 'build', 'before'))
      await tour(join(out, 'build', 'before'), shots, whole ? [] : opts.playwright)
      writeFileSync(stamp, commit)
    }
    console.log('ui-review: building this checkout')
    build(ROOT, join(out, 'build', 'after'))
    status = await tour(join(out, 'build', 'after'), join(out, 'shots', 'after'), opts.playwright)
  }
  // Without `--base`, the base shot last time, if any, stays the comparison.
  const hasBase = existsSync(join(out, 'shots', 'before'))
  const entries = await writeReport(out, hasBase, readNotes(opts.notes))
  const count = (s) => entries.filter((e) => e.status === s).length
  console.log(
    `ui-review: ${entries.length} shots — ${count('changed')} changed, ${count('new')} new, ` +
      `${count('gone')} gone, ${count('failed')} failed, ${count('same')} same`,
  )
  for (const e of entries.filter((x) => x.status === 'gone')) {
    console.log(`  gone: ${e.set}/${e.scene}/${e.name}`)
  }
  for (const e of entries.filter((x) => x.status === 'failed')) {
    console.log(`  failed: ${e.set}/${e.scene}/${e.name}: ${e.failed.split('\n')[0]}`)
  }
  console.log(`ui-review: report at ${join(out, 'report', 'index.html')}`)
  process.exitCode = status || (count('failed') > 0 ? 1 : 0)
}

await main()
