/**
 * What a recording card's summary and transcript sections share: the header
 * that folds a section and downloads its file, and the read of the file's
 * text.
 */

import { Download } from 'lucide-react'
import type React from 'react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { ChevronToggle } from '@/components/ui/chevron-toggle'
import { IconButton } from '@/components/ui/icon-button'
import { triggerDownload } from '@/lib/attachment-utils'
import type { AttachmentRow } from '@/lib/bindings'
import { t as translate } from '@/lib/i18n'
import { readAttachment } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'

export type FileRef = Pick<AttachmentRow, 'id' | 'filename' | 'mime_type'>

/**
 * A section's text read as a document: a comfortable measure, paragraphs
 * apart, and headings scaled to the card rather than the page.
 */
export const DOCUMENT_TEXT = [
  'max-w-[70ch] space-y-2 px-3 pb-3 text-sm leading-relaxed break-words',
  '[&_h1]:text-base [&_h1]:font-semibold [&_h2]:text-sm [&_h2]:font-semibold',
  '[&_:is(h3,h4,h5,h6)]:text-sm [&_:is(h3,h4,h5,h6)]:font-medium',
  '[&>:is(h1,h2,h3,h4,h5,h6):not(:first-child)]:pt-2',
].join(' ')

/** Saves the attachment to Downloads; a failure is logged and toasted. */
export async function downloadAttachment(att: FileRef, source: string): Promise<void> {
  try {
    await triggerDownload(await readAttachment(att.id), att.mime_type, att.filename)
  } catch (err) {
    logger.warn(source, 'download attachment failed', { id: att.id }, err)
    notify.error(translate('attachments.loadFailed'))
  }
}

/**
 * The attachment's bytes as UTF-8 text, read once `enabled` first turns true.
 * `error` is set when the read failed.
 */
export function useAttachmentText(
  id: string,
  enabled: boolean,
): { text: string | null; error: boolean } {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState(false)
  const wanted = enabled || text !== null
  useEffect(() => {
    if (!wanted || text !== null) return
    let cancelled = false
    readAttachment(id)
      .then((bytes) => {
        if (!cancelled) setText(new TextDecoder('utf-8').decode(bytes))
      })
      .catch((err) => {
        if (cancelled) return
        logger.warn('RecordingCard', 'read attachment text failed', { id }, err)
        setError(true)
      })
    return () => {
      cancelled = true
    }
  }, [id, wanted, text])
  return { text, error }
}

/** A section's header: its fold toggle, then its file's download, revealed on hover. */
export function RecordingSectionHeader({
  att,
  label,
  expanded,
  loading,
  onToggle,
}: {
  att: FileRef
  label: string
  expanded: boolean
  loading: boolean
  onToggle: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className="group flex items-center gap-1 px-1.5 py-1">
      <Button
        variant="ghost"
        size="xs"
        className="px-1.5 text-muted-foreground"
        aria-expanded={expanded}
        onClick={(e) => {
          e.stopPropagation()
          onToggle()
        }}
      >
        <ChevronToggle isExpanded={expanded} loading={loading} />
        {label}
      </Button>
      <IconButton
        variant="ghost"
        size="icon-sm"
        className="ms-auto hover-reveal text-muted-foreground"
        tooltip={t('attachment.downloadFile', { filename: att.filename })}
        ariaLabel={t('attachment.downloadFile', { filename: att.filename })}
        onClick={(e) => {
          e.stopPropagation()
          void downloadAttachment(att, 'RecordingCard')
        }}
      >
        <Download />
      </IconButton>
    </div>
  )
}
