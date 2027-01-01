/**
 * A Notion export through the folder import's units: the pages' own names, the
 * links and relations between them, its database tables and its markup.
 */

import { describe, expect, it } from 'vitest'

import {
  indexVaultFiles,
  isNotionPick,
  mdFilesToUnits,
  type VaultEntry,
  skippedFiles,
} from '@/lib/vault-import'

/** A 32-digit id no other name has. */
const id = (name: string) =>
  Array.from(name)
    .map((c) => (c.codePointAt(0) as number).toString(16).padStart(2, '0'))
    .join('')
    .slice(-32)
    .padStart(32, '0')

/** A link destination as Notion encodes it, parentheses as they are. */
const enc = (path: string) => path.split('/').map(encodeURIComponent).join('/')

/** The files of an export, by path below the picked folder. */
function exported(files: Record<string, string>): VaultEntry[] {
  return Object.entries(files).map(([path, text]) => {
    const file = new File([text], path.slice(path.lastIndexOf('/') + 1))
    Object.defineProperty(file, 'webkitRelativePath', { value: `Export/${path}` })
    return file
  })
}

/** What each page of `files` loads, by the path it imports as. */
async function load(files: Record<string, string>) {
  const picked = exported(files)
  expect(isNotionPick(picked)).toBe(true)
  const units = mdFilesToUnits(picked, indexVaultFiles(picked), true)
  const notes = await Promise.all(
    units.map(async (unit) => {
      const merges = await (typeof unit.merges === 'function' ? unit.merges() : unit.merges)
      return Object.assign(await unit.load(), { merges })
    }),
  )
  for (const note of notes) expect(note.merges).toBe(note.path)
  return new Map(notes.map((note) => [note.path, note]))
}

const TRIP = `Trip 2027 Oslo & Bergen ${id('trip')}`
const PACK = `Packing ${id('pack')}`

describe("a Notion page's own name", () => {
  it('is its heading where the file has it shortened or without its signs, also for its folder and links', async () => {
    const notes = await load({
      [`Home ${id('home')}.md`]: `# Home\n\nSee [the trip](${enc(`${TRIP}.md`)}) and [Packing](${enc(`${TRIP}/${PACK}.md`)}).`,
      [`${TRIP}.md`]: `# Trip 2027: Oslo & Bergen\n\nBy train. [Packing](${enc(`${TRIP}/${PACK}.md`)})`,
      [`${TRIP}/${PACK}.md`]: `# Packing: in/out\n\nBack to [the trip](${enc(`../${TRIP}.md`)}).`,
    })

    expect([...notes.keys()]).toEqual([
      'Home.md',
      'Trip 2027: Oslo & Bergen.md',
      'Trip 2027: Oslo & Bergen/Packing: in\u2215out.md',
    ])
    // The backend reads each from the folder of the linking page's title.
    expect(notes.get('Home.md')?.content).toBe(
      'See [the trip](./Trip%202027%3A%20Oslo%20%26%20Bergen.md) and [Packing](./Trip%202027%3A%20Oslo%20%26%20Bergen/Packing%3A%20in%E2%88%95out.md).',
    )
    expect(notes.get('Trip 2027: Oslo & Bergen/Packing: in\u2215out.md')?.content).toBe(
      'Back to [the trip](../Trip%202027%3A%20Oslo%20%26%20Bergen.md).',
    )
  })

  it('names a folder without an id too, and tells two pages of one short name apart by their ids', async () => {
    const notes = await load({
      [`Long wor ${id('long')}.md`]: '# Long word\n\nx',
      [`Long wor/Child ${id('child')}.md`]: '# Child\n\nx',
      [`Same ${id('a')}.md`]: '# Same: one\n\nx',
      [`Same ${id('b')}.md`]: '# Same: two\n\nx',
      [`Same ${id('b')}/Leaf ${id('leaf')}.md`]: '# Leaf\n\nx',
      [`Same/Lost ${id('lost')}.md`]: '# Lost\n\nx',
    })

    expect([...notes.keys()]).toEqual([
      'Long word.md',
      'Long word/Child.md',
      'Same: one.md',
      'Same: two.md',
      'Same: two/Leaf.md',
      'Same/Lost.md',
    ])
  })

  it.each(['Plan [draft]', 'Plan | draft', 'Plan #draft'])(
    'stays the file name beside the heading %s, which no link can name',
    async (heading) => {
      const notes = await load({ [`Plan draft ${id('plan')}.md`]: `# ${heading}\n\nx` })

      expect(notes.get('Plan draft.md')?.content).toBe(`# ${heading}\n\nx`)
    },
  )

  it('stays the file name without a heading', async () => {
    const notes = await load({
      [`Bare ${id('bare')}.md`]: 'x',
    })

    expect(notes.get('Bare.md')?.content).toBe('x')
  })

  it('ships a picture where its page is, so two of one name stay apart', async () => {
    const notes = await load({
      [`${TRIP}.md`]: `# Trip 2027: Oslo & Bergen\n\n![a](${enc(`${TRIP}/image.png`)})`,
      [`${TRIP}/${PACK}.md`]: `# Packing\n\n![a](${enc(`${PACK}/image.png`)})\n![b](${enc('Other/image.png')})`,
      [`${TRIP}/image.png`]: 'trip',
      [`${TRIP}/${PACK}/image.png`]: 'pack',
      [`${TRIP}/Other/image.png`]: 'other',
    })

    // The backend reads `![a](<ref>)` from the folder of the page's title.
    const shipped = notes.get('Trip 2027: Oslo & Bergen/Packing.md')
    expect(shipped?.vaultFiles?.map((file) => [file.path, atob(file.bytes as string)])).toEqual([
      [`Trip 2027: Oslo & Bergen/${PACK}/image.png`, 'pack'],
      ['Trip 2027: Oslo & Bergen/Other/image.png', 'other'],
    ])
    expect(shipped?.attached).toEqual([`${TRIP}/${PACK}/image.png`, `${TRIP}/Other/image.png`])
  })
})

describe('a Notion relation', () => {
  const BAKERY = `Clients/Bakery (old) ${id('bakery')}.md`
  const CAFE = `Clients/Café, Rua 1 ${id('cafe')}.md`
  const bakery = `Bakery (old) (${enc(`../${BAKERY}`)})`
  const cafe = `Café, Rua 1 (${enc(`../${CAFE}`)})`
  const clients = { [BAKERY]: '# Bakery (old)\n\nx', [CAFE]: '# Café, Rua 1\n\nx' }

  it('links its pages, as a property of page references', async () => {
    const notes = await load({
      ...clients,
      [`Tasks/Bread ${id('bread')}.md`]: `# Bread\n\nClient: ${bakery}, ${cafe}\nStatus: Done\n\nx`,
      [`Tasks/Cake ${id('cake')}.md`]: `# Cake\n\nClient: ${cafe}\n\nx`,
      [`Tasks/None ${id('none')}.md`]: '# None\n\nClient: \nStatus: Done\n\nx',
    })

    const bread = notes.get('Tasks/Bread.md')
    expect(bread?.content).toBe(
      'client:: [[Clients/Bakery (old)]], [[Clients/Café, Rua 1]]\nstatus:: Done\n\nx',
    )
    expect(bread?.typedKeys).toEqual([{ key: 'client', type: 'ref' }])
    // Named to the backend, which makes a page the run has not reached yet.
    expect(bread?.vaultNotes).toEqual(['Clients/Bakery (old).md', 'Clients/Café, Rua 1.md'])
    expect(notes.get('Tasks/None.md')?.typedKeys).toEqual([])
  })

  it.each([
    ['text on another page', 'by phone'],
    ['a page outside the export', `Gone (${enc(`../Clients/Gone ${id('gone')}.md`)})`],
    ['a page Notion links on the web', 'Gone (https://www.notion.so/Gone-0123)'],
  ])('stays as written when the column also holds %s', async (_, other) => {
    const notes = await load({
      ...clients,
      [`Tasks/Bread ${id('bread')}.md`]: `# Bread\n\nClient: ${bakery}\n\nx`,
      [`Tasks/Cake ${id('cake')}.md`]: `# Cake\n\nClient: ${other}\n\nx`,
    })

    expect(notes.get('Tasks/Bread.md')?.content).toBe(`client:: ${bakery}\n\nx`)
    expect(notes.get('Tasks/Cake.md')?.content).toBe(`client:: ${other}\n\nx`)
    expect(notes.get('Tasks/Bread.md')?.typedKeys).toEqual([])
  })
})

describe('a Notion relation to one of two pages of one title', () => {
  it('stays as written, since a link by title leads to the other', async () => {
    const [first, second] = ['a', 'b'].map((n) => `Meetings/Weekly sync ${id(n)}.md`) as [
      string,
      string,
    ]
    const value = `Weekly sync (${enc(`../${second}`)})`
    const notes = await load({
      [first]: '# Weekly sync\n\n15 December',
      [second]: '# weekly sync\n\n22 December',
      [`Tasks/Bread ${id('bread')}.md`]: `# Bread\n\nMeeting: ${value}\n\nx`,
    })

    expect(notes.get('Tasks/Bread.md')?.content).toBe(`meeting:: ${value}\n\nx`)
    expect(notes.get('Tasks/Bread.md')?.typedKeys).toEqual([])
  })
})

describe('a Notion relation called Tags', () => {
  it('tags the page, and declares no property', async () => {
    const work = `Topics/work ${id('work')}.md`
    const notes = await load({
      [work]: '# work\n\nx',
      [`Bread ${id('bread')}.md`]: `# Bread\n\nTags: work (${enc(work)})\n\nx`,
    })

    expect(notes.get('Bread.md')?.content).toBe('tags:: [[Topics/work]]\n\nx')
    expect(notes.get('Bread.md')?.typedKeys).toEqual([])
  })
})

describe('a Notion database', () => {
  const DB = `Tasks ${id('db')}`
  const files = (folder: string) => ({
    [`Home ${id('home')}.md`]: `# Home\n\nBefore\n\n[Tasks](${enc(`Home/${DB}.csv`)})\n\nAfter`,
    [`Home/${DB}.csv`]: 'Name\nBread',
    [`Home/${DB}_all.csv`]: 'Name\nBread',
    [`Home/${folder}/Bread ${id('bread')}.md`]: '# Bread\n\nStatus: Done\n\nx',
  })

  it.each(['Tasks', DB])(
    'is a query of the pages in its folder %s, and not a skipped file',
    async (folder) => {
      const notes = await load(files(folder))

      const home = notes.get('Home.md')
      expect(home?.content).toBe(
        'Before\n\nTasks\n\n{{query path:"Home/Tasks/*" not-path:"Home/Tasks/*/*" block-type:page table:true}}\n\nAfter',
      )
      expect(home?.vaultFiles).toBeNull()
      expect(skippedFiles(exported(files(folder)), true, new Set(home?.attached))).toEqual({
        other: 0,
        databases: 0,
        zips: 0,
      })
    },
  )

  it('stays a link to its table without rows, in a sentence, or in a folder no search can name', async () => {
    const link = `[Tasks](${enc(`${DB}.csv`)})`
    const braces = `[Tasks](${enc(`{x}/${DB}.csv`)})`
    const notes = await load({
      [`Home ${id('home')}.md`]: `# Home\n\nSee ${link} below.\n\n${link}\n\n${braces}`,
      [`${DB}.csv`]: 'Name',
      [`{x}/${DB}.csv`]: 'Name',
      [`{x}/Tasks/Bread ${id('bread')}.md`]: '# Bread\n\nx',
    })

    const home = notes.get('Home.md')
    expect(home?.content).toBe(`See ${link} below.\n\n${link}\n\n${braces}`)
    expect(home?.attached).toEqual([`${DB}.csv`, `{x}/${DB}.csv`])
  })
})

describe("Notion's markup", () => {
  const body = async (text: string) => {
    const notes = await load({ [`Page ${id('page')}.md`]: `# Page\n\n${text}` })
    return notes.get('Page.md')?.content
  }

  it.each([
    [
      'an emoji of its own line',
      '<aside>\n👋\n\nWelcome, Ana.\n\nMore\n\n</aside>',
      '👋 Welcome, Ana.',
    ],
    [
      "one of Notion's icons",
      '<aside>\n<img src="https://www.notion.so/icons/bell_gray.svg" alt="bell" width="40px" />\n\nWelcome, Ana.\n\nMore\n\n</aside>',
      'Welcome, Ana.',
    ],
  ])('puts a callout with %s on one line with its text', async (_, aside, first) => {
    expect(await body(aside)).toBe(`> [!note] ${first}\n>\n> More`)
  })

  it.each([
    '### Heading\ntext',
    '- one\n- two',
    '- [ ] one',
    '1. one',
    '> quote',
    '| a |\n| - |',
    '```\ncode\n```',
    '---',
  ])('leaves the emoji of a callout above %j', async (inner) => {
    const quoted = inner.split('\n').map((line) => `> ${line}`)
    expect(await body(`<aside>\n💡\n\n${inner}\n</aside>`)).toBe(
      ['> [!note] 💡', '>', ...quoted].join('\n'),
    )
  })

  it('puts the emoji of a callout before bold text', async () => {
    expect(await body('<aside>\n💡\n\n**Note:** hi\n</aside>')).toBe('> [!note] 💡 **Note:** hi')
  })

  it('keeps a picture and an emoji alone in a callout', async () => {
    const image = '<img src="https://example.com/a.png" />'
    expect(await body(`<aside>\n${image}\nText\n</aside>`)).toBe(`> [!note] ${image}\n> Text`)
    expect(await body('<aside>\n👋\n</aside>')).toBe('> [!note] 👋')
  })

  it('takes the second space after a to-do marker, but not in code', async () => {
    expect(await body('- [ ]  Call\n    - [x]  Paid\n\n```\n- [ ]  code\n```')).toBe(
      '- [ ] Call\n    - [x] Paid\n\n```\n- [ ]  code\n```',
    )
  })

  it('reads a quote nested thirty deep at once', async () => {
    const nested = `${'> '.repeat(30)}text`
    const start = performance.now()
    expect(await body(nested)).toBe(nested)
    // Seconds, doubled by each level more, where the to-do pattern can split `> ` two ways.
    expect(performance.now() - start).toBeLessThan(1000)
  })

  it('reads the day a page was `Created at` as its `created`, and keeps other text under that name', async () => {
    expect(await body('Created at: November 3, 2026 10:12 AM\nOwner: Ann\n\nx')).toBe(
      'created:: 2026-11-03\nowner:: Ann\n\nx',
    )
    // Text, not a date, as an Evernote note's: a date would refuse its time.
    const created = await load({ [`A ${id('a')}.md`]: '# A\n\nCreated at: November 3, 2026\n\nx' })
    expect(created.get('A.md')?.typedKeys).toEqual([])
    expect(await body('Created at: the lake\nOwner: Ann\n\nx')).toBe(
      'owner:: Ann\n\nCreated at: the lake\n\nx',
    )
  })
})
