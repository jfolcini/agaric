/**
 * How tall a row that was never drawn will be, read from its Markdown: what
 * `SortableBlockWrapper` gives its placeholder, so that a page is about as long before it has
 * been scrolled through as after, and End lands on its last block.
 */

/** Characters on a line of the reading column (`max-w-reading`). */
const LINE = 84
/** The room a character takes in a view narrower than the column, line ends included. */
const CHARACTER_PX = 8.2
/** What the view keeps free on both sides of the text. */
const SIDES_PX = 64
/** `--indent-width`, which each level takes from the line. */
const INDENT_PX = 24

/** A heading's letters are larger than the text's, and it has room above it. */
const HEADING_LINES = 1.6
/** A table's row has padding of its own. */
const TABLE_ROW_LINES = 1.4
/** The frame and the bar of a code block. */
const CODE_FRAME_LINES = 2

export function estimatedLines(content: string, viewWidth: number, depth: number): number {
  const perLine = Math.max(
    1,
    Math.min(LINE, (viewWidth - SIDES_PX) / CHARACTER_PX) - (depth * INDENT_PX) / CHARACTER_PX,
  )
  let lines = 0
  let inCode = false
  for (const line of content.split('\n')) {
    if (line.startsWith('```')) {
      inCode = !inCode
      if (inCode) lines += CODE_FRAME_LINES
    } else if (inCode) {
      lines += 1
    } else if (line.startsWith('|')) {
      // The rule under the head is no row.
      if (!/^[|\s:-]+$/.test(line)) lines += TABLE_ROW_LINES
    } else {
      // A link shows its words, not its address.
      const shown = line.replaceAll(/\]\([^)]*\)/g, ']').length
      const wrapped = Math.max(1, Math.ceil(shown / perLine))
      lines += /^#{1,6} /.test(line) ? wrapped * HEADING_LINES : wrapped
    }
  }
  return lines
}

/**
 * The height of a row of `content` in the view as it is, in the text's own measures. The sidebar
 * and the side pane take their room from the view, not from the window.
 */
export function estimatedRowHeight(content: string | null, depth: number): string {
  const viewWidth = document.getElementById('main-content')?.clientWidth ?? window.innerWidth
  const lines = estimatedLines(content ?? '', viewWidth, depth)
  return `calc(var(--block-first-line) * ${lines} + 2 * var(--block-pad))`
}
