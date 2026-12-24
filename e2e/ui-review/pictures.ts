/**
 * The README's pictures (`docs/screenshots/`) and the stores', taken again
 * with `just pictures`. Each is one entry here: its window and look, and what
 * is on it. `scripts/ui-review.mjs` puts `<name>.png` where it belongs.
 */

import { readFileSync } from 'node:fs'

import { expect, type Page } from '@playwright/test'

import { SEED_IDS } from '@/lib/tauri-mock/seed'

import { ipc, navigateToView } from '../helpers'
import { goToPage, type JournalMode, journalMode, type Scene } from './app'
import { demo } from './demo'
import { seeded, writer } from './seed'
import type { SetName } from './sets'

interface Picture {
  name: string
  set: SetName
  open: (scene: Scene) => Promise<unknown>
}

const journal =
  (mode: JournalMode) =>
  ({ page, layout }: Scene) =>
    journalMode(page, layout, mode)

const garden = ({ page, layout }: Scene) => goToPage(page, layout, 'Kitchen garden')

/** Tasks enough for seven columns, more than fit beside the day's notes. */
async function fullWeek(scene: Scene): Promise<void> {
  const { page } = scene
  const { pageOf, task } = writer(page)
  const todo = await pageOf('House')
  for (const [content, due, priority] of [
    ['Water the house plants', '2026-11-25'],
    ['Buy twine and labels', '2026-11-25', '3'],
    ['Post the parcel to Ana', '2026-11-26'],
    ['Pick up the bread flour', '2026-11-27'],
    ['Call the guesthouse', '2026-11-27', '2'],
    ['Bring a bucket for compost', '2026-11-28'],
    ['Oil the garden tools', '2026-11-28', '3'],
    ['Write to Dad', '2026-11-29'],
    ['Plan the week', '2026-11-29'],
  ] as const) {
    await task(todo, content, { state: 'TODO', due, ...(priority && { priority }) })
  }
  await seeded(page)
  await journal('Week')(scene)
}

async function search({ page }: Scene): Promise<void> {
  await navigateToView(page, 'Search')
  const box = page.getByRole('combobox', { name: 'Search blocks' })
  await box.fill('garden')
  await box.press('Enter')
  await expect(page.getByText(/matches in/)).toBeVisible()
  await box.blur()
}

async function graph({ page }: Scene): Promise<void> {
  await navigateToView(page, 'Graph')
  await expect(page.getByTestId('graph-svg')).toBeVisible()
}

/** The day in Fly agaric, light, and past a slanted cut, between the notes and the tasks, in Foxfire, dark. */
async function looks(scene: Scene): Promise<void> {
  const { page } = scene
  await journal('Day')(scene)
  await expect(page.getByRole('button', { name: 'Add block' }).first()).toBeVisible()
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  const light = (await page.screenshot({ animations: 'disabled' })).toString('base64')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.evaluate((png) => {
    localStorage.setItem('agaric:look', 'foxfire')
    window.dispatchEvent(new StorageEvent('storage', { key: 'agaric:look', newValue: 'foxfire' }))
    const cover = document.createElement('img')
    cover.src = `data:image/png;base64,${png}`
    cover.style.cssText =
      'position:fixed;inset:0;z-index:99999;width:100vw;max-width:none;clip-path:polygon(0 0,72% 0,66% 100%,0 100%)'
    document.body.append(cover)
  }, light)
  await expect(page.locator('html[data-look="foxfire"].dark')).toBeAttached()
}

/** The day's picture on the look's own paper, beside the name and what `snapcraft.yaml` says it is. */
async function banner(scene: Scene): Promise<void> {
  const { page } = scene
  await journal('Day')(scene)
  await expect(page.getByRole('button', { name: 'Add block' }).first()).toBeVisible()
  await page.mouse.move(0, 0)
  const window = (await page.screenshot({ animations: 'disabled' })).toString('base64')
  await page.setViewportSize({ width: 1440, height: 480 })
  const logo = readFileSync('src-tauri/icons/icon.png').toString('base64')
  await page.evaluate(
    ({ app, icon }) => {
      const cover = document.createElement('div')
      cover.style.cssText =
        'position:fixed;inset:0;z-index:99999;overflow:hidden;background:var(--sidebar);color:var(--foreground)'
      cover.innerHTML = `
        <img src="data:image/png;base64,${icon}" style="position:absolute;left:80px;top:152px;width:176px">
        <div style="position:absolute;left:296px;top:144px;width:420px;font-family:var(--font-literata)">
          <div style="font-size:88px;font-weight:700;line-height:1">Agaric</div>
          <div style="margin-top:24px;font-size:26px;line-height:1.35;text-wrap:balance">Notes, a daily journal and tasks, kept on your own devices</div>
        </div>
        <img src="data:image/png;base64,${app}" style="position:absolute;left:744px;top:46px;width:860px;max-width:none;border-radius:10px;box-shadow:0 12px 48px rgb(60 40 20 / 28%)">`
      document.body.append(cover)
    },
    { app: window, icon: logo },
  )
}

export const PICTURES: Record<'readme' | 'appimagehub' | 'stores', readonly Picture[]> = {
  readme: [
    { name: 'desktop-day', set: 'readme-light', open: journal('Day') },
    { name: 'desktop-week', set: 'readme-wide-light', open: fullWeek },
    { name: 'desktop-looks', set: 'readme-fly-agaric-light', open: looks },
    { name: 'desktop-page', set: 'readme-dark', open: garden },
    { name: 'phone-day', set: 'readme-phone-light', open: journal('Day') },
    { name: 'phone-agenda', set: 'readme-phone-dark', open: journal('Agenda') },
    { name: 'phone-page', set: 'readme-phone-solarized-light', open: garden },
    { name: 'phone-search', set: 'readme-phone-dracula', open: search },
  ],
  appimagehub: [
    { name: 'journal', set: 'appimagehub-wide-light', open: journal('Day') },
    { name: 'page', set: 'appimagehub-dark', open: garden },
    { name: 'agenda', set: 'appimagehub-light', open: journal('Agenda') },
    { name: 'week', set: 'appimagehub-wide-light', open: fullWeek },
  ],
  // The Snap Store and the Microsoft Store: uploaded by hand, so not kept here.
  stores: [
    { name: 'day', set: 'store-light', open: journal('Day') },
    { name: 'week', set: 'store-wide-light', open: fullWeek },
    { name: 'month', set: 'store-dark', open: journal('Month') },
    { name: 'agenda', set: 'store-dark', open: journal('Agenda') },
    { name: 'graph', set: 'store-dark', open: graph },
    { name: 'page', set: 'store-dark', open: garden },
    { name: 'search', set: 'store-dracula', open: search },
    { name: 'looks', set: 'store-fly-agaric-light', open: looks },
    { name: 'banner', set: 'banner-light', open: banner },
    { name: 'demo', set: 'demo-light', open: demo },
  ],
}

export async function pictures(scene: Scene): Promise<void> {
  await seedGarden(scene.page, scene.set !== 'demo-light')
  if (scene.set === 'demo-light') return demo(scene)
  for (const { name, set, open } of Object.values(PICTURES).flat()) {
    if (set === scene.set) await scene.shot(name, () => open(scene))
  }
}

/**
 * A month of one person's notes, in place of the mock's: a kitchen garden, a
 * trip to Lisbon and a reading list. Written in time order, as `seedShowcase`.
 * Without the `evening`, today's page ends where the demo's window does.
 */
async function seedGarden(page: Page, evening: boolean): Promise<void> {
  const { at, tag, block, blocks, pageOf, prop, task, trash } = writer(page)
  const today = SEED_IDS.PAGE_DAILY
  // A page takes its blocks along. The app has today's open, so only its blocks go.
  const mock = Object.entries(SEED_IDS)
    .filter(([key, id]) => /^(PAGE|TAG|BLOCK_DAILY)_/.test(key) && id !== today)
    .map(([, id]) => id)
  await at('2026-10-04T09:00:00Z')
  for (const id of mock) await trash(id)
  await ipc(page, 'purge_blocks_by_ids', { blockIds: mock })

  const gardenTag = await tag('garden')
  const travel = await tag('travel')
  const reading = await tag('reading')
  const home = await tag('home')

  const maya = await pageOf('Maya Okafor', 'Runs the community garden on Elm Street')
  const soil = await pageOf(
    'Soil and compost',
    'Two parts brown to one part green, and turn it every fortnight.',
    'Leaf mould from last autumn is ready: dark, crumbly, smells of the woods.',
  )
  const seeds = await pageOf(
    'Seed list',
    `Tomato *Black Cherry*, saved from the plants [[${maya}]] gave me.`,
    `Climbing bean *Blauhilde*, basil, marigold. All start in leaf mould, see [[${soil}]].`,
  )
  const beds = await pageOf('Kitchen garden')
  await prop(beds, 'icon', '🥕')
  await prop(beds, 'bookmark', 1)
  await ipc(page, 'add_tag', { blockId: beds, tagId: gardenTag })

  await at('2026-10-11T10:00:00Z')
  const lisbon = await pageOf('Lisbon trip', '## Six days in March')
  await prop(lisbon, 'icon', '🚋')
  await prop(lisbon, 'bookmark', 2)
  const books = await pageOf('Reading list', '## This winter')
  await prop(books, 'icon', '📚')
  await prop(books, 'bookmark', 3)
  const porto = await pageOf(
    'Porto',
    `Two nights at the end of the [[${lisbon}]]. The slow train follows the coast.`,
  )

  const plan = await block(beds, '## Beds for spring')
  const first = await block(plan, 'Bed 1: tomatoes, basil and marigolds')
  await block(first, `Seeds are on the [[${seeds}]]`)
  await blocks(plan, 'Bed 2: climbing beans, lettuce below', 'Bed 3: garlic, lifts in July')
  const jobs = await block(beds, '## Jobs')
  await task(jobs, 'Build the trellis for bed 2', {
    state: 'DOING',
    scheduled: '2026-11-28',
    tags: [gardenTag],
  })
  await task(jobs, 'Order seed potatoes', {
    state: 'TODO',
    priority: '2',
    due: '2026-11-27',
    tags: [gardenTag],
  })
  await task(jobs, 'Wrap the fig before the frost', {
    state: 'TODO',
    priority: '1',
    due: '2026-11-26',
    tags: [gardenTag],
  })
  await task(jobs, 'Turn the compost heap', { state: 'DONE' })
  await blocks(
    beds,
    `[[${maya}]] starts tomatoes indoors in March and hardens them off in April.`,
    '> [!TIP] Two buckets of compost a bed, before Christmas.',
    '| Sow | Where | From |\n| --- | --- | --- |\n| Tomatoes | Windowsill | March |\n| Beans | Bed 2 | May |',
  )

  await task(lisbon, 'Book the train to Porto', {
    state: 'TODO',
    priority: '1',
    due: '2026-11-26',
    tags: [travel],
  })
  await task(lisbon, 'Reserve a table at the fado house', {
    state: 'TODO',
    scheduled: '2026-12-03',
    tags: [travel],
  })
  await blocks(
    lisbon,
    `Tram 28 early, before the queues. Then north to [[${porto}]].`,
    `For the train: something from the [[${books}]].`,
  )
  await task(books, 'Braiding Sweetgrass', { state: 'DOING', tags: [reading] })
  await task(books, 'Lend Maya the pruning book', {
    state: 'TODO',
    due: '2026-11-29',
    tags: [reading],
  })
  await blocks(books, 'The Overstory', 'The Living Mountain', `A library book on [[${soil}]]`)

  const day = async (date: string, ...lines: string[]) => {
    await at(`${date}T19:00:00Z`)
    return pageOf(date, ...lines)
  }
  await day('2026-11-01', `Last tomatoes in. Seeds drying for the [[${seeds}]].`)
  await day('2026-11-02', 'Back to work. Leek soup.')
  await day('2026-11-03', 'First frost on the shed roof.')
  await day('2026-11-05', 'Tulips in by the gate, forty of them.')
  await day('2026-11-06', 'Dinner at Ana’s, home late.')
  await day('2026-11-07', `Leaves into the cage for [[${soil}]].`)
  await day('2026-11-08', 'Long walk, soup after.')
  await day('2026-11-10', `Flights booked for the [[${lisbon}]]!`)
  await day('2026-11-11', 'Rain all day. Sorted the seed tin.')
  await day('2026-11-13', 'Mended the shed door at last.')
  await day('2026-11-14', `Seed swap with [[${maya}]].`)
  await day('2026-11-15', 'Baked with the last squash.')
  await day('2026-11-16', 'Dentist, all fine.')
  await day('2026-11-17', `Started *Braiding Sweetgrass*, from the [[${books}]].`)
  await day('2026-11-19', 'Found a guesthouse in Alfama.')
  await day('2026-11-20', 'Early night, forty pages.')
  await day('2026-11-21', 'Turned the compost, still warm inside.')
  await day('2026-11-22', 'Pruned the apple with Dad.')
  const monday = await day(
    '2026-11-23',
    `Measured bed 2 for the trellis in the [[${beds}]].`,
    'Two metres high, hazel poles from the allotment.',
  )
  await task(monday, 'Pick up the hazel poles', { state: 'DONE', due: '2026-11-23' })
  const tuesday = await day(
    '2026-11-24',
    'Library after work, then forty pages on the sofa.',
    `Alfama or Graça for the [[${lisbon}]]? Graça is quieter.`,
  )
  await task(tuesday, 'Renew the passport', {
    state: 'TODO',
    priority: '1',
    due: '2026-11-24',
    tags: [travel],
  })
  await at('2026-11-25T07:00:00Z')
  await pageOf('2026-11-26', `Dinner with [[${maya}]] at seven, bring the squash bread.`)
  await pageOf('2026-11-27', 'Half day. Seed catalogue and a pot of tea.')
  await pageOf('2026-11-28', 'Allotment open morning, compost swap at ten.')
  await pageOf('2026-11-29', 'Slow morning, then the paper.')
  await pageOf('2026-11-30', 'Chimney sweep between nine and noon.')

  await at('2026-11-25T08:40:00Z')
  await block(
    today,
    `Planned the week: bookings for the [[${lisbon}]] and the spring beds in the [[${beds}]].`,
  )
  const call = await block(today, `Call with [[${maya}]] about the community garden`)
  await blocks(
    call,
    'She starts tomatoes indoors in March and hardens them off in April',
    `Compost swap on Saturdays, see [[${soil}]]`,
  )
  await task(today, 'Draft the garden layout', {
    state: 'DOING',
    scheduled: '2026-11-25',
    tags: [gardenTag],
  })
  await task(today, 'Pay the electricity bill', {
    state: 'TODO',
    priority: '2',
    due: '2026-11-25',
    tags: [home],
  })
  await task(today, 'Return the library books', { state: 'DONE', due: '2026-11-25' })
  if (evening) {
    await block(today, '## Evening')
    await blocks(
      today,
      `Two more chapters of *Braiding Sweetgrass*. The part about the three sisters belongs in bed 2: beans, squash and corn hold each other up. Something to try in May.`,
      '> All flourishing is mutual.',
      `Ask [[${maya}]] for squash seeds. #[${gardenTag}]`,
    )
  }
  await seeded(page)
}
