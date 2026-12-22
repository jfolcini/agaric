/**
 * Every write that shows before its command answers holds the page's undo: an
 * undo pressed on what it shows takes that write back, and a redo repeats it.
 * The backend is the tauri mock.
 */

import { invoke } from '@tauri-apps/api/core'
import { beforeEach, expect, it, vi } from 'vitest'

import { answerInvokeFromMock, deferred } from '@/__tests__/helpers/invoke'
import { cyclePriorityOnBlocks } from '@/components/block-tree/use-block-properties'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { createPageBlockStore } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

const mockedInvoke = vi.mocked(invoke)
const PAGE = SEED_IDS.PAGE_GETTING_STARTED
const FIRST = SEED_IDS.BLOCK_GS_1
const SECOND = SEED_IDS.BLOCK_GS_2
const NEW_ID = '01SPTNEW000000000000000001'

type PageStore = ReturnType<typeof createPageBlockStore>

async function loadedPage(): Promise<PageStore> {
  const page = createPageBlockStore(PAGE)
  await page.getState().load()
  return page
}

const storedRows = async () =>
  (await loadedPage()).getState().blocks.map((b) => [b.id, b.parent_id, b.content] as const)

const WRITES: Array<[string, string, (page: PageStore) => Promise<unknown>]> = [
  ['createBelow', 'create_block', (page) => page.getState().createBelow(FIRST, 'new', NEW_ID)],
  ['edit', 'edit_block', (page) => page.getState().edit(FIRST, 'edited')],
  ['remove', 'delete_block', (page) => page.getState().remove(SECOND)],
  ['splitOff', 'split_block', (page) => page.getState().splitOff(FIRST, 'a', 'b', NEW_ID)],
  ['mergeInto', 'merge_blocks', (page) => page.getState().mergeInto(SECOND, FIRST, 'merged')],
  ['indent (optimisticWrite)', 'move_block', (page) => page.getState().indent(SECOND)],
]

beforeEach(async () => {
  vi.clearAllMocks()
  await answerInvokeFromMock(mockedInvoke)
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  useUndoStore.setState({ pages: new Map() })
})

/** Make `command` answer only when the returned function is called. */
function holdBack(command: string): () => void {
  const answer = mockedInvoke.getMockImplementation() as typeof invoke
  const gate = deferred<void>()
  mockedInvoke.mockImplementation((cmd, args) =>
    cmd === command ? gate.promise.then(() => answer(cmd, args)) : answer(cmd, args),
  )
  return () => gate.resolve()
}

it.each(WRITES)('an undo pressed before %s answered takes it back', async (_, command, write) => {
  const page = await loadedPage()
  const before = await storedRows()
  const answer = holdBack(command)

  const written = write(page)
  const undone = useUndoStore.getState().undo(PAGE)
  answer()
  await Promise.all([written, undone])
  expect(await storedRows()).toEqual(before)

  await useUndoStore.getState().redo(PAGE)
  expect(await storedRows()).not.toEqual(before)
})

// Apart, because the mock logs no op for `set_property_batch`, so nothing there can be undone.
it('an undo pressed before cyclePriorityOnBlocks answered is sent after its entry is pushed', async () => {
  const page = await loadedPage()
  const answer = holdBack('set_property_batch')
  const written = cyclePriorityOnBlocks(page, PAGE, [FIRST])
  const undone = useUndoStore.getState().undo(PAGE)
  expect(mockedInvoke.mock.calls.map(([cmd]) => cmd)).not.toContain('undo_page_group')

  answer()
  await Promise.all([written, undone])
  expect(mockedInvoke.mock.calls.map(([cmd]) => cmd).slice(-1)).toEqual(['undo_page_group'])
})
