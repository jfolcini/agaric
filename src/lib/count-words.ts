/** The words in `text`, leaving out Markdown markers standing alone (`##`, `>`, `|`). */
export function countWords(text: string): number {
  return text.split(/\s/).filter((word) => /[\p{L}\p{M}\p{N}]/u.test(word)).length
}

/** The words of all `blocks`. */
export function countBlockWords(blocks: readonly { content: string | null }[]): number {
  return blocks.reduce((total, { content }) => total + countWords(content ?? ''), 0)
}
