/**
 * CanvasView's new cards: a double-click on empty canvas, the *Add card* button and `N`
 * each add one card and open the editor in it, the button and `N` at the first free spot from the
 * middle of the view. A card left blank when its edit ends is taken back out of history, so the
 * next undo is the action before it; one given text is one undo entry with the text it was given.
 * Over the mock backend with the real editor; the fixtures size the viewport, so the board opens at
 * 100 % and a screen pixel is a world pixel. `e2e/canvas-create.spec.ts` runs the same on the real
 * backend.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/core'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  SCOPE,
  seedCanvas,
  setText,
  sizeCanvasViewport,
  storedRect,
  withBackend,
} from '@/components/canvas/__tests__/canvas-fixtures'
import { CanvasView } from '@/components/canvas/CanvasView'
import { getActiveEditor, setActiveEditor } from '@/editor/active-editor'
import { CONTENT_COMMIT_DEBOUNCE_MS } from '@/hooks/useDebouncedContentCommit'
import type { BlockRow } from '@/lib/bindings'
import { UNDO_GROUP_WINDOW_MS } from '@/lib/constants'
import { t } from '@/lib/i18n'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { useBlockStore } from '@/stores/blocks'
import { getPageStore, PageBlockStoreProvider } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

/**
 * Alpha at (0, 0) and Beta at (400, 0): the board opens at 100 %, its middle, world (320, 60), at
 * the middle of the 1,000 × 600 viewport, so screen (x, y) is world (x − 180, y − 240).
 */
async function openBoard(): Promise<{ pageId: string; alpha: string; beta: string }> {
  const { pageId, ids } = seedCanvas([
    ['Alpha', '[0,0,240,120]'],
    ['Beta', '[400,0,240,120]'],
  ])
  render(
    <PageBlockStoreProvider pageId={pageId}>
      <CanvasView pageId={pageId} pageTitle="Board" />
    </PageBlockStoreProvider>,
  )
  await waitFor(() => expect(cardEls()).toHaveLength(2))
  const [alpha = '', beta = ''] = ids
  return { pageId, alpha, beta }
}

const viewport = () => screen.getByTestId('canvas-viewport')
const cardEls = () => screen.queryAllByTestId('canvas-card')
const cardIds = () => cardEls().map((el) => el.dataset['cardId'])
const editingIds = () =>
  cardEls()
    .filter((el) => el.hasAttribute('data-editing'))
    .map((el) => el.dataset['cardId'])
const undoStack = (pageId: string) => useUndoStore.getState().pages.get(pageId)?.undoStack ?? []

/** The page's blocks the backend holds, in sibling order. */
const storedBlocks = (pageId: string): BlockRow[] =>
  (dispatch('load_page_subtree', { rootBlockId: pageId, scope: SCOPE }) as { blocks: BlockRow[] })
    .blocks

/** Let the answers given so far, and a press's deferred swap, land. */
const landed = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

/** The one card that is neither of `known`, once it holds the focused editor. */
async function newCardEditor(known: readonly string[]): Promise<{ id: string; editor: Editor }> {
  let id = ''
  await waitFor(() => {
    const fresh = cardEls().filter((el) => !known.includes(el.dataset['cardId'] ?? ''))
    expect(fresh).toHaveLength(1)
    id = fresh[0]?.dataset['cardId'] ?? ''
    const dom = fresh[0]?.querySelector('.ProseMirror')
    expect(dom).not.toBeNull()
    expect(document.activeElement).toBe(dom)
  })
  return { id, editor: getActiveEditor() as Editor }
}

/** How many times the view has sent command `cmd`. */
const sent = (cmd: string): number =>
  vi.mocked(invoke).mock.calls.filter(([called]) => called === cmd).length

const addCardButton = () => screen.getByRole('button', { name: t('canvas.addCard') })

const press = (editor: Editor, key: string): boolean => fireEvent.keyDown(editor.view.dom, { key })

/** Move Alpha one step right, the action before a card is made; resolves its undo entry. */
async function nudgeAlpha(pageId: string) {
  fireEvent.pointerDown(cardEls()[0] as HTMLElement, {
    pointerId: 1,
    pointerType: 'mouse',
    button: 0,
    buttons: 1,
  })
  fireEvent.pointerUp(viewport(), { pointerId: 1, pointerType: 'mouse', button: 0 })
  fireEvent.keyDown(viewport(), { key: 'ArrowRight' })
  fireEvent.keyUp(viewport(), { key: 'ArrowRight' })
  await waitFor(() => expect(undoStack(pageId)).toHaveLength(1))
  return undoStack(pageId)[0]
}

/**
 * Stamp what follows a second later, out of the undo group of what came before: the positional
 * undo groups ops by their stamps, and the fixtures' seed is stamped all at once.
 */
function aSecondLater(): void {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.now() + 1000)
}

/** Let `ms` go by, with what it brings, on the clock `useFakeTimers` started. */
const goBy = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

/** Undo on `pageId` as Ctrl+Z does, once every answer so far has landed. */
const undo = (pageId: string) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await useUndoStore.getState().undo(pageId)
  })

let restoreViewport = (): void => {}

beforeEach(() => {
  vi.clearAllMocks()
  restoreViewport = sizeCanvasViewport()
  seedBlocks()
  useResolveStore.setState({ cache: new Map(), version: 0 })
  useSpaceStore.setState({ currentSpaceId: SCOPE.space_id })
  useUndoStore.setState({ pages: new Map() })
  useBlockStore.setState({ focusedBlockId: null })
  setActiveEditor(null)
  withBackend()
})

afterEach(() => {
  restoreViewport()
  vi.useRealTimers()
})

describe('CanvasView new cards: making one', () => {
  it.each([
    // Centred on the pointer, on the grid: world (720, 260) less half a card.
    [
      'a double-click on empty canvas',
      () => fireEvent.doubleClick(viewport(), { clientX: 900, clientY: 500 }),
      '[600,200,240,120]',
    ],
    // Centred in the view, world (320, 60) less half a card, Alpha and Beta take (200, 0); the
    // next spot tried, one step down, is free.
    ['the Add card button', () => fireEvent.click(addCardButton()), '[200,200,240,120]'],
    ['N on the canvas', () => fireEvent.keyDown(viewport(), { key: 'n' }), '[200,200,240,120]'],
  ])('%s adds one card, open for editing, its create one undo entry', async (_how, make, rect) => {
    const { pageId, alpha, beta } = await openBoard()

    act(() => void make())
    const { id, editor } = await newCardEditor([alpha, beta])

    expect(cardIds()).toEqual([alpha, beta, id])
    expect(editingIds()).toEqual([id])
    expect(editor.getText()).toBe('')
    expect(storedRect(id)).toBe(rect)
    expect(storedBlocks(pageId).map((b) => [b.id, b.content])).toEqual([
      [alpha, 'Alpha'],
      [beta, 'Beta'],
      [id, ''],
    ])
    expect(undoStack(pageId).map((entry) => entry.coalesceKey)).toEqual([`edit:${id}`])
  })

  it('the Add card button names itself and its key in its tooltip', async () => {
    const user = userEvent.setup()
    await openBoard()

    await user.hover(addCardButton())

    const tip = (await screen.findAllByRole('tooltip'))[0]
    expect(tip).toHaveTextContent(t('canvas.addCard'))
    expect(tip?.querySelector('kbd')).toHaveTextContent('N')
  })

  it('a double-click on a card still edits that card and adds none', async () => {
    const { pageId, beta } = await openBoard()

    fireEvent.doubleClick(cardEls()[1] as HTMLElement)
    await waitFor(() => expect(editingIds()).toEqual([beta]))
    await landed()

    expect(cardEls()).toHaveLength(2)
    expect(storedBlocks(pageId)).toHaveLength(2)
  })

  it('a refused create says why and leaves no card', async () => {
    const { pageId } = await openBoard()
    withBackend((cmd) =>
      cmd === 'create_blocks_batch'
        ? Promise.reject({ kind: 'database', message: 'disk full' })
        : undefined,
    )

    fireEvent.click(addCardButton())

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(toast.error).toHaveBeenCalledWith(t('canvas.createFailed', { reason: 'disk full' }))
    expect(cardEls()).toHaveLength(2)
    expect(storedBlocks(pageId)).toHaveLength(2)
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
  })

  it('a refused create holds back neither the next create nor a later read of the page', async () => {
    const { pageId, alpha, beta } = await openBoard()
    withBackend((cmd) =>
      cmd === 'create_blocks_batch'
        ? Promise.reject({ kind: 'database', message: 'disk full' })
        : undefined,
    )
    fireEvent.click(addCardButton())
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    withBackend()

    fireEvent.click(addCardButton())
    const { id } = await newCardEditor([alpha, beta])
    expect(cardIds()).toEqual([alpha, beta, id])
    expect(storedRect(id)).toBe('[200,200,240,120]')
    press(getActiveEditor() as Editor, 'Escape')
    await landed()

    // Moved by another writer: the page's next read draws it there.
    setText(beta, 'canvas_rect', '[400,300,240,120]')
    act(() => void getPageStore(pageId)?.getState().load())
    await waitFor(() => expect((cardEls()[1] as HTMLElement).style.transform).toContain('300px'))
  })

  it('a create answered after the view went leaves no card and no focus', async () => {
    const { pageId } = await openBoard()
    let answer = (): void => {}
    withBackend(async (cmd) => {
      if (cmd === 'create_blocks_batch') await new Promise<void>((resolve) => (answer = resolve))
      return undefined
    })

    fireEvent.click(addCardButton())
    await waitFor(() => expect(storedBlocks(pageId)).toHaveLength(2))
    cleanup()
    useUndoStore.getState().clearPage(pageId)
    await act(async () => {
      answer()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    await waitFor(() => expect(storedBlocks(pageId)).toHaveLength(2))
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    expect(undoStack(pageId)).toEqual([])
  })

  it('the empty state offers Add card, and passes axe', async () => {
    const { pageId } = seedCanvas([])
    const { container } = render(
      <PageBlockStoreProvider pageId={pageId}>
        <CanvasView pageId={pageId} pageTitle="Board" />
      </PageBlockStoreProvider>,
    )
    const empty = await screen.findByRole('region', { name: t('canvas.empty') })
    expect(within(empty).getByText(t('canvas.emptyHint'))).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()

    fireEvent.click(within(empty).getByRole('button', { name: t('canvas.addCard') }))
    const { id } = await newCardEditor([])

    expect(storedRect(id)).not.toBeNull()
    expect(screen.queryByRole('region', { name: t('canvas.empty') })).not.toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('CanvasView new cards: ending the edit', () => {
  it('a card left blank is removed by Escape, and the next undo is the action before it', async () => {
    const { pageId, alpha, beta } = await openBoard()
    const nudge = await nudgeAlpha(pageId)

    fireEvent.keyDown(viewport(), { key: 'n' })
    const { editor } = await newCardEditor([alpha, beta])
    press(editor, 'Escape')
    await waitFor(() => expect(cardIds()).toEqual([alpha, beta]))

    expect(storedBlocks(pageId).map((b) => b.id)).toEqual([alpha, beta])
    expect(undoStack(pageId)).toEqual([nudge])
    await undo(pageId)
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    // Redo has the nudge alone: the card is not one of its steps.
    await act(async () => {
      await useUndoStore.getState().redo(pageId)
      await useUndoStore.getState().redo(pageId)
    })
    expect(storedRect(alpha)).toBe('[10,0,240,120]')
    expect(storedBlocks(pageId).map((b) => b.id)).toEqual([alpha, beta])
  })

  it('a card left blank on a page with nothing to undo: the next undo is the write before it', async () => {
    const { pageId, alpha, beta } = await openBoard()
    // A write from elsewhere, such as an agent's, which the page has no undo entry for.
    aSecondLater()
    setText(beta, 'canvas_rect', '[400,200,240,120]')
    aSecondLater()

    fireEvent.keyDown(viewport(), { key: 'n' })
    const { editor } = await newCardEditor([alpha, beta])
    press(editor, 'Escape')
    await waitFor(() => expect(cardIds()).toEqual([alpha, beta]))
    expect(undoStack(pageId)).toEqual([])
    await undo(pageId)

    expect(storedRect(beta)).toBe('[400,0,240,120]')
    expect(storedBlocks(pageId).map((b) => b.id)).toEqual([alpha, beta])
  })

  it('a card left blank after the undo stack was reset: the next undo is the action before', async () => {
    const { pageId, alpha, beta } = await openBoard()
    aSecondLater()
    await nudgeAlpha(pageId)
    // Another writer's op resets the stack; the nudge is reached positionally.
    useUndoStore.getState().reanchorAfterRemoteOps(pageId)
    aSecondLater()

    fireEvent.keyDown(viewport(), { key: 'n' })
    const { editor } = await newCardEditor([alpha, beta])
    press(editor, 'Escape')
    await waitFor(() => expect(cardIds()).toEqual([alpha, beta]))
    await undo(pageId)

    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    expect(storedBlocks(pageId).map((b) => b.id)).toEqual([alpha, beta])
  })

  it.each([
    ['answered at once', 0],
    ['answered late', 300],
  ])(
    'a card whose saved text was erased goes, its erase %s, and the next undo is the action before',
    async (_when, delay) => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      const { pageId, alpha, beta } = await openBoard()
      const nudge = await nudgeAlpha(pageId)
      // Written at once, answered `delay` later.
      withBackend(async (cmd, args) => {
        if (cmd !== 'edit_block' || (args as { toText: string }).toText !== '') return undefined
        const written = dispatch(cmd, args)
        await new Promise((resolve) => setTimeout(resolve, delay))
        return written
      })

      fireEvent.keyDown(viewport(), { key: 'n' })
      const { id, editor } = await newCardEditor([alpha, beta])
      act(() => void editor.commands.insertContent('Hel'))
      await goBy(CONTENT_COMMIT_DEBOUNCE_MS)
      expect(storedBlocks(pageId).at(-1)?.content).toBe('Hel')
      act(() => void editor.commands.clearContent(true))
      press(editor, 'Escape')
      await waitFor(() => expect(cardIds()).toEqual([alpha, beta]))
      await goBy(delay + 50)

      expect(storedBlocks(pageId).map((b) => b.id)).toEqual([alpha, beta])
      expect(undoStack(pageId)).toEqual([nudge])
      await undo(pageId)
      expect(storedRect(alpha)).toBe('[0,0,240,120]')
      expect(storedBlocks(pageId).map((b) => b.id)).not.toContain(id)
      expect(toast.warning).not.toHaveBeenCalled()
      expect(toast.error).not.toHaveBeenCalled()
    },
  )

  it('a card given text keeps it after Escape, as one undo entry that takes the card away', async () => {
    const { pageId, alpha, beta } = await openBoard()

    fireEvent.doubleClick(viewport(), { clientX: 900, clientY: 500 })
    const { id, editor } = await newCardEditor([alpha, beta])
    act(() => void editor.commands.insertContent('Hello'))
    press(editor, 'Escape')
    await landed()
    await landed()

    expect(cardIds()).toEqual([alpha, beta, id])
    expect(storedBlocks(pageId).map((b) => b.content)).toEqual(['Alpha', 'Beta', 'Hello'])
    expect(undoStack(pageId)).toHaveLength(1)

    await act(async () => {
      await useUndoStore.getState().undo(pageId)
    })
    expect(storedBlocks(pageId).map((b) => b.id)).toEqual([alpha, beta])
  })

  it.each([
    ['given text keeps it', 'Hi', ['Alpha', 'Beta', 'Hi'], 1],
    ['left blank removes it', '', ['Alpha', 'Beta'], 0],
  ])('opening another card from a new card %s', async (_what, text, stored, entries) => {
    const { pageId, alpha, beta } = await openBoard()
    fireEvent.keyDown(viewport(), { key: 'n' })
    const { editor } = await newCardEditor([alpha, beta])
    // Unsaved: it is in the editor alone when the other card takes the focus.
    if (text !== '') act(() => void editor.commands.insertContent(text))

    fireEvent.doubleClick(cardEls()[0] as HTMLElement)
    await waitFor(() => expect(editingIds()).toEqual([alpha]))
    await landed()
    await landed()

    expect(storedBlocks(pageId).map((b) => b.content)).toEqual(stored)
    expect(cardEls()).toHaveLength(stored.length)
    expect(undoStack(pageId)).toHaveLength(entries)
  })

  it('a card whose saved text was erased goes when another card opens, after that erase is saved', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { pageId, alpha, beta } = await openBoard()
    const nudge = await nudgeAlpha(pageId)
    fireEvent.keyDown(viewport(), { key: 'n' })
    const { editor } = await newCardEditor([alpha, beta])
    act(() => void editor.commands.insertContent('Hel'))
    await goBy(CONTENT_COMMIT_DEBOUNCE_MS)
    expect(storedBlocks(pageId).at(-1)?.content).toBe('Hel')
    // Erased in the editor alone: saved only as the other card takes it.
    act(() => void editor.commands.clearContent(true))

    fireEvent.doubleClick(cardEls()[1] as HTMLElement)
    await waitFor(() => expect(editingIds()).toEqual([beta]))
    await waitFor(() => expect(cardIds()).toEqual([alpha, beta]))
    await landed()

    expect(storedBlocks(pageId).map((b) => b.id)).toEqual([alpha, beta])
    expect(undoStack(pageId)).toEqual([nudge])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('of two cards made at once, the one left blank goes, and each undo after is one step back', async () => {
    const { pageId, alpha, beta } = await openBoard()
    const nudge = await nudgeAlpha(pageId)

    fireEvent.click(addCardButton())
    fireEvent.click(addCardButton())
    // The first is reverted once the editor has moved on to the second.
    await waitFor(() => expect(sent('undo_ops')).toBe(1))
    const { id, editor } = await newCardEditor([alpha, beta])
    act(() => void editor.commands.insertContent('Second'))
    press(editor, 'Escape')
    await landed()
    await landed()

    expect(storedBlocks(pageId).map((b) => b.id)).toEqual([alpha, beta, id])
    expect(undoStack(pageId).map((entry) => entry.coalesceKey)).toEqual([
      `edit:${id}`,
      nudge?.coalesceKey,
    ])
    await undo(pageId)
    await undo(pageId)
    expect(storedBlocks(pageId).map((b) => b.id)).toEqual([alpha, beta])
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('a card left blank goes when the view goes', async () => {
    const { pageId, alpha, beta } = await openBoard()
    fireEvent.keyDown(viewport(), { key: 'n' })
    await newCardEditor([alpha, beta])

    cleanup()

    await waitFor(() => expect(storedBlocks(pageId).map((b) => b.id)).toEqual([alpha, beta]))
  })

  it('a card erased in the editor goes when the view goes, which saves the erase', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { pageId, alpha, beta } = await openBoard()
    fireEvent.keyDown(viewport(), { key: 'n' })
    const { editor } = await newCardEditor([alpha, beta])
    act(() => void editor.commands.insertContent('Hel'))
    await goBy(CONTENT_COMMIT_DEBOUNCE_MS)
    expect(storedBlocks(pageId).at(-1)?.content).toBe('Hel')
    act(() => void editor.commands.clearContent(true))

    cleanup()

    await waitFor(() => expect(storedBlocks(pageId).map((b) => b.id)).toEqual([alpha, beta]))
  })

  it('a card opened again while its erased text is still being saved stays', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { pageId, alpha, beta } = await openBoard()
    let answer = (): void => {}
    withBackend(async (cmd, args) => {
      if (cmd !== 'edit_block' || (args as { toText: string }).toText !== '') return undefined
      const written = dispatch(cmd, args)
      await new Promise<void>((resolve) => (answer = resolve))
      return written
    })
    fireEvent.keyDown(viewport(), { key: 'n' })
    const { id, editor } = await newCardEditor([alpha, beta])
    act(() => void editor.commands.insertContent('Hel'))
    await goBy(CONTENT_COMMIT_DEBOUNCE_MS)
    expect(storedBlocks(pageId).at(-1)?.content).toBe('Hel')
    act(() => void editor.commands.clearContent(true))
    press(editor, 'Escape')

    fireEvent.doubleClick(cardEls()[2] as HTMLElement)
    await waitFor(() => expect(editingIds()).toEqual([id]))
    await act(async () => {
      answer()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await landed()

    expect(cardIds()).toEqual([alpha, beta, id])
    expect(storedBlocks(pageId).map((b) => b.id)).toEqual([alpha, beta, id])
  })

  it('text saved slower than the undo window still joins the create’s one entry', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { pageId, alpha, beta } = await openBoard()
    withBackend(async (cmd) => {
      if (cmd === 'edit_block') {
        await new Promise((resolve) => setTimeout(resolve, UNDO_GROUP_WINDOW_MS + 100))
      }
      return undefined
    })

    fireEvent.keyDown(viewport(), { key: 'n' })
    const { editor } = await newCardEditor([alpha, beta])
    act(() => void editor.commands.insertContent('Hello'))
    press(editor, 'Escape')
    await goBy(UNDO_GROUP_WINDOW_MS + 100)
    expect(undoStack(pageId)).toHaveLength(1)
    await goBy(UNDO_GROUP_WINDOW_MS + 200)

    expect(storedBlocks(pageId).map((b) => b.content)).toEqual(['Alpha', 'Beta', 'Hello'])
    expect(undoStack(pageId)).toHaveLength(1)
  })

  it('a blank card that already existed is kept when its edit ends', async () => {
    const { pageId, ids } = seedCanvas([['', '[0,0,240,120]']])
    const [blank = ''] = ids
    render(
      <PageBlockStoreProvider pageId={pageId}>
        <CanvasView pageId={pageId} pageTitle="Board" />
      </PageBlockStoreProvider>,
    )
    await waitFor(() => expect(cardEls()).toHaveLength(1))

    fireEvent.doubleClick(cardEls()[0] as HTMLElement)
    await waitFor(() => expect(editingIds()).toEqual([blank]))
    await waitFor(() => expect(getActiveEditor()).not.toBeNull())
    press(getActiveEditor() as Editor, 'Escape')
    await landed()

    expect(cardIds()).toEqual([blank])
    expect(storedBlocks(pageId).map((b) => b.id)).toEqual([blank])
  })
})
