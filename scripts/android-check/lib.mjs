// @ts-nocheck
// Throwaway: drives the debug build on an emulator for the maintainer's Android checks.
// Never merged; the branch only carries it to a runner.
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'

import { ACTIVITY, adb, PKG, pidOf, sleep } from '../android-device.mjs'

export { adb, PKG, sleep }
export const OUT = process.env['CHECK_OUT'] || 'check-out'
mkdirSync(OUT, { recursive: true })
const ADB = `${process.env['ANDROID_HOME']}/platform-tools/adb`

let ws
let seq = 0
const waiting = new Map()
let dpr = 1
let top = 0
let left = 0

const IN_PAGE = String.raw`
const vis=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth&&getComputedStyle(e).visibility!=='hidden'};
const nm=e=>(e.getAttribute('aria-label')||e.innerText||e.getAttribute('placeholder')||'').trim().replace(/\s+/g,' ');
const SEL='button,a,input,textarea,select,[role=button],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=tab],[role=switch],[role=checkbox],[role=treeitem],[role=link],summary';
const C=r=>({x:(r.left+r.right)/2,y:(r.top+r.bottom)/2,l:Math.round(r.left),t:Math.round(r.top),r:Math.round(r.right),b:Math.round(r.bottom)});
const onTop=e=>{const r=e.getBoundingClientRect();const x=Math.min(innerWidth-1,Math.max(0,(r.left+r.right)/2)),y=Math.min(innerHeight-1,Math.max(0,(r.top+r.bottom)/2));const h=document.elementFromPoint(x,y);return !!h&&(e.contains(h)||h.contains(e))};
const all=()=>[...document.querySelectorAll(SEL)].filter(vis).filter(onTop);
const B=(n,k=0)=>{const a=all().filter(e=>typeof n==='string'?nm(e)===n:n.test(nm(e)));const p=a.at(k);return p?C(p.getBoundingClientRect()):null};
const T=(t,k=0)=>{const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);const hits=[];while(w.nextNode()){const n=w.currentNode;const i=n.data.indexOf(t);if(i<0)continue;const g=document.createRange();g.setStart(n,i);g.setEnd(n,i+t.length);const r=g.getBoundingClientRect();if(!r.width||r.bottom<0||r.top>innerHeight)continue;const h=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);if(h&&(h.contains(n)||n.parentElement.contains(h)))hits.push(C(r))}return hits.at(k)??null};
const names=()=>all().map(nm).filter(Boolean).map(s=>s.slice(0,60));
const sheet=()=>[...document.querySelectorAll('[role=dialog],[role=alertdialog],[role=menu]')].filter(vis).map(e=>({role:e.getAttribute('role'),name:e.getAttribute('aria-label')||document.getElementById(e.getAttribute('aria-labelledby')||'')?.innerText||'',...C(e.getBoundingClientRect())}));
const lines=()=>[...document.querySelectorAll('main [data-block-id]')].filter(vis).map(e=>e.innerText.trim().split('\n')[0].slice(0,40));
const mainText=()=>document.querySelector('main')?.innerText.replace(/\n+/g,' / ').slice(0,500);
const inv=(c,a)=>window.__TAURI_INTERNALS__.invoke(c,a);
`

export function send(method, params) {
  const id = ++seq
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id)
      reject(new Error(`${method}: no answer in 25 s`))
    }, 25_000)
    waiting.set(id, (m) => {
      clearTimeout(timer)
      if (m.error) reject(new Error(JSON.stringify(m.error)))
      else resolve(m.result)
    })
    ws.send(JSON.stringify({ id, method, params }))
  })
}

/** Runs `body` in the page as an async function and returns its value. */
export async function js(body) {
  const r = await send('Runtime.evaluate', {
    expression: `(async()=>{${IN_PAGE}\n${body}\n})()`,
    awaitPromise: true,
    returnByValue: true,
  })
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
  }
  return r.result.value
}

/** In landscape the page starts beside the camera. */
function webviewTop() {
  adb(['shell', 'uiautomator', 'dump', '/sdcard/w.xml'], { allowFail: true })
  const xml = adb(['shell', 'cat', '/sdcard/w.xml'], { allowFail: true })
  const m = xml.match(/class="android\.webkit\.WebView"[^>]*bounds="\[(\d+),(\d+)\]/)
  if (m) left = Number(m[1])
  return m ? Number(m[2]) : top
}

export async function attach() {
  const pid = pidOf()
  adb(['forward', 'tcp:9222', `localabstract:webview_devtools_remote_${pid}`])
  let page
  for (let i = 0; i < 40 && !page; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9222/json/list')).json()
      page = list.find((p) => p.type === 'page' && p.webSocketDebuggerUrl)
    } catch {}
    if (!page) await sleep(500)
  }
  if (!page) throw new Error('no page to attach to')
  ws?.close()
  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve)
    ws.addEventListener('error', () => reject(new Error('devtools socket failed')))
  })
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data)
    waiting.get(m.id)?.(m)
    waiting.delete(m.id)
  })
  dpr = await js('return devicePixelRatio')
}

/** A fresh start of the app, ready to be driven. */
export async function restart(keepLanguage = false) {
  adb(['shell', 'am', 'force-stop', PKG])
  adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY])
  await sleep(1500)
  await attach()
  await until(
    'return !!document.querySelector("main")&&/(Open navigation menu|Toggle sidebar|Page actions|Seitenaktionen|Back to all settings)/.test(names().join())||!!B("Start writing")',
  )
  // A check that broke off in German leaves the next one in it.
  if (!keepLanguage && (await js('return document.documentElement.lang')) !== 'en') {
    await js("localStorage.setItem('agaric-language','en');location.reload()").catch(() => {})
    await sleep(6000)
    await attach()
  }
  await sleep(600)
  top = webviewTop()
}

export async function until(body, ms = 12_000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await js(body).catch(() => null)
    if (v) return v
    await sleep(200)
  }
  throw new Error(`never true: ${body}`)
}

const px = (p) => [Math.round(left + p.x * dpr), Math.round(top + p.y * dpr)].map(String)
const input = (...a) => adb(['shell', 'input', ...a.map(String)])
export const tap = async (p, wait = 700) => {
  input('tap', ...px(p))
  await sleep(wait)
}
export const doubleTap = async (p) => {
  const [x, y] = px(p)
  adb(['shell', `input tap ${x} ${y}; input tap ${x} ${y}`])
  await sleep(800)
}
export const hold = async (p, ms = 900, wait = 800) => {
  const [x, y] = px(p)
  input('swipe', x, y, x, y, ms)
  await sleep(wait)
}
export const swipe = async (a, b, ms = 250, wait = 800) => {
  input('swipe', ...px(a), ...px(b), ms)
  await sleep(wait)
}
/**
 * A finger that goes down, stays `rest` ms, moves along `points` and lifts.
 * @param {{ x: number, y: number }[]} points
 * @param {{ rest?: number, step?: number, during?: () => unknown }} [opts] `during` runs before it lifts
 */
export async function drag(points, { rest = 700, step = 60, during } = {}) {
  input('motionevent', 'DOWN', ...px(points[0]))
  await sleep(rest)
  for (const p of points.slice(1)) {
    input('motionevent', 'MOVE', ...px(p))
    await sleep(step)
  }
  if (during) await during()
  input('motionevent', 'UP', ...px(points.at(-1)))
  await sleep(900)
}
export const between = (a, b, n) =>
  Array.from({ length: n }, (_, i) => ({
    x: a.x + ((b.x - a.x) * (i + 1)) / n,
    y: a.y + ((b.y - a.y) * (i + 1)) / n,
  }))
export const type = async (text, wait = 600) => {
  adb(['shell', 'input', 'text', `'${text.replaceAll(' ', '%s')}'`])
  await sleep(wait)
}
export const key = async (code, wait = 700) => {
  input('keyevent', code)
  await sleep(wait)
}
export const back = (wait = 900) => key('KEYCODE_BACK', wait)
export const keyboard = () =>
  /mInputShown=true/.test(adb(['shell', 'dumpsys', 'input_method'], { allowFail: true }))
export const onTopApp = () =>
  adb(['shell', 'dumpsys', 'activity', 'activities'], { allowFail: true }).match(
    /ResumedActivity[:=].*?([\w.]+\/[\w.$]+)/,
  )?.[1]

export const button = async (name, k = 0) => {
  const n = typeof name === 'string' ? JSON.stringify(name) : String(name)
  // An entry whose middle is below the web view would send the tap to Android's own buttons.
  const found = await until(
    `const p=B(${n},${k});return p&&p.y>8&&p.y<innerHeight-28?p:null`,
    2500,
  ).catch(() => null)
  if (found) return found
  // Below the edge of a list or a sheet.
  await js(
    `const n=${n};const a=[...document.querySelectorAll(SEL)].filter(e=>typeof n==='string'?nm(e)===n:n.test(nm(e)));a.at(${k})?.scrollIntoView({block:'center'})`,
  )
  await sleep(500)
  return until(`return B(${n},${k})`, 4000)
}
export const press = async (name, wait = 800, k = 0) => tap(await button(name, k), wait)
export const text = (t, k = 0) => until(`return T(${JSON.stringify(t)},${k})`, 6000)

/** Records what the page hears from the finger until `heard` is called. */
export const listen = () =>
  js(
    'window.__heard=[];if(!window.__hearing){window.__hearing=1;for(const t of ["touchstart","touchend","touchcancel","pointercancel","contextmenu","dblclick","selectionchange","scroll"])document.addEventListener(t,e=>window.__heard.push(t+(e.pointerType===undefined?"":"("+e.pointerType+")")+"@"+Math.round(e.timeStamp)+" "+(e.target.closest?.("[contenteditable=true]")?"open":"closed")),{capture:true,passive:true})}',
  )
export const heard = () => js('return window.__heard')
export const animations = (on) => {
  for (const s of [
    'window_animation_scale',
    'transition_animation_scale',
    'animator_duration_scale',
  ])
    adb(['shell', 'settings', 'put', 'global', s, on ? '1' : '0'])
}

/** What any app shows, in the screen's own pixels. */
export function ui() {
  adb(['shell', 'rm', '-f', '/sdcard/w.xml'], { allowFail: true })
  adb(['shell', 'uiautomator', 'dump', '/sdcard/w.xml'], { allowFail: true })
  const xml = adb(['shell', 'cat', '/sdcard/w.xml'], { allowFail: true })
  return [...xml.matchAll(/<node\b[^>]*>/g)].flatMap(([tag]) => {
    const at = (n) => tag.match(new RegExp(`${n}="([^"]*)"`))?.[1] ?? ''
    const b = tag.match(/bounds="\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]"/)
    if (!b || +b[3] <= +b[1] || +b[4] <= +b[2]) return []
    return [
      {
        label: (at('text') || at('content-desc')).trim(),
        pkg: at('package'),
        id: at('resource-id'),
        x: Math.round((+b[1] + +b[3]) / 2),
        y: Math.round((+b[2] + +b[4]) / 2),
      },
    ]
  })
}
export const uiLabels = () => ui().flatMap((n) => (n.label ? [n.label] : []))
export async function uiFind(re, ms = 9000, ok = () => true) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const n = ui().find((m) => re.test(m.label) && ok(m))
    if (n) return n
    await sleep(400)
  }
  return null
}
export const raw = async (args, wait = 900) => {
  input(...args)
  await sleep(wait)
}
export const pinch = async (p, scaleFactor) => {
  await send('Input.synthesizePinchGesture', { ...p, scaleFactor, gestureSourceType: 'touch' })
  await sleep(700)
}
export const bringBack = async () => {
  adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY])
  await sleep(1500)
  await attachHere()
}

let current = ''
let shots = 0
/** Joins the app as it stands, without starting it anew. */
export async function attachHere() {
  await attach()
  top = webviewTop()
}
export const begin = (name) => {
  current = name
  shots = Date.now() % 100000
}
export const end = () => ws?.close()
export function shot(label) {
  // A screenshot taken at once can still show the screen before.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 450)
  const file = `${current}-${++shots}-${label}.png`
  writeFileSync(
    `${OUT}/${file}`,
    execFileSync(ADB, ['exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024 }),
  )
  return file
}
export function note(what, value) {
  const line = `${current} | ${what} | ${typeof value === 'string' ? value : JSON.stringify(value)}`
  console.log(line)
  appendFileSync(`${OUT}/report.txt`, `${line}\n`)
}

/** The tip after the first writing covers the page. */
export const closeTip = async () => {
  if (await js('return !!B("Got it")')) await press('Got it', 900)
}
/** The bottom bar holds the main views; the rest are in the drawer. */
export async function goTo(view) {
  // Trash's name holds its count.
  const n = `/^${view}(,|$)/`
  if (!(await js(`return !!B(${n})`))) {
    for (let i = 0; i < 4; i++) {
      await closeTip()
      // The bottom bar is away while a line is open.
      if (await js('return !!B("Journal")||!!B("Open navigation menu")')) break
      adb(['shell', 'input', 'keyevent', 'KEYCODE_BACK'])
      await sleep(900)
    }
    if (!(await js(`return !!B(${n})`))) {
      if (!(await js('return !!B("Open navigation menu")'))) await press('Journal', 1200)
      await press('Open navigation menu')
    }
  }
  await tap(await until(`return B(${n})`, 6000), 1000)
}
export async function openPage(title) {
  await goTo('Pages')
  await until(
    `const e=[...document.querySelectorAll('main *')].find(e=>e.childElementCount===0&&e.textContent.trim()===${JSON.stringify(title)});if(!e)return null;e.scrollIntoView({block:'center'});return 1`,
  )
  await sleep(300)
  await tap(await text(title), 1200)
  await until(`return document.querySelector('main')?.innerText.includes(${JSON.stringify(title)})`)
}

export async function run(checks) {
  const only = (process.env['CHECK_ONLY'] || '').split(',').filter(Boolean)
  for (const [name, fn] of Object.entries(checks)) {
    if (only.length > 0 && name !== 'seed' && !only.includes(name)) continue
    current = name
    shots = 0
    try {
      await restart()
      await fn()
    } catch (e) {
      note('ERROR', String(e))
      try {
        note('names', await js('return names()'))
        shot('error')
      } catch {}
    }
  }
  ws?.close()
}
