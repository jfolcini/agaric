/**
 * `quick_capture_block` reads a leading checkbox as the task state. The local
 * date names its page, so no conformance fixture can carry it; the same cases
 * run against the backend in
 * `quick_capture_reads_a_leading_checkbox_as_the_task_state` (`commands/journal.rs`).
 */

import { beforeEach, describe, expect, it } from 'vitest'

import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'

beforeEach(() => {
  seedBlocks()
})

describe('quick_capture_block', () => {
  it.each([
    ['- [ ] call the dentist', 'call the dentist', 'TODO'],
    ['* [/] paint the fence', 'paint the fence', 'DOING'],
    ['[x] pay rent', 'pay rent', 'DONE'],
    ['[-] old plan', 'old plan', 'CANCELLED'],
    ['[ ]', '', 'TODO'],
    ['[ ] pack\n- [ ] socks', 'pack\n- [ ] socks', 'TODO'],
    ['- buy milk', '- buy milk', null],
    ['[?] odd', '[?] odd', null],
    ['[x]pay', '[x]pay', null],
    ['call [ ] back', 'call [ ] back', null],
  ])('stores %j as %j with state %s', (typed, content, todoState) => {
    const row = dispatch('quick_capture_block', {
      content: typed,
      spaceId: SEED_IDS.SPACE_PERSONAL,
    }) as { id: string }
    expect(dispatch('get_block', { blockId: row.id })).toMatchObject({
      content,
      todo_state: todoState,
    })
    const { items } = dispatch('get_block_history', { blockId: row.id, limit: 10 }) as {
      items: { op_type: string; payload: string }[]
    }
    expect(items.map(({ op_type }) => op_type)).toEqual(
      todoState === null ? ['create_block'] : ['set_property', 'create_block'],
    )
    if (todoState !== null) {
      expect(JSON.parse(items[0]?.payload ?? '')).toMatchObject({
        block_id: row.id,
        key: 'todo_state',
      })
    }
  })
})
