// Drives each engine with real (trusted) mouse and keyboard input and checks
// the effect, so the feature table in the README is measured, not assumed.
// Usage: node bench/interactions.mjs [baseUrl]
import { chromium } from 'playwright'

const print = (...xs) => process.stdout.write(`${xs.join(' ')}\n`)

const base = process.argv[2] ?? 'http://localhost:4317'
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' })

const SEL = {
  rf: {
    card: (id) => `.react-flow__node[data-id="${id}"]`,
    cards: '.react-flow__node-card',
    selected: '.react-flow__node-card.selected',
    edges: '.react-flow__edge',
    world: '.react-flow__viewport',
  },
  custom: {
    card: (id) => `.cv-card[data-id="${id}"]`,
    cards: '.cv-card',
    selected: '.cv-card[data-selected]',
    edges: '.cv-edge:not(.cv-ghost)',
    world: '.cv-world',
  },
}

async function check(engine) {
  const s = SEL[engine]
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(`${base}/?engine=${engine}&n=120&hud=0&cull=0`)
  await page.waitForFunction(() => window.__bench)
  await page.evaluate(() => window.__bench.ready)
  await page.waitForTimeout(300)
  const box = (sel) => page.locator(sel).first().boundingBox()
  const count = (sel) => page.locator(sel).count()
  const results = {}
  const record = (name, ok, detail) => (results[name] = ok ? 'pass' : `FAIL ${detail ?? ''}`)

  // Drag a card.
  let b = await box(s.card('c0'))
  await page.mouse.move(b.x + b.width / 2, b.y + 15)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width / 2 + 100, b.y + 15 + 50, { steps: 8 })
  await page.mouse.move(b.x + b.width / 2 + 200, b.y + 15 + 100, { steps: 8 })
  await page.mouse.up()
  let a = await box(s.card('c0'))
  record(
    'drag card (+200,+100)',
    Math.abs(a.x - b.x - 200) <= 15 && Math.abs(a.y - b.y - 100) <= 15,
    '',
  )
  results['drag card (+200,+100)'] += ` moved ${Math.round(a.x - b.x)},${Math.round(a.y - b.y)}`

  // Resize the selected card from its bottom-right corner.
  await page.mouse.click(a.x + a.width / 2, a.y + 15)
  b = await box(s.card('c0'))
  const corner =
    engine === 'rf' ? '.react-flow__resize-control.handle.bottom.right' : '.cv-resize-se'
  const cb = await box(corner)
  if (cb) {
    await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2)
    await page.mouse.down()
    await page.mouse.move(cb.x + 60, cb.y + 40, { steps: 8 })
    await page.mouse.up()
    a = await box(s.card('c0'))
    record(
      'resize card',
      a.width - b.width >= 50 && a.height - b.height >= 30,
      `${a.width - b.width},${a.height - b.height}`,
    )
  } else record('resize card', false, 'no handle')

  // Connect c4 to c6 by dragging from c4's right handle and dropping on c6's body.
  await page.mouse.click(60, 80)
  const edgesBefore = await count(s.edges)
  const c4 = await box(s.card('c4'))
  await page.mouse.move(c4.x + c4.width / 2, c4.y + c4.height / 2)
  await page.waitForTimeout(150)
  const handle =
    engine === 'rf'
      ? `${s.card('c4')} .react-flow__handle-right`
      : `${s.card('c4')} .cv-handle-right`
  const hb = await box(handle)
  const c6 = await box(s.card('c6'))
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
  await page.mouse.down()
  await page.mouse.move(c6.x + c6.width / 2, c6.y + c6.height / 2, { steps: 10 })
  await page.mouse.up()
  await page.waitForTimeout(100)
  record(
    'connect cards',
    (await count(s.edges)) === edgesBefore + 1,
    `${edgesBefore} -> ${await count(s.edges)}`,
  )

  // Marquee from empty canvas left of the group.
  await page.mouse.click(60, 80)
  await page.mouse.move(60, 180)
  await page.mouse.down()
  await page.mouse.move(400, 400, { steps: 6 })
  await page.mouse.move(720, 520, { steps: 6 })
  await page.mouse.up()
  const selected = await count(s.selected)
  record('marquee select', selected >= 2, `${selected} selected`)

  // Delete the selection.
  const cardsBefore = await count(s.cards)
  await page.keyboard.press('Delete')
  await page.waitForTimeout(100)
  const cardsAfter = await count(s.cards)
  record(
    'delete selection',
    cardsAfter === cardsBefore - selected,
    `${selected} selected, ${cardsBefore - cardsAfter} deleted`,
  )

  // Wheel pans, Ctrl+wheel zooms.
  const tf = () => page.locator(s.world).evaluate((el) => getComputedStyle(el).transform)
  const t0 = await tf()
  await page.mouse.move(700, 450)
  await page.mouse.wheel(0, 300)
  await page.waitForTimeout(150)
  const t1 = await tf()
  record('wheel pans', t0 !== t1 && t1.startsWith('matrix(1, 0, 0, 1'), t1)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, 200)
  await page.keyboard.up('Control')
  await page.waitForTimeout(150)
  const t2 = await tf()
  record('ctrl+wheel zooms', !t2.startsWith('matrix(1, 0, 0, 1'), t2)

  // Keyboard: Tab into a card, Enter selects it (custom) / Space or Enter (React Flow), arrows move it.
  await page.mouse.click(60, 80)
  await page.locator(s.card('c13')).focus()
  const focusedId = await page.evaluate(() => document.activeElement?.getAttribute('data-id'))
  await page.keyboard.press('Enter')
  const kb0 = focusedId ? await box(s.card(focusedId)) : null
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(100)
  const kb1 = focusedId ? await box(s.card(focusedId)) : null
  record(
    'keyboard focus + nudge',
    !!focusedId && kb1.x > kb0.x,
    `focused=${focusedId} ${kb0?.x}->${kb1?.x}`,
  )

  await page.close()
  return results
}

const out = { rf: await check('rf'), custom: await check('custom') }
print('| check | React Flow | custom |\n| --- | --- | --- |')
for (const k of Object.keys(out.rf)) print(`| ${k} | ${out.rf[k]} | ${out.custom[k]} |`)
await browser.close()
