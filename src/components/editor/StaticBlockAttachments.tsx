/**
 * StaticBlockAttachments — the attachment render concern of StaticBlock.
 *
 * Renders a block's attachments (images, files) plus the two lazy overlays
 * they can open: the PDF viewer dialog and the image lightbox. Owns the
 * viewer/lightbox open state and the image width/alignment/caption
 * properties so StaticBlock stays a thin dispatcher.
 *
 * Only mounted when the block actually has attachments (StaticBlock gates on
 * `hasAttachments`), so `attachments` here is always a non-empty, settled
 * list.
 *
 * A picture the block's text draws is left out: it would show twice. So is one
 * that was moved into another block of the page, which draws it. Either stays
 * where the block has a width, an alignment or a caption, which only the
 * attached copy shows and edits.
 */

import type React from 'react'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'

import type { AttachmentRendererProps } from '@/components/attachments/AttachmentRenderer'
import { AttachmentRenderer } from '@/components/attachments/AttachmentRenderer'
import { useImageProperties } from '@/components/editor/useImageProperties'
import { ImageLightbox } from '@/components/rendering/ImageLightbox'
import { Spinner } from '@/components/ui/spinner'
import { useBatchAttachments } from '@/hooks/useBatchAttachments'
import { attachmentRef } from '@/lib/attachment-ref'
import { openUrl } from '@/lib/open-url'
import { usePageBlockStoreOptional } from '@/stores/page-blocks'

// Lazy-load PdfViewerDialog to avoid bundling pdfjs-dist on initial load
const LazyPdfViewerDialog = lazy(() =>
  import('@/components/dialogs/PdfViewerDialog').then((m) => ({ default: m.PdfViewerDialog })),
)

export interface StaticBlockAttachmentsProps {
  blockId: string
  /** The block's attachments — always non-empty (StaticBlock gates on hasAttachments). */
  attachments: AttachmentRendererProps['attachments']
  /** The attachments the block's text names as pictures (`inlineImageIds`). */
  inlineImages: readonly string[]
}

export function StaticBlockAttachments({
  blockId,
  attachments,
  inlineImages,
}: StaticBlockAttachmentsProps): React.ReactElement {
  // StaticBlock only mounts this component once attachments have settled
  // (`!attachmentsLoading && attachments.length > 0`), so an image test here
  // matches the prior `hasImageAttachments` gate.
  const pictures = attachments.flatMap((a) => (a.mime_type.startsWith('image/') ? [a.id] : []))
  const hasImageAttachments = pictures.length > 0

  const {
    imageWidth,
    imageAlignment,
    imageCaption,
    hasImageProperties,
    setImageWidth,
    setImageAlignment,
    setImageCaption,
  } = useImageProperties(blockId, hasImageAttachments)
  const drawn = usePageBlockStoreOptional(
    useShallow((s) =>
      pictures.filter(
        (id) =>
          inlineImages.includes(id) ||
          s.blocks.some((b) => b.id !== blockId && b.content?.includes(attachmentRef(id))),
      ),
    ),
  )
  const shown = hasImageProperties ? attachments : attachments.filter((a) => !drawn.includes(a.id))

  // PDF viewer dialog state
  const [pdfViewerOpen, setPdfViewerOpen] = useState(false)
  const [pdfViewerUrl, setPdfViewerUrl] = useState('')
  const [pdfViewerFilename, setPdfViewerFilename] = useState('')
  // ULID of the attachment being viewed — lets the viewer persist an
  // annotated copy and delete the original on save.
  const [pdfViewerAttachmentId, setPdfViewerAttachmentId] = useState('')

  // The lightbox shows the block's images that have loaded, in stored order,
  // one that arrives while it is open included.
  const [imageUrls, setImageUrls] = useState<ReadonlyMap<string, string>>(new Map())
  const [lightboxId, setLightboxId] = useState<string | null>(null)
  const lightboxImages = shown.flatMap((att) => {
    const src = imageUrls.get(att.id)
    return src === undefined ? [] : [{ att, src }]
  })
  const lightboxIndex = lightboxImages.findIndex(({ att }) => att.id === lightboxId)
  const lightboxCaption = imageCaption.trim() || undefined

  const handleImageUrlChange = useCallback((id: string, url: string | null) => {
    // Or the lightbox opens by itself when the image comes back.
    if (url === null) setLightboxId((open) => (open === id ? null : open))
    setImageUrls((prev) => {
      const next = new Map(prev)
      if (url === null) next.delete(id)
      else next.set(id, url)
      return next
    })
  }, [])

  const batchAttachments = useBatchAttachments()

  const handlePdfOpen = useCallback((url: string, filename: string, attachmentId: string) => {
    // The PDF url is now a `blob:` object URL (asset protocol is
    // disabled). Revoke any previously-opened blob URL before replacing it so
    // we don't leak across successive opens.
    setPdfViewerUrl((prev) => {
      if (prev.startsWith('blob:')) URL.revokeObjectURL(prev)
      return url
    })
    setPdfViewerFilename(filename)
    setPdfViewerAttachmentId(attachmentId)
    setPdfViewerOpen(true)
  }, [])

  // After the viewer bakes annotations into a new attachment and
  // deletes the original, refresh the block's attachment list so the new copy
  // shows up (and the old one disappears) without a full reload.
  const handlePdfSaved = useCallback(() => {
    batchAttachments?.invalidate(blockId)
  }, [batchAttachments, blockId])

  // Revoke the PDF blob URL once the viewer closes (and on unmount) so the
  // object URL created in AttachmentRenderer doesn't leak.
  useEffect(() => {
    if (pdfViewerOpen) return
    if (!pdfViewerUrl.startsWith('blob:')) return
    URL.revokeObjectURL(pdfViewerUrl)
    // oxlint-disable-next-line react/set-state-in-effect -- drops the reference after revoking the blob object URL on viewer close; the URL comes from the browser's object-URL registry, not render; see #4407
    setPdfViewerUrl('')
  }, [pdfViewerOpen, pdfViewerUrl])

  return (
    <>
      <AttachmentRenderer
        blockId={blockId}
        attachments={shown}
        imageWidth={imageWidth}
        imageAlignment={imageAlignment}
        imageCaption={imageCaption}
        onImageWidthChange={setImageWidth}
        onImageAlignmentChange={setImageAlignment}
        onImageCaptionChange={setImageCaption}
        onLightboxOpen={setLightboxId}
        onImageUrlChange={handleImageUrlChange}
        onPdfOpen={handlePdfOpen}
      />
      {/* Gate the lazy dialog on `pdfViewerOpen` so React.lazy only triggers
          the dynamic import (pulling in the ~450KB pdfjs-dist chunk + its
          module-scope side effects) when the user actually opens a PDF — not on
          every static-block render. The dialog tears down its document/viewer on
          close, so unmounting here loses no state we need to keep (#2035). */}
      {pdfViewerOpen && (
        <Suspense fallback={<Spinner />}>
          <LazyPdfViewerDialog
            open={pdfViewerOpen}
            onOpenChange={setPdfViewerOpen}
            fileUrl={pdfViewerUrl}
            filename={pdfViewerFilename}
            blockId={blockId}
            attachmentId={pdfViewerAttachmentId}
            onSaved={handlePdfSaved}
          />
        </Suspense>
      )}
      {lightboxIndex !== -1 && (
        <ImageLightbox
          images={lightboxImages.map(({ att, src }) => ({
            src,
            // The caption is the block's, so it names every image; else the filename.
            alt: lightboxCaption ?? att.filename,
            caption: lightboxCaption,
          }))}
          index={lightboxIndex}
          onIndexChange={(index) => setLightboxId(lightboxImages[index]?.att.id ?? null)}
          open
          onOpenChange={(open) => {
            if (!open) setLightboxId(null)
          }}
          onOpenExternal={() => {
            const current = lightboxImages[lightboxIndex]
            // `openUrl` never rejects — it returns a boolean (see open-url.ts).
            if (current) void openUrl(current.att.fs_path)
          }}
        />
      )}
    </>
  )
}
