/** What `conformance/fixtures/tag_defaults.json` drops: the ops a tagging command answers with. */

import { beforeEach, expect, it } from 'vitest'

import type { OpRef, PropertyRow } from '@/lib/bindings'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'

beforeEach(() => seedBlocks())

it('answers a tag with the ops of its defaults too, so undoing them takes back both', async () => {
  const scope = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
  const create = async (blockType: string, content: string, parentId: string | null) =>
    (
      (await dispatch('create_block', {
        blockType,
        content,
        parentId,
        index: null,
        scope,
        blockId: null,
      })) as {
        id: string
      }
    ).id
  const tagId = await create('tag', 'shelf-7857', null)
  const blockId = await create('content', 'Dune', SEED_IDS.PAGE_GETTING_STARTED)
  const set = (key: string, value: object) =>
    dispatch('set_property', { blockId: tagId, key, value })
  await set('tag_properties', { value_list: ['stage'] })
  await set('tag_defaults', { value_text: '{"stage":"draft"}' })
  const stage = async () =>
    ((await dispatch('get_properties', { blockId })) as PropertyRow[]).map((row) => row.value_text)

  const { op_refs } = (await dispatch('add_tag', { blockId, tagId })) as { op_refs: OpRef[] }
  expect(await stage()).toEqual(['draft'])
  await dispatch('undo_ops', { ops: op_refs.toReversed() })
  expect(await stage()).toEqual([])
})
