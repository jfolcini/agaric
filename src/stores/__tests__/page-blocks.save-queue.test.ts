/**
 * A save of a block's text sent while an earlier one is unanswered (#7625): it goes out after
 * the answer, rebased from the text the earlier save stored, or from the text before it when
 * that failed. The backend is the tauri mock, whose rebase is pinned to the real one.
 */

import { invoke } from '@tauri-apps/api/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { answerInvokeFromMock } from '@/__tests__/helpers/invoke'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { createPageBlockStore } from '@/stores/page-blocks'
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
  /** The held saves in the order they went out; each stores or fails when called. */
  let sent: Array<(outcome: Outcome) => void>
  let commandsSent: string[]
  let heldCommands: string[]

  beforeEach(async () => {
    vi.clearAllMocks()
    await answerInvokeFromMock(mockedInvoke)
    useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
    page = createPageBlockStore(SEED_IDS.PAGE_GETTING_STARTED)
    await page.getState().load()
    text = shown(BLOCK) ?? ''
    nextText = shown(NEXT) ?? ''
    sent = []
    commandsSent = []
    heldCommands = ['edit_block', 'split_block', 'merge_blocks']
    const answerNow = mockedInvoke.getMockImplementation() as typeof invoke
    mockedInvoke.mockImplementation((cmd, args, options) => {
      commandsSent.push(cmd)
      if (!heldCommands.includes(cmd)) return answerNow(cmd, args, options)
      return new Promise((resolve, reject) => {
        sent.push((outcome) => {
          if (outcome === 'stored') resolve(answerNow(cmd, args, options))
          else reject(new Error('disk I/O error'))
        })
      })
    })
  })

  const shown = (id: string) => page.getState().blocksById.get(id)?.content
  const stored = (id: string) =>
    (dispatch('get_block', { blockId: id }) as { content: string }).content
  const peerEdits = (toText: string) => dispatch('edit_block', { blockId: BLOCK, toText })

  /** Answer the save that went out `n`th (from 0), waiting for it to go out. */
  async function answer(n: number, outcome: Outcome) {
    await vi.waitFor(() => expect(sent).toHaveLength(n + 1))
    sent[n]?.(outcome)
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
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    peerEdits(`Peer: ${text} one`)
    await answer(1, 'failed')
    await answer(2, 'stored')

    expect(await last).toBe(true)
    expect(stored(BLOCK)).toBe(`Peer: ${text} one two three`)
  })

  it('two edits that both fail put back the text from before the first', async () => {
    void page.getState().edit(BLOCK, `${text} one`, { baseText: text })
    const last = page.getState().edit(BLOCK, `${text} one two`, { baseText: text })
    await answer(0, 'failed')
    await answer(1, 'failed')

    expect(await last).toBe(false)
    expect(shown(BLOCK)).toBe(text)
  })

  it('an edit that fails after a stored one puts back the stored text', async () => {
    void page.getState().edit(BLOCK, `${text} one`, { baseText: text })
    peerEdits(`Peer: ${text}`)
    const last = page.getState().edit(BLOCK, `${text} one two`, { baseText: text })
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
    expect(commandsSent).toEqual(['edit_block'])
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

  it('an edit that fails after a split or a merge puts back what that stored', async () => {
    const [head, tail] = [text.slice(0, 5), text.slice(5)]
    peerEdits(`Peer: ${text}`)
    void page.getState().splitOff(BLOCK, head, tail, NEW_ID, { baseText: text })
    const afterSplit = page.getState().edit(BLOCK, `${head}.`, { baseText: head })
    await answer(0, 'stored')
    await answer(1, 'failed')
    expect(await afterSplit).toBe(false)
    expect(shown(BLOCK)).toBe(`Peer: ${head}`)

    void page.getState().mergeInto(NEW_ID, BLOCK, text, { baseText: head })
    const afterMerge = page.getState().edit(BLOCK, `${text}.`, { baseText: text })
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
      await vi.waitFor(() => expect(sent).toHaveLength(2))
      expect(commandsSent.filter((cmd) => /delete|merge/.test(cmd))).toEqual([])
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

  it('a delete goes out at once under an unanswered save of another block', async () => {
    void page.getState().edit(BLOCK, `${text}!`, { baseText: text })
    void page.getState().remove(NEXT)
    expect(commandsSent).toEqual(['edit_block', 'delete_block'])
  })

  for (const outcome of ['stored', 'failed'] as const) {
    it(`a command’s text goes out after two saves, and typing after it is kept when it is ${outcome}`, async () => {
      void page.getState().edit(BLOCK, `${text} one`, { baseText: text })
      void page.getState().edit(BLOCK, `${text} one two /h1`, { baseText: text })
      const heading = `# ${text} one two`
      const written = page
        .getState()
        .sendText(BLOCK, heading)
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
      .sendText(BLOCK, `# ${text}`)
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

  it('an edit that fails after a command’s text puts that text back', async () => {
    void page.getState().sendText(BLOCK, `# ${text}`)
    const typed = page.getState().edit(BLOCK, `# ${text}.`, { baseText: `# ${text}` })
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
    commandsSent = []

    void page.getState().createBelow(LOWER, 'new')
    expect(commandsSent).toEqual(['create_block'])
  })

  it('a merge waits for the create of the block it deletes', async () => {
    heldCommands = ['create_block']
    void page.getState().createBelow(BLOCK, 'new', NEW_ID)
    const merge = page.getState().mergeInto(NEW_ID, BLOCK, `${text}new`, { baseText: text })
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(commandsSent).toEqual(['create_block'])
    await answer(0, 'stored')

    expect(await merge).toBe(true)
    expect(stored(BLOCK)).toBe(`${text}new`)
  })

  it('a command’s text waits for the block’s create', async () => {
    heldCommands = ['create_block']
    void page.getState().createBelow(BLOCK, '', NEW_ID)
    const written = page.getState().sendText(NEW_ID, '# new')
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(commandsSent).toEqual(['create_block'])
    await answer(0, 'stored')

    expect((await written).content).toBe('# new')
  })

  it('a create started in any tick after a save answers goes out after the delete it held', async () => {
    heldCommands = []
    for (let ticks = 0; ticks < 20; ticks++) {
      const block = await page.getState().createBelow(LOWER, 'gone')
      if (block === null) throw new Error('the block was not created')
      heldCommands = ['edit_block']
      sent = []
      void page.getState().edit(block, 'typed', { baseText: 'gone' })
      const gone = page.getState().remove(block)
      commandsSent = []
      await answer(0, 'stored')
      for (let tick = 0; tick < ticks; tick++) await Promise.resolve()
      const created = page.getState().createBelow(LOWER, 'new')
      await Promise.all([gone, created])

      expect(commandsSent, `after ${ticks} ticks`).toEqual(['delete_block', 'create_block'])
    }
  })
})
