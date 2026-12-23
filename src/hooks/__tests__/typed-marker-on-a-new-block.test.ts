/**
 * A checkbox or a list marker typed into new blocks the backend does not hold
 * yet: Enter pressed twice holds the second create until the first one answers.
 * Both hooks run on the real page store, over the tauri mock's backend, which
 * refuses a write to a block it does not hold.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { answerInvokeFromMock, deferred } from '@/__tests__/helpers/invoke'
import { useCheckboxSyntax } from '@/hooks/useCheckboxSyntax'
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

/** Types the marker in `ONE`, then in `TWO`, as the one roving editor moves on. */
function typeInBoth(useMarker: (focusedBlockId: string) => () => void): void {
  const { result, rerender } = renderHook(useMarker, { initialProps: ONE })
  act(() => result.current())
  rerender(TWO)
  act(() => result.current())
}

const checkboxes = (pageStore: StoreApi<PageBlockState>) =>
  typeInBoth((focusedBlockId) => {
    const type = useCheckboxSyntax({ focusedBlockId, rootParentId: PAGE, pageStore, t })
    return () => type('TODO')
  })
const listMarkers = (pageStore: StoreApi<PageBlockState>) =>
  typeInBoth((focusedBlockId) => {
    const type = useListStyleSyntax({ focusedBlockId, pageStore, t })
    return () => type('bullet')
  })

const storedState = (blockId: string) =>
  (dispatch('get_block', { blockId }) as { todo_state: string | null }).todo_state
const storedStyle = (blockId: string) =>
  (dispatch('get_property', { blockId, key: LIST_STYLE_KEY }) as { value_text: string } | null)
    ?.value_text

it.each([
  ['checkboxes', checkboxes, storedState, 'TODO'],
  ['list markers', listMarkers, storedStyle, 'bullet'],
])('%s typed before their blocks are created are kept', async (_, type, stored, value) => {
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  await answerInvokeFromMock(vi.mocked(invoke))
  const page = createPageBlockStore(PAGE)
  await page.getState().load()

  const answer = vi.mocked(invoke).getMockImplementation() as typeof invoke
  const firstEnter = deferred<void>()
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'create_block') await firstEnter.promise
    return answer(command, args)
  })
  const created = [
    page.getState().createBelow(SEED_IDS.BLOCK_GS_1, '', ONE),
    page.getState().createBelow(ONE, '', TWO),
  ]
  type(page)
  await act(async () => {
    firstEnter.resolve()
    await Promise.all(created)
  })

  await waitFor(() => expect([ONE, TWO].map(stored)).toEqual([value, value]))
})
