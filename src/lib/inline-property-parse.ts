/**
 * inline-property-parse — pure parser for inline `key:: value` property lines
 * typed directly into a block.
 *
 * The `::` property picker inserts `key:: ` inline text; before this module
 * nothing ever parsed the typed value back OUT of the block at save time, so
 * the documented "pick a key, type its value, it commits" flow silently left
 * the text literal and wrote no property. The block-flush path
 * (`use-block-flush.ts`) now runs this parser on save and commits each parsed
 * property via the typed property API, stripping a property line from the
 * committed content ONLY after its write succeeds.
 *
 * The line-level semantics deliberately mirror the Logseq import parser
 * (`parse_logseq_markdown` in `agaric-engine/src/import/outline.rs`) so inline entry and file
 * import agree on what a property line IS:
 *
 *   - A line is a property line when, after trimming, it splits at the FIRST
 *     `::` followed by a space or a tab into a valid key and a non-empty
 *     value (`split_property_line` in `import/properties.rs`).
 *   - Keys match the alphabet `op::validate_set_property` enforces
 *     ({@link isPropertyKeyShaped}); a line under a name beyond a to z is a
 *     property's only where the space has the name, which the commit checks.
 *     Free-form text containing `:: ` mid-sentence (URLs, prose, `std::vector`)
 *     never matches because the LHS is not a valid key or there is no separator.
 *   - `key::` / `key:: ` with no value is NOT a property line — the text
 *     stays literal, as import and paste read it (only Edit as Markdown reads
 *     it as clearing the property). There is no explicit
 *     empty-value check enforcing this, since no input could reach one. The
 *     property is STRUCTURAL: `raw.trim()` runs before the
 *     separator search, so the separator's trailing space or tab can never be
 *     the last character and the value slice always keeps a non-whitespace
 *     char. Reorder those two steps and this mirror breaks with nothing
 *     pointing at it.
 *   - Reserved / exporter-managed keys (`FRONTMATTER_RESERVED_KEYS` in
 *     `import/properties.rs`, e.g. `space`, `template`), in any spelling
 *     ({@link foldPropertyKey}), are never parsed. DIVERGENCE from
 *     the importer: import DROPS such lines (round-trip filter); here the line
 *     stays literal instead — silently deleting text a user just typed would
 *     be data loss, while an imported file's reserved lines are
 *     exporter-noise by construction.
 *   - Lines inside fenced code blocks (``` or ~~~ delimiters) are never
 *     property lines, mirroring the importer's `line_is_code` guard.
 *   - HARD BREAKS: block content arrives SERIALIZED (see
 *     `markdown-serialize.ts`), where a Shift+Enter hard break is a bare
 *     newline, or — next to an empty line, and in content stored
 *     before D2 — a trailing `\` before the newline, while a LITERAL
 *     backslash is escaped to `\\`. A non-final line ending in an odd
 *     trailing-backslash run therefore ends in the break marker, never value
 *     text — it is dropped before parsing (else `context:: home` + Shift+Enter
 *     would store `home\`), and `stripPropertyLines` removes a marker left
 *     dangling on the new last line when the original last line is stripped.
 *
 * Everything here is pure and IPC-free; the flush integration owns the
 * actual `set_property` writes and the strip-only-on-success policy.
 */

import { trailingBackslashRun } from '@/editor/markdown-parse/vocab'
import type { PropertyDefinition, PropertyList } from '@/lib/bindings'
import { parseDatetimeInput } from '@/lib/datetime-value'
import { readFiniteNumber, splitListItems } from '@/lib/property-list'

/**
 * Keys the parser never treats as inline properties. Mirrors
 * `FRONTMATTER_RESERVED_KEYS` in `src-tauri/agaric-engine/src/import/properties.rs`:
 * keys the exporter manages and keys only the app writes, such as
 * `space`, the space a page belongs to.
 *
 * DRIFT WARNING — this key set is duplicated in FOUR places and
 * nothing checks them against each other. Change one, change all four:
 *   1. here — `INLINE_PROPERTY_RESERVED_KEYS` (TypeScript);
 *   2. `FRONTMATTER_RESERVED_KEYS` in `src-tauri/agaric-engine/src/import/properties.rs`;
 *   3. the page-property `key NOT IN (…)` in `export_page_markdown_inner`
 *      (`src-tauri/src/commands/pages/markdown.rs`);
 *   4. the descendant-property `key NOT IN (…)` in that same function.
 * Sites 3 and 4 are literal SQL, so grepping for either constant name will
 * NOT find them. `inline-property-parse.test.ts` pins THIS copy against a
 * hardcoded literal; no test yet pins the copies against each other across
 * languages, so a Rust- or SQL-side change still drifts silently.
 */
export const INLINE_PROPERTY_RESERVED_KEYS: ReadonlySet<string> = new Set([
  'space',
  'is_space',
  'created_at',
  'completed_at',
  'repeat-seq',
  'repeat-origin',
  'template',
  'attachments',
])

/**
 * A property key as every surface matches it against the reserved keys and
 * the property definitions: ASCII case folded and `-` read as
 * `_`, so `Due-Date` is `due_date`. No aliases: `due` is not `due_date`.
 * Mirrors `fold_property_key` in `src-tauri/agaric-engine/src/import/properties.rs` for
 * a valid key ({@link isInlinePropertyKey}), the only kind any caller has.
 */
export function foldPropertyKey(key: string): string {
  return key.replaceAll('-', '_').replace(/[A-Z]/g, (c) => c.toLowerCase())
}

/** {@link INLINE_PROPERTY_RESERVED_KEYS}, each folded by {@link foldPropertyKey}. */
export const FOLDED_RESERVED_KEYS: ReadonlySet<string> = new Set(
  [...INLINE_PROPERTY_RESERVED_KEYS].map(foldPropertyKey),
)

/**
 * `is_plain_property_key` in agaric-store: 1–64 chars of `[A-Za-z0-9_-]`, the
 * names a property can be made under.
 */
export function isInlinePropertyKey(key: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(key)
}

/** `is_valid_property_key` in agaric-store: the names a space can have, of any alphabet. */
export function isPropertyKeyShaped(key: string): boolean {
  return /^[\p{Alphabetic}\p{N}\p{M}_-]{1,64}$/u.test(key)
}

/** A name a space can have and no property can be made under: one beyond a to z. */
export function isBeyondPlainKey(key: string): boolean {
  return isPropertyKeyShaped(key) && !isInlinePropertyKey(key)
}

/**
 * `PropertyNames::key` in agaric-store: the property key `typed` names, itself
 * for a plain one, and for any other the spelling of it in `names`, a space's,
 * in either Unicode form; null for one not there.
 */
export function knownPropertyKey(typed: string, names: readonly string[]): string | null {
  if (isInlinePropertyKey(typed) || names.includes(typed)) return typed
  const form = typed.normalize('NFC')
  return names.find((name) => name.normalize('NFC') === form) ?? null
}

/**
 * The one of `keys` that `typed` names: the one spelled so, else the only one it
 * folds to ({@link foldPropertyKey}), as `Due-Date` names `due_date`; else `typed`.
 * A name beyond a to z is matched as {@link knownPropertyKey} does.
 */
export function knownSpelling(typed: string, keys: readonly string[]): string {
  if (!isInlinePropertyKey(typed)) return knownPropertyKey(typed, keys) ?? typed
  const folded = foldPropertyKey(typed)
  const alike = new Set(keys.filter((key) => foldPropertyKey(key) === folded))
  return alike.size === 1 ? ([...alike][0] as string) : typed
}

/** The key a name typed for a property makes: its spaces are hyphens (`Reading time` is `Reading-time`). */
export function typedPropertyKey(name: string): string {
  return name.trim().replace(/\s+/g, '-')
}

/**
 * Whether a serialized non-final line ends with a hard-break marker `\`: a
 * literal backslash is escaped to `\\` (see `ALWAYS_ESCAPE` in
 * `markdown-serialize.ts`), so an ODD trailing run ends in the marker.
 */
function endsWithHardBreakMarker(line: string): boolean {
  return trailingBackslashRun(line) % 2 === 1
}

export interface InlinePropertyLine {
  /** Trimmed, validated property key. */
  key: string
  /** Trimmed, non-empty value text (everything after the first `":: "`). */
  value: string
  /** 0-based index into `content.split('\n')` — used for selective stripping. */
  lineIndex: number
}

/** `fence_run` (`import/fences_links.rs`): a backtick fence's run (its info holding no backtick) or a tilde fence's. */
const FENCE_OPEN = /^(`{3,}(?![\s\S]*`)|~{3,})/

/** `closes_fence` (`import/fences_links.rs`) on a trimmed line: a run of the fence's character at least as long. */
function closesFence(trimmed: string, fence: string): boolean {
  return trimmed.length >= fence.length && trimmed === fence.charAt(0).repeat(trimmed.length)
}

/**
 * Parse every property line out of a block's content. Returns one entry per
 * line that is EXACTLY a property line per the importer's rules (see module
 * docstring). Lines that don't qualify — invalid key, empty value, reserved
 * key, inside a code fence — are simply not reported and therefore stay in
 * the content untouched.
 */
export function parseInlineProperties(content: string): InlinePropertyLine[] {
  const result: InlinePropertyLine[] = []
  let fence: string | null = null
  const lines = content.split('\n')
  for (const [lineIndex, line] of lines.entries()) {
    // Drop the hard-break marker (`\` before the newline) from a non-final
    // line so it never leaks into the parsed value. The last line has no
    // following newline, so a trailing `\` there is literal text.
    const isLast = lineIndex === lines.length - 1
    const raw = !isLast && endsWithHardBreakMarker(line) ? line.slice(0, -1) : line
    const trimmed = raw.trim()
    // Fenced code guard — mirror the importer's `line_is_code`: the delimiter
    // lines and everything between them are code, never properties.
    if (fence !== null) {
      if (closesFence(trimmed, fence)) fence = null
      continue
    }
    // An opener line falls through: no key starts with a backtick or a tilde.
    fence = FENCE_OPEN.exec(trimmed)?.[1] ?? null
    const sepIndex = trimmed.search(/::[ \t]/)
    if (sepIndex === -1) continue
    const key = trimmed.slice(0, sepIndex).trim()
    // `value` is structurally non-empty and needs no emptiness guard:
    // `trimmed` is fully right-trimmed, so its last character is never
    // whitespace, so the matched separator's trailing space or tab can never
    // BE that last character — the slice below therefore always keeps at least
    // one trailing non-whitespace char. A typed `key:: ` reaches this loop as
    // `key::` (no separator at all) and is rejected by the `sepIndex === -1`
    // check above instead; see the "rejects an empty value" test.
    const value = trimmed.slice(sepIndex + 3).trim()
    if (!isPropertyKeyShaped(key)) continue
    if (FOLDED_RESERVED_KEYS.has(foldPropertyKey(key))) continue
    result.push({ key, value, lineIndex })
  }
  return result
}

/**
 * Remove the given (0-based) line indexes from `content`, joining the
 * remaining lines with `\n`. The flush integration calls this with ONLY the
 * lines whose property writes succeeded, so a rejected write leaves its line
 * literal (nothing lost). Lines that were a paragraph of their own take one
 * blank separator line with them, so no empty paragraph is left where they were.
 */
export function stripPropertyLines(content: string, lineIndexes: ReadonlySet<number>): string {
  const lines = content.split('\n')
  const blank = (i: number) => (lines[i] as string).trim() === ''
  const kept: string[] = []
  for (let i = 0; i < lines.length; i += 1) {
    if (!lineIndexes.has(i)) {
      kept.push(lines[i] as string)
      continue
    }
    let end = i
    while (lineIndexes.has(end + 1)) end += 1
    const ownParagraph = (i === 0 || blank(i - 1)) && (end === lines.length - 1 || blank(end + 1))
    if (ownParagraph && end < lines.length - 1) end += 1
    else if (ownParagraph) kept.pop()
    i = end
  }
  // When the ORIGINAL last line is stripped, the line that becomes the new
  // last one may still carry its hard-break marker (`notes\` + newline +
  // `key:: value` → strip → `notes\`). A marker with no following line is a
  // dangling literal backslash after reparse — drop it.
  const last = kept.at(-1)
  if (last !== undefined && lineIndexes.has(lines.length - 1) && endsWithHardBreakMarker(last)) {
    kept[kept.length - 1] = last.slice(0, -1)
  }
  return kept.join('\n')
}

/** The typed `setProperty` params one inline property line is written with. */
export interface InlineSetPropertyParams {
  blockId: string
  key: string
  valueText?: string
  valueNum?: number
  valueDate?: string
  valueBool?: boolean
  /** A list's items; a ref list's are the names as typed, which `set_property` resolves. */
  valueList?: PropertyList
}

/**
 * Build the typed `setProperty` params for an inline value, honouring the
 * key's property DEFINITION the same way the drawer does
 * (`buildPropertyParams` in property-save-utils):
 *
 *   - no definition / `text` / `select` → `valueText` (the backend enforces
 *     select-option membership; a rejection leaves the line literal),
 *   - `number` → parsed via `Number`; an unparseable value returns `null`
 *     (treated as a rejected write — line stays literal) instead of writing
 *     `NaN` or silently coercing,
 *   - `date` → `valueDate`, but only for the app's `YYYY-MM-DD` storage
 *     shape (`getTodayString` / the drawer's date input). The backend only
 *     rejects EMPTY `value_date` (see `validate_set_property`), so passing
 *     free text through would store a garbage date that downstream agenda
 *     code parses as ISO 8601. Anything else returns `null` — line stays
 *     literal,
 *   - `datetime` → `valueDate`, the canonical UTC value `parseDatetimeInput`
 *     reads (a zone-less time is the device's); a day alone or anything else
 *     returns `null` — line stays literal,
 *   - `boolean` → only the exact strings `true` / `false` are accepted;
 *     anything else returns `null`. DIVERGENCE from the drawer, which maps
 *     any non-'true' string to `false` — fine for a checkbox UI, silent data
 *     mangling for free-typed text,
 *   - `ref` → `valueText`, which the backend reads as a block id, `[[Title]]`
 *     or a page title in the block's space and refuses when it
 *     names no one block (the line stays literal),
 *   - a definition that holds several values → `valueList`, the
 *     value's items (`splitListItems`), each read as one value of the item
 *     type is above; one that cannot be, or no item at all, refuses the line.
 *
 * Returns `null` when the value cannot be represented for the key's type;
 * the caller must then leave the property line literal in the content.
 */
export function buildInlinePropertySetParams(
  blockId: string,
  key: string,
  value: string,
  def: PropertyDefinition | null,
): InlineSetPropertyParams | null {
  if (def?.multiple === true) {
    const valueList = listItems(value, def.value_type)
    return valueList === null ? null : { blockId, key, valueList }
  }
  switch (def?.value_type) {
    case 'number': {
      const num = Number(value)
      return Number.isNaN(num) ? null : { blockId, key, valueNum: num }
    }
    case 'date': {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
      return { blockId, key, valueDate: value }
    }
    case 'datetime': {
      const canonical = parseDatetimeInput(value)
      return canonical === null ? null : { blockId, key, valueDate: canonical }
    }
    case 'boolean': {
      if (value !== 'true' && value !== 'false') return null
      return { blockId, key, valueBool: value === 'true' }
    }
    case undefined:
    default: {
      // No definition yet, text/select, or a ref the backend resolves — all
      // send value_text.
      return { blockId, key, valueText: value }
    }
  }
}

/** The items of a list line under an item type, or null when one does not read as it. */
function listItems(value: string, valueType: string): PropertyList | null {
  const items = splitListItems(value)
  if (items.length === 0) return null
  const list: PropertyList = []
  for (const item of items) {
    if (valueType === 'number') {
      const num = readFiniteNumber(item)
      if (num === null) return null
      list.push(num)
    } else if (valueType === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(item)) {
      return null
    } else if (valueType === 'datetime') {
      const canonical = parseDatetimeInput(item)
      if (canonical === null) return null
      list.push(canonical)
    } else {
      list.push(item)
    }
  }
  return list
}
