/**
 * `saveBeforeExit`: the app ends only after the saves in flight, the ones queued behind them and
 * the drafts of what a save could not take. The saves of a block run on the tauri mock.
 */

import { invoke } from '@tauri-apps/api/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  answerInvokeFromMock,
  deferred,
  holdInvoke,
  refuseInvoke,
} from '@/__tests__/helpers/invoke'
import { registerActiveDraftFlush } from '@/lib/active-draft-flush'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { saveBeforeExit, trackWrite } from '@/lib/unanswered-writes'
import { dropDraft } from '@/lib/unsaved-edits'
import { createPageBlockStore, trackPageFlush } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)
const BLOCK = SEED_IDS.BLOCK_GS_1

/** Whether the app may end, once everything that is not waiting has run. */
function ending() {
  let ended = false
  const done = saveBeforeExit().then(() => {
    ended = true
  })
  return {
    done,
    ended: async () => {
      await new Promise((resolve) => setTimeout(resolve))
      return ended
    },
  }
}

const onPageHide = vi.fn()

beforeEach(async () => {
  vi.clearAllMocks()
  await answerInvokeFromMock(mockedInvoke)
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  window.addEventListener('pagehide', onPageHide)
})

afterEach(() => {
  window.removeEventListener('pagehide', onPageHide)
})

describe('the saves of a block', () => {
  async function twoSaves(hold: string[]) {
    const page = createPageBlockStore(SEED_IDS.PAGE_GETTING_STARTED)
    await page.getState().load()
    const text = page.getState().blocksById.get(BLOCK)?.content ?? ''
    const { held } = holdInvoke(mockedInvoke, (command) => hold.includes(command))
    void page.getState().edit(BLOCK, `${text} one`, { baseText: text })
    void page.getState().edit(BLOCK, `${text} one two`, { baseText: text })
    return { text, held }
  }

  it('waits for the one queued behind an unanswered one', async () => {
    const { text, held } = await twoSaves(['edit_block'])
    const end = ending()
    expect(await end.ended()).toBe(false)

    held[0]?.()
    expect(await end.ended()).toBe(false)
    expect(held).toHaveLength(2)

    held[1]?.()
    await end.done
    expect(dispatch('get_block', { blockId: BLOCK })).toMatchObject({ content: `${text} one two` })
  })

  it('waits for the draft of the last text when the saves fail', async () => {
    refuseInvoke(mockedInvoke, ['edit_block'], 2)
    const { text, held } = await twoSaves(['save_draft'])
    const end = ending()
    expect(await end.ended()).toBe(false)

    held[0]?.()
    expect(await end.ended()).toBe(false)
    expect(held).toHaveLength(2)

    held[1]?.()
    await end.done
    expect(dispatch('list_drafts', {})).toEqual([
      expect.objectContaining({ block_id: BLOCK, content: `${text} one two`, base_text: text }),
    ])
  })
})

it('saves what is being typed first, and keeps what is left of it as a draft last', async () => {
  const typing = deferred<void>()
  const save = deferred<void>()
  const draft = deferred<void>()
  const unregister = registerActiveDraftFlush(BLOCK, () => {
    void trackWrite(save.promise)
    return typing.promise
  })
  onPageHide.mockImplementationOnce(() => void trackWrite(draft.promise))
  const end = ending()
  expect(await end.ended()).toBe(false)
  typing.resolve()
  expect(await end.ended()).toBe(false)
  expect(onPageHide).not.toHaveBeenCalled()

  save.resolve()
  expect(await end.ended()).toBe(false)
  expect(onPageHide).toHaveBeenCalledOnce()

  draft.resolve()
  await end.done
  unregister()
})

it('waits for a write that a failed one starts, before the draft of what is left', async () => {
  const write = deferred<void>()
  const kept = deferred<void>()
  trackWrite(write.promise).catch(() => void trackWrite(kept.promise))
  const end = ending()
  expect(await end.ended()).toBe(false)

  write.reject(new Error('disk I/O error'))
  expect(await end.ended()).toBe(false)
  expect(onPageHide).not.toHaveBeenCalled()

  kept.resolve()
  expect(await end.ended()).toBe(true)
  expect(onPageHide).toHaveBeenCalledOnce()
})

it('waits for all that leaving a block writes, and for the delete of a draft', async () => {
  const left = deferred<void>()
  trackPageFlush(SEED_IDS.PAGE_GETTING_STARTED, left.promise)
  const { held } = holdInvoke(mockedInvoke, (command) => command === 'delete_draft')
  const end = ending()
  expect(await end.ended()).toBe(false)

  void dropDraft(BLOCK)
  left.resolve()
  expect(await end.ended()).toBe(false)

  held[0]?.()
  expect(await end.ended()).toBe(true)
})
