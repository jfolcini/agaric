/**
 * Page mode's gutter: block mode's chevron in the node view of a block
 * with blocks under it, outside its text and with block mode's labels, which
 * collapses the block; and the editor's one grip, outside its root however
 * many blocks the page has, placed on the block under the pointer and hidden
 * as the pointer leaves or the document changes. A press on either keeps the
 * editor's caret, one beside them or between two blocks puts it on the nearest line, and a block's chevron follows the blocks moved under it. The
 * grip's menu is `PageBlockMenu.test.tsx`'s, its drag `page-drag.test.ts`'s
 * and Playwright's (`e2e/page-mode-gutter.spec.ts`), which also has where it
 * sits.
 *
 * Equivalent mutants, accepted:
 * - `GRIP_MENU`'s and `GRIP_HIDDEN`'s names: sender and listener share the constant.
 * - The grip's `pointerleave` left listening after `destroy`: a destroyed
 *   grip's leave hides what `destroy` already hid.
 */

import { act, fireEvent, render } from '@testing-library/react'
import { Plugin } from '@tiptap/pm/state'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  BlockGutterControls,
  GUTTER_BUTTON_BASE,
  GUTTER_BUTTON_LOOK,
} from '@/components/editor/BlockGutterControls'
import { BlockCollapseControl } from '@/components/editor/BlockInlineControls'
import { blockId, caret, press, type Row } from '@/editor/page-mode/__tests__/page-mode-fixtures'
import { blockEl, mountNodeViews } from '@/editor/page-mode/__tests__/page-node-view-fixtures'
import { startOf } from '@/editor/page-mode/page-document'
import {
  GRIP_HIDDEN,
  GRIP_MENU,
  type GripMenuDetail,
  PageGrip,
} from '@/editor/page-mode/page-gutter'
import { t } from '@/lib/i18n'

const [A, B, C] = [1, 2, 3].map(blockId) as [string, string, string]

let teardown: (() => void) | null = null

function mount(rows: readonly Row[]) {
  const mounted = mountNodeViews(rows)
  teardown = () => {
    mounted.unmount()
    mounted.editor.destroy()
  }
  return mounted
}

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', undefined)
})

afterEach(() => {
  teardown?.()
  teardown = null
  vi.unstubAllGlobals()
})

/** The one grip drawn anywhere in `container`. */
function grip(container: HTMLElement): HTMLElement {
  const found = container.querySelectorAll('[data-page-grip]')
  expect(found).toHaveLength(1)
  return found[0] as HTMLElement
}

/** The grip's frame, which is what shows, hides and is placed. */
const frame = (container: HTMLElement): HTMLElement =>
  grip(container).closest('.page-grip') as HTMLElement

function chevron(container: HTMLElement, id: string): HTMLElement | null {
  return blockEl(container, id).querySelector(
    ':scope > .page-block-gutter > [data-testid="collapse-toggle"]',
  )
}

/** Block `id`'s text. */
const textOf = (container: HTMLElement, id: string): Element =>
  blockEl(container, id).querySelector('.page-block-content p') as Element

/** The pointer over `el`, once the grip has had its frame to follow it. */
async function point(el: Element): Promise<void> {
  fireEvent.pointerMove(el)
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve))
  })
}

/** Block `id` drawn `top` pixels down, as jsdom lays nothing out. */
function placeAt(container: HTMLElement, id: string, top: number): void {
  vi.spyOn(blockEl(container, id), 'getBoundingClientRect').mockReturnValue(
    new DOMRect(40, top, 600, 32),
  )
}

/** `el`'s classes, sorted. */
const classes = (el: Element | null): string[] => [...(el?.classList ?? [])].toSorted()

/** An icon's attributes, but the namespace React writes as one, and its shapes'. */
function drawing(svg: Element | null | undefined) {
  const attributes = (el: Element) =>
    [...el.attributes]
      .filter(({ name }) => name !== 'xmlns')
      .map(({ name, value }) => `${name}=${value}`)
      .toSorted()
  if (svg == null) return null
  return {
    svg: attributes(svg),
    shapes: [...svg.children].map((shape) => [shape.tagName.toLowerCase(), attributes(shape)]),
  }
}

/** Block mode's chevron, collapsed or not, drawn fresh or just toggled into that state. */
function blockChevron(collapsed: boolean, toggled = false): Element | null {
  const control = (isCollapsed: boolean) => (
    <BlockCollapseControl blockId={A} isCollapsed={isCollapsed} isTouch={false} />
  )
  const { container, rerender } = render(control(toggled ? !collapsed : collapsed))
  if (toggled) rerender(control(collapsed))
  return container.querySelector('[data-testid="collapse-toggle"]')
}

const TREE: Row[] = [
  [A, 0, 'a'],
  [B, 1, 'b'],
  [C, 0, 'c'],
]

describe('the chevron', () => {
  it('is drawn on a block with blocks under it, first, outside its text, and no gutter on the others, with no a11y violations', async () => {
    const { container } = mount(TREE)

    const gutter = blockEl(container, A).querySelector(':scope > .page-block-gutter')
    expect((gutter as HTMLElement).contentEditable).toBe('false')
    expect(blockEl(container, A).firstElementChild).toBe(gutter)
    const fold = chevron(container, A)
    expect(fold).toHaveAttribute('aria-expanded', 'true')
    expect(fold).toHaveAttribute('aria-label', t('block.collapseChildren'))
    expect(fold).toHaveAttribute('aria-keyshortcuts', 'Control+.')
    // Hidden at rest, but not where there is no pointer to show it.
    expect(fold).toHaveClass('opacity-0', 'coarse:opacity-100', 'coarse:pointer-events-auto')
    expect(fold).not.toHaveAttribute('title')
    expect(blockEl(container, A).querySelector('.page-block-content')?.contains(fold)).toBe(false)
    for (const id of [B, C]) {
      expect(blockEl(container, id).querySelector('.page-block-gutter')).toBeNull()
    }
    expect(await axe(container)).toHaveNoViolations()
  })

  it('collapses the block, hiding the blocks under it, says so with a solid caret, and expands it again', async () => {
    const { container } = mount(TREE)
    const pressed = chevron(container, A) as HTMLElement
    act(() => pressed.focus())

    act(() => {
      fireEvent.click(pressed)
    })

    expect(blockEl(container, B)).toHaveClass('page-block-hidden')
    expect(chevron(container, B)).toBeNull()
    expect(blockEl(container, C)).not.toHaveClass('page-block-hidden')
    const fold = chevron(container, A)
    // The same button, so a keyboard user who pressed it keeps the focus.
    expect(fold).toBe(pressed)
    expect(fold).toHaveFocus()
    expect(fold).toHaveAttribute('aria-expanded', 'false')
    expect(fold).toHaveAttribute('data-collapsed', 'true')
    expect(fold).toHaveAttribute('aria-label', t('block.expandChildren'))
    expect(fold).not.toHaveAttribute('title')
    expect(fold?.querySelector('svg')).toHaveClass('fill-current')
    expect(await axe(container)).toHaveNoViolations()

    act(() => {
      fireEvent.click(fold as HTMLElement)
    })

    expect(blockEl(container, B)).not.toHaveClass('page-block-hidden')
    expect(chevron(container, A)).toHaveAttribute('aria-expanded', 'true')
  })

  it('draws block mode’s chevron, its classes and glyph, expanded and collapsed', () => {
    const { container } = mount(TREE)

    for (const collapsed of [false, true]) {
      const pageChevron = chevron(container, A)
      const expected = blockChevron(collapsed, collapsed)
      expect(classes(pageChevron)).toEqual(classes(expected))
      expect(pageChevron?.getAttribute('type')).toBe(expected?.getAttribute('type'))
      expect(drawing(pageChevron?.querySelector('svg'))).toEqual(
        drawing(expected?.querySelector('svg')),
      )
      act(() => {
        fireEvent.click(pageChevron as HTMLElement)
      })
    }
  })

  it('a change to the block’s text keeps its chevron, and the focus on it', () => {
    const { container, editor } = mount(TREE)
    const fold = chevron(container, A) as HTMLElement
    act(() => fold.focus())

    act(() => {
      editor.view.dispatch(editor.state.tr.insertText('z', 3))
    })

    expect(blockEl(container, A).textContent).toContain('az')
    expect(chevron(container, A)).toBe(fold)
    expect(fold).toHaveFocus()
    // Not turned: the block neither folded nor unfolded.
    expect(fold.querySelector('svg')).not.toHaveAttribute('data-turned')
  })

  it('is drawn collapsed from the first on a collapsed block that gains blocks under it again', () => {
    const { container, editor } = mount(TREE)
    caret(editor, 2, 0)
    act(() => {
      fireEvent.click(chevron(container, A) as HTMLElement)
    })
    const { doc } = editor.state
    act(() => {
      editor.view.dispatch(editor.state.tr.delete(startOf(doc, 1), startOf(doc, 2)))
    })
    expect(chevron(container, A)).toBeNull()

    act(() => {
      editor.commands.undo()
    })

    expect(chevron(container, A)).toHaveAttribute('data-collapsed', 'true')
  })

  it('a block gains its chevron as a block moves under it, and loses its gutter as that block moves out', () => {
    const { container, editor } = mount([
      [A, 0, 'a'],
      [B, 0, 'b'],
    ])
    expect(chevron(container, A)).toBeNull()
    caret(editor, 1, 0)

    act(() => {
      press(editor, 'Tab')
    })
    expect(chevron(container, A)).not.toBeNull()

    act(() => {
      press(editor, 'Tab', { shiftKey: true })
    })
    expect(blockEl(container, A).querySelector('.page-block-gutter')).toBeNull()
  })
})

describe('the grip', () => {
  it('is one for the editor, outside its root, however many blocks the page has, named as block mode’s and no tab stop, with no a11y violations', async () => {
    const rows: Row[] = Array.from({ length: 40 }, (_, i) => [blockId(i + 1), 0, `block ${i}`])
    const { container, editor } = mount(rows)

    await point(textOf(container, blockId(1)))
    await point(textOf(container, blockId(40)))

    const handle = grip(container)
    expect(editor.view.dom.contains(handle)).toBe(false)
    expect(handle).toHaveAttribute('data-testid', 'drag-handle')
    expect(handle).toHaveAttribute('aria-label', t('block.reorder'))
    expect(handle).toHaveAttribute('aria-haspopup', 'menu')
    expect(handle).not.toHaveAttribute('title')
    expect(handle).toHaveAttribute('tabindex', '-1')
    expect(frame(container)).toBeVisible()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('is on no block before the pointer comes', () => {
    const { editor } = mount(TREE)
    const unplaced = new PageGrip(editor.view)
    onTestFinished(() => unplaced.destroy())

    expect(unplaced.blockId).toBeNull()
  })

  it('opens no menu once hidden, a click on it notwithstanding', async () => {
    const { container, editor } = mount(TREE)
    const menus = vi.fn()
    editor.view.dom.addEventListener(GRIP_MENU, menus)
    await point(textOf(container, A))
    await point(editor.view.dom)

    fireEvent.click(grip(container))

    expect(menus).not.toHaveBeenCalled()
  })

  it('reads a block’s first line once, and goes into its frame once, however the pointer moves between blocks', async () => {
    const { container, editor } = mount(TREE)
    const style = vi.spyOn(window, 'getComputedStyle')
    const into = vi.spyOn(editor.view.dom, 'after')

    await point(textOf(container, A))
    await point(textOf(container, A))
    await point(textOf(container, C))

    const read = style.mock.calls.map(([el]) => el)
    expect(read.filter((el) => el === blockEl(container, A))).toHaveLength(1)
    expect(read.filter((el) => el === blockEl(container, C))).toHaveLength(1)
    expect(into).toHaveBeenCalledTimes(1)
  })

  it('goes to the block under the pointer and acts on that block', async () => {
    const { container, editor } = mount(TREE)
    const menus: string[] = []
    editor.view.dom.addEventListener(GRIP_MENU, (event) => {
      menus.push((event as CustomEvent<GripMenuDetail>).detail.blockId)
    })
    placeAt(container, A, 0)
    placeAt(container, C, 64)

    await point(textOf(container, C))
    expect(frame(container).style.top).toBe('64px')
    expect(blockEl(container, C)).toHaveAttribute('data-page-grip-on')
    fireEvent.click(grip(container))

    await point(textOf(container, A))
    expect(frame(container).style.top).toBe('0px')
    fireEvent.click(grip(container))

    expect(menus).toEqual([C, A])
  })

  it('sits at its block’s corner measured from the frame the editor’s root sits in', async () => {
    const { container, editor } = mount(TREE)
    const origin = editor.view.dom.parentElement as HTMLElement
    vi.spyOn(origin, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 700, 400))
    placeAt(container, C, 84)

    await point(textOf(container, C))

    expect(frame(container).style.top).toBe('64px')
    expect(frame(container).style.left).toBe('30px')
  })

  it('makes room for the chevron of a block that has one, and for none beside the others', async () => {
    const { container } = mount(TREE)

    await point(textOf(container, A))
    expect(frame(container)).toHaveAttribute('data-beside-chevron')

    await point(textOf(container, C))
    expect(frame(container)).not.toHaveAttribute('data-beside-chevron')
  })

  it('a press and release on it, with no drag, opens its block’s menu and leaves it shown', async () => {
    const { container, editor } = mount(TREE)
    const menus: string[] = []
    editor.view.dom.addEventListener(GRIP_MENU, (event) => {
      menus.push((event as CustomEvent<GripMenuDetail>).detail.blockId)
    })
    await point(textOf(container, C))

    fireEvent.pointerDown(frame(container), { button: 0, clientX: 5, clientY: 5 })
    fireEvent.pointerUp(window, { button: 0, clientX: 5, clientY: 5 })
    fireEvent.click(grip(container))

    expect(menus).toEqual([C])
    expect(frame(container)).toBeVisible()
  })

  it('hides through a drag of its block, however the pointer moves, and shows again once it moves after', async () => {
    const { container } = mount(TREE)
    await point(textOf(container, C))

    fireEvent.pointerDown(frame(container), { button: 0, clientX: 5, clientY: 5 })
    fireEvent.pointerMove(window, { clientX: 5, clientY: 50 })
    expect(frame(container)).not.toBeVisible()
    await point(textOf(container, A))
    expect(frame(container)).not.toBeVisible()

    fireEvent.keyDown(window, { key: 'Escape' })
    await point(textOf(container, A))
    expect(frame(container)).toBeVisible()
  })

  it('stays as the selection moves, which moves no block', async () => {
    const { container, editor } = mount(TREE)
    await point(textOf(container, C))

    caret(editor, 0, 1)

    expect(frame(container)).toBeVisible()
  })

  it('hides as the pointer moves onto the editor outside every block', async () => {
    const { container, editor } = mount(TREE)
    await point(textOf(container, A))

    await point(editor.view.dom)

    expect(frame(container)).not.toBeVisible()
  })

  it('stays hidden when the pointer leaves within the frame it moved in', async () => {
    const { container, editor } = mount(TREE)
    await point(textOf(container, A))

    fireEvent.pointerMove(textOf(container, C))
    fireEvent.pointerLeave(editor.view.dom, { relatedTarget: document.body })
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve))
    })

    expect(frame(container)).not.toBeVisible()
  })

  it('is one again when the editor’s plugins change, which redraws it, and leaves no block marked as under it', async () => {
    const { container, editor } = mount(TREE)
    await point(textOf(container, A))

    act(() => {
      editor.registerPlugin(new Plugin({}))
    })
    expect(blockEl(container, A)).not.toHaveAttribute('data-page-grip-on')

    placeAt(container, C, 64)
    await point(textOf(container, C))
    expect(frame(container)).toBeVisible()
    expect(frame(container).style.top).toBe('64px')
  })

  it('a press in a block’s lane, left of the block, is no press for the browser; one in the block, or left of anything else, is', () => {
    const { container } = mount(TREE)
    placeAt(container, A, 0)
    vi.spyOn(textOf(container, A), 'getBoundingClientRect').mockReturnValue(
      new DOMRect(64, 0, 576, 32),
    )

    expect(fireEvent.mouseDown(blockEl(container, A), { clientX: 39 })).toBe(false)
    expect(fireEvent.mouseDown(blockEl(container, A), { clientX: 40 })).toBe(true)
    expect(fireEvent.mouseDown(textOf(container, A), { clientX: 50 })).toBe(true)
  })

  it('a press in a block’s lane is no click for the editor’s click handlers; one in the block is', () => {
    const { container, editor } = mount(TREE)
    const clicks = vi.fn(() => false)
    act(() => {
      editor.registerPlugin(new Plugin({ props: { handleClick: clicks } }))
    })
    placeAt(container, A, 0)
    const text = textOf(container, A)
    // Where a browser puts a press on or beside block A: the start of its text.
    const at = { configurable: true }
    Object.defineProperties(document, {
      caretPositionFromPoint: { ...at, value: () => ({ offsetNode: text.firstChild, offset: 0 }) },
      elementFromPoint: { ...at, value: () => text },
    })
    const click = (clientX: number) => {
      fireEvent.mouseDown(blockEl(container, A), { button: 0, clientX, clientY: 10 })
      fireEvent.mouseUp(blockEl(container, A), { button: 0, clientX, clientY: 10 })
    }
    try {
      click(30)
      expect(clicks).not.toHaveBeenCalled()

      click(50)
      expect(clicks).toHaveBeenCalledTimes(1)
    } finally {
      for (const name of ['caretPositionFromPoint', 'elementFromPoint']) {
        Reflect.deleteProperty(document, name)
      }
    }
  })

  it('follows its block as it moves with no change to the document, a resize say, once the pointer moves', async () => {
    const { container } = mount(TREE)
    placeAt(container, C, 64)
    await point(textOf(container, C))
    expect(frame(container).style.top).toBe('64px')

    placeAt(container, C, 96)
    await point(textOf(container, C))

    expect(frame(container).style.top).toBe('96px')
  })

  it('stays as the pointer moves from the editor onto it and back, and hides as the pointer leaves both', async () => {
    const { container, editor } = mount(TREE)
    await point(textOf(container, A))

    fireEvent.pointerLeave(editor.view.dom, { relatedTarget: grip(container) })
    fireEvent.pointerLeave(frame(container), { relatedTarget: editor.view.dom })
    expect(frame(container)).toBeVisible()

    fireEvent.pointerLeave(frame(container), { relatedTarget: document.body })
    expect(frame(container)).not.toBeVisible()

    await point(textOf(container, A))
    fireEvent.pointerLeave(editor.view.dom, { relatedTarget: document.body })
    expect(frame(container)).not.toBeVisible()
  })

  it('hides as the document changes, which can move its block, until the pointer moves again', async () => {
    const { container, editor } = mount(TREE)
    await point(textOf(container, C))

    act(() => {
      editor.view.dispatch(editor.state.tr.insertText('z', 3))
    })
    expect(frame(container)).not.toBeVisible()

    await point(textOf(container, C))
    expect(frame(container)).toBeVisible()
  })

  it('tells its tooltip as it hides, and nothing more while it is hidden', async () => {
    const { container, editor } = mount(TREE)
    await point(textOf(container, C))
    const hides = vi.fn()
    grip(container).addEventListener(GRIP_HIDDEN, hides)

    for (const letter of ['y', 'z']) {
      act(() => {
        editor.view.dispatch(editor.state.tr.insertText(letter, 3))
      })
    }

    expect(hides).toHaveBeenCalledOnce()
  })

  it('hides as a block is collapsed or expanded, which moves the blocks after it', async () => {
    const { container } = mount(TREE)
    await point(textOf(container, C))

    act(() => {
      fireEvent.click(chevron(container, A) as HTMLElement)
    })

    expect(frame(container)).not.toBeVisible()
  })

  it('draws block mode’s grip: its glyph, and its classes but the ones that reveal it with its row', async () => {
    const { container } = mount(TREE)
    await point(textOf(container, A))
    const blockGrip = render(<BlockGutterControls blockId={A} />).container.querySelector(
      '[data-testid="drag-handle"]',
    )
    const reveal = GUTTER_BUTTON_BASE.split(' ').filter(
      (name) => !GUTTER_BUTTON_LOOK.split(' ').includes(name),
    )

    const pageGrip = grip(container)
    expect(reveal).toContain('opacity-0')
    // `relative` for its tooltip's layer (`PageGripTip`).
    expect(classes(pageGrip).filter((name) => name !== 'relative')).toEqual(
      classes(blockGrip).filter((name) => !reveal.includes(name)),
    )
    expect(pageGrip.getAttribute('type')).toBe(blockGrip?.getAttribute('type'))
    expect(drawing(pageGrip.querySelector('svg'))).toEqual(drawing(blockGrip?.querySelector('svg')))
  })

  it('a press on the grip or a chevron keeps the editor’s focus and caret', async () => {
    const { container } = mount(TREE)
    await point(textOf(container, A))

    expect(fireEvent.mouseDown(grip(container))).toBe(false)
    expect(fireEvent.mouseDown(chevron(container, A) as HTMLElement)).toBe(false)
  })
})

describe('a press beside the text', () => {
  /** Blocks A (its child B) and C, 32 tall and 18 apart from 0 down; their text from x 64 to 640, 10 pixels a letter. */
  function layOut(rows: readonly Row[] = TREE) {
    const mounted = mount(rows)
    const { container, editor } = mounted
    const lines = [A, B, C]
    for (const [i, id] of lines.entries()) {
      placeAt(container, id, i * 50)
      const content = blockEl(container, id).querySelector('.page-block-content') as Element
      vi.spyOn(content, 'getBoundingClientRect').mockReturnValue(new DOMRect(64, i * 50, 576, 32))
    }
    const posAt = vi.spyOn(editor.view, 'posAtCoords').mockImplementation(({ left, top }) => {
      const index = Math.floor(top / 50)
      // A divider's place is before it, and it is what the pointer is inside.
      if (editor.state.doc.child(index).firstChild?.isAtom === true) {
        const at = startOf(editor.state.doc, index) + 1
        return { inside: at, pos: at + 1 }
      }
      const text = editor.state.doc.child(index).textContent
      const inside = startOf(editor.state.doc, index) + 1
      return { inside, pos: inside + 1 + Math.min(Math.floor((left - 64) / 10), text.length) }
    })
    const { dom } = editor.view
    const at = (x: number, y: number, init: MouseEventInit = {}) =>
      fireEvent.mouseDown(dom, { button: 0, buttons: 1, clientX: x, clientY: y, ...init })
    /** The block and the letter of the selection's anchor and head. */
    const ends = () =>
      [editor.state.selection.$anchor, editor.state.selection.$head].map((end) => [
        lines[end.index(0)],
        end.parentOffset,
      ])
    return { ...mounted, at, ends, posAt }
  }

  it('between two blocks puts the caret on the nearer one’s line, under the pointer; past its ends, at its ends', () => {
    const { editor, at, ends, posAt } = layOut()
    act(() => editor.view.dom.blur())
    expect(at(76, 36)).toBe(false)
    expect(ends()).toEqual([
      [A, 1],
      [A, 1],
    ])
    at(76, 46)
    expect(ends()[1]).toEqual([B, 1])
    at(10, 46)
    expect(ends()[1]).toEqual([B, 0])
    at(76, 41)
    expect(ends()[1]).toEqual([A, 1])
    at(2000, 400)
    expect(ends()[1]?.[0]).toBe(C)
    expect(posAt).toHaveBeenLastCalledWith({ left: 639, top: 131 })
    expect(editor.view.hasFocus()).toBe(true)
  })

  it('moves nothing where the editor finds no place, and keeps what a drag had', () => {
    const { editor, at, ends, posAt } = layOut()
    at(76, 36)
    fireEvent.mouseUp(window)
    posAt.mockReturnValueOnce(null)
    at(76, 120)
    expect(ends()[1]).toEqual([A, 1])
    posAt.mockReturnValueOnce({ inside: -1, pos: startOf(editor.state.doc, 1) + 2 })
    at(76, 60)
    fireEvent.mouseUp(window)
    expect(ends()[1]).toEqual([B, 0])
    at(76, 36)
    posAt.mockReturnValueOnce(null)
    fireEvent.mouseMove(window, { clientX: 76, clientY: 110, buttons: 1 })
    expect(ends()).toEqual([
      [A, 1],
      [A, 1],
    ])
  })

  it('beside a divider selects it, and under one that ends the page writes on', () => {
    const { editor, at } = layOut([
      [A, 0, 'a'],
      [B, 0, '---'],
      [C, 0, '---'],
    ])
    const selected = () => {
      const { selection } = editor.state
      return 'node' in selection ? selection.$from.index(0) : null
    }
    at(76, 90)
    expect(selected()).toBe(1)
    at(76, 95)
    expect(selected()).toBe(2)
    at(76, 132)
    expect(editor.state.doc.childCount).toBe(3)
    act(() => editor.view.dom.blur())
    at(76, 133)
    expect(editor.state.doc.childCount).toBe(4)
    expect(editor.state.selection.$from.index(0)).toBe(3)
    expect(editor.view.hasFocus()).toBe(true)
  })

  it('beside a block whose text is not drawn, a query say, puts the caret at the start of it', () => {
    const { container, at, ends, posAt } = layOut()
    const content = blockEl(container, B).querySelector('.page-block-content') as Element
    vi.spyOn(content, 'getBoundingClientRect').mockReturnValue(new DOMRect(64, 60, 576, 0))
    at(300, 60)
    expect(ends()[1]).toEqual([B, 0])
    expect(posAt).not.toHaveBeenCalled()
  })

  it('passes over the blocks a collapsed one hides', () => {
    const { container, at, ends } = layOut()
    act(() => {
      fireEvent.click(chevron(container, A) as HTMLElement)
    })
    at(76, 60)
    expect(ends()[1]?.[0]).toBe(A)
  })

  it('with Shift held extends the selection, and another button moves nothing', () => {
    const { editor, at, ends } = layOut()
    act(() => caret(editor, 0, 0))
    at(76, 46, { shiftKey: true })
    expect(ends()).toEqual([
      [A, 0],
      [B, 1],
    ])
    at(76, 120, { button: 2 })
    expect(ends()[1]).toEqual([B, 1])
  })

  it('drags a selection from there until it is let go, the button’s release unseen included', () => {
    const { at, ends } = layOut()
    const move = (y: number, buttons = 1) =>
      fireEvent.mouseMove(window, { clientX: 76, clientY: y, buttons })
    const selected = [
      [A, 0],
      [B, 1],
    ]
    at(64, 36)
    move(55)
    expect(ends()).toEqual(selected)
    fireEvent.mouseUp(window)
    move(110)
    expect(ends()).toEqual(selected)

    at(64, 36)
    move(55)
    move(110, 0)
    move(110)
    expect(ends()).toEqual(selected)
  })

  it('stops dragging once a change moves the text the press was on', () => {
    const { editor, at, ends } = layOut()
    at(64, 36)
    act(() => {
      editor.view.dispatch(editor.state.tr.insertText('x', 2))
    })
    const before = ends()
    fireEvent.mouseMove(window, { clientX: 76, clientY: 110, buttons: 1 })
    expect(ends()).toEqual(before)
  })
})

describe('the grip’s first line', () => {
  it('takes the first line box of the block under the pointer, a heading’s differing', async () => {
    const { container } = mount(TREE)
    blockEl(container, A).style.setProperty('--block-first-line', '2.25rem')
    blockEl(container, C).style.setProperty('--block-first-line', '1.5rem')

    await point(textOf(container, A))
    expect(frame(container).style.getPropertyValue('--block-first-line')).toBe('2.25rem')

    await point(textOf(container, C))
    expect(frame(container).style.getPropertyValue('--block-first-line')).toBe('1.5rem')
  })
})
