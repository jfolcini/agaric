import type { BlockRow } from '@/lib/bindings'

/** Matches [[ULID]] (labelled or not, #5160 D9), #[ULID], and ((ULID)) refs inside block content. */
const ULID_REF_RE = /(?:\[\[|#\[|\(\()([0-9A-Z]{26})(?:\\?\|[^\]\n]*)?(?:\]\]|\]|\)\))/g

/** Extract all ULID references from a string. */
export function extractUlidRefs(text: string): string[] {
  const ids: string[] = []
  let m: RegExpExecArray | null
  while ((m = ULID_REF_RE.exec(text)) !== null) {
    const id = m[1] as string
    ids.push(id)
  }
  return ids
}

/**
 * Build a deduped list of block IDs to resolve titles for: every
 * non-null `page_id` plus every inline ULID reference found in content.
 */
export function collectResolveIds(blocks: BlockRow[]): string[] {
  const pageIds = blocks.map((b) => b.page_id).filter((id): id is string => id != null)
  const contentRefs = blocks.flatMap((b) => (b.content ? extractUlidRefs(b.content) : []))
  return [...new Set([...pageIds, ...contentRefs])]
}
