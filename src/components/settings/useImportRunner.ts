/**
 * The app's one import: its progress, its result and the questions it asks,
 * for the `.md`/folder/vault, Evernote, Joplin, bibliography and *Open a folder
 * of notes* importers. It outlives Settings › Data, so the user can leave while
 * it runs and find it on coming back.
 *
 * Store-shaped, but a plain module: AGENTS.md admits no new Zustand store without
 * approval. Components read it through {@link useImportRunner}.
 *
 * - An importer claims it with {@link importAlone}, which refuses a second one;
 *   builds its `ImportUnit[]` (the `*ToUnits` producers in `@/lib/vault-import`);
 *   drives {@link runImport}; and says how that ended with {@link announceRun}.
 * - A run imports into the space it was started in, whichever space is open since.
 * - Cancel is checked BETWEEN units: an in-flight `importMarkdown` completes, and
 *   the cancelled run reports how many units imported before it.
 * - `ImportQuestions`, mounted once in `App`, shows what {@link ask} asks.
 */

import { useSyncExternalStore } from 'react'

import type { VaultQuestion } from '@/components/settings/ImportVaultDialog'
import { invalidateDerivedCaches } from '@/hooks/derived-caches'
import { unwrap } from '@/lib/app-error'
import { type AdoptionPreview, type ImportAnchor, type ImportMerge, commands } from '@/lib/bindings'
import { formatErrorForDisplay } from '@/lib/error-display'
import { t, type UiCopy } from '@/lib/i18n'
import { foldPropertyKey } from '@/lib/inline-property-parse'
import { importMarkdown } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { PREFERENCES, writePreference } from '@/lib/preferences'
import { listAllPropertyDefs } from '@/lib/property-save-utils'
import { requireActiveScope } from '@/lib/space-scope'
import { type ImportUnit } from '@/lib/vault-import'
import { useNavigationStore } from '@/stores/navigation'
import { notifyUndoNewAction } from '@/stores/page-blocks-reducers'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'

/** A file/note that threw and produced no page, with its failure reason. */
export interface FailedFile {
  /** Source filename (basename) that threw and produced no page. */
  name: string
  /**
   * User-facing reason extracted from the thrown error. Empty
   * string when no reason could be derived, in which case the list falls
   * back to the reason-less `data.importFailedFile` label.
   */
  reason: string
}

/**
 * Aggregated outcome of a (possibly multi-file) import run, rendered by the
 * result panel. Unlike the backend `ImportResult` (one page), this carries
 * hard `failures` separately from soft `warnings` so the UI can show
 * distinct, actionable messaging for files that did not import at all.
 */
export interface ImportRunResult {
  /** Page title (single file) or null for the multi-file placeholder. */
  pageTitle: string | null
  /**
   * Whether the import unit is a NOTE (Evernote `.enex`, one page per
   * note) rather than a FILE (`.md`/folder). Drives the "N notes" vs "N files"
   * wording in the multi-unit result-panel title.
   */
  notes: boolean
  /** Units that completed successfully before the run ended. */
  importedCount: number
  /** Whether the user stopped the run between units. */
  cancelled: boolean
  /** Why the run did not start, where that was not the user's doing. */
  stopped: UiCopy | null
  blocksCreated: number
  propertiesSet: number
  /** Existing pages files merged into (#6277 decision 7). */
  pagesUpdated: number
  /** Existing pages a file was merged into without a change. */
  pagesUnchanged: number
  /** Soft, per-file parse warnings; the file still imported. */
  warnings: string[]
  /** Files that threw and produced no page, with their failure reason. */
  failures: FailedFile[]
  /**
   * The last successfully-imported page's title, so the result
   * panel / success toast can offer a "View" action that navigates to it.
   * `null` when nothing imported.
   */
  navTitle: string | null
}

/** The units one run imports into one space. */
export interface RunGroup {
  /** Target space ULID. */
  spaceId: string
  /** The space's name, for a run of several spaces to say which one it asks about. */
  spaceName?: string | undefined
  /** The per-item units to import, in order. */
  units: ImportUnit[]
  /** Soft warnings seeded before the loop (e.g. `.jex` skipped-item count). */
  initialWarnings?: string[] | undefined
  /**
   * Soft warnings listed first but worked out after the loop, from the
   * vault-relative paths of the files the imported units attached (e.g. a
   * folder's skipped files).
   */
  finalWarnings?: ((attached: ReadonlySet<string>) => string[]) | undefined
}

/** Options for a single {@link runImport}. */
export type RunOptions = {
  /** #2513 — NOTE-based (`.enex`/`.jex`) vs FILE-based (`.md`) wording. */
  notes: boolean
  /**
   * Per-unit ERROR log label, kept per-format to preserve the exact
   * (slightly divergent) messages the three handlers used: `'file import
   * failed'`, `'enex note failed'`, `'jex note import failed'`.
   */
  loggerFailLabel: string
  /** Failures seeded before the loop (e.g. `.enex`/`.jex` parse failures). */
  initialFailures?: FailedFile[]
} & (
  | (Omit<RunGroup, 'spaceId'> & {
      /** Target space ULID (already guarded non-null by the caller). */
      activeSpaceId: string
    })
  | {
      /**
       * Several spaces' units in one run, one result for all of them;
       * the run offers no page to view, as it has no one space.
       */
      groups: RunGroup[]
    }
)

/** What a completed {@link runImport} returns to the caller. */
export interface RunOutcome {
  totalBlocks: number
  /** Each folder note imported, by its path below the folder, with its page. */
  imported: { path: string; pageId: string }[]
  /** Existing pages a merge changed, which may have added no block. */
  pagesUpdated: number
  /** Whether the run's only effect was pages re-imported without a change. */
  upToDate: boolean
  succeededFiles: number
  /** The combined seeded + per-unit failures (what the result panel showed). */
  failedFiles: FailedFile[]
  /** Whether the run ended before its last unit, `stopped` included. */
  cancelled: boolean
  /** Why the run did not start, where that was not the user's doing. */
  stopped: UiCopy | null
  navTitle: string | null
}

/**
 * The existing pages a run would merge its files into, asked before it runs;
 * `answer(true)` lets it run.
 */
export interface MergeQuestion {
  pages: ImportMerge[]
  /** The space the pages are in, when the run imports into several. */
  spaceName?: string | undefined
  answer: (go: boolean) => void
}

/** A folder imported and waiting on the user's word to be adopted. */
export interface AdoptionQuestion {
  folder: string
  /** The folder's own name, which the new space takes. */
  name: string
  spaceId: string
  files: { path: string; page_id: string }[]
  preview: AdoptionPreview
  answer: (go: boolean) => void
}

/**
 * Outcome of a bibliography import, rendered by its own result
 * panel. camelCase mirror of the backend `ImportBibliographyResult` wire
 * shape (see `commands.importBibliography`); a bibliography
 * import is a single-IPC run with page/entry counts, not the markdown
 * importer's per-file block loop.
 */
export interface BibliographyImportOutcome {
  pagesCreated: number
  entriesSkipped: number
  warnings: string[]
}

/** The buttons that import files as they are: picked ones, a folder, a vault. */
export type FileImportSource = 'files' | 'folder' | 'obsidian'

/** Which importer runs: the button that says so. */
export type ImportSource = FileImportSource | 'evernote' | 'joplin' | 'adopt' | 'bibliography'

export interface ImportRun {
  /** The importer running, or null while none does. */
  source: ImportSource | null
  /** The space the current or last run imports into. */
  spaceId: string | null
  importResult: ImportRunResult | null
  bibResult: BibliographyImportOutcome | null
  /** Null outside the loop over units. */
  currentFileIndex: number | null
  currentFileName: string
  totalFiles: number
  /** Blocks created and bytes read by the units already imported. */
  blocksProcessed: number
  bytesProcessed: number
  /** The current unit's blocks, streamed from the backend. */
  currentFileBlocksDone: number
  currentFileBlocksTotal: number
  mergeQuestion: MergeQuestion | null
  vaultQuestion: VaultQuestion | null
  adoptionQuestion: AdoptionQuestion | null
  /** Folders adopted this session: the mirror card reads its status again on a new one. */
  adoptions: number
}

const NO_PROGRESS = {
  currentFileIndex: null,
  currentFileName: '',
  totalFiles: 0,
  blocksProcessed: 0,
  bytesProcessed: 0,
  currentFileBlocksDone: 0,
  currentFileBlocksTotal: 0,
} satisfies Partial<ImportRun>

const IDLE: ImportRun = {
  ...NO_PROGRESS,
  source: null,
  spaceId: null,
  importResult: null,
  bibResult: null,
  mergeQuestion: null,
  vaultQuestion: null,
  adoptionQuestion: null,
  adoptions: 0,
}

let current = IDLE
let cancelRequested = false
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function updateImportRun(next: Partial<ImportRun>): void {
  current = { ...current, ...next }
  for (const listener of listeners) listener()
}

/** The app's import, or what `select` reads of it. */
export function useImportRunner(): ImportRun
export function useImportRunner<T>(select: (run: ImportRun) => T): T
export function useImportRunner(select?: (run: ImportRun) => unknown): unknown {
  return useSyncExternalStore(subscribe, () => (select ? select(current) : current))
}

/** Whether an import ran this session, so its questions have to be on screen. */
export function useHasImported(): boolean {
  return useSyncExternalStore(subscribe, () => current !== IDLE)
}

/**
 * Do `body` as the app's one import, into `spaceId` when that is known. Refused
 * with a toast, and null, while another runs.
 */
export async function importAlone<T>(
  source: ImportSource,
  spaceId: string | null,
  body: () => Promise<T>,
): Promise<T | null> {
  if (current.source !== null) {
    notify.error(t('data.importAlreadyRunning'))
    return null
  }
  cancelRequested = false
  // An import is no step of undo, and too long for one to wait for.
  useUndoStore.getState().passOver()
  updateImportRun({ source, spaceId, importResult: null, bibResult: null })
  try {
    return await body()
  } finally {
    updateImportRun({ source: null, ...NO_PROGRESS })
  }
}

/** Stop the run before its next unit. */
export function cancelImport(): void {
  cancelRequested = true
}

/** Tell the mirror card that a folder was adopted. */
export function folderAdopted(): void {
  updateImportRun({ adoptions: current.adoptions + 1 })
}

/** Show a question wherever the user is; resolves with their answer. */
export function ask<K extends 'mergeQuestion' | 'vaultQuestion' | 'adoptionQuestion'>(
  slot: K,
  question: Omit<NonNullable<ImportRun[K]>, 'answer'>,
): Promise<boolean> {
  return new Promise((resolve) => {
    const answer = (go: boolean) => {
      updateImportRun({ [slot]: null })
      resolve(go)
    }
    updateImportRun({ [slot]: { ...question, answer } })
  })
}

/** Link a space's imported notes into one another; the warnings that gives. */
async function linkImported(
  spaceId: string,
  anchors: ImportAnchor[],
  deferred: string[],
): Promise<string[]> {
  if (deferred.length === 0) return []
  try {
    return unwrap(await commands.linkImportAnchors(spaceId, anchors, deferred))
  } catch (err) {
    logger.error('DataSettingsTab', 'linking the imported notes failed', undefined, err)
    return [t('data.importLinkingFailed', { reason: formatErrorForDisplay(err) })]
  }
}

/**
 * What declares the keys a note gives dates to as dates in `spaceId`, but for
 * those the space has a definition for, as {@link foldPropertyKey} folds them.
 * Refused, as for a key blocks of the space hold text under, a key's values
 * import as text.
 */
function dateKeyDeclarer(spaceId: string): (keys?: readonly string[]) => Promise<void> {
  let known: Set<string> | undefined
  return async (keys = []) => {
    if (keys.length === 0) return
    known ??= new Set((await listAllPropertyDefs(spaceId)).map((def) => foldPropertyKey(def.key)))
    for (const key of keys) {
      const folded = foldPropertyKey(key)
      if (known.has(folded)) continue
      known.add(folded)
      try {
        unwrap(await commands.createPropertyDef(spaceId, key, 'date', null, null, null))
      } catch (err) {
        logger.warn('DataSettingsTab', 'an imported date property was not declared', { key }, err)
      }
    }
  }
}

/** Each of `imported` read from a folder's file, by that file's path. */
function folderNotes(
  imported: readonly { unit: ImportUnit; pageId: string }[],
): { path: string; pageId: string }[] {
  return imported.flatMap(({ unit, pageId }) =>
    unit.source === undefined ? [] : [{ path: unit.source, pageId }],
  )
}

function runGroups(opts: RunOptions): RunGroup[] {
  return 'groups' in opts ? opts.groups : [{ ...opts, spaceId: opts.activeSpaceId }]
}

/**
 * Whether the user lets the run merge the group's units into the existing pages
 * of their titles; true when there are none to ask about.
 */
async function confirmMerges({ spaceId, spaceName, units }: RunGroup): Promise<boolean> {
  const filenames: string[] = []
  // One file's text at a time: a Logseq or Org title is read from it.
  for (const unit of units) {
    if (unit.merges === undefined) continue
    filenames.push(typeof unit.merges === 'string' ? unit.merges : await unit.merges())
  }
  if (filenames.length === 0) return true
  const pages = unwrap(await commands.listImportMerges(spaceId, filenames))
  // A run cancelled while the pages were read has nothing left to ask.
  if (pages.length === 0 || cancelRequested) return true
  return ask('mergeQuestion', { pages, spaceName })
}

/** Every space's merges are asked about before any page is written. */
async function confirmAllMerges(groups: readonly RunGroup[]): Promise<boolean> {
  for (const group of groups) {
    if (!(await confirmMerges(group))) return false
  }
  return true
}

/**
 * Open the page a run imported into `spaceId`, in that space. The run keeps only
 * its title; no-op when no page holds it any more.
 */
export async function goToImportedPage(title: string, spaceId: string): Promise<void> {
  try {
    const hit = unwrap(await commands.resolvePageTitle(title, requireActiveScope(spaceId)))
    if (hit.page_id === null) return
    // Tabs are partitioned per space, so the switch comes first.
    useSpaceStore.getState().setCurrentSpace(spaceId)
    useTabsStore.getState().navigateToPage(hit.page_id, hit.title)
  } catch (err) {
    logger.error('DataSettingsTab', `navigate to imported page failed: ${title}`, undefined, err)
  }
}

/** View what an import wrote into `spaceId`: its one page, or Pages when it wrote several. */
export function goToImported(title: string, count: number, spaceId: string): void {
  if (count === 1) {
    void goToImportedPage(title, spaceId)
    return
  }
  useSpaceStore.getState().setCurrentSpace(spaceId)
  useNavigationStore.getState().setView('pages')
}

function openDataSettings(): void {
  const navigation = useNavigationStore.getState()
  navigation.setPendingSettingsTab('data')
  navigation.setView('settings')
}

/**
 * Tell the user how a run into `spaceId` ended, wherever they are now; nothing
 * for null, a run refused or declined before it began.
 * `parseFailures` counts the picked files that had their own toast already;
 * `inputId` is the file input a retry opens, where the run has one.
 */
export function announceRun(
  outcome: RunOutcome | null,
  opts: { spaceId: string; notes: boolean; parseFailures?: number; inputId?: string },
): void {
  if (outcome === null) return
  const { totalBlocks, pagesUpdated, upToDate, succeededFiles, failedFiles, navTitle } = outcome
  const { spaceId, notes, parseFailures = 0, inputId } = opts
  if (outcome.stopped !== null) {
    notify.error(outcome.stopped)
  } else if (outcome.cancelled) {
    notify(t('data.importCancelled', { count: succeededFiles }))
  } else if (totalBlocks === 0 && pagesUpdated === 0 && !upToDate) {
    if (failedFiles.length > parseFailures) {
      notify.error(t('data.importAllFailed', { count: failedFiles.length }))
    } else if (failedFiles.length === 0) {
      notify.error(t('data.importNoContent'))
    }
  } else if (failedFiles.length > 0) {
    const message = t('data.importFailuresHeading', { count: failedFiles.length })
    if (inputId === undefined) {
      notify.error(message, { action: { label: t('action.review'), onClick: openDataSettings } })
    } else {
      // Looked up on the click: the card may be gone by then, or mounted anew.
      notify.retry(message, () => {
        const input = document.getElementById(inputId)
        if (input === null) openDataSettings()
        else input.click()
      })
    }
  } else {
    const message = upToDate
      ? t('data.importUpToDate')
      : t(notes ? 'data.importedNotesMessage' : 'data.importedMessage', {
          totalBlocks,
          count: succeededFiles,
        })
    const action =
      navTitle === null
        ? undefined
        : {
            label: t('data.importViewAction'),
            onClick: () => goToImported(navTitle, succeededFiles, spaceId),
          }
    notify.success(message, { action })
  }
}

/** Import every unit in turn, asking first about the pages it would update. */
export async function runImport(opts: RunOptions): Promise<RunOutcome> {
  const { notes, loggerFailLabel, initialFailures } = opts
  const groups = runGroups(opts)
  const unitCount = groups.reduce((sum, group) => sum + group.units.length, 0)
  updateImportRun({ totalFiles: unitCount })

  let totalBlocks = 0
  let totalProps = 0
  let totalBytes = 0
  let pagesUpdated = 0
  let pagesUnchanged = 0
  const allWarnings: string[] = groups.flatMap((group) => group.initialWarnings ?? [])
  // Hard failures: units that threw and produced no page. Seeded with any
  // parse failures the caller recorded, then extended per import failure.
  const failedFiles: FailedFile[] = initialFailures ? [...initialFailures] : []
  const finalWarnings: string[] = []
  let succeededFiles = 0
  const imported: { unit: ImportUnit; pageId: string }[] = []
  let fileIndex = 0
  let lastTitle: string | null = null
  // True once the user hits Cancel mid-loop, or declines the merges.
  let cancelled: boolean
  let stopped: UiCopy | null = null
  try {
    cancelled = !(await confirmAllMerges(groups))
  } catch (err) {
    logger.error('DataSettingsTab', 'reading the pages the import updates failed', undefined, err)
    stopped = t('data.importMergeCheckFailed', { reason: formatErrorForDisplay(err) })
    cancelled = true
  }

  for (const { spaceId, units, finalWarnings: groupFinalWarnings } of groups) {
    const importedPageIds = new Set<string>()
    const attached = new Set<string>()
    // A folder's notes link into one another once all of them are imported.
    const anchors: ImportAnchor[] = []
    const deferred: string[] = []
    const declareDateKeys = dateKeyDeclarer(spaceId)
    for (const unit of units) {
      // Check the abort flag BETWEEN units. The currently in-flight
      // `importMarkdown` (if any) still completes, but no further units are
      // started; we report how many imported.
      if (cancelled || cancelRequested) {
        cancelled = true
        break
      }
      fileIndex += 1
      updateImportRun({
        currentFileIndex: fileIndex,
        currentFileName: unit.name,
        currentFileBlocksDone: 0,
        currentFileBlocksTotal: 0,
      })
      try {
        const note = await unit.load()
        const { content, path, dialect, vaultFiles, vaultNotes } = note
        await declareDateKeys(note.dateKeys)
        const result = await importMarkdown(
          content,
          path,
          spaceId,
          dialect,
          (update) => {
            // Drive the intra-file block bar from the streamed
            // events. `complete` arrives after the backend commits; we
            // leave the bar full and let the file-loop advance.
            switch (update.kind) {
              case 'started': {
                updateImportRun({
                  currentFileBlocksDone: 0,
                  currentFileBlocksTotal: update.blocks_total,
                })
                break
              }
              case 'progress': {
                updateImportRun({
                  currentFileBlocksDone: update.blocks_done,
                  currentFileBlocksTotal: update.blocks_total,
                })
                break
              }
              case 'complete': {
                updateImportRun({ currentFileBlocksDone: update.blocks_created })
                break
              }
            }
          },
          vaultFiles,
          vaultNotes,
          // Only a file that can merge needs the run's pages; the rest import as new pages anyway.
          unit.merges === undefined ? [] : [...importedPageIds],
        )
        // A merge is the page's undo step, as an Edit as Markdown save is; one
        // that appended nothing left its page as it was.
        if (result.merged?.length === 0) pagesUnchanged += 1
        else if (result.merged) {
          pagesUpdated += 1
          notifyUndoNewAction(result.page_id, result.merged)
        }
        // Collapse is this device's layout, so the blocks a Logseq page
        // folded are folded here.
        if (result.collapsed.length > 0) {
          writePreference(PREFERENCES.blockCollapse, result.collapsed, result.page_id)
        }
        totalBlocks += result.blocks_created
        totalProps += result.properties_set
        allWarnings.push(...[note.warnings, result.warnings].flatMap((each) => each ?? []))
        anchors.push(...result.anchors)
        deferred.push(...result.deferred)
        succeededFiles += 1
        importedPageIds.add(result.page_id)
        imported.push({ unit, pageId: result.page_id })
        for (const file of vaultFiles ?? []) attached.add(file.path)
        lastTitle = result.page_title
      } catch (err) {
        // A whole-unit import failure is a real ERROR (not a
        // recoverable warning), and the message MUST be per-unit distinct:
        // the logger's rate-limiter keys on `module:message` (logger.ts),
        // so a constant message would suppress every failure after the 5th
        // in a multi-unit import. Putting the name IN the message keeps each
        // key unique.
        logger.error(
          'DataSettingsTab',
          `${loggerFailLabel}: ${unit.name}`,
          { fileName: unit.name },
          err,
        )
        failedFiles.push({ name: unit.name, reason: formatErrorForDisplay(err) })
      }
      // Count bytes regardless of success — the user has waited on this unit
      // either way, so the secondary line reflects forward progress.
      totalBytes += unit.bytes
      updateImportRun({ blocksProcessed: totalBlocks, bytesProcessed: totalBytes })
    }

    // A cancelled run links what it imported too: each note's blocks exist.
    allWarnings.push(...(await linkImported(spaceId, anchors, deferred)))

    finalWarnings.push(...(groupFinalWarnings?.(attached) ?? []))

    // An imported page, journal day, link or property must not
    // hide behind a cache filled before the import.
    if (importedPageIds.size > 0) {
      invalidateDerivedCaches()
      // And an imported `#tag` chip reads its name only from the
      // resolve store, which a sync refills the same way.
      void useResolveStore.getState().preload(spaceId, true, importedPageIds)
    }
  }

  allWarnings.unshift(...finalWarnings)

  // The title to navigate to after a successful import. We resolve
  // it to a page id lazily in the View action, so the toast/panel only need
  // the title.
  const navTitle =
    !('groups' in opts) && (totalBlocks > 0 || pagesUpdated > 0 || pagesUnchanged > 0)
      ? lastTitle
      : null
  const upToDate = totalBlocks === 0 && pagesUpdated === 0 && pagesUnchanged > 0

  updateImportRun({
    ...NO_PROGRESS,
    importResult: {
      pageTitle: unitCount === 1 ? lastTitle : null,
      notes,
      importedCount: succeededFiles,
      cancelled,
      stopped,
      blocksCreated: totalBlocks,
      propertiesSet: totalProps,
      pagesUpdated,
      pagesUnchanged,
      warnings: allWarnings,
      failures: failedFiles,
      navTitle,
    },
  })

  return {
    totalBlocks,
    imported: folderNotes(imported),
    pagesUpdated,
    upToDate,
    succeededFiles,
    failedFiles,
    cancelled,
    stopped,
    navTitle,
  }
}

/** Forget the import and every question. */
export function __resetImportRunnerForTests(): void {
  current = IDLE
}
