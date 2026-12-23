/**
 * A checkbox, a list marker, `/todo` or a priority key typed into new blocks the
 * backend does not hold yet: Enter pressed twice holds the second create until the first
 * one answers. All run on the real page store, over the tauri mock's backend,
 * which refuses a write to a block it does not hold.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { answerInvokeFromMock, deferred } from '@/__tests__/helpers/invoke'
import { setBlockPriority } from '@/components/block-tree/use-block-properties'
import type { SlashCommandContext } from '@/components/block-tree/use-block-slash-commands/types'
import { useSlashCommandProperty } from '@/components/block-tree/use-block-slash-commands/useSlashCommandProperty'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { useCheckboxSyntax } from '@/hooks/useCheckboxSyntax'
import { useDebouncedContentCommit } from '@/hooks/useDebouncedContentCommit'
import { useListStyleSyntax } from '@/hooks/useListStyleSyntax'
import { t } from '@/lib/i18n'
import { LIST_STYLE_KEY } from '@/lib/list-style'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { createPageBlockStore, type PageBlockState } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

const PAGE = SEED_IDS.PAGE_GETTING_STARTED
const ONE = '01SPTNEW000000000000000001'
const TWO = '01SPTNEW000000000000000002'

/** A hook that types its marker into the block it is rendered for. */
type Marker = (pageStore: StoreApi<PageBlockState>) => (blockId: string) => () => void

const checkbox: Marker = (pageStore) => (focusedBlockId) => {
  const type = useCheckboxSyntax({ focusedBlockId, rootParentId: PAGE, pageStore, t })
  return () => type('TODO')
}
const listMarker: Marker = (pageStore) => (focusedBlockId) => {
  const type = useListStyleSyntax({ focusedBlockId, pageStore, t })
  return () => type('bullet')
}
/** `/todo` as the line's only text: with the command gone the editor has nothing to save. */
const slashTodo: Marker = (pageStore) => (blockId) => {
  const { edit, whenEditsSettle } = pageStore.getState()
  const editor = { activeBlockId: blockId, storedMarkdown: '', getMarkdown: () => '' }
  const rovingEditorRef = { current: editor as unknown as RovingEditorHandle }
  useDebouncedContentCommit({ isFocused: true, blockId, rovingEditorRef, edit, whenEditsSettle })
  const { exact } = useSlashCommandProperty()
  const ctx = { blockId, rootParentId: PAGE, pageStore, t } as unknown as SlashCommandContext
  return () => void exact['todo']?.(ctx, { id: 'todo', label: 'TODO' })
}

const priorityKey: Marker = (pageStore) => (blockId) => () =>
  void setBlockPriority(pageStore, PAGE, blockId, '1')

/** Types the marker in each block, as the one roving editor moves on. */
function typeIn(blockIds: readonly string[], marker: ReturnType<Marker>): void {
  const { result, rerender } = renderHook(marker, { initialProps: blockIds[0] as string })
  for (const blockId of blockIds) {
    rerender(blockId)
    act(() => result.current())
  }
}

const storedState = (blockId: string) =>
  (dispatch('get_block', { blockId }) as { todo_state: string | null }).todo_state
const storedPriority = (blockId: string) =>
  (dispatch('get_block', { blockId }) as { priority: string | null }).priority
const storedStyle = (blockId: string) =>
  (dispatch('get_property', { blockId, key: LIST_STYLE_KEY }) as { value_text: string } | null)
    ?.value_text

/** The page's store, over the mock's backend, with `command` answered through `gate`. */
async function openPage(command: string, gate: () => Promise<void>) {
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  await answerInvokeFromMock(vi.mocked(invoke))
  const page = createPageBlockStore(PAGE)
  await page.getState().load()
  const answer = vi.mocked(invoke).getMockImplementation() as typeof invoke
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === command) await gate()
    return answer(name, args)
  })
  return page
}

it.each([
  ['checkboxes', checkbox, storedState, 'TODO'],
  ['list markers', listMarker, storedStyle, 'bullet'],
  ['/todo commands', slashTodo, storedState, 'TODO'],
  ['priority keys', priorityKey, storedPriority, '1'],
])('%s typed before their blocks are created are kept', async (_, marker, stored, value) => {
  const enters = [deferred<void>(), deferred<void>()]
  const gates = enters.map((enter) => enter.promise)
  const page = await openPage('create_block', () => gates.shift() ?? Promise.resolve())
  const created = [
    page.getState().createBelow(SEED_IDS.BLOCK_GS_1, '', ONE),
    page.getState().createBelow(ONE, '', TWO),
  ]
  typeIn([ONE, TWO], marker(page))
  for (const [i, enter] of enters.entries()) {
    await act(async () => {
      enter.resolve()
      await created[i]
    })
  }

  await waitFor(() => expect([ONE, TWO].map(stored)).toEqual([value, value]))
})

it('a checkbox typed over a list marker still being written leaves a task and no list', async () => {
  const list = deferred<void>()
  const page = await openPage('set_property', () => list.promise)
  await act(async () => {
    await page.getState().createBelow(SEED_IDS.BLOCK_GS_1, '', ONE)
  })
  typeIn([ONE], checkbox(page))
  await waitFor(() => expect(storedState(ONE)).toBe('TODO'))

  typeIn([ONE], listMarker(page))
  typeIn([ONE], checkbox(page))
  await act(async () => list.resolve())

  await waitFor(() => expect(storedStyle(ONE)).toBeUndefined())
  await waitFor(() => expect(page.getState().blocksById.get(ONE)?.todo_state).toBe('TODO'))
  expect(storedState(ONE)).toBe('TODO')
})
