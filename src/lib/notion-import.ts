/**
 * Notion's Markdown export as the Markdown a folder import reads.
 *
 * Notion names every page file and folder `Title <32-hex id>`, links pages by
 * those names, opens a page with its title as `# Title`, writes a database
 * row's properties as `Key: value` lines under it, a date in English words, and
 * keeps callouts and toggles as HTML. Each becomes what the importer already
 * reads: the title without its id, `key:: value` page properties,
 * `> [!note]` callouts, a relation as links to its pages, and a link to a
 * database's table as a query of its rows, which are pages of the export.
 * Agaric stores no toggle, so a toggle is a callout titled by its summary.
 */

import { sanitizeNoteTitleToFilename } from '@/lib/enex-import'
import { FOLDED_RESERVED_KEYS, foldPropertyKey } from '@/lib/inline-property-parse'
import { KEYS_WITH_A_MEANING } from '@/lib/logseq-import'
import { isOneEmoji } from '@/lib/page-icons'

/** The id Notion appends to a file or folder name, before any extension. */
const NAME_ID_RE = / [0-9a-f]{32}(?=(?:\.[^./]*)?$)/

/** The id inside a percent-encoded link destination, before `.md` or a `/`. */
const LINK_ID_RE = /%20[0-9a-f]{32}(?=\.md$|\/)/g

/** A link's destination, whose name may hold a pair of parentheses. */
const DEST = String.raw`(?:[^()\s]|\([^()\s]*\))+`

/** A link to a `.md` file: group 1 is its destination. */
const MD_LINK_DEST_RE = new RegExp(String.raw`\]\((${DEST}\.md)\)`, 'g')

/** A line that is only a link to a database's table: its text, then its destination without `.csv`. */
const TABLE_LINK_RE = new RegExp(String.raw`^\[([^\]]*)\]\((${DEST})\.csv\)\s*$`)

/** One page of a relation's value, `Name (path.md)`: group 1 is its path. */
const RELATED_RE = new RegExp(String.raw`(?:^|, ).+? \((${DEST}\.md)\)(?=, |$)`, 'y')

/** A to-do's marker, after which Notion writes two spaces. */
const TODO_RE = /^((?:> ?|\s)*- \[[ x]\]) {2,}(?=\S)/

/** The image Notion writes for one of its own icons. */
const NOTION_ICON_RE = /<img\b[^>]*\bsrc="https:\/\/(?:www\.)?notion\.so\/icons\/[^>]*>/g

/** A `Key: value` property line Notion writes under a page title: any name, and maybe no value. */
const PROPERTY_LINE_RE = /^([^:]{1,64}):(?: (.*))?$/u

/**
 * A line that opens as Markdown does, a list item, a quote, a heading, a table
 * or styled text, or has a link or an image before or around its first colon.
 */
const MARKDOWN_LINE_RE = /^(?:(?:[-+]|#{1,6}|\d+[.)])\s|[>|<[`~*_]|[^:]*(?:\[[^\]:]*:|\]\())/

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

/** A date as Notion writes one, `December 30, 2026`: group 4 is its time, with any time zone. */
const DATE_RE = new RegExp(
  `^(${MONTHS.join('|')}) (\\d{1,2}), (\\d{4})( \\d{1,2}:\\d{2}(?: [AP]M)?(?: \\([^)]*\\))?)?$`,
)

/** An opening `<aside>` or `<details>` on its own line, after any indent. */
const HTML_OPEN_RE = /^(\s*)<(aside|details)>(.*)$/

const SUMMARY_RE = /^\s*<summary>(.*?)<\/summary>\s*$/

/** A code fence's opening run, after any indent. */
const FENCE_RE = /^\s*(`{3,}|~{3,})/

/**
 * Whether the picked `.md` file names read as a Notion export: most carry the
 * id suffix, so a plain folder with one such name is left alone.
 */
export function isNotionExport(mdNames: readonly string[]): boolean {
  const named = mdNames.filter((name) => / [0-9a-f]{32}\.md$/.test(name)).length
  return named * 2 > mdNames.length
}

/** `path` with Notion's id taken off each of its segments. */
export function stripNotionIds(path: string): string {
  return path
    .split('/')
    .map((segment) => segment.replace(NAME_ID_RE, ''))
    .join('/')
}

/** The pages of an export by their paths in it, as the links between them name them. */
export interface NotionPick {
  /** Whether a page of the export is at `path`. */
  holds: (path: string) => boolean
  /** The title a page or a folder at `path`, without extension, imports as. */
  title: (path: string) => string
  /** Whether one page of the export alone has `title`, so that a `[[link]]` leads to it. */
  isOnlyOne: (title: string) => boolean
  /** Whether a page of the export is somewhere in `folder`. */
  holdsFolder: (folder: string) => boolean
  /** The property keys that hold nothing but relations to pages of the export. */
  refKeys: ReadonlySet<string>
}

/** What a `[[link]]` reads as its end, its label or its anchor: it cannot name a title with one. */
const NO_LINK_TITLE_RE = /[[\]|#]/

const withoutMd = (path: string): string => path.slice(0, -'.md'.length)

/** `text`'s letters and digits: what Notion keeps of a title in a file name. */
const lettersOf = (text: string): string =>
  text.normalize('NFC').replace(/[^\p{L}\p{N}\p{M}]+/gu, '')

/**
 * The name of the page whose file is called `name` without its id: its heading,
 * which Notion shortens and takes the signs out of for the file, one namespace
 * level as a title of an Evernote note is. `name` where the heading is no longer
 * form of it.
 */
function pageName(content: string, name: string): string {
  const heading = /^# (.+)/.exec(content)?.[1]?.trim() ?? ''
  const start = lettersOf(name)
  const named =
    start !== '' && lettersOf(heading).startsWith(start) && !NO_LINK_TITLE_RE.test(heading)
  return named ? sanitizeNoteTitleToFilename(heading) : name
}

/** The {@link NotionPick} of an export's `pages`, by vault-relative path, null for one not read. */
export function notionPick(pages: ReadonlyMap<string, string | null>): NotionPick {
  // The folder of a page's children is named as its file, with the id or without.
  const names = new Map<string, string>()
  const folders = new Set<string>()
  for (const [path, content] of pages) {
    const stem = withoutMd(path)
    const name = stripNotionIds(stem.slice(stem.lastIndexOf('/') + 1))
    const named = content === null ? name : pageName(content, name)
    names.set(stem, named)
    const bare = stripLastId(stem)
    // Two pages of one short name: the folder does not say whose it is.
    if (bare !== stem) names.set(bare, names.has(bare) && names.get(bare) !== named ? name : named)
    for (let at = path.indexOf('/'); at !== -1; at = path.indexOf('/', at + 1)) {
      folders.add(path.slice(0, at))
    }
  }
  const title = (path: string): string => {
    const segments = path.split('/')
    return segments
      .map((segment, i) => {
        const at = segments.slice(0, i + 1).join('/')
        return names.get(at) ?? stripNotionIds(segment)
      })
      .join('/')
  }
  const uses = new Map<string, number>()
  for (const path of pages.keys()) {
    const used = title(withoutMd(path)).toLowerCase()
    uses.set(used, (uses.get(used) ?? 0) + 1)
  }
  const pick: NotionPick = {
    holds: (path) => pages.has(path),
    title,
    isOnlyOne: (name) => uses.get(name.toLowerCase()) === 1,
    holdsFolder: (folder) => folders.has(folder),
    refKeys: new Set(),
  }
  const refs = new Set<string>()
  const others = new Set<string>()
  for (const [path, content] of pages) {
    for (const { key, value } of pageParts(content ?? '').properties?.held ?? []) {
      ;(relatedTitles(value, path, pick) === null ? others : refs).add(key)
    }
  }
  return { ...pick, refKeys: new Set([...refs].filter((key) => !others.has(key))) }
}

/** `path` with Notion's id taken off its last segment. */
function stripLastId(path: string): string {
  const at = path.lastIndexOf('/') + 1
  return path.slice(0, at) + stripNotionIds(path.slice(at))
}

/** The path a link's `dest` in the page at `from` leads to, or null outside the export. */
function linkedPath(dest: string, from: string): string | null {
  let path: string
  try {
    path = decodeURIComponent(dest)
  } catch {
    return null
  }
  const segments = from.split('/').slice(0, -1)
  for (const segment of path.split('/')) {
    if (segment !== '..') {
      if (segment !== '' && segment !== '.') segments.push(segment)
    } else if (segments.pop() === undefined) return null
  }
  return segments.join('/')
}

/** The titles a relation's `value` in the page at `from` names, or null when it is none. */
function relatedTitles(value: string, from: string, pick: NotionPick): string[] | null {
  const titles: string[] = []
  RELATED_RE.lastIndex = 0
  for (let at = 0; at < value.length; at = RELATED_RE.lastIndex) {
    const path = linkedPath(RELATED_RE.exec(value)?.[1] ?? '', from)
    if (path === null || !pick.holds(path)) return null
    const title = pick.title(withoutMd(path))
    if (NO_LINK_TITLE_RE.test(title) || !pick.isOnlyOne(title)) return null
    titles.push(title)
  }
  return titles
}

/** `dest` as a link from the page at `from` to where the page it leads to imports. */
function importedDest(dest: string, from: string, pick: NotionPick | null): string {
  const path = linkedPath(dest, from)
  if (path === null || pick === null || !pick.holds(path)) return dest.replace(LINK_ID_RE, '')
  const dir = pick.title(withoutMd(from)).split('/').slice(0, -1)
  const to = pick.title(withoutMd(path)).split('/')
  const same = dir.findIndex((segment, i) => segment !== to[i] || i === to.length - 1)
  const shared = same === -1 ? dir.length : same
  const relative = [
    ...dir.slice(shared).map(() => '..'),
    ...to
      .slice(shared)
      .map((segment) =>
        encodeURIComponent(segment).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29')),
      ),
  ].join('/')
  // `Trip: Oslo.md` would read as a link of the scheme `Trip:`.
  return `${/^[^/]*%3A/.test(relative) ? './' : ''}${relative}.md`
}

/**
 * A `line` that only links a database's table as the table's name over a query
 * of the pages in its folder, which are its rows, with the paths of the table's
 * two files; null for another line, or where no search can name the folder.
 */
function tableQuery(
  line: string,
  from: string,
  pick: NotionPick,
): { lines: string[]; files: string[] } | null {
  const [, name, dest] = TABLE_LINK_RE.exec(line) ?? []
  const path = dest === undefined ? null : linkedPath(dest, from)
  if (path === null) return null
  const folder = [path, stripLastId(path)].find(pick.holdsFolder)
  if (folder === undefined) return null
  const title = pick.title(folder)
  if (/[[\]{}",*]/.test(title)) return null
  return {
    lines: [
      ...(name === '' ? [] : [name as string, '']),
      `{{query path:"${title}/*" not-path:"${title}/*/*" block-type:page table:true}}`,
    ],
    files: [`${path}.csv`, `${path}_all.csv`],
  }
}

/** A Notion page as the importer reads it. */
export interface NotionPage {
  content: string
  /** The keys of its properties that hold only relations to pages of the export. */
  refKeys: string[]
  /** The database tables a query stands for. */
  tables: string[]
  /** The keys of its properties whose value was a date. */
  dateKeys: string[]
  /** Its property lines whose date had a time, which a date does not keep. */
  timesDropped: string[]
  /** Its property lines whose name no property can have, kept as text. */
  keptAsText: string[]
}

/** A page's heading, the property lines under it, and the text after them. */
function pageParts(content: string): {
  heading: string | undefined
  properties: PageProperties | null
  body: string[]
} {
  const lines = content.replace(/\r\n?/g, '\n').split('\n')
  const heading = lines[0]?.startsWith('# ') ? lines.shift() : undefined
  while (lines[0]?.trim() === '') lines.shift()

  const end = lines.findIndex((line) => line.trim() === '')
  const block = end === -1 ? lines : lines.slice(0, end)
  const properties = propertyLines(block)
  const body = properties === null ? lines : lines.slice(block.length)
  while (body[0]?.trim() === '') body.shift()
  return { heading, properties, body }
}

/**
 * The text of the Notion page at `from` as the importer reads it. `title` is the
 * last part of the page's title: a leading `# title` repeats it and goes, while a
 * heading that differs stays a block. Without a `pick` a link only loses its ids.
 */
export function notionToMarkdown(
  content: string,
  title: string,
  from: string,
  pick: NotionPick | null,
): NotionPage {
  const { heading, properties, body } = pageParts(content)
  const refKeys: string[] = []
  const head = (properties?.held ?? []).map(({ key, value }) => {
    const related = pick?.refKeys.has(key) === true ? relatedTitles(value, from, pick) : null
    if (related === null) return `${key}:: ${value}`
    if (!KEYS_WITH_A_MEANING.has(key)) refKeys.push(key)
    return `${key}:: ${related.map((name) => `[[${name}]]`).join(', ')}`
  })
  if (properties !== null) head.push('')
  if (properties !== null && properties.keptAsText.length > 0) {
    head.push(...properties.keptAsText, '')
  }
  if (heading !== undefined && sanitizeNoteTitleToFilename(heading.slice(2)) !== title) {
    head.push(heading, '')
  }
  const tables: string[] = []
  let fence: string | null = null
  const text = [...head, ...htmlBlocksToCallouts(body)]
    .flatMap((line) => {
      const before = fence
      fence = fenceAfter(fence, line)
      if (before !== null || fence !== null) return line
      const table = pick === null ? null : tableQuery(line, from, pick)
      if (table !== null) {
        tables.push(...table.files)
        return table.lines
      }
      return line
        .replace(TODO_RE, '$1 ')
        .replace(MD_LINK_DEST_RE, (_, dest: string) => `](${importedDest(dest, from, pick)})`)
    })
    .join('\n')
  return {
    content: text,
    refKeys,
    tables,
    dateKeys: properties?.dateKeys ?? [],
    timesDropped: properties?.timesDropped ?? [],
    keptAsText: properties?.keptAsText ?? [],
  }
}

/** The properties under a page's title, a date as its day, and what became of their lines. */
interface PageProperties extends Pick<NotionPage, 'dateKeys' | 'timesDropped' | 'keptAsText'> {
  held: { key: string; value: string }[]
}

/**
 * The lines under a page's title as its properties, or
 * null when one of them is no property or none has a value: they are prose
 * then, as they are under a first line that ends in its colon and heads the
 * others. A property with no value is none, one under a name no property
 * can have stays text, and a name that makes a key
 * another has taken, as {@link foldPropertyKey} folds them, is `key-2` and on.
 */
function propertyLines(block: readonly string[]): PageProperties | null {
  const held: PageProperties['held'] = []
  const dateKeys: string[] = []
  const timesDropped: string[] = []
  const keptAsText: string[] = []
  const taken = new Set<string>()
  for (const [at, line] of block.entries()) {
    const property = propertyLine(line)
    if (property === null || (at === 0 && line.endsWith(':'))) return null
    if (property.value === '') continue
    if (property.key === null) {
      keptAsText.push(line.trim())
      continue
    }
    let key = property.key
    for (let n = 2; taken.has(foldPropertyKey(key)); n += 1) key = `${property.key}-${n}`
    taken.add(foldPropertyKey(key))
    const date = dayOf(property.value)
    // `created` is text, as an Evernote note's and a Logseq page's are.
    if (date !== null && !property.isCreatedAt) dateKeys.push(key)
    if (date?.timed === true) timesDropped.push(line.trim())
    held.push({ key, value: date?.day ?? property.value })
  }
  return held.length === 0 ? null : { held, dateKeys, timesDropped, keptAsText }
}

/** The day a value that is wholly one Notion date names, or null. */
function dayOf(value: string): { day: string; timed: boolean } | null {
  const match = DATE_RE.exec(value)
  if (match === null) return null
  const [, name, date, year, time] = match as unknown as [string, string, string, string, string?]
  const day = `${year}-${String(MONTHS.indexOf(name) + 1).padStart(2, '0')}-${date.padStart(2, '0')}`
  // `February 30` rolls over to another day.
  const exists = new Date(`${day}T00:00:00Z`).toJSON()?.startsWith(day) === true
  return exists ? { day, timed: time !== undefined } : null
}

/**
 * The code fence open after `line`, given `open`, the one open before it. A
 * line is code when a fence is open before or after it.
 */
function fenceAfter(open: string | null, line: string): string | null {
  const run = FENCE_RE.exec(line)?.[1]
  if (open === null) return run ?? null
  return run !== undefined && run[0] === open[0] && run.length >= open.length ? null : open
}

/**
 * `Key: value` as its key, in the alphabet a property key allows (`Due date` is
 * `due-date`), and its value, or null when the line is not one. The key is
 * null when the name has none of its letters (`状态`) or is one the app
 * reserves (`Space`), but a date the page was `Created at` is its `created`, as
 * an Evernote note's is.
 */
function propertyLine(
  line: string,
): { key: string | null; value: string; isCreatedAt?: boolean } | null {
  const match = PROPERTY_LINE_RE.exec(line.trim())
  if (match === null || MARKDOWN_LINE_RE.test(line.trim())) return null
  const key = (match[1] as string)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const value = (match[2] ?? '').trim()
  if (foldPropertyKey(key) === 'created_at' && dayOf(value) !== null) {
    return { key: 'created', value, isCreatedAt: true }
  }
  const none = key === '' || FOLDED_RESERVED_KEYS.has(foldPropertyKey(key))
  return { key: none ? null : key, value }
}

/** Each `<aside>` and `<details>` block of `lines` as a `> [!note]` callout. */
function htmlBlocksToCallouts(lines: readonly string[]): string[] {
  const out: string[] = []
  let fence: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string
    const before = fence
    fence = fenceAfter(fence, line)
    const open = before === null && fence === null ? HTML_OPEN_RE.exec(line) : null
    const close = open === null ? -1 : closingLine(lines, i, open[2] as string)
    if (open === null || close === -1) {
      out.push(line)
      continue
    }
    const indent = open[1] as string
    const tag = open[2] as string
    const after = (open[3] as string).replace(`</${tag}>`, '').trim()
    let inner = lines
      .slice(i + 1, close)
      .map((l) => (l.startsWith(indent) ? l.slice(indent.length) : l))
    if (after !== '') inner.unshift(after)
    if (tag === 'aside') inner = withIcon(inner)
    let title = ''
    const first = inner.findIndex((l) => l.trim() !== '')
    const summary =
      tag === 'details' && first !== -1 ? SUMMARY_RE.exec(inner[first] as string) : null
    if (summary !== null) {
      title = (summary[1] as string).trim()
      inner = inner.slice(first + 1)
    }
    out.push(...callout(title, htmlBlocksToCallouts(inner)).map((l) => indent + l))
    i = close
  }
  return out
}

/** A line that opens a heading, a list, a quote, a table, code or HTML, or is a divider or a picture. */
const BLOCK_LINE_RE = /^(?:\s|(?:[-+*]|#{1,6}|\d+[.)])\s|[>|<]|```|~~~|\$\$|!\[|([-*_])\1{2,}\s*$)/

/**
 * A callout's `lines` with its emoji on the line of its text, unless that line is
 * more than text, and without an icon of Notion's own.
 */
function withIcon(lines: readonly string[]): string[] {
  const kept = lines.map((line) => line.replace(NOTION_ICON_RE, ''))
  while (kept[0]?.trim() === '') kept.shift()
  const icon = kept[0]?.trim() ?? ''
  if (!isOneEmoji(icon)) return kept
  const next = kept.findIndex((line, i) => i > 0 && line.trim() !== '')
  if (next === -1 || BLOCK_LINE_RE.test(kept[next] ?? '')) return kept
  return [`${icon} ${kept[next]}`, ...kept.slice(next + 1)]
}

/** The index of the line closing the `tag` block opened at `open`, or -1. */
function closingLine(lines: readonly string[], open: number, tag: string): number {
  let depth = 0
  for (let i = open; i < lines.length; i++) {
    const trimmed = (lines[i] as string).trim()
    if (trimmed.startsWith(`<${tag}>`)) depth++
    if (trimmed.endsWith(`</${tag}>`)) depth--
    if (depth === 0) return i
  }
  return -1
}

/** `body` quoted as a `[!note]` callout, `title` or its first line on the marker's line. */
function callout(title: string, body: readonly string[]): string[] {
  const lines = [...body]
  while (lines[0]?.trim() === '') lines.shift()
  while (lines.at(-1)?.trim() === '') lines.pop()
  const first = title === '' ? (lines.shift() ?? '') : title
  return [
    `> [!note]${first === '' ? '' : ` ${first}`}`,
    ...lines.map((l) => (l === '' ? '>' : `> ${l}`)),
  ]
}
