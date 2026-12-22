/**
 * CanvasView's quick-created cards: a click on a card's side dot, a drag from one onto
 * empty canvas, or Alt and an arrow key with one card selected adds a card connected from that card
 * and opens the editor in it, in that card's shape, colour and size, and a hovered dot says so. The
 * card and the connector are two writes and one undo entry, which the card's text joins and which a
 * card left blank takes back whole. Over the mock backend with the real editor; the fixtures size
 * the viewport, so the board opens at 100 % and a screen pixel is a world pixel.
 * `e2e/canvas-quick-create.spec.ts` runs the same on the real backend.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { deferred } from '@/__tests__/helpers/invoke'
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
import type { BlockRow, OpRef, PropertyRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { useBlockStore } from '@/stores/blocks'
import { PageBlockStoreProvider } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

interface Board {
  pageId: string
  alpha: string
  ids: string[]
  container: HTMLElement
}

/** A canvas of `cards`, each its text and rect, drawn; Alpha is the first. */
async function openBoard(
  cards: ReadonlyArray<readonly [string, string]> = [['Alpha', '[0,0,240,120]']],
  before: (ids: string[]) => void = () => {},
): Promise<Board> {
  const { pageId, ids } = seedCanvas(cards)
  before(ids)
  const { container } = render(
    <PageBlockStoreProvider pageId={pageId}>
      <CanvasView pageId={pageId} pageTitle="Board" />
    </PageBlockStoreProvider>,
  )
  await waitFor(() => expect(cardEls()).toHaveLength(cards.length))
  return { pageId, alpha: ids[0] ?? '', ids, container }
}

/** Alpha at (0, 0), Beta at (400, 0) and Gamma at (0, 300), each 240 × 120. */
const THREE = [
  ['Alpha', '[0,0,240,120]'],
  ['Beta', '[400,0,240,120]'],
  ['Gamma', '[0,300,240,120]'],
] as const

const viewport = () => screen.getByTestId('canvas-viewport')
const cardEls = () => screen.queryAllByTestId('canvas-card')
const undoStack = (pageId: string) => useUndoStore.getState().pages.get(pageId)?.undoStack ?? []

/** The viewport pixel that shows world point (`x`, `y`). */
function onScreen(x: number, y: number): { clientX: number; clientY: number } {
  const [tx = 0, ty = 0, k = 1] = [
    ...screen.getByTestId('canvas-world').style.transform.matchAll(/-?\d+(?:\.\d+)?/g),
  ].map(Number)
  return { clientX: x * k + tx, clientY: y * k + ty }
}

const MOUSE = { pointerId: 1, pointerType: 'mouse', button: 0 }

function dot(cardId: string, side: string): HTMLElement {
  const el = screen
    .queryAllByTestId('canvas-connect-dot')
    .find((d) => d.dataset['dotFor'] === cardId && d.dataset['side'] === side)
  if (!el) throw new Error(`no ${side} dot on ${cardId}`)
  return el
}

/** Where a dot of a 240 × 120 card at the origin sits at 100 %: 20 px out from the side. */
const DOT_AT: Readonly<Record<string, readonly [number, number]>> = {
  top: [120, -20],
  right: [260, 60],
  bottom: [120, 140],
  left: [-20, 60],
}

/** Hover the 240 × 120 card `id` at (`cx`, `cy`), then press its `side` dot. */
function pressDot(id: string, side: string, cx = 0, cy = 0): void {
  const [dx = 0, dy = 0] = DOT_AT[side] ?? []
  fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 0, ...onScreen(cx + 120, cy + 60) })
  fireEvent.pointerDown(dot(id, side), { ...MOUSE, buttons: 1, ...onScreen(cx + dx, cy + dy) })
}

const moveTo = (x: number, y: number) =>
  fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 1, ...onScreen(x, y) })
const release = () => fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0 })

/** Click Alpha's `side` dot: pressed and let go where it went down. */
function clickDot(alpha: string, side: string, cx = 0, cy = 0): void {
  pressDot(alpha, side, cx, cy)
  release()
}

function selectAlpha(): void {
  fireEvent.pointerDown(cardEls()[0] as HTMLElement, { ...MOUSE, buttons: 1 })
  release()
}

/** Every connector drawn, as `source>target`. */
const drawn = () =>
  screen
    .queryAllByTestId('canvas-edge')
    .map((el) => `${el.dataset['edgeSource']}>${el.dataset['edgeTarget']}`)

/** The `canvas_edge_*` values the mock backend holds for a block, by key. */
function storedEdges(blockId: string): Record<string, string | null> {
  const rows = dispatch('get_batch_properties', { blockIds: [blockId] }) as Record<
    string,
    PropertyRow[]
  >
  return Object.fromEntries(
    (rows[blockId] ?? [])
      .filter((row) => row.key.startsWith('canvas_edge_'))
      .map((row) => [row.key, row.value_text]),
  )
}

/** The ids of the page's blocks the backend holds, in sibling order. */
const storedIds = (pageId: string): string[] =>
  (
    dispatch('load_page_subtree', { rootBlockId: pageId, scope: SCOPE }) as { blocks: BlockRow[] }
  ).blocks.map((b) => b.id)

/** How many times the view has sent command `cmd`. */
const sent = (cmd: string): number =>
  vi.mocked(invoke).mock.calls.filter(([called]) => called === cmd).length

const landed = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

/** The one card that is none of `known`, once it holds the focused editor. */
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

/** The op refs each write of a quick-create answered with, as the backend gave them. */
function recordWrites(): { create: OpRef[]; connect: OpRef[] } {
  const refs = { create: [] as OpRef[], connect: [] as OpRef[] }
  withBackend((cmd, args) => {
    if (cmd !== 'create_blocks_batch' && cmd !== 'set_canvas_properties') return undefined
    const answer = dispatch(cmd, args) as { op_refs: OpRef[] }
    refs[cmd === 'create_blocks_batch' ? 'create' : 'connect'].push(...answer.op_refs)
    return answer
  })
  return refs
}

const press = (editor: Editor, key: string): boolean => fireEvent.keyDown(editor.view.dom, { key })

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

afterEach(() => restoreViewport())

describe('CanvasView quick-create: a click on a dot', () => {
  it.each([
    ['top', '[0,-200,240,120]'],
    ['right', '[320,0,240,120]'],
    ['bottom', '[0,200,240,120]'],
    ['left', '[-320,0,240,120]'],
  ])(
    'on the %s dot adds a card a gap out that side, connected from the card, open for editing',
    async (side, rect) => {
      const { pageId, alpha } = await openBoard()

      clickDot(alpha, side)
      const { id, editor } = await newCardEditor([alpha])

      expect(storedRect(id)).toBe(rect)
      expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${id}`]: '{}' })
      expect(storedEdges(id)).toEqual({})
      expect(drawn()).toEqual([`${alpha}>${id}`])
      expect(editor.getText()).toBe('')
      expect(storedIds(pageId)).toEqual([alpha, id])
      expect(sent('create_blocks_batch')).toBe(1)
      expect(sent('set_canvas_properties')).toBe(1)
    },
  )

  it('steps past a spot another card takes', async () => {
    const { alpha, ids } = await openBoard(THREE)

    clickDot(alpha, 'right')
    const { id } = await newCardEditor(ids)

    // Beta covers the first spot right of Alpha; the next, one step down, is free.
    expect(storedRect(id)).toBe('[320,200,240,120]')
    expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${id}`]: '{}' })
  })

  it('the card, its connector and its text are one undo entry, which one undo takes back', async () => {
    const { pageId, alpha, container } = await openBoard()
    const refs = recordWrites()

    clickDot(alpha, 'right')
    const { id, editor } = await newCardEditor([alpha])
    // The block and its rect, then the connector.
    expect(refs.create).toHaveLength(2)
    expect(refs.connect).toHaveLength(1)
    expect(undoStack(pageId)).toEqual([
      expect.objectContaining({
        refs: [...refs.create, ...refs.connect],
        coalesceKey: `edit:${id}`,
      }),
    ])

    act(() => void editor.commands.insertContent('Next'))
    press(editor, 'Escape')
    await landed()
    await landed()
    expect(undoStack(pageId)).toHaveLength(1)
    expect(undoStack(pageId)[0]?.refs?.slice(0, 3)).toEqual([...refs.create, ...refs.connect])
    expect(await axe(container)).toHaveNoViolations()

    await act(async () => {
      await useUndoStore.getState().undo(pageId)
    })
    expect(storedIds(pageId)).toEqual([alpha])
    expect(storedEdges(alpha)).toEqual({})
  })

  it('an undo pressed before the connector answered takes back the card and the connector', async () => {
    const { pageId, alpha } = await openBoard()
    const gate = deferred<void>()
    withBackend((cmd, args) =>
      cmd === 'set_canvas_properties' ? gate.promise.then(() => dispatch(cmd, args)) : undefined,
    )

    clickDot(alpha, 'right')
    await waitFor(() => expect(cardEls()).toHaveLength(2))
    await act(async () => {
      const undone = useUndoStore.getState().undo(pageId)
      gate.resolve()
      await undone
    })

    expect(storedIds(pageId)).toEqual([alpha])
    expect(storedEdges(alpha)).toEqual({})
    expect(undoStack(pageId)).toEqual([])
  })

  it('a card left blank goes with its connector, and the next undo is the action before', async () => {
    const { pageId, alpha } = await openBoard()
    selectAlpha()
    fireEvent.keyDown(viewport(), { key: 'ArrowRight' })
    fireEvent.keyUp(viewport(), { key: 'ArrowRight' })
    await waitFor(() => expect(undoStack(pageId)).toHaveLength(1))
    const nudge = undoStack(pageId)[0]
    const refs = recordWrites()
    const discard = vi.spyOn(useUndoStore.getState(), 'discard')

    clickDot(alpha, 'right', 10, 0)
    const { id, editor } = await newCardEditor([alpha])
    press(editor, 'Escape')
    await waitFor(() => expect(cardEls()).toHaveLength(1))
    await waitFor(() => expect(drawn()).toEqual([]))

    expect(discard).toHaveBeenCalledTimes(1)
    expect(discard).toHaveBeenCalledWith(pageId, `edit:${id}`, [...refs.create, ...refs.connect])
    expect(storedIds(pageId)).toEqual([alpha])
    expect(storedEdges(alpha)).toEqual({})
    expect(undoStack(pageId)).toEqual([nudge])
    await act(async () => {
      await useUndoStore.getState().undo(pageId)
    })
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a refused connector keeps the card, unconnected, says why, and its entry is the card alone', async () => {
    const { pageId, alpha } = await openBoard()
    const refs = recordWrites()
    withBackend((cmd, args) => {
      if (cmd === 'set_canvas_properties') {
        return Promise.reject({ kind: 'database', message: 'disk full' })
      }
      if (cmd !== 'create_blocks_batch') return undefined
      const answer = dispatch(cmd, args) as { op_refs: OpRef[] }
      refs.create.push(...answer.op_refs)
      return answer
    })

    clickDot(alpha, 'right')
    const { id } = await newCardEditor([alpha])

    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith(t('canvas.connectFailed', { reason: 'disk full' }))
    expect(storedIds(pageId)).toEqual([alpha, id])
    expect(storedEdges(alpha)).toEqual({})
    expect(drawn()).toEqual([])
    expect(undoStack(pageId)).toEqual([
      expect.objectContaining({ refs: refs.create, coalesceKey: `edit:${id}` }),
    ])
  })

  it('a refused card writes no connector and says why', async () => {
    const { pageId, alpha } = await openBoard()
    withBackend((cmd) =>
      cmd === 'create_blocks_batch'
        ? Promise.reject({ kind: 'database', message: 'disk full' })
        : undefined,
    )

    clickDot(alpha, 'right')

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(toast.error).toHaveBeenCalledWith(t('canvas.createFailed', { reason: 'disk full' }))
    await landed()
    expect(sent('set_canvas_properties')).toBe(0)
    expect(cardEls()).toHaveLength(1)
    expect(storedIds(pageId)).toEqual([alpha])
    expect(storedEdges(alpha)).toEqual({})
    expect(undoStack(pageId)).toEqual([])
  })

  it.each([
    ['the card', 'create_blocks_batch'],
    ['the connector', 'set_canvas_properties'],
  ])('the view going while %s is on its way takes back what was written', async (_what, waitOn) => {
    const { pageId, alpha } = await openBoard()
    let answer = (): void => {}
    withBackend(async (cmd, args) => {
      if (cmd !== waitOn) return undefined
      const written = dispatch(cmd, args)
      await new Promise<void>((resolve) => (answer = resolve))
      return written
    })

    clickDot(alpha, 'right')
    await waitFor(() => expect(sent(waitOn)).toBe(1))
    cleanup()
    useUndoStore.getState().clearPage(pageId)
    await act(async () => {
      answer()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    await waitFor(() => expect(storedIds(pageId)).toEqual([alpha]))
    await waitFor(() => expect(storedEdges(alpha)).toEqual({}))
    expect(sent('set_canvas_properties')).toBe(waitOn === 'create_blocks_batch' ? 0 : 1)
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    expect(undoStack(pageId)).toEqual([])
  })
})

describe('CanvasView quick-create: a drag from a dot', () => {
  it('dropped on empty canvas adds a connected card centred on the drop, open for editing', async () => {
    const { pageId, alpha, ids } = await openBoard(THREE)

    pressDot(alpha, 'right')
    moveTo(703, 297)
    release()
    const { id } = await newCardEditor(ids)

    expect(storedRect(id)).toBe('[580,240,240,120]')
    expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${id}`]: '{}' })
    expect(drawn()).toEqual([`${alpha}>${id}`])
    expect(undoStack(pageId)).toEqual([expect.objectContaining({ coalesceKey: `edit:${id}` })])
  })

  it('cancelled by Esc, a cancelled pointer or a lost capture, or dropped on its own card, adds nothing', async () => {
    const { pageId, alpha, ids } = await openBoard(THREE)

    for (const cancel of [
      () => fireEvent.keyDown(viewport(), { key: 'Escape' }),
      () => fireEvent.pointerCancel(viewport(), MOUSE),
      () => fireEvent.lostPointerCapture(viewport(), MOUSE),
    ]) {
      pressDot(alpha, 'right')
      moveTo(700, 300)
      cancel()
      release()
    }
    pressDot(alpha, 'right')
    moveTo(100, 60)
    release()
    await landed()

    expect(sent('create_blocks_batch')).toBe(0)
    expect(sent('set_canvas_properties')).toBe(0)
    expect(storedIds(pageId)).toEqual(ids)
    expect(storedEdges(alpha)).toEqual({})
    expect(undoStack(pageId)).toEqual([])
  })
})

describe('CanvasView quick-create: Alt and an arrow key', () => {
  it.each([
    ['ArrowLeft', '[-320,0,240,120]'],
    // Gamma takes the first spot below Alpha; the next, one step right, is free.
    ['ArrowDown', '[320,200,240,120]'],
  ])('Alt+%s adds a card connected from the one selected card, on that side', async (key, rect) => {
    const { alpha, ids } = await openBoard(THREE)
    selectAlpha()

    fireEvent.keyDown(viewport(), { key, altKey: true })
    fireEvent.keyUp(viewport(), { key, altKey: true })
    const { id } = await newCardEditor(ids)

    expect(storedRect(id)).toBe(rect)
    expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${id}`]: '{}' })
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
  })

  it('adds nothing without exactly one card selected, or while the key repeats', async () => {
    const { pageId, alpha, ids } = await openBoard(THREE)

    fireEvent.keyDown(viewport(), { key: 'ArrowRight', altKey: true })
    fireEvent.keyDown(viewport(), { key: 'a', ctrlKey: true })
    fireEvent.keyDown(viewport(), { key: 'ArrowRight', altKey: true })
    selectAlpha()
    fireEvent.keyDown(viewport(), { key: 'ArrowRight', altKey: true, repeat: true })
    await landed()

    expect(sent('create_blocks_batch')).toBe(0)
    expect(storedIds(pageId)).toEqual(ids)
    expect(storedEdges(alpha)).toEqual({})
    expect(undoStack(pageId)).toEqual([])
  })

  it('adds nothing while a nudge of the card is under way', async () => {
    const { pageId, alpha, ids } = await openBoard(THREE)
    selectAlpha()

    // ArrowRight held: its nudge is open until the key comes up.
    fireEvent.keyDown(viewport(), { key: 'ArrowRight' })
    fireEvent.keyDown(viewport(), { key: 'ArrowRight', altKey: true })
    fireEvent.keyUp(viewport(), { key: 'ArrowRight' })
    await waitFor(() => expect(undoStack(pageId)).toHaveLength(1))
    await landed()

    expect(sent('create_blocks_batch')).toBe(0)
    expect(storedIds(pageId)).toEqual(ids)
    expect(storedEdges(alpha)).toEqual({})
    expect(storedRect(alpha)).toBe('[10,0,240,120]')
  })
})

describe('CanvasView quick-create: the spot of a card from the view', () => {
  it('Add card and N skip the cards in the middle of the view; a double-click keeps its point', async () => {
    const { alpha } = await openBoard()

    // The view's middle is Alpha's: the next spot tried, one step down, is free.
    fireEvent.keyDown(viewport(), { key: 'n' })
    const first = await newCardEditor([alpha])
    expect(storedRect(first.id)).toBe('[0,200,240,120]')
    act(() => void first.editor.commands.insertContent('One'))
    press(first.editor, 'Escape')
    await landed()

    fireEvent.keyDown(viewport(), { key: 'n' })
    const second = await newCardEditor([alpha, first.id])
    expect(storedRect(second.id)).toBe('[0,-200,240,120]')
    act(() => void second.editor.commands.insertContent('Two'))
    press(second.editor, 'Escape')
    await landed()

    // Centred on the pointer though it overlaps Alpha.
    fireEvent.doubleClick(viewport(), onScreen(300, 60))
    const third = await newCardEditor([alpha, first.id, second.id])
    expect(storedRect(third.id)).toBe('[180,0,240,120]')
    expect(storedEdges(alpha)).toEqual({})
  })
})

describe('CanvasView quick-create: the look of the card it came from', () => {
  /** Alpha at (0, 0), 300 × 160, a blue ellipse. */
  const openStyled = () =>
    openBoard([['Alpha', '[0,0,300,160]']], ([alpha = '']) => {
      setText(alpha, 'canvas_shape', 'ellipse')
      setText(alpha, 'canvas_color', 'blue')
    })

  /** The shape and colour the backend holds for a block, by key. */
  function storedLook(blockId: string): Record<string, string | null> {
    const rows = dispatch('get_batch_properties', { blockIds: [blockId] }) as Record<
      string,
      PropertyRow[]
    >
    return Object.fromEntries(
      (rows[blockId] ?? [])
        .filter((row) => row.key === 'canvas_shape' || row.key === 'canvas_color')
        .map((row) => [row.key, row.value_text]),
    )
  }

  /** The property keys the view's one create sent. */
  const createdKeys = (): string[] => {
    const call = vi.mocked(invoke).mock.calls.find(([cmd]) => cmd === 'create_blocks_batch')
    const args = call?.[1] as { specs: Array<{ properties: Record<string, string> }> } | undefined
    const [spec] = args?.specs ?? []
    return Object.keys(spec?.properties ?? {}).toSorted()
  }

  it.each([
    ['a click on its dot', (alpha: string) => clickDot(alpha, 'right'), '[380,0,300,160]'],
    [
      'a drop on empty canvas',
      (alpha: string) => {
        pressDot(alpha, 'right')
        moveTo(703, 297)
        release()
      },
      '[550,220,300,160]',
    ],
    [
      'Alt+ArrowDown',
      (_alpha: string) => {
        selectAlpha()
        fireEvent.keyDown(viewport(), { key: 'ArrowDown', altKey: true })
      },
      '[0,240,300,160]',
    ],
  ])(
    '%s makes a card of its shape, colour and size, drawn so before any read, in one entry',
    async (_how, make, rect) => {
      const { pageId, alpha } = await openStyled()
      const refs = recordWrites()
      // No read of the cards' properties answers from here on: the card is drawn as it was made.
      withBackend(async (cmd, args) => {
        if (cmd === 'get_batch_properties') return new Promise(() => {})
        if (cmd !== 'create_blocks_batch' && cmd !== 'set_canvas_properties') return undefined
        const answer = dispatch(cmd, args) as { op_refs: OpRef[] }
        refs[cmd === 'create_blocks_batch' ? 'create' : 'connect'].push(...answer.op_refs)
        return answer
      })

      make(alpha)
      const { id } = await newCardEditor([alpha])

      const el = cardEls().find((c) => c.dataset['cardId'] === id)
      expect(el?.dataset['shape']).toBe('ellipse')
      expect(el?.dataset['color']).toBe('blue')
      expect(storedRect(id)).toBe(rect)
      expect(storedLook(id)).toEqual({ canvas_shape: 'ellipse', canvas_color: 'blue' })
      expect(createdKeys()).toEqual(['canvas_color', 'canvas_rect', 'canvas_shape'])
      expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${id}`]: '{}' })
      // The block, its rect, shape and colour, then the connector.
      expect(refs.create).toHaveLength(4)
      expect(undoStack(pageId)).toEqual([
        expect.objectContaining({ refs: [...refs.create, ...refs.connect] }),
      ])
    },
  )

  it('a card from a plain card writes no shape or colour', async () => {
    const { alpha } = await openBoard()

    clickDot(alpha, 'right')
    const { id } = await newCardEditor([alpha])

    expect(createdKeys()).toEqual(['canvas_rect'])
    expect(storedLook(id)).toEqual({})
    expect(storedRect(id)).toBe('[320,0,240,120]')
  })

  it('N with the styled card selected makes a plain card of the default size', async () => {
    const { alpha } = await openStyled()
    selectAlpha()

    fireEvent.keyDown(viewport(), { key: 'n' })
    const { id } = await newCardEditor([alpha])

    expect(createdKeys()).toEqual(['canvas_rect'])
    expect(storedLook(id)).toEqual({})
    expect(storedRect(id)).toMatch(/,240,120]$/)
  })
})

describe('CanvasView quick-create: what a dot says', () => {
  it('a hovered dot says what a click and a drag do, to the eye only, and a press closes it', async () => {
    const { alpha, container } = await openBoard()
    fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 0, ...onScreen(120, 60) })

    // A finger shows none: a tooltip opens on a mouse's hover alone.
    fireEvent.pointerMove(dot(alpha, 'right'), { ...MOUSE, pointerType: 'touch', buttons: 0 })
    await landed()
    expect(document.querySelector('[data-slot="tooltip-content"]')).toBeNull()

    fireEvent.pointerMove(dot(alpha, 'right'), { ...MOUSE, buttons: 0 })
    const tip = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-slot="tooltip-content"]')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })
    expect(tip).toHaveTextContent(t('canvas.dotHint'))
    expect(tip).toHaveAttribute('aria-hidden', 'true')
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(await axe(container)).toHaveNoViolations()

    fireEvent.pointerDown(dot(alpha, 'right'), { ...MOUSE, buttons: 1 })
    await waitFor(() => expect(document.querySelector('[data-slot="tooltip-content"]')).toBeNull())
    release()
  })
})
