import type { Page } from '@playwright/test'

import { SEED_IDS } from '@/lib/tauri-mock/seed'

import { emitMockEvent, ipc, settleBackend } from '../helpers'

/** A Wednesday morning, so Week and Month show days on both sides of today. */
export const NOW = new Date('2026-11-25T09:30:00Z')

const SPACE = SEED_IDS.SPACE_PERSONAL
const SCOPE = { kind: 'active', space_id: SPACE }

interface TaskFields {
  state: 'TODO' | 'DOING' | 'DONE' | 'CANCELLED'
  priority?: '1' | '2' | '3'
  due?: string
  scheduled?: string
  tags?: string[]
  props?: Record<string, string>
}

type PropertyValue = Record<string, string | number | boolean | string[]>

/** The app's own write commands, over the Personal space, with a clock to date them. */
export function writer(page: Page) {
  const at = (when: string) => page.clock.setFixedTime(new Date(when))
  const create = async (blockType: string, content: string, parentId: string | null) => {
    const args = { blockType, content, parentId, index: null, scope: SCOPE, blockId: null }
    return (await ipc<{ id: string }>(page, 'create_block', args)).id
  }
  const block = (parentId: string, content: string) => create('content', content, parentId)
  const blocks = async (parentId: string, ...lines: string[]) => {
    for (const line of lines) await block(parentId, line)
  }
  const pageOf = async (title: string, ...lines: string[]) => {
    const args = { parentId: null, content: title, spaceId: SPACE }
    const id = await ipc<string>(page, 'create_page_in_space', args)
    await blocks(id, ...lines)
    return id
  }
  const prop = (blockId: string, key: string, value: string | number | PropertyValue) =>
    ipc(page, 'set_property', {
      blockId,
      key,
      value:
        typeof value === 'number'
          ? { value_num: value }
          : typeof value === 'string'
            ? { value_text: value }
            : value,
    })
  const tag = async (name: string, color?: string) => {
    const id = await create('tag', name, null)
    if (color) await prop(id, 'color', color)
    return id
  }
  const task = async (parentId: string, content: string, fields: TaskFields) => {
    const blockId = await block(parentId, content)
    await ipc(page, 'set_todo_state', { blockId, state: fields.state })
    // The batch command, because the mock's per-field ones log op types the backend
    // does not have, and History shows an unknown type raw.
    const set = async (key: string, value: string | undefined) => {
      if (value) await ipc(page, 'set_property_batch', { blockIds: [blockId], key, value })
    }
    await set('priority', fields.priority)
    await set('due_date', fields.due)
    await set('scheduled_date', fields.scheduled)
    for (const tagId of fields.tags ?? []) await ipc(page, 'add_tag', { blockId, tagId })
    for (const [key, value] of Object.entries(fields.props ?? {})) await prop(blockId, key, value)
    return blockId
  }
  const edit = (blockId: string, toText: string) => ipc(page, 'edit_block', { blockId, toText })
  const trash = (blockId: string) => ipc(page, 'delete_block', { blockId })
  return { at, tag, block, blocks, pageOf, prop, task, edit, trash }
}

/** `count` blocks on the page `from` that link to the page `to`; References has its filter controls from six. */
export async function linkFrom(page: Page, from: string, to: string, count: number): Promise<void> {
  const pages = await ipc<{ id: string; content: string | null }[]>(
    page,
    'list_all_pages_in_space',
    { scope: SCOPE, tagIds: null },
  )
  const idOf = (title: string) => {
    const id = pages.find((row) => row.content === title)?.id
    if (id === undefined) throw new Error(`ui-review: no page "${title}"`)
    return id
  }
  const target = idOf(to)
  await writer(page).blocks(
    idOf(from),
    ...Array.from({ length: count }, (_, i) => `Link ${i + 1} to [[${target}]]`),
  )
  await settleBackend(page)
}

/**
 * The vault the tour shows: eight months of one person's notes, written through
 * the app's own commands with the clock moved to when each was written, so
 * Pages, History and Trash show real ages. It replaces the mock's own pages but
 * today's, since their fixed ids date them to 1970.
 *
 * Write in time order: ids carry the time, and lists break ties by id.
 */
export async function seedShowcase(page: Page): Promise<void> {
  const { at, tag, block, blocks, pageOf, prop, task, edit, trash } = writer(page)
  const { TAG_WORK, TAG_IDEA } = SEED_IDS

  await at('2026-03-23T08:10:00Z')
  const mockPages = [
    SEED_IDS.PAGE_GETTING_STARTED,
    SEED_IDS.PAGE_QUICK_NOTES,
    SEED_IDS.PAGE_PROJECTS,
    SEED_IDS.PAGE_MEETINGS,
  ]
  for (const id of mockPages) await trash(id)
  await ipc(page, 'purge_blocks_by_ids', { blockIds: mockPages })
  await prop(TAG_WORK, 'color', 'accent-blue')
  const tagDesign = await tag('design', 'accent-violet')
  const tagUrgent = await tag('urgent', 'accent-rose')
  const tagMobile = await tag('mobile')
  const tagHealth = await tag('health')
  const tagReading = await tag('reading')
  const tagClients = await tag('work/clients')
  await tag('work/internal')

  const reading = await pageOf(
    'Reading list',
    `Everything I mean to read, newest on top. Finished ones move to their own page. #[${tagReading}]`,
    '- *A Pattern Language*, Christopher Alexander\n- *The Design of Everyday Things*, Don Norman\n- *Seeing Like a State*, James C. Scott',
  )
  await prop(reading, 'bookmark', 3)
  await at('2026-04-12T18:40:00Z')
  const recipes = await pageOf(
    'Recipes',
    '## Weeknight dinners',
    'Lentil soup: onion, carrot, cumin, red lentils, lemon at the end.',
    'Roast tray: chickpeas, peppers and feta, 35 minutes at 200 °C.',
    '## Bread',
    'Overnight loaf: 500 g flour, 350 g water, 10 g salt, a pinch of yeast.',
  )
  await prop(recipes, 'icon', '🍲')

  await at('2026-04-27T07:05:00Z')
  const running = await pageOf(
    'Health/Running log',
    `Goal for the year: a half marathon in October. #[${tagHealth}]`,
    '| Week | Distance | Longest |\n| --- | --- | --- |\n| 44 | 24 km | 11 km |\n| 45 | 27 km | 13 km |\n| 46 | 21 km | 9 km |',
    'Shoes changed at 640 km. The next pair is due around new year.',
  )
  await prop(running, 'bookmark', 4)
  await prop(running, 'icon', '🏃')
  await at('2026-05-11T09:00:00Z')
  const projects = await pageOf('Projects', 'What is running now, and what waits for it.')
  await prop(projects, 'status', 'active')
  await prop(projects, 'bookmark', 2)
  await at('2026-05-18T13:20:00Z')
  const meetings = await pageOf(
    'Meetings',
    `Standing agenda for the Monday call lives in [[${projects}]].`,
    'Decisions go on the page they are about, not here.',
  )

  await at('2026-06-01T10:00:00Z')
  await pageOf(
    'Work/1:1 notes',
    `Ask about the hiring plan before the next [[${meetings}|planning call]].`,
    'Feedback: write the summary first, then the detail.',
    `Try pairing on the first client visit. #[${tagClients}]`,
  )

  await at('2026-06-20T16:45:00Z')
  const renovation = await pageOf(
    'Home renovation',
    '## Kitchen',
    'Two quotes in, the third one is promised for Friday.',
    `Paint samples: warm white on the north wall. See [[${recipes}]] for what the new oven has to fit.`,
  )
  await task(renovation, 'Compare the three kitchen quotes', { state: 'DOING', due: '2026-11-27' })
  await task(renovation, 'Book the electrician', { state: 'TODO', due: '2026-12-02' })

  await at('2026-07-08T20:15:00Z')
  const book = await pageOf(
    'Book notes — Thinking in Systems',
    `From the [[${reading}]]. A system is more than the sum of its parts.`,
    '> Remember, always, that everything you know is only a model.',
    `Stocks change slowly, even when flows change suddenly: true of [[${running}|training]] as well. #[${TAG_IDEA}]`,
  )
  await block(reading, `Finished: [[${book}]]`)

  await at('2026-07-30T11:00:00Z')
  const travel = await pageOf(
    'Travel ideas',
    'Lisbon in spring, by train if the night service is back.',
    `A walking week in the Dolomites. Start from the [[${running}]] distances.`,
  )

  await at('2026-08-17T17:30:00Z')
  const meals = await pageOf(
    'Health/Meal plan',
    `Monday: lentil soup from [[${recipes}]].`,
    'Tuesday: leftovers. Wednesday: the roast tray.',
    `Eat earlier on [[${running}|running days]]. #[${tagHealth}]`,
  )

  await at('2026-09-03T09:10:00Z')
  const hiring = await pageOf(
    'Work/Hiring pipeline',
    'Two candidates in the last round, one offer out.',
    `Interview questions are on [[${meetings}]]. #[${TAG_WORK}]`,
  )
  await task(hiring, 'Write back to both candidates', {
    state: 'TODO',
    priority: '2',
    due: '2026-11-26',
    tags: [TAG_WORK],
  })

  await at('2026-09-14T19:00:00Z')
  const budget = await pageOf(
    'Finance/Budget 2027',
    `Set aside the kitchen money first ([[${renovation}]]).`,
    `Trips: one long, two short. [[${travel}]] has the candidates.`,
    '| Line | Month | Year |\n| --- | ---: | ---: |\n| Rent | 1,150 | 13,800 |\n| Food | 420 | 5,040 |\n| Travel | 180 | 2,160 |',
  )

  await at('2026-09-28T08:00:00Z')
  const longTitle = await pageOf(
    'Workshop: writing release notes that people who only skim will still understand',
    `Lead with what changed for the reader. #[${tagClients}]`,
    `Tried the format on [[${projects}]], and it held up.`,
  )
  await prop(longTitle, 'icon', '📝')
  const tmplWeek = await pageOf('Weekly review', '## Went well', '## Stuck', '## Next week')
  await prop(tmplWeek, 'template', 'true')
  const tmplBook = await pageOf('Book notes', '## In one line', '## Quotes', '## What I will try')
  await prop(tmplBook, 'template', 'true')

  await at('2026-10-05T09:00:00Z')
  const roadmap = await pageOf('Product Roadmap Q1')
  await prop(roadmap, 'status', 'active')
  await ipc(page, 'add_tag', { blockId: roadmap, tagId: tagDesign })
  await blocks(
    roadmap,
    '# Goals for the quarter',
    `Ship a **mobile-first** redesign, cut onboarding time in *half*, and make ==sync feel instant==. See [[${projects}]] and [[${meetings}]].`,
  )
  await task(roadmap, 'Audit every screen on a phone', {
    state: 'DOING',
    priority: '1',
    due: '2026-11-27',
    tags: [tagMobile],
  })
  await task(roadmap, 'Define the spacing and type scale tokens', {
    state: 'TODO',
    priority: '2',
    scheduled: '2026-11-25',
    tags: [tagDesign],
  })
  await task(roadmap, 'Write the onboarding checklist', { state: 'TODO', scheduled: '2026-11-23' })
  await task(roadmap, 'Pick the accent colour', { state: 'DONE' })
  await task(roadmap, 'Replace the custom date picker', { state: 'CANCELLED' })
  await task(roadmap, 'Fix the overdue badge colour', {
    state: 'TODO',
    priority: '3',
    due: '2026-11-22',
    tags: [tagUrgent],
  })
  const study = await block(roadmap, 'Usability study')
  await prop(study, 'effort', '1d')
  await prop(study, 'assignee', 'Robin')
  await ipc(page, 'add_tag', { blockId: study, tagId: TAG_WORK })
  await block(roadmap, '## Research notes')
  const themes = await block(roadmap, 'Interviews surfaced three recurring themes:')
  const nav = await block(themes, 'Navigation is hard to discover on small screens')
  await block(nav, 'Most participants never opened the drawer')
  await blocks(
    themes,
    'Dialogs feel cramped; sheets feel native',
    `Typing on the go needs a bigger hit area #[${TAG_IDEA}]`,
  )
  await blocks(
    roadmap,
    '> [!NOTE] Decision\n> Use bottom sheets for every overlay on phones.',
    '> "Simplicity is the ultimate sophistication."',
    '| Screen | Status | Owner |\n| --- | --- | --- |\n| Journal | Reviewed | Ana |\n| Pages | In progress | Sam |\n| Settings | Not started | Lee |',
    '```ts\nexport function spacing(step: number): string {\n  return `${step * 4}px`\n}\n```',
    'Inline math $E = mc^2$ and a [link to the docs](https://example.com).',
    '---',
    '1. First numbered step\n2. Second numbered step',
    'A long paragraph to check line length and rhythm: Agaric keeps every note on your own devices, syncs them over the local network, and lets you outline, link and query your blocks without any cloud account. The interface should make that feel calm and focused rather than busy.',
  )

  for (const [when, toText] of [
    ['2026-10-07T15:30:00Z', 'Usability study with three participants'],
    ['2026-10-12T09:45:00Z', 'Usability study with five participants'],
  ] as const) {
    await at(when)
    await edit(study, toText)
  }
  await prop(roadmap, 'bookmark', 1)
  await prop(roadmap, 'icon', '🚀')
  await at('2026-10-19T14:00:00Z')
  await task(projects, 'Ship the 2.0 release', {
    state: 'TODO',
    priority: '1',
    due: '2026-11-26',
    scheduled: '2026-11-25',
    tags: [TAG_WORK],
  })
  await task(projects, `Close the gaps found in [[${roadmap}|the audit]]`, {
    state: 'DOING',
    priority: '1',
    due: '2026-11-25',
  })
  await task(projects, 'Send the invoice for October', { state: 'TODO', due: '2026-11-24' })
  await task(projects, 'Prepare the demo for the client visit', {
    state: 'TODO',
    priority: '1',
    due: '2026-12-02',
    scheduled: '2026-11-30',
    tags: [tagClients, tagUrgent],
    props: { repeat: 'monthly', effort: '2h', assignee: 'Robin' },
  })
  await block(projects, `Waiting: the [[${budget}]] decides what [[${hiring}]] can offer.`)
  const oldDraft = await pageOf('Old draft', 'A first try at the release announcement.')
  const scratch = await pageOf('Scratch', 'Numbers from the call, copied elsewhere since.')
  await at('2026-11-02T10:20:00Z')
  await trash(oldDraft)

  await at('2026-11-05T08:30:00Z')
  await pageOf(
    '2026-11-05',
    `Kick-off with the new client. Notes in [[${meetings}]]. #[${tagClients}]`,
    'They care about speed more than about features.',
    `Ran 8 km before work, slow and easy. [[${running}]]`,
  )

  await at('2026-11-10T08:45:00Z')
  const nov10 = await pageOf(
    '2026-11-10',
    `Finished the first chapter of the next book on the [[${reading}]].`,
    'Slept badly, kept the afternoon free of calls.',
  )
  await task(nov10, 'Renew the domain', { state: 'DONE', due: '2026-11-12' })
  const views = {
    'Client pages': { type: 'TagOrRef', tag: tagClients },
    'Pages to link': { type: 'Orphan' },
  }
  for (const [name, filter] of Object.entries(views)) {
    // As `encodeSavedView` (`src/lib/saved-views.ts`) writes it.
    const view = JSON.stringify({ kind: 'pages', sort: 'recently-modified', filters: [filter] })
    await prop(await pageOf(name), 'saved_view', `v1:${Buffer.from(view).toString('base64url')}`)
  }

  await at('2026-11-13T18:00:00Z')
  await pageOf(
    '2026-11-13',
    `Third quote for the kitchen arrived, far above the other two. [[${renovation}]]`,
    'Call back on Monday before deciding.',
    `Idea: a small print view for the weekly review. #[${TAG_IDEA}]`,
  )

  await at('2026-11-17T08:20:00Z')
  await trash(scratch)
  const nov17 = await pageOf(
    '2026-11-17',
    `Planning call. The quarter's goals are on [[${roadmap}]].`,
    'Robin takes the usability study, I take the audit.',
    `Cooked from the [[${meals}]] all week, so no takeaway.`,
  )
  await task(nov17, 'Send the workshop notes round', { state: 'DONE', due: '2026-11-18' })

  await at('2026-11-20T17:10:00Z')
  await pageOf(
    '2026-11-20',
    `Rewrote the introduction of [[${longTitle}]].`,
    'Quiet Friday. Two hours on the date picker, then a walk.',
  )

  await at('2026-11-24T08:15:00Z')
  const nov24 = await pageOf(
    '2026-11-24',
    `Reviewed the phone screens with Ana. Most of [[${roadmap}]] is on track.`,
    'The drawer is still hard to find.',
    `Read forty pages of [[${book}|Meadows]] on the train.`,
  )
  const dropped = await block(nov24, 'Ask whether the old exporter can go')
  await at('2026-11-24T17:40:00Z')
  await trash(dropped)

  await at('2026-11-25T07:50:00Z')
  await pageOf(
    '2026-11-26',
    'Demo at 14:00, bring the adapter.',
    `Dinner with Sam, something from [[${recipes}]].`,
  )
  const dec1 = await pageOf('2026-12-01', 'Client visit, train at 8:12.')
  await task(dec1, 'Print the tickets', { state: 'TODO', due: '2026-11-30' })

  // Today's page is the mock's: the app has it open, and shows no date for it.
  const today = SEED_IDS.PAGE_DAILY
  await at('2026-11-25T08:05:00Z')
  await edit(SEED_IDS.BLOCK_DAILY_1, `Morning call moved to ten. Agenda in [[${meetings}]].`)
  await task(today, 'Water the plants', {
    state: 'TODO',
    due: '2026-11-25',
    props: { repeat: 'weekly' },
  })
  await at('2026-11-25T08:50:00Z')
  await block(today, `Look over [[${roadmap}]] before Friday. #[${TAG_WORK}]`)
  await at('2026-11-25T09:10:00Z')
  await edit(SEED_IDS.BLOCK_DAILY_2, 'Slow start, then two clear hours before lunch.')

  await seeded(page)
}

/** Ends a seed: back to now, and the app rereads what it holds, as after an agent's writes. */
export async function seeded(page: Page): Promise<void> {
  await page.clock.setFixedTime(NOW)
  await settleBackend(page)
  await emitMockEvent(page, 'blocks:changed', {})
}
