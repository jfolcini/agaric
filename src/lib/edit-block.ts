import { commands } from '@/lib/bindings'

/**
 * What a new text of a block was made from. `base` is the old text it was
 * computed from: another write that landed since is kept, unless both changed
 * the same words. `replaceAll` overwrites whatever the block holds, for a text
 * the user gave whole, as a new name or an old version is.
 */
export type EditFrom = { base: string } | { replaceAll: true }

/** A save of a block no one gave the text of before overwrites it. */
export const editFrom = (base: string | null): EditFrom =>
  base === null ? { replaceAll: true } : { base }

/** The `edit_block` command, saying what `toText` was made from. */
export function editBlock(
  blockId: string,
  toText: string,
  from: EditFrom,
): ReturnType<typeof commands.editBlock> {
  // oxlint-disable-next-line eslint/no-restricted-properties -- the one place the rule sends callers to
  return commands.editBlock(blockId, toText, 'base' in from ? from.base : null)
}
