/**
 * Tauri mock — the defaults a tag gives (`commands/tag_defaults.rs`): a
 * command that tags a block writes, in its own undo, the value the tag gives
 * under each key the block lacks.
 */

import type { OpRef } from '@/lib/bindings'
import { compareUtf8Bytes, foldAsciiUppercase } from '@/lib/sqlite-collation'
import { recordDefaultsGiven } from '@/lib/tauri-mock/change-feed'
import { coerce } from '@/lib/tauri-mock/coerce'
import { writePropertyRow } from '@/lib/tauri-mock/handlers/properties'
import {
  isQueryBlock,
  propertyDefinition,
  refInclusiveTags,
  TAG_REF_RE,
} from '@/lib/tauri-mock/handlers/shared'
import { ownerSpaceOf } from '@/lib/tauri-mock/link-index'
import { blocks, properties, todayDate } from '@/lib/tauri-mock/seed'

/** The commands that commit through `commit_with_tag_defaults`. */
const TAGGING_COMMANDS: ReadonlySet<string> = new Set([
  'add_tag',
  'add_tags_by_ids',
  'apply_page_source',
  'create_block',
  'create_blocks_batch',
  'create_page_in_space',
  'edit_block',
  'edit_blocks_batch',
  'flush_all_drafts',
  'flush_draft',
  'merge_blocks',
  'paste_blocks',
  'quick_capture_block',
  'split_block',
])

interface Giver {
  id: string
  name: string
  space: string | null
  defaults: [string, string][]
}

/** The live tags that give a default for a key they list, the most deeply nested first. */
function givers(): Giver[] {
  const found: Giver[] = []
  for (const [id, props] of properties) {
    const text = props.get('tag_defaults')?.['value_text']
    const listed = props.get('tag_properties')?.['value_list']
    const tag = blocks.get(id)
    if (typeof text !== 'string' || !Array.isArray(listed) || tag?.['block_type'] !== 'tag')
      continue
    if (tag['deleted_at'] != null) continue
    const defaults = Object.entries(JSON.parse(text) as Record<string, string>)
      .filter(([key]) => listed.includes(key))
      .toSorted(([a], [b]) => compareUtf8Bytes(a, b))
    found.push({ id, name: tag['content'] as string, space: ownerSpaceOf(tag), defaults })
  }
  return found.toSorted(
    (a, b) =>
      b.name.length - a.name.length ||
      compareUtf8Bytes(a.name, b.name) ||
      compareUtf8Bytes(a.id, b.id),
  )
}

function gives(giver: Giver, tagIds: ReadonlySet<string>): boolean {
  const nested = foldAsciiUppercase(`${giver.name}/`)
  return [...tagIds].some((id) => {
    const tag = blocks.get(id)
    return (
      id === giver.id ||
      (tag !== undefined &&
        ownerSpaceOf(tag) === giver.space &&
        foldAsciiUppercase(tag['content'] as string).startsWith(nested))
    )
  })
}

/** Whether a tag's values are set on `block`: `taggedBlockIds`' rule, less the journal template. */
function takesDefaults(block: Record<string, unknown>): boolean {
  const page = properties.get(block['page_id'] as string)
  return (
    (block['block_type'] === 'page' || block['block_type'] === 'content') &&
    block['deleted_at'] == null &&
    page?.get('template')?.['value_text'] !== 'true' &&
    page?.get('journal-template')?.['value_text'] !== 'true' &&
    !properties.get(block['id'] as string)?.has('saved_view') &&
    !isQueryBlock(block['content'])
  )
}

/** Write `text` under `key` as its definition takes it, or answer null when it takes none. */
function writeDefault(
  blockId: string,
  key: string,
  text: string,
  space: string | null,
): OpRef | null {
  const def = propertyDefinition(space, key)
  const type = (def?.['value_type'] as string | undefined) ?? 'text'
  if (def?.['multiple'] === true || type === 'ref') return null
  const value = coerce(type === 'date' && text === 'today' ? todayDate() : text, type)
  const options = def?.['options']
  if (value === null) return null
  if (type === 'select' && typeof options === 'string') {
    if (!(JSON.parse(options) as string[]).includes(text)) return null
  }
  const slot =
    typeof value === 'number'
      ? { value_num: value }
      : typeof value === 'boolean'
        ? { value_bool: value ? 1 : 0 }
        : type === 'date' || type === 'datetime'
          ? { value_date: value }
          : { value_text: value }
  const op = writePropertyRow(blockId, key, slot)
  return { device_id: op.device_id, seq: op.seq }
}

/** The block a split or a merge gives another's text, and the tags that text had. */
function movedTags(command: string, args: unknown): [string, Set<string>][] {
  const request = (args as { request?: Record<string, string> } | undefined)?.request
  const taker = { split_block: request?.['newBlockId'], merge_blocks: request?.['intoId'] }[command]
  const source = blocks.get(request?.['blockId'] ?? '')
  if (taker === undefined || source === undefined) return []
  const text = (source['content'] as string | null) ?? ''
  return [[taker, new Set([...text.matchAll(TAG_REF_RE)].map(([, tag]) => tag as string))]]
}

/** Run `command`'s handler, then give the blocks it tagged their tags' defaults. */
export function withTagDefaults(command: string, args: unknown, run: () => unknown): unknown {
  const all = TAGGING_COMMANDS.has(command) ? givers() : []
  if (all.length === 0) return run()
  const before = new Map([...blocks.keys()].map((id) => [id, refInclusiveTags(id)]))
  for (const [id, tags] of movedTags(command, args))
    before.set(id, new Set([...(before.get(id) ?? []), ...tags]))
  const response = run()
  const refs: OpRef[] = []
  for (const id of [...blocks.keys()].toSorted(compareUtf8Bytes)) {
    const block = blocks.get(id)
    if (!block || !takesDefaults(block)) continue
    const had = before.get(id) ?? new Set<string>()
    const now = refInclusiveTags(id)
    const written = refs.length
    // The nearest tag's default stands for its key, even one that does not fit.
    const settled = new Set(properties.get(id)?.keys())
    for (const giver of all.filter((g) => gives(g, now) && !gives(g, had))) {
      for (const [key, text] of giver.defaults) {
        if (settled.has(key)) continue
        settled.add(key)
        const ref = writeDefault(id, key, text, giver.space)
        if (ref) refs.push(ref)
      }
    }
    if (refs.length > written) recordDefaultsGiven([id])
  }
  const answer = response as { op_refs?: OpRef[] } | null
  return refs.length > 0 && answer?.op_refs
    ? { ...answer, op_refs: [...answer.op_refs, ...refs] }
    : response
}
