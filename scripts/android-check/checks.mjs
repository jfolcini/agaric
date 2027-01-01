// @ts-nocheck

import {
  adb,
  animations,
  attachHere,
  back,
  between,
  bringBack,
  button,
  closeTip,
  doubleTap,
  drag,
  end,
  goTo,
  heard,
  hold,
  js,
  key,
  keyboard,
  listen,
  note,
  onTopApp,
  openPage,
  pinch,
  PKG,
  press,
  raw,
  restart,
  run,
  shot,
  sleep,
  swipe,
  tap,
  text,
  type,
  ui,
  uiFind,
  uiLabels,
  until,
} from './lib.mjs'

const FIND = /^Find in page/
const pageMenu = () => press('Page actions')
const order = () => js('return lines()')

async function seed() {
  await restart()
  if (await js('return !!B("Start writing")')) await press('Start writing', 1500)
  shot('first-start')
  const out = await js(String.raw`
const sp=(await inv('list_spaces'))[0].id
const mk=async(t)=>inv('create_page_in_space',{parentId:null,content:t,spaceId:sp})
const bl=async(p,c,i)=>{const r=await inv('create_block',{blockType:'content',content:c,parentId:p,index:i,scope:{kind:'active',space_id:sp},blockId:null});return (r.value??r).id??(r.block??r).id}
const task=async(p,c,i,d)=>{const b=await bl(p,c,i);await inv('set_todo_state',{blockId:b,state:'TODO',skipOccurrence:null});if(d)await inv('set_due_date',{blockId:b,date:d});return b}
const d=new Date().toLocaleDateString('sv')
const g=await mk('Shopping'); const gr=await bl(g,'Groceries',0); await bl(gr,'**Milk** and cream',0); const bread=await bl(gr,'Bread and butter',1); await bl(g,'A line after the list',1)
const o=await mk('Other page'); await bl(o,'First line here',0); await bl(o,'Second line here',1); await bl(o,'Third line here',2)
const l=await mk('Long page'); for(let i=0;i<70;i++) await bl(l,'Line '+(i+1)+' of the long page, with a few words so that it wraps on a phone',i)
const tl=await mk('Tall block'); await bl(tl,'A short one before',0); await bl(tl,Array.from({length:26},(_,i)=>'Sentence number '+(i+1)+' of a block that fills most of the screen.').join(' '),1); await bl(tl,'A short one after',2)
const w=await mk('Wide table'); await bl(w,'| '+Array.from({length:4},(_,i)=>'Column number '+(i+1)).join(' | ')+' |\n|'+' --- |'.repeat(4)+'\n| '+Array.from({length:4},(_,i)=>'a longer cell '+(i+1)).join(' | ')+' |',0); await bl(w,'Text below the table',1)
const lk=await mk('Links'); await bl(lk,'See the block (('+bread+')) for more',0); await bl(lk,'And the page [['+o+']] too',1); await bl(lk,'Write here',2)
await mk('Empty page'); const gone=await mk('To be deleted'); await bl(gone,'Its only line',0)
const t=await mk('Tasks'); const todo=['Water the plants','Call the bank','Send the letter']; for(let i=0;i<3;i++) await task(t,todo[i],i,d); await task(t,'https://example.org/a/very/long/address/that/goes/on/and/on/for/much/longer/than/one/row/of/a/phone?with=parameters',3,d); await task(t,'No date yet',4)
const c=await mk('Code'); await bl(c,'~~~js\nconst mushrooms = 3\nconsole.log(mushrooms)\n~~~'.replaceAll('~','\u0060'),0)
const pic=await mk('Pictures'); const pb=await bl(pic,'Two pictures',0); for(const [n,col] of [['red','#a33'],['blue','#36a']]){const k=document.createElement('canvas');k.width=640;k.height=420;const x=k.getContext('2d');x.fillStyle=col;x.fillRect(0,0,640,420);x.fillStyle='#fff';x.font='80px sans-serif';x.fillText(n,220,230);await inv('add_attachment_with_bytes',{blockId:pb,filename:n+'.png',mimeType:'image/png',bytes:k.toDataURL('image/png').split(',')[1]})}
const tr=await mk('Trash source'); for(let i=0;i<4;i++){const b=await bl(tr,'Thrown away '+(i+1),i);await inv('delete_block',{blockId:b})}
const cv=await mk('Cards'); await inv('set_property',{blockId:cv,key:'canvas',value:{value_text:'true'}}); for(let i=0;i<6;i++){const b=await bl(cv,'Card number '+(i+1),i);await inv('set_property',{blockId:b,key:'canvas_rect',value:{value_text:JSON.stringify([i*420,(i%2)*220,240,120])}})}
const hd=await mk('Headings'); const h1=await bl(hd,'## A heading with lines',0); await bl(h1,'First under it',0); await bl(h1,'Second under it',1); await bl(hd,'After the heading',1)
await inv('create_block',{blockType:'tag',content:'garden',parentId:null,index:null,scope:{kind:'active',space_id:sp},blockId:null})
return {sp,pages:14}`)
  await js("localStorage.setItem('agaric-gesture-coachmark-seen','true')")
  // Chromium writes it down once a minute at first; the next check ends the app at once.
  await sleep(65_000)
  note('seeded', out)
}

const checks = {
  seed,
  async start() {
    shot('journal')
    note('bottom bar and header', await js('return names()'))
    note('sizes', await js('return {w:innerWidth,h:innerHeight,dpr:devicePixelRatio}'))
    await press('Open navigation menu')
    shot('drawer')
    note('drawer', await js('return names()'))
  },
  async 'hold-word'() {
    await openPage('Shopping')
    await tap(await text('butter'), 1500)
    note('open block', await js('return document.querySelector(".ProseMirror-focused")?.innerText'))
    await listen()
    await hold(await text('butter'), 900)
    note('hold in the open block', {
      selected: await js('return getSelection().toString()'),
      sheets: await js('return sheet()'),
      heard: await heard(),
    })
    shot('held')
  },
  async 'hold-tall-block'() {
    await openPage('Tall block')
    const before = await order()
    for (const how of ['motion', 'swipe']) {
      const p = await text('Sentence number 9')
      note('place', p)
      await listen()
      if (how === 'motion') await drag([p], { rest: 1300, during: () => void shot('lifted') })
      else await hold(p, 1300)
      note(how, { sheets: await js('return sheet()'), heard: await heard() })
      shot(how)
      if ((await js('return sheet().length')) > 0) await back()
    }
    const p = await text('Sentence number 9')
    await drag([p, ...between(p, { x: p.x, y: 130 }, 12)], {
      rest: 1000,
      step: 60,
      during: () => void shot('dragged-up'),
    })
    note('before', before)
    note('after dragging it up', await order())
    shot('dropped')
  },
  async 'swipe-table'() {
    await openPage('Wide table')
    shot('table')
    const p = await text('a longer cell 1')
    const state =
      'const m=document.querySelector(".markdown-table");return {left:m.scrollLeft,max:m.scrollWidth-m.clientWidth,blocks:lines()}'
    note('before', await js(state))
    await drag([{ x: 330, y: p.y }, ...between({ x: 330, y: p.y }, { x: 90, y: p.y }, 8)], {
      rest: 30,
      step: 20,
      during: () => {
        shot('mid-swipe')
      },
    })
    note('after left', await js(state))
    shot('after-left')
    await swipe({ x: 90, y: p.y }, { x: 330, y: p.y }, 250)
    note('after right', await js(state))
    note('row buttons', await js('return names()'))
  },
  async 'hold-block-link'() {
    await openPage('Links')
    await hold(await text('Bread and butter'), 900, 1500)
    shot('after-hold')
    note('sheets', await js('return sheet()'))
  },
  async 'pull-sheet'() {
    await openPage('Shopping')
    await hold(await text('A line after'), 900, 1000)
    let s = await js('return sheet()')
    if (s.length === 0) {
      note('no menu from holding the text; lift near the end of the row', '')
      await hold({ x: 340, y: (await text('A line after')).y }, 900, 1000)
      s = await js('return sheet()')
    }
    shot('menu')
    note('menu', s)
    note('menu items', await js('return names()'))
    const r = s.at(-1)
    const from = { x: r.x, y: r.t + 14 }
    const h = r.b - r.t
    await drag([from, ...between(from, { x: r.x, y: from.y + h * 0.2 }, 8)], {
      rest: 60,
      step: 90,
      during: async () => {
        shot('pulled-a-little')
        note('while pulled a fifth', await js('return sheet()'))
      },
    })
    note('let go after a fifth', await js('return sheet()'))
    await drag([from, ...between(from, { x: r.x, y: from.y + h * 0.6 }, 10)], {
      rest: 60,
      step: 90,
      during: () => {
        shot('pulled-far')
      },
    })
    note('let go after more than half', await js('return sheet()'))
    shot('after')
  },
  async 'empty-page-menu'() {
    await goTo('Pages')
    await tap(await text('Empty page'), 350)
    await press('Page actions', 1500)
    shot('menu')
    note('sheets', await js('return sheet()'))
    note('keyboard', keyboard())
  },
  async 'page-menu-back'() {
    await openPage('Other page')
    await pageMenu()
    await press(/^Export/, 900)
    shot('second-list')
    note('second list', await js('return {s:sheet(),n:names()}'))
    await back()
    note('after Back', await js('return {sheets:sheet(),names:names()}'))
    shot('after-back')
    await back()
    note('after second Back', await js('return {sheets:sheet(),text:mainText()}'))
  },
  async 'undo-deleted-page'() {
    await openPage('To be deleted')
    await pageMenu()
    await press('Move to Trash', 900)
    shot('confirm')
    note('names', await js('return names()'))
    const again = await js('return B("Move to Trash")')
    if (again) await tap(again, 900)
    shot('message')
    note('after deleting', await js('return names()'))
    await press('Undo', 1500)
    shot('after-undo')
    await goTo('Pages')
    note('back in Pages', await js('return !!T("To be deleted")'))
  },
  async agenda() {
    await goTo('Agenda')
    await sleep(800)
    shot('agenda')
    note('names', await js('return names()'))
    note(
      'address',
      await js(
        'return {box:T("https://example.org"),wide:document.documentElement.scrollWidth,inner:innerWidth}',
      ),
    )
    await hold(await text('Call the bank'), 900, 1000)
    shot('held-task')
    note('sheet', await js('return {s:sheet(),n:names()}'))
  },
  async 'markdown-back'() {
    await openPage('Long page')
    for (let i = 0; i < 4; i++) await swipe({ x: 200, y: 600 }, { x: 200, y: 200 }, 300, 500)
    await sleep(1200)
    note('top line before', (await order())[0])
    shot('before')
    await pageMenu()
    await press('Edit as Markdown', 1500)
    shot('markdown')
    await back(1200)
    note('after the first Back', { keyboard: keyboard(), names: await js('return names()') })
    await back(1800)
    note('after the second Back', {
      lines: (await order()).slice(0, 3),
      s: await js('return sheet()'),
    })
    shot('after')
  },
  async 'find-then-tap-low'() {
    await openPage('Long page')
    await pageMenu()
    await press(FIND, 1000)
    await type('Line')
    await sleep(800)
    shot('find')
    note('keyboard while finding', keyboard())
    await swipe({ x: 200, y: 330 }, { x: 200, y: 120 }, 300, 900)
    shot('scrolled')
    note(
      'field focused after scroll',
      await js('return document.activeElement.tagName+" "+nm(document.activeElement)'),
    )
    const low = await js(
      'const a=[...document.querySelectorAll("main [data-block-id]")].filter(vis).map(e=>e.getBoundingClientRect()).filter(r=>r.bottom<innerHeight-90);return C(a.at(-1))',
    )
    await tap({ x: 150, y: low.t + 12 }, 1800)
    shot('tapped-low')
    note(
      'after the tap',
      await js(
        'return {s:sheet(),find:!!B("Previous match"),editor:(()=>{const e=document.querySelector(".ProseMirror-focused");return e&&C(e.getBoundingClientRect())})(),h:innerHeight,vh:visualViewport.height,n:names()}',
      ),
    )
    note('keyboard', keyboard())
  },
  async 'search-sheet'() {
    await press('Search', 1200)
    await type('line')
    await sleep(1500)
    shot('results')
    note('keyboard before scrolling', keyboard())
    await swipe({ x: 200, y: 420 }, { x: 200, y: 180 }, 300, 1200)
    shot('scrolled')
    note('keyboard after scrolling', keyboard())
    const row = await js('return T("Long page",-1)??T("Other page",-1)')
    if (row) {
      await hold(row, 900, 1000)
      shot('held-row')
      note('sheets', await js('return {s:sheet(),n:names()}'))
    }
  },
  async 'pages-select'() {
    await goTo('Pages')
    await hold(await text('Shopping'), 900, 1200)
    shot('held')
    note('held', await js('return {s:sheet(),n:names()}'))
    const select = await js('return B(/^Select/)')
    if (select) await tap(select, 1400)
    shot('selecting')
    await tap(await text('Other page'), 700)
    await tap(await text('Links'), 700)
    shot('three')
    note('names', await js('return names()'))
    await back()
    note('after Back', await js('return names()'))
    shot('after-back')
  },
  async trash() {
    await goTo('Trash')
    await sleep(800)
    shot('trash')
    note('names', await js('return names()'))
    const boxes = await js(
      'return [...document.querySelectorAll("main [role=checkbox],main input[type=checkbox]")].filter(vis).map(e=>C(e.getBoundingClientRect()))',
    )
    note('boxes', boxes.length)
    if (boxes.length > 2) {
      await tap(boxes.at(-1))
      await tap(boxes.at(-2))
      shot('ticked')
      await back()
      shot('after-back')
      note(
        'after Back',
        await js(
          'return {t:mainText().slice(0,120),on:document.querySelectorAll("main [aria-checked=true],main input:checked").length}',
        ),
      )
    }
  },
  async 'date-chip'() {
    await openPage('Tasks')
    shot('tasks')
    note('names', await js('return names()'))
    await press(/(Due|due).*(Dec|today|Today|31)/, 1300)
    shot('date-sheet')
    note('sheets', await js('return {s:sheet(),f:document.activeElement.tagName}'))
    note('keyboard', keyboard())
  },
  async 'date-from-menu'() {
    await openPage('Tasks')
    await hold({ x: 330, y: (await text('No date yet')).y }, 900, 1000)
    note('menu', await js('return {s:sheet(),n:names()}'))
    shot('menu')
    await press(/^Due date/, 900)
    shot('due')
    await press(/Pick a date/, 1300)
    shot('month')
    note('sheets', await js('return sheet()'))
    note('keyboard', keyboard())
  },
  async 'capture-twice'() {
    await doubleTap(await button('Quick capture'))
    await sleep(1200)
    shot('capture')
    note('keyboard after two taps', keyboard())
    note('sheets', await js('return sheet()'))
    await back(900)
    if ((await js('return sheet().length')) > 0) await back(900)
    shot('closed')
    await press('Search', 1500)
    note('keyboard after Search', keyboard())
    shot('search')
  },
  async 'swipe-days'() {
    await goTo('Journal')
    await sleep(1000)
    shot('before')
    const title =
      'return (document.querySelector("header")?.innerText||"").replace(/\\s+/g," ").slice(0,40)+"|"+mainText()?.slice(0,60)'
    note('before', await js(title))
    for (const [from, to] of [
      [80, 360],
      [80, 360],
      [360, 80],
    ]) {
      await swipe({ x: from, y: 600 }, { x: to, y: 600 }, 180, 1200)
      note(`swiped ${from} to ${to}`, await js(title))
    }
    shot('after')
  },
  async 'swipe-row'() {
    await openPage('Other page')
    const p = await text('Second line')
    await drag([{ x: 330, y: p.y }, ...between({ x: 330, y: p.y }, { x: 150, y: p.y }, 9)], {
      rest: 30,
      step: 25,
    })
    shot('half')
    note('after half', await js('return {n:names(),l:lines()}'))
    await tap({ x: 200, y: 600 }, 700)
    const q = await text('Third line')
    await drag([{ x: 380, y: q.y }, ...between({ x: 380, y: q.y }, { x: 25, y: q.y }, 9)], {
      rest: 30,
      step: 25,
    })
    shot('full')
    note('after full', await js('return {n:names(),l:lines()}'))
  },
  async 'drag-to-the-edge'() {
    await openPage('Long page')
    const p = await text('Line 3 of')
    const bar = await button('Quick capture')
    const steps = []
    await drag([p, ...between(p, { x: p.x, y: bar.t - 25 }, 14)], {
      rest: 1100,
      step: 40,
      during: async () => {
        for (let i = 0; i < 8; i++) {
          steps.push((await order())[0])
          await sleep(400)
        }
        shot('at-the-edge')
      },
    })
    note('top line while held at the edge', steps)
    shot('dropped')
    note('sheets', await js('return sheet()'))
  },
  async 'back-to-a-page-written-on'() {
    await openPage('Links')
    await tap(await text('Write here'), 1500)
    note('keyboard while writing', keyboard())
    await type('word')
    shot('writing')
    await tap(await text('Other page'), 1500)
    note('page', await js('return mainText().slice(0,80)'))
    if (keyboard()) note('keyboard after opening the link', true)
    await back(1500)
    shot('back')
    note('after Back', await js('return mainText().slice(0,160)'))
    note('keyboard after Back', keyboard())
  },
  async 'filters-and-spaces-back'() {
    await goTo('Pages')
    await press(/^Filters/, 1000)
    shot('filters')
    note('filters', await js('return names()'))
    await press(/Add filter/, 1100)
    note('add filter', await js('return {s:sheet(),n:names()}'))
    shot('add-filter')
    await press(/^(Tag|Tags|Has tag|Property)/, 1100)
    shot('one-filter')
    for (const nth of ['first', 'second', 'third']) {
      await back()
      note(`after the ${nth} Back`, {
        keyboard: keyboard(),
        page: await js('return {s:sheet(),n:names().slice(0,14)}'),
      })
      shot(`${nth}-back`)
    }
    await restart()
    await press('Open navigation menu')
    await press(/^Switch space/, 1200)
    shot('spaces')
    note('spaces', await js('return {s:sheet(),n:names()}'))
    await back()
    shot('spaces-back')
    note('after Back from the spaces', await js('return {s:sheet(),n:names()}'))
  },
  async 'code-and-share'() {
    await openPage('Code')
    note('names', await js('return names()'))
    await tap(await text('console'), 1200)
    shot('code')
    const copy = await js('return B(/Copy code/)')
    if (copy) {
      await tap(copy, 900)
      note('keyboard after Copy code', keyboard())
    }
    await openPage('Other page')
    await pageMenu()
    note('menu', await js('return names()'))
    const share = await js('return B(/^Share/)')
    if (share) {
      await tap(share, 2000)
      shot('share')
      note('on top', onTopApp())
      await back()
    }
  },
  async pictures() {
    await openPage('Pictures')
    await sleep(1000)
    shot('page')
    note('names', await js('return names()'))
    const p = await js(
      'const i=[...document.querySelectorAll("main img")].filter(vis);return i.length?C(i[0].getBoundingClientRect()):null',
    )
    await tap(p, 1500)
    shot('open')
    const big =
      'const i=[...document.querySelectorAll("[role=dialog] img")].filter(vis).map(e=>({alt:e.alt,...C(e.getBoundingClientRect())}));return i'
    note('opened', await js(big))
    await doubleTap({ x: 200, y: 420 })
    note('double tap', await js(big))
    shot('zoomed')
    await doubleTap({ x: 200, y: 420 })
    note('second double tap', await js(big))
    await swipe({ x: 330, y: 420 }, { x: 60, y: 420 }, 150, 1200)
    note('swiped', await js(big))
    shot('next')
  },
  async 'largest-text'() {
    adb(['shell', 'settings', 'put', 'system', 'font_scale', '2.0'])
    try {
      await restart()
      await sleep(800)
      shot('journal')
      for (const v of ['Pages', 'Tags', 'Trash', 'Agenda']) {
        await goTo(v)
        await sleep(700)
        shot(v.toLowerCase())
      }
      await openPage('Tasks')
      shot('tasks')
      const chip = await js('return B(/(Due|due)/)')
      if (chip) {
        await tap(chip, 1300)
        shot('date')
      }
    } finally {
      adb(['shell', 'settings', 'put', 'system', 'font_scale', '1.0'])
    }
  },
  async 'tap-below'() {
    await openPage('Links')
    note('lines', await order())
    for (const word of ['first', 'second']) {
      await tap({ x: 200, y: 560 }, 1500)
      note('keyboard', keyboard())
      await type(word)
      shot(word)
      await back(900)
    }
    await tap({ x: 200, y: 560 }, 1200)
    await back(700)
    await tap({ x: 200, y: 560 }, 1200)
    note('lines after two more taps without typing', await order())
    shot('end')
  },
  async 'toolbar-on-keyboard'() {
    await openPage('Long page')
    const place =
      'const t=[...document.querySelectorAll("[role=toolbar]")].filter(vis).map(e=>({n:nm(e).slice(0,30),...C(e.getBoundingClientRect())}));const e=document.querySelector(".ProseMirror-focused");return {toolbars:t,line:e&&C(e.getBoundingClientRect()),inner:innerHeight,visual:visualViewport.height+visualViewport.offsetTop}'
    const low = await js(
      'const a=[...document.querySelectorAll("main [data-block-id]")].filter(vis).map(e=>e.getBoundingClientRect()).filter(r=>r.bottom<innerHeight-70);return C(a.at(-1))',
    )
    await tap({ x: 180, y: low.t + 12 }, 1800)
    shot('editing-a-low-line')
    note('with the keyboard', await js(place))
    await type('and many more words so that this line wraps on to one more line and then another')
    shot('typed')
    note('typed', await js(place))
    await back(1200)
    note('keyboard after Back', keyboard())
    note('without the keyboard', await js(place))
    shot('keyboard-closed')
  },
  async 'toolbar-hold'() {
    await openPage('Other page')
    await tap(await text('Second line'), 1300)
    const p = await button('New line')
    await drag([p], {
      rest: 1200,
      during: () => {
        shot('held')
      },
    })
    shot('released')
    note('lines', await order())
    await tap(p, 900)
    note('lines after a short tap', await order())
  },
  async 'bold-a-word'() {
    note('web view', await js('return navigator.userAgent'))
    await openPage('Links')
    await tap(await text('Write here'), 1500)
    await listen()
    await doubleTap(await text('Write'))
    note('double tap in the open block', {
      selected: await js('return getSelection().toString()'),
      sheets: await js('return sheet()'),
      heard: await heard(),
    })
    shot('double-tap')
    if ((await js('return sheet().length')) > 0) {
      await back()
      await tap(await text('Write here'), 1300)
      await hold(await text('Write'), 900, 1000)
      note('held instead', {
        selected: await js('return getSelection().toString()'),
        sheets: await js('return sheet()'),
      })
      shot('held')
    }
    await press('Format', 1000)
    shot('format')
    await press('Bold', 1000)
    const line = 'return document.querySelector(".ProseMirror-focused")?.innerHTML.slice(0,260)'
    note('after Bold', {
      html: await js(line),
      selected: await js('return getSelection().toString()'),
    })
    shot('bold')
    if (!(await js('return B("Yellow highlight")'))) await press('Format', 1000)
    await press('Yellow highlight', 1000)
    note('after the colour', await js(line))
    shot('colour')
  },
  async 'page-mode'() {
    await openPage('Headings')
    await pageMenu()
    await press(/^Edit as page/, 1500)
    shot('page-mode')
    note('names', await js('return names()'))
    await tap(await text('After the heading'), 1500)
    note('names while writing', await js('return names()'))
    shot('writing')
    await key('KEYCODE_MOVE_END')
    await key('KEYCODE_ENTER')
    await type('[ ] Milk')
    await key('KEYCODE_ENTER')
    await type('next')
    await sleep(800)
    shot('typed-checkbox')
    note(
      'page',
      await js(
        'return {t:mainText(),boxes:document.querySelectorAll("main [role=checkbox],main input[type=checkbox]").length}',
      ),
    )
    const fold = await js('return B(/^Collapse/)')
    if (fold) {
      await tap(fold, 900)
      shot('folded')
      note('folded', await js('return mainText()'))
    }
  },
  async 'link-picker'() {
    await openPage('Links')
    await tap(await text('Write here'), 1300)
    await key('KEYCODE_MOVE_END')
    await type(' [[Oth')
    await sleep(900)
    shot('picker')
    note(
      'list',
      await js(
        'return [...document.querySelectorAll("[role=listbox]")].filter(vis).map(e=>({t:nm(e).slice(0,80),...C(e.getBoundingClientRect()),visual:visualViewport.height}))',
      ),
    )
  },
  async canvas() {
    animations(true)
    try {
      await openPage('Cards')
      await sleep(1200)
      // Every frame's place of the canvas, taken in the page: a round trip is slower than the glide.
      await js(
        'const v=[...document.querySelectorAll("main *")].find(e=>/matrix|translate/.test(e.style.transform)&&/scale/.test(e.style.transform));window.__pan=[];const t0=performance.now();const f=()=>{window.__pan.push(Math.round(performance.now()-t0)+":"+(v?v.style.transform.slice(0,60):"?"));if(performance.now()-t0<4000)requestAnimationFrame(f)};f()',
      )
      await swipe({ x: 340, y: 600 }, { x: 190, y: 600 }, 90, 3500)
      const seen = await js('return window.__pan')
      const moved = seen.filter((v, i) => i === 0 || v.split(':')[1] !== seen[i - 1].split(':')[1])
      note('places while flicked', [...moved.slice(0, 4), '…', ...moved.slice(-4), moved.length])
      shot('flicked')
    } finally {
      animations(false)
    }
  },
  async board() {
    await goTo('Pages')
    note('names', await js('return names()'))
    await press('More Pages options', 900)
    shot('pages-menu')
    note('menu', await js('return names()'))
    await press(/^Advanced query/, 1500)
    shot('advanced')
    note('advanced', await js('return names()'))
    await press('Board', 1500)
    shot('board')
    await js(
      'document.querySelector("[data-testid=query-board-card]")?.scrollIntoView({block:"center"})',
    )
    await sleep(700)
    shot('cards')
    const card = await js(
      'const e=[...document.querySelectorAll("[data-testid=query-board-card]")].filter(vis)[0];return e?{...C(e.getBoundingClientRect()),n:e.innerText.slice(0,40)}:null',
    )
    note('card', card)
    note(
      'columns',
      await js(
        'return [...document.querySelectorAll("[role=region]")].map(nm).map(s=>s.slice(0,80))',
      ),
    )
    await drag([card, ...between(card, { x: 385, y: card.y }, 10)], {
      rest: 900,
      step: 60,
      during: async () => {
        shot('card-held')
        await sleep(900)
        shot('card-held-at-the-edge')
      },
    })
    shot('dropped')
    note(
      'after the drop',
      await js(
        'return {n:names(),c:[...document.querySelectorAll("[role=region]")].map(nm).map(s=>s.slice(0,80))}',
      ),
    )
    await js('localStorage.setItem("theme-preference","dark")')
    await restart()
    await goTo('Pages')
    await press('More Pages options', 900)
    await press(/^Advanced query/, 1800)
    if (!(await js('return !!document.querySelector("[data-testid=query-board]")')))
      await press('Board', 1500)
    shot('dark-board')
    await js('localStorage.setItem("theme-preference","system")')
  },
  async 'new-page-keyboard'() {
    await press('Open navigation menu')
    await press('New page', 1500)
    note('keyboard', keyboard())
    shot('new-page')
    note('sheet', await js('return {s:sheet(),visual:visualViewport.height,inner:innerHeight}'))
    await type('A page')
    shot('typed')
    await back(1000)
    note('keyboard after Back', keyboard())
    note('sheet after Back', await js('return sheet()'))
    shot('after-back')
  },
  async 'close-sheets'() {
    for (const withKeys of [true, false]) {
      await press('Search', 1600)
      if (!withKeys) await back(1000)
      const s = (await js('return sheet()')).at(-1)
      note(withKeys ? 'with the keyboard' : 'without the keyboard', { s, keyboard: keyboard() })
      if (!s) continue
      const h = await js('return innerHeight')
      await listen()
      await swipe({ x: 200, y: s.t + 14 }, { x: 200, y: h - 20 }, 220, 1400)
      note('after the swipe', {
        sheets: await js('return sheet()'),
        keyboard: keyboard(),
        heard: (await heard()).filter((v) => !v.startsWith('scroll')),
      })
      shot(withKeys ? 'with-keyboard' : 'without-keyboard')
      if ((await js('return sheet().length')) > 0) {
        await listen()
        await drag(
          [{ x: 200, y: s.t + 14 }, ...between({ x: 200, y: s.t + 14 }, { x: 200, y: h - 30 }, 8)],
          { rest: 30, step: 20 },
        )
        note('after a slower pull', { sheets: await js('return sheet()'), heard: await heard() })
      }
      for (let i = 0; i < 2 && (await js('return sheet().length')) > 0; i++) await back()
    }
    shot('end')
  },
  async icon() {
    await openPage('Other page')
    await pageMenu()
    await press(/^Set icon/, 1500)
    shot('picker')
    await press('grinning', 1500)
    shot('title')
    note('page', await js('return mainText().slice(0,120)'))
    await goTo('Pages')
    shot('pages')
    note('in Pages', await js('return mainText().slice(0,300)'))
  },
  async 'history-end'() {
    await goTo('Trash')
    await press('Edit history', 1800)
    for (let i = 0; i < 9; i++) await swipe({ x: 200, y: 640 }, { x: 200, y: 120 }, 120, 350)
    await sleep(1200)
    shot('end')
    note('end', (await js('return mainText()')).slice(-200))
    note('names', await js('return names()'))
  },
  async 'tag-colour-back'() {
    await goTo('Tags')
    shot('tags')
    note('names', await js('return names()'))
    const menu = await js('return B(/^Actions for garden/)')
    if (menu) await tap(menu, 900)
    else await hold(await text('garden'), 900, 900)
    shot('menu')
    note('menu', await js('return names()'))
    const colour = await js('return B(/colou?r/i)')
    if (colour) {
      await tap(colour, 900)
      shot('colours')
      await back()
      shot('back')
      note('after Back', await js('return {s:sheet(),n:names()}'))
    }
  },
  async 'copied-photo'() {
    const imgs = () =>
      js(
        'return [...document.querySelectorAll("main img")].map(i=>({alt:i.alt,w:i.naturalWidth,seen:vis(i)}))',
      )
    await openPage('Pictures')
    await until('return [...document.querySelectorAll("main img")].filter(i=>i.naturalWidth).length>1')
    await hold(await text('Two pictures'), 900, 1200)
    shot('menu')
    // Android's own bubble with the copied text covers the bottom bar for some seconds.
    await press(/^Copy( ?Ctrl.*)?$/, 9000)
    await openPage('Other page')
    await hold(await text('Second line here'), 900, 1200)
    shot('menu-there')
    await press(/^Paste( ?Ctrl.*)?$/, 2500)
    shot('pasted')
    note('pasted', { lines: await order(), imgs: await imgs() })
    await openPage('Pictures')
    await hold(await text('Two pictures'), 900, 1200)
    await press(/^Delete( ?\S+)?$/, 1500)
    note('source after Delete', await js('return mainText()'))
    await goTo('Trash')
    await press('More Trash options', 900)
    shot('trash-menu')
    await press(/^Empty Trash/, 1000)
    shot('confirm')
    const ok = await js(
      'const d=[...document.querySelectorAll("[role=alertdialog] button,[role=dialog] button")].filter(vis);return d.length?{n:d.map(nm),p:C(d.find(b=>/^(Empty|Delete)/.test(nm(b))).getBoundingClientRect())}:null',
    )
    note('buttons', ok)
    await tap(ok.p, 2500)
    shot('emptied')
    note('trash', await js('return mainText()'))
    await openPage('Other page')
    await sleep(1200)
    note('copy after the Trash is emptied', await imgs())
    await restart()
    await openPage('Other page')
    await sleep(1500)
    shot('after-restart')
    note('copy after a restart', await imgs())
  },
  async 'come-back'() {
    await openPage('Shopping')
    await tap(await text('Bread and butter'), 1500)
    const at = () =>
      js(
        'const e=document.querySelector(".ProseMirror-focused");const s=getSelection();return {open:e?.innerText??null,offset:s.anchorOffset}',
      )
    note('before', await at())
    adb(['shell', 'am', 'start', '-W', '-a', 'android.settings.SETTINGS'])
    await sleep(2500)
    const field = await uiFind(/^Search/)
    if (field) {
      await raw(['tap', field.x, field.y], 2500)
      await raw(['text', 'mushroom'], 1500)
      const word = await uiFind(/^mushroom$/)
      note('the other app', uiLabels().slice(0, 12))
      if (word) {
        await raw(['swipe', word.x - 60, word.y, word.x - 60, word.y, 900], 1500)
        shot('selected-there')
        await raw(['keycombination', 'KEYCODE_CTRL_LEFT', 'KEYCODE_C'], 1000)
      }
    }
    await bringBack()
    await sleep(1200)
    shot('back')
    note('after coming back', await at())
    note('keyboard', keyboard())
    await key('KEYCODE_PASTE', 1200)
    note('after paste', await at())
    shot('pasted')
  },
  async 'find-keyboard'() {
    await openPage('Long page')
    await pageMenu()
    await press(FIND, 1000)
    await type('Line')
    await sleep(600)
    note('keyboard while finding', keyboard())
    shot('find')
    await swipe({ x: 200, y: 330 }, { x: 200, y: 120 }, 300, 1200)
    note('keyboard after a scroll', keyboard())
    shot('scrolled')
    const low = await js(
      'const a=[...document.querySelectorAll("main [data-block-id]")].filter(vis).filter(onTop).map(e=>e.getBoundingClientRect());return C(a.at(-1))',
    )
    await tap({ x: 150, y: low.t + 12 }, 2000)
    shot('tapped')
    note(
      'line, sheet and room',
      await js(
        'const e=document.querySelector(".ProseMirror-focused");return {line:e&&{text:e.innerText.slice(0,30),...C(e.getBoundingClientRect())},onTop:!!e&&onTop(e),find:!!B("Previous match"),vh:visualViewport.height,sheets:sheet()}',
      ),
    )
  },
  async 'tap-below-journal'() {
    await goTo('Journal')
    await press('Previous day', 1500)
    const lines = () => js('return document.querySelectorAll("main [data-block-id]").length')
    note('lines at first', await lines())
    for (const word of ['one', 'two']) {
      await tap({ x: 200, y: 400 }, 1500)
      note('keyboard', keyboard())
      await type(word)
      note('lines', await lines())
    }
    shot('typed')
    await tap({ x: 200, y: 400 }, 1200)
    const n = await lines()
    await tap({ x: 200, y: 400 }, 1200)
    note('lines after one and two taps without typing', [n, await lines()])
    note('text', await js('return mainText()'))
    shot('end')
  },
  async 'windows-from-note'() {
    const open = () => js('return document.querySelector(".ProseMirror-focused")?.innerText??null')
    for (const [cmd, pick] of [
      ['/emoji', /^emoji/i],
      ['/move', /^move/i],
    ]) {
      await openPage('Shopping')
      await tap(await text('A line after the list'), 1500)
      await key('KEYCODE_MOVE_END', 400)
      await type(` ${cmd}`, 1200)
      shot(`list${cmd.slice(1)}`)
      await press(pick, 1500)
      shot(cmd.slice(1))
      note(cmd, await js('return sheet()'))
      await back(1200)
      if ((await js('return sheet().length')) > 0) await back(1200)
      note('line open after Back', await open())
      await type('zz')
      note('typed after it', await open())
      shot(`${cmd.slice(1)}-after`)
    }
    await key('KEYCODE_ESCAPE', 600)
    await openPage('Shopping')
    await hold(await text('Groceries'), 900, 1200)
    await press(/^History/, 1500)
    shot('history')
    note('history', await js('return sheet()'))
    await back(1200)
    shot('history-after')
    note('after Back', { sheets: await js('return sheet()'), lines: await order(), app: onTopApp() })
  },
  async recording() {
    adb(['shell', 'pm', 'grant', PKG, 'android.permission.RECORD_AUDIO'])
    const before = adb(['shell', 'settings', 'get', 'system', 'screen_off_timeout']).trim()
    const awake = () => adb(['shell', 'dumpsys', 'power']).match(/mWakefulness=(\w+)/)?.[1]
    adb(['shell', 'settings', 'put', 'system', 'screen_off_timeout', '15000'])
    adb(['shell', 'svc', 'power', 'stayon', 'false'])
    adb(['shell', 'dumpsys', 'battery', 'unplug'])
    const holders = () =>
      adb(['shell', 'dumpsys', 'window', 'windows'])
        .split('\n')
        .filter((l) => /KEEP_SCREEN_ON|mHoldScreenWindow/.test(l))
        .map((l) => l.trim().slice(0, 160))
        .concat(
          adb(['shell', 'dumpsys', 'power'])
            .split('\n')
            .filter((l) => /SCREEN_BRIGHT_WAKE_LOCK|mStayOn=|mScreenOffTimeoutSetting=|mIsPowered=/.test(l))
            .map((l) => l.trim().slice(0, 160)),
        )
    // Chromium keeps the screen on while DevTools is joined, so each wait leaves it.
    const waitAlone = async (what, times) => {
      end()
      for (let i = 1; i <= times; i++) {
        await sleep(15_000)
        note(`${what}, after ${i * 15} s`, [awake(), holders().filter((l) => /KEEP_SCREEN|WAKE_LOCK/.test(l))])
      }
      adb(['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'])
      adb(['shell', 'wm', 'dismiss-keyguard'])
      await sleep(1500)
      await attachHere()
    }
    try {
      await openPage('Empty page')
      await waitAlone('nothing recorded yet', 2)
      await tap({ x: 200, y: 420 }, 1500)
      await type('Spoken', 600)
      await type(' /voice', 1300)
      shot('list')
      await press(/voice/i, 1500)
      shot('recorder')
      await press('Record', 1000)
      await waitAlone('while recording', 3)
      shot('after-45s')
      await press('Stop and save', 3000)
      shot('saved')
      const audio = () =>
        js(
          'return [...document.querySelectorAll("main audio")].map(a=>({src:!!a.currentSrc,len:a.duration})).concat([mainText()])',
        )
      note('saved', await audio())
      await waitAlone('after the recording', 2)
      await key('KEYCODE_ESCAPE', 700)
      await closeTip()
      await pageMenu()
      await press(/^Undo last page action/, 2000)
      shot('undone')
      note('undone', await audio())
      await closeTip()
      await pageMenu()
      await press(/^Redo last page action/, 2000)
      shot('redone')
      note('redone', await audio())
      const play = await js('return B(/^Play/)')
      if (play) await tap(play, 2500)
      note(
        'playing',
        await js(
          'return [...document.querySelectorAll("main audio")].map(a=>({t:a.currentTime,paused:a.paused,err:a.error?.code??null}))',
        ),
      )
      shot('playing')
    } finally {
      adb(['shell', 'settings', 'put', 'system', 'screen_off_timeout', before])
      adb(['shell', 'dumpsys', 'battery', 'reset'])
    }
  },
  async pinch() {
    await openPage('Pictures')
    await sleep(1000)
    if (!(await js('return document.querySelectorAll("main img").length'))) await openPage('Other page')
    await sleep(1000)
    await tap(
      await js(
        'const i=[...document.querySelectorAll("main img")].filter(vis);return i.length?C(i[0].getBoundingClientRect()):null',
      ),
      1500,
    )
    const big = () =>
      js(
        'return [...document.querySelectorAll("[role=dialog] img")].filter(vis).map(e=>({alt:e.alt,...C(e.getBoundingClientRect())}))',
      )
    note('opened', await big())
    await pinch({ x: 200, y: 420 }, 2.5)
    note('pinched out', await big())
    shot('bigger')
    await pinch({ x: 200, y: 420 }, 0.3)
    note('pinched in', await big())
    shot('fits')
    await doubleTap({ x: 120, y: 420 })
    note('double tap on the left', await big())
    shot('double-tap')
    await doubleTap({ x: 120, y: 420 })
    note('double tap again', await big())
    await swipe({ x: 330, y: 420 }, { x: 60, y: 420 }, 250, 1200)
    note('swiped to the left', await big())
    shot('next')
  },
  async keys() {
    await openPage('Other page')
    await tap(await text('First line here'), 1500)
    await key('KEYCODE_MOVE_END', 400)
    await raw(['keycombination', 'KEYCODE_SHIFT_LEFT', 'KEYCODE_ENTER'])
    await type('after the break')
    note('block', await js('return document.querySelector(".ProseMirror-focused")?.innerText'))
    await key('KEYCODE_ESCAPE', 900)
    note('lines', await order())
    const size = () =>
      js('return {w:innerWidth,dpr:devicePixelRatio,scale:visualViewport.scale,left:visualViewport.offsetLeft,font:getComputedStyle(document.body).fontSize}')
    note('size', await size())
    await raw(['keycombination', 'KEYCODE_CTRL_LEFT', 'KEYCODE_EQUALS'])
    await raw(['keycombination', 'KEYCODE_CTRL_LEFT', 'KEYCODE_EQUALS'])
    note('after Ctrl and = twice', await size())
    shot('after-ctrl-equals')
    await raw(['keycombination', 'KEYCODE_CTRL_LEFT', 'KEYCODE_MINUS'])
    note('after Ctrl and -', await size())
    await key('KEYCODE_ZOOM_IN')
    note('after the zoom key', await size())
    shot('after-zoom-key')
    await key('KEYCODE_ZOOM_OUT')
    note('after the zoom out key', await size())
    await key('KEYCODE_ZOOM_OUT')
    await restart()
    await openPage('Other page')
    await pageMenu()
    await sleep(300)
    await press('Edit as Markdown', 1500)
    await until('return !!document.querySelector("main textarea,main [contenteditable=true]")')
    shot('markdown')
    await tap(await text('Third line here').catch(() => ({ x: 200, y: 300 })), 1000)
    await key('KEYCODE_MOVE_END', 400)
    await raw(['keycombination', 'KEYCODE_SHIFT_LEFT', 'KEYCODE_ENTER'])
    await type('one more')
    shot('markdown-typed')
    note('buttons', await js('return names()'))
    await press(/^(Save|Done)/, 1800)
    shot('markdown-saved')
    note('lines after saving', await js('return mainText()'))
  },
  async launcher() {
    let icon = null
    for (let i = 0; i < 4 && !icon; i++) {
      await key('KEYCODE_HOME', 2500)
      await raw(['swipe', 540, 1900, 540, 400, 250], 2500)
      icon = await uiFind(/^Agaric/, 5000)
    }
    note('icon', icon)
    if (!icon) return note('apps', uiLabels())
    await raw(['swipe', icon.x, icon.y, icon.x, icon.y, 1100], 1500)
    shot('menu')
    note('menu', uiLabels())
    const drop = async (label, x, y) => {
      const row = await uiFind(label)
      if (!row) return note('not in the menu', String(label))
      await raw(['motionevent', 'DOWN', row.x, row.y], 1100)
      for (let i = 1; i <= 10; i++)
        await raw(
          [
            'motionevent',
            'MOVE',
            Math.round(row.x + ((x - row.x) * i) / 10),
            Math.round(row.y + ((y - row.y) * i) / 10),
          ],
          60,
        )
      await sleep(900)
      await raw(['motionevent', 'UP', x, y], 1500)
    }
    await drop(/^New note$/, 300, 900)
    shot('dropped')
    note('home', uiLabels())
    await key('KEYCODE_HOME', 1200)
    await raw(['swipe', 540, 1900, 540, 500, 200], 2000)
    const again = await uiFind(/^Agaric/)
    await raw(['swipe', again.x, again.y, again.x, again.y, 1100], 1500)
    await drop(/^Search$/, 780, 900)
    await key('KEYCODE_HOME', 1200)
    shot('home')
    adb(['shell', 'am', 'force-stop', PKG])
    for (const label of [/^New note$/, /^Search$/]) {
      await key('KEYCODE_HOME', 1200)
      adb(['shell', 'am', 'force-stop', PKG])
      await sleep(800)
      const s = await uiFind(label, 9000, (n) => n.y > 500)
      note(`${label} on the home screen`, s)
      if (!s) continue
      await raw(['tap', s.x, s.y], 6000)
      shot('opened')
      note('keyboard', keyboard())
      await attachHere()
      note('opened', await js('return {s:sheet(),f:nm(document.activeElement)}'))
    }
    await restart()
    await js("localStorage.setItem('agaric-language','de')")
    await sleep(7000)
    await restart(true)
    await sleep(2500)
    note('in German', await js('return {lang:document.documentElement.lang,n:names().slice(0,8)}'))
    await key('KEYCODE_HOME', 1500)
    await raw(['swipe', 540, 1900, 540, 500, 200], 2000)
    const de = await uiFind(/^Agaric/)
    await raw(['swipe', de.x, de.y, de.x, de.y, 1100], 1500)
    shot('menu-in-german')
    note('menu in German', uiLabels())
    await restart()
    await js("localStorage.removeItem('agaric-language')")
  },
  async tile() {
    const TILE = `${PKG}/.QuickCaptureTileService`
    adb(['shell', 'cmd', 'statusbar', 'add-tile', TILE])
    await key('KEYCODE_HOME', 1000)
    adb(['shell', 'am', 'start', '-W', '-a', 'android.settings.SETTINGS'])
    await sleep(1500)
    adb(['shell', 'cmd', 'statusbar', 'expand-settings'])
    await sleep(2000)
    shot('panel')
    note('panel', uiLabels())
    const t = await uiFind(/^(Quick capture|New note|Agaric)/)
    note('tile', t)
    if (t) {
      await raw(['tap', t.x, t.y], 5000)
      shot('tapped')
      note('keyboard', keyboard())
      await attachHere()
      note('opened', await js('return {s:sheet(),f:nm(document.activeElement)}'))
    }
    adb(['shell', 'locksettings', 'set-pin', '1234'])
    const locked = () =>
      adb(['shell', 'dumpsys', 'activity', 'activities'])
        .split('\n')
        .filter((l) => /mKeyguardShowing=|mAodShowing=|ResumedActivity/.test(l))
        .map((l) => l.trim().slice(0, 130))
    const bouncer = () =>
      adb(['shell', 'dumpsys', 'activity', 'service', 'com.android.systemui/.SystemUIService'], {
        allowFail: true,
      })
        .split('\n')
        .filter((l) => /BouncerShowing|primaryBouncer.*[Ss]howing|mShowing=/.test(l))
        .map((l) => l.trim().slice(0, 110))
        .slice(0, 6)
    try {
      for (const closed of [false, true]) {
        await key('KEYCODE_HOME', 800)
        if (closed) adb(['shell', 'am', 'force-stop', PKG])
        await raw(['keyevent', 'KEYCODE_SLEEP'], 2500)
        await raw(['keyevent', 'KEYCODE_WAKEUP'], 1800)
        adb(['shell', 'cmd', 'statusbar', 'expand-settings'])
        await sleep(2000)
        shot('locked-panel')
        const l = await uiFind(/^(Quick capture|New note|Agaric)/)
        note('tile while locked', l)
        if (!l) continue
        await raw(['tap', l.x, l.y], 2500)
        shot('asks')
        note('asks for', uiLabels().slice(0, 14))
        note('before the PIN', [locked(), bouncer()])
        for (const d of [8, 9, 10, 11]) await raw(['keyevent', d], 250)
        await raw(['keyevent', 'KEYCODE_ENTER'], 2500)
        shot('after-pin')
        note('after the PIN', locked())
        await sleep(5000)
        shot('unlocked')
        note('5 s later', locked())
        note('in front', onTopApp() ?? 'nothing')
        note('keyboard', keyboard())
        await attachHere().catch((e) => note('not attached', String(e)))
        note('opened', await js('return {s:sheet(),f:nm(document.activeElement)}').catch(String))
      }
    } finally {
      adb(['shell', 'locksettings', 'clear', '--old', '1234'], { allowFail: true })
      adb(['shell', 'cmd', 'statusbar', 'collapse'])
      adb(['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'])
      adb(['shell', 'wm', 'dismiss-keyguard'])
    }
  },
  async tablet() {
    adb(['shell', 'wm', 'size', '1600x2560'])
    adb(['shell', 'wm', 'density', '320'])
    adb(['shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0'])
    adb(['shell', 'settings', 'put', 'system', 'user_rotation', '1'])
    await sleep(3000)
    try {
      await restart()
      note('size', await js('return {w:innerWidth,h:innerHeight}'))
      shot('start')
      note('start', await js('return names().slice(0,20)'))
      await openPage('Shopping')
      shot('page')
      const gaps = await js(
        'return [...document.querySelectorAll("main [data-block-id]")].filter(vis).slice(0,4).map(b=>({b:C(b.getBoundingClientRect()),btn:[...b.querySelectorAll("button")].filter(vis).map(x=>({n:nm(x),...C(x.getBoundingClientRect())}))}))',
      )
      note('arrows and text', gaps)
      await tap(
        await js(
          'return [...document.querySelectorAll("button")].filter(vis).map(b=>({n:nm(b),...C(b.getBoundingClientRect())})).filter(r=>r.y<75&&r.x>900).sort((a,b)=>b.x-a.x)[0]??null',
        ),
        1500,
      )
      await type('focus mode', 1500)
      shot('search')
      await press(/^Focus mode/, 2000)
      shot('focus')
      note('focus mode', await js('return names()'))
      await tap(await text('Groceries'), 2000)
      shot('writing')
      note('keyboard', keyboard())
      note(
        'toolbar and room',
        await js(
          'const t=[...document.querySelectorAll("[role=toolbar]")].filter(vis).map(e=>C(e.getBoundingClientRect()));return {t,vh:visualViewport.height,h:innerHeight}',
        ),
      )
      for (let i = 0; i < 3; i++) {
        await back(1300)
        const s = {
          exit: await js('return !!B("Exit Focus mode")'),
          keyboard: keyboard(),
          app: onTopApp(),
          page: await js('return mainText().slice(0,40)'),
        }
        note(`after Back ${i + 1}`, s)
        shot(`back${i + 1}`)
        if (!s.exit) break
      }
    } finally {
      adb(['shell', 'settings', 'put', 'system', 'user_rotation', '0'])
      adb(['shell', 'wm', 'size', 'reset'])
      adb(['shell', 'wm', 'density', 'reset'])
      await sleep(2500)
    }
  },
  async accents() {
    await js(
      "const sp=(await inv('list_spaces'))[0].id;for(const [t,c] of [['Page with an accent','Meet at the café'],['Page without','Meet at the cafe']]){const p=await inv('create_page_in_space',{parentId:null,content:t,spaceId:sp});await inv('create_block',{blockType:'content',content:c,parentId:p,index:0,scope:{kind:'active',space_id:sp},blockId:null})}",
    )
    await sleep(2500)
    await goTo('Search')
    await tap(await js('const i=[...document.querySelectorAll("input")].find(vis);return C(i.getBoundingClientRect())'), 800)
    await type('cafe', 1800)
    shot('cafe')
    note('cafe', await js('return [...document.querySelectorAll("[role=dialog],main")].filter(vis).map(e=>e.innerText.replace(/\\n+/g," / ").slice(0,300))'))
  },
  async restore() {
    const settings = async (tab) => {
      await goTo('Settings')
      if (await js('return !!B("Back to all settings")')) await press('Back to all settings', 900)
      await press(tab, 1200)
    }
    const row = () => js('return (mainText().match(/Last snapshot: [^/]*|No snapshot yet/)||[null])[0]')
    for (let i = 0; i < 12; i++) {
      await settings(/^Data$/)
      if (/^Last/.test((await row()) ?? '')) break
      await sleep(15_000)
    }
    note('snapshot', await row())
    await js(
      "const sp=(await inv('list_spaces'))[0].id;const p=await inv('create_page_in_space',{parentId:null,content:'Written after the snapshot',spaceId:sp})",
    )
    await sleep(3000)
    const before = adb(['shell', 'pidof', PKG]).trim()
    adb(['logcat', '-c'])
    await js('const b=[...document.querySelectorAll("button")].find(b=>/^Restore…/.test(nm(b)));b.scrollIntoView({block:"center"})')
    await sleep(500)
    await press(/^Restore…/, 1500)
    shot('asked')
    note('asked', await js('return sheet()'))
    await press('Restore and restart', 1000)
    end()
    await sleep(12_000)
    note('process', { before, after: adb(['shell', 'pidof', PKG], { allowFail: true }).trim(), app: onTopApp() })
    shot('back')
    note(
      'log',
      adb(['logcat', '-d'])
        .split('\n')
        .filter((l) => /RustStdoutStderr/.test(l) && /daily snapshot|restore/i.test(l))
        .map((l) => l.replace(/\u001b\[[0-9;]*m/g, '').slice(0, 260)),
    )
    await attachHere()
    await goTo('Pages')
    await sleep(1500)
    shot('pages')
    note('pages', await js('return mainText()'))
  },
  // The shortcuts of `launcher` stand on the home screen.
  async welcome() {
    const again = async () => {
      await goTo('Settings')
      if (await js('return !!B("Back to all settings")')) await press('Back to all settings', 900)
      await press(/^About/, 1200)
      await js('const b=[...document.querySelectorAll("button")].find(b=>/^Show welcome/.test(nm(b)));b?.scrollIntoView({block:"center"})')
      await sleep(400)
      await press(/^Show welcome/, 1800)
    }
    for (const [label, answer] of [
      [/^Search$/, /^Bring in my notes/],
      [/^New note$/, 'Start writing'],
    ]) {
      await again()
      shot('welcome')
      adb(['shell', 'am', 'force-stop', PKG])
      end()
      await key('KEYCODE_HOME', 1500)
      const s = await uiFind(label, 9000, (n) => n.y > 500)
      note(`${label} on the home screen`, s)
      if (!s) continue
      await raw(['tap', s.x, s.y], 7000)
      shot('started')
      await attachHere()
      note('started', { keyboard: keyboard(), n: await js('return names().slice(0,8)'), s: await js('return sheet()') })
      await press(answer, 2500)
      shot('answered')
      note('answered', {
        keyboard: keyboard(),
        s: await js('return sheet()'),
        f: await js('return nm(document.activeElement)'),
        t: await js('return mainText().slice(0,120)'),
      })
      await type('abc', 900)
      note('typed', await js('const a=document.activeElement;return a.value??a.innerText'))
      shot('typed')
      await restart()
    }
  },
  async suggestions() {
    await openPage('Shopping')
    await tap(await text('A line after the list'), 1500)
    await key('KEYCODE_MOVE_END', 400)
    const list = () =>
      js('return [...document.querySelectorAll("[role=listbox] [role=option]")].filter(vis).slice(0,5).map(nm)')
    const line = () => js('return document.querySelector(".ProseMirror-focused")?.innerText')
    const KEYS = Object.fromEntries(
      ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'].flatMap((row, r) =>
        [...row].map((c, i) => [c, [[54, 108, 216][r] + 108 * i, [1687, 1850, 2015][r]]]),
      ),
    )
    const press1 = (c) => raw(['tap', ...KEYS[c]], 250)
    for (const t of [' ', ':']) await type(t, 350)
    for (const c of 'smi') await press1(c)
    await sleep(900)
    note('after :smi', [await line(), await list()])
    shot('emoji')
    await key('KEYCODE_ENTER', 900)
    note('picked', await line())
    for (const t of [' ', '[', '[']) await type(t, 350)
    for (const c of 'pict') await press1(c)
    await sleep(900)
    note('after [[pict', [await line(), await list()])
    shot('pages')
    await key('KEYCODE_ENTER', 1200)
    note('picked', await line())
    shot('picked')
  },
  // Picks from the lists while the on-screen keyboard still composes the word.
  async 'pick-by-touch'() {
    const KEYS = Object.fromEntries(
      ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'].flatMap((row, r) =>
        [...row].map((c, i) => [c, [[54, 108, 216][r] + 108 * i, [1687, 1850, 2015][r]]]),
      ),
    )
    const soft = async (w) => {
      for (const c of w) await raw(['tap', ...KEYS[c]], 260)
      await sleep(700)
    }
    const softEnter = () => raw(['tap', 998, 2180], 1200)
    const line = () => js('return document.querySelector(".ProseMirror-focused")?.innerText??null')
    const first = () =>
      js('const o=[...document.querySelectorAll("[role=listbox] [role=option]")].filter(vis)[0];return o?{n:nm(o),...C(o.getBoundingClientRect())}:null')
    await openPage('Empty page')
    await tap({ x: 200, y: 420 }, 1500)
    if (!keyboard()) await press('Add block', 1500)
    note('keyboard', keyboard())
    for (const [mark, word] of [
      [':', 'smi'],
      ['[[', 'pict'],
      ['/', 'quo'],
      ['@', 'hou'],
    ]) {
      for (const way of ['tap', 'on-screen Enter', 'Enter of a keyboard']) {
        await type('go ', 500)
        for (const c of mark) await type(c, 350)
        await soft(word)
        const o = await first()
        const before = await line()
        if (way === 'tap' && o) await tap(o, 1300)
        else if (way === 'on-screen Enter') await softEnter()
        else await key('KEYCODE_ENTER', 1200)
        const picked = await line()
        await soft('ok')
        note(`${mark}${word}, ${way}`, { option: o?.n, before, picked, then: await line() })
        shot(`${word}-${way.replace(/\W+/g, '')}`)
        if (await first()) await key('KEYCODE_ESCAPE', 500)
        await key('KEYCODE_MOVE_END', 400)
        await softEnter()
      }
    }
    await sleep(1500)
    note('saved', await js("const bs=[...document.querySelectorAll('main [data-block-id]')].map(b=>b.innerText.replace(/\\n+/g,' / '));return bs.slice(0,30)"))
    shot('all')
  },
  // Clears the app's data. What is chosen in the first minute, when Android
  // ends the app in the background right after.
  async 'killed-early'() {
    for (const wait of [1500, 8000, 20_000]) {
      adb(['shell', 'pm', 'clear', PKG])
      adb(['shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`])
      await sleep(4000)
      await attachHere()
      await press('Start writing', 2500)
      await goTo('Settings')
      if (await js('return !!B("Back to all settings")')) await press('Back to all settings', 900)
      await press(/^Appearance/, 1200)
      const fly = await js('const e=[...document.querySelectorAll("main button,main [role=radio]")].filter(vis).find(b=>/Fly agaric/.test(nm(b)+b.textContent));e?.scrollIntoView({block:"center"});return !!e')
      await sleep(500)
      await js('const e=[...document.querySelectorAll("main button,main [role=radio]")].find(b=>/Fly agaric/.test(nm(b)+b.textContent));e?.click()')
      await sleep(wait)
      const had = await js('return {look:localStorage["agaric:look"],welcome:localStorage["agaric-onboarding-done"]}')
      await key('KEYCODE_HOME', 2500)
      end()
      adb(['shell', 'am', 'kill', PKG])
      await sleep(1500)
      const gone = adb(['shell', 'pidof', PKG], { allowFail: true }).trim()
      adb(['shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`])
      await sleep(4000)
      await attachHere()
      note(`left ${wait} ms after the last choice`, {
        fly,
        had,
        ended: !gone,
        now: await js('return {look:localStorage["agaric:look"],welcome:localStorage["agaric-onboarding-done"],asks:!!B("Start writing")}'),
      })
      shot('again')
    }
  },
  async 'page-checkbox'() {
    await openPage('Empty page')
    await pageMenu()
    note('menu', await js('return names()'))
    await press(/^Edit as page/, 1800)
    shot('page-mode')
    await tap({ x: 200, y: 420 }, 1200)
    for (const t of ['[', ' ', ']', ' ', 'M', 'i', 'l', 'k']) await type(t, 300)
    await sleep(900)
    shot('typed')
    note('typed', await js('return {t:mainText(),boxes:document.querySelectorAll("main [role=checkbox],main input[type=checkbox]").length}'))
    await key('KEYCODE_ENTER', 900)
    await type('next')
    await sleep(900)
    note('after the line is left', await js('return {t:mainText(),boxes:document.querySelectorAll("main [role=checkbox],main input[type=checkbox]").length}'))
    shot('left')
  },
  // Clears the app's data, so it stays the last one.
  async 'filter-tip'() {
    adb(['shell', 'pm', 'clear', PKG])
    await restart()
    shot('welcome')
    // A shortcut before the welcome is answered.
    await key('KEYCODE_HOME', 800)
    const intents = adb(['shell', 'dumpsys', 'shortcut', PKG], { allowFail: true })
    note('shortcuts before the welcome', /ShortcutInfo/.test(intents))
    await bringBack()
    if (await js('return !!B("Start writing")')) await press('Start writing', 1800)
    shot('started')
    await key('KEYCODE_ESCAPE', 900)
    await press('Search', 2000)
    await sleep(700)
    shot('search')
    const f = await js(
      'const i=[...document.querySelectorAll("[role=dialog] input,input")].filter(vis)[0];return i?C(i.getBoundingClientRect()):null',
    )
    if (f) await tap(f, 1800)
    note('keyboard', keyboard())
    note(
      'toast and field',
      await js(
        'return {toast:[...document.querySelectorAll("[data-sonner-toast]")].map(e=>({t:e.innerText.slice(0,80),...C(e.getBoundingClientRect())})),vh:visualViewport.height,h:innerHeight}',
      ),
    )
    shot('tip')
  },
}

adb(['shell', 'settings', 'put', 'secure', 'show_ime_with_hard_keyboard', '1'])
await run(checks)
await key('KEYCODE_HOME')
