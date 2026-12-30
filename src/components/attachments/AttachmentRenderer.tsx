import { ChevronDown, ChevronRight, Download, MoveHorizontal } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { groupRecording } from '@/components/attachments/recording-attachments'
import { RecordingCard } from '@/components/attachments/RecordingCard'
import {
  type ImageAlignment,
  ImageResizeToolbar,
  snapToPreset,
} from '@/components/editor-toolbar/ImageResizeToolbar'
import { MimeIcon } from '@/components/rendering/MimeIcon'
import { renderRichContent } from '@/components/RichContentRenderer'
import { IconButton } from '@/components/ui/icon-button'
import { useAttachmentObjectUrl } from '@/hooks/useAttachmentObjectUrl'
import { useEnteredViewport } from '@/hooks/useEnteredViewport'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useRecordImageProperty } from '@/hooks/useRecordImageProperty'
import { unwrap } from '@/lib/app-error'
import { bytesToBlob, MARKDOWN_PREVIEW_CHAR_CAP, triggerDownload } from '@/lib/attachment-utils'
import { commands } from '@/lib/bindings'
import { escapeGivesUp } from '@/lib/drag-escape'
import { formatBytes } from '@/lib/format'
import { readAttachment } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { blankPicture, pictureSize, rememberPictureSize } from '@/lib/picture-sizes'
import { cn } from '@/lib/utils'

/** Where the images stand in their row. */
const ALIGNMENT_ROW: Record<ImageAlignment, string> = {
  left: 'justify-start',
  center: 'justify-center',
  right: 'justify-end',
}

/** Where an image narrower than its caption's field stands, and the caption with it. */
const ALIGNMENT_TEXT: Record<ImageAlignment, string> = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right',
}

/**
 * Lower bound for the live width % during an inline drag-to-resize.
 * The drag can preview anything from here to 100%, but always snaps to a
 * preset on release, so this just keeps the live preview from collapsing to 0.
 */
const MIN_DRAG_WIDTH_PERCENT = 10

interface Attachment {
  id: string
  filename: string
  fs_path: string
  mime_type: string
  size_bytes: number
}

/**
 * Whether an attachment should render as an inline rich-text preview
 * rather than the generic download chip. Covers `text/markdown` and
 * `text/plain` MIME types plus the common `.md` / `.markdown` / `.txt`
 * extensions (some import paths land `.md` files as `application/octet-stream`).
 */
function isMarkdownAttachment(att: Attachment): boolean {
  const mime = att.mime_type.toLowerCase()
  if (mime === 'text/markdown' || mime === 'text/plain' || mime === 'text/x-markdown') {
    return true
  }
  const name = att.filename.toLowerCase()
  return name.endsWith('.md') || name.endsWith('.markdown') || name.endsWith('.txt')
}

export interface AttachmentRendererProps {
  blockId: string
  attachments: Attachment[]
  imageWidth: string
  imageHovered: boolean
  /** Current alignment for this block's image(s) (#212 item 4). */
  imageAlignment: ImageAlignment
  /** Current caption for this block's image(s) (#212 item 3). */
  imageCaption: string
  onImageHoveredChange: (hovered: boolean) => void
  onImageWidthChange: (width: string) => void
  onImageAlignmentChange: (alignment: ImageAlignment) => void
  onImageCaptionChange: (caption: string) => void
  /** Open the lightbox at this image attachment. */
  onLightboxOpen: (attachmentId: string) => void
  /** An image's blob URL, `null` once it is gone: what the lightbox can show. Stable across renders. */
  onImageUrlChange: (attachmentId: string, url: string | null) => void
  onPdfOpen: (url: string, filename: string, attachmentId: string) => void
}

/**
 * Renders a single image attachment from raw bytes.
 *
 * The asset protocol is disabled, so the image is the attachment's shared
 * `blob:` object URL (`useAttachmentObjectUrl`), typed with the attachment's
 * mime type: a remount shows the URL it already has instead of reading the
 * bytes again.
 */
function AttachmentImage({
  att,
  imageWidth,
  imageHovered,
  imageAlignment,
  imageCaption,
  blockId,
  onImageHoveredChange,
  onImageWidthChange,
  onImageAlignmentChange,
  onImageCaptionChange,
  onLightboxOpen,
  onImageUrlChange,
  fallback,
}: {
  att: Attachment
  imageWidth: string
  imageHovered: boolean
  imageAlignment: ImageAlignment
  imageCaption: string
  blockId: string
  onImageHoveredChange: (hovered: boolean) => void
  onImageWidthChange: (width: string) => void
  onImageAlignmentChange: (alignment: ImageAlignment) => void
  onImageCaptionChange: (caption: string) => void
  onLightboxOpen: (attachmentId: string) => void
  onImageUrlChange: (attachmentId: string, url: string | null) => void
  /** Stands in for an image that cannot be shown, so that its file can be downloaded. */
  fallback: React.ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  // Viewport gate: don't read the attachment bytes over IPC
  // until the placeholder actually approaches the viewport.
  const [inView, viewGateRef] = useEnteredViewport<HTMLSpanElement>()
  const isTouch = useIsTouch()
  const { url, error } = useAttachmentObjectUrl(att.id, att.mime_type, inView)
  // The bytes are there and are no image this webview can draw.
  const [undrawable, setUndrawable] = useState(false)
  const [knownSize] = useState(() => pictureSize(att.id))
  const recordSaved = useRecordImageProperty(blockId)

  // Caption state. The input is *controlled* rather than uncontrolled
  // (`defaultValue`): the field mounts only once the image bytes resolve, so if
  // that read wins the race against the async caption fetch the field would
  // capture the empty caption and a later blur could persist '' over the real
  // caption (data loss). A controlled value that re-seeds from the committed
  // caption — but only while the field is neither dirty nor focused — makes a
  // late-arriving caption populate the field and reflects external sync updates,
  // without clobbering an edit in progress.
  const [captionDraft, setCaptionDraft] = useState(imageCaption)
  // Whether the user has edited the field since it was last seeded/committed.
  const captionDirtyRef = useRef(false)
  // Whether the field currently holds focus (a caption resolving mid-edit must
  // not overwrite what the user is looking at / typing).
  const captionFocusedRef = useRef(false)

  useEffect(() => {
    // Re-seed the draft when the committed caption changes from outside — but
    // never while the user is editing (dirty) or has the field focused, so an
    // in-progress edit is never clobbered by a late fetch or external update.
    if (captionDirtyRef.current || captionFocusedRef.current) return
    setCaptionDraft(imageCaption)
  }, [imageCaption])

  // Inline drag-to-resize. The corner handle drives a live width
  // preview (`dragWidth`, a percent); on release we snap to the nearest preset
  // and persist `image_width` — the same source of truth the toolbar writes.
  const wrapperRef = useRef<HTMLDivElement>(null)
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  // Mirror of `dragWidth` for pointerup, which must read the final value
  // synchronously without depending on a re-render of the state.
  const dragWidthRef = useRef<number | null>(null)
  // Image-row content box (left + width) captured at pointerdown. Frozen for
  // the whole drag so the width math is stable even though changing maxWidth
  // reflows the (centered/right-aligned) image and moves its live edges.
  const resizeBoxRef = useRef<{ left: number; width: number } | null>(null)
  const stopEscapeRef = useRef<() => void>(undefined)
  useEffect(() => () => stopEscapeRef.current?.(), [])
  // The handle sits at the image's grow-edge: bottom-right for left/center
  // alignment, bottom-left for right alignment (where the right edge is pinned).
  const handleOnLeft = imageAlignment === 'right'

  // Translate a pointer x-coordinate into a width % of the image row's content
  // box. The geometry depends on alignment because the flex justification
  // decides which edge grows as the width changes.
  const widthPercentForClientX = useCallback(
    (clientX: number): number | null => {
      const box = resizeBoxRef.current
      if (!box || box.width <= 0) return null
      const { left, width } = box
      let widthPx: number
      if (imageAlignment === 'right') {
        // Right edge pinned; the left handle tracks the image's left edge.
        widthPx = left + width - clientX
      } else if (imageAlignment === 'center') {
        // Symmetric growth — the right handle moves at half the width's rate.
        widthPx = 2 * (clientX - (left + width / 2))
      } else {
        // Left edge pinned; the right handle tracks the image's right edge.
        widthPx = clientX - left
      }
      const pct = (widthPx / width) * 100
      return Math.min(100, Math.max(MIN_DRAG_WIDTH_PERCENT, pct))
    },
    [imageAlignment],
  )

  /** Ends a drag, whose width this returns; null when none is under way. */
  const endResize = useCallback((): number | null => {
    stopEscapeRef.current?.()
    const live = dragWidthRef.current
    dragWidthRef.current = null
    resizeBoxRef.current = null
    setDragWidth(null)
    return live
  }, [])

  const handleResizeStart = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      e.preventDefault()
      e.stopPropagation()
      const parent = wrapperRef.current?.parentElement
      if (!parent) return
      const rect = parent.getBoundingClientRect()
      const styles = window.getComputedStyle(parent)
      const padLeft = Number.parseFloat(styles.paddingLeft) || 0
      const padRight = Number.parseFloat(styles.paddingRight) || 0
      resizeBoxRef.current = {
        left: rect.left + padLeft,
        width: parent.clientWidth - padLeft - padRight,
      }
      e.currentTarget.setPointerCapture(e.pointerId)
      const pct = widthPercentForClientX(e.clientX)
      if (pct == null) return
      dragWidthRef.current = pct
      setDragWidth(pct)
      stopEscapeRef.current?.()
      stopEscapeRef.current = escapeGivesUp(endResize)
    },
    [widthPercentForClientX, endResize],
  )

  const handleResizeMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (dragWidthRef.current == null) return
      const pct = widthPercentForClientX(e.clientX)
      if (pct == null) return
      dragWidthRef.current = pct
      setDragWidth(pct)
    },
    [widthPercentForClientX],
  )

  const handleResizeEnd = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const live = endResize()
      if (live == null) return
      e.currentTarget.releasePointerCapture?.(e.pointerId)
      const snapped = snapToPreset(live)
      if (snapped === imageWidth) return
      const prev = imageWidth
      onImageWidthChange(snapped)
      commands
        .setProperty(blockId, 'image_width', {
          value_text: snapped,
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        })
        .then(unwrap)
        .then(recordSaved)
        .catch((err) => {
          logger.warn('AttachmentRenderer', 'resize save failed', { blockId, snapped }, err)
          // Revert on failure — restore the previous width.
          onImageWidthChange(prev)
          notify.error(t('imageResize.saveFailed'))
        })
    },
    [endResize, recordSaved, blockId, imageWidth, onImageWidthChange, t],
  )

  // When a caption exists it doubles as the image's alt text;
  // otherwise we fall back to the filename.
  const altText = imageCaption.trim() || att.filename

  // Persist the caption on blur. An empty one deletes the property: the backend
  // refuses an empty value.
  const handleCaptionBlur = useCallback(
    (e: React.FocusEvent<HTMLInputElement>) => {
      captionFocusedRef.current = false
      const next = e.target.value.trim() === '' ? '' : e.target.value
      const wasDirty = captionDirtyRef.current
      captionDirtyRef.current = false
      if (!wasDirty) {
        // Field never edited — never persist. This is the guard: a field
        // that captured '' before the caption resolved (and was only focused,
        // not typed into) must not overwrite the real caption with ''. Re-seed
        // to the latest committed caption now that the field is idle again.
        setCaptionDraft(imageCaption)
        return
      }
      if (next === imageCaption) return
      onImageCaptionChange(next)
      const saved =
        next === ''
          ? commands.deleteProperty(blockId, 'image_caption').then(unwrap)
          : commands
              .setProperty(blockId, 'image_caption', {
                value_text: next,
                value_num: null,
                value_date: null,
                value_ref: null,
                value_bool: null,
              })
              .then(unwrap)
      saved.then(recordSaved).catch((err) => {
        logger.warn('AttachmentRenderer', 'caption save failed', { blockId }, err)
        // Revert on failure — restore the previous caption.
        onImageCaptionChange(imageCaption)
        setCaptionDraft(imageCaption)
        notify.error(t('imageCaption.saveFailed'))
      })
    },
    [recordSaved, blockId, imageCaption, onImageCaptionChange, t],
  )

  // The lightbox has this URL only while this image holds its lease.
  useEffect(() => {
    if (url === null || undrawable) return
    onImageUrlChange(att.id, url)
    return () => onImageUrlChange(att.id, null)
  }, [att.id, url, undrawable, onImageUrlChange])

  if (error || undrawable) {
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <span className="text-xs text-destructive" data-testid="attachment-image-error">
          {t('attachment.imageLoadFailed')}
        </span>
        {fallback}
      </span>
    )
  }

  // Until the bytes are in, a picture seen before keeps its place with an empty one of its size.
  const src = url ?? (knownSize && blankPicture(knownSize))
  if (src === null) {
    return (
      <span
        // The viewport gate observes this placeholder; the byte read starts
        // once it approaches the viewport.
        ref={viewGateRef}
        className="text-xs text-muted-foreground"
        data-testid="attachment-image-loading"
      >
        {t('attachment.loadingImage')}
      </span>
    )
  }

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- this focusable group is the disclosure trigger for the inner ImageResizeToolbar: hover/focus reveal it and Enter/Space toggle it. It can't be a <button> because it wraps the <img> and a toolbar of nested buttons (nested interactive content is invalid), so the keyboard/pointer handlers must live on the group.
    <div
      ref={wrapperRef}
      className={cn('group relative inline-block', ALIGNMENT_TEXT[imageAlignment])}
      // While dragging, the live preview percent overrides the stored width.
      style={{ maxWidth: `${dragWidth ?? imageWidth}%` }}
      data-testid="image-resize-wrapper"
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- the focusable image wrapper that toggles its resize toolbar, a widget rather than a group of form controls, so <fieldset> does not fit
      role="group"
      aria-label={altText}
      aria-busy={url === null || undefined}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- image container needs keyboard focus to expose the inner resize toolbar
      tabIndex={0}
      // A finger enters and leaves with each tap, before its click: the arrows open the bar for it.
      onPointerEnter={(e) => {
        if (e.pointerType !== 'touch') onImageHoveredChange(true)
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'touch') onImageHoveredChange(false)
      }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // Only toggle the resize toolbar when the group itself is focused —
        // not when the inner lightbox button bubbles its Enter/Space activation.
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          onImageHoveredChange(!imageHovered)
        }
      }}
      onFocus={() => {
        if (!isTouch) onImageHoveredChange(true)
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) {
          onImageHoveredChange(false)
        }
      }}
    >
      {imageHovered && (
        <ImageResizeToolbar
          blockId={blockId}
          currentWidth={imageWidth}
          onWidthChange={onImageWidthChange}
          currentAlignment={imageAlignment}
          onAlignmentChange={onImageAlignmentChange}
        />
      )}
      {/* `relative inline-block` so the resize handle (#294 item 6) anchors to
          the image's own bottom-right corner rather than the wider wrapper. */}
      <span
        // The bytes are read once the empty picture nears the viewport.
        ref={url === null ? viewGateRef : undefined}
        className="relative inline-block"
        data-testid={url === null ? 'attachment-image-loading' : undefined}
      >
        {/* On touch, with no hover, the arrows open and close the toolbar. */}
        {isTouch && (
          <IconButton
            variant="outline"
            size="icon-xs"
            tooltip={t('attachment.toggleResizeToolbar')}
            ariaLabel={t('attachment.toggleResizeToolbar')}
            aria-expanded={imageHovered}
            // Opaque in the dark theme too: it lies on a picture of any colour. Over the grip,
            // whose touch area reaches it on a small one.
            className="absolute top-1 right-1 z-[7] print:hidden bg-background dark:bg-background dark:hover:bg-accent dark:active:bg-accent"
            onClick={() => onImageHoveredChange(!imageHovered)}
          >
            <MoveHorizontal />
          </IconButton>
        )}
        {/* #218: faint resize-affordance hint. Discoverability
            only — it signals the already-working resize toolbar exists. CSS-only
            so it adds no render churn: hidden at rest, fades in on hover/focus
            of the group. Suppressed once the toolbar is
            actually open (`imageHovered`) to avoid two overlapping affordances.
            `pointer-events-none` so it never intercepts the image/lightbox click. */}
        {!isTouch && !imageHovered && (
          <span
            aria-hidden="true"
            data-testid="image-resize-hint"
            className="pointer-events-none absolute right-1 top-1 z-[5] rounded-sm bg-popover/80 p-0.5 text-muted-foreground opacity-0 shadow-(--shadow-resting) transition-opacity duration-normal group-focus-within:opacity-50 group-hover:opacity-50"
          >
            <MoveHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
        )}
        <button
          type="button"
          disabled={url === null}
          aria-label={t('attachment.openImageFullscreen', { filename: att.filename })}
          className="block cursor-pointer rounded-md border-0 bg-transparent p-0 hover:opacity-90 transition-opacity focus-ring-visible"
          onClick={(e) => {
            e.stopPropagation()
            onLightboxOpen(att.id)
          }}
        >
          <img
            src={src}
            alt={altText}
            loading="lazy"
            className="rounded-md"
            onLoad={(e) => {
              if (url === null) return
              const { naturalWidth: width, naturalHeight: height } = e.currentTarget
              rememberPictureSize(att.id, { width, height })
            }}
            onError={() => {
              logger.warn('AttachmentRenderer', 'the image cannot be drawn', { id: att.id })
              setUndrawable(true)
            }}
            // Responsive cap: never taller than 400px nor 60% of the
            // viewport height, whichever is smaller; width auto-scales to preserve
            // aspect ratio.
            style={{
              maxWidth: '100%',
              maxHeight: 'min(400px, 60vh)',
              height: 'auto',
              width: 'auto',
              objectFit: 'contain',
            }}
          />
        </button>
        {/* Drag-to-resize handle (#294 item 6): pointer-only corner grip that
            snaps to the same presets as the toolbar. Keyboard users resize via
            the toolbar, so the handle is aria-hidden. Pointer capture keeps the
            drag on the handle and stopPropagation prevents the lightbox click. */}
        <span
          data-testid="image-resize-handle"
          aria-hidden="true"
          className={`touch-hit-area absolute bottom-1 z-[6] h-3.5 w-3.5 touch-none rounded-sm border border-white/70 bg-popover/80 opacity-0 shadow-(--shadow-resting) transition-opacity duration-normal group-focus-within:opacity-70 group-hover:opacity-70 coarse:opacity-60 ${
            handleOnLeft ? 'left-1 cursor-nesw-resize' : 'right-1 cursor-nwse-resize'
          }`}
          onPointerDown={handleResizeStart}
          onPointerMove={handleResizeMove}
          onPointerUp={handleResizeEnd}
          onPointerCancel={endResize}
          onClick={(e) => e.stopPropagation()}
        />
        {/* Live width readout while dragging (#294 item 6) — opposite the handle. */}
        {dragWidth != null && (
          <span
            data-testid="image-resize-live"
            className={`pointer-events-none absolute bottom-1 z-[6] rounded-sm bg-popover/90 px-1.5 py-0.5 text-xs font-medium text-foreground shadow-(--shadow-resting) ${
              handleOnLeft ? 'right-1' : 'left-1'
            }`}
          >
            {`${Math.round(dragWidth)}%`}
          </span>
        )}
      </span>
      {/* Caption line (#212 item 3): low-chrome, placeholder-only until focused
          or filled. Persists `image_caption` on blur and doubles as the image's
          alt text. The input lives inside the focusable group so it shares the
          hover/focus reveal and blur-collapse behaviour. */}
      <input
        type="text"
        value={captionDraft}
        placeholder={t('imageCaption.placeholder')}
        aria-label={t('imageCaption.label')}
        className={cn(
          'mt-1 w-full border-0 bg-transparent px-0 text-xs text-muted-foreground placeholder:text-muted-foreground focus-ring-visible',
          ALIGNMENT_TEXT[imageAlignment],
        )}
        data-testid="image-caption-input"
        onClick={(e) => e.stopPropagation()}
        onFocus={() => {
          captionFocusedRef.current = true
        }}
        onChange={(e) => {
          captionDirtyRef.current = true
          setCaptionDraft(e.target.value)
        }}
        onKeyDown={(e) => {
          // Don't let Enter/Space bubble to the group's toolbar toggle; Enter
          // commits the caption by blurring the input, and Escape gives it up:
          // a field that was not edited goes back to the stored caption.
          e.stopPropagation()
          if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return
          e.preventDefault()
          if (e.key === 'Escape') captionDirtyRef.current = false
          e.currentTarget.blur()
        }}
        onBlur={handleCaptionBlur}
      />
    </div>
  )
}

/**
 * Generic non-image attachment chip (separate from the inline map so
 * the markdown-preview path can fall back to it). PDFs open in the lazy viewer;
 * everything else reads bytes over IPC and triggers a browser download (the
 * backend owns storage so `fs_path` isn't externally openable).
 */
function AttachmentFileChip({
  att,
  onPdfOpen,
}: {
  att: Attachment
  onPdfOpen: (url: string, filename: string, attachmentId: string) => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/50 px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent/50 active:bg-accent/70 hover:text-foreground focus-ring-visible"
      aria-label={t('attachment.openFile', { filename: att.filename })}
      onClick={(e) =>
        void (async () => {
          e.stopPropagation()
          if (att.mime_type === 'application/pdf') {
            // Asset protocol is disabled — read the bytes over IPC and hand
            // the PDF viewer a blob URL it can fetch via pdfjs getDocument().
            try {
              const bytes = await readAttachment(att.id)
              const url = URL.createObjectURL(bytesToBlob(bytes, att.mime_type))
              onPdfOpen(url, att.filename, att.id)
            } catch (err) {
              logger.warn('AttachmentRenderer', 'read pdf bytes failed', { id: att.id }, err)
              notify.error(t('attachments.loadFailed'))
            }
          } else {
            // Non-image, non-PDF: `fs_path` is backend-relative (the backend owns
            // storage), so it can't be opened externally. Read the bytes over IPC
            // and trigger a browser download.
            try {
              const bytes = await readAttachment(att.id)
              await triggerDownload(bytes, att.mime_type, att.filename)
            } catch (err) {
              logger.warn('AttachmentRenderer', 'download attachment failed', { id: att.id }, err)
              notify.error(t('attachments.loadFailed'))
            }
          }
        })()
      }
    >
      <MimeIcon mimeType={att.mime_type} />
      <span className="truncate max-w-[200px]">{att.filename}</span>
      <span className="shrink-0">{formatBytes(att.size_bytes)}</span>
    </button>
  )
}

/**
 * Inline rich-text preview for a `.md` / text attachment. Lazily reads
 * the attachment bytes over IPC (viewport-gated, mirroring `AttachmentImage`),
 * decodes UTF-8, and renders the markdown via the existing `renderRichContent`
 * (read-only, non-interactive at-rest render — external wikilinks render as
 * literal text per the issue's design note). A header shows the filename with a
 * collapse/expand toggle and a download affordance. On load failure it falls
 * back to the generic file chip so the user can still grab the file.
 */
function MarkdownAttachment({
  att,
  onPdfOpen,
}: {
  att: Attachment
  onPdfOpen: (url: string, filename: string, attachmentId: string) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const [text, setText] = useState<string | null>(null)
  const [truncated, setTruncated] = useState(false)
  const [error, setError] = useState(false)
  const [expanded, setExpanded] = useState(true)
  // Viewport gate (mirrors AttachmentImage): defer the IPC byte read until the
  // header approaches the viewport so off-screen previews don't fetch eagerly.
  const [inView, viewGateRef] = useEnteredViewport<HTMLDivElement>()

  useEffect(() => {
    if (!inView) return
    let cancelled = false
    // oxlint-disable-next-line react/set-state-in-effect -- clears the previous preview before this effect's `readAttachment` IPC; the decoded markdown arrives asynchronously, never derived; see #4407
    setText(null)
    setError(false)
    readAttachment(att.id)
      .then((bytes) => {
        if (cancelled) return
        const decoded = new TextDecoder('utf-8').decode(bytes)
        if (decoded.length > MARKDOWN_PREVIEW_CHAR_CAP) {
          setText(decoded.slice(0, MARKDOWN_PREVIEW_CHAR_CAP))
          setTruncated(true)
        } else {
          setText(decoded)
          setTruncated(false)
        }
      })
      .catch((err) => {
        if (cancelled) return
        logger.warn('AttachmentRenderer', 'read markdown bytes failed', { id: att.id }, err)
        setError(true)
      })
    return () => {
      cancelled = true
    }
  }, [att.id, inView])

  const rendered = useMemo(
    () => (text != null ? renderRichContent(text, { interactive: false, paragraphs: true }) : null),
    [text],
  )

  const handleDownload = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation()
      try {
        const bytes = await readAttachment(att.id)
        await triggerDownload(bytes, att.mime_type || 'text/markdown', att.filename)
      } catch (err) {
        logger.warn('AttachmentRenderer', 'download markdown failed', { id: att.id }, err)
        notify.error(t('attachments.loadFailed'))
      }
    },
    [att.id, att.mime_type, att.filename, t],
  )

  // Load error → fall back to the plain chip so the file stays accessible.
  if (error) {
    return <AttachmentFileChip att={att} onPdfOpen={onPdfOpen} />
  }

  return (
    <div
      ref={viewGateRef}
      className="w-full max-w-full overflow-hidden rounded-md border border-border bg-muted/30 text-left"
      data-testid="markdown-attachment"
    >
      <div className="flex items-center gap-1.5 border-b border-border px-2 py-1 text-xs text-muted-foreground">
        <button
          type="button"
          className="inline-flex items-center gap-1.5 rounded-sm bg-transparent border-0 p-0 text-muted-foreground hover:text-foreground transition-colors min-w-0 focus-ring-visible focus-visible:outline-offset-1"
          aria-label={
            expanded
              ? t('attachment.collapsePreview', { filename: att.filename })
              : t('attachment.expandPreview', { filename: att.filename })
          }
          aria-expanded={expanded}
          onClick={(e) => {
            e.stopPropagation()
            setExpanded((v) => !v)
          }}
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          )}
          <MimeIcon mimeType={att.mime_type} />
          <span className="truncate">{att.filename}</span>
        </button>
        <span className="shrink-0">{formatBytes(att.size_bytes)}</span>
        <button
          type="button"
          className="ml-auto inline-flex shrink-0 items-center rounded-sm bg-transparent border-0 p-0.5 text-muted-foreground hover:text-foreground transition-colors focus-ring-visible focus-visible:outline-offset-1"
          aria-label={t('attachment.downloadFile', { filename: att.filename })}
          onClick={(e) => void handleDownload(e)}
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
      {expanded && (
        <div className="px-3 py-2 text-sm" data-testid="markdown-attachment-body">
          {text == null ? (
            <span
              className="text-xs text-muted-foreground"
              data-testid="markdown-attachment-loading"
            >
              {t('attachment.loadingMarkdown')}
            </span>
          ) : (
            <>
              <div className="prose-sm max-w-none space-y-2 break-words" data-anchor-scope>
                {rendered}
              </div>
              {truncated && (
                <p
                  className="mt-2 text-xs italic text-muted-foreground"
                  data-testid="markdown-attachment-truncated"
                >
                  {t('attachment.previewTruncated')}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

export function AttachmentRenderer({
  blockId,
  attachments,
  imageWidth,
  imageHovered,
  imageAlignment,
  imageCaption,
  onImageHoveredChange,
  onImageWidthChange,
  onImageAlignmentChange,
  onImageCaptionChange,
  onLightboxOpen,
  onImageUrlChange,
  onPdfOpen,
}: AttachmentRendererProps): React.ReactElement | null {
  // A recording's card comes first, then the images, then the other files, each in stored order.
  const recording = useMemo(() => groupRecording(attachments), [attachments])
  const chip = (att: Attachment) => <AttachmentFileChip att={att} onPdfOpen={onPdfOpen} />

  if (attachments.length === 0) return null

  const images = recording.rest.filter((att) => att.mime_type.startsWith('image/'))
  const files = recording.rest.filter((att) => !att.mime_type.startsWith('image/'))

  return (
    <div
      className="mt-1 flex flex-col gap-2 px-3 pb-1"
      data-testid="attachment-section"
      data-alignment={imageAlignment}
    >
      {recording.audio && (
        <RecordingCard
          key={recording.audio.id}
          audio={recording.audio}
          summary={recording.summary}
          transcript={recording.transcript}
          fallback={chip}
        />
      )}
      {images.length > 0 && (
        <div className={cn('flex flex-wrap gap-2', ALIGNMENT_ROW[imageAlignment])}>
          {images.map((att) => (
            <AttachmentImage
              key={att.id}
              att={att}
              blockId={blockId}
              imageWidth={imageWidth}
              imageHovered={imageHovered}
              imageAlignment={imageAlignment}
              imageCaption={imageCaption}
              onImageHoveredChange={onImageHoveredChange}
              onImageWidthChange={onImageWidthChange}
              onImageAlignmentChange={onImageAlignmentChange}
              onImageCaptionChange={onImageCaptionChange}
              onLightboxOpen={onLightboxOpen}
              onImageUrlChange={onImageUrlChange}
              fallback={chip(att)}
            />
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {files.map((att) => {
            if (att.mime_type.startsWith('audio/')) {
              return <RecordingCard key={att.id} audio={att} fallback={chip} />
            }
            // Render `.md` / text attachments as an inline rich-text
            // preview (reusing `renderRichContent`) instead of a download-only chip.
            if (isMarkdownAttachment(att)) {
              return <MarkdownAttachment key={att.id} att={att} onPdfOpen={onPdfOpen} />
            }
            // Everything else (PDF / binary) keeps the generic file chip.
            return <AttachmentFileChip key={att.id} att={att} onPdfOpen={onPdfOpen} />
          })}
        </div>
      )}
    </div>
  )
}
