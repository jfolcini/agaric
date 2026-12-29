/** Files dragged from the file manager onto a block. */

import { isWebKitGtk } from '@/lib/platform'

/** Marks the block a file held over it goes to, at rest or being written in. */
export const FILE_DROP_RING = 'ring-2 ring-ring bg-ring/5'

/** Marks the drag of a picture of the page. */
const OWN_PICTURE_TYPE = 'application/x-agaric-picture'

/**
 * Take a picture of the page nowhere in the window: Chromium gives it as a file too, so the line it
 * is let go on would attach it again. It can still be dragged out to another program: only a drag that
 * has the file is marked, as WebKitGTK leaves the picture out of one that the page puts data in.
 */
export function refuseOwnPictures(): void {
  window.addEventListener('dragstart', (e) => {
    if (e.target instanceof HTMLImageElement && e.dataTransfer?.files.length)
      e.dataTransfer.setData(OWN_PICTURE_TYPE, 'true')
  })
  window.addEventListener(
    'dragover',
    (e) => {
      if (e.dataTransfer?.types.includes(OWN_PICTURE_TYPE) !== true) return
      e.preventDefault()
      e.stopImmediatePropagation()
      e.dataTransfer.dropEffect = 'none'
    },
    { capture: true },
  )
}

/**
 * Whether a drag carries files: its types are all a `dragover` may read of it. WebKitGTK names
 * files as addresses, and a link as an address and text.
 */
export function carriesFiles({ types }: DataTransfer): boolean {
  if (types.includes('Files')) return true
  return isWebKitGtk() && types.includes('text/uri-list') && !types.includes('text/plain')
}
