/**
 * The metadata page mode takes out of a block's text (a task marker, a `key:: value` line, a
 * `#name`) is written from the text page mode saved, so an edit a peer made of the block since
 * stays. `FakeBackend` rebases an edit as the real backend does.
 */

import { invoke } from '@tauri-apps/api/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { makeBlockRow, withOps } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import {
  blockId,
  FakeBackend,
  openPage,
  PAGE,
  type Row,
  treeRows,
} from '@/editor/page-mode/__tests__/page-mode-fixtures'
import { commitPageProperties } from '@/editor/page-mode/page-properties'
import { createSaveState } from '@/editor/page-mode/page-save'
import { commitPageTags } from '@/editor/page-mode/page-tags'
import { commitPageTask } from '@/editor/page-mode/page-tasks'
import { createPageBlockStore } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

const B1 = blockId(1)

let editor: ReturnType<typeof openPage> | null = null

/** A page whose block `B1` page mode saved as `markdown`; a peer's edit then made it `peer`. */
async function savedThenEdited(markdown: string, peer: string) {
  const rows: Row[] = [[B1, 0, markdown]]
  const backend = new FakeBackend(rows)
  editor = openPage(rows)
  useSpaceStore.setState({ currentSpaceId: 'SPACE' })
  const save = createSaveState(PAGE, treeRows(rows), editor.state.doc)
  await backend.edit(B1, peer)
  return { backend, save }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands({
      set_todo_state: () => withOps(makeBlockRow({ id: B1, todo_state: 'TODO' })),
      set_property: () => withOps(makeBlockRow({ id: B1 })),
      get_property_def: () => null,
      list_property_defs: () => ({
        items: [],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      get_batch_properties: () => ({}),
      list_all_tags_in_space: () => [
        { tag_id: 'TAG_WORK', name: 'work', usage_count: 1, updated_at: '' },
      ],
    }),
  )
})

afterEach(() => {
  editor?.destroy()
  editor = null
  useSpaceStore.setState({ currentSpaceId: null })
})

it('a task marker', async () => {
  const { backend, save } = await savedThenEdited('\\[ \\] buy milk', '\\[ \\] buy oat milk')

  await commitPageTask(B1, null, save, backend, createPageBlockStore(PAGE))

  expect(backend.live()).toEqual([[B1, 0, 'buy oat milk']])
})

it('a property line', async () => {
  const { backend, save } = await savedThenEdited(
    'buy milk\nassignee:: Ana',
    'buy oat milk\nassignee:: Ana',
  )

  await commitPageProperties(B1, null, save, backend)

  expect(backend.live()).toEqual([[B1, 0, 'buy oat milk']])
})

it('a tag', async () => {
  const { backend, save } = await savedThenEdited('buy milk #work', 'buy oat milk #work')

  await commitPageTags(B1, save, backend)

  expect(backend.live()).toEqual([[B1, 0, 'buy oat milk #[TAG_WORK]']])
})
