/**
 * The message of a page undo or redo, on the real Toaster, over the tauri-mock
 * backend and a page store mounted as a provider registers it: what it names,
 * what its button does, and when it goes.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import type { StoreApi } from 'zustand'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { Toaster } from '@/components/ui/sonner'
import { performPageRedo, performPageUndo } from '@/hooks/useUndoShortcuts'
import type { BlockRow, OpRef } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { getPageStore, PageBlockStoreProvider, type PageBlockState } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

vi.mock('sonner', async (importActual) => await importActual<typeof import('sonner')>())

const { PAGE_GETTING_STARTED: PAGE, PAGE_QUICK_NOTES: OTHER, SPACE_PERSONAL } = SEED_IDS
/** A block of a page that no test opens. */
const IDEAS_ELSEWHERE = SEED_IDS.BLOCK_QN_1
const scope = { kind: 'active', space_id: SPACE_PERSONAL }

let store: StoreApi<PageBlockState>

const add = (content: string): string =>
  (
    dispatch('create_block', {
      blockType: 'content',
      content,
      parentId: PAGE,
      index: null,
      scope,
    }) as {
      id: string
    }
  ).id

/** The page's block texts as the backend holds them. */
const stored = (): (string | null)[] =>
  (
    dispatch('list_blocks', { request: { parentId: PAGE, limit: 100 }, scope }) as {
      items: { content: string | null }[]
    }
  ).items.map((row) => row.content)

const idOf = (text: string): string => {
  const block = store.getState().blocks.find((b) => b.content === text)
  if (block === undefined) throw new Error(`no block says ${text}`)
  return block.id
}

/** Changes made within one window are one step, so the clock moves on between steps. */
const nextStep = () => vi.setSystemTime(Date.now() + 60_000)

/** The messages on screen, without one that is on its way out. */
const messages = () => [
  ...document.querySelectorAll<HTMLElement>('[data-sonner-toast][data-removed="false"]'),
]

/** Sooner than the five seconds a message stays by itself, which would hide one too many. */
const SOON = { timeout: 2_000 }
const expectNoMessage = () => waitFor(() => expect(messages()).toHaveLength(0), SOON)

/** The one message on screen says `text`, and nothing else is left beside it. */
async function expectMessage(text: string): Promise<HTMLElement> {
  await waitFor(() => {
    expect(messages().map((el) => el.querySelector('[data-title]')?.textContent)).toEqual([text])
  }, SOON)
  return messages()[0] as HTMLElement
}

/** Sonner draws a message on the next timer turn, and loses a dismissal that comes before. */
const drawn = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

/** A step ends with its message drawn: Sonner cannot take away one it has yet to draw. */
const step = async (take: typeof performPageUndo) => {
  const taken = await act(() => take(PAGE))
  await drawn()
  return taken
}
const undo = () => step(performPageUndo)
const redo = () => step(performPageRedo)
const press = async (name: string) =>
  await userEvent.click(within(messages()[0] as HTMLElement).getByRole('button', { name }))

describe('the message of a page undo or redo (#7599)', () => {
  let unmountPage: () => void

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    seedBlocks()
    useUndoStore.setState({ pages: new Map(), undone: new Set() })
    useSpaceStore.setState({ currentSpaceId: SPACE_PERSONAL })
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({}, { fallback: async (cmd, args) => dispatch(cmd, args) }),
    )
    const rows = dispatch('list_blocks', { request: { parentId: PAGE, limit: 100 }, scope }) as {
      items: { id: string }[]
    }
    for (const row of rows.items) dispatch('delete_block', { blockId: row.id })
    for (const text of ['First idea', 'Second idea', 'Third idea']) add(text)
    nextStep()
    render(<Toaster />)
    unmountPage = render(
      <PageBlockStoreProvider pageId={PAGE}>{null}</PageBlockStoreProvider>,
    ).unmount
    store = getPageStore(PAGE) as StoreApi<PageBlockState>
    await act(() => store.getState().load())
  })

  afterEach(async () => {
    act(() => {
      toast.dismiss()
    })
    await expectNoMessage()
    vi.useRealTimers()
  })

  // Sonner lets go of a dismissed message 200 ms later, which needs a window still there.
  afterAll(() => new Promise((resolve) => setTimeout(resolve, 200)))

  it('names the block that came back, and Redo and Undo go back and forth', async () => {
    await act(() => store.getState().remove(idOf('Second idea')))

    expect(await undo()).toBe(true)
    await expectMessage('Undid delete: “Second idea”')
    expect(stored()).toEqual(['First idea', 'Second idea', 'Third idea'])

    await press('Redo')
    await expectMessage('Redid delete: “Second idea”')
    expect(stored()).toEqual(['First idea', 'Third idea'])

    await press('Undo')
    const message = await expectMessage('Undid delete: “Second idea”')
    expect(stored()).toEqual(['First idea', 'Second idea', 'Third idea'])
    expect(await axe(message)).toHaveNoViolations()
  })

  describe('scrolls to what it changed', () => {
    const scrolled = vi.fn()
    /** Two frames on: an editor put back on its block scrolls to its caret in the first. */
    const twoFrames = () =>
      act(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          }),
      )
    /** `el`, drawn from `top` to `bottom` on the screen. */
    const drawnAt = <T extends HTMLElement>(el: T, [top, bottom]: [number, number]): T => {
      el.getBoundingClientRect = () => ({ top, bottom }) as DOMRect
      return el
    }
    let pane: HTMLElement

    beforeEach(() => {
      scrolled.mockClear()
      pane = drawnAt(document.createElement('ul'), [100, 500])
      document.body.append(pane)
    })
    afterEach(() => pane.remove())

    const rowAt = (id: string, place: [number, number]): void => {
      const row = drawnAt(document.createElement('li'), place)
      row.dataset['blockId'] = id
      row.scrollIntoView = (how) => scrolled(id, how)
      pane.append(row)
    }

    // The pane shows 100 to 500 of a window that is 768 high.
    it.each<[string, string, [number, number], boolean]>([
      ['above the pane', 'auto', [60, 100], true],
      ['with its last line in the pane', 'auto', [60, 101], false],
      ['with its first line in the pane', 'auto', [499, 540], false],
      ['below the pane', 'auto', [500, 540], true],
      ['above the window, where no pane scrolls', 'visible', [-40, 0], true],
      ['at the top of the window, where no pane scrolls', 'visible', [-40, 1], false],
      ['at the bottom of the window, where no pane scrolls', 'visible', [767, 800], false],
      ['below the window, where no pane scrolls', 'visible', [768, 800], true],
    ])('for a block %s', async (_where, overflowY, place, scrolls) => {
      pane.style.overflowY = overflowY
      const id = idOf('First idea')
      await act(() => store.getState().edit(id, 'First idea, reworded'))
      rowAt(id, place)
      await undo()
      await twoFrames()
      expect(scrolled.mock.calls).toEqual(scrolls ? [[id, { block: 'center' }]] : [])
    })

    it('for several blocks, unless one of them is on the screen', async () => {
      pane.style.overflowY = 'auto'
      const ids = [idOf('Second idea'), idOf('Third idea')]
      await act(() => store.getState().removeMany(ids))
      for (const id of ids) rowAt(id, [600, 640])
      await undo()
      await twoFrames()
      expect(scrolled).toHaveBeenCalledOnce()

      scrolled.mockClear()
      drawnAt(pane.lastElementChild as HTMLElement, [200, 240])
      await redo()
      await twoFrames()
      expect(scrolled).not.toHaveBeenCalled()
    })
  })

  it('names a deleted page by its title', async () => {
    const { op_refs } = dispatch('delete_block', { blockId: PAGE }) as { op_refs: OpRef[] }
    act(() => useUndoStore.getState().onNewAction(PAGE, op_refs))

    expect(await undo()).toBe(true)
    const message = await expectMessage('Undid delete: “Getting Started”')
    // The delete had closed the page, so its message opens it; Ctrl+Y redoes.
    expect(within(message).getByRole('button', { name: 'Open' })).toBeVisible()
    expect(await redo()).toBe(true)
    // Beside the open page's own word that it is in the trash.
    await waitFor(() => {
      const titles = messages().map((el) => el.querySelector('[data-title]')?.textContent)
      expect(titles).toContain('Redid delete: “Getting Started”')
    }, SOON)
    expect(screen.getByRole('button', { name: 'Undo' })).toBeVisible()
  })

  it('says only that a page came back while its title is not known', async () => {
    const { op_refs } = dispatch('delete_block', { blockId: PAGE }) as { op_refs: OpRef[] }
    act(() => useUndoStore.getState().onNewAction(PAGE, op_refs))
    useResolveStore.setState({ cache: new Map() })
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands(
        { get_block: () => Promise.reject(new Error('busy')) },
        { fallback: async (cmd, args) => dispatch(cmd, args) },
      ),
    )

    expect(await undo()).toBe(true)
    await expectMessage('Undid delete')
  })

  it('answers a click on Redo while more is left to redo', async () => {
    await act(() => store.getState().remove(idOf('Second idea')))
    nextStep()
    await act(() => store.getState().remove(idOf('Third idea')))
    await undo()
    await undo()
    await expectMessage('Undid delete: “Second idea”')

    await press('Redo')
    await expectMessage('Redid delete: “Second idea”')
    expect(stored()).toEqual(['First idea', 'Third idea'])
  })

  it('names a new block its undo takes away, and still as new once it is redone', async () => {
    await act(() => store.getState().createBelow(idOf('Third idea'), 'Fourth idea'))

    await undo()
    await expectMessage('Undid new block: “Fourth idea”')
    await redo()
    await expectMessage('Redid new block: “Fourth idea”')
    await undo()
    await expectMessage('Undid new block: “Fourth idea”')
    await redo()
    await expectMessage('Redid new block: “Fourth idea”')
  })

  it('shows the first line of a long text as it reads on the page, shortened', async () => {
    act(() => useResolveStore.getState().set(OTHER, 'Quick Notes', false))
    const id = idOf('First idea')
    const text = `## See [[${OTHER}]] before **anything** else gets decided\nand a second line`
    await act(() => store.getState().edit(id, text))
    nextStep()
    await act(() => store.getState().remove(id))

    await undo()
    await expectMessage('Undid delete: “See Quick Notes before anything else ge…”')
  })

  it('names an edit by the text left after it, or the one it took when none is', async () => {
    await act(() => store.getState().edit(idOf('First idea'), 'First idea, reworded'))
    nextStep()
    await act(() => store.getState().createBelow(idOf('Third idea'), ''))
    nextStep()
    await act(() => store.getState().edit(idOf(''), 'typed into it \nand on'))

    await undo()
    await expectMessage('Undid edit: “typed into it”')
    await undo()
    await expectMessage('Undid new block')
    await undo()
    await expectMessage('Undid edit: “First idea”')
  })

  it('says only the kind of change for the page itself', async () => {
    const warn = vi.spyOn(logger, 'warn')
    const { op_refs } = dispatch('set_property', {
      blockId: PAGE,
      key: 'source',
      value: {
        value_text: 'draft',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    }) as { op_refs: OpRef[] }
    act(() => useUndoStore.getState().onNewAction(PAGE, op_refs))

    await undo()
    const message = await expectMessage('Undid property change')
    expect(within(message).getByRole('button', { name: 'Redo' })).toBeVisible()
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it.each([
    ['set_todo_state', { state: 'DONE', skipOccurrence: false }, 'task state change'],
    ['set_due_date', { date: '2099-01-02' }, 'date change'],
    ['set_priority', { level: '1' }, 'priority change'],
  ])(
    'says what %s changed, undone and redone, and undone again (#8049)',
    async (cmd, args, what) => {
      const id = idOf('First idea')
      dispatch('set_todo_state', { blockId: id, state: 'TODO', skipOccurrence: false })
      nextStep()
      const { op_refs } = dispatch(cmd, { blockId: id, ...args }) as { op_refs: OpRef[] }
      act(() => useUndoStore.getState().onNewAction(PAGE, op_refs))

      await undo()
      await expectMessage(`Undid ${what}: “First idea”`)
      await redo()
      await expectMessage(`Redid ${what}: “First idea”`)
      await undo()
      await expectMessage(`Undid ${what}: “First idea”`)
    },
  )

  it('says one change for a reopened task, whose completion time goes with it', async () => {
    const id = idOf('First idea')
    dispatch('set_todo_state', { blockId: id, state: 'DONE', skipOccurrence: false })
    const { op_refs } = dispatch('set_todo_state', {
      blockId: id,
      state: 'TODO',
      skipOccurrence: false,
    }) as { op_refs: OpRef[] }
    act(() => useUndoStore.getState().onNewAction(PAGE, op_refs))

    await undo()
    await expectMessage('Undid task state change: “First idea”')
  })

  it.each([
    ['whose text cannot be read', () => Promise.reject({ kind: 'internal', message: 'no answer' })],
    [
      'without text',
      () =>
        Promise.resolve({
          ...(dispatch('get_block', { blockId: PAGE }) as BlockRow),
          content: null,
        }),
    ],
  ])('says only the kind of change for a block %s', async (_what, get_block) => {
    const { op_refs } = dispatch('edit_block', { blockId: IDEAS_ELSEWHERE, toText: 'Other' }) as {
      op_refs: OpRef[]
    }
    act(() => useUndoStore.getState().onNewAction(PAGE, op_refs))
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({ get_block }, { fallback: async (cmd, args) => dispatch(cmd, args) }),
    )

    await undo()
    await expectMessage('Undid edit')
  })

  it('names the block of a page that is not open too', async () => {
    const id = idOf('First idea')
    act(unmountPage)
    const { op_refs } = dispatch('edit_block', { blockId: id, toText: 'Reworded' }) as {
      op_refs: OpRef[]
    }
    // As a change made from the Agenda records it (`recordBlockWrite`).
    act(() => useUndoStore.getState().onNewAction(PAGE, op_refs))

    expect(await undo()).toBe(true)
    await expectMessage('Undid edit: “First idea”')
    expect(stored()).toEqual(['First idea', 'Second idea', 'Third idea'])
  })

  it('counts the changes of a step, and one block’s typing as one', async () => {
    const id = idOf('First idea')
    await act(() => store.getState().edit(id, 'First idea,'))
    await act(() => store.getState().edit(id, 'First idea, typed on'))
    nextStep()
    await act(() => store.getState().removeMany([idOf('Second idea'), idOf('Third idea')]))

    await undo()
    await expectMessage('Undid 2 changes')
    await undo()
    await expectMessage('Undid edit: “First idea”')
    await redo()
    await expectMessage('Redid edit: “First idea, typed on”')
    await redo()
    await expectMessage('Redid 2 changes')
  })

  it('is replaced by the one for nothing left', async () => {
    await act(() => store.getState().remove(idOf('Second idea')))
    await undo()
    await expectMessage('Undid delete: “Second idea”')
    await undo()
    const message = await expectMessage('Nothing left to undo from this visit.')
    expect(
      within(message)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Open history'])
  })

  it('comes to the front of the toasts each time, and stays its own five seconds', async () => {
    await act(() => store.getState().remove(idOf('Second idea')))
    nextStep()
    await act(() => store.getState().remove(idOf('Third idea')))

    await undo()
    const first = await expectMessage('Undid delete: “Third idea”')
    act(() => {
      toast('Copied')
    })
    await undo()
    await waitFor(() => {
      expect(messages().map((el) => el.querySelector('[data-title]')?.textContent)).toEqual([
        'Undid delete: “Second idea”',
        'Copied',
      ])
    }, SOON)
    expect(messages()[0]).toHaveAttribute('data-front', 'true')
    expect(messages()[0]).not.toBe(first)
  })

  it('shows for a press that lands while the one before is being closed', async () => {
    await act(() => store.getState().remove(idOf('Second idea')))
    nextStep()
    await act(() => store.getState().remove(idOf('Third idea')))
    await undo()
    await expectMessage('Undid delete: “Third idea”')

    await userEvent.click(messages()[0]?.querySelector('[data-close-button]') as HTMLElement)
    await undo()
    await expectMessage('Undid delete: “Second idea”')
  })

  it('never takes back a change its button’s press saves', async () => {
    await act(() => store.getState().remove(idOf('Second idea')))
    await undo()
    await redo()
    await expectMessage('Redid delete: “Second idea”')

    // Leaving the block for the button saves what was typed in it.
    const saved = store.getState().edit(idOf('First idea'), 'First idea, typed on')
    await press('Undo')
    await act(() => saved)
    await expectMessage('The page has changed since, so that is no longer possible')
    expect(stored()).toEqual(['First idea, typed on', 'Third idea'])
  })

  it('names a code block by its code, and a block that starts blank by its text', async () => {
    const code = idOf('First idea')
    const blank = idOf('Second idea')
    await act(() => store.getState().edit(code, '```js\nconst a = 1\n```'))
    await act(() => store.getState().edit(blank, '\nbelow a blank line'))
    nextStep()
    await act(() => store.getState().remove(code))
    nextStep()
    await act(() => store.getState().remove(blank))

    await undo()
    await expectMessage('Undid delete: “below a blank line”')
    await undo()
    await expectMessage('Undid delete: “const a = 1”')
  })

  it.each([
    ['Undid delete: “Second idea”', ['Second idea', 'Third idea']],
    ['Nothing left to undo from this visit.', ['Third idea']],
  ])(
    'is the last press’s, when the page reloads slower for the one before: %s',
    async (last, removed) => {
      for (const text of removed) {
        nextStep()
        await act(() => store.getState().remove(idOf(text)))
      }
      const load = store.getState().load
      let finishFirst = () => {}
      const firstLoad = new Promise<void>((resolve) => {
        finishFirst = resolve
      })
      store.setState({
        load: vi.fn(load).mockImplementationOnce(() => firstLoad.then(load)),
      })

      const first = performPageUndo(PAGE)
      await undo()
      await expectMessage(last)
      finishFirst()
      await act(() => first)
      await drawn()
      await expectMessage(last)
    },
  )

  it('stays for a redo when a second press finds none left', async () => {
    await act(() => store.getState().remove(idOf('Second idea')))
    await undo()
    await act(() => Promise.all([performPageRedo(PAGE), performPageRedo(PAGE)]))
    await drawn()
    await expectMessage('Redid delete: “Second idea”')
  })

  it('calls a step by the name it was recorded with, on a block where it changed one only', async () => {
    const styled = async (...texts: string[]) => {
      nextStep()
      const refs = texts.map((text) => {
        const args = { blockId: idOf(text), key: 'canvas_color', value: { value_text: 'red' } }
        return (dispatch('set_property', args) as { op_refs: OpRef[] }).op_refs
      })
      act(() =>
        useUndoStore
          .getState()
          .onNewAction(PAGE, refs.flat(), undefined, { merge: false, name: 'styleCard' }),
      )
    }

    await styled('First idea')
    await undo()
    await expectMessage('Undid card style: “First idea”')
    await redo()
    await expectMessage('Redid card style: “First idea”')
    await undo()
    await expectMessage('Undid card style: “First idea”')

    await styled('First idea', 'Second idea')
    await undo()
    await expectMessage('Undid card style')
  })

  it('says nothing is left only until there is something to undo', async () => {
    await undo()
    await expectMessage('Nothing left to undo from this visit.')
    act(() => useUndoStore.getState().beginVisit(OTHER))
    await drawn()
    expect(messages()).toHaveLength(1)

    await act(() => store.getState().remove(idOf('Second idea')))
    await expectNoMessage()
  })

  it('says nothing is left for a page that is not open', async () => {
    unmountPage()
    expect(await undo()).toBe(false)
    await expectMessage('Nothing left to undo from this visit.')
    // It stands through a change elsewhere: the page holds no history at all.
    act(() => useUndoStore.setState({ pages: new Map() }))
    await drawn()
    expect(messages()).toHaveLength(1)
  })

  it('goes away when the page is left', async () => {
    await act(() => store.getState().remove(idOf('Second idea')))
    await undo()
    await expectMessage('Undid delete: “Second idea”')

    unmountPage()
    await expectNoMessage()
  })

  it('goes away once its button would take a later change, and makes way for the next', async () => {
    await act(() => store.getState().remove(idOf('Second idea')))
    await undo()
    await redo()
    await expectMessage('Redid delete: “Second idea”')

    nextStep()
    await act(() => store.getState().edit(idOf('First idea'), 'First idea, reworded'))
    await expectNoMessage()
    await undo()
    await expectMessage('Undid edit: “First idea”')
  })

  it('is not shown when the page was left before the undo finished', async () => {
    await act(() => store.getState().remove(idOf('Second idea')))
    const undone = performPageUndo(PAGE)
    unmountPage()
    expect(await act(() => undone)).toBe(true)
    expect(stored()).toEqual(['First idea', 'Second idea', 'Third idea'])
    await drawn()
    expect(messages()).toHaveLength(0)
  })
})
