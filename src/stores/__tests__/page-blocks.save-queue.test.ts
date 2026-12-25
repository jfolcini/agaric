/**
 * A save of a block's text sent while an earlier one is unanswered (#7625): it goes out after
 * the answer, rebased from the text the earlier save stored, or from the text before it when
 * that failed. The backend is the tauri mock, whose rebase is pinned to the real one.
 */

import { invoke } from '@tauri-apps/api/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { answerInvokeFromMock, holdInvoke } from '@/__tests__/helpers/invoke'
import { t } from '@/lib/i18n'
import { notify } from '@/lib/notify'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { unsavedEdit } from '@/lib/unsaved-edits'
import { createPageBlockStore, saveUnsavedEdits } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)
const BLOCK = SEED_IDS.BLOCK_GS_1
const NEXT = SEED_IDS.BLOCK_GS_2
const NEW_ID = '0000000000000000000NEWB01K'

type Outcome = 'stored' | 'failed'

describe('a save sent under an unanswered one (#7625)', () => {
  let page: ReturnType<typeof createPageBlockStore>
  let text: string
  let nextText: string
  let held: ReturnType<typeof holdInvoke>['held']
  let sent: string[]
  let heldCommands: string[]

  beforeEach(async () => {
    vi.clearAllMocks()
    await answerInvokeFromMock(mockedInvoke)
    useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
    page = createPageBlockStore(SEED_IDS.PAGE_GETTING_STARTED)
    await page.getState().load()
    text = shown(BLOCK) ?? ''
    nextText = shown(NEXT) ?? ''
    heldCommands = ['edit_block', 'split_block', 'merge_blocks']
    ;({ held, sent } = holdInvoke(mockedInvoke, (command) => heldCommands.includes(command)))
  })

  const shown = (id: string) => page.getState().blocksById.get(id)?.content
  const stored = (id: string) =>
    (dispatch('get_block', { blockId: id }) as { content: string }).content
  const peerEdits = (toText: string) => dispatch('edit_block', { blockId: BLOCK, toText })

  /** Answer the save that went out `n`th (from 0), waiting for it to go out. */
  async function answer(n: number, outcome: Outcome) {
    await vi.waitFor(() => expect(held).toHaveLength(n + 1))
    held[n]?.(outcome === 'failed' ? new Error('disk I/O error') : undefined)
  }

  for (const outcome of ['stored', 'failed'] as const) {
    it(`an edit after one that is ${outcome}`, async () => {
      const first = page.getState().edit(BLOCK, `${text}!`, { baseText: text })
      peerEdits(`Peer: ${text}`)
      const second = page.getState().edit(BLOCK, `${text}!?`, { baseText: text })
      await answer(0, outcome)
      await answer(1, 'stored')

      expect(await Promise.all([first, second])).toEqual([outcome === 'stored', true])
      expect(stored(BLOCK)).toBe(`Peer: ${text}!?`)
      expect(shown(BLOCK)).toBe(`Peer: ${text}!?`)
    })

    it(`the same text again after a save that is ${outcome}`, async () => {
      void page.getState().edit(BLOCK, `${text}!`, { baseText: text })
      peerEdits(`Peer: ${text}`)
      const second = page.getState().edit(BLOCK, `${text}!`, { baseText: text })
      await answer(0, outcome)
      await answer(1, 'stored')

      expect(await second).toBe(true)
      expect(stored(BLOCK)).toBe(`Peer: ${text}!`)
      expect(shown(BLOCK)).toBe(`Peer: ${text}!`)
    })

    it(`a split after an edit that is ${outcome}`, async () => {
      void page.getState().edit(BLOCK, `${text}!`, { baseText: text })
      peerEdits(`Peer: ${text}`)
      const split = page
        .getState()
        .splitOff(BLOCK, text.slice(0, 5), `${text.slice(5)}!`, NEW_ID, { baseText: text })
      await answer(0, outcome)
      await answer(1, 'stored')

      expect(await split).toBe(true)
      expect(stored(BLOCK)).toBe(`Peer: ${text.slice(0, 5)}`)
      expect(stored(NEW_ID)).toBe(`${text.slice(5)}!`)
    })

    it(`a merge after an edit that is ${outcome}`, async () => {
      void page.getState().edit(BLOCK, `${text}!`, { baseText: text })
      peerEdits(`Peer: ${text}`)
      const merge = page
        .getState()
        .mergeInto(NEXT, BLOCK, `${text}!${nextText}`, { baseText: `${text}!` })
      await answer(0, outcome)
      await answer(1, 'stored')

      expect(await merge).toBe(true)
      expect(stored(BLOCK)).toBe(`Peer: ${text}!${nextText}`)
    })
  }

  it('three edits, the middle one failed: the last starts from the first', async () => {
    void page.getState().edit(BLOCK, `${text} one`, { baseText: text })
    void page.getState().edit(BLOCK, `${text} one two`, { baseText: text })
    const last = page.getState().edit(BLOCK, `${text} one two three`, { baseText: text })
    await answer(0, 'stored')
    await vi.waitFor(() => expect(held).toHaveLength(2))
    peerEdits(`Peer: ${text} one`)
    await answer(1, 'failed')
    await answer(2, 'stored')

    expect(await last).toBe(true)
    expect(stored(BLOCK)).toBe(`Peer: ${text} one two three`)
  })

  for (const second of ['a reverted edit', 'a command’s text', 'a merge'] as const) {
    it(`typing whose save fails stays unsaved when ${second} queued behind it fails too`, async () => {
      const typed = `${text} one`
      void page.getState().edit(BLOCK, typed, { baseText: text })
      const { edit, sendText, mergeInto } = page.getState()
      const last = {
        'a reverted edit': () =>
          edit(BLOCK, `${typed} two`, { baseText: text, revertOnFailure: true }),
        'a command’s text': () => sendText(BLOCK, `# ${typed}`, typed).then(null, () => false),
        'a merge': () => mergeInto(NEXT, BLOCK, `${typed}${nextText}`, { baseText: text }),
      }[second]()
      await answer(0, 'failed')
      await answer(1, 'failed')

      expect(await last).toBe(false)
      expect(unsavedEdit(BLOCK)).toEqual({ content: typed, base: text, shownBefore: text })
      // The caller of `sendText` takes its text back itself.
      if (second !== 'a command’s text') expect(shown(BLOCK)).toBe(typed)
      await page.getState().load()
      expect(shown(BLOCK)).toBe(typed)
    })
  }

  it('a reverted edit after a stored one puts back the stored text', async () => {
    void page.getState().edit(BLOCK, `${text} one`, { baseText: text })
    peerEdits(`Peer: ${text}`)
    const last = page
      .getState()
      .edit(BLOCK, `${text} one two`, { baseText: text, revertOnFailure: true })
    await answer(0, 'stored')
    await answer(1, 'failed')

    expect(await last).toBe(false)
    expect(shown(BLOCK)).toBe(`Peer: ${text} one`)
  })

  it('an edit given no base goes out after the one ahead, as it is', async () => {
    void page.getState().edit(BLOCK, `${text}!`, { baseText: text })
    const second = page.getState().edit(BLOCK, 'as sent')
    peerEdits(`Peer: ${text}`)
    await answer(0, 'stored')
    await answer(1, 'stored')

    expect(await second).toBe(true)
    expect(stored(BLOCK)).toBe('as sent')
  })

  it('an edit with none ahead goes out at once', () => {
    void page.getState().edit(BLOCK, `${text}!`, { baseText: text })
    expect(sent).toEqual(['edit_block'])
  })

  it('a split behind two edits, and a load meanwhile, all finish', async () => {
    void page.getState().edit(BLOCK, `${text}!`, { baseText: text })
    void page.getState().edit(BLOCK, `${text}!?`, { baseText: text })
    const split = page
      .getState()
      .splitOff(BLOCK, text.slice(0, 5), `${text.slice(5)}!?`, NEW_ID, { baseText: text })
    const typed = page
      .getState()
      .edit(BLOCK, `${text.slice(0, 5)}.`, { baseText: text.slice(0, 5) })
    const load = page.getState().load()
    for (const n of [0, 1, 2, 3]) await answer(n, 'stored')

    expect(await Promise.all([split, typed])).toEqual([true, true])
    await load
    expect([shown(BLOCK), shown(NEW_ID)]).toEqual([`${text.slice(0, 5)}.`, `${text.slice(5)}!?`])
  })

  it('a reverted edit after a split or a merge puts back what that stored', async () => {
    const [head, tail] = [text.slice(0, 5), text.slice(5)]
    peerEdits(`Peer: ${text}`)
    void page.getState().splitOff(BLOCK, head, tail, NEW_ID, { baseText: text })
    const afterSplit = page
      .getState()
      .edit(BLOCK, `${head}.`, { baseText: head, revertOnFailure: true })
    await answer(0, 'stored')
    await answer(1, 'failed')
    expect(await afterSplit).toBe(false)
    expect(shown(BLOCK)).toBe(`Peer: ${head}`)

    void page.getState().mergeInto(NEW_ID, BLOCK, text, { baseText: head })
    const afterMerge = page
      .getState()
      .edit(BLOCK, `${text}.`, { baseText: text, revertOnFailure: true })
    await answer(2, 'stored')
    await answer(3, 'failed')
    expect(await afterMerge).toBe(false)
    expect(shown(BLOCK)).toBe(`Peer: ${text}`)
  })

  it('an edit that fails once its block is deleted leaves the block gone', async () => {
    const edit = page.getState().edit(BLOCK, `${text}!`, { baseText: text })
    const gone = page.getState().remove(BLOCK)
    await answer(0, 'failed')

    expect(await edit).toBe(false)
    await gone
    expect(shown(BLOCK)).toBeUndefined()
  })

  it('a split before an edit the editor had not seen shows and stores it in the new block', async () => {
    const peers = `${text.slice(5, -1)}PEER${text.slice(-1)}`
    const split = page
      .getState()
      .splitOff(BLOCK, text.slice(0, 5), text.slice(5), NEW_ID, { baseText: text })
    peerEdits(`${text.slice(0, 5)}${peers}`)
    await answer(0, 'stored')

    expect(await split).toBe(true)
    expect([stored(BLOCK), stored(NEW_ID)]).toEqual([text.slice(0, 5), peers])
    expect([shown(BLOCK), shown(NEW_ID)]).toEqual([text.slice(0, 5), peers])
  })

  it('a split that fails under a later edit reloads without waiting for itself', async () => {
    const split = page
      .getState()
      .splitOff(BLOCK, text.slice(0, 5), text.slice(5), NEW_ID, { baseText: text })
    const typed = page
      .getState()
      .edit(BLOCK, `${text.slice(0, 5)}.`, { baseText: text.slice(0, 5) })
    await answer(0, 'failed')
    await answer(1, 'stored')

    expect(await Promise.all([split, typed])).toEqual([false, true])
    expect(shown(NEW_ID)).toBeUndefined()
  })

  it('a merge that fails under a later edit reloads without waiting for itself', async () => {
    const merge = page.getState().mergeInto(NEXT, BLOCK, `${text}${nextText}`, { baseText: text })
    const typed = page
      .getState()
      .edit(BLOCK, `${text}${nextText}.`, { baseText: `${text}${nextText}` })
    await answer(0, 'failed')
    await answer(1, 'stored')

    expect(await Promise.all([merge, typed])).toEqual([false, true])
    expect(shown(NEXT)).toBe(nextText)
  })

  for (const [name, act] of [
    ['remove', () => page.getState().remove(NEXT)],
    ['removeMany', () => page.getState().removeMany([NEXT])],
    ['a merge into the block above', () => page.getState().mergeInto(NEXT, BLOCK, 'merged')],
  ] as const) {
    it(`${name} waits for a queued save of the block it deletes`, async () => {
      const saves = [`${nextText}!`, `${nextText}!?`].map((content) =>
        page.getState().edit(NEXT, content, { baseText: nextText }),
      )
      const gone = act()
      await answer(0, 'stored')
      await vi.waitFor(() => expect(held).toHaveLength(2))
      expect(sent.filter((cmd) => /delete|merge/.test(cmd))).toEqual([])
      await answer(1, 'stored')
      if (name.startsWith('a merge')) await answer(2, 'stored')

      expect(await Promise.all(saves)).toEqual([true, true])
      await gone
      expect(shown(NEXT)).toBeUndefined()
    })
  }

  /** The page's blocks in the backend's order, against the order shown. */
  async function expectShownOrderStored() {
    const order = page.getState().blocks.map((b) => b.id)
    const reread = createPageBlockStore(SEED_IDS.PAGE_GETTING_STARTED)
    await reread.getState().load()
    expect(reread.getState().blocks.map((b) => b.id)).toEqual(order)
  }

  const LOWER = SEED_IDS.BLOCK_GS_4
  const waiting = {
    'a delete of another block': () => page.getState().remove(NEXT),
    'a delete of the block': () => page.getState().remove(BLOCK),
    'a split': () =>
      page.getState().splitOff(BLOCK, text.slice(0, 5), text.slice(5), NEW_ID, { baseText: text }),
    'a merge': () => page.getState().mergeInto(NEXT, BLOCK, 'merged', { baseText: text }),
  }
  const later = {
    create: () => page.getState().createBelow(LOWER, 'new'),
    move: () => page.getState().moveDown(LOWER),
    'move of several': () => page.getState().moveBlocks([LOWER], SEED_IDS.PAGE_GETTING_STARTED, 1),
    'delete, then a create': () =>
      Promise.all([
        page.getState().remove(SEED_IDS.BLOCK_GS_3),
        page.getState().createBelow(LOWER, 'new'),
      ]),
  }
  for (const [first, structure] of Object.entries(waiting)) {
    for (const [second, act] of Object.entries(later)) {
      it(`${first} behind two saves, then a ${second}: the order shown is the one stored`, async () => {
        heldCommands = ['edit_block']
        void page.getState().edit(BLOCK, `${text}!`, { baseText: text })
        void page.getState().edit(BLOCK, `${text}!?`, { baseText: text })
        const ops = [structure(), act()]
        await answer(0, 'stored')
        await answer(1, 'stored')
        await Promise.all(ops)

        await expectShownOrderStored()
      })
    }
  }

  it('a delete of several blocks does not wait for the save of a block it leaves', async () => {
    void page.getState().edit(BLOCK, `${text}!`, { baseText: text })
    await page.getState().removeMany([NEXT])
    expect(sent).toEqual(['edit_block', 'delete_blocks_by_ids'])
  })

  it('a delete goes out at once under an unanswered save of another block', async () => {
    void page.getState().edit(BLOCK, `${text}!`, { baseText: text })
    void page.getState().remove(NEXT)
    expect(sent).toEqual(['edit_block', 'delete_block'])
  })

  for (const outcome of ['stored', 'failed'] as const) {
    it(`a command’s text goes out after two saves, and typing after it is kept when it is ${outcome}`, async () => {
      void page.getState().edit(BLOCK, `${text} one`, { baseText: text })
      void page.getState().edit(BLOCK, `${text} one two /h1`, { baseText: text })
      const heading = `# ${text} one two`
      const written = page
        .getState()
        .sendText(BLOCK, heading, `${text} one two`)
        .then(
          (row) => row.content,
          (err: Error) => err.message,
        )
      expect(shown(BLOCK)).toBe(heading)
      const typed = page.getState().edit(BLOCK, `${heading}.`, { baseText: heading })
      await answer(0, 'stored')
      await answer(1, 'stored')
      await answer(2, outcome)
      await answer(3, 'stored')

      expect(await written).toBe(outcome === 'stored' ? heading : 'disk I/O error')
      expect(await typed).toBe(true)
      expect(stored(BLOCK)).toBe(`${heading}.`)
    })
  }

  it('a failed command’s text is no base for the typing after it', async () => {
    const written = page
      .getState()
      .sendText(BLOCK, `# ${text}`, text)
      .catch((err: Error) => err.message)
    const typed = page.getState().edit(BLOCK, `# ${text}.`, { baseText: `# ${text}` })
    peerEdits(`${text} Peer`)
    await answer(0, 'failed')
    await answer(1, 'stored')

    expect(await written).toBe('disk I/O error')
    expect(await typed).toBe(true)
    expect(stored(BLOCK)).toContain('Peer')
    expect(stored(BLOCK)).toMatch(/^# /)
  })

  it('a reverted edit after a command’s text puts that text back', async () => {
    void page.getState().sendText(BLOCK, `# ${text}`, text)
    const typed = page
      .getState()
      .edit(BLOCK, `# ${text}.`, { baseText: `# ${text}`, revertOnFailure: true })
    await answer(0, 'stored')
    await answer(1, 'failed')

    expect(await typed).toBe(false)
    expect(shown(BLOCK)).toBe(`# ${text}`)
  })

  it('a create goes out at once again when nothing before it waits', async () => {
    void page.getState().edit(BLOCK, `${text}!`, { baseText: text })
    const gone = page.getState().remove(BLOCK)
    await answer(0, 'stored')
    await gone
    sent.length = 0

    void page.getState().createBelow(LOWER, 'new')
    expect(sent).toEqual(['create_block'])
  })

  it('a merge waits for the create of the block it deletes', async () => {
    heldCommands = ['create_block']
    void page.getState().createBelow(BLOCK, 'new', NEW_ID)
    const merge = page.getState().mergeInto(NEW_ID, BLOCK, `${text}new`, { baseText: text })
    await vi.waitFor(() => expect(held).toHaveLength(1))
    expect(sent).toEqual(['create_block'])
    await answer(0, 'stored')

    expect(await merge).toBe(true)
    expect(stored(BLOCK)).toBe(`${text}new`)
  })

  it('a command’s text waits for the block’s create', async () => {
    heldCommands = ['create_block']
    void page.getState().createBelow(BLOCK, '', NEW_ID)
    const written = page.getState().sendText(NEW_ID, '# new', '')
    await vi.waitFor(() => expect(held).toHaveLength(1))
    expect(sent).toEqual(['create_block'])
    await answer(0, 'stored')

    expect((await written).content).toBe('# new')
  })

  it('a create started in any tick after a save answers goes out after the delete it held', async () => {
    heldCommands = []
    for (let ticks = 0; ticks < 20; ticks++) {
      const block = await page.getState().createBelow(LOWER, 'gone')
      if (block === null) throw new Error('the block was not created')
      heldCommands = ['edit_block']
      held.length = 0
      void page.getState().edit(block, 'typed', { baseText: 'gone' })
      const gone = page.getState().remove(block)
      sent.length = 0
      await answer(0, 'stored')
      for (let tick = 0; tick < ticks; tick++) await Promise.resolve()
      const created = page.getState().createBelow(LOWER, 'new')
      await Promise.all([gone, created])

      expect(sent, `after ${ticks} ticks`).toEqual(['delete_block', 'create_block'])
    }
  })

  it('typing whose saves all fail stays, unsaved from the text last stored', async () => {
    void page.getState().edit(BLOCK, `${text} one`, { baseText: text })
    const last = page.getState().edit(BLOCK, `${text} one two`, { baseText: text })
    await answer(0, 'failed')
    await answer(1, 'failed')
    expect(await last).toBe(false)
    expect(shown(BLOCK)).toBe(`${text} one two`)
    expect(unsavedEdit(BLOCK)).toEqual({
      content: `${text} one two`,
      base: text,
      shownBefore: text,
    })

    // The editor's baseline is the unsaved text by now, which the backend never held.
    peerEdits(`Peer: ${text}`)
    const retry = page.getState().edit(BLOCK, `${text} one two.`, {
      baseText: `${text} one two`,
    })
    await answer(2, 'stored')
    expect(await retry).toBe(true)
    expect(stored(BLOCK)).toBe(`Peer: ${text} one two.`)
    expect(unsavedEdit(BLOCK)).toBeUndefined()
  })

  it('the same text saved twice, the first refused, is never told as unsaved', async () => {
    const told = vi.spyOn(notify, 'error')
    const first = page.getState().edit(BLOCK, `${text}!`, { baseText: text })
    const second = page.getState().edit(BLOCK, `${text}!`, { baseText: text })
    await answer(0, 'failed')
    await answer(1, 'stored')

    expect(await Promise.all([first, second])).toEqual([false, true])
    expect(told).not.toHaveBeenCalled()
    expect(unsavedEdit(BLOCK)).toBeUndefined()
  })

  it('a save after a failed one of no known base goes out as it is', async () => {
    void page.getState().edit(BLOCK, 'as sent')
    const second = page.getState().edit(BLOCK, 'as sent.', { baseText: 'as sent' })
    await answer(0, 'failed')
    await answer(1, 'stored')

    expect(await second).toBe(true)
    expect(stored(BLOCK)).toBe('as sent.')
  })

  it('a command’s text that lands takes the place of unsaved typing', async () => {
    const typed = page.getState().edit(BLOCK, `${text} one`, { baseText: text })
    await answer(0, 'failed')
    await typed
    const written = page.getState().sendText(BLOCK, `# ${text} one`, `${text} one`)
    await answer(1, 'stored')
    await written

    expect(unsavedEdit(BLOCK)).toBeUndefined()
    await page.getState().load()
    expect(shown(BLOCK)).toBe(`# ${text} one`)
  })

  for (const second of ['a split', 'a merge'] as const) {
    it(`${second} of unsaved typing keeps a peer’s edit`, async () => {
      const typed = page.getState().edit(BLOCK, `${text}!`, { baseText: text })
      await answer(0, 'failed')
      await typed
      peerEdits(`Peer: ${text}`)
      const done =
        second === 'a split'
          ? page.getState().splitOff(BLOCK, text.slice(0, 5), `${text.slice(5)}!`, NEW_ID, {
              baseText: `${text}!`,
            })
          : page.getState().mergeInto(NEXT, BLOCK, `${text}!${nextText}`, { baseText: `${text}!` })
      await answer(1, 'stored')

      expect(await done).toBe(true)
      expect(stored(BLOCK)).toBe(
        second === 'a split' ? `Peer: ${text.slice(0, 5)}` : `Peer: ${text}!${nextText}`,
      )
      expect(unsavedEdit(BLOCK)).toBeUndefined()
    })
  }

  it('a split of unsaved typing that has to reload shows the split', async () => {
    const typed = page.getState().edit(BLOCK, `${text}!`, { baseText: text })
    await answer(0, 'failed')
    await typed
    const done = page
      .getState()
      .splitOff(BLOCK, text.slice(0, 5), `${text.slice(5)}!`, NEW_ID, { baseText: `${text}!` })
    // A row above moves the created one, so the answer reloads the page.
    const above = page.getState().createBelow(BLOCK, 'above')
    await answer(1, 'stored')

    expect(await done).toBe(true)
    await above
    expect([shown(BLOCK), shown(NEW_ID)]).toEqual([text.slice(0, 5), `${text.slice(5)}!`])
  })

  for (const change of ['a reverted edit', 'a command’s text', 'a split'] as const) {
    it(`typing that lands after a failed save is not unsaved when ${change} behind it fails`, async () => {
      const refused = page.getState().edit(BLOCK, `${text} two`, { baseText: text })
      await answer(0, 'failed')
      await refused
      const { edit, sendText, splitOff } = page.getState()
      const typed = `${text} two three`
      const lands = edit(BLOCK, typed, { baseText: `${text} two` })
      const fails = {
        'a reverted edit': () =>
          edit(BLOCK, `[x] ${typed}`, { baseText: typed, revertOnFailure: true }),
        'a command’s text': () => sendText(BLOCK, `# ${typed}`, typed).then(null, () => false),
        'a split': () => splitOff(BLOCK, text, ' two three', NEW_ID, { baseText: typed }),
      }[change]()
      await answer(1, 'stored')
      await answer(2, 'failed')

      expect(await Promise.all([lands, fails])).toEqual([true, false])
      expect(unsavedEdit(BLOCK)).toBeUndefined()
      await page.getState().load()
      expect([shown(BLOCK), stored(BLOCK)]).toEqual([typed, typed])
    })
  }

  it('a split that lands after a failed save keeps the cut text in one block', async () => {
    const refused = page.getState().edit(BLOCK, `${text} two`, { baseText: text })
    await answer(0, 'failed')
    await refused
    const split = page.getState().splitOff(BLOCK, text, 'two', NEW_ID, { baseText: `${text} two` })
    const toggle = page
      .getState()
      .edit(BLOCK, `[x] ${text}`, { baseText: text, revertOnFailure: true })
    await answer(1, 'stored')
    await answer(2, 'failed')

    expect(await Promise.all([split, toggle])).toEqual([true, false])
    expect(unsavedEdit(BLOCK)).toBeUndefined()
    await page.getState().load()
    expect([shown(BLOCK), shown(NEW_ID)]).toEqual([text, 'two'])
  })

  for (const removal of ['a delete', 'a merge'] as const) {
    it(`typing whose save fails stays unsaved when ${removal} of its block fails too`, async () => {
      heldCommands.push('delete_block')
      const told = vi.spyOn(notify, 'error')
      const typed = `${nextText} two`
      const edited = page.getState().edit(NEXT, typed, { baseText: nextText })
      const removed =
        removal === 'a delete'
          ? page.getState().remove(NEXT)
          : page.getState().mergeInto(NEXT, BLOCK, `${text}${typed}`, { baseText: text })
      await answer(0, 'failed')
      await edited
      expect(told).toHaveBeenCalledExactlyOnceWith(t('error.saveFailed'))
      await answer(1, 'failed')
      await removed

      expect(unsavedEdit(NEXT)).toEqual({ content: typed, base: nextText, shownBefore: nextText })
      await page.getState().load()
      expect(shown(NEXT)).toBe(typed)
    })
  }

  it('an edit of no known base that fails behind another keeps the base of that one', async () => {
    const first = page.getState().edit(BLOCK, `${text} two`, { baseText: text })
    const second = page.getState().edit(BLOCK, `${text} two three`)
    await answer(0, 'failed')
    await answer(1, 'failed')
    await Promise.all([first, second])
    peerEdits(`Peer: ${text}`)
    saveUnsavedEdits(SEED_IDS.PAGE_GETTING_STARTED, page)
    await answer(2, 'stored')

    await page.getState().whenEditsSettle(BLOCK)
    expect(stored(BLOCK)).toBe(`Peer: ${text} two three`)
  })

  it('typing after a split that fails keeps the text the split had cut off', async () => {
    const [head, tail] = [text.slice(0, 5), text.slice(5)]
    const split = page.getState().splitOff(BLOCK, head, tail, NEW_ID, { baseText: text })
    const typed = page.getState().edit(BLOCK, `${head}!`, { baseText: head })
    await answer(0, 'failed')
    await answer(1, 'stored')

    expect(await Promise.all([split, typed])).toEqual([false, true])
    expect(stored(BLOCK)).toBe(`${text}!`)
  })

  it('typing after a merge that fails leaves the other block’s text out', async () => {
    const both = `${text}${nextText}`
    const merge = page.getState().mergeInto(NEXT, BLOCK, both, { baseText: text })
    const typed = page.getState().edit(BLOCK, `${both}!`, { baseText: both })
    await answer(0, 'failed')
    await answer(1, 'stored')

    expect(await Promise.all([merge, typed])).toEqual([false, true])
    expect([stored(BLOCK), stored(NEXT)]).toEqual([`${text}!`, nextText])
  })

  it('typing after a merge of unsaved text that fails keeps the unsaved text', async () => {
    const refused = page.getState().edit(BLOCK, `${text} one`, { baseText: text })
    await answer(0, 'failed')
    await refused
    const both = `${text} one${nextText}`
    void page.getState().mergeInto(NEXT, BLOCK, both, { baseText: `${text} one` })
    const typed = page.getState().edit(BLOCK, `${both}!`, { baseText: both })
    await answer(1, 'failed')
    await answer(2, 'stored')

    expect(await typed).toBe(true)
    expect(stored(BLOCK)).toContain(`${text} one`)
  })

  it('a reverted edit after a merge that fails puts back the text before the merge', async () => {
    const both = `${text}${nextText}`
    void page.getState().mergeInto(NEXT, BLOCK, both, { baseText: text })
    const last = page
      .getState()
      .edit(BLOCK, `[x] ${both}`, { baseText: both, revertOnFailure: true })
    await answer(0, 'failed')
    await answer(1, 'failed')

    expect(await last).toBe(false)
    expect(shown(BLOCK)).toBe(text)
  })

  for (const editor of ['shows', 'does not show'] as const) {
    it(`typing while a list style is cleared, in an editor that ${editor} a peer’s text, keeps it once`, async () => {
      heldCommands.push('delete_property')
      peerEdits(`${text} peer`)
      const heading = page.getState().edit(BLOCK, `# ${text}`, { baseText: text })
      await answer(0, 'stored')
      await vi.waitFor(() => expect(sent).toContain('delete_property'))
      expect(shown(BLOCK)).toBe(`# ${text} peer`)
      const typed =
        editor === 'shows'
          ? page.getState().edit(BLOCK, `# ${text} peer!`, { baseText: `# ${text} peer` })
          : page.getState().edit(BLOCK, `# ${text}!`, { baseText: text })
      await answer(1, 'stored')
      await answer(2, 'stored')

      expect(await Promise.all([heading, typed])).toEqual([true, true])
      expect([...(stored(BLOCK).match(/peer/g) ?? [])]).toEqual(['peer'])
      expect(stored(BLOCK)).toContain('!')
    })
  }

  it('typing on a peer’s text that is refused stays unsaved from that text', async () => {
    heldCommands.push('delete_property')
    peerEdits(`${text} peer`)
    const heading = page.getState().edit(BLOCK, `# ${text}`, { baseText: text })
    await answer(0, 'stored')
    await vi.waitFor(() => expect(sent).toContain('delete_property'))
    const typed = page.getState().edit(BLOCK, `# ${text} peer!`, { baseText: `# ${text} peer` })
    await answer(1, 'stored')
    await answer(2, 'failed')

    expect(await Promise.all([heading, typed])).toEqual([true, false])
    expect(unsavedEdit(BLOCK)?.base).toBe(`# ${text} peer`)
  })

  it('a peer’s text is shown once the newest save of a block has it', async () => {
    peerEdits(`Peer: ${text}`)
    void page.getState().edit(BLOCK, `${text} one`, { baseText: text })
    void page.getState().edit(BLOCK, `${text} one two`, { baseText: text })
    void page.getState().edit(BLOCK, `${text} one`, { baseText: text })
    await answer(0, 'stored')
    await vi.waitFor(() => expect(held).toHaveLength(2))
    const typedOn = shown(BLOCK) ?? ''
    const last = page.getState().edit(BLOCK, `${typedOn}!`, { baseText: typedOn })
    for (const n of [1, 2, 3]) await answer(n, 'stored')

    expect(await last).toBe(true)
    expect([shown(BLOCK), stored(BLOCK)]).toEqual([`Peer: ${text} one!`, `Peer: ${text} one!`])
  })
})
