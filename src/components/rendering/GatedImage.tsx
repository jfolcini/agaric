/**
 * GatedImage — privacy-gated image render shared by the editor node view and the
 * static (at-rest) renderer.
 *
 * External `http(s)` images are only fetched when the external-image policy +
 * per-host allowlist permit it (see `lib/external-image-policy`). When NOT
 * permitted, NO real `<img src>` is mounted — so no network request is made —
 * and a placeholder is shown instead:
 *   - `click` mode: the source domain + a "Load" button. Clicking adds the host
 *     to the allowlist (so this and future images from that host auto-load) and
 *     immediately loads this image.
 *   - `never` mode (or an unrecoverable malformed external src): a muted
 *     "external image blocked" placeholder with no Load affordance.
 *
 * Local / `data:` / `blob:` / `asset:` / same-origin srcs are never gated and
 * render the real `<img>` directly, preserving the broken-image fallback.
 *
 * An `attachment:<id>` ref (pasted/dropped inline image) is resolved here
 * to the attachment's shared object URL (`useAttachmentObjectUrl`), a local
 * `blob:` src that loads directly (never gated, never networked). A remount, as
 * on every focus and blur of the block, shows the URL it already has at once.
 */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useAttachmentObjectUrl } from '@/hooks/useAttachmentObjectUrl'
import { useExternalImageAllowlist, useExternalImagePolicy } from '@/hooks/useExternalImagePolicy'
import { isAttachmentRef, parseAttachmentRef } from '@/lib/attachment-ref'
import { externalImageHost, shouldLoadExternalImage } from '@/lib/external-image-policy'

/** The labelled broken-image placeholder (shared, #1434 behaviour). */
function BrokenImage({ alt, src }: { alt: string; src: string }): React.ReactElement {
  return (
    <span
      className="image-broken font-sans inline-flex items-center gap-1 rounded-sm border border-dashed border-input bg-muted px-1 text-sm text-muted-foreground align-middle"
      data-testid="image-broken"
      aria-label={alt.length > 0 ? alt : src}
    >
      <span aria-hidden="true">🖼️</span>
      <span>{alt.length > 0 ? alt : src}</span>
    </span>
  )
}

export interface GatedImageProps {
  src: string
  /** The alt text, already stripped of its `|width` suffix (`parseImageAlt`). */
  alt: string
  /** Display width in px; `null` keeps the natural size. */
  width?: number | null
  /** Extra classes for the real `<img>` (node view vs. static differ slightly). */
  imgClassName?: string
  /** Drawn over the real `<img>`, given its `src` — never on a placeholder. */
  renderOverlay?: (imgSrc: string) => React.ReactNode
  /**
   * Wraps the image in the link it sits in (`[![alt](src)](href)`).
   * While the image is withheld, only its alt is the link, so the link keeps
   * the alt as its name and the Load button stays outside it.
   */
  link?: (content: React.ReactNode) => React.ReactNode
}

export function GatedImage({
  src,
  alt,
  width = null,
  imgClassName = 'image-rendered inline-block max-w-full align-middle',
  renderOverlay,
  link,
}: GatedImageProps): React.ReactNode {
  const linked = (content: React.ReactNode) => (link ? link(content) : content)
  const { t } = useTranslation()
  const { policy } = useExternalImagePolicy()
  const { allowlist, addHost } = useExternalImageAllowlist()
  const [failed, setFailed] = useState(false)

  // Resolve an `attachment:<id>` ref to an object URL. For any other src
  // this is inert (`resolvedUrl === null`, `attachmentError === false`). The ref
  // carries no mime type: the browser sniffs a raster image from an untyped blob.
  const isAttachment = isAttachmentRef(src)
  const { url: resolvedUrl, error: attachmentError } = useAttachmentObjectUrl(
    parseAttachmentRef(src),
    '',
  )

  const renderImg = (imgSrc: string): React.ReactNode => {
    const img = (
      <img
        src={imgSrc}
        alt={alt}
        className={imgClassName}
        // Width only: height stays auto so the aspect ratio holds, and the
        // class's `max-w-full` still fits a wider image to its block.
        style={width === null ? undefined : { width }}
        data-testid="image-rendered"
        // Defer offscreen fetches + decode off the main thread to cut layout
        // shift on image-heavy trees. An attachment's bytes are here already, and
        // Chromium holds a print for two seconds once `fillPageForPrint` has made
        // a deferred picture load.
        loading={isAttachment ? 'eager' : 'lazy'}
        decoding="async"
        // Broken-image fallback (alt/URL placeholder) on load error.
        onError={() => setFailed(true)}
      />
    )
    if (renderOverlay === undefined) return linked(img)
    return linked(
      <span className="relative inline-block max-w-full align-middle">
        {img}
        {renderOverlay(imgSrc)}
      </span>,
    )
  }

  // Broken-image fallback once the real <img> errors out, or the
  // attachment bytes failed to load.
  if (failed || (isAttachment && attachmentError)) {
    return linked(<BrokenImage alt={alt} src={src} />)
  }

  // Attachment ref: a trusted local image — never gated. Render the resolved
  // object URL once the bytes load; until then show the alt-labelled placeholder
  // (no <img src> is mounted, so no broken-image flash before the URL resolves).
  if (isAttachment) {
    if (resolvedUrl === null) {
      return linked(<BrokenImage alt={alt} src={src} />)
    }
    return renderImg(resolvedUrl)
  }

  // The exact external host, or null for local/same-origin/malformed.
  const host = externalImageHost(src)
  const allowed = shouldLoadExternalImage(src, policy, allowlist)

  if (allowed) {
    return renderImg(src)
  }

  // Not allowed → privacy placeholder. `host === null` here means a malformed
  // external URL (genuine local/same-origin srcs are always allowed and handled
  // above), so there is no host to load — show the muted blocked state.
  const domainLabel = host ?? src
  // A Load affordance only makes sense in `click` mode WITH a real host to add.
  const showLoad = policy === 'click' && host !== null

  return (
    <span
      className="image-external-blocked font-sans inline-flex items-center gap-2 rounded-sm border border-dashed border-input bg-muted px-2 py-1 text-sm text-muted-foreground align-middle"
      data-testid="image-external-blocked"
      // Announce as the external image with its domain so the placeholder has
      // context for assistive tech (mirrors the broken-image aria-label).
      aria-label={t('editor.image.externalBlockedAria', { domain: domainLabel })}
    >
      <span aria-hidden="true">🖼️</span>
      {link?.(<span>{alt.length > 0 ? alt : src}</span>)}
      <span data-testid="image-external-domain" className="font-medium">
        {domainLabel}
      </span>
      {showLoad ? (
        <button
          type="button"
          className="rounded-sm border border-input bg-background px-1.5 py-0.5 text-xs text-foreground hover:bg-accent hover:text-accent-foreground focus-ring-visible"
          data-testid="image-load-button"
          // Add the exact host to the allowlist; the policy hook re-snapshots via
          // the synthetic storage event, re-rendering this image as allowed.
          // Stopped: the image can sit in a row that opens on click, and
          // loading it must not open the row.
          onClick={(e) => {
            e.stopPropagation()
            addHost(host)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
          }}
        >
          {t('editor.image.loadButton')}
        </button>
      ) : (
        <span data-testid="image-external-blocked-note" className="text-xs italic">
          {t('editor.image.blockedNote')}
        </span>
      )}
    </span>
  )
}
