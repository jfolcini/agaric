/**
 * ImportSection — the Import card of the Data settings tab, extracted from
 * `DataTab.tsx`.
 *
 * Owns the hidden file inputs and their buttons for every import affordance
 * (`.md`/folder/Obsidian vault, Evernote `.enex`, Joplin `.jex`, and
 * bibliography), the shared progress + result region, and the format handlers.
 * The import itself lives in `useImportRunner` and goes on when this card
 * unmounts; each handler here is thin wiring that builds its `ImportUnit[]` (via
 * the pure producers in `@/lib/vault-import`) and drives it. Bibliography (a
 * single-IPC import) lives in `./BibliographySection`.
 */

import { FileUp, FolderUp, Library, Upload, Vault } from 'lucide-react'
import type React from 'react'
import { useCallback, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { diskEntry, folderName } from '@/components/settings/adopt-folder'
import {
  BibliographyResultPanel,
  useBibliographyImport,
} from '@/components/settings/BibliographySection'
import { folderGroup } from '@/components/settings/folder-group'
import {
  type FailedFile,
  type RunGroup,
  type ImportRunResult,
  type RunOutcome,
  announceRun,
  ask,
  cancelImport,
  type FileImportSource,
  importAlone,
  pressFileInput,
  runImport,
  useImportRunner,
  viewImported,
} from '@/components/settings/useImportRunner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ScrollArea } from '@/components/ui/scroll-area'
import { SettingRow } from '@/components/ui/setting-row'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { countEvernoteNoteLinks, parseEnex } from '@/lib/enex-import'
import { formatErrorForDisplay } from '@/lib/error-display'
import { formatBytes } from '@/lib/format'
import { i18n } from '@/lib/i18n'
import { NOTE_EXTENSIONS } from '@/lib/import-attachments'
import { parseJex } from '@/lib/jex-import'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { isMobilePlatform } from '@/lib/platform'
import {
  type ImportUnit,
  enexNotesToUnits,
  jexNotesToUnits,
  type VaultEntry,
  type VaultSpace,
  vaultRestoreSpaces,
} from '@/lib/vault-import'
import { useSpaceStore } from '@/stores/space'

const FILE_INPUT_ID = 'import-file-input'
const FOLDER_INPUT_ID = 'import-folder-input'
const OBSIDIAN_INPUT_ID = 'import-obsidian-input'
const ENEX_INPUT_ID = 'import-enex-input'
const JEX_INPUT_ID = 'import-jex-input'

/** A button naming a file format can be wider than its card on a tablet: it wraps. */
const FORMAT_BUTTON =
  'h-auto min-h-8 max-w-full py-1 whitespace-normal coarse:h-auto coarse:min-h-9'

/**
 * Import each space of an all-spaces export into the live space of its name,
 * created when there is none, once the user agrees to the list. Null when the
 * user declines, which writes nothing.
 */
async function restoreVault(vault: VaultSpace[]): Promise<RunOutcome | null> {
  // Two exported spaces of one name stay two: each takes a live space of
  // that name no earlier one took.
  const taken = new Set<string>()
  const targets = vault.map(({ name }) => {
    const live = useSpaceStore
      .getState()
      .availableSpaces.find((space) => space.name === name && !taken.has(space.id))
    if (live !== undefined) taken.add(live.id)
    return live?.id
  })
  const go = await ask('vaultQuestion', {
    spaces: vault.map(({ name }, i) => ({ name, exists: targets[i] !== undefined })),
  })
  if (!go) return null
  const groups: RunGroup[] = []
  const failures: FailedFile[] = []
  for (const [i, { name, files }] of vault.entries()) {
    try {
      const spaceId = targets[i] ?? unwrap(await commands.createSpace(name, null))
      groups.push({ ...(await folderGroup(files, spaceId)), spaceName: name })
    } catch (err) {
      logger.error('DataSettingsTab', `space restore failed: ${name}`, { name }, err)
      failures.push({
        name,
        reason: i18n.t('data.importSpaceCreateFailed', { reason: formatErrorForDisplay(err) }),
      })
    }
  }
  const outcome = await runImport({
    groups,
    loggerFailLabel: 'file import failed',
    initialFailures: failures,
  })
  await useSpaceStore.getState().refreshAvailableSpaces()
  return outcome
}

/** Import what `button` picked into the current space; `retry` asks for it again. */
async function importFiles(
  files: VaultEntry[],
  button: FileImportSource,
  retry: () => void,
): Promise<void> {
  if (files.length === 0) return

  // `import_markdown` now requires a space_id; the backend rejects empty /
  // unknown ULIDs with `AppError::Validation`. The buttons are disabled
  // when `currentSpaceId` is null, so this branch is defensive.
  const activeSpaceId = useSpaceStore.getState().currentSpaceId
  if (activeSpaceId == null) {
    notify.error(i18n.t('data.importSpaceNotReady'))
    return
  }

  const outcome = await importAlone(button, activeSpaceId, async () => {
    const vault = await vaultRestoreSpaces(files)
    if (vault !== null) return restoreVault(vault)
    const { spaceId, ...group } = await folderGroup(files, activeSpaceId)
    return runImport({
      activeSpaceId: spaceId,
      ...group,
      loggerFailLabel: 'file import failed',
    })
  })
  announceRun(outcome, { spaceId: activeSpaceId, notes: false, retry })
}

/**
 * The desktop app's folder pick: the system's folder dialog, then each file read
 * from disk as the import reaches it. Hidden files are listed, as a browser
 * folder pick gives them, for an export's `.agaric/space.json`.
 */
async function importDiskFolder(button: FileImportSource): Promise<void> {
  let files: VaultEntry[]
  try {
    const folder = unwrap(await commands.pickMirrorFolder())
    if (folder === null) return
    const name = folderName(folder)
    files = unwrap(await commands.listAdoptionFolder(folder, true)).map((file) =>
      diskEntry(folder, name, file),
    )
  } catch (err) {
    logger.error('DataSettingsTab', 'folder pick failed', undefined, err)
    notify.error(i18n.t('data.mirrorAdoptFailed', { reason: formatErrorForDisplay(err) }))
    return
  }
  await importFiles(files, button, () => void importDiskFolder(button))
}

async function handleFileImport(
  e: React.ChangeEvent<HTMLInputElement>,
  button: FileImportSource,
): Promise<void> {
  const input = e.target
  await importFiles(Array.from(input.files ?? []), button, () => pressFileInput(input.id))
  // Emptied, so the same file can be picked again.
  input.value = ''
}

export function ImportSection(): React.ReactElement {
  const { t } = useTranslation()
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const availableSpaces = useSpaceStore((s) => s.availableSpaces)

  const fileInputRef = useRef<HTMLInputElement>(null)
  // A phone's folder pick: a hidden `webkitdirectory` input, whose
  // files carry the `webkitRelativePath` the folder→namespace mapping
  // reads. The desktop app reads the folder from disk instead, because
  // WebKitGTK ignores `webkitdirectory` and offers only files.
  const folderInputRef = useRef<HTMLInputElement>(null)
  // The "Import Obsidian vault" affordance's input: the SAME folder
  // import as `folderInputRef` (an Obsidian vault IS a folder of `.md` files);
  // the separate, explicitly-named button just makes Obsidian support
  // discoverable. The backend resolves Obsidian wikilinks/`^block-id` anchors
  // unconditionally on import.
  const obsidianVaultInputRef = useRef<HTMLInputElement>(null)
  // Hidden input for the Evernote `.enex` importer. Kept separate
  // from the `.md`/folder inputs since each `.enex` file expands into one
  // page PER note (ENML → Markdown), a different iteration unit than a file.
  const enexInputRef = useRef<HTMLInputElement>(null)
  // Hidden input for the Joplin `.jex` importer. Kept separate
  // from the other inputs since a `.jex` archive expands into one page PER note
  // (like `.enex`), a different iteration unit than a file.
  const jexInputRef = useRef<HTMLInputElement>(null)
  // Stable id wires the disabled-button's
  // `aria-describedby` to the visible `t('data.importSpaceNotReady')`
  // hint, so screen-reader users hear WHY the button is unactionable.
  const importHintId = useId()

  const {
    source,
    cancelling,
    spaceId: runSpaceId,
    importResult,
    bibResult,
    currentFileIndex,
    currentFileName,
    totalFiles,
    blocksProcessed,
    bytesProcessed,
    currentFileBlocksDone,
    currentFileBlocksTotal,
  } = useImportRunner()
  const importing = source !== null
  // The folder adoption and the bibliography show their own progress.
  const importingNotes = importing && source !== 'adopt' && source !== 'bibliography'
  // The result whose failure/warning list is expanded past the first N entries,
  // so the next run's starts collapsed.
  const [expandedResult, setExpandedResult] = useState<ImportRunResult | null>(null)
  const detailsExpanded = expandedResult === importResult

  const { bibInputRef, handleBibliographyImport } = useBibliographyImport()

  // Evernote `.enex` import. Frontend-only: each picked `.enex` file
  // is parsed in the browser (`parseEnex`) and each note it contains becomes a
  // page via the SAME `importMarkdown` IPC as the `.md` path — one note → one
  // page. A parse failure fires its OWN per-file toast; `parseFailures` gates
  // the end-of-run summary so it does not double-toast on top of them.
  const handleEnexImport = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files
      if (!files || files.length === 0) return

      const activeSpaceId = useSpaceStore.getState().currentSpaceId
      if (activeSpaceId == null) {
        notify.error(t('data.importSpaceNotReady'))
        e.target.value = ''
        return
      }

      const parseFailures: FailedFile[] = []
      const outcome = await importAlone('evernote', activeSpaceId, async () => {
        const fileArray = Array.from(files)
        // Flatten every note across every picked file into a single unit list.
        const units: ImportUnit[] = []
        let noteLinks = 0
        for (const file of fileArray) {
          try {
            const notes = parseEnex(await file.text(), file.name)
            noteLinks += countEvernoteNoteLinks(notes)
            units.push(...enexNotesToUnits(notes, file.name))
          } catch (err) {
            logger.error(
              'DataSettingsTab',
              `enex parse failed: ${file.name}`,
              { fileName: file.name },
              err,
            )
            notify.error(t('data.importEnexParseFailed', { name: file.name }))
            parseFailures.push({ name: file.name, reason: formatErrorForDisplay(err) })
          }
        }

        return runImport({
          activeSpaceId,
          units,
          loggerFailLabel: 'enex note failed',
          initialWarnings:
            noteLinks > 0 ? [t('data.importEnexNoteLinks', { count: noteLinks })] : [],
          initialFailures: parseFailures,
        })
      })
      e.target.value = ''
      announceRun(outcome, {
        spaceId: activeSpaceId,
        notes: true,
        parseFailures: parseFailures.length,
        retry: () => pressFileInput(ENEX_INPUT_ID),
      })
    },
    [t],
  )

  // Joplin `.jex` import. Frontend-only: the picked `.jex` tar
  // archive is unpacked in the browser (`parseJex`) and each note becomes a
  // page via the shared `importMarkdown` IPC. Referenced resources ship as
  // `vaultFiles` (the folder-import attachment path). Mirrors `handleEnexImport`
  // including the no-double-toast gating; adds soft `preWarnings` for skipped
  // (e.g. encrypted) items.
  const handleJexImport = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files
      if (!files || files.length === 0) return

      const activeSpaceId = useSpaceStore.getState().currentSpaceId
      if (activeSpaceId == null) {
        notify.error(t('data.importSpaceNotReady'))
        e.target.value = ''
        return
      }

      const parseFailures: FailedFile[] = []
      const outcome = await importAlone('joplin', activeSpaceId, async () => {
        const fileArray = Array.from(files)
        // Soft warnings surfaced in the result panel (e.g. skipped encrypted items).
        const preWarnings: string[] = []
        // Flatten every note across every picked archive into a single unit list.
        const units: ImportUnit[] = []
        for (const file of fileArray) {
          try {
            const buf = await file.arrayBuffer()
            const { notes, skipped } = parseJex(new Uint8Array(buf))
            // An archive that yields no notes is treated as a parse failure so the
            // user gets an explicit "not a valid Joplin export" toast rather than a
            // silent no-op (mirrors the `.enex` malformed-file behaviour).
            if (notes.length === 0) {
              throw new Error('no importable notes found in archive')
            }
            if (skipped > 0) preWarnings.push(t('data.importJexSkipped', { count: skipped }))
            units.push(...jexNotesToUnits(notes))
          } catch (err) {
            logger.error(
              'DataSettingsTab',
              `jex parse failed: ${file.name}`,
              { fileName: file.name },
              err,
            )
            notify.error(t('data.importJexParseFailed', { name: file.name }))
            parseFailures.push({ name: file.name, reason: formatErrorForDisplay(err) })
          }
        }

        return runImport({
          activeSpaceId,
          units,
          loggerFailLabel: 'jex note import failed',
          initialWarnings: preWarnings,
          initialFailures: parseFailures,
        })
      })
      e.target.value = ''
      announceRun(outcome, {
        spaceId: activeSpaceId,
        notes: true,
        parseFailures: parseFailures.length,
        retry: () => pressFileInput(JEX_INPUT_ID),
      })
    },
    [t],
  )

  // Name of the space an import lands in, for the target label under the
  // title: a run's own space, else the active one (without one, the not-ready
  // hint shows instead).
  const targetSpaceId = importing ? runSpaceId : currentSpaceId
  const targetSpaceName = availableSpaces.find((s) => s.id === targetSpaceId)?.name

  // Shared gating props for every import affordance. `import_markdown` requires
  // a live `space_id`, so each button is disabled until a space is active and,
  // when gated, points at the visible + AT-announced not-ready hint.
  const importGated = currentSpaceId == null
  const importDisabled = importing || importGated
  const importGatedDescribedBy = importGated ? importHintId : undefined

  return (
    <Card>
      <CardHeader>
        <CardTitle className="import-panel-title" data-testid="import-panel-title">
          {t('data.importTitle')}
        </CardTitle>
        <CardDescription>{t('data.importDesc')}</CardDescription>
        {/* Without a space the not-ready hint shows instead. */}
        {targetSpaceName !== undefined && (
          <CardDescription data-testid="import-target-space">
            {t('data.importTargetSpace', { name: targetSpaceName })}
          </CardDescription>
        )}
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          <SettingRow label={t('data.importFilesLabel')}>
            <input
              type="file"
              accept={NOTE_EXTENSIONS.join(',')}
              multiple
              id={FILE_INPUT_ID}
              ref={fileInputRef}
              className="hidden"
              onChange={(e) => void handleFileImport(e, 'files')}
              data-testid="import-file-input"
              aria-label={t('data.importButton')}
            />
            <Button
              variant="outline"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              // `import_markdown` now requires a
              // valid `space_id`; gate the button on the SpaceStore
              // having an active space so we never call the IPC with
              // an empty string. On the rare first-boot path before
              // hydration, `currentSpaceId` is null and the button
              // stays disabled. The visible hint below says WHY.
              disabled={importDisabled}
              aria-describedby={importGatedDescribedBy}
            >
              <Upload />
              {source === 'files' ? t('data.importingMessage') : t('data.importButton')}
            </Button>
          </SettingRow>
          {/* #1927 — folder/vault import affordance. Same gating + import as
              the files button. The desktop app opens the system's folder
              dialog, since WebKitGTK ignores `webkitdirectory` (#7201); a
              phone, and a WebDriver spec, which cannot answer a native
              dialog, use the input. `webkitdirectory` is not in the React DOM
              typings, so spread it as a lowercased attribute. */}
          <SettingRow label={t('data.importFolderLabel')}>
            <input
              type="file"
              {...{ webkitdirectory: '', directory: '' }}
              id={FOLDER_INPUT_ID}
              ref={folderInputRef}
              className="hidden"
              onChange={(e) => void handleFileImport(e, 'folder')}
              data-testid="import-folder-input"
              aria-label={t('data.importFolderButton')}
            />
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                isMobilePlatform()
                  ? folderInputRef.current?.click()
                  : void importDiskFolder('folder')
              }
              disabled={importDisabled}
              aria-describedby={importGatedDescribedBy}
              data-testid="import-folder-button"
            >
              <FolderUp />
              {source === 'folder' ? t('data.importingMessage') : t('data.importFolderButton')}
            </Button>
          </SettingRow>
          {/* #2510 — dedicated "Import Obsidian vault" affordance. A vault is
              a folder pick, so it is wired exactly as the generic folder
              button; the explicit Obsidian label/icon makes the
              (already-working) Obsidian support discoverable. */}
          <SettingRow label={t('data.importObsidianLabel')}>
            <input
              type="file"
              {...{ webkitdirectory: '', directory: '' }}
              id={OBSIDIAN_INPUT_ID}
              ref={obsidianVaultInputRef}
              className="hidden"
              onChange={(e) => void handleFileImport(e, 'obsidian')}
              data-testid="import-obsidian-input"
              aria-label={t('data.importObsidianButton')}
            />
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                isMobilePlatform()
                  ? obsidianVaultInputRef.current?.click()
                  : void importDiskFolder('obsidian')
              }
              disabled={importDisabled}
              aria-describedby={importGatedDescribedBy}
              data-testid="import-obsidian-button"
            >
              <Vault />
              {source === 'obsidian' ? t('data.importingMessage') : t('data.importObsidianButton')}
            </Button>
          </SettingRow>
          {/* #1282 — Evernote `.enex` import affordance. Same gating + flow
              as the files button; each note in the picked file(s) becomes a
              page via the shared `importMarkdown` IPC. */}
          <SettingRow label={t('data.importEnexLabel')}>
            <input
              type="file"
              accept=".enex"
              multiple
              id={ENEX_INPUT_ID}
              ref={enexInputRef}
              className="hidden"
              onChange={(e) => void handleEnexImport(e)}
              data-testid="import-enex-input"
              aria-label={t('data.importEnexButton')}
            />
            <Button
              variant="outline"
              size="sm"
              className={FORMAT_BUTTON}
              onClick={() => enexInputRef.current?.click()}
              disabled={importDisabled}
              aria-describedby={importGatedDescribedBy}
              data-testid="import-enex-button"
            >
              <FileUp />
              {source === 'evernote' ? t('data.importingMessage') : t('data.importEnexButton')}
            </Button>
          </SettingRow>
          {/* #2513 (part 2) — Joplin `.jex` import affordance. Same gating +
              flow as the Evernote button; each note in the picked archive
              becomes a page via the shared `importMarkdown` IPC. */}
          <SettingRow label={t('data.importJexLabel')}>
            <input
              type="file"
              accept=".jex"
              multiple
              id={JEX_INPUT_ID}
              ref={jexInputRef}
              className="hidden"
              onChange={(e) => void handleJexImport(e)}
              data-testid="import-jex-input"
              aria-label={t('data.importJexButton')}
            />
            <Button
              variant="outline"
              size="sm"
              className={FORMAT_BUTTON}
              onClick={() => jexInputRef.current?.click()}
              disabled={importDisabled}
              aria-describedby={importGatedDescribedBy}
              data-testid="import-jex-button"
            >
              <FileUp />
              {source === 'joplin' ? t('data.importingMessage') : t('data.importJexButton')}
            </Button>
          </SettingRow>
          {/* #1454 — bibliography import affordance. Same gating + flow as
              the other import buttons; a single `.bib`/`.json` pick maps to
              one `import_bibliography` IPC (one page per entry). */}
          <SettingRow label={t('data.importBibliographyLabel')}>
            <input
              type="file"
              accept=".bib,.json"
              ref={bibInputRef}
              className="hidden"
              onChange={(e) => void handleBibliographyImport(e)}
              data-testid="import-bib-input"
              aria-label={t('data.importBibliographyButton')}
            />
            <Button
              variant="outline"
              size="sm"
              className={FORMAT_BUTTON}
              onClick={() => bibInputRef.current?.click()}
              disabled={importDisabled}
              aria-describedby={importGatedDescribedBy}
              data-testid="import-bib-button"
            >
              <Library />
              {source === 'bibliography'
                ? t('data.importingMessage')
                : t('data.importBibliographyButton')}
            </Button>
          </SettingRow>
        </div>
        {/* #1927 — Cancel is only shown while a run is in flight. It
            sets the abort flag the file loop checks between files. */}
        {importingNotes && (
          <Button
            variant="outline"
            size="sm"
            className="mt-4"
            loading={cancelling}
            onClick={cancelImport}
            data-testid="import-cancel-button"
          >
            {cancelling ? t('data.importStopping') : t('data.importCancelButton')}
          </Button>
        )}
        {currentSpaceId == null && (
          // Visible inline hint on the
          // pre-bootstrap disabled state. `role="status"` +
          // `aria-live="polite"` so screen readers announce the
          // reason once the SpaceStore hydration kicks the user
          // into this branch; `aria-describedby` on the disabled
          // Button above also points here.
          <output
            id={importHintId}
            aria-live="polite"
            className="mt-2 block text-xs text-muted-foreground"
            data-testid="import-space-not-ready-hint"
          >
            {t('data.importSpaceNotReady')}
          </output>
        )}
        {importingNotes && currentFileIndex !== null && (
          <>
            <p
              className="text-xs text-muted-foreground mt-2"
              data-testid="import-progress"
              aria-live="polite"
            >
              {t('data.importingProgress', {
                index: currentFileIndex,
                total: totalFiles,
                name: currentFileName,
              })}
            </p>
            {/* secondary line showing cumulative blocks and
                bytes processed so far. Hidden on the very first file
                (before any IPC has returned) to avoid showing
                "0 blocks · 0 B" — once at least one file completes,
                this gives a visible forward motion even if the next
                file is large and slow. */}
            {(blocksProcessed > 0 || bytesProcessed > 0) && (
              <p
                className="text-xs text-muted-foreground mt-1"
                data-testid="import-progress-detail"
              >
                {t('data.importingProgressDetail', {
                  blocks: blocksProcessed,
                  bytes: formatBytes(bytesProcessed),
                })}
              </p>
            )}
            {/* paired progress bar so users get a visual signal
                alongside the textual "Importing N of M" message. No
                design-system Progress primitive yet — use the native
                <progress> element. */}
            <progress
              className="w-full h-1 mt-2"
              data-testid="import-progress-bar"
              aria-label={t('data.importFileProgressLabel')}
              // The files done, so the bar is full only at the end.
              value={currentFileIndex - 1}
              max={totalFiles}
            />
            {/* #128 () — intra-file per-block
                progress streamed over a Channel. Shown only once the
                backend reports a block count (>0) for the current file,
                so a small / headings-only file doesn't flash an empty
                bar. Gives forward motion within a single large file. */}
            {currentFileBlocksTotal > 0 && (
              <>
                <p
                  className="text-xs text-muted-foreground mt-1"
                  data-testid="import-block-progress"
                  aria-live="polite"
                >
                  {t('data.importingBlocks', {
                    done: currentFileBlocksDone,
                    total: currentFileBlocksTotal,
                  })}
                </p>
                <progress
                  className="w-full h-1 mt-1"
                  data-testid="import-block-progress-bar"
                  aria-label={t('data.importBlockProgressLabel')}
                  value={currentFileBlocksDone}
                  max={currentFileBlocksTotal}
                />
              </>
            )}
          </>
        )}
        {!importing &&
          importResult &&
          (() => {
            // Derive presentation flags. Cancellation takes precedence over
            // `allFailed`: a user-stopped run may also contain a hard failure,
            // but its durable outcome must still explain that the run stopped.
            const {
              failures,
              warnings,
              blocksCreated,
              propertiesSet,
              pagesUpdated,
              pagesUnchanged,
              importedCount,
              cancelled,
              stopped,
              pageTitle,
              nothing,
              view,
            } = importResult
            const detailCount = failures.length + warnings.length
            // So few are read at once, without a press.
            const OPEN_DETAILS = 3
            // Cap the at-rest list; the toggle reveals the rest.
            const PREVIEW = 5
            const shownFailures = detailsExpanded ? failures : failures.slice(0, PREVIEW)
            const shownWarnings = detailsExpanded ? warnings : warnings.slice(0, PREVIEW)
            const truncated = failures.length > PREVIEW || warnings.length > PREVIEW
            return (
              <div
                className="import-result mt-3 text-xs space-y-1"
                data-testid="import-result"
                // Announce the outcome once the progress region clears,
                // mirroring the not-ready hint pattern above.
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- <output> takes phrasing content only, and this wraps a <p> and a <details> list
                role="status"
                aria-live="polite"
                aria-atomic="true"
              >
                {stopped !== null ? (
                  <p className="text-destructive" data-testid="import-result-error">
                    {stopped}
                  </p>
                ) : cancelled ? (
                  <p
                    className="text-status-pending-foreground"
                    data-testid="import-result-cancelled"
                  >
                    {t('data.importCancelled', { count: importedCount })}
                  </p>
                ) : nothing ? (
                  <p className="text-destructive" data-testid="import-result-error">
                    {failures.length > 0
                      ? t('data.importAllFailed', { count: failures.length })
                      : t('data.importNoContent')}
                  </p>
                ) : (
                  <p className="text-status-done-foreground">
                    {pageTitle === null
                      ? `${t('data.importResultPages', { count: importedCount })}, ${t('data.importResultBlocks', { count: blocksCreated })}`
                      : t('data.importResultSummary', { title: pageTitle, count: blocksCreated })}
                    {propertiesSet > 0 &&
                      `, ${t('data.importResultProperties', { count: propertiesSet })}`}
                    {pagesUpdated > 0 &&
                      `, ${t('data.importResultUpdated', { count: pagesUpdated })}`}
                    {pagesUnchanged > 0 &&
                      `, ${t('data.importResultUpToDate', { count: pagesUnchanged })}`}
                  </p>
                )}
                {view !== null && runSpaceId !== null && (
                  <Button
                    variant="link"
                    size="xs"
                    className="px-0"
                    data-testid="import-view-button"
                    onClick={() => void viewImported(view, runSpaceId)}
                  >
                    {t('data.importViewAction')}
                  </Button>
                )}
                {detailCount > 0 && (
                  <details data-testid="import-result-details" open={detailCount <= OPEN_DETAILS}>
                    <summary className="cursor-pointer text-status-pending-foreground">
                      {failures.length > 0 && (
                        <span className="text-destructive" data-testid="import-failures-heading">
                          {t('data.importFailuresHeading', { count: failures.length })}
                        </span>
                      )}
                      {failures.length > 0 && warnings.length > 0 && ' · '}
                      {warnings.length > 0 && (
                        <span data-testid="import-warnings-heading">
                          {t('data.importWarningsHeading', { count: warnings.length })}
                        </span>
                      )}
                    </summary>
                    <ScrollArea className="mt-1 max-h-40" viewportClassName="[&>div]:!block">
                      <ul className="space-y-0.5" data-testid="import-result-detail-list">
                        {shownFailures.map(({ name, reason }, i) => (
                          <li
                            // A vault import can surface the same basename
                            // from different folders, so index-qualify.
                            // oxlint-disable-next-line react/no-array-index-key -- failure basenames can duplicate across folders; the list is render-only (no reorder/insert), so the positional index is a stable, unique key
                            key={`fail-${i}-${name}`}
                            className="text-destructive"
                            data-testid="import-failure-item"
                          >
                            {/* #1935 — show WHY the file failed when a reason
                              was extracted; fall back to the reason-less
                              label otherwise. */}
                            {reason
                              ? t('data.importFailedFileDetail', { name, reason })
                              : t('data.importFailedFile', { name })}
                          </li>
                        ))}
                        {shownWarnings.map((warning, i) => (
                          <li
                            // Warnings are free-form strings and may repeat, so
                            // index-qualify the key to keep it stable+unique.
                            // oxlint-disable-next-line react/no-array-index-key -- warning strings are free-form and may duplicate; the list is render-only (no reorder/insert), so the positional index is a stable, unique key
                            key={`warn-${i}-${warning}`}
                            className="text-status-pending-foreground"
                            data-testid="import-warning-item"
                          >
                            {warning}
                          </li>
                        ))}
                      </ul>
                    </ScrollArea>
                    {truncated && (
                      <button
                        type="button"
                        className="mt-1 underline text-muted-foreground focus-ring-visible"
                        data-testid="import-details-toggle"
                        onClick={() => setExpandedResult(detailsExpanded ? null : importResult)}
                      >
                        {detailsExpanded ? t('data.importShowLess') : t('data.importShowAll')}
                      </button>
                    )}
                  </details>
                )}
              </div>
            )
          })()}
        {/* #1454 — bibliography import outcome (summary + warnings). */}
        {bibResult && <BibliographyResultPanel result={bibResult} />}
      </CardContent>
    </Card>
  )
}
