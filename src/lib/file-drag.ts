/** Files dragged from the file manager onto a block. */

/** Marks the block a file held over it goes to, at rest or being written in. */
export const FILE_DROP_RING = 'ring-2 ring-ring bg-ring/5'

/** Whether a drag carries files: its types are all a `dragover` may read of it. */
export function carriesFiles(data: DataTransfer): boolean {
  return data.types.includes('Files')
}
