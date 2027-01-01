// @ts-nocheck
// Throwaway: the last step of android-e2e-pick-while-composing.mjs, again and again, with what the page saw.
import { appendFileSync } from 'node:fs'
import { ACTIVITY, adb, dumpNodes, KEYBOARD, KEYCODE_ESCAPE, KEYCODE_MOVE_HOME, labelled, PKG, scrollTo, sleep, tap, waitFor } from '../android-device.mjs'
import { english } from '../android-ui-labels.mjs'
import { attach, begin, js, OUT, shot } from './lib.mjs'

const log = (s) => { console.log(s); appendFileSync(`${OUT}/report.txt`, `${s}\n`) }
const ADD = english('action.addBlock')
const ROWS = [{ k: 'qwertyuiop', i: 0 }, { k: 'asdfghjkl', i: 0.5 }, { k: 'zxcvbnm', i: 1.5 }]
let kb
async function press(keys, rest = 1500) {
  kb ??= await waitFor('no keyboard', (n) => n.filter((x) => x.id === `${KEYBOARD}:id/keyboard_view`)[1], KEYBOARD)
  for (const key of keys) {
    const row = ROWS.findIndex(({ k }) => k.includes(key))
    const w = (2 * (kb.x - kb.left)) / 10, h = (kb.bottom - kb.top) / 4
    tap({ x: Math.round(kb.left + (ROWS[row].k.indexOf(key) + ROWS[row].i + 0.5) * w), y: Math.round(kb.top + (row + 0.5) * h) })
  }
  await sleep(rest)
}
const RECORD = `
if(window.__rec)return 1;window.__rec=1;window.__ev=[];
const at=()=>{const s=getSelection();const n=s.anchorNode;const e=document.activeElement;return (e?.isContentEditable?'ED':e?.tagName)+' '+(n?(n.nodeType===3?JSON.stringify(n.data.slice(0,14)):n.nodeName)+'@'+s.anchorOffset+(s.isCollapsed?'':'..'+s.focusOffset)+' in '+(n.parentElement?.closest('[contenteditable=true]')?'editor':'page'):'none')};
for(const t of ['pointerdown','pointerup','click','keydown','keyup','focusin','focusout','beforeinput','input','compositionstart','compositionend','selectionchange'])document.addEventListener(t,e=>__ev.push([Math.round(performance.now()),t,(e.key??'')+(e.inputType??'')+(e.data?' '+e.data:''),at()].join(' ')),true);
const say=(w)=>__ev.push(Math.round(performance.now())+' '+w+' '+at());
const mc=new MessageChannel();mc.port1.onmessage=()=>say('TASK after the key');
window.addEventListener('keydown',e=>{if(e.key!=='Unidentified'){mc.port2.postMessage(0);setTimeout(()=>say('T0 after the key'));Promise.resolve().then(()=>say('MICRO after the key'))}},true);
const isPad=(n)=>n?.nodeType===3&&/^\u200B+$/.test(n.data);
const co=Selection.prototype.collapse;Selection.prototype.collapse=function(n,o){if(isPad(n)){say('PAD in, caret was');return co.call(this,n,o)}return co.call(this,n,o)};
const rm=CharacterData.prototype.remove;CharacterData.prototype.remove=function(){if(isPad(this))__ev.push(Math.round(performance.now())+' PAD out: '+(getSelection().anchorNode===this?getSelection().anchorOffset:at())+' of '+this.length+' text '+JSON.stringify(this.parentNode?.textContent.replace(/\u200B/g,'')));return rm.call(this)};
const c=HTMLElement.prototype.focus;HTMLElement.prototype.focus=function(...a){__ev.push(Math.round(performance.now())+' focus() '+this.tagName+' '+String(this.className).slice(0,20));return c.apply(this,a)};
return 1`
const DRAWN = `
if(window.__drawn)return 1;window.__drawn=1;window.__drawnCount=0;
const viewOf=(t)=>{const e=t?.closest?.('.ProseMirror')?.editor;return e?.view};
window.addEventListener('keyup',e=>{const v=viewOf(e.target);if(v&&e.key!=='Unidentified'){const b=v.state.selection.from;v.domObserver.flush();__ev.push(Math.round(performance.now())+' FLUSH at keyup '+e.key+' '+b+' > '+v.state.selection.from)}},true);
window.addEventListener('keydown',e=>{const view=viewOf(e.target);if(!view||e.keyCode!==229||view.composing)return;
view.domObserver.flush();const {empty,$from}=view.state.selection;if(!empty||!view.hasFocus())return;
const {node,offset}=view.domAtPos($from.pos,-1);if(!node.childNodes[offset-1])return;
const line=view.domAtPos($from.start()).node;const n=line.textContent.length+2*line.querySelectorAll('*').length;
const padding=document.createTextNode('\\u200B'.repeat(n));view.domObserver.stop();line.prepend(padding);getSelection()?.collapse(padding,0);window.__drawnCount++;
__ev.push(Math.round(performance.now())+' MYPAD in '+n);
const T=['keydown','beforeinput','compositionstart','compositionend'];
const clear=(ev)=>{clearTimeout(to);for(const t of T)window.removeEventListener(t,clear,true);__ev.push(Math.round(performance.now())+' MYPAD out '+(ev?.type??'timeout')+' caret '+(getSelection().anchorNode===padding?'in it':String(getSelection().anchorNode?.nodeName)));padding.remove();if(!view.isDestroyed&&view.hasFocus())view.focus()};
const to=setTimeout(clear);setTimeout(()=>0);queueMicrotask(()=>{for(const t of T)window.addEventListener(t,clear,true)});
},true);
return 1`
const TOP = 24 // the status bar: the page starts under it, one pixel to one
const until = async (what, body, ms = 12000) => { const end = Date.now() + ms; for (;;) { const v = await js(body).catch(() => null); if (v) return v; if (Date.now() > end) throw new Error(what); await sleep(200) } }
/** Taps what `find` (an expression) gives, once it stands still. */
async function tapOn(what, find) {
  const rect = () => until(what, `const e=${find};if(!e)return 0;const r=e.getBoundingClientRect();return [r.left+Math.min(r.width/2,140),r.top+r.height/2]`)
  await until(what, `const e=${find};if(!e)return 0;e.scrollIntoView({block:'center'});return 1`)
  await sleep(500)
  const [x, y] = await rect()
  const at = { x: Math.round(x), y: Math.round(y + TOP) }
  tap(at)
  return at
}
const OPEN = `document.activeElement?.isContentEditable&&document.activeElement.classList.contains('ProseMirror')`
/** A new line, open and empty. */
async function newLine() {
  for (let n = 0; ; n++) {
    await tapOn('no Add block', `[...document.querySelectorAll('button')].find(b=>(b.ariaLabel??b.innerText).trim()==='${ADD}')`)
    try { await until('no line opened', `return ${OPEN}&&!document.activeElement.innerText.trim()`, 5000); break } catch (e) { if (n > 2) throw e }
  }
  await sleep(1000)
  for (let n = 0; !kb && n < 12; n++) { kb = dumpNodes(KEYBOARD).filter((x) => x.id === `${KEYBOARD}:id/keyboard_view`)[1]; await sleep(500) }
  if (!kb) { shot('no-keyboard'); throw new Error('no keyboard') }
}
const close = async () => { adb(['shell', 'input', 'keyevent', KEYCODE_ESCAPE]); await sleep(1500) }
const shown = () => /mInputShown=true/.test(adb(['shell', 'dumpsys', 'input_method'], { allowFail: true }) ?? '')
/** Leaves a list with Enter in its empty last line. */
async function leave(mark) {
  await newLine()
  adb(['shell', 'input', 'text', `'${mark} x'`])
  await sleep(1500)
  const enter = () => { const w = (2 * (kb.x - kb.left)) / 10, h = (kb.bottom - kb.top) / 4; tap({ x: Math.round(2 * kb.x - kb.left - 0.6 * w), y: Math.round(kb.top + 3.5 * h) }) }
  enter()
  await sleep(1800)
  await press('ok')
  await sleep(1200)
  const line = () => js("const e=document.activeElement;return e?.isContentEditable?'['+(e.querySelector('.list-marker')?'bullet':'plain')+'] '+e.innerText.trim():'no editor'")
  const item = await line()
  enter()
  await sleep(1800)
  const before = item + ' -> ' + (await line())
  await js('__ev.length=0;__ev.push(Math.round(performance.now())+" start");return 1')
  enter()
  await sleep(1800)
  const after = await line(), up = shown()
  const ev = await js('return __ev.slice()')
  if (up) { await press('ok'); await sleep(1200) }
  const typed = up ? await line() : 'not typed'
  await close()
  return { before, after, up, typed, ev }
}
let escaped = 0
async function once(line, word) {
  await newLine()
  adb(['shell', 'input', 'text', `'${line}'`])
  await sleep(1500)
  await js('__ev.length=0;return 1')
  await close()
  if (await js(`return ${OPEN}`)) {
    if (!escaped++) for (const e of await js('return __ev.slice()')) log(`    ESCAPE ${e}`)
    await js('document.activeElement.blur();return 1')
    await sleep(1000)
  }
  await js('__ev.length=0;__ev.push(Math.round(performance.now())+" start");return 1')
  const at = await tapOn(`'${line}' was not shown`, `[...document.querySelectorAll('main .block-static')].find(e=>e.innerText.trim().toLowerCase()==='${word}')`)
  await sleep(1500)
  adb(['shell', 'input', 'keyevent', KEYCODE_MOVE_HOME])
  await sleep(1500)
  await press('by')
  const ev = await js('return __ev.slice()')
  const box = await js(`const e=document.activeElement.closest('[data-block-id]');const r=e?.getBoundingClientRect();return r?[r.left,r.top,r.right,r.bottom].map(Math.round).join():''`)
  await close()
  const text = await js(`return [...document.querySelectorAll('main [data-block-id]')].map(e=>e.innerText.trim().split('\\n').join('/')).filter(t=>t.toLowerCase().includes('${word}')).join(' || ')`)
  return { ok: text.toLowerCase().includes(`by${word}`), text, ev, node: `${at.x},${at.y}`, box }
}
adb(['wait-for-device'])
adb(['shell', 'settings', 'put', 'secure', 'show_ime_with_hard_keyboard', '1'])
adb(['shell', 'am', 'force-stop', PKG])
adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY])
await waitFor('no Add block', labelled(ADD))
await attach()
await js("localStorage.setItem('agaric-gesture-coachmark-seen','true');setTimeout(()=>location.reload(),100);return 1")
await sleep(5000)
await waitFor('no Add block', labelled(ADD))
await attach()
await js(RECORD)
begin('front')
const drawn = process.env.DRAWN === '1'
if (drawn) await js(DRAWN)
log(`drawn ${drawn}`)
adb(['shell', 'input', 'keyevent', KEYCODE_ESCAPE])
const A = 'abcdefghijklmnopqrstuvwxyz'

const L = { type: 'link', attrs: { href: 'https://example.org' } }, B = { type: 'bold' }, I = { type: 'italic' }
const t = (text, ...marks) => ({ type: 'text', text, marks })
const LINES = {
  end: [t('see ', L), t('im', L, B), t('portant', L)],
  more: [t('see ', L), t('im', L, B), t('portant', L), t(' more')],
  plain: [t('see ', B), t('im', B, I), t('portant', B)],
  half: [t('see im'), t('portant', B), t(' more')],
}
const ED = 'document.activeElement.editor'
const HTML = "return document.activeElement.querySelector('p').innerHTML.replace(/<span class=\"md-reveal[^]*?<\\/span>/g,'').replace(/ (class|target|rel|data-testid)=\"[^\"]*\"/g,'')"
const tally = {}
for (let i = 0; i < 56; i++) {
  const kind = Object.keys(LINES)[i % 4], back = i % 8 > 3, quick = i >= 24, rest = quick ? 250 : 1500
  try {
    await newLine()
    await js(`${ED}.commands.setContent({type:'doc',content:[{type:'paragraph',content:${JSON.stringify(LINES[kind])}}]},{emitUpdate:true});${ED}.commands.setTextSelection(14);${ED}.view.focus();return 1`)
    await sleep(1500)
    await js('__ev.length=0;return 1')
    await press('s', rest); await press('h', rest)
    if (back) { const h = (kb.bottom - kb.top) / 4, w = (2 * (kb.x - kb.left)) / 10; tap({ x: Math.round(2 * kb.x - kb.left - 0.6 * w), y: Math.round(kb.top + 2.5 * h) }); await sleep(rest); await press('k', rest) }
    if (quick) await sleep(1500)
    const text = await js(`return ${ED}.getText()`), html = await js(HTML), up = shown(), ev = await js('return __ev.slice()')
    const ok = text === `see importants${back ? 'k' : 'h'}${['more', 'half'].includes(kind) ? ' more' : ''}`
    const key = `${kind}${back ? ' with Backspace' : ''}${quick ? ', quick' : ''}`; tally[key] ??= [0, 0]; tally[key][ok ? 0 : 1]++
    log(`${ok ? 'ok ' : 'BAD'} ${i} ${key} keyboard=${up} '${text}' ${html}`)
    if (i < 8 || !ok) for (const e of ev) log(`    ${e}`)
    await js('document.activeElement.blur();return 1'); await sleep(1200)
  } catch (e) { log(`ERROR ${i} ${kind} ${String(e).slice(0, 200)}`); if (i < 3) shot(`error${i}`); await attach().catch(() => {}); await js(RECORD).catch(() => {}) }
}
for (const [k, [ok, bad]] of Object.entries(tally)) log(`TALLY ${k}: ${ok} right, ${bad} wrong`)
log('DONE')
