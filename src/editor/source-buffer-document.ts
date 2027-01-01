/**
 * Edit as Markdown's Document dialect, as the Rust grammar reads it
 * (`import::parse_document_text` and `parse_document_outline`, the
 * `ParseMode::Document` branches of `Scan` in `agaric-engine/src/import/block_lines.rs`),
 * and as a paste reads it (`import::parse_pasted_text`), and the
 * escapes its writer shares with that reading. It follows the grammar
 * and defines none: `conformance/document-lines.vectors.json`, which Rust
 * authors, pins it.
 *
 * Measured as Rust measures: an indent's columns are its UTF-8 bytes, a tab
 * reaching the next tab stop (`indent_columns`), and every trim is
 * `char::is_whitespace`'s, which JavaScript's `\s` is not.
 */

import type { AttachmentRow } from '@/lib/bindings'
import {
  FOLDED_RESERVED_KEYS,
  foldPropertyKey,
  isPropertyKeyShaped,
  knownPropertyKey,
} from '@/lib/inline-property-parse'
import { PRIORITY_LEVELS } from '@/lib/priority-levels'
import { isIsoDate } from '@/lib/search-query/is-iso-date'
import { TASK_STATE_TO_MARKER, type TodoState, taskStateFromMarker } from '@/lib/task-states'

const WS = '\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000'
const WS_CHAR = new RegExp(`^[${WS}]`)
const LEADING_WS = new RegExp(`^[${WS}]+`)
const TRAILING_WS = new RegExp(`[${WS}]+$`)
const LEADING_WS_OR_BACKSLASH = new RegExp(`^[${WS}\\\\]+`)
const ID = '[0-9A-HJKMNP-TV-Z]{26}'
const ULID = new RegExp(`^${ID}$`)
/** What `BlockId::from_string` reads: Crockford base32, either case, in 128 bits. */
const BLOCK_ID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i
/** Whether a 26-character `^word` is a block's id. Rust's are ULIDs; the mock's, such as `…BLOCK01`, are not. */
export type IsId = (word: string) => boolean
export const isUlid: IsId = (word) => ULID.test(word)
/** Any 26 capitals and digits: which of them is an id is `IsId`'s to say. */
const WORD = '([0-9A-Z]{26})'
/** `ANCHOR_LINE_RE`: a block's `^ID` alone on its line. */
const ANCHOR_LINE = new RegExp(`^\\^${WORD}$`)
/** `TRAILING_ANCHOR_RE`: the ` ^ID` a buffer writes at the end of a line. */
const TRAILING_ANCHOR = new RegExp(`[${WS}]\\^${WORD}[${WS}]*$`)
const anchorLine = (text: string, isId: IsId): boolean => isId(ANCHOR_LINE.exec(text)?.[1] ?? '')
const trailingAnchor = (text: string, isId: IsId): boolean =>
  isId(TRAILING_ANCHOR.exec(text)?.[1] ?? '')
/** `OBSIDIAN_BLOCK_ANCHOR_RE`: the `^word` a block's text ends with. */
const BLOCK_ANCHOR = new RegExp(`(?:^|[${WS}])\\^([A-Za-z0-9-]+)[${WS}]*$`)

const isWhitespace = (c: string): boolean => WS_CHAR.test(c)
const trimStart = (text: string): string => text.replace(LEADING_WS, '')
const trim = (text: string): string => trimStart(text).replace(TRAILING_WS, '')
/** `text` past its leading whitespace and backslashes, the shape every escape is tested on. */
const bodyOf = (text: string): string => text.replace(LEADING_WS_OR_BACKSLASH, '')

/** A code fence's character and the length of its opening run (`FenceRun`). */
export interface FenceRun {
  ch: string
  len: number
}

/** `fence_run`: three or more backticks or tildes, a backtick fence's info holding none. */
function fenceRun(text: string): FenceRun | null {
  const ch = text.charAt(0)
  if (ch !== '`' && ch !== '~') return null
  let len = 0
  while (text.charAt(len) === ch) len += 1
  return len >= 3 && !(ch === '`' && text.slice(len).includes('`')) ? { ch, len } : null
}

/** `closes_fence`: a run of the fence's character at least as long, alone on the line. */
export function closesFence(line: string, fence: FenceRun): boolean {
  const trimmed = trimStart(line)
  let run = 0
  while (trimmed.charAt(run) === fence.ch) run += 1
  return run >= fence.len && trim(trimmed.slice(run)) === ''
}

/** `bullet_marker`: a list marker's length and whether it is ordered. */
function bulletMarker(trimmed: string): { len: number; ordered: boolean } | null {
  const first = trimmed.charAt(0)
  let len = 1
  if (/^[0-9]$/.test(first)) {
    const digits = /^[0-9]*/.exec(trimmed)?.[0].length ?? 0
    if (digits > 9 || !['.', ')'].includes(trimmed.charAt(digits))) return null
    len = digits + 1
  } else if (first !== '-' && first !== '+' && first !== '*') {
    return null
  }
  const next = trimmed.charAt(len)
  return next === '' || next === ' ' || next === '\t' ? { len, ordered: len > 1 } : null
}

const isBulletLine = (trimmed: string): boolean => bulletMarker(trimmed) !== null

/** `heading_level`: one to six `#`, then a space, a tab or the end. */
function headingLevel(trimmed: string): number | null {
  let level = 0
  while (trimmed.charAt(level) === '#') level += 1
  const next = trimmed.charAt(level)
  return level >= 1 && level <= 6 && (next === '' || next === ' ' || next === '\t') ? level : null
}

/** `is_thematic_break`: three or more `-`, `*` or `_` and nothing else. */
export function isThematicBreak(trimmed: string): boolean {
  return /^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed.replace(TRAILING_WS, ''))
}

/** `split_key_line`: `key::` and a space, a tab or only spaces and tabs. */
function splitKeyLine(line: string): { key: string; value: string } | null {
  const at = line.indexOf('::')
  if (at < 0) return null
  const key = trim(line.slice(0, at))
  const rest = line.slice(at + 2)
  let value = ''
  if (!/^[ \t]*$/.test(rest)) {
    if (rest.charAt(0) !== ' ' && rest.charAt(0) !== '\t') return null
    value = rest.slice(1)
  }
  return { key, value }
}

/**
 * The names beyond a to z of the space a buffer is read for (`PropertyNames`):
 * the lines under any other are text.
 */
type PropertyNames = readonly string[]

/** `split_property_line`: a line of {@link splitKeyLine} under a property key, in the spelling `names` has. */
function splitPropertyLine(
  line: string,
  names: PropertyNames,
): { key: string; value: string } | null {
  const split = splitKeyLine(line)
  const key = split && knownPropertyKey(split.key, names)
  return split === null || key === null ? null : { key, value: split.value }
}

/**
 * `reads_as_property`: whether a writer escapes `body`, `line` less its leading
 * backslashes. `null` asks whether an escape on it is one, which no space decides.
 */
function readsAsProperty(body: string, line: string, names: PropertyNames | null): boolean {
  return names !== null && body.length === line.length
    ? splitPropertyLine(body, names) !== null
    : isPropertyKeyShaped(splitKeyLine(body)?.key ?? '')
}

/** `opens_one_line_block`: a heading, or a break told by its opening run (G2a). */
function opensOneLineBlock(body: string): boolean {
  const first = body.charAt(0)
  let rule = 0
  if ('-*_'.includes(first) && first !== '') while (body.charAt(rule) === first) rule += 1
  const after = body.charAt(rule)
  return headingLevel(body) !== null || (rule >= 3 && (after === '' || isWhitespace(after)))
}

/** `needs_blank_line_escape`: a line of nothing but whitespace and backslashes. */
export function needsBlankLineEscape(line: string): boolean {
  return bodyOf(line) === ''
}

/**
 * `needs_document_line_escape`: a line inside a block that would read as anything
 * else, where the properties beyond a to z are `names`, or in some space for `null`.
 */
export function needsDocumentLineEscape(line: string, names: PropertyNames | null = null): boolean {
  const body = bodyOf(line)
  return (
    body === '' ||
    isBulletLine(body) ||
    headingLevel(body) !== null ||
    readsAsProperty(body, line, names) ||
    fenceRun(body) !== null ||
    opensOneLineBlock(body)
  )
}

/**
 * `needs_bare_line_escape`: a block's first line, written with no marker,
 * that would not read back as that text.
 */
export function needsBareLineEscape(
  text: string,
  followed: boolean,
  names: PropertyNames | null = null,
): boolean {
  const body = text.replace(/^\\+/, '')
  return (
    body === '' ||
    isWhitespace(body.charAt(0)) ||
    isBulletLine(body) ||
    readsAsProperty(body, text, names) ||
    (opensOneLineBlock(body) && (followed || body.length < text.length))
  )
}

/** `split_task_marker`: a leading `[c] `, or a bare `[c]` that is the whole text. */
function splitTaskMarker(text: string): { state: TodoState; rest: string } | null {
  if (text.charAt(0) !== '[' || text.charAt(2) !== ']') return null
  const state = taskStateFromMarker(text.charAt(1))
  if (state === null) return null
  const after = text.slice(3)
  if (after === '') return { state, rest: '' }
  return after.startsWith(' ') ? { state, rest: after.slice(1) } : null
}

/** `needs_task_marker_escape`: text after a list marker that would read as a checkbox. */
export function needsTaskMarkerEscape(text: string): boolean {
  return splitTaskMarker(text.replace(/^\\+/, '')) !== null
}

/** `split_block_task_marker`: the checkbox's state and the text, or one escape off it. */
function splitBlockTaskMarker(text: string): { state: TodoState | null; rest: string } {
  if (text.startsWith('\\') && needsTaskMarkerEscape(text.slice(1))) {
    return { state: null, rest: text.slice(1) }
  }
  return splitTaskMarker(text) ?? { state: null, rest: text }
}

/** `needs_anchor_line_escape`: a code line that would read as one ending its fence. */
export function needsAnchorLineEscape(line: string): boolean {
  const body = bodyOf(line)
  return anchorLine(body, isUlid) || (isBulletLine(body) && trailingAnchor(body, isUlid))
}

/** `bullet_text`: a bullet's text past its marker and the one blank after it. */
function bulletText(trimmed: string, len: number): string {
  const rest = trimmed.slice(len)
  return rest.startsWith(' ') || rest.startsWith('\t') ? rest.slice(1) : rest
}

/** `document_fence_opener`: the fence a written line opens, past one marker and a checkbox. */
export function documentFenceOpener(line: string): FenceRun | null {
  const trimmed = trimStart(line)
  const marker = bulletMarker(trimmed)
  if (marker === null) return fenceRun(trimmed)
  return fenceRun(splitBlockTaskMarker(bulletText(trimmed, marker.len)).rest)
}

/** A surrogate half with no partner, which `JSON.parse` keeps and `serde_json` refuses. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

/** `read_source_property_value`: a double-quoted value is a JSON string, anything else trimmed. */
function readSourcePropertyValue(raw: string): string {
  const value = trim(raw)
  if (value.startsWith('"')) {
    try {
      const unquoted: unknown = JSON.parse(value)
      if (typeof unquoted === 'string' && !LONE_SURROGATE.test(unquoted)) return unquoted
    } catch {
      // Not a JSON string: the value is the text as written.
    }
  }
  return value
}

/** `write_source_property_value`: `value`, or a JSON string where the line cannot carry it bare. */
export function writeSourcePropertyValue(value: string): string {
  return /[\n\r]/.test(value) || readSourcePropertyValue(value) !== value
    ? JSON.stringify(value)
    : value
}

const UTF8 = new TextEncoder()

/** `past_tab`: the column a tab at `columns` reaches, the next multiple of four. */
const pastTab = (columns: number): number => columns - (columns % 4) + 4

/** `indent_columns`: the indent's UTF-8 bytes, a tab reaching the next tab stop. */
function indentColumns(line: string): number {
  const indent = line.slice(0, line.length - trimStart(line).length)
  let columns = 0
  for (const c of indent) columns = c === '\t' ? pastTab(columns) : columns + UTF8.encode(c).length
  return columns
}

/** `dedent`: `line` less its spaces and tabs that start before column `width`. */
function dedent(line: string, width: number): string {
  let columns = 0
  let cut = 0
  for (const c of line) {
    if (columns >= width || (c !== ' ' && c !== '\t')) break
    columns = c === ' ' ? columns + 1 : pastTab(columns)
    cut += 1
  }
  return line.slice(cut)
}

/** A block of a Document buffer as the Rust grammar reads it (`ParsedBlock`). */
export interface DocumentBlock {
  /** The buffer line it starts on, counted from 1. */
  line: number
  depth: number
  content: string
  /** `content` with the Tasks fields read out of its task line still in it, as written. */
  contentAsWritten: string
  /** The style its list marker gives: `-` and `*` a bullet, `N.` and `N)` numbered. */
  listStyle: 'bullet' | 'ordered' | null
  /** The state its checkbox gives; a task has no list style. */
  todoState: TodoState | null
  /**
   * The Tasks fields its task line ends with, then its `key:: value`
   * lines in order, the value read; an empty one clears the key.
   */
  properties: Array<[key: string, value: string]>
  /** The buffer line each of `properties` is on, counted from 1: a Tasks field's is the block's own. */
  propertyLines: number[]
  /** The `^ID` its text ended with, read only from a buffer with no ids beside it. */
  anchor: string | null
}

export interface DocumentReading {
  blocks: DocumentBlock[]
  /**
   * Tasks signifiers kept as text, counted, then one per fence a
   * line carrying an id ended, or, for a paste, the front matter it
   * dropped.
   */
  warnings: string[]
}

/** `TASK_SIGNIFIERS`: the Obsidian Tasks signifiers, each starting a field of a task line. */
const TASK_SIGNIFIER = /[📅⏳✅🔁🔺⏫🔼🔽⏬🛫➕❌🆔⛔🏁]/gu

const RECURRENCE_UNITS: ReadonlyMap<string, string> = new Map([
  ['day', 'd'],
  ['week', 'w'],
  ['month', 'm'],
  ['year', 'y'],
])

/** `tasks_recurrence`: `every [N] day|week|month|year[s] [when done]` as a `repeat` rule. */
function tasksRecurrence(value: string): string | null {
  const words = value.split(new RegExp(`[${WS}]+`)).filter((word) => word !== '')
  const whenDone = words.length >= 2 && words.at(-2) === 'when' && words.at(-1) === 'done'
  if (whenDone) words.length -= 2
  if (words[0] !== 'every' || words.length < 2 || words.length > 3) return null
  const count = words.length === 3 ? (words[1] as string) : '1'
  if (!/^\d{1,9}$/.test(count) || Number(count) === 0) return null
  const unit = RECURRENCE_UNITS.get((words.at(-1) as string).replace(/s$/, ''))
  if (unit === undefined) return null
  return `${whenDone ? '.' : ''}+${count}${unit}`
}

const TASK_DATE_KEYS: ReadonlyMap<string, string> = new Map([
  ['📅', 'due_date'],
  ['⏳', 'scheduled_date'],
  ['✅', 'completed_at'],
])

const TASK_PRIORITY_LEVELS: ReadonlyMap<string, string> = new Map(
  (
    [
      ['🔺', 0],
      ['⏫', 0],
      ['🔼', 1],
      ['🔽', 2],
      ['⏬', 2],
    ] as const
  ).map(([signifier, at]) => [signifier, PRIORITY_LEVELS[at] as string]),
)

/** `task_field`: the field a Tasks signifier and its value give, a done task's `✅` its `completed_at`. */
function taskField(signifier: string, value: string, done: boolean): [string, string] | null {
  if (signifier === '🔁') {
    const rule = tasksRecurrence(value)
    return rule === null ? null : ['repeat', rule]
  }
  const dateKey = signifier === '✅' && !done ? undefined : TASK_DATE_KEYS.get(signifier)
  if (dateKey !== undefined) return isIsoDate(value) ? [dateKey, value] : null
  const level = TASK_PRIORITY_LEVELS.get(signifier)
  return level !== undefined && value === '' ? ['priority', level] : null
}

/** A whitespace character ending a text, which `split_task_fields` takes before the first field. */
const LAST_WS = new RegExp(`[${WS}]$`)

/** `TASK_SIGNIFIERS` after a `\`: text, the escape `write_task_fields` writes. */
const ESCAPED_SIGNIFIER = /\\(?=[📅⏳✅🔁🔺⏫🔼🔽⏬🛫➕❌🆔⛔🏁])/gu

/**
 * `split_task_fields`: the Tasks fields at the end of a task's first line,
 * before an optional ` ^anchor`, read out of it, with the one space before
 * the first; a signifier read as none stays, counted. A signifier after a `\`
 * is text, and the `\` goes. With none read, the line is kept as
 * written, less those escapes.
 */
export function splitTaskFields(
  line: string,
  done: boolean,
): { text: string; fields: Array<[string, string]>; unread: number } {
  const anchorAt = BLOCK_ANCHOR.exec(line)?.index ?? line.length
  const head = line.slice(0, anchorAt)
  const starts = [...head.matchAll(TASK_SIGNIFIER)]
    .map((match) => match.index)
    .filter((at) => head.charAt(at - 1) !== '\\')
  const kept = [head.slice(0, starts[0] ?? head.length).replace(LAST_WS, '')]
  const fields: Array<[string, string]> = []
  starts.forEach((at, i) => {
    const segment = head.slice(at, starts[i + 1] ?? head.length)
    const signifier = String.fromCodePoint(segment.codePointAt(0) as number)
    const field = taskField(signifier, trim(segment.slice(signifier.length)), done)
    if (field === null) kept.push(segment.replace(TRAILING_WS, ''))
    else fields.push(field)
  })
  const text =
    fields.length === 0
      ? line.replace(ESCAPED_SIGNIFIER, '')
      : kept
          .filter((part) => part !== '')
          .join(' ')
          .replace(ESCAPED_SIGNIFIER, '') + line.slice(anchorAt)
  return { text, fields, unread: kept.length - 1 }
}

/** `tasks_recurrence_words`: the Tasks recurrence a `repeat` rule is written as, if it reads back as it. */
function tasksRecurrenceWords(rule: string): string | null {
  const match = /^(\.?)\+(.+)([dwmy])$/.exec(rule)
  if (match === null) return null
  const [, dot, count, unit] = match as unknown as [string, string, string, string]
  const name = { d: 'day', w: 'week', m: 'month', y: 'year' }[unit as 'd' | 'w' | 'm' | 'y']
  const words = `every ${count === '1' ? name : `${count} ${name}s`}${dot === '' ? '' : ' when done'}`
  return tasksRecurrence(words) === rule ? words : null
}

/** `TASK_SIGNIFIER_KEYS`: the keys a task writes as signifiers, in the Tasks plugin's order. */
export const TASK_SIGNIFIER_KEYS = [
  'priority',
  'repeat',
  'scheduled_date',
  'due_date',
  'completed_at',
] as const

/** `task_signifier`: the Tasks signifier a task's `key` and `value` are written as, if it reads back as that value. */
export function taskSignifier(key: string, value: string, done: boolean): string | null {
  let written: string | null = null
  if (key === 'priority') {
    const at = PRIORITY_LEVELS.indexOf(value)
    written = at < 0 ? null : (['⏫', '🔼', '🔽'][at] as string)
  } else if (key === 'repeat') {
    const words = tasksRecurrenceWords(value)
    written = words === null ? null : `🔁 ${words}`
  } else {
    const signifier = { scheduled_date: '⏳', due_date: '📅', completed_at: '✅' }[
      key as 'scheduled_date' | 'due_date' | 'completed_at'
    ] as string | undefined
    written = signifier === undefined ? null : `${signifier} ${value}`
  }
  if (written === null) return null
  const read = splitTaskFields(written, done).fields
  return read.length === 1 && read[0]?.[0] === key && read[0][1] === value ? written : null
}

/**
 * `write_task_fields`: `line`, a task's first line, with `signifiers` at its
 * end. Its own signifiers are escaped when it would not read back as written
 * with them, its fields as `signifiers`, and no signifier left unread.
 */
export function writeTaskFields(
  line: string,
  signifiers: readonly string[],
  done: boolean,
): string {
  const fields = signifiers.join(' ')
  const joined = (text: string): string =>
    fields === '' ? text : text === '' ? fields : `${text} ${fields}`
  const plain = joined(line)
  const read = splitTaskFields(plain, done)
  const expected = splitTaskFields(fields, done).fields
  const same =
    read.text === line &&
    read.unread === 0 &&
    read.fields.length === expected.length &&
    read.fields.every(([key, value], i) => expected[i]?.[0] === key && expected[i]?.[1] === value)
  return same ? plain : joined(line.replace(/[📅⏳✅🔁🔺⏫🔼🔽⏬🛫➕❌🆔⛔🏁]/gu, '\\$&'))
}

type Kind = 'bullet' | 'paragraph' | 'verbatim'

interface Open {
  index: number
  /** The column its line starts at. */
  marker: number
  /** The column its text starts at, which its further lines are dedented by. */
  content: number
  kind: Kind
}

/** `Open::owns_from`: the column a later block must start at to be inside this one. */
const ownsFrom = (open: Open): number => (open.kind === 'bullet' ? open.content : open.marker + 1)

/**
 * `read_page_properties`: the buffer with its front matter and the Logseq
 * `key:: value` lines after it left blank, which a block's line numbers count.
 */
function blockText(normalized: string, names: PropertyNames): string {
  let at = frontMatterLength(normalized)
  for (const line of normalized.slice(at).split(/(?<=\n)/)) {
    const trimmed = trim(line)
    const property = splitPropertyLine(trimmed, names)
    const page = property !== null && trim(property.value) !== '' && !isBulletLine(trimmed)
    if (trimmed !== '' && !page) break
    at += line.length
  }
  return blanked(normalized, at)
}

/**
 * `front_matter_fence`: the bytes a front matter fence opening `normalized`
 * takes through its closing `---` line, `0` when none closes it.
 */
function frontMatterLength(normalized: string): number {
  const afterOpen = normalized.startsWith('---') ? normalized.slice(3) : null
  const close = afterOpen?.indexOf('\n---') ?? -1
  if (afterOpen === null || close < 0) return 0
  const tail = afterOpen.slice(close + 4)
  const lineEnd = tail.indexOf('\n')
  return 3 + close + 4 + (lineEnd < 0 ? tail.length : lineEnd + 1)
}

/** `normalized` with its first `length` bytes left blank, which a block's line numbers count. */
function blanked(normalized: string, length: number): string {
  return '\n'.repeat(normalized.slice(0, length).split('\n').length - 1) + normalized.slice(length)
}

/**
 * The line scan of `Scan` in `ParseMode::Document`, `foreign` for text from
 * outside, as a paste reads it. Unlike Rust's, it flattens nothing past the
 * import depth limit.
 */
class Scan {
  readonly blocks: DocumentBlock[] = []
  readonly warnings: string[] = []
  private readonly endsInCode: boolean[] = []
  private readonly open: Open[] = []
  /** The open fence, the column a foreign line must reach to stay in it, and its line. */
  private fence: { run: FenceRun; column: number; line: number } | null = null
  private blankRun: string[] = []
  private afterBlank = false
  private line = 0

  private readonly idLines: ReadonlySet<number> | null
  private readonly isId: IsId
  private readonly names: PropertyNames
  private readonly foreign: boolean

  constructor(
    idLines: ReadonlySet<number> | null,
    isId: IsId,
    names: PropertyNames,
    foreign = false,
  ) {
    this.idLines = idLines
    this.isId = isId
    this.names = names
    this.foreign = foreign
  }

  /** `parse_block_lines`: a blank line is held until the next line, which may take it. */
  scan(lines: readonly string[]): void {
    lines.forEach((line, index) => {
      const trimmed = trimStart(line)
      if (trimmed === '') {
        this.blankRun.push(line)
        this.afterBlank = true
        return
      }
      this.read(line, trimmed, index + 1)
      this.afterBlank = false
      this.blankRun = []
    })
  }

  private read(line: string, trimmed: string, number: number): void {
    this.line = number
    const indent = indentColumns(line)
    this.endFenceBefore(trimmed, indent, number)
    const fence = this.fence
    if (fence !== null) {
      this.fence = null
      if (this.idLines === null && anchorLine(trimmed, this.isId)) {
        this.append(line, false)
      } else {
        this.append(line, true)
        if (!closesFence(trimmed, fence.run)) this.fence = fence
      }
      return
    }
    const item = bulletMarker(trimmed)
    const property = splitPropertyLine(trimmed, this.names)
    if (item !== null && this.startsItem(trimmed, indent, item.len, item.ordered)) {
      this.bullet(trimmed, indent, item.len, number)
    } else if (headingLevel(trimmed) !== null) {
      this.pushBlock(trimmed, null, null, false, indent, indent, 'verbatim')
    } else if (property !== null && this.attachProperty(property, indent)) {
      return
    } else if (this.continues(trimmed, indent)) {
      this.append(line, false)
    } else {
      this.textBlock(trimmed, indent, number)
    }
  }

  /**
   * A fence left open ends before a foreign line left of the list item holding
   * it (CommonMark), or before a line carrying an id, with a warning.
   */
  private endFenceBefore(trimmed: string, indent: number, number: number): void {
    if (this.fence === null) return
    if (this.foreign && indent < this.fence.column) {
      this.fence = null
      return
    }
    const carriesId =
      this.idLines === null
        ? isBulletLine(trimmed) && trailingAnchor(trimmed, this.isId)
        : this.idLines.has(number)
    if (!carriesId) return
    const { run, line } = this.fence
    this.warnings.push(
      `the ${run.ch.repeat(run.len)} code fence opened on line ${line} is not closed; it ends ` +
        `before the block on line ${number}`,
    )
    this.fence = null
  }

  private startsItem(trimmed: string, indent: number, len: number, ordered: boolean): boolean {
    if (!this.continuesParagraph(indent)) return true
    const hasText = trim(trimmed.slice(len)) !== ''
    const inItem = this.open.some((open) => open.kind === 'bullet')
    if (ordered) return (hasText || inItem) && Number(trimmed.slice(0, len - 1)) === 1
    return hasText || inItem
  }

  private continuesParagraph(indent: number): boolean {
    const top = this.open.at(-1)
    if (top === undefined) return false
    return (
      top.kind !== 'verbatim' &&
      this.endsInCode[top.index] !== true &&
      !this.afterBlank &&
      indent >= this.itemColumn()
    )
  }

  private itemColumn(): number {
    return this.open.findLast((open) => open.kind === 'bullet')?.content ?? 0
  }

  /** `-` and `*` mark a bullet, `N.` and `N)` a numbered block, `+` none, a checkbox a task. */
  private bullet(trimmed: string, indent: number, len: number, number: number): void {
    const marker = trimmed.slice(0, len)
    const { state, rest } = splitBlockTaskMarker(bulletText(trimmed, len))
    const plain = state !== null || marker === '+'
    const style = /[.)]$/.test(marker) ? 'ordered' : 'bullet'
    const run = fenceRun(rest)
    const content = indent + len + 1
    this.pushBlock(rest, plain ? null : style, state, run !== null, indent, content, 'bullet')
    if (run !== null) this.fence = { run, column: content, line: number }
  }

  /** A paragraph, or a fence or a break, its first line's escape taken off. */
  private textBlock(trimmed: string, indent: number, number: number): void {
    const run = fenceRun(trimmed)
    const rule = isThematicBreak(trimmed)
    const text = rule ? trimmed : unescapeBareLine(trimmed)
    this.pushBlock(text, null, null, run !== null, indent, indent, rule ? 'verbatim' : 'paragraph')
    if (run !== null) this.fence = { run, column: this.itemColumn(), line: number }
  }

  private pushBlock(
    content: string,
    listStyle: DocumentBlock['listStyle'],
    todoState: TodoState | null,
    isCode: boolean,
    marker: number,
    column: number,
    kind: Kind,
  ): void {
    while (this.open.length > 0 && ownsFrom(this.open.at(-1) as Open) > marker) this.open.pop()
    this.blocks.push({
      line: this.line,
      depth: this.open.length,
      content,
      contentAsWritten: content,
      listStyle,
      todoState,
      properties: [],
      propertyLines: [],
      anchor: null,
    })
    this.endsInCode.push(isCode)
    this.open.push({ index: this.blocks.length - 1, marker, content: column, kind })
  }

  /** A fence or a break is never continued: it starts a block wherever it stands. */
  private continues(trimmed: string, indent: number): boolean {
    const top = this.open.at(-1)
    if (top === undefined || top.kind === 'verbatim') return false
    const ownBlock = fenceRun(trimmed) !== null || isThematicBreak(trimmed)
    if (top.kind === 'bullet' && indent >= top.content) return !ownBlock
    return !this.afterBlank && !ownBlock
  }

  /** `append_source_line`: the line and the blank lines before it, less the text's indent. */
  private append(line: string, isCode: boolean): void {
    const top = this.open.at(-1) as Open
    const block = this.blocks[top.index] as DocumentBlock
    for (const blank of this.blankRun) block.content += `\n${dedent(blank, top.content)}`
    const text = dedent(line, top.content)
    block.content += `\n${isCode ? unescapeCodeLine(text) : unescapeContinuation(text)}`
    this.endsInCode[top.index] = isCode
  }

  /**
   * `property_line` then `attach_property`: a `key:: value` line belongs to
   * the innermost open block at or left of it, unless its key is one only the
   * app writes, or no block is. Returns whether it was one.
   */
  private attachProperty(property: { key: string; value: string }, indent: number): boolean {
    // Text from outside clears nothing: its `key::` is text.
    if (this.foreign && trim(property.value) === '') return false
    const owner = this.open.findLast((open) => open.marker <= indent)
    if (owner === undefined || FOLDED_RESERVED_KEYS.has(foldPropertyKey(property.key))) {
      return false
    }
    const block = this.blocks[owner.index] as DocumentBlock
    block.properties.push([property.key, readSourcePropertyValue(property.value)])
    block.propertyLines.push(this.line)
    return true
  }

  /**
   * The Tasks fields each task line ends with, as the Rust scan reads
   * them at the line. Read here once the anchors are, which reads alike but for
   * a `^word` the fields leave last, which Rust then reads as the anchor.
   */
  readTaskFields(): void {
    let unread = 0
    for (const block of this.blocks) {
      block.contentAsWritten = block.content
      const [first = '', ...rest] = block.content.split('\n')
      if (block.todoState === null) continue
      const read = splitTaskFields(first, block.todoState === 'DONE')
      unread += read.unread
      block.content = [read.text, ...rest].join('\n')
      block.properties.unshift(...read.fields)
      block.propertyLines.unshift(...read.fields.map(() => block.line))
    }
    if (unread > 0) {
      this.warnings.unshift(`${unread} Tasks signifier(s) could not be read and were kept as text`)
    }
  }

  /** `extract_block_anchors`: the `^ID` ending a block's text, unless that text ends in code. */
  extractAnchors(): void {
    this.blocks.forEach((block, i) => {
      if (this.endsInCode[i] === true) return
      const anchor = BLOCK_ANCHOR.exec(block.content)
      if (anchor === null) return
      block.content = block.content.slice(0, anchor.index)
      block.anchor = anchor[1] ?? null
    })
  }
}

/** `unescape_bare_line`: a first line written with no marker, its escape off. */
function unescapeBareLine(text: string): string {
  return text.startsWith('\\') && needsBareLineEscape(text.slice(1), true) ? text.slice(1) : text
}

/** `text` with its line ends `\n` and less a leading BOM, as `import::source_outline` reads it. */
function readerText(text: string): string {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
}

/** `unescape_continuation` in a Document buffer. */
function unescapeContinuation(text: string): string {
  return text.startsWith('\\') && needsDocumentLineEscape(text.slice(1)) ? text.slice(1) : text
}

/** `unescape_code_line`. */
function unescapeCodeLine(text: string): string {
  return text.startsWith('\\') && needsAnchorLineEscape(text.slice(1)) ? text.slice(1) : text
}

/**
 * `text`, a Document buffer, read into blocks: with `lineIds` (the id each line
 * carries beside the text, one entry per line) as `import::parse_document_text`
 * reads it, and with none as `parse_document_outline` reads a buffer with each
 * block's `^ID` written in it.
 * A blank line separates blocks, but neighbouring list lines need none; a
 * paragraph's lines run to the next blank line; a heading, a fence and a
 * break start a block wherever they stand, and a heading or a
 * break is a block of one line that owns nothing; a line holding only
 * `\` is an empty block, or inside a block an empty line. The front
 * matter and the page's `key:: value` lines after it are no block's. With no
 * ids beside the lines, `isId` tells which `^word` is one. `names` are the
 * property names beyond a to z of the page's space.
 */
export function parseDocument(
  text: string,
  lineIds: ReadonlyArray<string | null | undefined> | null,
  isId: IsId = isUlid,
  names: PropertyNames = [],
): DocumentReading {
  const idLines = lineIds && new Set(lineIds.flatMap((id, i) => (id == null ? [] : [i + 1])))
  const scan = new Scan(idLines, isId, names)
  scan.scan(blockText(readerText(text), names).split('\n'))
  if (idLines === null) scan.extractAnchors()
  scan.readTaskFields()
  return { blocks: scan.blocks, warnings: scan.warnings }
}

/** The line that names the files of a copied block, which a paste of blocks gives its copy. */
const FILES_LINE = /^ *attachments:: \[[^[\]]*\]\(attachment:[\w-]+\).*(?:\n|$)/gm

/** That line for `files`, as the backend writes it (`scoped_attachment_links`). */
export const filesLine = (files: readonly Pick<AttachmentRow, 'id' | 'filename'>[]): string =>
  `attachments:: ${files
    .map(({ id, filename }) => `[${filename.replace(/[[\]\r\n]/g, '')}](attachment:${id})`)
    .join(', ')}`

/** The Document text of a copy without its files' lines, for where it goes in as text. */
export const withoutFiles = (documentText: string): string => documentText.replace(FILES_LINE, '')

/**
 * `text` pasted from outside, read into blocks as `import::parse_pasted_text`
 * reads it: as a Document buffer, but with no page properties, a
 * `key::` with no value kept as text, a fence ended by a line left of the list
 * item holding it, and a trailing `^word` that is no block id kept in the text,
 * a space before it. So `- x` and `* x` are bulleted blocks, `1. x` a numbered
 * one, `+ x` a plain one and `- [ ] x` a task.
 */
export function parsePastedText(text: string, names: PropertyNames = []): DocumentBlock[] {
  return readPastedText(text, names).blocks
}

/**
 * `import::read_pasted_text`: {@link parsePastedText} with the warnings of
 * what it read lossily. A front matter block at byte 0, which a page copy
 * opens with, is no block, with one warning.
 */
export function readPastedText(text: string, names: PropertyNames = []): DocumentReading {
  const normalized = readerText(text)
  const front = frontMatterLength(normalized)
  const scan = new Scan(null, isUlid, names, true)
  scan.scan(blanked(normalized, front).split('\n'))
  scan.extractAnchors()
  for (const block of scan.blocks) {
    const word = block.anchor
    if (word === null || BLOCK_ID.test(word)) continue
    block.content = `${block.content}${block.content === '' ? '' : ' '}^${word}`
    block.anchor = null
  }
  scan.readTaskFields()
  if (front > 0) {
    scan.warnings.push("the front matter the text opens with is a page's, so it was not pasted")
  }
  return { blocks: scan.blocks, warnings: scan.warnings }
}

/**
 * A Markdown file read into blocks as `import::parse_markdown_file` reads one:
 * as {@link parsePastedText} reads text, but with its front
 * matter and the `key:: value` lines before its first block the page's, and a
 * trailing `^word` its block's anchor, which an Obsidian link may name.
 */
export function parseMarkdownFile(text: string, names: PropertyNames = []): DocumentBlock[] {
  const scan = new Scan(null, isUlid, names, true)
  scan.scan(blockText(readerText(text), names).split('\n'))
  scan.extractAnchors()
  scan.readTaskFields()
  return scan.blocks
}

/** Where a written line puts what is under it: whether it opens with a list marker, and its text's column. */
interface LineLayout {
  marked: boolean
  /** The column its property lines and children are written at. */
  childColumn: number
}

/** `line`'s layout as the scan reads it: past a list marker, else two columns past its indent. */
export function lineLayout(line: string): LineLayout {
  const marker = bulletMarker(trimStart(line))
  return {
    marked: marker !== null,
    childColumn: indentColumns(line) + (marker === null ? 2 : marker.len + 1),
  }
}

/** The checkbox `todoState` is written as, `null` outside the alphabet (`task_marker_for`). */
function checkboxOf(todoState: string | null): string | null {
  return todoState !== null && Object.hasOwn(TASK_STATE_TO_MARKER, todoState)
    ? TASK_STATE_TO_MARKER[todoState as TodoState]
    : null
}

/** Where {@link DocumentLayout.place} puts a block, and what it opens with. */
export interface DocumentPlace {
  /** Whether a blank line goes before it. */
  blank: boolean
  indent: string
  /** `- `, `N. `, `+ ` or nothing. */
  marker: string
  /** `[x] ` and the like, or nothing. */
  taskMarker: string
  /** The indent of its property lines and children. */
  childIndent: string
}

/**
 * `DocumentLayout` (`markdown.rs`): where a Document buffer's walk stands, for
 * each open depth the column its block's children are written at, and whether
 * the block before opens with a marker.
 */
export class DocumentLayout {
  private readonly open: number[]
  private previous: boolean | null

  constructor(open: number[] = [], previous: boolean | null = null) {
    this.open = open
    this.previous = previous
  }

  /** Whether the block placed last opens with a marker; null before any. */
  get previousMarked(): boolean | null {
    return this.previous
  }

  /**
   * `place`: a block at `depth`, its `listMarker` (`- `, `N. ` or nothing) and
   * its task state. A blank line goes before it unless it and the block before
   * both open with a marker. A state in the checkbox alphabet makes it a
   * task, `- [ ] `, whatever its list marker, and another state leaves it
   * none. A plain block is bare at the top, but a `+` item under any block,
   * where an indented bare line would continue a list block and read as
   * code to other tools past four columns, and where
   * `opensMisread`, a first block an import would misread bare: one opening
   * the buffer with `---`, which would open front matter, or a file with `# `,
   * which a file import takes for the page's title. A bare parent's children
   * sit two columns in, the `+ ` marker's width.
   */
  place(
    depth: number,
    listMarker: string,
    todoState: string | null,
    opensMisread: boolean,
  ): DocumentPlace {
    if (this.open.length > depth) this.open.length = depth
    const parent = this.open.at(-1)
    const column = parent ?? 0
    const checkbox = checkboxOf(todoState)
    let marker = ''
    if (checkbox !== null) marker = '- '
    else if (todoState === null && listMarker !== '') marker = listMarker
    else if (parent !== undefined || opensMisread) marker = '+ '
    const marked = marker !== ''
    const blank = this.previous !== null && !(this.previous && marked)
    this.previous = marked
    const child = column + (marked ? marker.length : 2)
    this.open.push(child)
    return {
      blank,
      indent: ' '.repeat(column),
      marker,
      taskMarker: checkbox === null ? '' : `[${checkbox}] `,
      childIndent: ' '.repeat(child),
    }
  }
}

/**
 * `push_block_bullet` in a Document buffer: the markers and the first line,
 * escaped when it would read as something else, then the further lines at the
 * text's column, each escaped that would read as anything but that line of
 * the block. Outside a fence an escaped line opens none, so only the first
 * line can. Returns whether the last line is code (`CodeLines::last`). With
 * `names`, a line shaped like a property's under a name not there is no
 * escape's; `null` escapes it too, for a reader that has the name or not.
 */
export function pushDocumentLines(
  lines: string[],
  indent: string,
  listMarker: string,
  taskMarker: string,
  text: string,
  names: PropertyNames | null = null,
): boolean {
  const [first = '', ...rest] = text.split('\n')
  const markers = listMarker + taskMarker
  let head = indent + markers
  if (first === '' && markers !== '') {
    head = indent + markers.trimEnd()
  } else {
    const escape =
      listMarker === ''
        ? needsBareLineEscape(first, rest.length > 0, names)
        : taskMarker === '' && needsTaskMarkerEscape(first)
    head += (escape ? '\\' : '') + first
  }
  lines.push(head)
  let fence = documentFenceOpener(head)
  let last = fence !== null
  const column = indent + ' '.repeat(listMarker.length)
  for (const line of rest) {
    const escape =
      fence === null ? needsDocumentLineEscape(line, names) : needsAnchorLineEscape(line)
    const written = column + (escape ? '\\' : '') + line
    last = fence !== null
    if (fence !== null && closesFence(written, fence)) fence = null
    lines.push(written)
  }
  return last
}
