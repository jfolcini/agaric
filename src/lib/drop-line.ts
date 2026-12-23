/**
 * The line where a dragged block will land, in block mode and in page mode.
 * Blue, not `--ring`: that is ink in the default theme, and an ink line reads as a divider.
 */
export const DROP_LINE_CLASS =
  'drop-indicator h-[5px] rounded-full bg-(--accent-blue) ring-2 ring-(--accent-blue)/20'

/** The row the line belongs to. */
export const DROP_ROW_CLASS = 'bg-(--accent-blue)/5'

/** The indent guide of the depth the block will land at. */
export const DROP_GUIDE_CLASS = 'w-0.5 bg-(--accent-blue)/70'
