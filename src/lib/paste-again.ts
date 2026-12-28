/**
 * The last paste that ended in a block nested under another it made: what was pasted, that last
 * block, where the caret is left, and the block at the paste's own level it is under.
 */
let lastNested: { text: string; last: string; top: string } | null = null

/** `text` was pasted as blocks, the last of them `last` in the outline of `top`. */
export function rememberPaste(text: string, last: string, top: string): void {
  lastNested = last === top ? null : { text, last, top }
}

/**
 * The block of `rows`, the page in document order, to paste `text` below, with the caret at the
 * end of `blockId`, where that is not `blockId`: the same paste again goes after the last one,
 * not into it, while `blockId` still ends that one.
 */
export function pasteAgainBelow(
  text: string,
  blockId: string | null,
  rows: readonly { id: string; depth: number }[],
): string | null {
  if (lastNested?.last !== blockId || lastNested.text !== text) return null
  const { top } = lastNested
  const first = rows.findIndex(({ id }) => id === top)
  const depth = rows[first]?.depth ?? 0
  const end = rows.findIndex((row, i) => i > first && row.depth <= depth)
  return first !== -1 && rows.at(end === -1 ? -1 : end - 1)?.id === blockId ? top : null
}
