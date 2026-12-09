/**
 * #7343 — the mock's History lists a purge in the space its op records and in
 * no other, and a purge that records none in every space.
 *
 * Not a conformance fixture: the harness holds one space, so
 * `query_history_purge.json` pins only "listed in its own space". The backend's
 * side of these two cases is `history_cmd_tests.rs` and
 * `pagination/tests.rs` (`global_history_keyset_5424`).
 */

import { beforeEach, describe, expect, it } from 'vitest'

import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, pushOp, seedBlocks } from '@/lib/tauri-mock/seed'

/** The block ids of the purges History › Purge lists in `spaceId`. */
function purgesListedIn(spaceId: string): string[] {
  const page = dispatch('list_page_history', {
    pageId: '__all__',
    opTypeFilter: 'purge_block',
    scope: { kind: 'active', space_id: spaceId },
    cursor: null,
    limit: 50,
  }) as { items: { payload: string }[] }
  return page.items.map((item) => (JSON.parse(item.payload) as { block_id: string }).block_id)
}

describe('History › Purge by space (#7343)', () => {
  beforeEach(() => {
    seedBlocks()
  })

  it('lists a purged page in its own space and in no other', () => {
    const pageId = dispatch('create_page_in_space', {
      parentId: null,
      content: 'Purged in Personal',
      spaceId: SEED_IDS.SPACE_PERSONAL,
    }) as string
    dispatch('delete_block', { blockId: pageId })
    dispatch('purge_block', { blockId: pageId })

    expect(purgesListedIn(SEED_IDS.SPACE_PERSONAL)).toEqual([pageId])
    expect(purgesListedIn(SEED_IDS.SPACE_WORK)).toEqual([])
  })

  it('lists a purge that records no space in every space', () => {
    // The payload a purge had before it carried a space.
    pushOp('purge_block', { block_id: 'PURGED_BEFORE_7343' })

    expect(purgesListedIn(SEED_IDS.SPACE_PERSONAL)).toEqual(['PURGED_BEFORE_7343'])
    expect(purgesListedIn(SEED_IDS.SPACE_WORK)).toEqual(['PURGED_BEFORE_7343'])
  })
})
