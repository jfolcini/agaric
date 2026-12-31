/**
 * CanvasView's card editor: a key or a double-click opens the one roving editor in a card;
 * Escape or a click outside saves its text and leaves the card selected; in it Enter breaks the
 * line and no key or drag reaches the canvas. Over the mock backend with the real editor, whose
 * state is driven through its commands where the test DOM has no layout to type or click into.
 * `e2e/canvas-edit.spec.ts` runs the same on the real backend, with real typing, focus and zoom.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  SCOPE,
  seedCanvas,
  seedPlainPage,
  sizeCanvasViewport,
  storedRect,
  withBackend,
} from '@/components/canvas/__tests__/canvas-fixtures'
import { CanvasView } from '@/components/canvas/CanvasView'
import { DOUBLE_TAP } from '@/components/canvas/engine/sessions'
import type { OpenEditorRef } from '@/components/canvas/useCardEditor'
import { getActiveEditor, setActiveEditor } from '@/editor/active-editor'
import type { BlockRow } from '@/lib/bindings'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { useBlockStore } from '@/stores/blocks'
import { PageBlockStoreProvider } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { selectPageStack, useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'

interface Board {
  pageId: string
  alpha: string
  beta: string
  container: HTMLElement
  editorRef: OpenEditorRef
}

/** Alpha at (0, 0) and Beta at (400, 0), drawn at 100 %. */
async function openBoard(): Promise<Board> {
  const { pageId, ids } = seedCanvas([
    ['Alpha', '[0,0,240,120]'],
    ['Beta', '[400,0,240,120]'],
  ])
  const editorRef: OpenEditorRef = createRef()
  const { container } = render(
    <PageBlockStoreProvider pageId={pageId}>
      <CanvasView pageId={pageId} pageTitle="Board" editorRef={editorRef} />
    </PageBlockStoreProvider>,
  )
  await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).toHaveLength(2))
  const [alpha = '', beta = ''] = ids
  return { pageId, alpha, beta, container, editorRef }
}

const viewport = () => screen.getByTestId('canvas-viewport')
const cardEls = () => screen.queryAllByTestId('canvas-card')
const cardOf = (id: string): HTMLElement => {
  const el = cardEls().find((c) => c.dataset['cardId'] === id)
  if (!el) throw new Error(`no card ${id}`)
  return el
}
const selectedIds = () =>
  cardEls()
    .filter((el) => el.hasAttribute('data-selected'))
    .map((el) => el.dataset['cardId'])
const editingIds = () =>
  cardEls()
    .filter((el) => el.hasAttribute('data-editing'))
    .map((el) => el.dataset['cardId'])

const MOUSE = { pointerId: 1, pointerType: 'mouse', button: 0 }

function click(el: Element, init: object = {}): void {
  fireEvent.pointerDown(el, { ...MOUSE, buttons: 1, clientX: 300, clientY: 200, ...init })
  fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0, ...init })
}

/** A finger's tap on `el`: its release goes to the element it landed on. */
function tap(el: Element): void {
  const finger = { pointerId: 2, pointerType: 'touch', button: 0, isPrimary: true }
  fireEvent.pointerDown(el, { ...finger, buttons: 1, clientX: 300, clientY: 200 })
  fireEvent.pointerUp(el, { ...finger, buttons: 0, clientX: 300, clientY: 200 })
}

/** Two taps on `el` at one time, however long the first takes to render. */
function doubleTap(el: Element): void {
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
  try {
    tap(el)
    tap(el)
  } finally {
    now.mockRestore()
  }
}

/** Let the answers given so far, and a press's deferred swap, land. */
const landed = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

/** The editor, once it is live in card `id` and focused. */
async function editorIn(id: string): Promise<Editor> {
  await waitFor(() => {
    const dom = cardOf(id).querySelector('.ProseMirror')
    expect(dom).not.toBeNull()
    expect(document.activeElement).toBe(dom)
    expect(getActiveEditor()?.view.dom).toBe(dom)
  })
  return getActiveEditor() as Editor
}

/** Select card `id` and open its editor with `key`. */
async function editWithKey(id: string, key = 'Enter'): Promise<Editor> {
  click(cardOf(id))
  fireEvent.keyDown(viewport(), { key })
  return editorIn(id)
}

/** The text the backend holds for each block of the page, in sibling order. */
const storedBlocks = (pageId: string): Array<string | null> =>
  (
    dispatch('load_page_subtree', { rootBlockId: pageId, scope: SCOPE }) as { blocks: BlockRow[] }
  ).blocks.map((b) => b.content)

const press = (editor: Editor, init: KeyboardEventInit): boolean =>
  fireEvent.keyDown(editor.view.dom, init)

/** A native paste onto the editor, of `text` and, with it, `html`. */
function paste(editor: Editor, text: string, html?: string): void {
  const data = new DataTransfer()
  data.setData('text/plain', text)
  if (html !== undefined) data.setData('text/html', html)
  act(() => {
    editor.view.dom.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    )
  })
}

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

it('leaving a canvas with no card open for typing writes nothing', async () => {
  await openBoard()
  await landed()
  vi.mocked(invoke).mockClear()
  cleanup()
  await landed()
  expect(vi.mocked(invoke).mock.calls).toEqual([])
})

describe('CanvasView card editor: opening', () => {
  it.each(['Enter', 'F2'])('%s opens the editor in the one selected card', async (key) => {
    const { alpha, container } = await openBoard()
    expect(getActiveEditor()).toBeNull()

    const editor = await editWithKey(alpha, key)

    expect(editingIds()).toEqual([alpha])
    expect(cardEls().filter((c) => c.querySelector('.ProseMirror'))).toHaveLength(1)
    expect(editor.getText()).toBe('Alpha')
    // The caret is at the end of the text.
    expect(editor.state.selection.head).toBe(editor.state.doc.content.size - 1)
    expect(await axe(container)).toHaveNoViolations()
  })

  it('a double-click opens the editor in the card under it, and selects that card', async () => {
    const { beta } = await openBoard()

    click(cardOf(beta))
    click(cardOf(beta))
    fireEvent.doubleClick(cardOf(beta))
    await editorIn(beta)

    expect(editingIds()).toEqual([beta])
    expect(selectedIds()).toEqual([beta])
  })

  it('Enter opens nothing with two cards selected', async () => {
    const { alpha, beta } = await openBoard()

    click(cardOf(alpha))
    click(cardOf(beta), { shiftKey: true })
    expect(selectedIds()).toEqual([alpha, beta])
    fireEvent.keyDown(viewport(), { key: 'Enter' })
    await landed()

    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    expect(editingIds()).toEqual([])
  })

  it('a finger’s second tap on a card, up to a double tap after the first, opens its editor, the first having selected it', async () => {
    const { alpha } = await openBoard()
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    try {
      tap(cardOf(alpha))
      expect(selectedIds()).toEqual([alpha])
      await landed()
      expect(editingIds()).toEqual([])
      now.mockReturnValue(1000 + DOUBLE_TAP)
      tap(cardOf(alpha))
    } finally {
      now.mockRestore()
    }
    await editorIn(alpha)

    expect(editingIds()).toEqual([alpha])
  })

  it('a finger’s taps open nothing on two cards, or further apart than a double tap, nor does the double-click sent after them', async () => {
    const { alpha, beta } = await openBoard()

    tap(cardOf(alpha))
    tap(cardOf(beta))
    // The browser's own reading of two taps: the canvas reads the taps themselves.
    fireEvent.doubleClick(cardOf(beta))
    await landed()
    expect(selectedIds()).toEqual([beta])
    expect(editingIds()).toEqual([])

    vi.useFakeTimers()
    try {
      // Past the pair above, then two taps on one card, the second just too late.
      vi.advanceTimersByTime(DOUBLE_TAP + 1)
      tap(cardOf(alpha))
      vi.advanceTimersByTime(DOUBLE_TAP + 1)
      tap(cardOf(alpha))
    } finally {
      vi.useRealTimers()
    }
    await landed()

    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    expect(editingIds()).toEqual([])
  })

  it.each([
    [
      'a double-click',
      (el: Element) => {
        fireEvent.doubleClick(el, { clientX: 300, clientY: 200 })
      },
    ],
    ['a finger’s double tap', doubleTap],
  ])('%s on a card’s text puts the caret where it landed', async (_how, open) => {
    const { alpha } = await openBoard()
    const walker = document.createTreeWalker(cardOf(alpha), NodeFilter.SHOW_TEXT)
    let text = walker.nextNode() as Text
    while (text.data !== 'Alpha') text = walker.nextNode() as Text
    // The test DOM lays nothing out: the point the press landed on is between "Al" and "pha".
    const probed: number[][] = []
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: (x: number, y: number) => {
        probed.push([x, y])
        return { offsetNode: text, offset: 2 }
      },
    })
    try {
      open(text.parentElement as Element)
      const editor = await editorIn(alpha)

      expect(probed).toEqual([[300, 200]])
      expect(editor.state.selection.head).toBe(3)
    } finally {
      Reflect.deleteProperty(document, 'caretPositionFromPoint')
    }
  })

  it('zoomed out to titles it goes to 100 % on the card', async () => {
    const { pageId, ids } = seedCanvas([
      ['Alpha', '[0,0,240,120]'],
      ['Far away', '[6000,0,240,120]'],
    ])
    const [alpha = ''] = ids
    render(
      <PageBlockStoreProvider pageId={pageId}>
        <CanvasView pageId={pageId} pageTitle="Board" />
      </PageBlockStoreProvider>,
    )
    await waitFor(() => expect(screen.queryAllByTestId('canvas-card-title')).toHaveLength(2))

    await editWithKey(alpha)

    // Alpha's centre, (120, 60), at the middle of the 1,000 × 600 viewport.
    expect(screen.getByTestId('canvas-world').style.transform).toBe(
      'translate(380px, 240px) scale(1)',
    )
    expect(cardOf(alpha).querySelector('[data-testid="canvas-card-title"]')).toBeNull()
  })

  it('a card panned out of view is brought back in, and one in view leaves the camera alone', async () => {
    const { alpha, beta } = await openBoard()
    const world = screen.getByTestId('canvas-world')
    expect(world.style.transform).toBe('translate(180px, 240px) scale(1)')

    const first = await editWithKey(beta)
    expect(world.style.transform).toBe('translate(180px, 240px) scale(1)')
    press(first, { key: 'Escape' })
    await landed()

    click(cardOf(alpha))
    fireEvent.wheel(viewport(), { deltaX: 600 })
    expect(world.style.transform).toBe('translate(-420px, 240px) scale(1)')
    fireEvent.keyDown(viewport(), { key: 'Enter' })
    await editorIn(alpha)

    // Alpha's left edge, world 0, a margin inside the viewport's.
    expect(world.style.transform).toBe('translate(16px, 240px) scale(1)')
  })

  it('Enter on a link in the selected card is the link’s; on the canvas it opens the editor', async () => {
    const { pageId, ids } = seedCanvas([[`See [[${seedPlainPage('Linked')}]]`, '[0,0,240,120]']])
    const [alpha = ''] = ids
    render(
      <PageBlockStoreProvider pageId={pageId}>
        <CanvasView pageId={pageId} pageTitle="Board" />
      </PageBlockStoreProvider>,
    )
    await waitFor(() => expect(cardEls()).toHaveLength(1))
    click(cardOf(alpha))

    fireEvent.keyDown(screen.getByTestId('block-link-chip'), { key: 'Enter' })
    await landed()
    expect(useBlockStore.getState().focusedBlockId).toBeNull()

    fireEvent.keyDown(viewport(), { key: 'Enter' })
    await editorIn(alpha)
  })
})

describe('CanvasView card editor: leaving', () => {
  it('typed text is saved when Escape ends the edit, and the card stays selected', async () => {
    const { pageId, alpha } = await openBoard()
    const editor = await editWithKey(alpha)

    act(() => void editor.commands.insertContent(' typed'))
    press(editor, { key: 'Escape' })
    await landed()

    expect(editingIds()).toEqual([])
    expect(selectedIds()).toEqual([alpha])
    expect(document.activeElement).toBe(viewport())
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    expect(storedBlocks(pageId)).toEqual(['Alpha typed', 'Beta'])
    // A second Escape is the canvas's: it clears the selection.
    fireEvent.keyDown(viewport(), { key: 'Escape' })
    expect(selectedIds()).toEqual([])
  })

  it('a click on a [[page]] link in the open editor saves the text and opens that page', async () => {
    const linked = seedPlainPage('Linked page')
    const { pageId, ids } = seedCanvas([[`See [[${linked}]]`, '[0,0,240,120]']])
    const [alpha = ''] = ids
    const open = vi.fn()
    render(
      <PageBlockStoreProvider pageId={pageId}>
        <CanvasView pageId={pageId} pageTitle="Board" onNavigateToPage={open} />
      </PageBlockStoreProvider>,
    )
    await waitFor(() => expect(cardEls()).toHaveLength(1))
    const editor = await editWithKey(alpha)
    act(() => void editor.commands.insertContent(' typed'))

    const chip = editor.view.dom.querySelector('[data-testid="block-link-chip"]')
    if (chip === null) throw new Error('no link chip in the editor')
    fireEvent.click(chip)

    await waitFor(() => expect(open).toHaveBeenCalledWith(linked, 'Linked page'))
    expect(storedBlocks(pageId)).toEqual([`See [[${linked}]] typed`])
  })

  it('a click on a tag in the open editor opens the tag’s page', async () => {
    const { id: tag } = dispatch('create_block', {
      blockType: 'tag',
      content: 'canvas-tag',
      parentId: null,
      index: null,
      scope: SCOPE,
      blockId: null,
    }) as BlockRow
    const { pageId, ids } = seedCanvas([[`See #[${tag}]`, '[0,0,240,120]']])
    const [alpha = ''] = ids
    render(
      <PageBlockStoreProvider pageId={pageId}>
        <CanvasView pageId={pageId} pageTitle="Board" />
      </PageBlockStoreProvider>,
    )
    await waitFor(() => expect(cardEls()).toHaveLength(1))
    const editor = await editWithKey(alpha)

    const chip = editor.view.dom.querySelector('[data-testid="tag-ref-chip"]')
    if (chip === null) throw new Error('no tag chip in the editor')
    fireEvent.click(chip)

    await waitFor(() => expect(selectPageStack(useTabsStore.getState()).at(-1)?.pageId).toBe(tag))
  })

  it('a click on empty canvas saves the text and leaves the card selected', async () => {
    const { pageId, alpha } = await openBoard()
    const editor = await editWithKey(alpha)
    act(() => void editor.commands.insertContent(' typed'))

    // The press takes the focus, as a real one does on mousedown.
    fireEvent.pointerDown(viewport(), { ...MOUSE, buttons: 1, clientX: 900, clientY: 500 })
    act(() => viewport().focus())
    fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0 })
    await landed()

    expect(editingIds()).toEqual([])
    expect(selectedIds()).toEqual([alpha])
    expect(storedBlocks(pageId)).toEqual(['Alpha typed', 'Beta'])
    // With no edit to end, the same click clears the selection.
    click(viewport(), { clientX: 900, clientY: 500 })
    expect(selectedIds()).toEqual([])
  })

  it('opening another card saves the first and moves the editor', async () => {
    const { pageId, alpha, beta } = await openBoard()
    const editor = await editWithKey(alpha)
    act(() => void editor.commands.insertContent(' typed'))

    fireEvent.doubleClick(cardOf(beta))
    await editorIn(beta)
    await landed()

    expect(editingIds()).toEqual([beta])
    expect(storedBlocks(pageId)).toEqual(['Alpha typed', 'Beta'])
  })

  it('a save the backend refuses leaves the typed text in the card, marked not saved, and ends the edit', async () => {
    const { pageId, alpha } = await openBoard()
    withBackend((cmd) =>
      cmd === 'edit_block' ? Promise.reject(new Error('disk full')) : undefined,
    )
    const editor = await editWithKey(alpha)

    act(() => void editor.commands.insertContent(' typed'))
    press(editor, { key: 'Escape' })
    await landed()

    expect(editingIds()).toEqual([])
    const card = within(cardOf(alpha))
    expect(await card.findByTestId('block-not-saved')).toHaveTextContent('Not saved')
    expect(card.getByTestId('canvas-card-text').textContent).toBe('Alpha typed')
    expect(storedBlocks(pageId)).toEqual(['Alpha', 'Beta'])
  })

  it('leaving the canvas with a card still open saves what was typed in it, as one undo step', async () => {
    const { pageId, alpha } = await openBoard()
    const editor = await editWithKey(alpha)
    act(() => void editor.commands.insertContent(' typed'))

    cleanup()
    await landed()

    expect(storedBlocks(pageId)).toEqual(['Alpha typed', 'Beta'])
    // As a step of its own, which a draft saved for the card would not be.
    expect(useUndoStore.getState().pages.get(pageId)?.undoStack).toHaveLength(1)
  })

  it('leaving the canvas saves the text of a card whose save was refused', async () => {
    const { pageId, alpha } = await openBoard()
    let refusals = 1
    withBackend((cmd) =>
      cmd === 'edit_block' && refusals-- > 0 ? Promise.reject(new Error('disk full')) : undefined,
    )
    const editor = await editWithKey(alpha)
    act(() => void editor.commands.insertContent(' typed'))
    press(editor, { key: 'Escape' })
    await within(cardOf(alpha)).findByTestId('block-not-saved')

    cleanup()
    await landed()

    expect(storedBlocks(pageId)).toEqual(['Alpha typed', 'Beta'])
  })

  it('the view holds its open editor for a switch of views: flushing it saves and ends the edit', async () => {
    const { pageId, alpha, editorRef } = await openBoard()
    expect(editorRef.current).toBeNull()
    const editor = await editWithKey(alpha)
    act(() => void editor.commands.insertContent(' typed'))

    let saved = false
    await act(async () => {
      saved = (await editorRef.current?.flush()) ?? false
    })
    await landed()

    expect(saved).toBe(true)
    expect(editingIds()).toEqual([])
    expect(editorRef.current).toBeNull()
    expect(storedBlocks(pageId)).toEqual(['Alpha typed', 'Beta'])
  })

  it('unmounting the view withdraws its editor from the app', async () => {
    const { alpha } = await openBoard()
    await editWithKey(alpha)
    expect(getActiveEditor()).not.toBeNull()

    cleanup()

    expect(getActiveEditor()).toBeNull()
  })
})

describe('CanvasView card editor: keys and presses in the editor', () => {
  it('Enter breaks the line: after it and a blur the page still has its two blocks', async () => {
    const { pageId, alpha } = await openBoard()
    const editor = await editWithKey(alpha)

    expect(press(editor, { key: 'Enter' })).toBe(false)
    act(() => void editor.commands.insertContent('second line'))
    press(editor, { key: 'Escape' })
    await landed()

    expect(storedBlocks(pageId)).toEqual(['Alpha\nsecond line', 'Beta'])
  })

  it.each([
    ['Escape', (editor: Editor) => void press(editor, { key: 'Escape' })],
    ['opening another card', (_: Editor, beta: string) => void fireEvent.doubleClick(cardOf(beta))],
  ])(
    'a second paragraph in the card’s text stays in its one block: %s',
    async (_leaving, leave) => {
      const { pageId, alpha, beta } = await openBoard()
      const editor = await editWithKey(alpha)
      // What leaving a list, a code block or a table in the text adds.
      act(
        () =>
          void editor.commands.insertContentAt(editor.state.doc.content.size, {
            type: 'paragraph',
            content: [{ type: 'text', text: 'after' }],
          }),
      )

      leave(editor, beta)
      await landed()
      await landed()

      expect(storedBlocks(pageId)).toEqual(['Alpha\n\nafter', 'Beta'])
      expect(cardEls()).toHaveLength(2)
    },
  )

  it('a paste of several lines stays in the card, as lines of its one block', async () => {
    const { pageId, alpha } = await openBoard()
    const editor = await editWithKey(alpha)

    paste(editor, 'first\nsecond\nthird')
    expect(editor.getText({ blockSeparator: '|' })).toBe('Alphafirst\nsecond\nthird')
    press(editor, { key: 'Escape' })
    await landed()

    expect(storedBlocks(pageId)).toEqual(['Alphafirst\nsecond\nthird', 'Beta'])
  })

  it('pasted code is its lines in the card, and the pictures of a pasted page are attached to it', async () => {
    const { alpha } = await openBoard()
    const editor = await editWithKey(alpha)
    act(() => void editor.commands.selectAll())
    const attached: File[] = []
    editor.view.dom.addEventListener('paste', ({ clipboardData }) => {
      attached.push(...(clipboardData?.files ?? []))
    })

    paste(editor, 'if a:\n  b\n\n  c')
    expect(editor.getText({ blockSeparator: '|' })).toBe('if a:\n  b\n\n  c')

    const picture = `<img src="data:image/png;base64,${'AAAA'.repeat(60)}">`
    paste(editor, 'one\ntwo', `<ul><li>one</li><li>two</li></ul>${picture}`)
    await waitFor(() => expect(attached).toHaveLength(1))
  })

  it('pasted Markdown blocks are lines of the card’s text without the signs of a block, their marks read', async () => {
    const { pageId, alpha } = await openBoard()
    const editor = await editWithKey(alpha)
    act(() => void editor.commands.selectAll())

    paste(
      editor,
      '# Title\n\n- one **bold**\n  - nested\n- [x] done\n> quoted\n2. second\n```\n- code\n```\n- last',
    )
    press(editor, { key: 'Escape' })
    await landed()

    const [first, ...rest] = storedBlocks(pageId)
    expect(rest).toEqual(['Beta'])
    // The blank line is a break: read again, each line is text of this block, not a second
    // paragraph. A number says something as text, and a sign in code is code.
    expect(first).toBe(
      'Title\\\n\\\none **bold**\n  nested\n\\[x\\] done\nquoted\n2\\. second\n\\`\\`\\`\n\\- code\n\\`\\`\\`\nlast',
    )
    expect(dispatch('get_block', { blockId: alpha })).toMatchObject({ parent_id: pageId })
    expect(cardOf(alpha).querySelector('strong')?.textContent).toBe('bold')
  })

  it.each([
    [
      'code in a list item',
      '- ```sh\n  # install\n  ```\n- after',
      '```sh\n  # install\n  ```\nafter',
    ],
    [
      'a fence in a longer one',
      '````\n```\n# a\n```\n- b\n````\n# c',
      '````\n```\n# a\n```\n- b\n````\nc',
    ],
    ['tildes in backticks', '```\n~~~\n# a\n```\n# b', '```\n~~~\n# a\n```\nb'],
    ['display math', '$$\n- x\n+ y\n$$\n- z', '$$\n- x\n+ y\n$$\nz'],
    [
      'code in a quote',
      '> ```py\n> def f():\n>     return 1\n>\n> - x\n> ```\n> # after',
      '```py\ndef f():\n    return 1\n\n- x\n```\nafter',
    ],
    ['code that starts a line with >', '```\n> - a\n```\n- b', '```\n> - a\n```\nb'],
    ['display math in a quote', '> $$\n> - x\n> $$\n# after', '$$\n- x\n$$\nafter'],
    ['display math in a numbered item', '1. $$\n   - x\n   $$\n- b', '1. $$\n   - x\n   $$\nb'],
    ['display math that starts on its fence', '$$a\n- x\n+ y$$\n- z', '$$a\n- x\n+ y$$\nz'],
    ['display math in brackets', '\\[\na\n- x\n+ y\n\\]\n- z', '[\na\n- x\n+ y\n]\nz'],
    // The formula between `$$` is read, and has no text.
    ['math on a line of its own', '$$a$$\n\\[b\\]\n- z', '\n[b]\nz'],
    [
      'a bracket or dollars that no line closes',
      '- \\[draft] plan\n- $$ Italian\n- tea\n# eggs',
      '[draft] plan\n$$ Italian\ntea\neggs',
    ],
    [
      'dollars that a later line holds and does not end with',
      '- $$ tier\n- tea\n- price $$5\n# eggs',
      '$$ tier\ntea\nprice $$5\neggs',
    ],
    ['amounts', 'rent\n- 20 EUR\n+ €5\n- tea', 'rent\n- 20 EUR\n+ €5\n- tea'],
    [
      'a list with an amount in it, and one with none after it',
      '> - flour\n>   - sifted\n>\n> - 2 eggs\n\nThen\n- bake\n- cool',
      '- flour\n  - sifted\n\n- 2 eggs\n\nThen\nbake\ncool',
    ],
    ['a callout', '> [!NOTE] Mind\n> - this\n>_<', 'Mind\nthis\n>_<'],
    ['a blank line in a quote', '> one\n>\n> two', 'one\n\ntwo'],
  ])('pasted %s keeps the signs that are its own', async (_what, pasted, shown) => {
    const { alpha } = await openBoard()
    const editor = await editWithKey(alpha)
    act(() => void editor.commands.selectAll())

    paste(editor, pasted)

    expect(editor.getText({ blockSeparator: '\n' })).toBe(shown)
  })

  it('a pasted HTML list is lines of the card’s text too', async () => {
    const { pageId, alpha } = await openBoard()
    const editor = await editWithKey(alpha)

    paste(editor, 'one\ntwo', '<ul><li>one</li><li>two</li></ul>')
    await waitFor(() => expect(editor.getText()).toContain('two'))
    press(editor, { key: 'Escape' })
    await landed()

    expect(storedBlocks(pageId)).toEqual(['Alphaone\ntwo', 'Beta'])
  })

  it('pasted HTML stays in its card when the editor moves on at once', async () => {
    const { pageId, alpha, beta } = await openBoard()
    const editor = await editWithKey(alpha)

    paste(editor, 'one\ntwo', '<ul><li>one</li><li>two</li></ul>')
    fireEvent.doubleClick(cardOf(beta))
    await editorIn(beta)
    press(editor, { key: 'Escape' })
    await landed()

    expect(storedBlocks(pageId)).toEqual(['Alphaone\ntwo', 'Beta'])
  })

  it.each([
    ['- x', '\\- x'],
    ['1. x', '1\\. x'],
    ['[ ] x', '\\[ \\] x'],
  ])('a typed %j at the start stays text of the card', async (typed, stored) => {
    const { pageId, alpha } = await openBoard()
    const editor = await editWithKey(alpha)
    act(() => void editor.commands.clearContent())

    // Through the input rules, one character at a time, as typing goes.
    act(() => {
      for (const ch of typed) {
        const { from } = editor.state.selection
        const handled = editor.view.someProp('handleTextInput', (f) =>
          f(editor.view, from, from, ch, () => editor.state.tr.insertText(ch, from)),
        )
        if (!handled) editor.commands.insertContent(ch)
      }
    })
    expect(editor.getText()).toBe(typed)
    press(editor, { key: 'Escape' })
    await landed()

    expect(storedBlocks(pageId)).toEqual([stored, 'Beta'])
    expect(dispatch('get_block', { blockId: alpha })).toMatchObject({ todo_state: null })
  })

  it('the keymap follows the editor to the next card', async () => {
    const { pageId, alpha, beta } = await openBoard()
    const first = await editWithKey(alpha)
    press(first, { key: 'Escape' })
    await landed()

    const editor = await editWithKey(beta)
    press(editor, { key: 'Enter' })
    act(() => void editor.commands.insertContent('second line'))
    press(editor, { key: 'Escape' })
    await landed()

    expect(editingIds()).toEqual([])
    expect(storedBlocks(pageId)).toEqual(['Alpha', 'Beta\nsecond line'])
  })

  it('the keymap follows the editor straight from one card to the next', async () => {
    const { pageId, alpha, beta } = await openBoard()
    await editWithKey(alpha)

    fireEvent.doubleClick(cardOf(beta))
    const editor = await editorIn(beta)
    await landed()
    press(editor, { key: 'Enter' })
    act(() => void editor.commands.insertContent('second line'))
    press(editor, { key: 'Escape' })
    await landed()

    expect(editingIds()).toEqual([])
    expect(storedBlocks(pageId)).toEqual(['Alpha', 'Beta\nsecond line'])
  })

  it('Tab and Backspace at the start change no block', async () => {
    const { pageId, beta } = await openBoard()
    const editor = await editWithKey(beta)
    act(() => void editor.commands.setTextSelection(1))

    // Both are taken from ProseMirror and the browser, and do nothing.
    expect(press(editor, { key: 'Backspace' })).toBe(false)
    expect(press(editor, { key: 'Tab' })).toBe(false)
    expect(editingIds()).toEqual([beta])
    press(editor, { key: 'Escape' })
    await landed()

    const { blocks } = dispatch('load_page_subtree', { rootBlockId: pageId, scope: SCOPE }) as {
      blocks: BlockRow[]
    }
    expect(blocks.map((b) => [b.content, b.parent_id])).toEqual([
      ['Alpha', pageId],
      ['Beta', pageId],
    ])
  })

  it('the canvas’s keys do nothing while the editor has them', async () => {
    const { pageId, alpha } = await openBoard()
    const editor = await editWithKey(alpha)
    const frame = cardOf(alpha).querySelector('[data-testid="block-editor"]') as HTMLElement

    for (const target of [editor.view.dom, frame]) {
      fireEvent.keyDown(target, { key: 'Delete' })
      fireEvent.keyDown(target, { key: 'ArrowRight' })
      fireEvent.keyUp(target, { key: 'ArrowRight' })
      fireEvent.keyDown(target, { key: 'a', ctrlKey: true })
      fireEvent.keyDown(target, { key: '1' })
    }
    await landed()

    expect(selectedIds()).toEqual([alpha])
    expect(screen.getByTestId('canvas-world').style.transform).toBe(
      'translate(180px, 240px) scale(1)',
    )
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    expect(storedBlocks(pageId)).toEqual(['Alpha', 'Beta'])
  })

  it('a double-click in the card being edited opens nothing again: the camera stays where a pan left it', async () => {
    const { alpha } = await openBoard()
    const editor = await editWithKey(alpha)
    const world = screen.getByTestId('canvas-world')
    fireEvent.wheel(viewport(), { deltaX: 600 })
    expect(world.style.transform).toBe('translate(-420px, 240px) scale(1)')

    // On a word of its text, and on the card around the text.
    fireEvent.doubleClick(editor.view.dom)
    fireEvent.doubleClick(cardOf(alpha))

    expect(world.style.transform).toBe('translate(-420px, 240px) scale(1)')
    expect(editingIds()).toEqual([alpha])
  })

  it('a press on the card being edited, around its text, keeps the editor and puts the caret at the end', async () => {
    const { alpha } = await openBoard()
    const editor = await editWithKey(alpha)
    act(() => void editor.commands.setTextSelection(1))

    // The browser would move the focus off the editor: the press is taken from it.
    const taken = !fireEvent.pointerDown(cardOf(alpha), {
      ...MOUSE,
      buttons: 1,
      clientX: 300,
      clientY: 200,
    })
    fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 1, clientX: 380, clientY: 260 })
    fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0 })
    await landed()

    expect(taken).toBe(true)
    expect(editor.state.selection.head).toBe(editor.state.doc.content.size - 1)
    expect(document.activeElement).toBe(editor.view.dom)
    expect(editingIds()).toEqual([alpha])
    expect(cardOf(alpha).style.transform).toBe('translate(0px, 0px)')
  })

  it('a resize handle of the card being edited still resizes it', async () => {
    const { alpha } = await openBoard()
    await editWithKey(alpha)
    const east = screen
      .getAllByTestId('canvas-resize-handle')
      .find((el) => el.dataset['handle'] === 'e')
    if (!east) throw new Error('no east handle')

    fireEvent.pointerDown(east, { ...MOUSE, buttons: 1, clientX: 240, clientY: 60 })
    fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 1, clientX: 340, clientY: 60 })
    fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0 })

    await waitFor(() => expect(storedRect(alpha)).toBe('[0,0,340,120]'))
  })

  it('a drag inside the editor does not move the card', async () => {
    const { alpha } = await openBoard()
    const editor = await editWithKey(alpha)

    fireEvent.pointerDown(editor.view.dom, { ...MOUSE, buttons: 1, clientX: 300, clientY: 200 })
    fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 1, clientX: 380, clientY: 260 })
    fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0 })
    await landed()

    expect(cardOf(alpha).style.transform).toBe('translate(0px, 0px)')
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    expect(editingIds()).toEqual([alpha])
  })
})
