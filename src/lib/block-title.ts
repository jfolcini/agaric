/**
 * The resolve-store title — one owner, one shape.
 *
 * The shared resolve store (`@/stores/resolve`) holds ONE
 * `{ title, deleted }` per `${spaceId}::${ulid}`, and `set` / `batchSet`
 * diff on the title's BYTES. So every writer that can reach the same id has
 * to compute the same string, or the last writer wins, `version` bumps, and
 * every version-subscribed consumer re-renders — for a value that did not
 * really change. The enumeration of writers is pinned by a test
 * (`resolve-store-title-seed-parity.test.ts`, which reads this source tree
 * and fails on an unregistered writer).
 *
 * ## The invariant
 *
 * `block_type` decides the shape, and {@link resolveStoreTitle} is the ONLY
 * place that decision is made:
 *
 *   - `content` → {@link normalizeBlockRefTitle}: the first line as the block
 *     shows it, without its Markdown marks, Untitled-substituted, capped to
 *     {@link TITLE_MAX_LEN}. A block ref is a chip; a chip shows one short
 *     line. A reference in that line stays its target's id between two
 *     private-use characters, since the target can be renamed or not be loaded
 *     yet; {@link fillTitleRefs} names it when the title is read. A page's own
 *     title may hold a `[[ULID]]`, which must reach its editor as it is.
 *   - `page` / `tag` → {@link untitledOr}: Untitled-substituted and
 *     otherwise VERBATIM — un-split and un-capped.
 *
 * The page/tag arm is not symmetry for its own sake. `batch_resolve`,
 * `get_block` and `search_blocks` all return `b.content` for EVERY block
 * type, so a page's namespaced path (`Eng/Platform/Observability`) and a
 * tag's name arrive at these writers too. `renderBlockLink` then runs
 * `getPageDisplayName(title, 'leaf')` over the stored value: cap it and the
 * leaf is wrong, or — if the cut lands before the last `/` — a NAMESPACE
 * SEGMENT renders as the page name; split it at the seed and the `title=`
 * attribute that exists to keep the full path available carries a partial
 * one. And `preload` writes page/tag titles verbatim under the same key, so
 * any capping or splitting writer churns against it on every sync.
 *
 * ## The writers
 *
 * Seed writers — title comes from a FETCHED row, so the gate applies. They
 * are listed in `DECLARED_WRITERS`
 * (`resolve-store-title-seed-parity.test.ts`), which is checked against the
 * source tree.
 *
 * Echo writers — the title is a value the caller just WROTE to the backend
 * (create / rename / delete), not a value it read back, so there is nothing
 * to normalise: it is non-blank by construction and already the exact bytes
 * a later `preload` will re-fetch. `TagList`, `useBlockTags`,
 * `useRichContentCallbacks`, the paste reducer, `page-rename`,
 * `usePageDeleteAction`, `onCreatePage` / `onCreateTag`, the journal /
 * date-picker page seeds, and `usePageCreation` (the New page dialog, whose
 * `Untitled` / `Untitled N` title from `resolve_page_title` is the PERSISTED
 * content, so it stays an untranslated literal to match what `preload` reads
 * back).
 *
 * ## The blank cells, and where the cache-miss signal lives
 *
 * The title is PURELY presentational. Whether a row is resolved is a separate
 * `resolved` boolean on `ResolveEntry` (`@/stores/resolve`), alongside
 * `deleted`, because one string cannot say both *what to show the user* and
 * *whether this row is resolved*: the two disagree for a row that resolved
 * successfully and is genuinely blank. Every seed writer normalises
 * unconditionally, blank included, so all four writers that can reach a
 * `content` id (`searchBlockRefs`, `fetchAndCacheLinks`, `handleNavigate`, the
 * `useBacklinkResolution` seed) produce byte-identical bytes for the same row.
 *
 * `resolved: false` is written by exactly one place — `fetchAndCacheLinks`'
 * unreturned-target branch, for an id `batch_resolve` did not hand back at all
 * (foreign-space or genuinely unknown). {@link unresolvedBlockLabel} /
 * {@link unresolvedTagLabel} are what a surface shows for such an id, and the
 * store's `resolveTitle` derives them from the FLAG rather than from whatever
 * string is sitting in `title` — so a stored title can never be mistaken
 * for a resolution verdict.
 *
 * Why not reuse `deleted`? Because `deleted: true` is a legitimate state for a
 * fully RESOLVED row (a soft-deleted block that `batch_resolve` returns with
 * its real title), so folding the two together would put every trashed block's
 * chip back on the `[[id…]]` label — the same two-meanings-in-one-field
 * mistake, one field over.
 */

import { parse } from '@/editor/markdown-serializer'
import { t as translate } from '@/lib/i18n'
import { findTextPieces, type MarkdownNode } from '@/lib/in-page-find/block-text'
import { getPageDisplayName } from '@/lib/page-display'

/**
 * The stored title's cap, shared so the seed and every consumer stay in sync
 * by construction.
 */
const TITLE_MAX_LEN = 60

/**
 * Shared "what does the user see for this title"
 * normalisation: a `null` or whitespace-only value (untrimmed content can
 * still hold real text around the whitespace, e.g. `'  foo  '`, so this is
 * a TRIMMED-empty test, not `=== ''`) becomes the localized "Untitled"
 * placeholder; anything else passes through unchanged.
 */
export function untitledOr(title: string | null): string {
  return title === null || title.trim() === '' ? translate('block.untitled') : title
}

/**
 * A reference in a stored block title: its target's id between U+E000 and
 * U+E001, after a `/` when it is a page link, which shows the title's last part.
 */
const TITLE_REF = /\uE000(\/?)([0-9A-Z]{26})\uE001/g

/** The text a block shows for `line`, each reference in it as a {@link TITLE_REF}. */
function shownLine(line: string): string {
  const { text } = findTextPieces(
    parse(line) as MarkdownNode,
    (id) => `\uE000${id}\uE001`,
    (id) => `\uE000/${id}\uE001`,
  )
  // A line that shows no text (a rule, an opening code fence) keeps its source.
  return text || line
}

/**
 * A stored title as it is shown: each reference in it by the title `titleOf`
 * finds, and by `…` where it finds none or that title holds a reference itself.
 */
export function fillTitleRefs(title: string, titleOf: (id: string) => string | undefined): string {
  return title.replace(TITLE_REF, (_, link: string, id: string) => {
    const target = titleOf(id)?.replace(TITLE_REF, '…') ?? '…'
    return link ? getPageDisplayName(target, 'leaf').label : target
  })
}

/** The ids of the references in a stored title. */
export function titleRefIds(title: string): string[] {
  return [...title.matchAll(TITLE_REF)].map((m) => m[2] as string)
}

/**
 * First line of `content` as the block shows it, Untitled-substituted if that
 * first line is blank or `content` is null. Content starting with `"\n"` — a real block
 * with real text on its second line — has an EMPTY first line, so this
 * (deliberately, matching the `((` picker row) resolves to "Untitled", not to the
 * second line's text: a chip shows one line, and there's no non-blank candidate
 * on that line.
 */
export function blockFirstLineOr(content: string | null): string {
  // Split on \n and strip a trailing \r: CRLF content would otherwise leave
  // the carriage return on the stored title, and that title is
  // PERSISTED and read by every consumer — including the aria-label a screen
  // reader announces — rather than feeding one picker label.
  return untitledOr(shownLine(content?.split('\n')[0]?.replace(/\r$/, '') ?? ''))
}

/**
 * A cut on a UTF-16 CODE UNIT boundary, when the unit before it is the HIGH
 * half of a surrogate pair (any astral character: emoji, most CJK extension
 * ideographs, musical symbols), keeps an unpaired high surrogate. That is not a rendering nicety: an unpaired
 * surrogate is not valid Unicode, serialises to U+FFFD (`EF BF BD`), and
 * shows the user a literal replacement box at the end of the title.
 *
 * The capped string is what gets STORED, so
 * one bad cut is persisted and re-read by every consumer of the title —
 * the chip, its hover tooltip, the deleted `aria-label`, `BlockZoomBar`'s
 * breadcrumb, `resolveBlockDisplay`'s query-result row. Drop the orphan.
 *
 * Deliberately narrow: this repairs an INVALID string, it does not attempt
 * grapheme-cluster segmentation. A cut through a combining mark or a ZWJ
 * emoji sequence still degrades the glyph, but the result is valid Unicode
 * and renders as readable text, so it stays out of scope here (and out of
 * `Intl.Segmenter`, which would change the cap's meaning from code units
 * to graphemes and with it every stored title's length).
 */
function withoutOrphanSurrogate(cut: string): string {
  const last = cut.charCodeAt(cut.length - 1)
  // 0xD800–0xDBFF is the high-surrogate range; a high surrogate at the very
  // end of the cut means its low half was left behind on the other side.
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut
}

/**
 * The canonical resolve-store block title: first line only, Untitled-
 * substituted, capped to {@link TITLE_MAX_LEN} chars, a reference counting as
 * one and never cut. Apply this ONCE at
 * every seed call site — see the module docblock above for why "once, at
 * the seed" (not at render) is load-bearing.
 */
export function normalizeBlockRefTitle(content: string | null): string {
  const firstLine = blockFirstLineOr(content)
  const units = firstLine.match(/\uE000\/?[0-9A-Z]{26}\uE001|./gs) ?? []
  return units.length > TITLE_MAX_LEN
    ? `${withoutOrphanSurrogate(units.slice(0, TITLE_MAX_LEN - 3).join(''))}...`
    : firstLine
}

/**
 * THE gate. Every resolve-store seed writer calls exactly this — the
 * `block_type === 'content'` test lives here and nowhere else, so a writer
 * cannot half-apply it and a new writer has one function to reach for. See
 * the module docblock for the invariant it encodes and for the full writer
 * enumeration this is applied at.
 *
 * `blockType` is typed as a loose string because that is what the bindings
 * hand back (`BlockRow.block_type: string`, `ResolvedBlock.block_type:
 * string`) — the closed `content | tag | page` domain is enforced by the
 * backend's `0005_block_type_check.sql`, not by the TS type. The test is
 * deliberately `=== 'content'` rather than `!== 'page' && !== 'tag'`:
 * capping a page path is the harm this exists to prevent, so an
 * unrecognised type must fall to the verbatim arm, not to the capping one.
 */
export function resolveStoreTitle(
  blockType: string | null | undefined,
  content: string | null,
): string {
  return blockType === 'content' ? normalizeBlockRefTitle(content) : untitledOr(content)
}

/**
 * How much of a ULID the unresolved labels below show. 8 of 26 characters:
 * enough to tell two broken chips apart in a bug report, short enough to sit
 * inside a chip. The value is shared so the labels and
 * `CACHE_MISS_FALLBACK_PATTERN` (`@/lib/query-result-utils`) cannot drift.
 */
const UNRESOLVED_ID_CHARS = 8

/**
 * The label a surface shows for a block id nothing is resolved for — either
 * absent from the resolve cache entirely, or present with `resolved: false`
 * (the `fetchAndCacheLinks` unreturned-target placeholder).
 *
 * This is a DISPLAY label derived from the entry's `resolved` flag,
 * not a value any seed writer stores as a row's title. That inversion is the
 * whole point: persisted as a title, the same string would make "is this
 * resolved" unanswerable without guessing at bytes. It is spelled out once,
 * here, so a change of shape reaches every surface at once (and
 * `resolveBlockDisplay`'s pattern, which must keep matching it, is documented
 * against this).
 */
export function unresolvedBlockLabel(id: string): string {
  return `[[${id.slice(0, UNRESOLVED_ID_CHARS)}...]]`
}

/** {@link unresolvedBlockLabel}'s tag-shaped sibling, for a `#[ULID]` target. */
export function unresolvedTagLabel(id: string): string {
  return `#${id.slice(0, UNRESOLVED_ID_CHARS)}...`
}

/**
 * {@link unresolvedBlockLabel}'s BLOCK-REF-shaped sibling, for a `((ULID))`
 * target. `unresolvedBlockLabel` is `[[id…]]`-shaped — correct for a
 * broken `[[ULID]]` PAGE link, wrong for a broken `((ULID))` BLOCK
 * reference, which `renderBlockRef` (`@/components/RichContentRenderer/
 * marks/blockRef`) shows via this shape instead so a broken chip says what
 * kind of thing broke. Hoisted out of that renderer's former local literal
 * so both the no-resolver fallback and the resolver's own "nothing resolved
 * for this id" path (which shares `resolveBlockTitle` with `renderBlockLink`
 * and would otherwise hand back the page-link shape) render identically.
 */
export function unresolvedBlockRefLabel(id: string): string {
  return `(( ${id.slice(0, UNRESOLVED_ID_CHARS)}... ))`
}
