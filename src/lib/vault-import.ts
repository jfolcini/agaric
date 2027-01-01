/**
 * Pure, React-free logic for the Data-settings importers (extracted from
 * `DataTab.tsx`). Two groups live here:
 *
 *  1. Path/name/format helpers that mirror the backend matching rules
 *     (`match_vault_file`) and the export-filename sanitizer.
 *  2. Per-format **unit producers** — the pure transform from a picked
 *     `File` / parsed note into the {@link ImportUnit} the shared import
 *     runner drives. Keeping these here (no React, no state) makes them
 *     independently unit-testable.
 *
 * The stateful progress/summary bookkeeping lives in `runImport`
 * (`useImportRunner.ts`), which consumes the {@link ImportUnit}s produced here.
 * {@link restoreSpaceFile} is the one step here that writes: an export's space
 * file must land before its first note.
 */

import { unwrap } from '@/lib/app-error'
import { type ImportDialect, type VaultBytes, type VaultFile, commands } from '@/lib/bindings'
import { TAG_TABLE_KEY } from '@/lib/block-utils'
import {
  type EnexNote,
  enexNoteToMarkdown,
  enexPageName,
  sanitizeNoteTitleToFilename,
} from '@/lib/enex-import'
import { formatErrorForDisplay } from '@/lib/error-display'
import { base64ToBytes, blobToBase64, MAX_ATTACHMENT_BYTES } from '@/lib/file-utils'
import { formatBytes } from '@/lib/format'
import { t } from '@/lib/i18n'
import { NOTE_EXTENSIONS, scanAttachmentRefs } from '@/lib/import-attachments'
import { type JexNote, jexNoteToMarkdown } from '@/lib/jex-import'
import { logger } from '@/lib/logger'
import {
  isLogseqAppFile,
  isLogseqGraph,
  LOGSEQ_CONFIG,
  type LogseqGraph,
  logseqAliases,
  logseqGraph,
  logseqPropertyLines,
  logseqReferences,
  logseqRefKeys,
  logseqTagPages,
  logseqTitleProperty,
} from '@/lib/logseq-import'
import { logseqTagNames, translateLogseqQueries } from '@/lib/logseq-query'
import {
  isNotionExport,
  type NotionPick,
  notionPick,
  notionToMarkdown,
  stripNotionIds,
} from '@/lib/notion-import'
import { type OrgLinkTargets, type OrgPage, orgToMarkdown } from '@/lib/org-import'
import { cleanPath } from '@/lib/page-tree'
import { isAndroid } from '@/lib/platform'
import { listAllPropertyDefs, savePropertyList } from '@/lib/property-save-utils'
import { requireActiveScope } from '@/lib/space-scope'

/**
 * Source format accepted by the `import_bibliography` command.
 * `'bibtex'` for `.bib` files, `'csl-json'` for CSL-JSON `.json` files.
 * Passing `null` as the command's `format` asks the backend to auto-detect
 * from the content.
 */
export type BibliographyFormat = 'bibtex' | 'csl-json'

/**
 * Normalize a path to the vault-root-relative, `/`-separated form the backend
 * matches against. Strips the leading top-folder segment of a
 * `webkitRelativePath` (the browser always prefixes the chosen folder name,
 * e.g. `MyVault/assets/a.png` → `assets/a.png`), backslashes → `/`, and a
 * leading `./`; the BE expects vault-root-relative `path`s.
 */
export function vaultRelativePath(webkitRelativePath: string | undefined): string {
  // jsdom (and a plain `.md` pick) may leave `webkitRelativePath` empty or
  // undefined; treat both as the file's own basename-less root.
  const slashed = (webkitRelativePath ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
  // No slash ⇒ a top-level file with no folder prefix; `indexOf` is -1 and it is kept as-is.
  return slashed.slice(slashed.indexOf('/') + 1)
}

/**
 * A file of a picked folder: a browser `File` from a folder pick, or one the
 * app reads from the folder picked in the system's dialog.
 * `webkitRelativePath` is the folder's name then the file's path below it,
 * as a folder pick gives it; `base64`, when present, reads the bytes. `size`
 * is 0 for a file whose size Android's documents provider does not list.
 */
export interface VaultEntry {
  readonly name: string
  readonly webkitRelativePath: string
  readonly size: number
  text(): Promise<string>
  base64?: (() => Promise<string>) | undefined
  /** Where the backend reads the bytes itself: the file of a folder the app listed. */
  listed?: { folder: string; file: string } | undefined
}

/** `entry`'s path below the picked folder, or its name in a pick of files. */
function pickedPath(entry: VaultEntry): string {
  return vaultRelativePath(entry.webkitRelativePath) || entry.name
}

/** `entry`'s bytes as base64: read by its own reader, or as the `Blob` it is. */
function entryBase64(entry: VaultEntry): Promise<string> {
  if (entry instanceof Blob) return blobToBase64(entry)
  if (entry.base64 !== undefined) return entry.base64()
  return Promise.reject(new TypeError(`${entry.name} has no reader`))
}

/** The encoding a note's byte order mark names, as Windows' *Unicode* texts open with, or null. */
function utf16Label(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le'
  return bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null
}

/**
 * The text of a picked note, with a warning when its bytes are neither UTF-8
 * nor, by their byte order mark, UTF-16: an older Windows text file is read as
 * Windows-1252, and a UTF-8 one with broken bytes, which any other letter
 * outside ASCII tells, keeps its `\uFFFD`.
 */
async function readNote(entry: VaultEntry): Promise<{ text: string; warnings: string[] }> {
  const text = await entry.text()
  if (!text.includes('\uFFFD')) return { text, warnings: [] }
  const bytes = base64ToBytes(await entryBase64(entry))
  const utf16 = utf16Label(bytes)
  if (utf16 !== null) return { text: new TextDecoder(utf16).decode(bytes), warnings: [] }
  const name = pickedPath(entry)
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return { text, warnings: [] }
  } catch {
    if (/[^\p{ASCII}\uFFFD]/u.test(text)) {
      return { text, warnings: [t('data.importBrokenLetters', { name })] }
    }
    const read = new TextDecoder('windows-1252').decode(bytes)
    return { text: read, warnings: [t('data.importOldEncoding', { name })] }
  }
}

/**
 * The page title the backend gives a note filed at `path`: no `.md`, each
 * segment trimmed, empty ones dropped. Mirrors `folder_path_to_namespace_title`.
 */
export function pathTitle(path: string): string {
  return cleanPath((path.endsWith('.md') ? path.slice(0, -'.md'.length) : path).replace(/\\/g, '/'))
}

/**
 * The folder an export keeps, below a space's folder, what its files cannot
 * carry. Only it is skipped, not every hidden folder: the
 * export files a `.NET` page as `.NET.md`.
 */
const AGARIC_DIR = '.agaric/'

/** The space file in {@link AGARIC_DIR}. */
export const SPACE_FILE_PATH = `${AGARIC_DIR}space.json`

/**
 * The contents of {@link SPACE_FILE_PATH}: the space's name (only an
 * all-spaces export writes it), its own property definitions (`multiple` only
 * on one that holds several values, `description` only on one that has
 * one), the title of each file whose
 * path does not read back as it ({@link pathTitle}), keyed by that path, and
 * each tag that has a colour, offers its blocks keys (`tag_properties`), gives
 * defaults under them (`tag_defaults`), lists the keys that take its pages
 * (`tag_referenced_by`) or keeps its table's order, which no note carries (absent
 * from an older export).
 */
export interface SpaceFile {
  name?: string | undefined
  propertyDefinitions: {
    key: string
    value_type: string
    options: string | null
    multiple?: boolean
    description?: string | undefined
  }[]
  titles: Record<string, string>
  tags?: SpaceTag[]
}

/**
 * A tag of a {@link SpaceFile}: its name, its colour, the keys it offers, the
 * text of its `tag_defaults`, the keys that take its pages and its table
 * (`tag_table`), each only when set.
 */
export interface SpaceTag {
  name: string
  color?: string | undefined
  properties?: string[] | undefined
  defaults?: string | undefined
  table?: string | undefined
  referencedBy?: string[] | undefined
}

/** Whether `value` is absent or a list of keys. */
function isOptionalKeyList(value: unknown): value is string[] | undefined {
  return (
    value === undefined || (Array.isArray(value) && value.every((key) => typeof key === 'string'))
  )
}

/** `value` as a {@link SpaceTag}, or a thrown `TypeError` when it is not one. */
function parseSpaceTag(value: unknown): SpaceTag {
  if (
    !isRecord(value) ||
    typeof value['name'] !== 'string' ||
    (value['color'] !== undefined && typeof value['color'] !== 'string') ||
    (value['defaults'] !== undefined && typeof value['defaults'] !== 'string') ||
    (value['table'] !== undefined && typeof value['table'] !== 'string') ||
    !isOptionalKeyList(value['properties']) ||
    !isOptionalKeyList(value['referencedBy'])
  ) {
    throw new TypeError('not a tag')
  }
  return {
    name: value['name'],
    color: value['color'] as string | undefined,
    defaults: value['defaults'] as string | undefined,
    properties: value['properties'],
    referencedBy: value['referencedBy'],
    table: value['table'] as string | undefined,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** `text` as a {@link SpaceFile}, or a thrown `TypeError` when it is not one. */
function parseSpaceFile(text: string): SpaceFile {
  const value: unknown = JSON.parse(text)
  if (!isRecord(value) || !Array.isArray(value['propertyDefinitions'])) {
    throw new TypeError('not a space file')
  }
  const propertyDefinitions = value['propertyDefinitions'].map((def: unknown) => {
    if (
      !isRecord(def) ||
      typeof def['key'] !== 'string' ||
      typeof def['value_type'] !== 'string' ||
      (def['options'] !== null && typeof def['options'] !== 'string') ||
      (def['multiple'] !== undefined && typeof def['multiple'] !== 'boolean') ||
      (def['description'] !== undefined && typeof def['description'] !== 'string')
    ) {
      throw new TypeError('not a property definition')
    }
    return {
      key: def['key'],
      value_type: def['value_type'],
      options: def['options'],
      ...(def['multiple'] === true ? { multiple: true } : {}),
      description: def['description'] as string | undefined,
    }
  })
  const titles = value['titles']
  if (!isRecord(titles) || !Object.values(titles).every((title) => typeof title === 'string')) {
    throw new TypeError('not a space file')
  }
  const tags = value['tags']
  if (tags !== undefined && !Array.isArray(tags)) throw new TypeError('not a space file')
  const name = value['name']
  return {
    ...(typeof name === 'string' ? { name } : {}),
    propertyDefinitions,
    titles: titles as Record<string, string>,
    ...(tags === undefined ? {} : { tags: tags.map(parseSpaceTag) }),
  }
}

/**
 * Restore a folder pick's {@link SPACE_FILE_PATH} into `spaceId`: create each
 * definition the space lacks (one it has is left alone), so the notes' typed
 * values land typed, give each listed tag, made when the space lacks it, the
 * colour, keys and defaults it lacks, and answer the recorded titles by path.
 * Each failure is logged and answered as a warning; the notes import either
 * way.
 */
export async function restoreSpaceFile(
  files: readonly VaultEntry[],
  spaceId: string,
): Promise<{ titles: ReadonlyMap<string, string>; warnings: string[] }> {
  const file = files.find((f) => vaultRelativePath(f.webkitRelativePath) === SPACE_FILE_PATH)
  if (file === undefined) return { titles: new Map(), warnings: [] }
  let space: SpaceFile
  try {
    space = parseSpaceFile(await file.text())
  } catch (err) {
    logger.warn('vault-import', 'space file unreadable', undefined, err)
    return {
      titles: new Map(),
      warnings: [t('data.importSpaceFileFailed', { reason: formatErrorForDisplay(err) })],
    }
  }
  const warnings: string[] = []
  try {
    const existing = new Set((await listAllPropertyDefs(spaceId)).map((def) => def.key))
    for (const def of space.propertyDefinitions.filter(({ key }) => !existing.has(key))) {
      try {
        unwrap(
          await commands.createPropertyDef(
            spaceId,
            def.key,
            def.value_type,
            def.options,
            def.multiple === true ? true : null,
            def.description ?? null,
          ),
        )
      } catch (err) {
        logger.warn('vault-import', 'property definition restore failed', { key: def.key }, err)
        warnings.push(
          t('data.importPropertyDefFailed', { key: def.key, reason: formatErrorForDisplay(err) }),
        )
      }
    }
  } catch (err) {
    logger.warn('vault-import', 'property definitions unreadable', undefined, err)
    warnings.push(t('data.importSpaceFileFailed', { reason: formatErrorForDisplay(err) }))
  }
  for (const tag of space.tags ?? []) {
    try {
      await restoreTag(tag, spaceId)
    } catch (err) {
      logger.warn('vault-import', 'tag restore failed', { name: tag.name }, err)
      warnings.push(
        t('data.importTagFailed', { name: tag.name, reason: formatErrorForDisplay(err) }),
      )
    }
  }
  return { titles: new Map(Object.entries(space.titles)), warnings }
}

/**
 * Give the tag `tag` names in `spaceId` the colour, key lists, defaults and table it lacks;
 * creating a tag the space holds answers that tag.
 */
async function restoreTag(tag: SpaceTag, spaceId: string): Promise<void> {
  const { id } = unwrap(
    await commands.createBlock('tag', tag.name, null, null, requireActiveScope(spaceId), null),
  )
  const held = new Set(unwrap(await commands.getProperties(id)).map((row) => row.key))
  const texts = [
    ['color', tag.color],
    ['tag_defaults', tag.defaults],
    [TAG_TABLE_KEY, tag.table],
  ] as const
  for (const [key, text] of texts) {
    if (text === undefined || held.has(key)) continue
    unwrap(
      await commands.setProperty(id, key, {
        value_text: text,
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      }),
    )
  }
  const lists = [
    ['tag_properties', tag.properties],
    ['tag_referenced_by', tag.referencedBy],
  ] as const
  for (const [key, list] of lists) {
    if (list !== undefined && list.length > 0 && !held.has(key)) {
      await savePropertyList(id, key, list)
    }
  }
}

/** One space of an all-spaces export: its name and its folder's files. */
export interface VaultSpace {
  name: string
  /** The folder's files, each as a pick of that folder would carry it. */
  files: VaultEntry[]
}

/** `entry` with `webkitRelativePath` set to `path`, its readers kept. */
function atPath(entry: VaultEntry, path: string): VaultEntry {
  if (!(entry instanceof File)) return { ...entry, webkitRelativePath: path }
  // The `VaultFile` it ships as carries its path and bytes only.
  const moved = new File([entry], entry.name)
  Object.defineProperty(moved, 'webkitRelativePath', { value: path })
  return moved
}

/**
 * The spaces of a folder pick of an unzipped *Export all spaces* ZIP,
 * in pick order, or null for any other pick: one holding no
 * {@link SPACE_FILE_PATH} of its own, no top-level file but a hidden one, and
 * some top-level folder, every one of which (but the root {@link AGARIC_DIR}
 * the skip ledger goes in) holds one. A
 * space is named by its space file, else by its folder, and its files are
 * moved below the picked folder, so the import reads the folder as picked.
 */
export async function vaultRestoreSpaces(
  files: readonly VaultEntry[],
): Promise<VaultSpace[] | null> {
  const folders = new Map<string, VaultEntry[]>()
  for (const file of files) {
    const path = vaultRelativePath(file.webkitRelativePath)
    const slash = path.indexOf('/')
    // A `.DS_Store` the file manager left beside the space folders.
    if (slash === -1 && path.startsWith('.')) continue
    if (slash === -1 || path === SPACE_FILE_PATH) return null
    const folder = path.slice(0, slash)
    if (`${folder}/` === AGARIC_DIR) continue
    const folderFiles = folders.get(folder) ?? []
    folders.set(folder, folderFiles)
    folderFiles.push(atPath(file, path))
  }
  if (folders.size === 0) return null
  const spaces: VaultSpace[] = []
  for (const [folder, folderFiles] of folders) {
    const spaceFile = folderFiles.find(
      (file) => vaultRelativePath(file.webkitRelativePath) === SPACE_FILE_PATH,
    )
    if (spaceFile === undefined) return null
    let name = folder
    try {
      name = parseSpaceFile(await spaceFile.text()).name ?? folder
    } catch (err) {
      // The import says so when it restores the file into the space.
      logger.warn('vault-import', 'space file unreadable', { folder }, err)
    }
    spaces.push({ name, files: folderFiles })
  }
  return spaces
}

/** Final path segment (basename) of a `/`-separated path. */
export function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

/**
 * A vault-folder file pick, indexed for attachment matching.
 *
 * `byPath` is keyed by the vault-root-relative path (exact-match, the precise
 * resolution); `byBase` holds every file of each basename, in pick order, for
 * the Obsidian `![[img.png]]` fallback.
 */
export interface VaultIndex {
  byPath: Map<string, VaultEntry>
  byBase: Map<string, VaultEntry[]>
}

/**
 * Index a folder pick's `FileList` for attachment matching. Non-markdown
 * assets and markdown files alike are indexed (a markdown file is never a
 * scanned ref, so including it is harmless). The first file wins on a path
 * collision so the lookup is deterministic.
 */
export function indexVaultFiles(files: VaultEntry[]): VaultIndex {
  const byPath = new Map<string, VaultEntry>()
  const byBase = new Map<string, VaultEntry[]>()
  for (const file of files) {
    const rel = vaultRelativePath(file.webkitRelativePath)
    if (!byPath.has(rel)) byPath.set(rel, file)
    const base = basename(rel)
    byBase.set(base, [...(byBase.get(base) ?? []), file])
  }
  return { byPath, byBase }
}

/**
 * The `/`-separated `path` read from the folder `dir`, both relative to the
 * vault root: empty and `.` segments dropped and each `..` climbing one
 * folder. Null when a `..` would climb above the vault root. Mirrors
 * `resolve_vault_path`.
 */
function atVaultPath<T>(byPath: ReadonlyMap<string, T>, dir: string, path: string): T | undefined {
  const segments: string[] = []
  for (const segment of [...dir.split('/'), ...path.split('/')]) {
    if (segment === '..') {
      if (segments.pop() === undefined) return undefined
    } else if (segment !== '' && segment !== '.') segments.push(segment)
  }
  return byPath.get(segments.join('/'))
}

/**
 * The files one scanned attachment ref may name, in the backend
 * `match_vault_file` order: the path read from the note's folder `noteDir`,
 * else the vault-root path, else the first two files of its basename. The
 * backend takes the first of a basename tie and warns, so a tie ships.
 */
export function resolveVaultRef(
  reference: string,
  noteDir: string,
  index: VaultIndex,
): VaultEntry[] {
  const want = reference.replace(/\\/g, '/')
  for (const dir of [noteDir, '']) {
    const file = atVaultPath(index.byPath, dir, want)
    if (file) return [file]
  }
  // Two are enough for the backend's warning; every same-named file of a large
  // export could pass the import's attachment budget.
  return (index.byBase.get(basename(want)) ?? []).slice(0, 2)
}

/** The most one note's files may hold together, the backend's `MAX_TOTAL_ATTACHMENT_BYTES`. */
const MAX_NOTE_FILE_BYTES = 512 * 1024 * 1024

/** A file to send with a note, its bytes read on demand. */
interface FileToSend {
  path: string
  size: number
  base64: () => Promise<string>
  listed?: VaultEntry['listed']
}

/**
 * A note's `files` as its import takes them: one the backend reads itself is
 * only named, and the others are read here, in turn. One over a limit, which
 * is not read, and one that cannot be read are left out: the import names them.
 */
async function sendFiles(files: readonly FileToSend[]): Promise<VaultFile[]> {
  // What is read here goes in the note's own call. On Android that is one Java
  // string, of two bytes a letter once the note has one outside ASCII, and a
  // string past the heap closes the app.
  const maxRead = isAndroid() ? MAX_ATTACHMENT_BYTES : MAX_NOTE_FILE_BYTES
  let total = 0
  const bytesOf = async ({ size, base64, listed }: FileToSend): Promise<VaultBytes> => {
    if (size > MAX_ATTACHMENT_BYTES) {
      return { left_out: t('blockTree.attachmentTooLarge', { size: formatBytes(size) }) }
    }
    const max = listed === undefined ? maxRead : MAX_NOTE_FILE_BYTES
    if (total + size > max) {
      return { left_out: t('data.importNoteFilesTooLarge', { limit: formatBytes(max) }) }
    }
    total += size
    return listed ?? base64()
  }
  const sent: VaultFile[] = []
  for (const file of files) {
    try {
      sent.push({ path: file.path, bytes: await bytesOf(file) })
    } catch (err) {
      logger.warn('vault-import', 'an attachment could not be read', { path: file.path }, err)
      sent.push({ path: file.path, bytes: { left_out: formatErrorForDisplay(err) } })
    }
  }
  return sent
}

/**
 * Collect the referenced sibling files for one markdown document into the
 * `VaultFile[]` IPC payload. Pre-scans `content` for attachment refs,
 * resolves each against the picked-folder index from the note's folder
 * `noteDir`, and reads ONLY the matched files' bytes, by {@link sendFiles} (a
 * ref with no matching file is omitted — the backend warns).
 *
 * Returns `null` when there is nothing to ship (no refs, or none resolved) so
 * the wrapper sends `null` (no vault files).
 */
export async function collectVaultFiles(
  content: string,
  noteDir: string,
  index: VaultIndex,
): Promise<VaultFile[] | null> {
  const refs = scanAttachmentRefs(content)

  // Resolve refs to distinct files (a ref may resolve to a file already picked
  // up by another ref — dedup by path so we read each once).
  const matched = new Map<string, VaultEntry>()
  for (const ref of refs) {
    for (const file of resolveVaultRef(ref, noteDir, index)) {
      matched.set(vaultRelativePath(file.webkitRelativePath), file)
    }
  }
  if (matched.size === 0) return null

  return sendFiles(
    [...matched].map(([path, file]) => ({
      path,
      size: file.size,
      base64: () => entryBase64(file),
      listed: file.listed,
    })),
  )
}

/**
 * Sanitize a space's display name for use inside an export
 * filename. Lowercases, collapses any run of non-alphanumeric characters
 * (whitespace, punctuation, emoji, …) into a single `-`, and trims
 * leading/trailing dashes so we never emit `agaric-export--2025-01-01.zip`.
 *
 *   "Personal"        -> "personal"
 *   "My Project"      -> "my-project"
 *   "🌟 Star Space"   -> "star-space"
 *   "Work / Home!!!"  -> "work-home"
 */
export function sanitizeSpaceNameForFilename(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

/**
 * Map a picked bibliography file's extension to the `import_bibliography`
 * `format` param: `.bib` → BibTeX, `.json` → CSL-JSON. Returns `null`
 * for any other extension so the handler can reject before reading the file.
 * The backend also accepts `format: null` (content auto-detect), but with a
 * filename in hand the extension is authoritative — the hidden input filters
 * the picker to exactly these two extensions, so `null` here only happens on
 * a defensive path (e.g. a drag-drop bypassing the `accept` filter).
 */
export function inferBibliographyFormat(filename: string): BibliographyFormat | null {
  const lower = filename.toLowerCase()
  if (lower.endsWith('.bib')) return 'bibtex'
  if (lower.endsWith('.json')) return 'csl-json'
  return null
}

/**
 * One unit of work for the shared import runner. Each format's producer turns
 * its source (a picked `.md` `File`, or a parsed `.enex`/`.jex` note) into a
 * uniform record the runner loops over.
 *
 * - `name` is the display/failure name (progress label, failure-list entry,
 *   logger key). For a folder `.md` pick this is the file's basename, distinct
 *   from the vault-relative `path` handed to the IPC.
 * - `bytes` is added to the cumulative byte counter regardless of whether the
 *   unit imports successfully (the user waited on it either way).
 * - `load()` yields the IPC payload lazily: `content`, the `path` passed as the
 *   `importMarkdown` filename (namespace mapping), the `dialect` the source is
 *   read as, any sibling `vaultFiles`, and the `vaultNotes` its `[[Name]]`
 *   links may name.
 *   For `.md` this reads the `File` (and collects vault siblings) on demand, so
 *   a cancel between files avoids reading later files; for note-based formats
 *   the content is already composed and `load` just returns it.
 */
export interface ImportUnit {
  name: string
  /** The path below the picked folder of the file a folder's note was read from. */
  source?: string | undefined
  bytes: number
  /**
   * The `path` a unit the backend may merge into the page of its title
   * imports as, which the run asks about first: known
   * before the run, or for a Logseq page or an Org file read from its text,
   * whose title can be its own (`title::`, `#+TITLE`).
   */
  merges?: string | (() => Promise<string>) | undefined
  load: () => Promise<{
    content: string
    path: string
    dialect: ImportDialect
    vaultFiles: VaultFile[] | null
    vaultNotes: string[] | null
    /** What was read of the source other than as it was written. */
    warnings?: string[]
    /** The keys of the note's properties a space without them gets with a type. */
    typedKeys?: TypedKey[]
    /** The vault-relative paths of the picked folder's other files the note took in. */
    attached?: string[]
  }>
}

/** A property key and the type its values say it has. */
export interface TypedKey {
  key: string
  type: 'date' | 'ref'
}

/**
 * `[[Name` — the name a wiki-link opens with, before any `#anchor` or `|label`,
 * or the `\|` a table cell writes for one, as the backend reads it.
 */
const WIKILINK_NAME_RE = /\[\[((?:[^\]|#\n\\]|\\(?!\|))+)/g

/**
 * The paths of the notes in `notesByName` (keyed by lowercased file stem) that
 * a `[[Name]]` or `![[Name]]` in `content` may name. The backend
 * writes such a link with the note's title and picks between notes of one
 * name, so every note of a matching name ships. A loose scan, like
 * {@link scanAttachmentRefs}: a path the backend then finds no link for is
 * harmless.
 */
function linkedNotePaths(content: string, notesByName: Map<string, string[]>): string[] {
  const paths = new Set<string>()
  for (const match of content.matchAll(WIKILINK_NAME_RE)) {
    for (const path of notesByName.get((match[1] as string).trim().toLowerCase()) ?? []) {
      paths.add(path)
    }
  }
  return [...paths]
}

/** A file a note may embed or link, never counted as skipped: an image or a PDF. */
const ATTACHMENT_RE = /\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif|pdf)$/i

/** The extension of `name` among {@link NOTE_EXTENSIONS}, or null. */
function noteExtension(name: string): string | null {
  const lower = name.toLowerCase()
  return NOTE_EXTENSIONS.find((ext) => lower.endsWith(ext)) ?? null
}

/**
 * Whether a pick is a Notion export, as the names of its Markdown files tell. A Logseq graph
 * may hold pages copied from one, and its `config.edn` is no export's.
 */
export function isNotionPick(files: readonly VaultEntry[]): boolean {
  if (files.some((file) => vaultRelativePath(file.webkitRelativePath) === LOGSEQ_CONFIG)) {
    return false
  }
  const mdNames = files.filter((file) => noteExtension(file.name) === '.md')
  return isNotionExport(mdNames.map((file) => file.name))
}

/**
 * The files of a pick that imported as nothing: neither a note, nor a file a
 * note may embed or link, nor one a note did (`attached`, vault-relative paths),
 * nor hidden (`.obsidian/`, `.DS_Store`), nor a Logseq graph's `config.edn`
 * (read for its titles). A Notion export's database tables
 * are counted apart, as `databases`, since each row of one is also a page of
 * the export; Notion writes each as `X.csv` and again as `X_all.csv`. So are
 * `.zip` files, as `zips`: an export as it was downloaded.
 */
export function skippedFiles(
  files: readonly VaultEntry[],
  notion: boolean,
  attached: ReadonlySet<string>,
): { other: number; databases: number; zips: number } {
  let other = 0
  let zips = 0
  const databases = new Set<string>()
  for (const file of files) {
    const path = file.webkitRelativePath || file.name
    if (noteExtension(file.name) !== null || ATTACHMENT_RE.test(file.name)) continue
    if (/(?:^|\/)\./.test(path) || attached.has(vaultRelativePath(path))) continue
    if (vaultRelativePath(path) === LOGSEQ_CONFIG) continue
    if (notion && file.name.toLowerCase().endsWith('.csv')) {
      databases.add(path.replace(/_all\.csv$/i, '.csv'))
    } else if (file.name.toLowerCase().endsWith('.zip')) zips++
    else other++
  }
  return { other, databases: databases.size, zips }
}

/**
 * The filename `importMarkdown` gets for a note, ending in `.md`, the only
 * extension the backend takes off a title. A folder/vault pick
 * carries `webkitRelativePath`, whose path below the picked folder the backend
 * maps `a/b/API.md` → namespace `a/b/API`; the picked folder's own name is no
 * part of any title, so a restored export titles its pages as they were. A plain
 * file pick has an empty `webkitRelativePath`, so fall back to the basename. A
 * Notion export's ids leave every segment.
 */
function importPath(file: VaultEntry, extension: string, notion: boolean): string {
  const path = pickedPath(file)
  const md = `${path.slice(0, path.length - extension.length)}.md`
  return notion ? stripNotionIds(md) : md
}

/** `path` below the folder `from` as it is below `to`; one outside `from` as it is. */
function movedPath(path: string, from: string, to: string): string {
  if (!path.startsWith(`${from}/`)) return path
  return to === '' ? path.slice(from.length + 1) : `${to}${path.slice(from.length)}`
}

/**
 * The heading a note opens with, or its front matter is followed by: group 1 is all before it,
 * group 2 its text. Under a blank line the backend keeps it, so it is none here.
 */
const FIRST_HEADING_RE = /^((?:---\r?\n(?:.*\r?\n)*?---\r?\n[\r\n]*)?)# (.+?)[ \t]*(?=\r?\n|$)/

/**
 * `content` with a first heading that repeats the file name of the note at
 * `path` as the note's whole title, the heading the backend leaves out.
 */
function wholeTitleHeading(content: string, path: string): string {
  const title = pathTitle(path)
  return content.replace(FIRST_HEADING_RE, (all, before: string, heading: string) =>
    heading === basename(title) ? `${before}# ${title}` : all,
  )
}

/** `path` with its file name replaced by `title`, if any, as an Org `#+TITLE` names the page. */
function retitle(path: string, title: string | null): string {
  if (title === null || title === '') return path
  return `${path.slice(0, path.lastIndexOf('/') + 1)}${sanitizeNoteTitleToFilename(title)}.md`
}

/**
 * The paths a pick's notes import as, the notes keyed by the names a link
 * calls them, and the Logseq graph they make, if any.
 */
interface NamedNotes {
  paths: string[]
  notesByName: Map<string, string[]>
  graph: LogseqGraph | null
  /** The names a graph's notes make tags, lowercased; none outside a graph. */
  tags: ReadonlySet<string>
  /** A graph's tag pages ({@link logseqTagPages}). */
  tagPages: ReadonlyMap<string, string>
  /** The title of the page each alias of a graph names, by the alias lowercased. */
  aliases: ReadonlyMap<string, string>
  /** The property keys a graph's notes give nothing but links ({@link logseqRefKeys}). */
  refKeys: ReadonlySet<string>
  /** A Notion export's pages, by their paths in it. */
  pages: NotionPick | null
}

/**
 * The text of a picked note, or null when it cannot be read: only its own
 * unit's `load` fails then, which the run names, and the others import.
 */
async function noteText(file: VaultEntry): Promise<string | null> {
  try {
    return (await readNote(file)).text
  } catch (err) {
    logger.warn('vault-import', 'a picked note could not be read', { name: file.name }, err)
    return null
  }
}

/**
 * Name a pick's `notes`, each keyed by its file stem as Obsidian links it. A
 * Logseq graph's pages and journals are titled as Logseq titles them,
 * by the `title::` a page names itself by or else its file name, a Markdown
 * page the graph makes a tag as that tag's page, and only
 * one outside a namespace is keyed, since a Logseq link names a whole title.
 * Every note of a graph is read here, for those titles, its tags and its
 * pages' aliases, of which a page's own title is none. A
 * `config.edn` that cannot be read fails the whole graph: it says which date
 * each journal is titled as.
 */
async function nameNotes(
  files: readonly VaultEntry[],
  notes: readonly { file: VaultEntry; extension: string; path: string }[],
  logseq: boolean,
  notion: boolean,
): Promise<NamedNotes> {
  const relPaths = notes.map(({ file }) => pickedPath(file))
  const config = logseq
    ? files.find((file) => vaultRelativePath(file.webkitRelativePath) === LOGSEQ_CONFIG)
    : undefined
  const graph = logseq ? logseqGraph((await config?.text()) ?? null, relPaths) : null
  const pages = notion
    ? notionPick(
        new Map(
          await Promise.all(
            notes.flatMap(({ file, extension }, index) =>
              extension === '.md'
                ? [noteText(file).then((text) => [relPaths[index] as string, text] as const)]
                : [],
            ),
          ),
        ),
      )
    : null
  const tags = new Set<string>()
  const aliasesOf: string[][] = []
  const properties: string[] = []
  const titles = await Promise.all(
    notes.map(async ({ file, extension, path }, index) => {
      if (pages !== null) {
        return pages.title((relPaths[index] as string).slice(0, -extension.length))
      }
      const fallback = graph?.titles[index] ?? path.slice(0, -'.md'.length)
      if (graph === null) return fallback
      const text = await noteText(file)
      if (text === null) return fallback
      for (const tag of logseqTagNames(text)) tags.add(tag)
      properties[index] = logseqPropertyLines(text)
      if (extension === '.org') return fallback
      aliasesOf[index] = logseqAliases(text)
      return logseqTitleProperty(text) ?? fallback
    }),
  )
  const tagPages = logseqTagPages(relPaths, titles, tags)
  const paths = titles.map((title, index) => {
    const tagPage =
      (relPaths[index] as string).startsWith('pages/') && tagPages.get(title.toLowerCase())
    return `${tagPage || title}.md`
  })
  const held = new Set(titles.map((title) => title.toLowerCase()))
  const aliases = new Map<string, string>()
  // In the notes' order, not the order they were read in; a note not read is a hole.
  aliasesOf.forEach((names, index) => {
    for (const name of names.map((alias) => alias.toLowerCase())) {
      if (held.has(name) || aliases.has(name)) continue
      aliases.set(name, (paths[index] as string).slice(0, -'.md'.length))
    }
  })
  // Only a graph's notes have any.
  const refKeys = logseqRefKeys(
    properties.map((lines) => (graph as LogseqGraph).rewrite(lines, tagPages, aliases)),
  )
  const notesByName = new Map<string, string[]>()
  for (const path of paths) {
    // The backend matches a shipped note by its leaf name: beside `[[a/b]]`,
    // a shipped `a/b` would turn `[[b]]` into `a/b`.
    if (graph !== null && path.includes('/')) continue
    const name = basename(path).slice(0, -'.md'.length).toLowerCase()
    notesByName.set(name, [...(notesByName.get(name) ?? []), path])
    // A Notion relation names its page by the whole title.
    if (pages !== null) notesByName.set(path.slice(0, -'.md'.length).toLowerCase(), [path])
  }
  return { paths, notesByName, graph, tags, tagPages, aliases, refKeys, pages }
}

/** Where the Org links of a pick lead: its `:ID:`s and its Org files' page titles by vault path. */
interface OrgPickTargets {
  ids: OrgLinkTargets['ids']
  titles: ReadonlyMap<string, string>
}

/**
 * Where each `:ID:` of a pick's Org files leads, a headline's to
 * its block and a file's to the page the file imports as, and each Org file's
 * page title, the title the backend gives its path.
 */
async function orgPickTargets(
  orgNotes: readonly { file: VaultEntry; path: string }[],
): Promise<OrgPickTargets> {
  const ids = new Map<string, string | null>()
  const titles = new Map<string, string>()
  for (const { file, path } of orgNotes) {
    const text = await noteText(file)
    if (text === null) continue
    const org = orgToMarkdown(text)
    const title = retitle(path, org.title).slice(0, -'.md'.length)
    titles.set(vaultRelativePath(file.webkitRelativePath), title)
    for (const id of org.headlineIds) ids.set(id, null)
    if (org.fileId !== null) ids.set(org.fileId, title)
  }
  return { ids, titles }
}

interface UnitOptions {
  /** The titles an export's space file records, by path. */
  titles?: ReadonlyMap<string, string>
  /** Counts the Logseq queries left as code blocks. */
  keptQueries?: { count: number }
  /** Whether the folder is to be its space's mirror folder. */
  inPlace?: boolean
}

/**
 * Folder/vault/file producer: one unit per note, a file with one of the
 * {@link NOTE_EXTENSIONS} outside {@link AGARIC_DIR}, so a folder pick's other
 * files are attachments only. Content is read lazily inside `load` (so
 * a cancel avoids reading not-yet-reached files), `path` is the folder-relative
 * path for the namespace mapping (basename fallback for a plain pick),
 * or the title `titles` records for it, and vault siblings
 * and the notes a file links are collected only when a `vaultIndex` is
 * present. An Org file is converted, a Notion export's pages lose the ids in
 * their names and links, and a Logseq graph's pages and journals take
 * Logseq's titles, its own `logseq/` folder left out. An Org file's
 * `id:` links, and its `file:` links read from its own folder, resolve through
 * the `:ID:`s and the page titles of every Org file of the pick, by the paths
 * they import as, which the first Org file loaded reads. A Logseq `{{query}}`
 * with an equivalent becomes a query block, and `keptQueries.count`
 * counts those left as code blocks. A folder's first heading that repeats its
 * note's file name goes ({@link wholeTitleHeading}), but not from Agaric's own
 * export, nor `inPlace`, where the mirror would take the line out of the file.
 */
export function mdFilesToUnits(
  files: VaultEntry[],
  vaultIndex: VaultIndex | null,
  notion: boolean,
  { titles, keptQueries, inPlace = false }: UnitOptions = {},
): ImportUnit[] {
  const repeatsNames =
    !inPlace &&
    !notion &&
    !files.some((file) => vaultRelativePath(file.webkitRelativePath) === SPACE_FILE_PATH)
  const logseq =
    !notion && isLogseqGraph(files.map((file) => vaultRelativePath(file.webkitRelativePath)))
  const notes = files.flatMap((file) => {
    const extension = noteExtension(file.name)
    const relative = vaultRelativePath(file.webkitRelativePath)
    if (extension === null || relative.startsWith(AGARIC_DIR)) return []
    if (logseq && isLogseqAppFile(relative)) return []
    const title = titles?.get(relative)
    const path = title === undefined ? importPath(file, extension, notion) : `${title}.md`
    return [{ file, extension, path }]
  })
  // A Logseq graph's titles wait on its `config.edn`, read once, on the first load.
  let named: Promise<NamedNotes> | undefined
  const naming = () => (named ??= nameNotes(files, notes, logseq, notion))
  let orgTargets: Promise<OrgPickTargets> | undefined
  return notes.map(({ file, extension, path: importedAs }, index) => ({
    name: file.name,
    source: vaultRelativePath(file.webkitRelativePath) || undefined,
    // Count bytes from the file size (known without reading) so a load
    // failure still advances the byte counter, matching the pre-refactor loop.
    bytes: file.size,
    merges:
      logseq || notion || extension === '.org'
        ? async () => {
            const path = (await naming()).paths[index] as string
            if (extension !== '.org') return path
            const text = await noteText(file)
            return text === null ? path : retitle(path, orgToMarkdown(text).title)
          }
        : importedAs,
    load: async () => {
      const { paths, notesByName, graph, tags, tagPages, aliases, refKeys, pages } = await naming()
      const { text, warnings } = await readNote(file)
      const typedKeys: TypedKey[] = []
      let tables: string[] = []
      let content = text
      let org: OrgPage | undefined
      const notePath = vaultRelativePath(file.webkitRelativePath)
      const noteDir = notePath.slice(0, Math.max(notePath.lastIndexOf('/'), 0))
      if (extension === '.org') {
        orgTargets ??= orgPickTargets(
          notes.flatMap((note, i) =>
            note.extension === '.org' ? [{ file: note.file, path: paths[i] as string }] : [],
          ),
        )
        const { ids, titles: orgTitles } = await orgTargets
        const fileTitle = (name: string) => atVaultPath(orgTitles, noteDir, name)
        org = orgToMarkdown(text, { ids, fileTitle })
        content = org.markdown
      } else if (notion && extension === '.md') {
        const name = basename(paths[index] as string).slice(0, -'.md'.length)
        const page = notionToMarkdown(text, name, pickedPath(file), pages)
        content = page.content
        tables = page.tables
        typedKeys.push(
          ...page.dateKeys.map((key) => ({ key, type: 'date' as const })),
          ...page.refKeys.map((key) => ({ key, type: 'ref' as const })),
        )
        for (const line of page.timesDropped) {
          warnings.push(t('data.importTimeDropped', { name: paths[index] as string, line }))
        }
        for (const line of page.keptAsText) {
          warnings.push(t('data.importNameKeptAsText', { name: paths[index] as string, line }))
        }
      }
      const path = retitle(paths[index] as string, org?.title ?? null)
      if (graph !== null) {
        // Before the links are rewritten, so a query kept as written is as written.
        const queries = translateLogseqQueries(content, tags, tagPages)
        content = queries.content
        if (keptQueries) keptQueries.count += queries.kept
        content = graph.rewrite(content, tagPages, aliases)
      } else if (repeatsNames) content = wholeTitleHeading(content, path)
      const references = logseqReferences(content, refKeys)
      typedKeys.push(...references.keys.map((key) => ({ key, type: 'ref' as const })))
      // On a vault/folder import, ship matched sibling bytes; a
      // single-file import (no index) has no siblings. A folder note always
      // ships its note names, even none: that marks it as a folder's, whose
      // references into other notes wait for `link_import_anchors`.
      const found =
        vaultIndex == null ? null : await collectVaultFiles(content, noteDir, vaultIndex)
      const vaultNotes = vaultIndex == null ? null : linkedNotePaths(content, notesByName)
      // A page only a property names is made, as Logseq shows it.
      vaultNotes?.push(
        ...references.names
          .filter((name) => !notesByName.has(name.toLowerCase()))
          .map((name) => `${name}.md`),
      )
      const dialect = logseq || extension === '.org' ? 'LogseqOrg' : 'Markdown'
      const attached = [...(found ?? []).map((sibling) => sibling.path), ...tables]
      // The backend reads a reference from the folder of the page's title, which
      // in a Notion export is not the file's.
      const titleDir = path.slice(0, Math.max(path.lastIndexOf('/'), 0))
      const vaultFiles =
        found?.map(({ path: from, bytes }) => ({
          path: movedPath(from, noteDir, titleDir),
          bytes,
        })) ?? null
      return { content, path, dialect, vaultFiles, vaultNotes, warnings, typedKeys, attached }
    },
  }))
}

/**
 * Build a note's `vaultFiles` payload from its decoded attachments, encoding
 * each `Uint8Array` as the base64 the IPC wire shape needs. Called from
 * `load()`, so only the note being imported holds its encoded copy.
 */
async function attachmentsToVaultFiles(
  attachments: readonly { path: string; bytes: Uint8Array }[],
): Promise<VaultFile[] | null> {
  if (attachments.length === 0) return null
  return sendFiles(
    attachments.map(({ path, bytes }) => ({
      path,
      size: bytes.length,
      // The parsers allocate these themselves, so none is on a SharedArrayBuffer.
      base64: () => blobToBase64(new Blob([bytes as Uint8Array<ArrayBuffer>])),
    })),
  )
}

/**
 * Evernote producer: one {@link ImportUnit} per parsed note. The composed
 * markdown is produced eagerly (so `bytes` reflects its length, matching the
 * pre-refactor `unit.content.length` byte accounting), and any decoded
 * `<en-media>` attachments ship as `vaultFiles` through the SAME plumbing the
 * folder import uses. A note is titled `<file stem>/<title>`, as a
 * Joplin note is by its notebook path: an `.enex` names no notebook, so its
 * file name does, and two files' "Meeting"s stay two pages. The stem and the
 * title each go through the Evernote title sanitizer, so each is one level.
 *
 * The base64 encoding happens inside `load()`, NOT here, so a large
 * `.enex` doesn't hold every note's attachments encoded up front (peak memory
 * stays O(one note's attachments), not O(all notes')). The parsed
 * `note.attachments` (already-decoded `Uint8Array`s from `parseEnex`) are
 * captured by the closure and encoded only when this unit's `load()` runs,
 * right before its `invoke`.
 */
export function enexNotesToUnits(notes: EnexNote[], fileName: string): ImportUnit[] {
  return notes.map((note) => {
    const name = `${enexPageName(fileName, note.title)}.md`
    const content = enexNoteToMarkdown(note)
    return {
      name,
      bytes: content.length,
      merges: name,
      load: async () => ({
        content,
        path: name,
        dialect: 'Markdown',
        vaultFiles: await attachmentsToVaultFiles(note.attachments),
        vaultNotes: null,
      }),
    }
  })
}

/**
 * Joplin producer: one {@link ImportUnit} per parsed note. Mirrors
 * {@link enexNotesToUnits} — content composed eagerly, resources shipped as
 * `vaultFiles`, and the base64 encoding deferred into `load()`
 * for the same peak-memory reason. The filename is the note's title as
 * `parseJex` built it, each notebook and note name already sanitized, so the
 * `/` between them is the namespace.
 *
 * A note link is written `[[Title]]`, and one to a title holding a `|` reads as
 * that page only once it exists, else it splits on the `|`, so
 * those notes import first. Such a note linking to another one imported after
 * it still splits.
 */
export function jexNotesToUnits(notes: JexNote[]): ImportUnit[] {
  const piped = (note: JexNote) => Number(note.title.includes('|'))
  const ordered = notes.toSorted((a, b) => piped(b) - piped(a))
  return ordered.map((note) => {
    const name = `${note.title}.md`
    const content = jexNoteToMarkdown(note)
    return {
      name,
      bytes: content.length,
      merges: name,
      load: async () => ({
        content,
        path: name,
        dialect: 'Markdown',
        vaultFiles: await attachmentsToVaultFiles(note.attachments),
        vaultNotes: null,
      }),
    }
  })
}
