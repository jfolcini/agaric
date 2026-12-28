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
 * The block to paste `text` below, with the caret at the end of `blockId`, where that is not
 * `blockId`: the same paste again goes after the last one, not into it.
 */
export function pasteAgainBelow(text: string, blockId: string): string | null {
  return lastNested?.last === blockId && lastNested.text === text ? lastNested.top : null
}
