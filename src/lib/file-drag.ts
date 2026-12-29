/** Files dragged from the file manager onto a block. */

import { isWebKitGtk } from '@/lib/platform'

/** Marks the block a file held over it goes to, at rest or being written in. */
export const FILE_DROP_RING = 'ring-2 ring-ring bg-ring/5'

/**
 * Whether a drag carries files: its types are all a `dragover` may read of it. WebKitGTK names
 * files as addresses, and a link as an address and text.
 */
export function carriesFiles({ types }: DataTransfer): boolean {
  if (types.includes('Files')) return true
  return isWebKitGtk() && types.includes('text/uri-list') && !types.includes('text/plain')
}
