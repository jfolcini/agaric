/**
 * `addBulkPages` (`mock-store-helpers.ts`) writes its bulk pages' `op_log` rows in
 * DESCENDING `created_at` order — Bulk Page 001 (dated "now", the NEWEST)
 * pushed FIRST, Bulk Page 003 (dated "now - 2h", the OLDEST of the three)
 * pushed LAST — so `opLog`'s in-memory ARRAY order does not match
 * chronological order for that block of pushes.
 *
 * `list_page_history` and `undo_page_group` (`handlers/history.ts`) must not
 * treat the array order as chronological, which is exactly backwards once a
 * caller pushes newest-first like `addBulkPages` does. Both go through
 * `sortOpLogNewestFirst` (`handlers/shared.ts`), which sorts explicitly on
 * `(created_at DESC, seq DESC)` — the same ordering the real backend's own
 * `ORDER BY created_at DESC, seq DESC, device_id DESC` uses in both
 * `list_page_history` (`agaric-store/src/pagination/history.rs`) and
 * `enumerate_undo_group_in_tx` (`src-tauri/src/commands/history.rs`). Sorting
 * explicitly closes the whole class rather than merely re-seeding this one
 * fixture in ascending order: any FUTURE non-chronological push (a different
 * fixture, a multi-device merge) would silently reopen the same bug in a
 * handler that trusted array order instead.
 */

import { beforeEach, describe, expect, it } from 'vitest'

import { dispatch } from '@/lib/tauri-mock/handlers'
import { blocks, opLog, seedBlocks, stampPageLastEdited } from '@/lib/tauri-mock/seed'
import { SEED_IDS } from '@/lib/tauri-mock/seed'

import { addBulkPages } from './mock-store-helpers'

const SPACE = SEED_IDS.SPACE_PERSONAL

function seedWithBulkPages(count: number): void {
  seedBlocks()
  addBulkPages(count)
}

/** Resolve a seeded page's id from its title (bulk pages get random ids). */
function pageIdByTitle(title: string): string {
  for (const b of blocks.values()) {
    if (b['block_type'] === 'page' && b['content'] === title) return b['id'] as string
  }
  throw new Error(`no seeded page titled ${title}`)
}

interface HistoryItem {
  payload: string
  created_at: string
}
interface HistoryPage {
  items: HistoryItem[]
}

/**
 * The GLOBAL listing, which is the one this file is about: the ordering bug it
 * pins is `opLog`'s array order not being chronological, and only a listing
 * that spans all three bulk pages can see it. It used to name Bulk Page 001
 * and get the whole log anyway, because the handler ignored `pageId` outright
 * (#3824); now that the handler scopes to the page's subtree, that request
 * answers with the ONE op stamped on that page and the ordering assertion runs
 * over a single row.
 */
function listHistory(): HistoryItem[] {
  return (
    dispatch('list_page_history', {
      pageId: '__all__',
      opTypeFilter: null,
      scope: { kind: 'active', space_id: SPACE },
      cursor: null,
      limit: 200,
    }) as HistoryPage
  ).items
}

describe('addBulkPages op_log ordering — list_page_history / undo_page_group read chronological order, not push order', () => {
  beforeEach(() => {
    seedWithBulkPages(3)
  })

  it('list_page_history orders every returned entry by created_at DESC', () => {
    const items = listHistory()
    // Sanity: the bulk pages' stamps are actually present, so this isn't
    // vacuously true over an empty/short list.
    expect(items.length).toBeGreaterThanOrEqual(3 + 6)
    for (let i = 1; i < items.length; i++) {
      const prev = items[i - 1] as HistoryItem
      const cur = items[i] as HistoryItem
      expect(prev.created_at >= cur.created_at).toBe(true)
    }
  })

  it("undo_page_group's depth 0 reverses the chronologically NEWEST op, not the last one pushed", () => {
    // `undo_page_group` reads one page's ops, and each bulk page carries one, so
    // the cross-page push order above cannot reach it. Give Bulk Page 001 a
    // second, OLDER stamp pushed AFTER its newer one.
    const bulk1 = pageIdByTitle('Bulk Page 001')
    const newest = opLog.find(
      (o) => (JSON.parse(o.payload) as Record<string, unknown>)['block_id'] === bulk1,
    )
    if (newest === undefined) throw new Error('Bulk Page 001 has no op-log stamp')
    const olderTs = new Date(Date.parse(newest.created_at) - 60 * 60 * 1000).toISOString()
    const older = stampPageLastEdited(bulk1, olderTs)
    expect(older.seq).toBeGreaterThan(newest.seq)

    // The older stamp is an hour behind, far outside a zero window, so the
    // group is the newest op alone.
    const group = dispatch('undo_page_group', { pageId: bulk1, depth: 0, windowMs: 0 }) as Array<{
      reversed_op: { device_id: string; seq: number }
    }>

    expect(group).toHaveLength(1)
    expect(group[0]?.reversed_op.seq).toBe(newest.seq)
  })
})
