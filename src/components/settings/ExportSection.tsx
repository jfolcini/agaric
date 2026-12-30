/**
 * ExportSection — the Export card of the Data settings tab, extracted from
 * `DataTab.tsx`. Two independent actions: the single active-space "Export this space"
 * (`exportGraphAsZip`) and the whole-vault "Export All Spaces"
 * (`exportAllSpacesAsZip`), each with its own loading flag so they
 * run/report independently.
 */

import type { TFunction } from 'i18next'
import { Download } from 'lucide-react'
import type React from 'react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { SettingRow } from '@/components/ui/setting-row'
import { isAppError } from '@/lib/app-error'
import { saveBlob } from '@/lib/attachment-utils'
import { exportAllSpacesAsZip, exportGraphAsZip } from '@/lib/export-graph'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { isAndroid, isMac } from '@/lib/platform'
import { sanitizeSpaceNameForFilename } from '@/lib/vault-import'
import { useSpaceStore } from '@/stores/space'

function exportFailureKey(err: unknown): string {
  return isAppError(err) && err.kind === 'storage_full' ? 'data.exportNoSpace' : 'data.exportFailed'
}

/** Names the saved file, and its folder where the backend chose it. */
function sayExported(fileName: string, t: TFunction): void {
  // Android's save has already said where the file went.
  if (isAndroid()) return
  notify.success(t(isMac() ? 'data.savedToDownloads' : 'data.exportSuccess', { fileName }))
}

export function ExportSection(): React.ReactElement {
  const { t } = useTranslation()
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const availableSpaces = useSpaceStore((s) => s.availableSpaces)
  const [exporting, setExporting] = useState(false)
  // Separate loading flag for the whole-vault "Export all spaces"
  // action so it can run/report independently of the single active-space
  // "Export this space" button above (each disables only itself, mirroring how
  // the two actions are otherwise fully independent).
  const [exportingAllSpaces, setExportingAllSpaces] = useState(false)

  const handleExportAll = useCallback(async () => {
    setExporting(true)
    try {
      const { blob, skippedPages, skippedAttachments } = await exportGraphAsZip(currentSpaceId)
      const date = new Date().toISOString().slice(0, 10)
      // Include the active space name so a ZIP downloaded weeks
      // ago can still be matched to the space it came from. Skip the
      // `<spaceName>-` segment when no space is active or the sanitized
      // name is empty (e.g. an all-emoji name) to avoid double-dashes.
      const activeSpace = availableSpaces.find((s) => s.id === currentSpaceId)
      const sanitizedSpaceName = sanitizeSpaceNameForFilename(activeSpace?.name ?? '')
      const spacePart = sanitizedSpaceName.length > 0 ? `${sanitizedSpaceName}-` : ''
      const savedAs = await saveBlob(blob, `agaric-export-${spacePart}${date}.zip`)
      // `exportGraphAsZip` no longer silently swallows per-page /
      // per-attachment failures behind an unconditional success: surface a
      // warning (with a details ledger already written into the ZIP as
      // `.agaric/export-report.txt`) whenever anything was dropped, and keep the
      // plain success toast for the happy (0-skipped) path unchanged.
      if (skippedPages > 0 || skippedAttachments > 0) {
        const details = [
          skippedPages > 0 ? t('data.exportSkippedPages', { count: skippedPages }) : null,
          skippedAttachments > 0
            ? t('data.exportSkippedAttachments', { count: skippedAttachments })
            : null,
        ]
          .filter((d) => d !== null)
          .join('; ')
        notify.warning(t('data.exportPartial', { detail: details }))
      } else sayExported(savedAs, t)
    } catch (err) {
      logger.error('DataSettingsTab', 'export failed', undefined, err)
      notify.error(t(exportFailureKey(err)))
    }
    setExporting(false)
  }, [t, currentSpaceId, availableSpaces])

  // Whole-vault export: every space's pages, one top-level ZIP
  // folder per space (`exportAllSpacesAsZip` handles the folder-naming +
  // collision disambiguation). Mirrors `handleExportAll`'s loading/toast
  // shape so the two actions read as siblings, not divergent patterns.
  const handleExportAllSpaces = useCallback(async () => {
    setExportingAllSpaces(true)
    try {
      const { blob, spaceCount, skippedPages, skippedAttachments } = await exportAllSpacesAsZip()
      // A vault with zero spaces has nothing to export — surface that
      // explicitly rather than silently downloading an empty ZIP with no
      // signal. NOTE: this must NOT `return` early — an early
      // return here would skip the `setExportingAllSpaces(false)` below
      // (it's not in a `finally`), permanently stranding the button
      // loading after every zero-space export.
      if (spaceCount === 0) {
        notify.warning(t('data.exportAllSpacesNoSpaces'))
      } else {
        const date = new Date().toISOString().slice(0, 10)
        const savedAs = await saveBlob(blob, `agaric-export-all-spaces-${date}.zip`)
        if (skippedPages > 0 || skippedAttachments > 0) {
          const details = [
            skippedPages > 0 ? t('data.exportSkippedPages', { count: skippedPages }) : null,
            skippedAttachments > 0
              ? t('data.exportSkippedAttachments', { count: skippedAttachments })
              : null,
          ]
            .filter((d) => d !== null)
            .join('; ')
          notify.warning(t('data.exportPartial', { detail: details }))
        } else sayExported(savedAs, t)
      }
    } catch (err) {
      logger.error('DataSettingsTab', 'export all spaces failed', undefined, err)
      notify.error(t(exportFailureKey(err)))
    }
    setExportingAllSpaces(false)
  }, [t])

  return (
    <Card>
      <CardHeader>
        <CardTitle className="export-panel-title" data-testid="export-panel-title">
          {t('data.exportTitle')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <SettingRow label={t('data.exportCurrentSpaceLabel')} description={t('data.exportDesc')}>
          <Button
            variant="outline"
            size="sm"
            loading={exporting}
            onClick={() => void handleExportAll()}
          >
            <Download />
            {t('data.exportButton')}
          </Button>
        </SettingRow>
        <SettingRow
          label={t('data.exportAllSpacesLabel')}
          description={t('data.exportAllSpacesDesc')}
        >
          <Button
            variant="outline"
            size="sm"
            loading={exportingAllSpaces}
            onClick={() => void handleExportAllSpaces()}
            data-testid="export-all-spaces-button"
          >
            <Download />
            {t('data.exportAllSpacesButton')}
          </Button>
        </SettingRow>
      </CardContent>
    </Card>
  )
}
