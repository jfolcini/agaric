import { invoke } from '@tauri-apps/api/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlockRow, makePropertyRow } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import type { AttachmentRow } from '@/lib/bindings'
import { blankPages } from '@/stores/blank-pages'

const line = (content: string | null, todo_state: string | null = null) =>
  makeBlockRow({ id: 'LINE', content, todo_state })

/** Each page's lines. */
const PAGES: Record<string, ReturnType<typeof line>[]> = {
  WRITTEN: [line('Words'), line('')],
  LEFT: [line('')],
  SPACES: [line(' '), line(null)],
  LATER: [line(''), line('Words below')],
  TASK: [line('', 'TODO')],
  DATED: [{ ...line(''), due_date: '2025-01-15' }],
  RECORDING: [{ ...line(''), id: 'AUDIO' }],
  BARE: [],
  MOOD: [line('')],
  TAGGED: [],
}

describe('blankPages', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockClear()
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        first_child_for_blocks: (args) =>
          Object.fromEntries(
            (args['blockIds'] as string[]).flatMap((id) => {
              const first = PAGES[id]?.[0]
              return first ? [[id, first]] : []
            }),
          ),
        get_properties: (args) =>
          args['blockId'] === 'MOOD' ? [makePropertyRow({ key: 'mood', value_text: 'good' })] : [],
        list_tags_for_block: (args) => (args['blockId'] === 'TAGGED' ? ['TAG'] : []),
        list_attachments: (args) => (args['blockId'] === 'AUDIO' ? [{} as AttachmentRow] : []),
        get_backlinks: () => ({ items: [], next_cursor: null, has_more: false, total_count: null }),
        load_page_subtree: (args) => {
          const blocks = PAGES[args['rootBlockId'] as string] ?? []
          return { blocks, truncated: false, total: blocks.length }
        },
      }),
    )
  })

  it('names the pages whose lines are all empty', async () => {
    const blank = await blankPages('SPACE', Object.keys(PAGES))
    expect([...blank]).toEqual(['LEFT', 'SPACES', 'BARE'])
  })

  it('looks past the first line only where that is empty, and asks nothing about no page', async () => {
    await blankPages('SPACE', ['WRITTEN', 'TASK'])
    expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual([
      'first_child_for_blocks',
    ])
    vi.mocked(invoke).mockClear()
    expect(await blankPages('SPACE', [])).toEqual(new Set())
    expect(invoke).not.toHaveBeenCalled()
  })

  it('rejects when the pages cannot be read', async () => {
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        first_child_for_blocks: () => {
          throw new Error('locked')
        },
      }),
    )
    await expect(blankPages('SPACE', ['LEFT'])).rejects.toThrow()
  })
})
