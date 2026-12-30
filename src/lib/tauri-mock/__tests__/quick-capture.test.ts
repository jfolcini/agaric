/**
 * `quick_capture_block` reads its text as a paste does. The local
 * date names its page, so no conformance fixture can carry it; the same cases
 * run against the backend in
 * `quick_capture_reads_its_text_as_a_paste_does` (`commands/journal.rs`).
 */

import { beforeEach, describe, expect, it } from 'vitest'

import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'

interface Row {
  id: string
  block_type: string
  content: string
  parent_id: string
  todo_state: string | null
}

const capture = (content: string) =>
  dispatch('quick_capture_block', { content, spaceId: SEED_IDS.SPACE_PERSONAL }) as {
    page: Row
    blocks: Row[]
    op_refs: unknown[]
  }

beforeEach(() => {
  seedBlocks()
})

describe('quick_capture_block', () => {
  it.each<[string, [string, string | null, boolean][]]>([
    ['call the dentist', [['call the dentist', null, false]]],
    ['two\nlines', [['two\nlines', null, false]]],
    [
      '- [ ] milk\n- [x] eggs\n  - [/] six',
      [
        ['milk', 'TODO', false],
        ['eggs', 'DONE', false],
        ['six', 'DOING', true],
      ],
    ],
    [
      '[ ] milk\n\n  [-] eggs',
      [
        ['milk', 'TODO', false],
        ['eggs', 'CANCELLED', true],
      ],
    ],
    [
      '\n[ ] pack\n- [ ] socks\n[x] shoes',
      [
        ['pack', 'TODO', false],
        ['socks', 'TODO', false],
        ['shoes', 'DONE', false],
      ],
    ],
    ['[ ]', [['', 'TODO', false]]],
    ['- buy\n[ ] milk', [['buy\n[ ] milk', null, false]]],
    [
      '  - a\n  - b',
      [
        ['a', null, false],
        ['b', null, false],
      ],
    ],
    [
      'one\n\ntwo',
      [
        ['one', null, false],
        ['two', null, false],
      ],
    ],
    ['```\n[ ] x\n```', [['```\n[ ] x\n```', null, false]]],
    ['[?] odd', [['[?] odd', null, false]]],
    ['[x]pay', [['[x]pay', null, false]]],
    ['call [ ] back', [['call [ ] back', null, false]]],
  ])('stores %j as %j', (typed, expected) => {
    const { page, blocks } = capture(typed)
    expect(page.id).toBe(SEED_IDS.PAGE_DAILY)
    const stored = blocks.map(({ id }) => dispatch('get_block', { blockId: id }) as Row)
    expect(stored.map((b) => [b.content, b.todo_state, b.parent_id !== page.id])).toEqual(expected)
  })

  it('makes the tag it names, links the page, and answers every op', () => {
    const { blocks, op_refs } = capture('Call Ana about #workshop and [[Quick Notes]]')
    const [tag, line] = blocks as [Row, Row]
    expect([tag.block_type, tag.content]).toEqual(['tag', 'workshop'])
    expect(line.content).toBe(`Call Ana about #[${tag.id}] and [[${SEED_IDS.PAGE_QUICK_NOTES}]]`)
    expect(op_refs).toHaveLength(2)
  })
  it('goes above a blank last line, and below one that something is on', () => {
    const line = (content: string, parentId: string) =>
      (
        dispatch('create_block', {
          blockType: 'content',
          content,
          parentId,
          scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
        }) as Row & { id: string }
      ).id
    const lastTwo = () =>
      (
        dispatch('list_blocks', {
          parentId: SEED_IDS.PAGE_DAILY,
          scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
          limit: 100,
        }) as { items: Row[] }
      ).items
        .slice(-2)
        .map((row) => row.content)

    const blank = line('', SEED_IDS.PAGE_DAILY)
    capture('one')
    expect(lastTwo()).toEqual(['one', ''])
    line('under it', blank)
    capture('two')
    expect(lastTwo()).toEqual(['', 'two'])
    capture('[ ]')
    capture('three')
    expect(lastTwo()).toEqual(['', 'three'])
    dispatch('add_attachment_with_bytes', {
      blockId: line('', SEED_IDS.PAGE_DAILY),
      filename: 'a.txt',
      mimeType: 'text/plain',
      bytes: 'aGk=',
    })
    capture('four')
    expect(lastTwo()).toEqual(['', 'four'])
  })
})
