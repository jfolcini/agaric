import { useVirtualizer } from '@tanstack/react-virtual'
import type React from 'react'
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useTranslation } from 'react-i18next'

import type { RecordingPlayer } from '@/components/attachments/AttachmentAudio'
import {
  DOCUMENT_TEXT,
  type FileRef,
  RecordingSectionHeader,
  useAttachmentText,
} from '@/components/attachments/recording-section'
import {
  currentSegmentIndex,
  formatClock,
  parseTranscript,
  splitSpeaker,
  type TranscriptSegment,
} from '@/components/attachments/transcript'
import { renderRichContent } from '@/components/RichContentRenderer'
import { Button } from '@/components/ui/button'
import { scrollParentY } from '@/lib/scroll-parent'
import { cn } from '@/lib/utils'
import { useInPageFindStore } from '@/stores/useInPageFindStore'

const unsubscribeNothing = () => {}
const ESTIMATED_ROW_HEIGHT = 32
const OVERSCAN = 20

/** A segment as a row draws it: its speaker named only where the speaker changes. */
interface TranscriptLine extends TranscriptSegment {
  /** The speaker to name above this row; null when it continues the row above. */
  speaker: string | null
  /** The segment's text after its speaker. */
  text: string
}

function toLines(segments: TranscriptSegment[]): TranscriptLine[] {
  let previous: string | null = null
  return segments.map((segment) => {
    const { speaker, text } = splitSpeaker(segment.markdown)
    const changed = speaker !== null && speaker !== previous
    if (speaker !== null) previous = speaker
    return { ...segment, speaker: changed ? speaker : null, text }
  })
}

/**
 * Memoized so a `timeupdate` that moves the playhead to the next segment
 * re-renders only the two rows whose `current` changed: a two-hour transcript
 * has well over a thousand. A speaker sits above its first row, and the
 * timestamp in a column of its own beside the text.
 */
const TranscriptRow = memo(
  ({
    line,
    current,
    onSeek,
    index,
    offset,
    measureRef,
  }: {
    line: TranscriptLine
    current: boolean
    onSeek: (seconds: number) => void
    index: number
    /** Where a windowed row sits in the list; a row in flow has none. */
    offset?: number
    measureRef?: (el: Element | null) => void
  }): React.ReactElement => {
    const { t } = useTranslation()
    const { start, speaker, text } = line
    const clock = start === null ? null : formatClock(start)
    return (
      <li
        ref={measureRef}
        data-index={index}
        data-testid="transcript-segment"
        aria-current={current ? 'true' : undefined}
        className={cn(
          // Padding, not margin: the windowed list measures each row's box.
          'grid grid-cols-[4rem_minmax(0,1fr)] items-baseline gap-x-1 border-s-2 py-0.5 pe-3',
          speaker !== null && index > 0 && 'pt-3',
          offset !== undefined && 'absolute top-0 left-0 w-full',
          current
            ? 'rounded-e-md border-primary bg-accent text-accent-foreground'
            : 'border-transparent',
        )}
        style={offset === undefined ? undefined : { transform: `translateY(${offset}px)` }}
      >
        {speaker !== null && (
          <p className="col-start-2 text-xs font-semibold" data-testid="transcript-speaker">
            {speaker}
          </p>
        )}
        {start !== null && (
          <Button
            variant="ghost"
            size="xs"
            className="justify-self-end px-1.5 font-normal text-muted-foreground tabular-nums coarse:text-xs"
            aria-label={t('attachment.seekTo', { time: clock })}
            onClick={(e) => {
              e.stopPropagation()
              onSeek(start)
            }}
          >
            {clock}
          </Button>
        )}
        <div className="col-start-2 max-w-[70ch] text-sm leading-relaxed break-words">
          {renderRichContent(text, { interactive: false })}
        </div>
      </li>
    )
  },
)

/**
 * A recording's `.transcript.md` (#5410), collapsed until opened. Each
 * timestamped paragraph (format: `transcript.ts`) gets a button that seeks the
 * block's player, and the segment under the playhead is marked current while
 * the transcript is open. A transcript with no timestamps renders as a
 * Markdown document. The bytes are read on first opening; a failed read shows
 * `fallback`.
 */
export function TranscriptAttachment({
  att,
  player,
  fallback,
}: {
  att: FileRef
  player: RecordingPlayer
  fallback: React.ReactNode
}): React.ReactNode {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const { text, error } = useAttachmentText(att.id, expanded)

  const lines = useMemo(() => {
    const segments = text === null ? null : parseTranscript(text)
    return segments === null ? null : toLines(segments)
  }, [text])
  const timed = useMemo(() => {
    const rows: number[] = []
    const starts: number[] = []
    lines?.forEach(({ start }, row) => {
      if (start === null) return
      rows.push(row)
      starts.push(start)
    })
    return { rows, starts }
  }, [lines])

  const { audio, seek } = player
  const subscribe = useCallback(
    (onTimeChange: () => void) => {
      if (!expanded || !audio) return unsubscribeNothing
      audio.addEventListener('timeupdate', onTimeChange)
      return () => audio.removeEventListener('timeupdate', onTimeChange)
    },
    [audio, expanded],
  )
  const currentRow = useSyncExternalStore(subscribe, () =>
    expanded && audio
      ? (timed.rows[currentSegmentIndex(timed.starts, audio.currentTime)] ?? -1)
      : -1,
  )

  if (error) return fallback

  return (
    <div data-testid="transcript-attachment">
      <RecordingSectionHeader
        att={att}
        label={t('attachment.transcript')}
        expanded={expanded}
        loading={expanded && text === null}
        onToggle={() => setExpanded((open) => !open)}
      />
      {expanded && text !== null && (
        <div data-testid="transcript-attachment-body">
          {lines === null ? (
            <div className={DOCUMENT_TEXT}>
              {renderRichContent(text, { interactive: false, paragraphs: true })}
            </div>
          ) : (
            <div className="ps-1 pb-2">
              <TranscriptRows lines={lines} currentRow={currentRow} onSeek={seek} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * A transcript's rows, windowed against the page's own scroller: a two-hour
 * meeting has about 1,500, and mounting them all at once lays out for about a
 * second on a mid-range device (`perf: opening a two-hour transcript`). Every
 * row mounts while find-in-page is open, because find walks the rendered DOM,
 * and when no ancestor scrolls, since then nothing can tell which rows show.
 */
function TranscriptRows({
  lines,
  currentRow,
  onSeek,
}: {
  lines: TranscriptLine[]
  currentRow: number
  onSeek: (seconds: number) => void
}): React.ReactElement {
  const findOpen = useInPageFindStore((s) => s.open)
  const listRef = useRef<HTMLOListElement>(null)
  // `undefined` until the list has looked for its scroller, so the first
  // render mounts no rows rather than all of them.
  const [scroller, setScroller] = useState<HTMLElement | null | undefined>(undefined)
  const [margin, setMargin] = useState(0)
  useLayoutEffect(() => {
    const list = listRef.current
    if (list === null) return
    const parent = scrollParentY(list)
    setScroller(parent)
    if (parent === null) return
    const measure = () =>
      setMargin(
        Math.round(
          list.getBoundingClientRect().top - parent.getBoundingClientRect().top + parent.scrollTop,
        ),
      )
    measure()
    // Anything above the list that changes height moves where its rows start.
    const observer = new ResizeObserver(measure)
    observer.observe(parent.firstElementChild ?? parent)
    return () => observer.disconnect()
  }, [])

  const windowed = scroller !== null && !findOpen
  // oxlint-disable-next-line react/incompatible-library -- as in VirtualizedBlockList (#4409): only numbers and the constructor-bound `measureElement` reach the memoised rows.
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scroller ?? null,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    overscan: OVERSCAN,
    scrollMargin: margin,
    // On attaching, the virtualizer scrolls its element to this offset. The
    // page's scroller is already somewhere, and the default 0 jumped it to the
    // top, which left this transcript off-screen and unmounted.
    initialOffset: () => scroller?.scrollTop ?? 0,
    enabled: windowed && scroller !== undefined,
  })

  if (!windowed) {
    return (
      <ol ref={listRef} className="m-0 flex list-none flex-col p-0">
        {lines.map((line, row) => (
          <TranscriptRow
            // oxlint-disable-next-line react/no-array-index-key -- a paragraph has no id, and the list is rebuilt only when the text changes
            key={row}
            index={row}
            line={line}
            current={row === currentRow}
            onSeek={onSeek}
          />
        ))}
      </ol>
    )
  }
  return (
    <ol
      ref={listRef}
      className="relative m-0 list-none p-0"
      style={{ height: virtualizer.getTotalSize() }}
    >
      {scroller !== undefined &&
        virtualizer.getVirtualItems().map((item) => {
          const line = lines[item.index]
          if (line === undefined) return null
          return (
            <TranscriptRow
              key={item.index}
              index={item.index}
              offset={item.start - margin}
              measureRef={virtualizer.measureElement}
              line={line}
              current={item.index === currentRow}
              onSeek={onSeek}
            />
          )
        })}
    </ol>
  )
}
