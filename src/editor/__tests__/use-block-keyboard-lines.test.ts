/**
 * Arrow Up / Down leave a block from its first / last visual line with
 * the caret's x, and Shift+Arrow at the block's edge hands over to block
 * selection. The documents are real ProseMirror docs; the view's line geometry,
 * which jsdom does not lay out, is a stub (`e2e/editor-keyboard-6537.spec.ts`
 * drives the real one).
 */

import { renderHook } from '@testing-library/react'
import { Editor, Node } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import HorizontalRule from '@tiptap/extension-horizontal-rule'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { NodeSelection, Selection, TextSelection } from '@tiptap/pm/state'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { setSelectionProbe } from '@/editor/pm-selection-probe'
import {
  type BlockKeyboardCallbacks,
  type EditorLike,
  handleBlockKeyDown,
  useBlockKeyboard,
} from '@/editor/use-block-keyboard'
import { __resetPlatformCacheForTests } from '@/lib/platform'

beforeAll(() => {
  setSelectionProbe({
    atStartFrom: (doc) => Selection.atStart(doc as never).from,
    atEndTo: (doc) => Selection.atEnd(doc as never).to,
  })
})

let editor: Editor | undefined
afterEach(() => {
  editor?.destroy()
  editor = undefined
  vi.restoreAllMocks()
  __resetPlatformCacheForTests()
})

function onMac(): void {
  __resetPlatformCacheForTests()
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
}

const FIRST = 'first paragraph'
const SECOND = 'second paragraph'

/** Two paragraphs, the selection `anchor`→`head`, and a view whose caret is at x 42. */
function twoParagraphs(anchor: number, head: number, lineEdge: boolean): EditorLike {
  editor = new Editor({
    extensions: [Document, Paragraph, Text],
    content: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: FIRST }] },
        { type: 'paragraph', content: [{ type: 'text', text: SECOND }] },
      ],
    },
  })
  const { state } = editor
  const withSelection = state.apply(
    state.tr.setSelection(TextSelection.create(state.doc, anchor, head)),
  )
  return {
    state: withSelection,
    isEmpty: false,
    view: { endOfTextblock: () => lineEdge, coordsAtPos: () => ({ left: 42 }) },
  }
}

// Positions: the first paragraph's text runs 1..16, the second's 18..34.
const IN_FIRST = 5
const IN_SECOND = 22
const DOC_END = 18 + SECOND.length

function callbacks() {
  return {
    onFocusPrev: vi.fn(),
    onFocusNext: vi.fn(),
    onPageStep: vi.fn(),
    onFocusEdge: vi.fn(),
    onSelectWithNeighbour: vi.fn(),
    onDeleteBlock: vi.fn(),
    onIndent: vi.fn(),
    onDedent: vi.fn(),
    onFlush: vi.fn(() => null),
    onMergeWithPrev: vi.fn(),
    onMergeWithNext: vi.fn(),
    onEnterSave: vi.fn(),
    onEscapeSave: vi.fn(),
  } satisfies BlockKeyboardCallbacks
}

function press(key: string, shiftKey = false, mods: Partial<KeyboardEvent> = {}) {
  const none = { ctrlKey: false, metaKey: false, altKey: false }
  return { key, shiftKey, ...none, ...mods, preventDefault: vi.fn() }
}

describe('Arrow Up / Down between blocks (#6537)', () => {
  it('ArrowUp on the first line of the first paragraph leaves with the caret x', () => {
    const cb = callbacks()
    handleBlockKeyDown(press('ArrowUp'), twoParagraphs(IN_FIRST, IN_FIRST, true), cb)
    expect(cb.onFlush).not.toHaveBeenCalled()
    expect(cb.onFocusPrev).toHaveBeenCalledWith(42)
  })

  it('ArrowUp on the first line of a later paragraph stays in the block', () => {
    const cb = callbacks()
    handleBlockKeyDown(press('ArrowUp'), twoParagraphs(IN_SECOND, IN_SECOND, true), cb)
    expect(cb.onFocusPrev).not.toHaveBeenCalled()
  })

  it('ArrowUp below the first visual line stays in the block', () => {
    const cb = callbacks()
    handleBlockKeyDown(press('ArrowUp'), twoParagraphs(IN_FIRST, IN_FIRST, false), cb)
    expect(cb.onFocusPrev).not.toHaveBeenCalled()
  })

  it('ArrowDown on the last line of the last paragraph leaves with the caret x', () => {
    const cb = callbacks()
    handleBlockKeyDown(press('ArrowDown'), twoParagraphs(IN_SECOND, IN_SECOND, true), cb)
    expect(cb.onFocusNext).toHaveBeenCalledWith(42)
  })

  it('ArrowDown on the last line of an earlier paragraph stays in the block', () => {
    const cb = callbacks()
    handleBlockKeyDown(press('ArrowDown'), twoParagraphs(IN_FIRST, IN_FIRST, true), cb)
    expect(cb.onFocusNext).not.toHaveBeenCalled()
  })

  it('ArrowLeft at the start leaves without an x, so the caret lands at the default place', () => {
    const cb = callbacks()
    handleBlockKeyDown(press('ArrowLeft'), twoParagraphs(1, 1, true), cb)
    expect(cb.onFocusPrev).toHaveBeenCalledWith(undefined)
  })
})

describe('Shift+Arrow at the block edge (#6537)', () => {
  it('Shift+ArrowDown with the selection already at the end selects the block and the next', () => {
    const cb = callbacks()
    const event = press('ArrowDown', true)
    handleBlockKeyDown(event, twoParagraphs(IN_FIRST, DOC_END, true), cb)
    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(cb.onFlush).toHaveBeenCalledOnce()
    expect(cb.onSelectWithNeighbour).toHaveBeenCalledWith('down')
  })

  it('Shift+ArrowUp with the selection already at the start selects the block and the previous', () => {
    const cb = callbacks()
    handleBlockKeyDown(press('ArrowUp', true), twoParagraphs(IN_SECOND, 1, true), cb)
    expect(cb.onSelectWithNeighbour).toHaveBeenCalledWith('up')
  })

  it('Shift+ArrowDown before the end extends the text selection, as before (#910)', () => {
    const cb = callbacks()
    const event = press('ArrowDown', true)
    handleBlockKeyDown(event, twoParagraphs(IN_FIRST, IN_SECOND, true), cb)
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(cb.onSelectWithNeighbour).not.toHaveBeenCalled()
    expect(cb.onFocusNext).not.toHaveBeenCalled()
  })
})

describe('ArrowLeft / ArrowRight in a right-to-left paragraph (#7040)', () => {
  const ARABIC = 'مرحبا بالعالم'
  const END = 1 + ARABIC.length

  /** One Arabic paragraph, the caret at `pos`, and a view where only an arrow toward `edge` leaves it. */
  function arabic(pos: number, edge: 'left' | 'right'): EditorLike {
    editor = new Editor({ extensions: [Document, Paragraph, Text], content: `<p>${ARABIC}</p>` })
    const { state } = editor
    return {
      state: state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos))),
      isEmpty: false,
      view: { endOfTextblock: (dir) => dir === edge, coordsAtPos: () => ({ left: 42 }) },
    }
  }

  it('at the start, on the right, ArrowRight leaves to the previous block and ArrowLeft stays', () => {
    const cb = callbacks()
    const left = press('ArrowLeft')
    handleBlockKeyDown(left, arabic(1, 'right'), cb)
    expect(left.preventDefault).not.toHaveBeenCalled()
    handleBlockKeyDown(press('ArrowRight'), arabic(1, 'right'), cb)
    expect(cb.onFocusPrev).toHaveBeenCalledOnce()
    expect(cb.onFocusNext).not.toHaveBeenCalled()
  })

  it('at the end, on the left, ArrowLeft leaves to the next block and ArrowRight stays', () => {
    const cb = callbacks()
    const right = press('ArrowRight')
    handleBlockKeyDown(right, arabic(END, 'left'), cb)
    expect(right.preventDefault).not.toHaveBeenCalled()
    handleBlockKeyDown(press('ArrowLeft'), arabic(END, 'left'), cb)
    expect(cb.onFocusNext).toHaveBeenCalledOnce()
    expect(cb.onFocusPrev).not.toHaveBeenCalled()
  })
})

describe('Left / Right by word at the block edge', () => {
  it.each([
    ['Ctrl', false, { ctrlKey: true }],
    ['Option on macOS', true, { altKey: true }],
  ])('%s+Arrow goes on into the neighbour, from the very edge only', (_name, mac, mods) => {
    if (mac) onMac()
    const cb = callbacks()
    handleBlockKeyDown(press('ArrowLeft', false, mods), twoParagraphs(1, 1, true), cb)
    expect(cb.onFocusPrev).toHaveBeenCalledExactlyOnceWith(undefined)
    handleBlockKeyDown(press('ArrowRight', false, mods), twoParagraphs(DOC_END, DOC_END, true), cb)
    expect(cb.onFocusNext).toHaveBeenCalledExactlyOnceWith(undefined)

    const inside = press('ArrowRight', false, mods)
    handleBlockKeyDown(inside, twoParagraphs(IN_FIRST, IN_FIRST, true), cb)
    expect(inside.preventDefault).not.toHaveBeenCalled()
  })

  it.each([
    ['Alt', false, { altKey: true }],
    ['Cmd on macOS', true, { metaKey: true }],
    ['Ctrl on macOS', true, { ctrlKey: true }],
  ])('%s+Arrow stays the browser’s', (_name, mac, mods) => {
    if (mac) onMac()
    const cb = callbacks()
    const event = press('ArrowLeft', false, mods)
    handleBlockKeyDown(event, twoParagraphs(1, 1, true), cb)
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(cb.onFocusPrev).not.toHaveBeenCalled()
  })
})

describe('a block that is one node, selected', () => {
  function divider(): EditorLike {
    editor = new Editor({
      extensions: [Document, Paragraph, Text, HorizontalRule],
      content: { type: 'doc', content: [{ type: 'horizontalRule' }] },
    })
    const { state } = editor
    return {
      state: state.apply(state.tr.setSelection(NodeSelection.create(state.doc, 0))),
      isEmpty: false,
      view: { endOfTextblock: () => false, coordsAtPos: () => ({ left: 42 }) },
    }
  }

  it.each([
    ['ArrowUp', 'onFocusPrev', 42],
    ['ArrowLeft', 'onFocusPrev', undefined],
    ['ArrowDown', 'onFocusNext', 42],
    ['ArrowRight', 'onFocusNext', undefined],
  ] as const)('%s leaves it', (key, callback, x) => {
    const cb = callbacks()
    handleBlockKeyDown(press(key), divider(), cb)
    expect(cb[callback]).toHaveBeenCalledExactlyOnceWith(x)
  })
})

describe('page keys', () => {
  it('PageUp and PageDown step a page, and with Shift are the browser’s', () => {
    const cb = callbacks()
    handleBlockKeyDown(press('PageUp'), twoParagraphs(IN_FIRST, IN_FIRST, false), cb)
    handleBlockKeyDown(press('PageDown'), twoParagraphs(IN_FIRST, IN_FIRST, false), cb)
    handleBlockKeyDown(press('PageDown', true), twoParagraphs(IN_FIRST, IN_FIRST, false), cb)
    expect(cb.onPageStep.mock.calls).toEqual([[-1], [1]])
  })

  it.each([
    ['Ctrl+Home / Ctrl+End', false, 'Home', 'End', { ctrlKey: true }],
    ['Cmd+Up / Cmd+Down on macOS', true, 'ArrowUp', 'ArrowDown', { metaKey: true }],
  ])('%s leave for the ends of the page from the ends of the block', (_n, mac, up, down, mods) => {
    if (mac) onMac()
    const cb = callbacks()
    const inside = press(up, false, mods)
    handleBlockKeyDown(inside, twoParagraphs(IN_FIRST, IN_FIRST, true), cb)
    expect(inside.preventDefault).not.toHaveBeenCalled()
    expect(cb.onFocusEdge).not.toHaveBeenCalled()

    handleBlockKeyDown(press(up, false, mods), twoParagraphs(1, 1, true), cb)
    handleBlockKeyDown(press(down, false, mods), twoParagraphs(DOC_END, DOC_END, true), cb)
    expect(cb.onFocusEdge.mock.calls).toEqual([['first'], ['last']])
  })
})

describe('a run of ArrowDown', () => {
  /** The hook on a one-line block whose caret the browser draws at `x`. */
  function setup() {
    const element = document.createElement('div')
    document.body.append(element)
    editor = new Editor({ element, extensions: [Document, Paragraph, Text], content: '<p>x</p>' })
    const { view } = editor
    const at = { x: 200 }
    vi.spyOn(view, 'endOfTextblock').mockReturnValue(true)
    vi.spyOn(view, 'coordsAtPos').mockImplementation(() => ({
      left: at.x,
      right: at.x,
      top: 0,
      bottom: 0,
    }))
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame))
    const cb = callbacks()
    const { unmount } = renderHook(() => useBlockKeyboard(editor as Editor, cb))
    const key = (name: string, init: KeyboardEventInit = {}) =>
      view.dom.dispatchEvent(
        new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }),
      )
    const cleanup = () => {
      unmount()
      vi.unstubAllGlobals()
      element.remove()
    }
    return { at, cb, key, cleanup, paint: () => frames.splice(0).forEach((frame) => frame(0)) }
  }

  it('keeps the x it started at until another key or a press', () => {
    const { at, cb, key, cleanup } = setup()
    key('ArrowDown')
    at.x = 30
    key('ArrowDown')
    key('Shift')
    key('ArrowDown')
    at.x = 50
    document.dispatchEvent(new Event('pointerdown'))
    key('ArrowDown')
    expect(cb.onFocusNext.mock.calls).toEqual([[200], [200], [30], [50]])
    cleanup()
  })

  it('held, takes no step while the last one is not drawn', () => {
    const { cb, key, paint, cleanup } = setup()
    key('ArrowDown')
    expect(key('ArrowDown', { repeat: true })).toBe(false)
    expect(cb.onFocusNext).toHaveBeenCalledTimes(1)
    // A press of its own always steps.
    key('ArrowDown')
    expect(cb.onFocusNext).toHaveBeenCalledTimes(2)
    paint()
    key('ArrowDown', { repeat: true })
    expect(cb.onFocusNext).toHaveBeenCalledTimes(3)
    cleanup()
  })
})

describe('an equation selected, with no caret beside it', () => {
  const Equation = Node.create({
    name: 'equation',
    group: 'block',
    atom: true,
    renderHTML: () => ['div'],
  })
  const line = { type: 'paragraph', content: [{ type: 'text', text: 'why' }] }

  it.each([
    ['alone', [{ type: 'equation' }], 0, ['prev', 'next', 'prev', 'next']],
    ['above a line', [{ type: 'equation' }, line], 0, ['prev', null, 'prev', null]],
    ['under a line', [line, { type: 'equation' }], 5, [null, 'next', null, 'next']],
  ] as const)('%s: an arrow leaves the block on its open sides', (_, content, at, leaves) => {
    editor = new Editor({
      extensions: [Document, Paragraph, Text, Equation],
      content: { type: 'doc', content: [...content] },
    })
    const { state } = editor
    const view = { endOfTextblock: () => false, coordsAtPos: () => ({ left: 42 }) }
    const selected = state.apply(state.tr.setSelection(NodeSelection.create(state.doc, at)))
    const left = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].map((key) => {
      const cb = callbacks()
      handleBlockKeyDown(
        new KeyboardEvent('keydown', { key }),
        { state: selected, isEmpty: false, view },
        cb,
      )
      if (cb.onFocusPrev.mock.calls.length > 0) return 'prev'
      return cb.onFocusNext.mock.calls.length > 0 ? 'next' : null
    })
    expect(left).toEqual(leaves)
  })
})
