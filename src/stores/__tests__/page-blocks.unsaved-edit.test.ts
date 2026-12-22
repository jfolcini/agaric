/**
 * A block whose save fails keeps the text typed in it: on screen, in a draft
 * row that start-up recovery writes, and in the next save, which is rebased
 * from the text the backend still holds. Answered by the tauri mock, so each
 * test reads what the backend's second implementation persisted.
 */

import { invoke } from '@tauri-apps/api/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { answerInvokeFromMock, refuseInvoke } from '@/__tests__/helpers/invoke'
import type { Draft } from '@/lib/bindings'
import { writeText } from '@/lib/clipboard'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import {
  _resetUnsavedEditsForTest,
  copyMyTextAction,
  dropDraft,
  markUnsaved,
  unsavedBlockIds,
  unsavedEdit,
} from '@/lib/unsaved-edits'
import { createPageBlockStore, saveUnsavedEdits } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

vi.mock('@/lib/clipboard', () => ({ writeText: vi.fn(() => Promise.resolve()) }))

const mockedInvoke = vi.mocked(invoke)
const PAGE = SEED_IDS.PAGE_GETTING_STARTED
const BLOCK = SEED_IDS.BLOCK_GS_1
const OTHER = SEED_IDS.BLOCK_GS_2
const NEW_ID = '01NEW000000000000000000001'

async function loadedPage() {
  const page = createPageBlockStore(PAGE)
  await page.getState().load()
  return page
}

/** Refuse the next `count` calls of `command`, as a failing disk does. */
function refuse(command: string, count = 1): void {
  refuseInvoke(mockedInvoke, [command], count)
}

/** The draft rows, as start-up recovery lists them. */
async function drafts(): Promise<Array<Pick<Draft, 'block_id' | 'content' | 'base_text'>>> {
  // After the draft writes and deletes already sent.
  await dropDraft('NO_SUCH_BLOCK')
  const rows = (await dispatch('list_drafts', {})) as Draft[]
  return rows.map(({ block_id, content, base_text }) => ({ block_id, content, base_text }))
}

/** What the backend holds for `id`. */
async function backendText(id = BLOCK): Promise<string | null | undefined> {
  return ((await dispatch('get_block', { blockId: id })) as { content: string | null }).content
}

describe('a block whose save fails', () => {
  let page: Awaited<ReturnType<typeof loadedPage>>
  let loaded: string
  let typed: string
  const shown = (id: string = BLOCK) => page.getState().blocksById.get(id)?.content

  beforeEach(async () => {
    vi.clearAllMocks()
    _resetUnsavedEditsForTest()
    await answerInvokeFromMock(mockedInvoke)
    useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
    page = await loadedPage()
    loaded = shown() ?? ''
    expect(loaded).not.toBe('')
    typed = `${loaded} typed`
  })

  /** Type `content` into the block while its save fails. */
  async function failToSave(content = typed, id = BLOCK): Promise<void> {
    refuse('edit_block')
    expect(await page.getState().edit(id, content, { baseText: shown(id) ?? '' })).toBe(false)
  }

  it('keeps the typed text in the block, with a draft of it from the text the backend holds', async () => {
    await failToSave()

    expect(shown()).toBe(typed)
    expect(unsavedEdit(BLOCK)).toEqual({ content: typed, base: loaded, shownBefore: loaded })
    expect(await drafts()).toEqual([{ block_id: BLOCK, content: typed, base_text: loaded }])
    expect(await backendText()).toBe(loaded)
  })

  it('has written the draft by the time the save answers', async () => {
    refuse('edit_block')
    await page.getState().edit(BLOCK, typed, { baseText: loaded })

    expect(((await dispatch('list_drafts', {})) as Draft[]).map((row) => row.content)).toEqual([
      typed,
    ])
  })

  it('saves the text with the next edit, on the text a peer wrote since', async () => {
    await failToSave()
    await dispatch('edit_block', { blockId: BLOCK, toText: `Peer: ${loaded}` })

    // The editor reopened on the block started from the typed text.
    const ok = await page.getState().edit(BLOCK, `${typed} more`, { baseText: typed })

    expect(ok).toBe(true)
    expect(await backendText()).toBe(`Peer: ${typed} more`)
    expect(unsavedEdit(BLOCK)).toBeUndefined()
    expect(await drafts()).toEqual([])
  })

  it('keeps the first base and the newest text when the next save fails too', async () => {
    await failToSave()
    await failToSave(`${typed} more`)

    expect(shown()).toBe(`${typed} more`)
    expect(await drafts()).toEqual([
      { block_id: BLOCK, content: `${typed} more`, base_text: loaded },
    ])
  })

  it('keeps the typed text through a reload, and shows it when the page is opened again', async () => {
    await failToSave()

    await page.getState().load()
    expect(shown()).toBe(typed)
    expect((await loadedPage()).getState().blocksById.get(BLOCK)?.content).toBe(typed)
  })

  it('shows the backend’s text again once the save has landed', async () => {
    await failToSave()
    await page.getState().edit(BLOCK, typed, { baseText: typed })
    await dispatch('edit_block', { blockId: BLOCK, toText: 'A peer wrote this' })

    await page.getState().load()

    expect(shown()).toBe('A peer wrote this')
  })

  it('does not write an older failed save over newer typed text', async () => {
    let fail: (err: Error) => void = () => undefined
    // The first edit's `edit_block`, answered once the second has landed.
    mockedInvoke.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject
      }),
    )
    const first = page.getState().edit(BLOCK, typed, { baseText: loaded })
    const second = page.getState().edit(BLOCK, `${typed} more`, { baseText: loaded })
    expect(await second).toBe(true)
    fail(new Error('disk I/O error'))

    expect(await first).toBe(false)
    expect(shown()).toBe(`${typed} more`)
    // The newer save holds the older one's text: nothing is left unsaved.
    expect(unsavedEdit(BLOCK)).toBeUndefined()
    expect(await drafts()).toEqual([])
    expect(await backendText()).toBe(`${typed} more`)
  })

  it('stays unsaved when an older save lands under it', async () => {
    let land: () => void = () => undefined
    // The first edit's `edit_block`, answered after the second has failed.
    mockedInvoke.mockReturnValueOnce(
      new Promise((resolve) => {
        land = () => resolve(dispatch('edit_block', { blockId: BLOCK, toText: typed }))
      }),
    )
    const first = page.getState().edit(BLOCK, typed, { baseText: loaded })
    refuse('edit_block')
    expect(await page.getState().edit(BLOCK, `${typed} more`, { baseText: loaded })).toBe(false)
    land()

    expect(await first).toBe(true)
    expect(shown()).toBe(`${typed} more`)
    expect(unsavedEdit(BLOCK)?.content).toBe(`${typed} more`)
    expect((await drafts()).map((row) => row.content)).toEqual([`${typed} more`])
  })

  it('is no longer unsaved when its save lands after the block left the page', async () => {
    await failToSave()
    let land: () => void = () => undefined
    mockedInvoke.mockReturnValueOnce(
      new Promise((resolve) => {
        land = () => resolve(dispatch('edit_block', { blockId: BLOCK, toText: typed }))
      }),
    )
    const retry = page.getState().edit(BLOCK, typed, { baseText: typed })
    page.setState((state) => {
      const blocks = state.blocks.filter((block) => block.id !== BLOCK)
      return { blocks, blocksById: new Map(blocks.map((block) => [block.id, block])) }
    })
    land()

    expect(await retry).toBe(true)
    expect(unsavedEdit(BLOCK)).toBeUndefined()
    expect(await drafts()).toEqual([])
  })

  it('is saved by a split of it that lands', async () => {
    await failToSave()

    const ok = await page.getState().splitOff(BLOCK, typed, '', NEW_ID, { baseText: typed })

    expect(ok).toBe(true)
    expect(await backendText()).toBe(typed)
    expect(unsavedEdit(BLOCK)).toBeUndefined()
    expect(await drafts()).toEqual([])
  })

  it('is saved by a merge into it that lands', async () => {
    await failToSave()
    const merged = `${typed}${shown(OTHER) ?? ''}`

    const ok = await page.getState().mergeInto(OTHER, BLOCK, merged, { baseText: typed })

    expect(ok).toBe(true)
    expect(await backendText()).toBe(merged)
    expect(unsavedEdit(BLOCK)).toBeUndefined()
    expect(await drafts()).toEqual([])
  })

  it('tells that the text is kept, and copies it on request', async () => {
    const error = vi.spyOn(notify, 'error')
    await failToSave()

    expect(error).toHaveBeenCalledTimes(1)
    const [message, options] = error.mock.calls[0] ?? []
    expect(message).toBe(
      'This block could not be saved. Your text stays in it, marked “Not saved”, and is saved again with your next edit or when you leave the page.',
    )
    // One toast a block, however many of its saves fail.
    expect(options?.id).toBe(`block-not-saved-${BLOCK}`)
    const action = options?.action as { label: string; onClick: () => void }
    expect(action.label).toBe('Copy my text')
    action.onClick()
    expect(writeText).toHaveBeenCalledWith(typed)
  })

  it('logs a copy the clipboard refuses', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const refused = new Error('clipboard denied')
    vi.mocked(writeText).mockRejectedValueOnce(refused)

    copyMyTextAction(typed).onClick()

    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        'unsaved-edits',
        'copying the unsaved text failed',
        undefined,
        refused,
      ),
    )
  })

  it('says so when no draft of the text could be kept', async () => {
    const error = vi.spyOn(notify, 'error')
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    refuse('save_draft')
    await failToSave()

    expect(warn).toHaveBeenCalledWith(
      'unsaved-edits',
      'no draft for text that could not be saved',
      { blockId: BLOCK },
      expect.any(Error),
    )
    refuse('save_draft')
    expect(await markUnsaved(BLOCK, typed, loaded)).toBe(false)

    expect(shown()).toBe(typed)
    expect(error.mock.calls[0]?.[0]).toBe(
      'This block could not be saved, and no safe copy of your text could be kept. It is only on screen: copy it now.',
    )
    expect(error.mock.calls[0]?.[1]?.action).toMatchObject({ label: 'Copy my text' })
  })

  describe('for a change that is no one’s typing (`revertOnFailure`)', () => {
    it('gets its text back, with no draft and nothing unsaved', async () => {
      const error = vi.spyOn(notify, 'error')
      refuse('edit_block')

      expect(await page.getState().edit(BLOCK, 'a built query', { revertOnFailure: true })).toBe(
        false,
      )

      expect(shown()).toBe(loaded)
      expect(unsavedEdit(BLOCK)).toBeUndefined()
      expect(await drafts()).toEqual([])
      expect(error).toHaveBeenCalledExactlyOnceWith('Failed to save')
    })

    it('gets the unsaved typed text back, still unsaved', async () => {
      refuse('edit_block', 2)
      await page.getState().edit(BLOCK, typed, { baseText: loaded })

      await page.getState().edit(BLOCK, 'a built query', { revertOnFailure: true })

      expect(shown()).toBe(typed)
      expect(unsavedEdit(BLOCK)).toMatchObject({ content: typed, base: loaded })
      expect(await drafts()).toEqual([{ block_id: BLOCK, content: typed, base_text: loaded }])
    })
  })

  it('reports a failed save of a block the store does not hold as before', async () => {
    const error = vi.spyOn(notify, 'error')
    refuse('edit_block')

    expect(await page.getState().edit('NO_SUCH_BLOCK', 'text')).toBe(false)

    expect(error).toHaveBeenCalledWith('Failed to save')
    expect(unsavedBlockIds()).toEqual([])
    expect(await drafts()).toEqual([])
  })

  describe('a split', () => {
    const paragraphs = () => `${typed}\n\nsecond paragraph`

    it('whose new block cannot be created keeps the whole text in the block', async () => {
      refuse('create_block')

      expect(await page.getState().splitBlock(BLOCK, paragraphs())).toBe(false)

      expect(shown()).toBe(paragraphs())
      expect(await backendText()).toBe(paragraphs())
      expect(unsavedEdit(BLOCK)).toBeUndefined()
    })

    it('whose first half cannot be saved keeps the whole text, on screen and in the draft', async () => {
      // The half's save, then the whole text's.
      refuse('edit_block', 2)

      expect(await page.getState().splitBlock(BLOCK, paragraphs())).toBe(false)

      expect(shown()).toBe(paragraphs())
      // A split sends no base: the whole text is written as it is.
      expect(await drafts()).toEqual([{ block_id: BLOCK, content: paragraphs(), base_text: null }])
      expect(page.getState().blocks.map((block) => block.content)).not.toContain('second paragraph')
    })
  })

  describe('its draft', () => {
    it('whose delete fails is logged, and the discard still answers', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      refuse('delete_draft')

      await expect(dropDraft(BLOCK)).resolves.toBeUndefined()

      expect(warn).toHaveBeenCalledWith(
        'unsaved-edits',
        'discarding a draft failed',
        { blockId: BLOCK },
        expect.any(Error),
      )
    })

    it('is left by a discard of the block’s draft', async () => {
      await failToSave()

      await dropDraft(BLOCK)

      expect(await drafts()).toEqual([{ block_id: BLOCK, content: typed, base_text: loaded }])
    })

    it('holds the unsaved text again after a discard, when typing since undone had been written to it', async () => {
      await failToSave()
      await dispatch('save_draft', { blockId: BLOCK, content: `${typed} more`, baseText: loaded })

      await dropDraft(BLOCK)

      expect(await drafts()).toEqual([{ block_id: BLOCK, content: typed, base_text: loaded }])
    })

    it('is deleted by a discard once nothing is unsaved', async () => {
      await dispatch('save_draft', { blockId: OTHER, content: 'a draft', baseText: null })

      await dropDraft(OTHER)

      expect(await drafts()).toEqual([])
    })

    it('survives a discard sent just before the save failed', async () => {
      const discarded = dropDraft(BLOCK)
      const kept = markUnsaved(BLOCK, typed, loaded)

      await Promise.all([discarded, kept])

      expect(await drafts()).toEqual([{ block_id: BLOCK, content: typed, base_text: loaded }])
    })
  })

  describe('as its page is left', () => {
    it('is saved again', async () => {
      await failToSave()

      saveUnsavedEdits(PAGE, page)
      await page.getState().whenEditsSettle(BLOCK)

      expect(await backendText()).toBe(typed)
      expect(unsavedBlockIds()).toEqual([])
      expect(await drafts()).toEqual([])
    })

    it('keeps its draft and its text when the save fails again', async () => {
      await failToSave()
      refuse('edit_block')

      saveUnsavedEdits(PAGE, page)
      await page.getState().whenEditsSettle(BLOCK)

      expect(await drafts()).toEqual([{ block_id: BLOCK, content: typed, base_text: loaded }])
      expect((await loadedPage()).getState().blocksById.get(BLOCK)?.content).toBe(typed)
    })

    it('is left to the save already on its way', async () => {
      await failToSave()
      const saving = page.getState().edit(BLOCK, `${typed} more`, { baseText: typed })
      const editsSent = () =>
        mockedInvoke.mock.calls.filter(([command]) => command === 'edit_block').length
      const before = editsSent()

      saveUnsavedEdits(PAGE, page)
      await saving

      expect(editsSent()).toBe(before)
      expect(await backendText()).toBe(`${typed} more`)
    })

    it('sends nothing for a block of another page', async () => {
      await markUnsaved('BLOCK_OF_ANOTHER_PAGE', 'text', '')
      const sent = mockedInvoke.mock.calls.length

      saveUnsavedEdits(PAGE, page)

      expect(mockedInvoke.mock.calls.length).toBe(sent)
    })
  })
})
