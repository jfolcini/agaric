/**
 * The block a typed `[[Page#anchor]]` names on its page, as import's
 * `anchor_block` (`src-tauri/src/commands/pages/markdown_import_anchors.rs`) finds it: for
 * `^ULID` the block of that id, else the first block in document order whose
 * first line is an ATX heading of the anchor's text, compared case- and
 * whitespace-insensitively. `reference-tokens.vectors.json`'s `headingAnchors`
 * rows pin the comparison to Rust's. An Obsidian `^name` (not a ULID) never
 * names a block when typed: import drops those markers, so no block keeps one.
 */

import { Heading } from 'lucide-react'

import type { PickerItem } from '@/editor/SuggestionList'
import { unwrap } from '@/lib/app-error'
import { type BlockRow, commands } from '@/lib/bindings'
import { blockFirstLineOr } from '@/lib/block-title'
import { logger } from '@/lib/logger'
import { requireActiveScope } from '@/lib/space-scope'
import { buildFlatTree } from '@/lib/tree-utils'
import { shownTitle } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

/** Rust's `char::is_whitespace`, which its `trim` and `split_whitespace` read. */
const SPACE_RUN = /\p{White_Space}+/u

/** `obsidian_heading_text`: the text of `content`'s first line when it is an ATX heading. */
function headingText(content: string): string | undefined {
  const line = content.split('\n')[0] ?? ''
  const heading = /^#{1,6}[ \t](.*)$/su.exec(line.replace(/^\p{White_Space}+/u, ''))
  const text = heading?.[1]?.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '')
  return text === '' ? undefined : text
}

/** `normalize_heading_anchor`. */
function normalizeHeadingAnchor(s: string): string {
  return s
    .split(SPACE_RUN)
    .filter((word) => word !== '')
    .join(' ')
    .toLowerCase()
}

/** The block `anchor` names among `blocks`, the subtree of page `pageId`. */
export function anchorBlockIn(
  blocks: BlockRow[],
  pageId: string,
  anchor: string,
): string | undefined {
  const ordered = buildFlatTree(blocks, pageId)
  if (anchor.startsWith('^') && anchor.length > 1) {
    return ordered.find((block) => block.id === anchor.slice(1))?.id
  }
  const key = normalizeHeadingAnchor(anchor)
  return ordered.find((block) => {
    const text = headingText(block.content ?? '')
    return text !== undefined && normalizeHeadingAnchor(text) === key
  })?.id
}

/** The headings among `blocks`, the subtree of page `pageId`, whose text holds `text`, in page order. */
export function headingItems(blocks: BlockRow[], pageId: string, text: string): PickerItem[] {
  const wanted = normalizeHeadingAnchor(text)
  return buildFlatTree(blocks, pageId).flatMap((block) => {
    if (headingText(block.content ?? '') === undefined) return []
    const label = shownTitle(blockFirstLineOr(block.content))
    if (!normalizeHeadingAnchor(label).includes(wanted)) return []
    return [{ id: block.id, label, icon: Heading, isBlock: true }]
  })
}

async function pageBlocks(pageId: string): Promise<BlockRow[]> {
  const spaceId = useSpaceStore.getState().currentSpaceId
  if (spaceId === null) return []
  return unwrap(await commands.loadPageSubtree(pageId, requireActiveScope(spaceId))).blocks
}

/** The `[[Page#` picker's rows: the headings of page `pageId` that hold `text`. */
export async function searchHeadings(pageId: string, text: string): Promise<PickerItem[]> {
  return headingItems(await pageBlocks(pageId), pageId, text)
}

/** The block `anchor` names on page `pageId` in the active space; none when the page cannot load. */
export async function findAnchorBlock(pageId: string, anchor: string): Promise<string | undefined> {
  try {
    return anchorBlockIn(await pageBlocks(pageId), pageId, anchor)
  } catch (err) {
    logger.warn('anchor-block', 'could not load the page an anchor names', { pageId }, err)
    return undefined
  }
}

/** The `[[` picker's anchor lookups for an editor whose own page is `ownPage()`. */
export function pageAnchors(ownPage: () => string | null) {
  return {
    findAnchor: async (pageId: string | undefined, anchor: string) => {
      const page = pageId ?? ownPage()
      return page === null ? undefined : findAnchorBlock(page, anchor)
    },
    searchHeadings: async (pageId: string | undefined, text: string) => {
      const page = pageId ?? ownPage()
      return page === null ? [] : searchHeadings(page, text)
    },
  }
}
