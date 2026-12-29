/**
 * OpenImageButton — the button on an inline picture's corner that opens it in
 * the full-screen viewer. It shows on hovering the picture (`group/image`), on
 * keyboard focus, and always where there is no hover. A picture too small to
 * hold it, a badge or an icon, has none: it would take the picture's clicks.
 *
 * The rows an image is drawn in open or edit on a click, and take Enter and
 * Space. The viewer is their child in the React tree, so the clicks and touches
 * in it, its backdrop's included, are stopped here as well as the button's.
 */

import { Maximize2 } from 'lucide-react'
import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ImageLightbox } from '@/components/rendering/ImageLightbox'
import { IconButton } from '@/components/ui/icon-button'
import { stopContextMenu } from '@/lib/browser-menu'

const stop = (e: React.SyntheticEvent) => e.stopPropagation()

export interface OpenImageButtonProps {
  /** What the picture's `<img>` loads. */
  src: string
  /** The picture's name (`imageLabel`). */
  label: string
}

export function OpenImageButton({ src, label }: OpenImageButtonProps): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const name = t('attachment.openImageFullscreen', { filename: label })
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- no control of its own: it only keeps the button's and the viewer's events from the row
    <span
      className="pointer-events-none absolute inset-0 [container-type:size]"
      onClick={stop}
      onContextMenu={stopContextMenu}
      onTouchStart={stop}
      onTouchMove={stop}
      onTouchEnd={stop}
    >
      <IconButton
        variant="outline"
        size="icon-xs"
        tooltip={name}
        ariaLabel={name}
        // Opaque in the dark theme too: it lies on a picture of any colour.
        className="pointer-events-auto absolute top-1 right-1 hidden bg-background dark:bg-background dark:hover:bg-accent dark:active:bg-accent [@container(min-width:6rem)_and_(min-height:4rem)]:inline-flex not-coarse:opacity-0 group-hover/image:opacity-100 focus-visible:opacity-100"
        // Keeps the editor focused, as the fold toggle does: a blur would unmount the image mid-click.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
        }}
      >
        <Maximize2 />
      </IconButton>
      {open && (
        <ImageLightbox
          images={[{ src, alt: label }]}
          index={0}
          onIndexChange={() => {}}
          open
          onOpenChange={setOpen}
        />
      )}
    </span>
  )
}
