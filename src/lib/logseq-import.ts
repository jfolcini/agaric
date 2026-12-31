/**
 * A Logseq graph folder as the pages a folder import makes.
 *
 * Logseq names a page by its file name alone, never its folder: a namespace
 * `a/b` is the file `pages/a___b.md` (`a.b.md` in the legacy file-name
 * format), and a name's other reserved characters are percent-encoded
 * (`What%3F.md`). A journal is `journals/<day>.md` in the graph's
 * `:journal/file-name-format` and is linked by its title in
 * `:journal/page-title-format`, or an older graph's `:date-formatter`
 * (`[[Oct 21st, 2026]]`), while Agaric's journal page for a day is titled
 * `YYYY-MM-DD`. Both formats are date-fns patterns as Logseq writes them.
 */

import { format, isValid } from 'date-fns'

import { closesFence, documentFenceOpener, type FenceRun } from '@/editor/source-buffer-document'
import { FOLDED_RESERVED_KEYS, foldPropertyKey } from '@/lib/inline-property-parse'
import { logger } from '@/lib/logger'
import { tagPageTitle } from '@/lib/name-tokens'

/** The vault-relative path of a graph's config. */
export const LOGSEQ_CONFIG = 'logseq/config.edn'

/** Agaric's journal page title for a day. */
const JOURNAL_TITLE = 'yyyy-MM-dd'

/** A `[[Name]]` link: group 1 is its name. */
const PAGE_LINK_RE = /\[\[([^\]\n]+)\]\]/g

/** A run of percent-encoded bytes, decoded together so a multi-byte character reads whole. */
const PERCENT_RUN_RE = /(?:%[0-9A-Fa-f]{2})+/g

/** A `tags::` or `alias::` line, whose items name tags or the page itself. */
const NAMES_LINE_RE = /^\s*(?:-\s+)?(?:tags|alias|aliases)::/i

/** A property line of a block or a page, whose value names a page by its title alone. */
const PROPERTY_LINE_RE = /^\s*(?:-\s+)?[A-Za-z0-9_-]+::\s/

/** A page property line `key:: value` of the lines a Logseq page opens with. */
const PAGE_PROPERTY_RE = /^([A-Za-z0-9_-]+)::(.*)$/

/** A property line of a page or a block: group 1 is its key, group 2 its value. */
const PROPERTY_RE = /^\s*(?:-\s+)?([A-Za-z0-9_-]+)::\s+(.*\S)\s*$/

/** A property value that is nothing but links to pages. */
const LINKS_RE = /^\[\[[^\]\n]+\]\](?:\s*,\s*\[\[[^\]\n]+\]\])*$/

/** A property line of Logseq's own, `logseq.<name>:: value`: its indent, bullet, name and value. */
const LOGSEQ_PROPERTY_RE = /^(\s*)(-\s+)?logseq\.([\w.-]+)::\s*(.*?)\s*$/

/** A macro that plays or shows the page at a URL, its group 1. */
const MEDIA_MACRO_RE = /\{\{(?:video|youtube|tweet|twitter)\s+(https?:\/\/[^\s}]+)\s*\}\}/gi

/** The properties Logseq dates a page by, in milliseconds, and the ones an Evernote note's dates are. */
const PAGE_DATES: Readonly<Record<string, 'created' | 'updated'>> = {
  'created-at': 'created',
  'updated-at': 'updated',
  'last-modified-at': 'updated',
}

/**
 * Whether the vault-relative paths of a pick read as a Logseq graph: it holds
 * `logseq/config.edn`, or both `pages/` and `journals/` at its root.
 */
export function isLogseqGraph(paths: readonly string[]): boolean {
  return (
    paths.includes(LOGSEQ_CONFIG) ||
    (paths.some((p) => p.startsWith('pages/')) && paths.some((p) => p.startsWith('journals/')))
  )
}

/**
 * Whether a graph's file is Logseq's own, under `logseq/`, never a page: its
 * `bak/` and `version-files/` copies of pages would import as twins.
 */
export function isLogseqAppFile(path: string): boolean {
  return path.startsWith('logseq/')
}

/** The string value `config.edn` gives `key` on a line of its own, outside a `;` comment. */
function setting(edn: string, key: string): string | undefined {
  return new RegExp(`^[ \\t{,]*:${key}[ \\t]+"([^"\\n]*)"`, 'm').exec(edn)?.[1]
}

/** `stem` with each `%XX` run decoded; a run that is no UTF-8 stays as written. */
function percentDecode(stem: string): string {
  return stem.replace(PERCENT_RUN_RE, (run) => {
    try {
      return decodeURIComponent(run)
    } catch {
      return run
    }
  })
}

/**
 * The capture of each token a journal file-name format may hold. Read by hand
 * because date-fns `parse` pulls its whole parser into the cold-start chunk.
 */
const FILE_NAME_TOKENS: Readonly<Record<string, string>> = {
  yyyy: '(\\d{4})',
  MM: '(\\d{2})',
  M: '(\\d{1,2})',
  dd: '(\\d{2})',
  d: '(\\d{1,2})',
}

/** A date-fns pattern's quoted literal (group 1), letter run (its letter, group 2), or other character. */
const FORMAT_PART_RE = /'((?:[^']|'')*)'?|([A-Za-z])\2*|[^A-Za-z']/g

/**
 * The day a journal's file stem names in `fileFormat`, written back the same,
 * or null, as for a format with a token outside `FILE_NAME_TOKENS`.
 */
function journalDay(stem: string, fileFormat: string): Date | null {
  const letters: string[] = []
  let pattern = ''
  for (const [part, quoted, letter] of fileFormat.matchAll(FORMAT_PART_RE)) {
    if (letter === undefined) {
      const literal = quoted?.replaceAll("''", "'") ?? part
      pattern += literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      continue
    }
    const capture = FILE_NAME_TOKENS[part]
    if (capture === undefined) return null
    letters.push(letter)
    pattern += capture
  }
  const match = new RegExp(`^${pattern}$`).exec(stem)
  if (match === null) return null
  const field = (letter: string) => {
    const at = letters.indexOf(letter)
    return at < 0 ? Number.NaN : Number(match[at + 1])
  }
  const day = new Date(field('y'), field('M') - 1, field('d'))
  return isValid(day) && format(day, fileFormat) === stem ? day : null
}

/**
 * Each day's Logseq journal title, lowercased as Logseq matches names, to the
 * day's `YYYY-MM-DD` title. Null, with a warning, when date-fns cannot write
 * `titleFormat`.
 */
function journalLinks(days: readonly Date[], titleFormat: string): Map<string, string> | null {
  try {
    return new Map(
      days.map((day) => [format(day, titleFormat).toLowerCase(), format(day, JOURNAL_TITLE)]),
    )
  } catch (err) {
    logger.warn(
      'logseq-import',
      'journal links left as written: the journal title format is not one date-fns writes',
      { titleFormat },
      err,
    )
    return null
  }
}

/** A year in a name: four digits on their own. */
const YEAR_RE = /(?<!\d)\d{4}(?!\d)/

/**
 * The day a link's lowercased name is the journal title of in `titleFormat`:
 * one of `days`, the graph's journals, or any other day of the year the name
 * holds, whose journal Logseq makes only once it is written in.
 */
function dayOfLink(
  days: readonly Date[],
  titleFormat: string,
): (name: string) => string | undefined {
  const journals = journalLinks(days, titleFormat)
  const years = new Map<string, ReadonlyMap<string, string> | null>()
  return (name) => {
    const year = YEAR_RE.exec(name)?.[0]
    if (journals === null || journals.has(name) || year === undefined) return journals?.get(name)
    let links = years.get(year)
    if (links === undefined) {
      const leapYear = Array.from({ length: 366 }, (_, day) => new Date(Number(year), 0, day + 1))
      links = journalLinks(leapYear, titleFormat)
      years.set(year, links)
    }
    return links?.get(name)
  }
}

/** A Logseq graph's page titles and journal links. */
export interface LogseqGraph {
  /** The page title each path imports as, in order; null outside `pages/` and `journals/`. */
  titles: (string | null)[]
  /**
   * `content` with each link naming a day by its Logseq title naming the day
   * instead, each naming a page of `tagPages` ({@link logseqTagPages}) naming
   * that page's title, and each naming one of `aliases`, a page's title by its
   * alias in lowercase, naming that page with the alias as its label. A macro
   * that shows a URL is the URL, a numbered item's `logseq.order-list-type` its
   * `listStyle`, any other `logseq.` property goes, and a page's own dates are
   * its `created` and `updated`.
   */
  rewrite: (
    content: string,
    tagPages?: ReadonlyMap<string, string>,
    aliases?: ReadonlyMap<string, string>,
  ) => string
}

/**
 * The graph whose `logseq/config.edn` reads `edn` (null when it has none) and
 * whose notes sit at the vault-relative `paths`.
 */
export function logseqGraph(edn: string | null, paths: readonly string[]): LogseqGraph {
  const fileFormat = setting(edn ?? '', 'journal/file-name-format') ?? 'yyyy_MM_dd'
  const titleFormat =
    setting(edn ?? '', 'journal/page-title-format') ??
    setting(edn ?? '', 'date-formatter') ??
    'MMM do, yyyy'
  const legacy = edn !== null && !/^[ \t{,]*:file\/name-format[ \t]+:triple-lowbar\b/m.test(edn)
  const days: Date[] = []
  const titles = paths.map((path) => {
    const folder = path.slice(0, path.indexOf('/') + 1)
    if (folder !== 'pages/' && folder !== 'journals/') return null
    const name = path.slice(path.lastIndexOf('/') + 1)
    const stem = name.slice(0, name.lastIndexOf('.'))
    const day = folder === 'journals/' ? journalDay(stem, fileFormat) : null
    if (day !== null) days.push(day)
    return day !== null
      ? format(day, JOURNAL_TITLE)
      : percentDecode(stem.replaceAll(legacy ? '.' : '___', '/'))
  })
  const dayOf = dayOfLink(days, titleFormat)
  return {
    titles,
    rewrite: (content, tagPages = new Map(), aliases = new Map()) =>
      rewriteLinks(pageDates(content), dayOf, tagPages, aliases),
  }
}

/**
 * A graph's tag pages: each Markdown page under `pages/` (of the
 * vault-relative `paths`) whose title (`titles`, as it imports) the graph makes
 * a tag, a name of `tags` in lowercase, imports as that tag's page,
 * `Tag/<title>`. Keyed by the title in lowercase, as Logseq matches a
 * `[[link]]` to a page. An Org page keeps its title: its `#+TITLE` is read only
 * as it converts.
 */
export function logseqTagPages(
  paths: readonly string[],
  titles: readonly string[],
  tags: ReadonlySet<string>,
): Map<string, string> {
  const pages = new Map<string, string>()
  for (const [index, path] of paths.entries()) {
    const title = titles[index]
    if (!path.startsWith('pages/') || path.endsWith('.org') || title === undefined) continue
    const name = title.toLowerCase()
    if (tags.has(name)) pages.set(name, tagPageTitle(title))
  }
  return pages
}

/** What a `[[Name]]` follows where it can take no label: a link's own text, or an embed's opening. */
const LABELLED_BEFORE_RE = /(?:\]\(|\{\{embed\s+)$/i

/**
 * `content` with each `[[Name]]` outside a code fence that `dayOf` names
 * linking its day, and each naming a page of `tagPages` or `aliases` linking
 * that page's title; but for a `#[[Name]]` tag and the names of a `tags::` or
 * `alias::` line, which name a tag or the page itself.
 */
function rewriteLinks(
  content: string,
  dayOf: (name: string) => string | undefined,
  tagPages: ReadonlyMap<string, string>,
  aliases: ReadonlyMap<string, string>,
): string {
  const inFence = fenceReader()
  return content
    .split('\n')
    .flatMap((written) => {
      if (inFence(written)) return written
      const line = ownProperty(written)
      if (line === null) return []
      const names = NAMES_LINE_RE.test(line)
      return mediaLinks(line).replace(PAGE_LINK_RE, (link, name: string, at: number) => {
        const key = name.trim().toLowerCase()
        const day = dayOf(key)
        if (day !== undefined) return `[[${day}]]`
        if (names || line[at - 1] === '#') return link
        const aliased = aliases.get(key)
        const title = tagPages.get(key) ?? aliased
        if (title === undefined) return link
        const bare =
          title !== aliased ||
          PROPERTY_LINE_RE.test(line) ||
          LABELLED_BEFORE_RE.test(line.slice(0, at))
        return bare ? `[[${title}]]` : `[[${title}|${name.trim()}]]`
      })
    })
    .join('\n')
}

/** What tells, line by line, whether each is in a code fence or opens or closes one. */
function fenceReader(): (line: string) => boolean {
  let fence: FenceRun | null = null
  return (line) => {
    const before = fence
    if (fence === null) fence = documentFenceOpener(line)
    else if (closesFence(line, fence)) fence = null
    return before !== null || fence !== null
  }
}

/** Whether the property `name` of Logseq's own makes its block an item of a numbered list. */
const isNumbered = (name: string, value: string | undefined): boolean =>
  name === 'order-list-type' && value === 'number'

/** `line`, one of Logseq's own properties as {@link LogseqGraph.rewrite} says, or null for no line. */
function ownProperty(line: string): string | null {
  const [, indent = '', bullet = '', name, value] = LOGSEQ_PROPERTY_RE.exec(line) ?? []
  if (name === undefined) return line
  if (bullet === '') return isNumbered(name, value) ? `${indent}listStyle:: ordered` : null
  // A property the bullet opens with would be its text.
  return `${indent}-${isNumbered(name, value) ? ' 1.' : ''}`
}

/** `line` with each {@link MEDIA_MACRO_RE} outside inline code as its URL. */
function mediaLinks(line: string): string {
  return line.replace(MEDIA_MACRO_RE, (macro, url: string, at: number) =>
    line.slice(0, at).split('`').length % 2 === 0
      ? macro
      : // Text right after the macro would read as more of the address; a
        // mark that closes a phrase, as `**` or `)`, ends it.
        url + (/^\S*[\p{L}\p{M}\p{N}(]/u.test(line.slice(at + macro.length)) ? ' ' : ''),
  )
}

/** `content` with the dates Logseq gave the page as an Evernote note's are written. */
function pageDates(content: string): string {
  const properties = leadingProperties(content)
  const held = new Set(properties.map(([key]) => key))
  const lines = content.split('\n')
  for (const [index, [key, value]] of properties.entries()) {
    const name = PAGE_DATES[key]
    if (name === undefined || held.has(name) || !/^\d{12,13}$/.test(value)) continue
    held.add(name)
    lines[index] = `${name}:: ${new Date(Number(value)).toISOString()}`
  }
  return lines.join('\n')
}

/** The property lines of `content` outside its code fences. */
export function logseqPropertyLines(content: string): string {
  const inFence = fenceReader()
  return content
    .split('\n')
    .filter((line) => !inFence(line) && PROPERTY_RE.test(line))
    .join('\n')
}

/** The names the links of a property `value` hold, or null when it is not only links. */
function linkedNames(value: string): string[] | null {
  if (!LINKS_RE.test(value)) return null
  return [...value.matchAll(PAGE_LINK_RE)].map((match) => (match[1] as string).trim())
}

/** The property keys the import reads itself, so that none is declared as a list of pages. */
export const KEYS_WITH_A_MEANING: ReadonlySet<string> = new Set([
  'tags',
  'alias',
  'aliases',
  'title',
])

/**
 * The property keys, as {@link foldPropertyKey} folds them, that every value in
 * a graph's `texts` gives nothing but links, so that a space without them gets
 * them as page references. Not one with a link to a page in a namespace, whose
 * title is not shipped, or to a heading, nor a key with a meaning of its own.
 */
export function logseqRefKeys(texts: readonly string[]): Set<string> {
  const refs = new Set<string>()
  const others = new Set([...KEYS_WITH_A_MEANING, ...FOLDED_RESERVED_KEYS])
  for (const line of texts.flatMap((text) => text.split('\n'))) {
    const [, key, value] = PROPERTY_RE.exec(line) ?? []
    if (key === undefined || value === undefined) continue
    const names = linkedNames(value)
    const linkable = names?.every((name) => !/[/|#]/.test(name)) === true
    ;(linkable ? refs : others).add(foldPropertyKey(key))
  }
  return new Set([...refs].filter((key) => !others.has(key)))
}

/** The properties of `content` under `refKeys` ({@link logseqRefKeys}): their keys and the pages they name. */
export function logseqReferences(
  content: string,
  refKeys: ReadonlySet<string>,
): { keys: string[]; names: string[] } {
  if (refKeys.size === 0) return { keys: [], names: [] }
  const keys = new Set<string>()
  const names = new Set<string>()
  for (const line of logseqPropertyLines(content).split('\n')) {
    const [, key, value] = PROPERTY_RE.exec(line) ?? []
    if (key === undefined || value === undefined || !refKeys.has(foldPropertyKey(key))) continue
    keys.add(key)
    for (const name of linkedNames(value) ?? []) names.add(name)
  }
  return { keys: [...keys], names: [...names] }
}

/** The `key:: value` lines a Logseq page opens with, each key in lowercase. */
function leadingProperties(content: string): [key: string, value: string][] {
  const properties: [string, string][] = []
  for (const line of content.split('\n')) {
    const match = PAGE_PROPERTY_RE.exec(line.trimEnd())
    if (match === null) break
    properties.push([(match[1] as string).toLowerCase(), (match[2] as string).trim()])
  }
  return properties
}

/**
 * The `title::` a Logseq page names itself by among the property lines it
 * opens with, which Logseq prefers to its file name; null when it has none.
 */
export function logseqTitleProperty(content: string): string | null {
  return leadingProperties(content).find(([key]) => key === 'title')?.[1] || null
}

/** An item of an `alias::` line: a comma inside `[[ ]]` splits none. */
const LIST_ITEM_RE = /(?:\[\[[^\]]*\]\]|[^,])+/g

/**
 * The names a Logseq page gives itself in the `alias::` lines it opens with,
 * read as the import reads them (`logseq_list_items`).
 */
export function logseqAliases(content: string): string[] {
  return leadingProperties(content)
    .filter(([key]) => key === 'alias' || key === 'aliases')
    .flatMap(([, value]) => value.match(LIST_ITEM_RE) ?? [])
    .map((item) =>
      item
        .trim()
        .replace(/^#/, '')
        .replace(/^\[\[(.*)\]\]$/, '$1')
        .trim(),
    )
    .filter((name) => name !== '')
}
