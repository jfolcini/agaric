/** An Android keyboard's edits with the caret right behind a chip (#8315) or a marker (#8332). */

import { renderHook, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { Selection as EditorSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { setListMarkerMeta } from '@/editor/extensions/list-marker-decoration'
import { useRovingEditor } from '@/editor/use-roving-editor'

// Before the imports: ProseMirror asks once, as it loads.
vi.hoisted(() => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/133 Mobile Safari/537.36',
  )
})

const ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV'

let editor: Editor

async function open(content: string): Promise<void> {
  const hook = renderHook(() => useRovingEditor({}))
  await waitFor(() => expect(hook.result.current.editor).not.toBeNull())
  hook.result.current.mount('01BLOCK0000000000000000001', content)
  editor = hook.result.current.editor as Editor
  document.body.append(editor.view.dom)
  editor.view.focus()
  // The mount takes the focus a moment later, which would put the caret right by itself.
  await settled()
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 50))

afterEach(() => {
  editor.view.dom.remove()
  editor.destroy()
})

const line = () => editor.view.dom.querySelector('p, h1') as HTMLElement

/** The text node and place `count` characters into the line, a chip's own counted, as Chromium has it. */
function placeAt(count: number): [Text, number] {
  const texts = document.createTreeWalker(line(), NodeFilter.SHOW_TEXT)
  let left = count
  let node = texts.nextNode() as Text
  while (left > node.data.length) {
    left -= node.data.length
    node = texts.nextNode() as Text
  }
  return [node, left]
}

/** Deletes the character at the start of the line's last text as Chromium does for a keyboard. */
function backspace(): void {
  const { dom } = editor.view
  const last = [...line().childNodes].findLast((n) => n.nodeType === Node.TEXT_NODE) as Text
  const before = (line().textContent ?? '').length - last.data.length
  getSelection()?.collapse(last, 1)
  const init = { bubbles: true, cancelable: true, inputType: 'deleteContentBackward' }
  dom.dispatchEvent(new InputEvent('beforeinput', init))
  last.data = last.data.slice(1)
  getSelection()?.collapse(last, 0)
  dom.dispatchEvent(new InputEvent('input', init))
  // One character short, where the chip's text ends.
  getSelection()?.collapse(...placeAt(before - 1))
}

/** Whether `place` takes typing: a chip's text does not, nor that of a marker. */
const takesTyping = ([node]: [Node | null, number]) =>
  node?.parentElement?.closest('[contenteditable="false"], .ProseMirror-widget') === null

const caretInEditor = (): [Node, number] => {
  const { node, offset } = editor.view.domAtPos(editor.state.selection.from)
  return [node, offset]
}
const caretInPage = (): [Node, number] => {
  const { focusNode, focusOffset } = getSelection() as Selection
  return [focusNode as Node, focusOffset]
}

describe('Backspace on a space right behind a chip', () => {
  it.each([
    ['a link', `go [[${ID}]]`],
    ['a tag', `go #[${ID}]`],
    ['a block', `go ((${ID}))`],
    ['a footnote', 'go [^1]'],
    ['an equation', 'go $x$'],
    ['a tag before an equation', `go #[${ID}]$x$`],
  ])('leaves the caret out of %s, and the line as it is', async (_, start) => {
    await open(`${start} more`)
    const { nodeSize } = editor.state.doc
    backspace()
    expect(takesTyping(caretInPage())).toBe(true)

    await settled()
    expect(editor.state.doc.nodeSize).toBe(nodeSize - 1)
    expect(editor.state.selection.$from.nodeAfter?.text).toBe('more')
    expect(line().textContent).not.toContain('\u200B')
    expect(caretInPage()).toEqual(caretInEditor())

    editor.view.dispatch(editor.state.tr.insertText('ok'))
    expect(editor.state.doc.textContent).toBe('go okmore')
  })
})

describe('the end of a composed word with the caret right behind a chip', () => {
  /** The keyboard lets go of `more`, and Chromium of the caret. */
  async function endComposition(): Promise<void> {
    await open(`go #[${ID}]more`)
    const caret = editor.state.doc.content.size - 1 - 'more'.length
    editor.commands.setTextSelection(caret)
    getSelection()?.removeAllRanges()
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
  }

  it('leaves the page a caret that takes typing', async () => {
    await endComposition()
    expect(line().contains(getSelection()?.focusNode ?? null)).toBe(true)
    expect(takesTyping(caretInPage())).toBe(true)
  })

  it.each(['keydown', 'beforeinput', 'compositionstart'])(
    'has the caret behind the chip for a %s that comes at once',
    async (type) => {
      await endComposition()
      editor.view.dom.dispatchEvent(new Event(type, { bubbles: true }))
      expect(line().textContent).not.toContain('\u200B')
      expect(caretInPage()).toEqual(caretInEditor())
    },
  )

  it('has the caret behind the chip when the keyboard lets go of the word it deleted', async () => {
    await open(`go #[${ID}] more`)
    backspace()
    const { from } = editor.state.selection
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    await settled()
    expect(editor.state.selection.from).toBe(from)
    expect(caretInPage()).toEqual(caretInEditor())
    expect(line().textContent).not.toContain('\u200B')
  })

  it('leaves a word still being composed alone', async () => {
    await open(`go #[${ID}]`)
    const inputType = 'insertCompositionText'
    editor.view.dom.dispatchEvent(new InputEvent('input', { inputType, bubbles: true }))
    expect(line().textContent).not.toContain('\u200B')
  })

  it('leaves the line alone when the composition ends by leaving the editor', async () => {
    await open(`go #[${ID}]`)
    otherField().focus()
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    expect(line().textContent).not.toContain('\u200B')
  })

  it('takes no focus back from a field that got it meanwhile', async () => {
    await endComposition()
    const field = otherField()
    field.focus()
    await settled()
    expect(document.activeElement).toBe(field)
    expect(line().textContent).not.toContain('\u200B')
  })
})

describe('the end of a composed word with the caret right behind a marker', () => {
  it.each([
    ['a heading', '# word', 'word'],
    ['a quote', '> word', 'word'],
    ['bold at the start', '**word** x', 'word x'],
    ['bold further on', 'go **word** x', 'word x'],
    ['bold in italic', '***word*** x', 'word x'],
    ['a link', '[word](https://e.org) x', 'word x'],
  ])('leaves the caret out of the marker of %s', async (_, markdown, behind) => {
    await open(markdown)
    const caret =
      editor.state.doc.content.size - EditorSelection.atEnd(editor.state.doc).$from.depth
    editor.commands.setTextSelection(caret - behind.length)
    const { nodeAfter } = editor.state.selection.$from
    // Past the marker, where an arrow puts it.
    editor.view.dispatch(editor.state.tr.setStoredMarks(nodeAfter?.marks ?? null))
    const before = placeOf(caretInEditor())
    expect(line().textContent?.slice(0, before)).toMatch(/[^\w ] ?$/)
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    // Asked before the caret is there, as ProseMirror puts it right at once here: a phone too late.
    expect(takesTyping(placeAt(before))).toBe(true)
    getSelection()?.collapse(...placeAt(before))

    await settled()
    expect(line().textContent).not.toContain('\u200B')
    expect(placeOf(caretInPage())).toBe(before)
    editor.view.dispatch(editor.state.tr.insertText('ok'))
    expect(editor.state.doc.textContent.endsWith(`ok${behind}`)).toBe(true)
  })

  it('leaves the caret out of the bullet of a list item', async () => {
    await open('word')
    const bullet = { style: 'bullet', ordinal: undefined } as const
    editor.view.dispatch(setListMarkerMeta(editor.state.tr, bullet))
    editor.commands.setTextSelection(1)
    const before = placeOf(caretInEditor())
    expect(before).toBeGreaterThan(0)
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    expect(takesTyping(placeAt(before))).toBe(true)
  })

  it('leaves the line alone behind text of its own', async () => {
    await open('# go word')
    editor.commands.setTextSelection(4)
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    expect(line().textContent).not.toContain('\u200B')
  })
})

describe('a caret moved just before the keyboard lets go of its word', () => {
  // A phone can tell the page of the move only after that.
  const late = (e: Event): void => e.stopImmediatePropagation()
  afterEach(() => window.removeEventListener('selectionchange', late, true))

  it.each([
    ['Home', new KeyboardEvent('keyup', { key: 'Home', bubbles: true })],
    ['an arrow', new KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true })],
    ['a tap', new MouseEvent('click', { bubbles: true })],
  ])('stays where %s put it', async (_, moved) => {
    await open('go **word**')
    editor.commands.setTextSelection(editor.state.doc.content.size - 1)
    window.addEventListener('selectionchange', late, true)
    getSelection()?.collapse(line().firstChild, 1)
    editor.view.dom.dispatchEvent(moved)
    getSelection()?.removeAllRanges()
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))

    await settled()
    expect(editor.state.selection.from).toBe(2)
  })
})

describe("a key of the on-screen keyboard's in an empty list item", () => {
  const press = (key: string) =>
    editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))

  async function openItem(text: string): Promise<void> {
    await open(text)
    const bullet = { style: 'bullet', ordinal: undefined } as const
    editor.view.dispatch(setListMarkerMeta(editor.state.tr, bullet))
    editor.view.focus()
  }

  it('leaves the caret out of the bullet, with a character before it to delete', async () => {
    await openItem('')
    const before = placeOf(caretInPage())
    expect(before).toBeGreaterThan(0)
    press('Unidentified')
    expect(takesTyping(placeAt(before))).toBe(true)
    expect(takesTyping(caretInPage())).toBe(true)
    expect(caretInPage()[1]).toBeGreaterThan(0)

    await settled()
    expect(editor.isEmpty).toBe(true)
    expect(line().textContent).not.toContain('\u200B')
    expect(caretInPage()).toEqual(caretInEditor())
  })

  it('leaves the line alone for a key that has a code', async () => {
    await openItem('')
    press('Enter')
    expect(line().textContent).not.toContain('\u200B')
  })

  it('leaves the line alone while a word is being composed', async () => {
    await openItem('')
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    press('Unidentified')
    expect(line().textContent).not.toContain('\u200B')
  })
})

/** How many characters of the line come before a place in it, a marker's counted, as Chromium has it. */
function placeOf([node, offset]: [Node, number]): number {
  const range = document.createRange()
  range.setStart(line(), 0)
  range.setEnd(node, offset)
  return range.toString().length
}

function otherField(): HTMLInputElement {
  const field = document.createElement('input')
  document.body.append(field)
  return field
}
