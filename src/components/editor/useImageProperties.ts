/**
 * useImageProperties — the image-property render concern of StaticBlock.
 *
 * Owns the per-block image width / alignment / caption that ride the same
 * property mechanism as `image_width` (setProperty/getProperty — no schema
 * migration) and hydrates them from the page-wide `BatchPropertiesProvider`
 * (or a single batched IPC fallback outside a provider).
 *
 * Returns the current values plus their setters so the resize toolbar can
 * optimistically update them while an edit round-trips.
 */

import { useEffect, useState } from 'react'

import {
  DEFAULT_IMAGE_ALIGNMENT,
  type ImageAlignment,
} from '@/components/editor-toolbar/ImageResizeToolbar'
import { useBatchPropertyRows, useBatchPropertyRowsLoading } from '@/hooks/useBatchPropertyRows'
import { unwrap } from '@/lib/app-error'
import type { PropertyRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'

/** The width in percent of a picture with no `image_width`. */
const DEFAULT_IMAGE_WIDTH = '100'

export interface ImageProperties {
  imageWidth: string
  imageAlignment: ImageAlignment
  imageCaption: string
  /** Someone set a width, an alignment or a caption on the block. */
  hasImageProperties: boolean
  setImageWidth: (width: string) => void
  setImageAlignment: (alignment: ImageAlignment) => void
  setImageCaption: (caption: string) => void
}

export function useImageProperties(blockId: string, hasImageAttachments: boolean): ImageProperties {
  // Image resize / alignment / caption state. Alignment and
  // caption ride the same per-block property mechanism as `image_width`
  // (setProperty/getProperty) — no schema migration.
  const [imageWidth, setImageWidth] = useState(DEFAULT_IMAGE_WIDTH)
  const [imageAlignment, setImageAlignment] = useState<ImageAlignment>(DEFAULT_IMAGE_ALIGNMENT)
  const [imageCaption, setImageCaption] = useState('')
  const [hasImageProperties, setHasImageProperties] = useState(false)

  // image_width / image_alignment / image_caption come from the
  // page-wide `BatchPropertiesProvider` mounted at the BlockTree level
  // (mirrors the `useBatchAttachments` path), so a gallery /
  // journal week/month view does not fire one `getBatchProperties([blockId])`
  // IPC per image block — the page-wide batch already carries these rows.
  //
  // Freshness: the provider refetches whenever the `block:properties-changed`
  // event fires (its `invalidationKey`) or the space switches, so an edit to
  // width/alignment/caption re-syncs here, and a caption that arrives later still
  // propagates as a fresh `imageCaption` prop update to AttachmentRenderer.
  //
  // Outside a provider (unit tests, isolated renders — StaticBlock's only
  // production mount is under BlockTree, which mounts the provider), fall back
  // to the single-block batched IPC (one call for all three properties).
  const batchProperties = useBatchPropertyRows()
  const batchPropertiesLoading = useBatchPropertyRowsLoading()
  useEffect(() => {
    if (!hasImageAttachments) return

    const applyImageProps = (rows: readonly PropertyRow[]): void => {
      const byKey = new Map(rows.map((r) => [r.key, r]))
      const width = byKey.get('image_width')?.value_text
      setImageWidth(width || DEFAULT_IMAGE_WIDTH)
      const align = byKey.get('image_alignment')?.value_text
      setImageAlignment(align === 'left' || align === 'right' ? align : DEFAULT_IMAGE_ALIGNMENT)
      const caption = byKey.get('image_caption')?.value_text
      setImageCaption(caption ?? '')
      setHasImageProperties(Boolean(width || align || caption))
    }

    // Provider path: read from the shared page-wide batch. Skip while the
    // batch is (re)fetching so a mid-refetch render can't clobber an
    // optimistic width/alignment/caption edit with stale rows; the effect
    // re-runs (the context value identity changes) once fresh data lands.
    if (batchProperties) {
      if (batchPropertiesLoading) return
      const rows = batchProperties.get(blockId)
      if (rows == null) return
      applyImageProps(rows)
      return
    }

    // Fallback path (no provider): one batched IPC for all three image
    // properties instead of three single-key getProperty round-trips.
    let cancelled = false
    commands
      .getBatchProperties([blockId])
      .then(unwrap)
      .then((byBlock) => {
        if (cancelled) return
        applyImageProps(byBlock[blockId] ?? [])
      })
      .catch((err) => {
        logger.warn('StaticBlock', 'image property batch fetch failed', undefined, err)
      })
    return () => {
      cancelled = true
    }
  }, [blockId, hasImageAttachments, batchProperties, batchPropertiesLoading])

  return {
    imageWidth,
    imageAlignment,
    imageCaption,
    hasImageProperties,
    setImageWidth,
    setImageAlignment,
    setImageCaption,
  }
}
