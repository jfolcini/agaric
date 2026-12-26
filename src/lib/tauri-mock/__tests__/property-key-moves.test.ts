/** What `conformance/fixtures/property_key_moves_in_tags.json` drops: the ops answered, and another space. */

import { expect, it } from 'vitest'

import type { OpRef, PropertyRow } from '@/lib/bindings'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'

it('renames a key in the tags of its space alone, and undoing the ops takes them back', async () => {
  seedBlocks()
  const tagIn = async (space_id: string): Promise<string> => {
    const { id } = (await dispatch('create_block', {
      blockType: 'tag',
      content: 'shelf-7857',
      parentId: null,
      index: null,
      scope: { kind: 'active', space_id },
      blockId: null,
    })) as { id: string }
    const set = (key: string, value: object) =>
      dispatch('set_property', { blockId: id, key, value })
    await set('tag_properties', { value_list: ['stage'] })
    // `phase` was taken off the list, and its default stayed.
    await set('tag_defaults', { value_text: '{"phase":"old","stage":"draft"}' })
    return id
  }
  const rows = async (blockId: string) =>
    (await dispatch('get_properties', { blockId })) as PropertyRow[]
  const listed = async (blockId: string) =>
    (await rows(blockId)).find((row) => row.key === 'tag_properties')?.value_list
  const spaceId = SEED_IDS.SPACE_PERSONAL
  await dispatch('create_property_def', { spaceId, key: 'stage', valueType: 'text', options: null })
  const ours = await tagIn(spaceId)
  const theirs = await tagIn(SEED_IDS.SPACE_WORK)

  const args = { spaceId, oldKey: 'stage', newKey: 'phase' }
  const { op_refs } = (await dispatch('rename_property_key', args)) as { op_refs: OpRef[] }
  expect(await listed(ours)).toEqual(['phase'])
  expect((await rows(ours)).find((row) => row.key === 'tag_defaults')?.value_text).toBe(
    '{"phase":"draft"}',
  )
  expect(await listed(theirs)).toEqual(['stage'])
  await dispatch('undo_ops', { ops: op_refs.toReversed() })
  expect(await listed(ours)).toEqual(['stage'])
})
