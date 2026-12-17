import JSZip from 'jszip'

import { flushActiveDraft } from '@/lib/active-draft-flush'
import { unwrap } from '@/lib/app-error'
import { ATTACHMENT_REF_SCHEME, parseAttachmentRef } from '@/lib/attachment-ref'
import { commands, type PropertyRow } from '@/lib/bindings'
import { MAX_BATCH_BLOCK_IDS, readAttachment } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { listAllPropertyDefs } from '@/lib/property-save-utils'
import { requireActiveScope } from '@/lib/space-scope'
import { SPACE_FILE_PATH, type SpaceFile, type SpaceTag, pathTitle } from '@/lib/vault-import'

/**
 * Characters that are illegal in a path SEGMENT on common filesystems
 * (Windows being the strictest). Note `/` is deliberately NOT in this class:
 * a namespaced page title (`Project/Backend/API`) uses `/` as the namespace
 * separator, which we map to nested folders (#1446 Part A). Only the genuinely
 * illegal-per-segment characters are sanitized.
 */
const ILLEGAL_SEGMENT_CHARS_RE = /[\\:*?"<>|]/g

/**
 * The folder inside the export ZIP that holds emitted attachment bytes (#1490,
 * #2961). Both inline images and block-scoped file attachments are stored as
 * `attachment:<id>` refs that are not portable, so on export we write each
 * referenced attachment here and rewrite the markdown link to a relative path
 * into this folder so the exported link (image or plain file link) renders in
 * other tools.
 */
const ASSETS_DIR = 'assets'

/** Where the skip ledger goes, at the ZIP root: a folder import makes no page under `.agaric/`. */
const EXPORT_REPORT_PATH = '.agaric/export-report.txt'

/**
 * Matches BOTH an inline-image link (`![alt](attachment:<id>)`) and a plain
 * file link (`[label](attachment:<id>)`) whose URL is an internal
 * `attachment:<id>` ref. Group 1 is the optional leading `!` (present for
 * images, absent for block-scoped file attachments), group 2 is the
 * alt/label text, group 3 is the `attachment:<id>` URL.
 */
const ATTACHMENT_REF_RE = /(!?)\[([^\]]*)\]\((attachment:[^)\s]+)\)/g

/**
 * `path` as a Markdown link destination: a name with a space or a parenthesis
 * goes in `<…>`, since a bare destination ends at a space or an unbalanced
 * parenthesis and an import would read no link.
 */
function markdownDestination(path: string): string {
  return /[\s()]/.test(path) ? `<${path}>` : path
}

/**
 * Windows device names reserved case-insensitively regardless of extension
 * (`CON`, `con.txt`, `Nul.md` are all invalid on Windows) — matched against
 * the segment's basename (the part before its first `.`), not the whole
 * string, so `CON.tar.gz` is still caught via its `CON` basename.
 */
const RESERVED_DEVICE_NAME_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i

/**
 * Escape a segment whose basename is a Windows-reserved device name by
 * suffixing the basename with `_`, preserving whatever extension followed
 * (`CON` → `CON_`, `CON.txt` → `CON_.txt`, `nul.md` → `nul_.md`). Segments
 * whose basename isn't reserved are returned unchanged.
 */
function escapeReservedDeviceName(name: string): string {
  const dotIndex = name.indexOf('.')
  const basename = dotIndex === -1 ? name : name.slice(0, dotIndex)
  const rest = dotIndex === -1 ? '' : name.slice(dotIndex)
  if (!RESERVED_DEVICE_NAME_RE.test(basename.trimEnd())) return name
  return `${basename}_${rest}`
}

/**
 * Sanitize ONE path segment: trim it, strip illegal-per-segment characters,
 * neutralize path-traversal segments (`.` / `..` / any all-dots segment),
 * trim trailing dots/spaces, escape Windows-reserved device names, and fall
 * back to `Untitled` when nothing usable remains. The namespace separator `/`
 * is handled by the caller (split into segments) and never reaches here.
 *
 * Neutralizing a dots-only segment is a SECURITY requirement, not cosmetics: a
 * page titled `../../etc/passwd` would otherwise emit a ZIP entry
 * `../../etc/passwd.md`, a classic Zip-Slip path that escapes the extraction
 * root when the archive is unpacked by a naive tool. An EMPTY segment — the
 * leading one an absolute-looking title (`/etc/x`) produces when split — is NOT
 * dropped anywhere: it hits the same `Untitled` fallback, so `/etc/x` exports
 * as `Untitled/etc/x.md`. That extra level is harmless (it stays inside the
 * export root) and is pinned by a characterization test.
 *
 * This function therefore NEVER returns an empty string: every exit yields
 * either `Untitled` or a value of length ≥ 1. `titleToZipPath` relies on that
 * to join its segments without a length check.
 *
 * Trailing dots/spaces are trimmed (Windows silently strips them on write, so
 * `Notes.` and `Notes` would otherwise collide or resolve to a different name
 * than written) and a Windows-reserved device basename (`CON`, `NUL`, `COM1`,
 * …) is escaped, since a file by that exact name (with or without extension)
 * is invalid/dangerous to create on Windows. The trailing trim runs BEFORE the
 * final empty→fallback check so a segment that trims down to nothing (e.g. a
 * name made entirely of dots and spaces) still falls back to `Untitled`; the
 * device-name escape runs after it, which is safe because it can only lengthen
 * its argument, never empty it.
 */
export function sanitizeSegment(segment: string): string {
  let cleaned = segment.replace(ILLEGAL_SEGMENT_CHARS_RE, '_').trim()
  // A segment that is empty or consists solely of dots (`.`, `..`, `...`) is a
  // traversal/relative-path token, not a usable folder name — replace it.
  //
  // BELT-AND-BRACES, not load-bearing: this guard is subsumed by the trailing
  // `[. ]+$` trim below for EVERY input, not merely the tested ones. It fires
  // iff `cleaned` is `''` or matches `/^\.+$/`, and in both cases the trim
  // erases the string end-to-end and the re-check two lines down returns the
  // identical `'Untitled'`. It is kept as EXPLICIT, documented Zip-Slip intent
  // rather than leaning on a coincidence of the trim regex — so don't
  // "simplify" it away, and don't read it as the only thing holding the
  // traversal case. (Its mutants are permanently unkillable for the same
  // reason; see the equivalent-mutant ledger in export-graph.test.ts.)
  if (cleaned.length === 0 || /^\.+$/.test(cleaned)) return 'Untitled'

  cleaned = cleaned.replace(/[. ]+$/, '')
  if (cleaned.length === 0) return 'Untitled'

  return escapeReservedDeviceName(cleaned)
}

/**
 * Map a page title to its ZIP-relative path WITHOUT the `.md` extension,
 * splitting the namespace on `/` into nested folders (#1446 Part A). Each
 * segment is sanitized independently so the namespace hierarchy survives the
 * round-trip (`Project/Backend/API` → `Project/Backend/API`), fixing the prior
 * data-loss bug that flattened `/` to `_`. Empty segments (leading/trailing or
 * doubled slashes) are NOT dropped — `sanitizeSegment` maps each of them to
 * `Untitled`, so `/etc/x` becomes `Untitled/etc/x` and `a//b` becomes
 * `a/Untitled/b`. The extra level stays inside the export root, so this is a
 * layout quirk rather than a traversal hole; it is pinned by a characterization
 * test in `export-graph.test.ts`.
 *
 * No emptiness handling is needed here: `split` always yields ≥ 1 segment and
 * `sanitizeSegment` never returns an empty string, so the join can never
 * produce one either. (A `.filter(s => s.length > 0)` and a
 * `segments.length > 0 ? … : 'Untitled'` ternary used to guard both; both were
 * provably unreachable and were removed — see #3798.)
 */
function titleToZipPath(title: string): string {
  return title
    .split('/')
    .map((s) => sanitizeSegment(s))
    .join('/')
}

/**
 * Number of `../` hops needed to climb from a `.md` file at `zipPath` back to
 * the ZIP root, so an asset link resolves regardless of namespace depth. A page
 * at `Project/Backend/API.md` lives two folders deep, so its assets link is
 * `../../assets/<file>`.
 */
function relativePrefixForDepth(zipPath: string): string {
  const depth = zipPath.split('/').length - 1
  return '../'.repeat(depth)
}

/**
 * Return `base`, or a disambiguated variant, so a caller can add distinct
 * entries to a flat namespace tracked case-insensitively in `seen`. If
 * `base` is not already in `seen` it is returned as-is. Otherwise it is
 * first suffixed with the first 8 chars of `id` (the shared-prefix window
 * ULIDs minted in the same ~256ms bulk-import chunk can collide on, #2723);
 * if THAT still collides, an incrementing counter is appended until unique.
 * Whichever name is returned is added to `seen` (case-folded) before
 * returning, so callers never re-add it themselves.
 *
 * Shared by the page path-collision dedup inside {@link exportSpacePagesIntoZip}
 * (originally inline here, #1490/#2723) and the all-spaces exporter's
 * space-folder-name dedup (#2964) — both need the exact same "same name
 * twice must never overwrite one of them" guarantee.
 */
function disambiguate(base: string, id: string, seen: Set<string>): string {
  let candidate = base
  if (seen.has(candidate.toLowerCase())) {
    const withId = `${base}_${id.slice(0, 8)}`
    candidate = withId
    let suffixCounter = 2
    while (seen.has(candidate.toLowerCase())) {
      candidate = `${withId}-${suffixCounter}`
      suffixCounter += 1
    }
  }
  seen.add(candidate.toLowerCase())
  return candidate
}

/**
 * Map a name read as one path segment to a filesystem-safe one: a space's
 * display name as a top-level ZIP folder for {@link exportAllSpacesAsZip}
 * (#2964), a page title as the name of the one file it is saved to. Any `/`
 * it holds is flattened to `_` (not treated as a nesting separator, unlike
 * {@link titleToZipPath}) before the usual per-segment sanitization
 * (`sanitizeSegment`) runs.
 */
export function nameToFlatSegment(name: string): string {
  return sanitizeSegment(name.replaceAll('/', '_'))
}

/**
 * Result of {@link exportGraphAsZip} (#2965). `skippedPages` and
 * `skippedAttachments` let the caller distinguish a fully-successful export
 * from a partial one — the ZIP-building loop below never rejects on a
 * per-page or per-attachment failure (partial output is more useful than
 * none), but silently reporting SUCCESS regardless is misleading: the user
 * has no way to learn that something was dropped. `skippedAttachments`
 * counts DISTINCT attachment ids that could not be read/emitted (an
 * attachment referenced from several pages that fails is counted once, not
 * once per referencing page).
 */
export interface ExportGraphResult {
  blob: Blob
  /** Pages successfully written to the ZIP. */
  exportedPages: number
  /** Pages whose `export_page_markdown` call failed and were dropped. */
  skippedPages: number
  /** Distinct attachment ids that could not be read/emitted. */
  skippedAttachments: number
}

/** One line of the {@link EXPORT_REPORT_PATH} skip ledger — see {@link buildExportReport}. */
interface SkippedPageEntry {
  title: string
}
interface SkippedAttachmentEntry {
  attachmentId: string
  /** ZIP path of a page that references this attachment (first one seen). */
  referencedIn: string
}

/**
 * Render the plain-text {@link EXPORT_REPORT_PATH} written into the ZIP whenever
 * anything was skipped (#2965). Kept dead simple (no counts-in-docs style
 * table, just a flat list) since this is a one-shot artifact, not a
 * long-lived doc.
 */
function buildExportReport(
  skippedPages: SkippedPageEntry[],
  skippedAttachments: SkippedAttachmentEntry[],
): string {
  const lines: string[] = [
    'Agaric export report',
    '',
    'Some items could not be exported and were skipped. Everything else in',
    'this ZIP exported normally.',
    '',
  ]
  if (skippedPages.length > 0) {
    lines.push(`Skipped pages (${skippedPages.length}):`)
    for (const p of skippedPages) lines.push(`  - ${p.title}`)
    lines.push('')
  }
  if (skippedAttachments.length > 0) {
    lines.push(`Skipped attachments (${skippedAttachments.length}):`)
    for (const a of skippedAttachments) {
      lines.push(`  - ${a.attachmentId} (referenced in ${a.referencedIn}.md)`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

/** Per-space accumulation returned by {@link exportSpacePagesIntoZip}. */
interface SpaceExportAccumulation {
  exportedPages: number
  skippedPageEntries: SkippedPageEntry[]
  skippedAttachmentEntries: SkippedAttachmentEntry[]
}

/**
 * Export every page of `spaceId` into `zip`, with every entry's path
 * prefixed by `pathPrefix` — `''` for {@link exportGraphAsZip}'s top-level
 * single-space layout, or `"<folder>/"` for {@link exportAllSpacesAsZip}'s
 * per-space folder (#2964). This holds the exact page-export /
 * attachment-rewrite / collision-dedup logic `exportGraphAsZip` has always
 * run (#1490/#2723/#2965) — extracted so the all-spaces exporter can reuse
 * it verbatim once per space instead of duplicating it. `exportGraphAsZip`
 * itself is unchanged by this extraction: it calls this helper with
 * `pathPrefix: ''`, which reproduces its prior inline behavior byte-for-byte.
 *
 * Each page becomes a `.md` file whose path mirrors its namespace: the title is
 * split on `/` into nested folders (`Project/Backend/API` → `Project/Backend/
 * API.md`), so the hierarchy round-trips (#1446 Part A). True filename
 * collisions (same full path, case-insensitively) are deduped with a
 * ULID-derived suffix that is re-checked and, if still colliding, extended
 * with an incrementing counter until unique (#2723) — no entry is ever
 * silently overwritten in the output ZIP.
 *
 * Inline images (`attachment:<id>` refs, #1434) are not portable, so each
 * referenced attachment's bytes are emitted under `<pathPrefix>assets/` and the
 * markdown link is rewritten to a relative path (`![alt](../assets/<file>)`) so
 * the exported image renders in other tools (#1490 residual).
 *
 * Per-page/attachment failures are caught and skipped (partial output beats
 * none) but are COUNTED and returned via `skippedPageEntries` /
 * `skippedAttachmentEntries` (#2965) rather than silently disappearing —
 * callers combine these into their own {@link EXPORT_REPORT_PATH}. What a
 * file cannot carry goes in the space's {@link SPACE_FILE_PATH}, and each file
 * drops the `# Title` line its path now names (#6277 decision 8). Given a
 * `spaceName`, the space file names the space and is always written.
 */
async function exportSpacePagesIntoZip(
  zip: JSZip,
  spaceId: string,
  pathPrefix: string,
  spaceName?: string,
): Promise<SpaceExportAccumulation> {
  // `listAllPagesInSpace` returns every page in one query (no pagination, no
  // clamp) — bounded by the space's intrinsic page count, which is what the
  // export needs.
  const pages = unwrap(await commands.listAllPagesInSpace(requireActiveScope(spaceId), null))

  // Cache of emitted assets keyed by attachment id, so an image referenced from
  // multiple pages is written once and every page links to the same file.
  // `null` marks an attachment we already failed to emit (skip silently next time).
  const emittedAssets = new Map<string, string | null>()
  // First page (zip path) each failed attachment id was seen in — for the report.
  const skippedAttachmentSeenIn = new Map<string, string>()

  // Export each page to markdown. Per-page failures are logged and skipped so a
  // single broken page does not reject the whole export — partial output is more
  // useful than none.
  const seen = new Set<string>()
  let exportedPages = 0
  const skippedPageEntries: SkippedPageEntry[] = []
  const titles: Record<string, string> = {}
  for (const page of pages) {
    const title = page.content ?? 'Untitled'
    let md: string
    try {
      md = dropTitleLine(unwrap(await commands.exportPageMarkdown(page.id)), title)
    } catch (err) {
      logger.warn('export-graph', 'page export failed', { pageId: page.id }, err)
      skippedPageEntries.push({ title: `${pathPrefix}${page.content ?? page.id}` })
      continue
    }

    // Namespace `/` → nested folders, sanitizing per segment; dedup true
    // collisions (same full path, case-insensitively so 'API'/'api' don't
    // clash at extraction on case-insensitive filesystems) via `disambiguate`
    // (#1490/#2723 — see its doc comment for the suffix/counter scheme).
    const zipPath = disambiguate(titleToZipPath(title), page.id, seen)
    // The import titles a page from a path, so a title no path reads back as
    // (`a\b`, `Q1 / Q2`) is left to its sanitised file name.
    const recordable = pathTitle(`${title}.md`) === title
    if (recordable && pathTitle(`${zipPath}.md`) !== title) titles[`${zipPath}.md`] = title

    // #1490 / #2961 — rewrite `attachment:<id>` refs (both inline image links
    // AND block-scoped file links) to portable asset paths, emitting the
    // bytes into `<pathPrefix>assets/`. Done per page because the relative
    // `../` prefix depends on this page's namespace depth.
    const rewritten = await rewriteAttachmentRefs(
      md,
      zip,
      emittedAssets,
      relativePrefixForDepth(zipPath),
      pathPrefix,
    )
    md = rewritten.md
    for (const attachmentId of rewritten.skippedAttachmentIds) {
      if (!skippedAttachmentSeenIn.has(attachmentId)) {
        skippedAttachmentSeenIn.set(attachmentId, `${pathPrefix}${zipPath}`)
      }
    }

    zip.file(`${pathPrefix}${zipPath}.md`, md)
    exportedPages += 1
  }

  const skippedAttachmentEntries: SkippedAttachmentEntry[] = Array.from(
    skippedAttachmentSeenIn,
    ([attachmentId, referencedIn]) => ({ attachmentId, referencedIn }),
  )

  const propertyDefinitions = (await listAllPropertyDefs(spaceId))
    .filter((def) => !def.builtin)
    // The flag only on a key that holds several values (#6741), the description only on one
    // that has one.
    .map(({ key, value_type, options, multiple, description }) => {
      const def: SpaceFile['propertyDefinitions'][number] = { key, value_type, options }
      if (multiple === true) def.multiple = true
      if (typeof description === 'string') def.description = description
      return def
    })
  const tags = await spaceTags(spaceId)
  // A folder import tells an all-spaces export's folders for spaces by their
  // named space files (#6554).
  if (
    spaceName !== undefined ||
    propertyDefinitions.length > 0 ||
    Object.keys(titles).length > 0 ||
    tags.length > 0
  ) {
    const space: SpaceFile = {
      ...(spaceName === undefined ? {} : { name: spaceName }),
      propertyDefinitions,
      titles,
      ...(tags.length > 0 ? { tags } : {}),
    }
    zip.file(`${pathPrefix}${SPACE_FILE_PATH}`, JSON.stringify(space, null, 2))
  }

  return { exportedPages, skippedPageEntries, skippedAttachmentEntries }
}

/**
 * Each tag of `spaceId` with a colour or offered keys (#7454): a note names a
 * tag only by `#name`, so these would not come back from the notes.
 */
async function spaceTags(spaceId: string): Promise<SpaceTag[]> {
  const tags = unwrap(await commands.listAllTagsInSpace(requireActiveScope(spaceId)))
  const props: Record<string, PropertyRow[]> = {}
  for (let i = 0; i < tags.length; i += MAX_BATCH_BLOCK_IDS) {
    const chunk = tags.slice(i, i + MAX_BATCH_BLOCK_IDS).map((tag) => tag.tag_id)
    Object.assign(props, unwrap(await commands.getBatchProperties(chunk)))
  }
  return tags.flatMap(({ tag_id, name }) => {
    const rows = props[tag_id] ?? []
    const color = rows.find((row) => row.key === 'color')?.value_text
    const properties = rows
      .find((row) => row.key === 'tag_properties')
      ?.value_list?.filter((key): key is string => typeof key === 'string')
    const tag: SpaceTag = { name }
    if (typeof color === 'string' && color.length > 0) tag.color = color
    if (properties !== undefined && properties.length > 0) tag.properties = properties
    return tag.color === undefined && tag.properties === undefined ? [] : [tag]
  })
}

/**
 * `md` without the `# {title}` line `render_page_markdown` starts with, and
 * the blank line after it, found at the very start or after closing front
 * matter and the blank line the export writes there (#6277 A1); any other
 * heading is content.
 */
function dropTitleLine(md: string, title: string): string {
  const line = `# ${title}\n\n`
  if (md.startsWith(line)) return md.slice(line.length)
  const close = md.startsWith('---\n') ? md.indexOf('\n---\n', 3) : -1
  const fenced = close + '\n---\n'.length
  const end = md.startsWith('\n', fenced) ? fenced + 1 : fenced
  return close !== -1 && md.startsWith(line, end)
    ? md.slice(0, end) + md.slice(end + line.length)
    : md
}

/**
 * Export all pages of the active space as a ZIP of markdown files.
 *
 * `spaceId` (Phase 4) — only pages in the active space are
 * included in the export. The caller (DataTab) guards on a null active
 * space and short-circuits to an empty export before reaching this
 * function, since listAllPagesInSpace now requires an active
 * SpaceScope (#2248) rather than accepting an empty-string sentinel.
 *
 * #2965 — per-page/attachment failures are still caught and skipped (partial
 * output beats none), but are now COUNTED and returned instead of silently
 * disappearing behind an unconditional success; when anything was skipped an
 * {@link EXPORT_REPORT_PATH} listing what and where is also written into the ZIP.
 *
 * #2964 — the page-export/attachment-rewrite/dedup logic itself now lives in
 * {@link exportSpacePagesIntoZip} (called here with `pathPrefix: ''`, which
 * reproduces this function's prior behavior exactly) so
 * {@link exportAllSpacesAsZip} can reuse it per space instead of duplicating it.
 */
export async function exportGraphAsZip(spaceId: string | null): Promise<ExportGraphResult> {
  const zip = new JSZip()

  // #2969 — flush the focused block's pending debounced content commit (if
  // any) before reading ANY page's markdown below, so a just-typed run of
  // keystrokes isn't silently missing from the export.
  await flushActiveDraft()

  // b1 — required-active: with no active space there is nothing to
  // export, so short-circuit to an empty accumulation (yielding an empty
  // zip) instead of dispatching a Global scope the backend rejects.
  const emptyAccumulation: SpaceExportAccumulation = {
    exportedPages: 0,
    skippedPageEntries: [],
    skippedAttachmentEntries: [],
  }
  const { exportedPages, skippedPageEntries, skippedAttachmentEntries } =
    spaceId == null ? emptyAccumulation : await exportSpacePagesIntoZip(zip, spaceId, '')

  if (skippedPageEntries.length > 0 || skippedAttachmentEntries.length > 0) {
    zip.file(EXPORT_REPORT_PATH, buildExportReport(skippedPageEntries, skippedAttachmentEntries))
  }

  const blob = await zip.generateAsync({ type: 'blob' })
  return {
    blob,
    exportedPages,
    skippedPages: skippedPageEntries.length,
    skippedAttachments: skippedAttachmentEntries.length,
  }
}

/** Result of {@link exportAllSpacesAsZip} (#2964). */
export interface ExportAllSpacesResult {
  blob: Blob
  /** Number of spaces enumerated by `listSpaces()`. `0` means the vault has
   * no spaces at all — the caller (DataTab) surfaces a distinct "nothing to
   * export" message for this case instead of silently downloading an empty
   * ZIP with no signal. */
  spaceCount: number
  /** Pages successfully written to the ZIP, summed across every space. */
  exportedPages: number
  /** Pages whose `export_page_markdown` call failed and were dropped, summed
   * across every space. */
  skippedPages: number
  /** Distinct attachment ids that could not be read/emitted, summed across
   * every space (an attachment is per-space-scoped, so the same id in two
   * different spaces counts twice — they are genuinely distinct files). */
  skippedAttachments: number
}

/**
 * Export EVERY space's pages into a single ZIP, one top-level folder per
 * space (#2964) — the whole-vault counterpart to `exportGraphAsZip`, which
 * only ever sees the active space. Reuses {@link exportSpacePagesIntoZip} once
 * per space (the same page-export/attachment-rewrite/collision-dedup logic,
 * #1490/#2723/#2965) so this is genuinely additive over the single-space path,
 * not a parallel reimplementation.
 *
 * Folder names are a filesystem-safe form of each space's display name
 * ({@link nameToFlatSegment}); two spaces whose names sanitize to the same
 * folder name are disambiguated with the exact id-suffix scheme page-title
 * collisions already use ({@link disambiguate}), so one space's pages can never
 * be silently merged into another's folder.
 *
 * See {@link ExportAllSpacesResult.spaceCount} for the zero-spaces contract.
 */
export async function exportAllSpacesAsZip(): Promise<ExportAllSpacesResult> {
  const zip = new JSZip()

  // #2969 — see exportGraphAsZip: flush before reading ANY page's markdown.
  await flushActiveDraft()

  const spaces = unwrap(await commands.listSpaces())

  const folderNamesSeen = new Set<string>()
  let exportedPages = 0
  const allSkippedPages: SkippedPageEntry[] = []
  const allSkippedAttachments: SkippedAttachmentEntry[] = []

  for (const space of spaces) {
    const folder = disambiguate(nameToFlatSegment(space.name), space.id, folderNamesSeen)
    const {
      exportedPages: spaceExportedPages,
      skippedPageEntries,
      skippedAttachmentEntries,
    } = await exportSpacePagesIntoZip(zip, space.id, `${folder}/`, space.name)
    exportedPages += spaceExportedPages
    allSkippedPages.push(...skippedPageEntries)
    allSkippedAttachments.push(...skippedAttachmentEntries)
  }

  if (allSkippedPages.length > 0 || allSkippedAttachments.length > 0) {
    zip.file(EXPORT_REPORT_PATH, buildExportReport(allSkippedPages, allSkippedAttachments))
  }

  const blob = await zip.generateAsync({ type: 'blob' })
  return {
    blob,
    spaceCount: spaces.length,
    exportedPages,
    skippedPages: allSkippedPages.length,
    skippedAttachments: allSkippedAttachments.length,
  }
}

/**
 * Collect the distinct attachment ids referenced in a page's markdown via
 * `attachment:<id>` refs (url is capture group 3 — group 1 is the optional
 * leading `!` that marks an inline image vs. a block-scoped file link).
 */
function collectAttachmentIds(md: string): Set<string> {
  const ids = new Set<string>()
  for (const m of md.matchAll(ATTACHMENT_REF_RE)) {
    const id = parseAttachmentRef(m[3] ?? '')
    if (id != null) ids.add(id)
  }
  return ids
}

/**
 * The name an attachment's file takes in `assets/<id>/`: one FLAT segment,
 * each path separator in the stored filename made `_` BEFORE sanitizing
 * (#2961). Without that, a filename like `../../evil` (settable via
 * `rename_attachment`, which has no traversal check, and syncable from a peer
 * device) would produce a ZIP entry `assets/<id>/../../evil` that escapes the
 * assets root on naive extraction (Zip-Slip); `sanitizeSegment` strips `\` and
 * neutralizes dots-only segments but does NOT strip `/`. The Markdown mirror
 * names its copies the same way (`asset_name` in
 * `src-tauri/src/mirror/assets.rs`); `conformance/asset-names.vectors.json`
 * pins both.
 */
export function assetName(filename: string): string {
  return sanitizeSegment(filename.replaceAll('/', '_'))
}

/** Return shape of {@link rewriteAttachmentRefs} — see #2965. */
interface RewriteAttachmentRefsResult {
  md: string
  /** Distinct attachment ids referenced by THIS page that could not be
   * read/emitted (deduped within the page; the caller dedupes globally
   * across pages for the returned `skippedAttachments` count). */
  skippedAttachmentIds: string[]
}

/**
 * Rewrite every `attachment:<id>` ref in `md` — both inline image links
 * (`![alt](attachment:<id>)`) and block-scoped file links
 * (`[label](attachment:<id>)`, #2961) — to a portable relative path into the
 * ZIP's `assets/` folder, emitting the attachment's bytes there once per id
 * (#1490). An attachment whose bytes/metadata cannot be read is left as its
 * original ref (nothing dropped) and logged, and its id is reported back via
 * `skippedAttachmentIds` (#2965) so the caller can count/report it instead of
 * the failure disappearing behind an unconditional export success. `relPrefix`
 * climbs from the page's folder depth back to the ZIP root (or, for the
 * all-spaces exporter, back to the space's own top-level folder — see
 * {@link exportSpacePagesIntoZip}) so the link resolves. `assetsPathPrefix`
 * is prepended to the ZIP entry the bytes are written under
 * (`<assetsPathPrefix>assets/<file>`), so a per-space folder's assets land
 * nested inside that same folder rather than at the ZIP root (#2964); it does
 * NOT affect `relPrefix`, since the relative `../` hop count between a page
 * and its assets is unchanged by an outer folder both are nested under.
 */
async function rewriteAttachmentRefs(
  md: string,
  zip: JSZip,
  emittedAssets: Map<string, string | null>,
  relPrefix: string,
  assetsPathPrefix: string,
): Promise<RewriteAttachmentRefsResult> {
  const ids = collectAttachmentIds(md)
  if (ids.size === 0) return { md, skippedAttachmentIds: [] }

  // Emit each not-yet-emitted attachment's bytes once, caching the asset's
  // ZIP-relative path (or `null` on failure) so a repeat ref reuses it.
  for (const id of ids) {
    if (emittedAssets.has(id)) continue
    try {
      const meta = unwrap(await commands.readAttachmentMeta(id))
      const bytes = await readAttachment(id)
      // A folder per attachment id, so two attachments sharing a filename
      // (e.g. `image.png`) never collide in `assets/`, and the file keeps its
      // name, which an import attaches it under (#6277 G3).
      const assetPath = `${id}/${assetName(meta.filename)}`
      zip.file(`${assetsPathPrefix}${ASSETS_DIR}/${assetPath}`, bytes)
      emittedAssets.set(id, `${ASSETS_DIR}/${assetPath}`)
    } catch (err) {
      logger.warn('export-graph', 'attachment export failed', { attachmentId: id }, err)
      emittedAssets.set(id, null)
    }
  }

  // Rewrite each ref to a portable relative path; leave un-emittable ones as-is
  // (and note them in `skippedAttachmentIds`, deduped within this page — #2965).
  // The captured `!` prefix (group 1) is preserved verbatim so image refs stay
  // images and plain file links stay plain links — the backend never emits a
  // stray `!` immediately before a non-image link, so this is safe in practice.
  const skippedAttachmentIds = new Set<string>()
  const rewritten = md.replace(
    ATTACHMENT_REF_RE,
    (match, bang: string, alt: string, url: string) => {
      const id = parseAttachmentRef(url)
      if (id == null) return match
      const assetPath = emittedAssets.get(id)
      if (assetPath == null) {
        skippedAttachmentIds.add(id)
        return match
      }
      return `${bang}[${alt}](${markdownDestination(`${relPrefix}${assetPath}`)})`
    },
  )
  return { md: rewritten, skippedAttachmentIds: Array.from(skippedAttachmentIds) }
}

/**
 * Rewrite every `attachment:<id>` ref in `md` to a portable form for a BARE
 * single-page copy (#2967) — the "Copy as Markdown" clipboard action,
 * which (unlike `exportGraphAsZip`) has no accompanying `assets/` folder to
 * write attachment bytes into. There is nowhere to put a link that still
 * resolves once the markdown is pasted elsewhere, so the best available
 * portable stand-in is the attachment's own original filename (resolved via
 * `readAttachmentMeta`, the same lookup `rewriteAttachmentRefs` uses) — it
 * tells the reader what was there even though it no longer links to it.
 *
 * DESIGN NOTE — flagged, not silently decided: this is a genuine trade-off
 * (the alternatives are embedding the bytes as a base64 data URI, which
 * would bloat every clipboard paste, or dropping a footnote-style "not
 * exported" marker). The filename stand-in was chosen as the minimal, safe
 * fix — it removes the dead Agaric-only `attachment:` scheme without
 * inventing new markdown conventions. Revisit if users report it as
 * confusing.
 *
 * The ONE invariant this function guarantees unconditionally: the returned
 * markdown never contains `attachment:` — an attachment whose metadata can't
 * be resolved (deleted, IPC failure, …) is stripped down to its bare
 * alt/label text (no link, no dead scheme) rather than left as the original
 * ref, since a clipboard copy has no later retry path the way a per-page ZIP
 * export failure does. A ref whose id fails `parseAttachmentRef`'s shape
 * check (malformed/hostile — never emitted by the backend, but the regex
 * that finds candidate refs is looser than the id-shape validator) gets the
 * SAME bare-text treatment: `rewriteAttachmentRefs` (ZIP path) may leave such
 * a ref untouched since a ZIP entry is inert, but a clipboard paste is not, so
 * this function never leaves the dead scheme in place regardless of why the
 * id didn't resolve.
 */
export async function resolveAttachmentRefsForCopy(md: string): Promise<string> {
  // Bail out on the literal scheme substring, NOT on `collectAttachmentIds`'s
  // result — a ref whose id fails shape validation is excluded from `ids`
  // (so `ids.size` alone can be 0 even though the dead scheme is present) and
  // still needs to reach the final `.replace()` pass below to be stripped.
  if (!md.includes(ATTACHMENT_REF_SCHEME)) return md
  const ids = collectAttachmentIds(md)

  const resolved = new Map<string, string | null>()
  for (const id of ids) {
    try {
      const meta = unwrap(await commands.readAttachmentMeta(id))
      // Flatten any path separator in the stored filename (settable via
      // `rename_attachment`, which has no traversal check) so the stand-in
      // never reads as a nested path — mirrors `rewriteAttachmentRefs`'s
      // `flatName` handling for the same reason (#2961).
      resolved.set(id, meta.filename.replaceAll('/', '_'))
    } catch (err) {
      logger.warn('export-graph', 'attachment resolve failed', { attachmentId: id }, err)
      resolved.set(id, null)
    }
  }

  return md.replace(ATTACHMENT_REF_RE, (_match, bang: string, alt: string, url: string) => {
    const id = parseAttachmentRef(url)
    if (id == null) return alt
    const filename = resolved.get(id)
    return filename == null ? alt : `${bang}[${alt}](${markdownDestination(filename)})`
  })
}

/**
 * A page's Markdown as every "copy page" command puts it on the clipboard:
 * the focused block's pending draft committed first (#2969), then the
 * `attachment:` refs resolved (#2967).
 */
export async function pageMarkdownForCopy(pageId: string): Promise<string> {
  await flushActiveDraft()
  return resolveAttachmentRefsForCopy(unwrap(await commands.exportPageMarkdown(pageId)))
}
