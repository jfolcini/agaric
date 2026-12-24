/**
 * Tauri mock handlers -- Tag attach/detach and tag queries.
 *
 * Split out of the former monolithic `handlers.ts`. Every handler
 * body below is UNCHANGED from the original -- only relocated. Shared
 * mutable mock state (`blocks`, `opLog`, `properties`, ...) and cross-domain
 * helpers come from `./shared` / `@/lib/tauri-mock/seed`, the single source
 * every domain module reads and writes -- there is no per-domain copy of any
 * store.
 */

import type { BlockRow, OpRef } from '@/lib/bindings'
import { dashedTagName, tagOfPageTitle, tagPageTitle } from '@/lib/name-tokens'
import { compareUtf8Bytes, foldAsciiUppercase } from '@/lib/sqlite-collation'
import {
  type TagExprNode,
  type TypedHandlers,
  assertTagFilterWithinCap,
  createPageInSpace,
  invalidOperationRejection,
  notFoundRejection,
  ownerSpaceOf,
  pageRequestLimit,
  refInclusiveTags,
  reservedTagPageTitle,
  validationRejection,
  readActiveSpaceScope,
  BLOCK_TAG_CAP,
  inheritedTagIds,
} from '@/lib/tauri-mock/handlers/shared'
import { importTagPageTitle } from '@/lib/tauri-mock/names'
import { blockTags, blocks, properties, pushOp } from '@/lib/tauri-mock/seed'

// ---------------------------------------------------------------------------
// Tag inheritance (`block_tag_inherited`)
// ---------------------------------------------------------------------------

/** Backend `MAX_TAGS_PREFIX` (`tag_query::query`): the validated prefix-scan page. */
const MAX_TAGS_PREFIX = 200

interface TagCacheRow {
  tag_id: string
  name: string
  usage_count: number
  updated_at: string
}

/**
 * What `tags_cache` holds, in `ORDER BY name` — SQLite's BINARY collation, so
 * a plain code-unit compare (`Zed` before `apple`). One row per live tag block
 * with content (`DESIRED_TAGS_SQL`); `usage_count` is the number of LIVE
 * holders. The name slot is `UNIQUE (space_id, name)` (migration 0121),
 * so the same name in two spaces is two rows. A holder is a live block of the
 * tag's space carrying it attached or inline (`refInclusiveTags`), and not a
 * template page or a block on one: the tag's page leaves those out, and the
 * count is the badge on its list. The backend
 * also de-duplicates the cache by normalized name within a space; no fixture
 * seeds two tags of one space that share a fold (`create_block` resolves to the
 * existing one), so that is not modelled here.
 */
function tagCacheRows(): TagCacheRow[] {
  const usage = new Map<string, number>()
  for (const holder of blocks.values()) {
    if (holder['deleted_at']) continue
    if (properties.get(holder['page_id'] as string)?.get('template')?.['value_text'] === 'true')
      continue
    for (const tagId of refInclusiveTags(holder['id'] as string)) {
      const tag = blocks.get(tagId)
      if (tag && ownerSpaceOf(tag) !== ownerSpaceOf(holder)) continue
      usage.set(tagId, (usage.get(tagId) ?? 0) + 1)
    }
  }
  const rows: TagCacheRow[] = []
  for (const b of blocks.values()) {
    if (b['block_type'] !== 'tag' || b['deleted_at'] || b['content'] == null) continue
    const tagId = b['id'] as string
    rows.push({
      tag_id: tagId,
      name: b['content'] as string,
      usage_count: usage.get(tagId) ?? 0,
      updated_at: new Date().toISOString(),
    })
  }
  rows.sort((x, y) => compareUtf8Bytes(x.name, y.name))
  return rows
}

/**
 * Faithful twin of `tag_query::eval_tag_query`. A block holds a tag
 * through `block_tags`, through a content ref (`block_tag_refs`, which the
 * mock does not populate) and, with `includeInherited`, through
 * `block_tag_inherited`. `Prefix` resolves through `tags_cache`, i.e. only
 * `block_type = 'tag'` blocks with content, matched case-insensitively.
 * `Not` is the complement over EVERY live block — pages and tag blocks
 * included — because it compiles to `b.id NOT IN (<inner>)`. The projection
 * applies the space scope and `blockType`, then orders `b.id ASC`.
 */
function evalTagQuery(
  cmd: 'query_by_tags',
  expr: TagExprNode,
  a: Record<string, unknown>,
): { items: Record<string, unknown>[]; next_cursor: null; has_more: false; total_count: null } {
  const includeInherited = Boolean(a['includeInherited'])
  const blockType = (a['blockType'] as string | null) ?? null
  const spaceId = readActiveSpaceScope(cmd, a)

  const prefixTagIds = (prefix: string): Set<string> => {
    const lp = foldAsciiUppercase(prefix)
    const ids = new Set<string>()
    for (const [, b] of blocks) {
      if (
        b['block_type'] === 'tag' &&
        !b['deleted_at'] &&
        typeof b['content'] === 'string' &&
        foldAsciiUppercase(b['content'] as string).startsWith(lp)
      ) {
        ids.add(b['id'] as string)
      }
    }
    return ids
  }
  const tagsOf = (blockId: string): Set<string> => {
    const held = refInclusiveTags(blockId)
    if (!includeInherited) return held
    const all = new Set(held)
    for (const t of inheritedTagIds(blockId)) all.add(t)
    return all
  }
  const matches = (blockId: string, node: TagExprNode): boolean => {
    switch (node.type) {
      case 'Tag': {
        return tagsOf(blockId).has(node.value)
      }
      case 'Prefix': {
        const wanted = prefixTagIds(node.value)
        for (const t of tagsOf(blockId)) if (wanted.has(t)) return true
        return false
      }
      case 'And': {
        // `And([])` resolves to the EMPTY set on the backend, not to every block.
        return node.value.length > 0 && node.value.every((child) => matches(blockId, child))
      }
      case 'Or': {
        return node.value.some((child) => matches(blockId, child))
      }
      case 'Not': {
        return !matches(blockId, node.value)
      }
    }
  }

  const items = [...blocks.values()].filter((b) => {
    if (b['deleted_at']) return false
    if (blockType !== null && b['block_type'] !== blockType) return false
    if (ownerSpaceOf(b) !== spaceId) return false
    return matches(b['id'] as string, expr)
  })
  items.sort((x, y) => String(x['id']).localeCompare(String(y['id'])))
  return { items, next_cursor: null, has_more: false, total_count: null }
}

/** The live block `id` names, or the `not_found` both tag commands refuse with. */
function liveBlock(id: string): Record<string, unknown> {
  const b = blocks.get(id)
  if (!b || b['deleted_at'] != null) throw notFoundRejection(`block '${id}' (not found or deleted)`)
  return b
}

/**
 * The live `tag` block `id` names, as `add_tag_in_tx` / `ensure_tag_block_in_tx`
 * require of a tag target: `not_found` when absent or trashed, `invalid_operation`
 * when it is any other block type.
 */
function liveTagBlock(id: string): Record<string, unknown> {
  const b = blocks.get(id)
  if (!b || b['deleted_at'] != null) {
    throw notFoundRejection(`tag block '${id}' (not found or deleted)`)
  }
  if (b['block_type'] !== 'tag') {
    throw invalidOperationRejection(
      `block '${id}' has block_type '${String(b['block_type'])}', expected 'tag'`,
    )
  }
  return b
}

/** `resolve_block_space`: the block's own `space_id`, else its page's. */
function blockSpaceOf(b: Record<string, unknown>): string | null {
  const page = blocks.get((b['page_id'] as string | null) ?? '')
  return (
    (b['space_id'] as string | null | undefined) ??
    (page?.['space_id'] as string | null | undefined) ??
    null
  )
}

export const tagsHandlers = {
  // The refusals `add_tag_in_tx` raises, in its order.
  add_tag: (args) => {
    const a = args as Record<string, unknown>
    const blockId = a['blockId'] as string
    const tagId = a['tagId'] as string
    if (blockId === tagId) throw invalidOperationRejection('a block cannot tag itself')
    const block = liveBlock(blockId)
    const tag = liveTagBlock(tagId)
    // An orphan tag is adopted into a spaced block's space by the backend;
    // the mock leaves it unspaced, which only the space readers can see.
    const blockSpace = blockSpaceOf(block)
    const tagSpace = blockSpaceOf(tag)
    if (blockSpace !== tagSpace && !(blockSpace !== null && tagSpace === null)) {
      throw validationRejection(
        `cross-space tag: block '${blockId}' (space ${blockSpace}) cannot use tag '${tagId}' (space ${tagSpace})`,
      )
    }
    if (blockTags.get(blockId)?.has(tagId)) throw invalidOperationRejection('tag already applied')
    if (!blockTags.has(blockId)) blockTags.set(blockId, new Set())
    blockTags.get(blockId)?.add(tagId)
    const op = pushOp('add_tag', { block_id: blockId, tag_id: tagId })
    return { block_id: blockId, tag_id: tagId, op_refs: [{ device_id: op.device_id, seq: op.seq }] }
  },

  remove_tag: (args) => {
    const a = args as Record<string, unknown>
    const blockId = a['blockId'] as string
    const tagId = a['tagId'] as string
    liveBlock(blockId)
    if (!blockTags.get(blockId)?.delete(tagId)) throw notFoundRejection('tag association')
    const op = pushOp('remove_tag', { block_id: blockId, tag_id: tagId })
    return { block_id: blockId, tag_id: tagId, op_refs: [{ device_id: op.device_id, seq: op.seq }] }
  },

  // #81 / bulk add one tag to N blocks. The tag must be a live `tag` block
  // (`ensure_tag_block_in_tx`); lenient skip of missing / deleted / self /
  // already-tagged blocks; returns the count newly tagged and the ops' refs.
  add_tags_by_ids: (args) => {
    const a = args as Record<string, unknown>
    const inputIds = (a['blockIds'] as string[]) ?? []
    const tagId = a['tagId'] as string
    if (inputIds.length === 0) {
      throw validationRejection('block_ids list cannot be empty')
    }
    liveTagBlock(tagId)
    const op_refs: OpRef[] = []
    for (const blockId of inputIds) {
      const b = blocks.get(blockId)
      if (!b || b['deleted_at'] || blockId === tagId) continue
      if (!blockTags.has(blockId)) blockTags.set(blockId, new Set())
      const tags = blockTags.get(blockId)
      if (tags?.has(tagId)) continue
      tags?.add(tagId)
      const { device_id, seq } = pushOp('add_tag', { block_id: blockId, tag_id: tagId })
      op_refs.push({ device_id, seq })
    }
    return { tagged: op_refs.length, op_refs }
  },

  // `query_by_tags` evaluates the expression `query_by_tags_inner` builds:
  // every tag id a `Tag` leaf, every prefix a `Prefix` leaf, then `and` →
  // `And`, `not` → `Not(Or(...))`, anything else → `Or`; no leaves at all
  // short-circuits to an empty page.
  query_by_tags: (args) => {
    const a = args as Record<string, unknown>
    assertTagFilterWithinCap(a['tagIds'] as string[] | null)
    const leaves: TagExprNode[] = [
      ...((a['tagIds'] as string[] | null) ?? []).map((value): TagExprNode => ({
        type: 'Tag',
        value,
      })),
      ...((a['prefixes'] as string[] | null) ?? []).map((value): TagExprNode => ({
        type: 'Prefix',
        value,
      })),
    ]
    if (leaves.length === 0) {
      return { items: [], next_cursor: null, has_more: false, total_count: null }
    }
    // `PageRequest::new` refuses the limit after that short-circuit and before
    // any query runs; the mock then serves every match on one page.
    pageRequestLimit(a['limit'])
    const mode = (a['mode'] as string) ?? 'or'
    const expr: TagExprNode =
      mode === 'and'
        ? { type: 'And', value: leaves }
        : mode === 'not'
          ? { type: 'Not', value: { type: 'Or', value: leaves } }
          : { type: 'Or', value: leaves }
    return evalTagQuery('query_by_tags', expr, a)
  },

  // `tags_cache` prefix scan over one space's tags: `name LIKE ?1 ESCAPE '\\'
  // ORDER BY name LIMIT ?3` (`tag_query::list_tags_by_prefix`). LIKE folds
  // ASCII case, the prefix is a literal (`escape_like`), the limit is validated
  // to `[1, MAX_TAGS_PREFIX]` and defaults to the cap, and splices the
  // exact (case-insensitive) match into name order when the LIMIT page left it
  // out. The space filter is `list_all_tags_in_space`'s.
  list_tags_by_prefix: (args) => {
    const a = args as Record<string, unknown>
    const spaceId = readActiveSpaceScope('list_tags_by_prefix', a)
    const prefix = (a['prefix'] as string | undefined) ?? ''
    const limit = (a['limit'] as number | null | undefined) ?? null
    if (limit !== null && (limit < 1 || limit > MAX_TAGS_PREFIX)) {
      throw validationRejection(
        `list_tags_by_prefix limit must be in [1, ${MAX_TAGS_PREFIX}]; got ${limit}`,
      )
    }
    const effectiveLimit = limit ?? MAX_TAGS_PREFIX
    const asciiFolded = foldAsciiUppercase(prefix)
    const cache = tagCacheRows().filter((r) => blocks.get(r.tag_id)?.['space_id'] === spaceId)
    const rows = cache
      .filter((r) => foldAsciiUppercase(r.name).startsWith(asciiFolded))
      .slice(0, effectiveLimit)
    if (prefix !== '') {
      // The exact match keeps `toLowerCase`: the backend falls back from the
      // ASCII-only NOCASE index to `normalize_tag_name`'s full-Unicode fold,
      // so a non-ASCII case-variant resolves here too.
      const folded = prefix.toLowerCase()
      // `cache` is in BINARY name order, so the first fold-equal row is the
      // one `exact_match_nocase`'s `ORDER BY name LIMIT 1` picks.
      const exact = cache.find((r) => r.name.toLowerCase() === folded)
      if (exact && !rows.some((r) => r.tag_id === exact.tag_id)) {
        if (rows.length >= effectiveLimit) rows.pop()
        const at = rows.findIndex((r) => compareUtf8Bytes(r.name, exact.name) >= 0)
        rows.splice(at === -1 ? rows.length : at, 0, exact)
      }
    }
    return rows
  },

  // Every tag in the given space, `ORDER BY tc.name`. No pagination, no
  // clamp; bounded by the space's intrinsic tag count. The space
  // filter is the tag block's own `blocks.space_id` column (the SOLE source
  // of truth), NOT a retired `block_properties(key='space')` row;
  // the atomic create-tag path stamps it directly, so a freshly created tag
  // is returned here immediately and durably.
  list_all_tags_in_space: (args) => {
    const a = args as Record<string, unknown>
    const spaceId = readActiveSpaceScope('list_all_tags_in_space', a)
    return tagCacheRows().filter((r) => blocks.get(r.tag_id)?.['space_id'] === spaceId)
  },

  // `ORDER BY tag_id`, not insertion order. `blockTags` is a `Set`, so
  // spreading it yields the order the `add_tag` ops ran, where the backend
  // (`tag_query::list_tags_for_block`) sorts. Tag ids are ULIDs (uppercase
  // base32), so a plain lexical sort matches SQLite's BINARY collation.
  //
  // The `BLOCK_TAG_CAP` truncation is the same statement's `LIMIT 1001` +
  // `rows.truncate(1000)`. The backend applies it to BOTH tag readers, so this
  // one caps as well as `list_inherited_tags_for_block` does.
  list_tags_for_block: (args) => {
    const a = args as Record<string, unknown>
    const blockId = a['blockId'] as string
    const tagSet = blockTags.get(blockId)
    if (!tagSet || tagSet.size === 0) return []
    return [...tagSet].toSorted().slice(0, BLOCK_TAG_CAP)
  },

  // `list_block_tags_in_page_inner`: the live tags attached to the page's live
  // blocks, the page aside, `ORDER BY block_id, tag_id`.
  list_block_tags_in_page: (args) => {
    const pageId = (args as Record<string, unknown>)['pageId'] as string
    if (pageId.trim().length === 0) throw validationRejection('page_id must not be empty')
    return [...blocks.values()]
      .filter((b) => b['page_id'] === pageId && b['id'] !== pageId && !b['deleted_at'])
      .map((b) => b['id'] as string)
      .toSorted()
      .flatMap((blockId) =>
        [...(blockTags.get(blockId) ?? [])]
          .filter((tagId) => blocks.has(tagId) && !blocks.get(tagId)?.['deleted_at'])
          .toSorted()
          .map((tagId) => ({ block_id: blockId, tag_id: tagId })),
      )
  },

  // Inherited (DERIVED) tag ids, computed from the parent
  // chain by {@link inheritedTagIds}. Returns ONLY inherited tags: a direct tag
  // the block itself holds is `list_tags_for_block`'s answer, not this one
  // (the disjointness contract) — but a tag held BOTH directly and by an
  // ancestor appears in BOTH lists, and nothing here suppresses that: the walk
  // starts at the block's PARENT and only ever reads ancestors' direct tags, so
  // the block's own `block_tags` row is never consulted either to add or to
  // subtract. (An earlier version of this comment described a "filter below" on
  // the ancestor's direct tags; there is no filter — the starting point is the
  // whole mechanism.)
  list_inherited_tags_for_block: (args) => {
    const a = args as Record<string, unknown>
    return inheritedTagIds(a['blockId'] as string)
  },

  // `create_tag_page_inner`: the page titled `Tag/<name>` of the live
  // tag's space, the one already holding that title or a new one.
  create_tag_page: (args) => {
    const tagId = (args as Record<string, unknown>)['tagId'] as string
    const tag = blocks.get(tagId)
    const spaceId = tag?.['space_id']
    if (
      tag === undefined ||
      tag['block_type'] !== 'tag' ||
      tag['deleted_at'] != null ||
      typeof tag['content'] !== 'string' ||
      typeof spaceId !== 'string'
    ) {
      throw notFoundRejection(`tag '${tagId}' (not found or deleted)`)
    }
    const pageId = createPageInSpace(null, tagPageTitle(tag['content']), spaceId, true)
    return { ...blocks.get(pageId) } as BlockRow
  },

  // `create_tag_page_titled_inner`: the page a `[[Tag/x]]` link names,
  // its tag found or made first and a spaced name dashed, as an import names
  // them (`importTagPageTitle`). A title naming no tag is refused.
  create_tag_page_titled: (args) => {
    const a = args as Record<string, unknown>
    const title = a['title'] as string
    const spaceId = a['spaceId'] as string
    if (dashedTagName(tagOfPageTitle(title) ?? '') === '') throw reservedTagPageTitle(title)
    const tagged = importTagPageTitle(title, spaceId, [])
    const pageId = createPageInSpace(null, tagged.title, spaceId, true)
    return { ...blocks.get(pageId) } as BlockRow
  },
} satisfies Pick<
  TypedHandlers,
  | 'create_tag_page'
  | 'create_tag_page_titled'
  | 'add_tag'
  | 'remove_tag'
  | 'add_tags_by_ids'
  | 'query_by_tags'
  | 'list_tags_by_prefix'
  | 'list_all_tags_in_space'
  | 'list_tags_for_block'
  | 'list_block_tags_in_page'
  | 'list_inherited_tags_for_block'
>
