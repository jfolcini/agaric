import type { Page } from '@playwright/test'

import { SEED_IDS } from '@/lib/tauri-mock/seed'

import { attachFile, ipc } from '../helpers'
import { seeded, writer } from './seed'

/**
 * Pages that hold what a block can hold, one per kind of content, so the
 * `content` scene shows each block type, mark, chip and attachment once.
 */

const SPACE = SEED_IDS.SPACE_PERSONAL
/** A ULID no row has. */
const GONE = '0000000000000000000NOSVCH0'
const { PAGE_DAILY, BLOCK_DAILY_1, BLOCK_DAILY_3, TAG_WORK, TAG_PERSONAL, TAG_IDEA } = SEED_IDS

/** Headings, marks, references, footnotes, callouts, quotes and lists. */
export async function seedText(page: Page): Promise<void> {
  const { at, blocks, pageOf } = writer(page)
  await at('2026-11-18T09:00:00Z')
  const text = await pageOf('Field notes')
  await blocks(
    text,
    '# Heading one',
    '## Heading two',
    '### Heading three',
    '#### Heading four',
    '##### Heading five',
    '###### Heading six',
    `Plain, **bold**, *italic*, ***both***, \`code\`, ~~strike~~, <u>underline</u>, ==highlight==, ==🔴red==, ==🟢green==, ==🔵blue==, ==🟣purple==, a [link](https://example.com), a page [[${PAGE_DAILY}]], a block ((${BLOCK_DAILY_1})) and #[${TAG_WORK}].`,
    `A page that is gone [[${GONE}]], a block that is gone ((${GONE})), a footnote[^1] and one with no text[^why].`,
    '[^1]: The text of the first footnote.',
    '> [!TIP] A tip\n> With a second line that explains it.',
    '> [!NOTE] A note\n> With a second line that explains it.',
    '> [!INFO] For information\n> With a second line that explains it.',
    '> [!WARNING] A warning\n> With a second line that explains it.',
    '> [!ERROR] An error\n> With a second line that explains it.',
    '> [!faq]- A folded callout\n> Its text, hidden.',
    '> A plain quote that runs long enough to wrap, so the bar at its side shows how it spans more than one line of text in the column, on a desktop as much as on a phone.',
    '- A bullet that is long enough to wrap, so the second line shows whether it lines up with the first or falls back under the marker where it is harder to read\n- A short one\n  - One nested under it',
    '1. First\n2. Second, which also wraps when the column is narrow, as the column of a phone always is\n3. Third',
  )
  await seeded(page)
}

/** Diagrams, math, code, tables, queries, embeds and right-to-left text. */
export async function seedRich(page: Page): Promise<void> {
  const { at, blocks, pageOf } = writer(page)
  await at('2026-11-19T09:00:00Z')
  const rich = await pageOf('Rich blocks')
  await blocks(
    rich,
    '```mermaid\ngraph LR\n  A[Capture] --> B{Worth it?}\n  B -->|yes| C[Plan]\n  B -->|no| D[Archive]\n```',
    '$$\n\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}\n$$',
    '```rust\n/// Doubles the first ten numbers.\nfn main() -> Result<(), Error> {\n    let xs: Vec<u32> = (0..10).map(|n| n * 2).filter(|n| n % 3 != 0).inspect(|n| println!("{n}")).take(5).collect();\n    println!("{xs:?}"); // a trailing comment\n    Ok(())\n}\n```',
    '```python\n@cached\ndef area(radius: float) -> float:\n    """The area of a circle."""\n    return 3.14159 * radius ** 2\n```',
    '```diff\n@@ -1,3 +1,3 @@\n-the old line\n+the new line\n the line both have\n```',
    `| Left | Centre | Right |\n| :--- | :---: | ---: |\n| **Bold** cell | \`code\` | 1,024 |\n| A cell long enough to wrap in its column | [[${PAGE_DAILY}]] | 7 |`,
    '{{query tag:work}}',
    '{{query type:property key:priority value:1 table:true}}',
    `{{embed [[${PAGE_DAILY}]]}}`,
    `{{embed ((${BLOCK_DAILY_3}))}}`,
    `{{embed ((${GONE}))}}`,
    'A picture from the web: ![a cat](https://images.example.com/cat.png)',
    'مرحبا بالعالم، هذه فقرة طويلة تكفي لتلتف على أكثر من سطر واحد في العمود حتى نرى كيف تبدو على الشاشة.',
    '- مرحبا بالعالم\n- عنصر ثان',
  )
  await seeded(page)
}

/** A PNG of hills under a sky, drawn in the page. */
function picture(page: Page, width: number, height: number, hue: number): Promise<number[]> {
  return page.evaluate(
    async ({ w, h, tint }) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h })
      const g = canvas.getContext('2d') as CanvasRenderingContext2D
      const sky = g.createLinearGradient(0, 0, 0, h)
      sky.addColorStop(0, `oklch(0.85 0.09 ${tint})`)
      sky.addColorStop(1, `oklch(0.6 0.12 ${tint + 40})`)
      g.fillStyle = sky
      g.fillRect(0, 0, w, h)
      for (let i = 0; i < 4; i++) {
        g.fillStyle = `oklch(${0.5 - i * 0.09} 0.07 ${tint + 90})`
        g.beginPath()
        g.moveTo(0, h)
        for (let x = 0; x <= w; x += 8) {
          g.lineTo(x, h * (0.5 + i * 0.12) + Math.sin(x / (90 - i * 15) + i * 2) * h * 0.07)
        }
        g.lineTo(w, h)
        g.fill()
      }
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'))
      return blob ? [...new Uint8Array(await blob.arrayBuffer())] : []
    },
    { w: width, h: height, tint: hue },
  )
}

/** A one-page PDF with two lines of text. */
function pdf(): string {
  const text = 'BT /F1 28 Tf 60 700 Td (Quarterly report) Tj /F1 14 Tf 0 -36 Td (Kept short.) Tj ET'
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${text.length}>>stream\n${text}\nendstream`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ]
  return `%PDF-1.4\n${objects.map((o, i) => `${i + 1} 0 obj${o}endobj\n`).join('')}trailer<</Root 1 0 R>>\n%%EOF\n`
}

/** Two seconds of silence as 8-bit mono WAV. */
function silence(): Buffer {
  const samples = 16_000
  const wav = Buffer.alloc(44 + samples, 128)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(36 + samples, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(8000, 28)
  wav.writeUInt16LE(1, 32)
  wav.writeUInt16LE(8, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(samples, 40)
  return wav
}

/** Attachments of each kind, and links to issues. */
export async function seedMedia(page: Page): Promise<void> {
  const { at, block, pageOf, prop } = writer(page)
  await at('2026-11-20T09:00:00Z')
  const media = await pageOf('Media')
  const valley = await block(media, 'The valley at dawn')
  await attachFile(page, valley, 'valley.png', 'image/png', await picture(page, 960, 540, 210))
  await prop(valley, 'image_caption', 'From the ridge, a little before seven.')
  const dunes = await block(media, 'The dunes, smaller')
  await attachFile(page, dunes, 'dunes.png', 'image/png', await picture(page, 800, 500, 60))
  await prop(dunes, 'image_width', '50')
  const report = await block(media, 'The quarterly report')
  await attachFile(page, report, 'report.pdf', 'application/pdf', pdf())
  const standup = await block(media, 'Monday standup')
  await attachFile(page, standup, 'standup.wav', 'audio/wav', silence())
  await attachFile(
    page,
    standup,
    'standup.transcript.md',
    'text/markdown',
    '[00:00] **Alice:** Morning.\n\n[00:01] **Bob:** Hi.',
  )
  const notes = await block(media, 'What was decided')
  await attachFile(
    page,
    notes,
    'notes.md',
    'text/markdown',
    '# Notes\n\n- **Ana**: ship it\n- Sam: *wait a week*\n',
  )
  const archive = await block(media, 'Everything else')
  await attachFile(
    page,
    archive,
    'a-very-long-file-name-that-has-to-be-cut-somewhere-2026-11-25.zip',
    'application/zip',
    [80, 75, 3, 4],
  )
  await block(
    media,
    'Shipped in [the week view PR](https://github.com/agaric-demo/notes/pull/3), asked for in [this issue](https://github.com/agaric-demo/notes/issues/1).',
  )
  await seeded(page)
}

/** Every task state and priority, each kind of property, deep nesting and folds. */
export async function seedTasks(page: Page): Promise<void> {
  const { at, block, blocks, pageOf, prop, tag, task } = writer(page)
  await at('2026-11-21T09:00:00Z')
  const tasks = await pageOf('Task board')
  await block(tasks, '## States and dates')
  for (const state of ['TODO', 'DOING', 'DONE', 'CANCELLED'] as const) {
    for (const priority of ['1', '2', '3'] as const) {
      await task(tasks, `${state.toLowerCase()}, priority ${priority}`, { state, priority })
    }
  }
  await task(tasks, 'Overdue', { state: 'TODO', due: '2026-11-20' })
  await task(tasks, 'Due today', { state: 'TODO', due: '2026-11-25' })
  await task(tasks, 'Due later, scheduled before', {
    state: 'TODO',
    due: '2026-12-09',
    scheduled: '2026-12-07',
  })
  await task(tasks, 'Every other week', {
    state: 'TODO',
    due: '2026-11-30',
    props: { repeat: '+2w' },
  })
  await task(tasks, 'Every chip at once, on a task whose text is long enough to wrap', {
    state: 'DOING',
    priority: '1',
    due: '2026-11-24',
    scheduled: '2026-11-23',
    tags: [TAG_WORK, TAG_IDEA],
    props: { repeat: 'weekly', effort: '1d', assignee: 'Robin' },
  })

  await block(tasks, '## Properties')
  const define = (key: string, valueType: string, more: Record<string, unknown> = {}) =>
    ipc(page, 'create_property_def', { spaceId: SPACE, key, valueType, options: null, ...more })
  await define('estimate', 'number')
  await define('starts', 'date')
  await define('approved', 'boolean')
  await define('client', 'ref')
  await define('people', 'text', { multiple: true })
  await define('size', 'select', { options: JSON.stringify(['small', 'large', 'huge']) })
  const typed = await block(tasks, 'A number, a date, a checkbox, a page, a list and a link')
  await prop(typed, 'estimate', 12.5)
  await prop(typed, 'starts', { value_date: '2026-12-01' })
  await prop(typed, 'approved', { value_bool: true })
  await prop(typed, 'client', { value_ref: PAGE_DAILY })
  await prop(typed, 'people', { value_list: ['Ana', 'Sam', 'Lee'] })
  await prop(typed, 'url', 'https://example.com/spec')
  const unfit = await block(tasks, 'A value its property no longer allows')
  await prop(unfit, 'size', 'huge')
  await ipc(page, 'update_property_def_options', {
    spaceId: SPACE,
    key: 'size',
    options: JSON.stringify(['small', 'large']),
  })

  await block(tasks, '## Nesting')
  let parent = await block(tasks, 'Level one')
  for (const level of ['two', 'three', 'four', 'five', 'six']) {
    parent = await block(parent, `Level ${level}`)
  }
  const folded = await block(tasks, 'A folded block')
  await blocks(folded, 'Hidden', 'Hidden too')
  const heading = await block(tasks, '## A folded heading')
  await blocks(tasks, 'Under the heading', 'Under it too')
  await page.evaluate(([key, ids]) => localStorage.setItem(key, ids), [
    `collapsed_ids:${tasks}`,
    JSON.stringify([folded, heading]),
  ] as const)

  await pageOf('A table of values', '{{query type:property key:estimate table:true}}')

  const book = await tag('book')
  await prop(book, 'tag_properties', { value_list: ['client', 'estimate', 'size', 'people'] })
  const dune = await pageOf('Dune')
  await prop(dune, 'client', { value_ref: PAGE_DAILY })
  await prop(dune, 'estimate', 5)
  await prop(dune, 'size', 'large')
  const lent = await block(await pageOf('Shelf', `Bring back the #[${book}]`), 'Lent to Robin')
  await prop(lent, 'people', { value_list: ['Robin'] })
  for (const blockId of [dune, await pageOf('Piranesi'), lent]) {
    await ipc(page, 'add_tag', { blockId, tagId: book })
  }
  await seeded(page)
}

export const WORST_TITLE =
  'Notes, minutes, open questions and every decision so far from the long-running effort to move the whole archive to the new format without losing a single attachment, link, date or tag along the way'

/** What a layout breaks on: long words, many tags, wide tables, long lists. */
export async function seedWorstCase(page: Page): Promise<void> {
  const { at, tag, block, blocks, pageOf, prop, task } = writer(page)
  await at('2026-11-22T09:00:00Z')
  const worst = await pageOf(WORST_TITLE)
  await prop(worst, 'icon', '🗄️')
  const many: string[] = [TAG_WORK, TAG_PERSONAL]
  for (let i = 1; i <= 38; i++) many.push(await tag(`archive/batch-${i}`))
  for (const tagId of many) await ipc(page, 'add_tag', { blockId: worst, tagId })
  await blocks(
    worst,
    `A word with no break in it: ${'antidisestablishmentarianism'.repeat(11)}`,
    `https://example.com/${'a-path-segment/'.repeat(20)}`,
    `| ${Array.from({ length: 12 }, (_, i) => `Column ${i + 1}`).join(' | ')} |\n|${' --- |'.repeat(12)}\n| ${Array.from({ length: 12 }, (_, i) => `Value ${(i + 1) * 1111}`).join(' | ')} |`,
  )
  await task(
    worst,
    `A task that carries a very long text as well: ${'and then some more '.repeat(12)}`,
    {
      state: 'DOING',
      priority: '1',
      due: '2026-11-24',
      scheduled: '2026-11-23',
      tags: many.slice(0, 6),
      props: {
        repeat: 'weekly',
        effort: '1d',
        assignee: 'Alexandra-Konstantina Papadimitriou-Vandenberg',
        context: 'the office on the fourth floor, after the renovation',
      },
    },
  )
  await block(worst, Array.from({ length: 60 }, (_, i) => `- Item ${i + 1}`).join('\n'))
  await seeded(page)
}

/** A page shown as a canvas: cards of each shape, coloured and connected. */
export async function seedCanvas(page: Page): Promise<void> {
  const { at, block, pageOf, prop } = writer(page)
  await at('2026-11-23T09:00:00Z')
  const board = await pageOf('Launch board')
  await prop(board, 'canvas', 'true')
  const cards = [
    {
      text: '## Launch plan\nEverything between now and the release.',
      rect: '[0,0,280,130]',
      color: 'violet',
    },
    { text: 'Write the release notes', rect: '[380,-90,240,90]' },
    { text: 'Record the demo video', rect: '[380,60,240,90]', shape: 'ellipse', color: 'amber' },
    { text: 'Ship?', rect: '[720,-20,170,130]', shape: 'diamond', color: 'emerald' },
    { text: `Post to the forum with [[${PAGE_DAILY}]]`, rect: '[980,0,240,90]', color: 'blue' },
  ]
  const ids: string[] = []
  for (const { text, rect, shape, color } of cards) {
    const id = await block(board, text)
    ids.push(id)
    await prop(id, 'canvas_rect', rect)
    if (shape) await prop(id, 'canvas_shape', shape)
    if (color) await prop(id, 'canvas_color', color)
  }
  const edges = [
    [0, 1, {}],
    [0, 2, { line: 'dashed' }],
    [1, 3, {}],
    [2, 3, {}],
    [3, 4, { label: 'yes', color: 'emerald' }],
  ] as const
  for (const [from, to, look] of edges) {
    await prop(ids[from] ?? '', `canvas_edge_${ids[to]}`, JSON.stringify(look))
  }
  await seeded(page)
}
