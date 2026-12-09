/**
 * #7343 — the mock's History lists a purge in the space its op records and in
 * no other, and a purge that records none in every space. #7394 — a page's own
 * History lists the blocks a purge records with that page.
 *
 * Not a conformance fixture: the harness holds one space, so
 * `query_history_purge.json` pins only "listed in its own space". The backend's
 * side of these two cases is `history_cmd_tests.rs` and
 * `pagination/tests.rs` (`global_history_keyset_5424`).
 */

import { beforeEach, describe, expect, it } from 'vitest'

import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, pushOp, seedBlocks } from '@/lib/tauri-mock/seed'

/** The block ids of the `opType` ops History lists in `spaceId`, newest first. */
function listedIn(spaceId: string, opType: string): string[] {
  const page = dispatch('list_page_history', {
    pageId: '__all__',
    opTypeFilter: opType,
    scope: { kind: 'active', space_id: spaceId },
    cursor: null,
    limit: 50,
  }) as { items: { payload: string }[] }
  return page.items.map((item) => (JSON.parse(item.payload) as { block_id: string }).block_id)
}

const purgesListedIn = (spaceId: string) => listedIn(spaceId, 'purge_block')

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

  it("lists the ops of a block purged with its page in the page's space and in no other", () => {
    const pageId = dispatch('create_page_in_space', {
      parentId: null,
      content: 'Purged with a child',
      spaceId: SEED_IDS.SPACE_PERSONAL,
    }) as string
    const child = dispatch('create_block', {
      blockType: 'content',
      content: 'purged child',
      parentId: pageId,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      blockId: null,
    }) as { id: string }
    dispatch('edit_block', { blockId: child.id, toText: 'purged child, edited' })
    dispatch('delete_block', { blockId: pageId })
    dispatch('purge_block', { blockId: pageId })

    expect(listedIn(SEED_IDS.SPACE_PERSONAL, 'edit_block')).toContain(child.id)
    expect(listedIn(SEED_IDS.SPACE_WORK, 'edit_block')).not.toContain(child.id)
  })

  it('lists a purge that records no space in every space', () => {
    // The payload a purge had before it carried a space.
    pushOp('purge_block', { block_id: 'PURGED_BEFORE_7343' })

    expect(purgesListedIn(SEED_IDS.SPACE_PERSONAL)).toEqual(['PURGED_BEFORE_7343'])
    expect(purgesListedIn(SEED_IDS.SPACE_WORK)).toEqual(['PURGED_BEFORE_7343'])
  })
})

describe("a page's own History after a purge (#7394)", () => {
  beforeEach(() => {
    seedBlocks()
  })

  /** `[op_type, block_id]` of every op the page's History lists, newest first. */
  function pageHistory(pageId: string): [string, string][] {
    const page = dispatch('list_page_history', {
      pageId,
      opTypeFilter: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      cursor: null,
      limit: 50,
    }) as { items: { op_type: string; payload: string }[] }
    return page.items.map((item) => [
      item.op_type,
      (JSON.parse(item.payload) as { block_id: string }).block_id,
    ])
  }

  function newPage(title: string): string {
    return dispatch('create_page_in_space', {
      parentId: null,
      content: title,
      spaceId: SEED_IDS.SPACE_PERSONAL,
    }) as string
  }

  function newBlock(parentId: string, content: string): string {
    const block = dispatch('create_block', {
      blockType: 'content',
      content,
      parentId,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      blockId: null,
    }) as { id: string }
    return block.id
  }

  it('lists the purge and the ops of the root and of a block purged with it', () => {
    const pageId = newPage('Purged from')
    const otherPageId = newPage('Another page')
    const root = newBlock(pageId, 'root')
    const under = newBlock(root, 'under')
    const elsewhere = newBlock(otherPageId, 'elsewhere')
    for (const id of [root, elsewhere]) {
      dispatch('delete_block', { blockId: id })
      dispatch('purge_block', { blockId: id })
    }

    const listed = pageHistory(pageId)
    expect(listed.filter(([, id]) => id === root).map(([op]) => op)).toEqual([
      'purge_block',
      'delete_block',
      'create_block',
    ])
    expect(listed.filter(([, id]) => id === under).map(([op]) => op)).toEqual(['create_block'])
    expect(listed.filter(([, id]) => id === elsewhere)).toEqual([])
  })

  it('records no page on the purge of a page', () => {
    const pageId = newPage('Purged whole')
    dispatch('delete_block', { blockId: pageId })
    dispatch('purge_block', { blockId: pageId })

    const purge = dispatch('list_page_history', {
      pageId: '__all__',
      opTypeFilter: 'purge_block',
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      cursor: null,
      limit: 50,
    }) as { items: { payload: string }[] }
    expect(purge.items.map((item) => JSON.parse(item.payload) as unknown)).toEqual([
      { block_id: pageId, space_id: SEED_IDS.SPACE_PERSONAL },
    ])
    expect(pageHistory(pageId)).toEqual([])
  })
})
