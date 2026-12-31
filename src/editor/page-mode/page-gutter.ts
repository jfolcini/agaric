/**
 * Page mode's gutter: block mode's grip and chevron
 * (`BlockGutterControls`, `BlockCollapseControl`), where block mode's sit, left
 * of a task's checkbox or a plain line's text and on the first line, the
 * chevron in the cell beside it and the grip before that, or beside it with no
 * chevron, as plain DOM with block mode's classes, labels and glyphs. On a phone
 * a block's chevron ends its line instead, as block mode's does (`editor.css`).
 *
 * A block with blocks under it draws its chevron in its node view, outside its
 * editable text (`PageGutter`); the chevron collapses the block
 * (`page-collapse.ts`). The grip is one for the editor (`PageGrip`), outside
 * its editable root: a grip on every block, even an invisible one, slowed
 * each keystroke on a long page on WebKit (`scripts/measure-page-mode-webkit.mjs`).
 * It sits on the block under the pointer, and hides as the pointer leaves the
 * editor and the grip, or as the document or what is collapsed changes, which
 * can move the block. It drags its block (`page-drag.ts`), and a click on it
 * opens the block's menu (`PageBlockMenu`). It is no tab stop: with no pointer
 * it has no block, and the menu key and Shift+F10 open the menu at the
 * cursor's. A press on either keeps the editor's focus and caret, as block
 * mode's chevron does. Its tooltip is React's (`PageGripTip`). A press beside
 * them, left of the text, or between two blocks, is on the nearest line
 * (`pressBeside`).
 */

import { type EditorState, Selection, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import { GUTTER_BUTTON_LOOK } from '@/components/editor/BlockGutterControls'
import {
  COLLAPSE_TOGGLE_BASE,
  COLLAPSE_TOGGLE_HIDDEN_AT_REST,
} from '@/components/editor/BlockInlineControls'
import { chevronToggleVariants } from '@/components/ui/chevron-toggle'
import { type Fold, HIDDEN_CLASS, hiddenBlocks } from '@/editor/page-mode/page-collapse'
import { endsClosed, writeAtEnd } from '@/editor/page-mode/page-keys'
import { t } from '@/lib/i18n'
import { getShortcutKeys, toAriaKeyshortcuts } from '@/lib/keyboard-config'
import { cn } from '@/lib/utils'

/** The attribute the grip carries. */
const GRIP = 'data-page-grip'

/** The attribute of the block the grip is on, whose chevron stays shown (`index.css`). */
const GRIP_ON = 'data-page-grip-on'

/**
 * The event a click on a grip sends the editor's root, for the block menu (`PageBlockMenu`): this
 * one, or the touch toolbar's block-menu button (`page-toolbar.tsx`).
 */
export const GRIP_MENU = 'page-grip-menu'

export interface GripMenuDetail {
  blockId: string
  grip: HTMLElement
}

interface Glyph {
  name: string
  shapes: ReadonlyArray<readonly [string, Readonly<Record<string, string>>]>
}

// Lucide's `GripVertical`, `ChevronRight` and `Play`, which block mode's grip
// and chevron (`ChevronToggle`) draw as React components; a test holds these
// to what those draw (`page-gutter.test.tsx`).
const GRIP_GLYPH: Glyph = {
  name: 'grip-vertical',
  shapes: [
    ['circle', { cx: '9', cy: '12', r: '1' }],
    ['circle', { cx: '9', cy: '5', r: '1' }],
    ['circle', { cx: '9', cy: '19', r: '1' }],
    ['circle', { cx: '15', cy: '12', r: '1' }],
    ['circle', { cx: '15', cy: '5', r: '1' }],
    ['circle', { cx: '15', cy: '19', r: '1' }],
  ],
}
const CHEVRON_GLYPH: Glyph = { name: 'chevron-right', shapes: [['path', { d: 'm9 18 6-6-6-6' }]] }
const CARET_GLYPH: Glyph = {
  name: 'play',
  shapes: [
    [
      'path',
      {
        d: 'M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z',
      },
    ],
  ],
}

const SVG = 'http://www.w3.org/2000/svg'

/** `glyph` as lucide draws it: a 24-unit, 2-unit stroke icon in the text's colour. */
function icon(
  glyph: Glyph,
  className: string,
  data: Readonly<Record<string, string>> = {},
): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  for (const [name, value] of Object.entries({
    width: '24',
    height: '24',
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '2',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    class: `lucide lucide-${glyph.name} ${className}`,
    'aria-hidden': 'true',
    ...data,
  })) {
    svg.setAttribute(name, value)
  }
  for (const [tag, attributes] of glyph.shapes) {
    const shape = document.createElementNS(SVG, tag)
    for (const [name, value] of Object.entries(attributes)) shape.setAttribute(name, value)
    svg.append(shape)
  }
  return svg
}

/** A block's chevron, the first thing in its node view: none for a block with no blocks under it. */
export class PageGutter {
  /** The chevron's frame; none while the block has no blocks under it. */
  element: HTMLElement | null = null
  /** The fold the chevron draws, while there is one. */
  private shown: Fold | null = null
  private readonly block: HTMLElement
  private readonly onFold: () => void

  /** `onFold` collapses or expands `block`. */
  constructor(block: HTMLElement, onFold: () => void) {
    this.block = block
    this.onFold = onFold
  }

  /**
   * Draw the chevron for `fold`. Folding redraws the same button, so a
   * keyboard user's focus stays on it.
   */
  show(fold: Fold | null): void {
    const { element } = this
    if (element === null) {
      if (fold !== null) this.element = this.frame(fold)
      this.shown = fold
      return
    }
    // An existing chevron is redrawn only when its block folds or unfolds.
    if (fold === this.shown) return
    this.shown = fold
    if (fold === null) {
      element.remove()
      this.element = null
      return
    }
    drawChevron(element.firstElementChild as HTMLButtonElement, fold === 'collapsed', true)
  }

  private frame(fold: Fold): HTMLElement {
    const element = document.createElement('div')
    element.className = 'page-block-gutter'
    element.contentEditable = 'false'
    // Keeps the editor focused, its caret where it was, and no text selection starting.
    element.addEventListener('mousedown', (event) => event.preventDefault())
    const chevron = document.createElement('button')
    chevron.type = 'button'
    chevron.setAttribute('data-testid', 'collapse-toggle')
    chevron.setAttribute('aria-keyshortcuts', toAriaKeyshortcuts(getShortcutKeys('collapseExpand')))
    chevron.addEventListener('click', () => this.onFold())
    drawChevron(chevron, fold === 'collapsed', false)
    element.append(chevron)
    this.block.prepend(element)
    return element
  }
}

/** Fired on the grip's button as it hides, for its tooltip (`PageGripTip`). */
export const GRIP_HIDDEN = 'griphidden'

/** The editor's one grip, placed on the block under the pointer. */
export class PageGrip {
  /** Its frame, a sibling of the editor's root, on which a press starts a drag. */
  readonly element = document.createElement('div')
  readonly button = document.createElement('button')
  private readonly view: EditorView
  private block: HTMLElement | null = null
  private pointedAt: EventTarget | null = null
  /** The frame `follow` waits for; 0 for none, which no frame is. */
  private frame = 0
  private held = false
  /** Ends every listener on the editor's root. */
  private readonly listening = new AbortController()

  constructor(view: EditorView) {
    this.view = view
    const { element, button } = this
    element.className = 'page-grip'
    // Outside the editor: a press keeps its focus and caret, and no text selection starts.
    element.addEventListener('mousedown', (event) => event.preventDefault())
    element.addEventListener('pointerleave', this.leave)
    button.type = 'button'
    button.tabIndex = -1
    button.className = cn(
      GUTTER_BUTTON_LOOK,
      'drag-handle relative cursor-grab hover:text-foreground',
    )
    button.setAttribute('aria-label', t('block.reorder'))
    button.setAttribute('aria-haspopup', 'menu')
    button.setAttribute('data-testid', 'drag-handle')
    button.toggleAttribute(GRIP, true)
    button.append(icon(GRIP_GLYPH, 'size-[1em]'))
    button.addEventListener('click', this.click)
    element.append(button)
    const { signal } = this.listening
    view.dom.addEventListener('pointermove', this.move, { signal })
    view.dom.addEventListener('pointerleave', this.leave, { signal })
    // Ahead of ProseMirror's own, which a press already handled leaves alone.
    view.dom.addEventListener('mousedown', this.pressBeside, { capture: true, signal })
  }

  /** The block it is on; none while it is hidden. */
  get blockId(): string | null {
    return this.block?.getAttribute('data-page-block-id') ?? null
  }

  /** While a drag lasts it hides and stays put; after, it shows again once the pointer moves. */
  hold(held: boolean): void {
    this.held = held
    if (held) this.hide()
  }

  /** The block may have moved: hide until the pointer moves, rather than measure on every key. */
  update(view: EditorView, previous: EditorState): void {
    if (view.state.doc !== previous.doc || hiddenBlocks(view.state) !== hiddenBlocks(previous)) {
      this.hide()
    }
  }

  destroy(): void {
    this.hide()
    this.listening.abort()
    this.element.remove()
  }

  /** Read where the pointer is once a frame, however often it moves. */
  private readonly move = (event: PointerEvent): void => {
    this.pointedAt = event.target
    this.frame ||= requestAnimationFrame(this.follow)
  }

  private readonly follow = (): void => {
    this.frame = 0
    if (this.held) return
    const { pointedAt } = this
    const block =
      pointedAt instanceof Element ? pointedAt.closest<HTMLElement>('[data-page-block-id]') : null
    if (block === null) this.hide()
    else this.place(block)
  }

  /** The pointer left the editor or the grip, for anything but the other. */
  private readonly leave = (event: PointerEvent): void => {
    const to = event.relatedTarget
    if (to instanceof Node && (this.view.dom.contains(to) || this.element.contains(to))) return
    this.hide()
  }

  /**
   * A press on no text: in a block's lane beside the grip, or between two blocks, where the
   * browser puts the caret at a block's start or nowhere. It goes to the nearest line, as far
   * along it as the pointer, and a drag selects from there. Under a page that ends in a table or
   * the like (`endsClosed`), it writes on.
   */
  private readonly pressBeside = (event: MouseEvent): void => {
    const { view } = this
    if (!isBesideText(view, event)) return
    event.preventDefault()
    const pressed = event.button === 0 ? this.nearestLine(event) : null
    if (pressed === null) return
    if (pressed.under && endsClosed(view.state)) {
      writeAtEnd(view.state, view.dispatch)
      view.focus()
      return
    }
    const { doc, selection } = view.state
    const from = event.shiftKey ? selection.anchor : pressed.pos
    const select = (to: number): void => {
      const { tr } = view.state
      // A change from elsewhere moved the text the press was on.
      if (tr.doc !== doc) return
      const $from = doc.resolve(from)
      view.dispatch(
        tr.setSelection(
          to === from ? Selection.near($from) : TextSelection.between($from, doc.resolve(to)),
        ),
      )
    }
    select(pressed.pos)
    view.focus()
    // The browser extends no selection from a press handled here.
    const drag = new AbortController()
    const { signal } = drag
    window.addEventListener(
      'mousemove',
      (move) => {
        if (move.buttons === 0) drag.abort()
        else select(this.nearestLine(move)?.pos ?? from)
      },
      { signal },
    )
    window.addEventListener('mouseup', () => drag.abort(), { signal })
  }

  /** The place in the page nearest the pointer, on the line it is level with or next to; `under` it all, or not. */
  private nearestLine({ clientX, clientY }: MouseEvent): { pos: number; under: boolean } | null {
    const { view } = this
    let nearest: Element | null = null
    let distance = Number.POSITIVE_INFINITY
    let under = true
    for (const block of view.dom.children) {
      if (!block.hasAttribute('data-page-block') || block.classList.contains(HIDDEN_CLASS)) continue
      const { top, bottom } = block.getBoundingClientRect()
      under &&= clientY > bottom
      const away = Math.max(top - clientY, clientY - bottom, 0)
      if (away < distance) {
        nearest = block
        distance = away
      }
    }
    const content = nearest?.querySelector(':scope > .page-block-content')
    if (content == null) return null
    const { left, right, top, bottom } = content.getBoundingClientRect()
    // A query's or an embed's text, not drawn while the caret is out of it.
    if (top === bottom) return { pos: view.posAtDOM(content, 0), under }
    const within = (at: number, from: number, to: number): number =>
      Math.min(Math.max(at, from + 1), to - 1)
    const at = view.posAtCoords({
      left: within(clientX, left, right),
      top: within(clientY, top, bottom),
    })
    if (at === null) return null
    const onNode = at.inside >= 0 && view.state.doc.nodeAt(at.inside)?.isAtom === true
    return { pos: onNode ? at.inside : at.pos, under }
  }

  /**
   * Put it at `block`'s top left corner, in the frame the editor's root sits in
   * (`PageModeEditor` positions it), so it scrolls with the block; its classes
   * move it left of there, into the block's gutter (`index.css`). Measured on
   * every move, on its block too: a window resize moves the block with no
   * change to the document.
   */
  private place(block: HTMLElement): void {
    const { element, view } = this
    if (block !== this.block) {
      if (element.parentElement !== view.dom.parentElement) view.dom.after(element)
      this.block?.removeAttribute(GRIP_ON)
      this.block = block
      block.toggleAttribute(GRIP_ON, true)
      // Outside the block, it takes the block's first line box: a heading's differs.
      element.style.setProperty(
        '--block-first-line',
        getComputedStyle(block).getPropertyValue('--block-first-line'),
      )
      element.hidden = false
    }
    element.toggleAttribute(
      'data-beside-chevron',
      block.querySelector(':scope > .page-block-gutter') !== null,
    )
    // The editor is mounted: the pointer is on it.
    const at = block.getBoundingClientRect()
    const origin = (view.dom.parentElement as HTMLElement).getBoundingClientRect()
    element.style.top = `${at.top - origin.top}px`
    element.style.left = `${at.left - origin.left}px`
  }

  private hide(): void {
    cancelAnimationFrame(this.frame)
    this.frame = 0
    this.block?.removeAttribute(GRIP_ON)
    this.block = null
    if (this.element.hidden) return
    this.element.hidden = true
    this.button.dispatchEvent(new Event(GRIP_HIDDEN))
  }

  private readonly click = (): void => {
    const blockId = this.blockId
    if (blockId === null) return
    this.view.dom.dispatchEvent(
      new CustomEvent<GripMenuDetail>(GRIP_MENU, { detail: { blockId, grip: this.button } }),
    )
  }
}

/** Whether the pointer is in a block's lane beside the grip, or between two blocks: `pressBeside` answers there. */
export function isBesideText(view: EditorView, { target, clientX }: MouseEvent): boolean {
  if (target === view.dom) return true
  return (
    target instanceof Element &&
    target.hasAttribute('data-page-block') &&
    clientX < target.getBoundingClientRect().left
  )
}

/** `turned`: the block has just folded or unfolded, so the glyph turns into place (`index.css`). */
function drawChevron(chevron: HTMLButtonElement, collapsed: boolean, turned: boolean): void {
  chevron.className = cn(
    COLLAPSE_TOGGLE_BASE,
    collapsed ? 'text-foreground' : COLLAPSE_TOGGLE_HIDDEN_AT_REST,
  )
  chevron.setAttribute('data-collapsed', String(collapsed))
  chevron.setAttribute(
    'aria-label',
    collapsed ? t('block.expandChildren') : t('block.collapseChildren'),
  )
  chevron.setAttribute('aria-expanded', String(!collapsed))
  const size = chevronToggleVariants({ size: 'md' })
  const slot = { 'data-slot': 'chevron-toggle', ...(turned ? { 'data-turned': 'true' } : {}) }
  chevron.replaceChildren(
    collapsed
      ? icon(CARET_GLYPH, cn(size, 'fill-current scale-[0.8]'), { ...slot, 'data-solid': 'true' })
      : icon(CHEVRON_GLYPH, cn(size, 'rotate-90'), slot),
  )
}
