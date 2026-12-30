/**
 * *Open a folder of notes* in the mirror's card: the row that picks
 * and imports a folder, and the preview shown before it is adopted in place
 * as its space's mirror folder, saying what adopting does to its files, the
 * lines of each file Agaric writes in its own form once their block is
 * changed, and the files it leaves alone.
 */

import { FolderInput } from 'lucide-react'
import type React from 'react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { PageSourceChanges } from '@/components/pages/PageSourceChanges'
import { adoptFolder } from '@/components/settings/adopt-folder'
import {
  type AdoptionQuestion,
  cancelImport,
  useImportRunner,
} from '@/components/settings/useImportRunner'
import { Button } from '@/components/ui/button'
import { InfoPopover } from '@/components/ui/info-popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { SectionHeading } from '@/components/ui/section-heading'
import { SettingRow } from '@/components/ui/setting-row'
import type { AdoptChange } from '@/lib/bindings'
import { diffLines } from '@/lib/line-diff'

function FileChanges({ change }: { change: AdoptChange }): React.ReactElement {
  const diff = useMemo(() => diffLines(change.before, change.after), [change])
  return (
    <li>
      <p className="font-mono text-sm break-all">{change.path}</p>
      <PageSourceChanges diff={diff} />
    </li>
  )
}

export function AdoptFolderDialog({
  question,
}: {
  question: AdoptionQuestion | null
}): React.ReactElement {
  const { t } = useTranslation()
  const changes = question?.preview.changes ?? []
  const leftAlone = question?.preview.left_alone ?? []
  return (
    <ConfirmDialog
      open={question !== null}
      // *Not now* or Escape declines, unless a confirm answered first.
      onOpenChange={(open) => {
        if (!open) question?.answer(false)
      }}
      titleKey="data.mirrorAdoptTitle"
      descriptionKey="data.mirrorAdoptDescription"
      confirmKey="data.mirrorAdoptConfirm"
      cancelKey="data.mirrorAdoptDecline"
      values={{ name: question?.name ?? '' }}
      focusContent
      onConfirm={() => question?.answer(true)}
      contentTestId="mirror-adopt-dialog"
      actionTestId="mirror-adopt-confirm"
      cancelTestId="mirror-adopt-decline"
    >
      <ScrollArea className="max-h-[50vh]">
        <div className="space-y-3 text-sm">
          <p>
            {t('data.mirrorAdoptPages')}{' '}
            <InfoPopover
              variant="icon"
              ariaLabel={t('data.mirrorAdoptPagesInfoLabel')}
              content={t('data.mirrorAdoptPagesInfo')}
            />
          </p>
          {changes.length === 0 ? (
            <p>{t('data.mirrorAdoptNoChanges')}</p>
          ) : (
            <>
              <SectionHeading level={3} size="sub">
                {t('data.mirrorAdoptChangesHeading', { count: changes.length })}
              </SectionHeading>
              <ul className="space-y-3" data-testid="mirror-adopt-changes">
                {changes.map((change) => (
                  <FileChanges key={change.path} change={change} />
                ))}
              </ul>
            </>
          )}
          {leftAlone.length > 0 && (
            <>
              <SectionHeading level={3} size="sub">
                {t('data.mirrorAdoptLeftAloneHeading', { count: leftAlone.length })}
              </SectionHeading>
              <ul
                className="list-disc pl-5 font-mono break-all"
                data-testid="mirror-adopt-left-alone"
              >
                {leftAlone.map((path) => (
                  <li key={path}>{path}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      </ScrollArea>
    </ConfirmDialog>
  )
}

/**
 * *Open a folder of notes*: one folder picked, imported and, once
 * the preview is confirmed, kept in place as its space's mirror folder.
 */
export function AdoptFolderRow({ disabled }: { disabled: boolean }): React.ReactElement {
  const { t } = useTranslation()
  const { source, cancelling, currentFileIndex, totalFiles } = useImportRunner()
  const adopting = source === 'adopt'
  return (
    <SettingRow
      label={t('data.mirrorAdoptLabel')}
      description={t('data.mirrorAdoptDesc')}
      info={t('data.mirrorAdoptInfo')}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          loading={adopting}
          disabled={disabled || source !== null}
          onClick={() => {
            void adoptFolder()
          }}
        >
          <FolderInput />
          {t('data.mirrorAdoptButton')}
        </Button>
        {adopting && currentFileIndex !== null && (
          <>
            <output className="text-sm text-muted-foreground">
              {t('data.mirrorAdoptImporting', { current: currentFileIndex, total: totalFiles })}
            </output>
            <Button variant="ghost" size="sm" loading={cancelling} onClick={cancelImport}>
              {cancelling ? t('data.importStopping') : t('data.mirrorAdoptCancel')}
            </Button>
          </>
        )}
      </div>
    </SettingRow>
  )
}
