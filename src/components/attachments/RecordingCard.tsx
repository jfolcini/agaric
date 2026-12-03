import type React from 'react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AttachmentAudio, useRecordingPlayer } from '@/components/attachments/AttachmentAudio'
import {
  DOCUMENT_TEXT,
  type FileRef,
  RecordingSectionHeader,
  useAttachmentText,
} from '@/components/attachments/recording-section'
import { TranscriptAttachment } from '@/components/attachments/TranscriptAttachment'
import { renderRichContent } from '@/components/RichContentRenderer'
import { useEnteredViewport } from '@/hooks/useEnteredViewport'
import { MARKDOWN_PREVIEW_CHAR_CAP } from '@/lib/attachment-utils'

/** A swipe on the block row deletes it; scrubbing or scrolling a recording must not count as one. */
function stopTouchPropagation(e: React.TouchEvent): void {
  e.stopPropagation()
}

/**
 * A recording as one card (#5364): its player, then its summary open, then its
 * transcript closed, each section under a divider. A section whose file cannot
 * be read shows `fallback` for that file, so it stays downloadable.
 */
export function RecordingCard<A extends FileRef>({
  audio,
  summary,
  transcript,
  fallback,
}: {
  audio: A
  summary?: A | undefined
  transcript?: A | undefined
  fallback: (att: A) => React.ReactNode
}): React.ReactElement {
  const player = useRecordingPlayer()
  return (
    <div
      className="w-full min-w-0 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card text-left"
      data-testid="recording-card"
      onTouchStart={stopTouchPropagation}
      onTouchMove={stopTouchPropagation}
      onTouchEnd={stopTouchPropagation}
    >
      <AttachmentAudio
        att={audio}
        player={player}
        fallback={<div className="px-3 py-2">{fallback(audio)}</div>}
      />
      {summary && (
        <RecordingSummary
          key={summary.id}
          att={summary}
          fallback={<div className="px-3 py-2">{fallback(summary)}</div>}
        />
      )}
      {transcript && (
        <TranscriptAttachment
          key={transcript.id}
          att={transcript}
          player={player}
          fallback={<div className="px-3 py-2">{fallback(transcript)}</div>}
        />
      )}
    </div>
  )
}

/**
 * A recording's `.summary.md`, open by default: the meeting's headline, read
 * once the card nears the viewport. Its same-page links (`#action-items`)
 * jump to its own headings (`data-anchor-scope`).
 */
function RecordingSummary({
  att,
  fallback,
}: {
  att: FileRef
  fallback: React.ReactNode
}): React.ReactNode {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(true)
  const [inView, viewGateRef] = useEnteredViewport<HTMLDivElement>()
  const { text, error } = useAttachmentText(att.id, inView && expanded)
  const truncated = text !== null && text.length > MARKDOWN_PREVIEW_CHAR_CAP
  const rendered = useMemo(
    () =>
      text === null
        ? null
        : renderRichContent(text.slice(0, MARKDOWN_PREVIEW_CHAR_CAP), {
            interactive: false,
            paragraphs: true,
          }),
    [text],
  )

  if (error) return fallback

  return (
    <div ref={viewGateRef} data-testid="recording-summary">
      <RecordingSectionHeader
        att={att}
        label={t('attachment.summary')}
        expanded={expanded}
        loading={expanded && text === null}
        onToggle={() => setExpanded((open) => !open)}
      />
      {expanded && rendered !== null && (
        <div className={DOCUMENT_TEXT} data-anchor-scope data-testid="recording-summary-body">
          {rendered}
          {truncated && (
            <p className="text-xs text-muted-foreground italic">
              {t('attachment.previewTruncated')}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
