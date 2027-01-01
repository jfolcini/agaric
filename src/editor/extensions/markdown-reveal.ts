/**
 * MarkdownReveal — with the "Show Markdown syntax around the cursor"
 * preference on, the caret shows the Markdown syntax it is in or touches:
 * the markers of bold, italic, code, strikethrough, highlight and external
 * links at a run's edges, and a heading's `#` run at the start of its line,
 * drawn as widget decorations (`revealed-markers.ts` says which). A range
 * selection, by a drag or Shift, shows none, so the text it covers holds
 * still. The marker text comes from the serializer, so it is what the block
 * stores (italic is always `*`).
 * Widgets live outside the document: they never reach the stored Markdown, the
 * clipboard or the undo history.
 *
 * A marker is one unit, not text:
 * - Deleting it (Backspace after it, Delete before it) removes its mark from
 *   the whole range, or lowers its heading one level, from 1 to a paragraph,
 *   in one undo step.
 * - Crossing it (ArrowLeft / ArrowRight, or a click on its far side) moves the
 *   caret to the marker's other side without moving in the text. Both sides
 *   are the same document position, told apart by the marks typing there
 *   carries (stored marks): left of a closing marker typing stays in the
 *   mark, right of it typing leaves it. Left of a heading's `#` run the
 *   selection is an `OutsideHeadingMarker`, where typing `#` raises the level.
 *   Typing markers still goes through the marks' own input rules
 *   (`flanking-marks.ts`).
 *
 * A page, tag or block-ref chip beside the caret (or selected) shows its
 * syntax (`[[` `]]`, `#`, `((` `))`) the same way, but only to read: the chip
 * stays an atom whose id is not text, so Backspace and Delete take it whole as
 * before and the syntax is no part of the selection. An unresolved chip's
 * label already reads in its syntax (`[[01ABCDEF...]]`), so it gets none.
 * So do the block constructs, on the caret's line: a quote's `> ` run (a
 * callout's `> [!TYPE] ` on its first line) and the `$` of inline math selected
 * or beside the caret, whose LaTeX its node view edits; a code block's fences
 * and selected display math's `$$` are drawn by the block's own element, above
 * and below it, so they are no text the browser can read or put the caret in.
 *
 * A link's URL is edited through the link popover (Ctrl+K, or the selection
 * bubble's link button), not in its `](url)`.
 *
 * Nothing is drawn while focus is outside the editor and its overlays
 * (`data-editor-portal`, such as the link popover's URL field).
 *
 * While an IME composes, the markers stay put, mapped through the edits:
 * adding or removing DOM beside a live composition breaks it on Android. So
 * they do while the primary mouse button is down on the editor: markers drawn
 * under the pointer mid-drag move the text the drag started in, and the
 * selection ends up elsewhere or empty. They are drawn once the press ends.
 * A double click whose first click drew markers selects the word that click
 * was on: by the second press the markers have moved it from under the pointer. So does one whose
 * first click opened the block.
 */

import { Extension, isAndroid } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { DOMSerializer, Mark, type Node as PMNode, type ResolvedPos } from '@tiptap/pm/model'
import {
  type EditorState,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Transaction,
} from '@tiptap/pm/state'
import type { Mappable } from '@tiptap/pm/transform'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'

import { pressedLine } from '@/editor/caret-props'
import { EDITOR_PORTAL_SELECTOR } from '@/editor/editor-portal'
import { isHiddenAt } from '@/editor/page-mode/page-collapse'
import {
  type HeadingMarker,
  isOutsideHeadingMarker,
  markerBesideCaret,
  marksTypedAt,
  OUTSIDE_HEADING_MARKER,
  revealedBlockSyntax,
  revealedChipMarkers,
  revealedConstructMarkers,
  revealedMarkers,
  revealedRunsAt,
} from '@/editor/revealed-markers'
import { isRtlAt } from '@/editor/text-direction'
import { isMarkdownRevealEnabled } from '@/lib/editor-preferences'

const markdownRevealPluginKey = new PluginKey<DecorationSet>('markdownReveal')

const DEEPEST_HEADING = 6

/** The caret left of a heading's `#` run. Mapped through any edit it becomes a plain caret, right of the run. */
class OutsideHeadingMarker extends TextSelection {
  readonly [OUTSIDE_HEADING_MARKER] = true

  // Undo puts the caret back on the side of the run it was on.
  override getBookmark(): OutsideHeadingMarkerBookmark {
    return new OutsideHeadingMarkerBookmark(this.anchor)
  }
}

/** A caret's bookmark, as a text selection's is, that resolves left of the `#` run while one starts there. */
class OutsideHeadingMarkerBookmark {
  readonly anchor: number
  readonly head: number

  constructor(pos: number) {
    this.anchor = pos
    this.head = pos
  }

  map(mapping: Mappable): OutsideHeadingMarkerBookmark {
    return new OutsideHeadingMarkerBookmark(mapping.map(this.anchor))
  }

  resolve(doc: PMNode): Selection {
    const $pos = doc.resolve(this.anchor)
    return $pos.parent.type.name === 'heading' && $pos.parentOffset === 0
      ? new OutsideHeadingMarker($pos)
      : TextSelection.between($pos, $pos)
  }
}

function markerDom(text: string, kind: string, closing = false): HTMLElement {
  const span = document.createElement('span')
  span.className = `md-reveal-${kind}`
  span.setAttribute('data-testid', `md-reveal-${kind}`)
  // Screen readers already announce the formatting from <strong>, <em>, <code>,
  // <s>, <a> and <h1>…<h6>; markers that come and go with the caret would read
  // characters the note does not contain.
  span.setAttribute('aria-hidden', 'true')
  // In-page find matches what the user reads in the note, not these markers.
  span.setAttribute('data-find-skip', '')
  // An Android keyboard reads what is before the caret through Chromium, which counts any text in
  // the page: behind `**` it put no space before a dictated word (#8322). There CSS draws the
  // marker. The comment is its content: beside an element with none Chromium loses the word being
  // composed, and the keyboard's next letter puts it in again. An opening marker stays text: with
  // nothing before the caret, a keyboard sends no Backspace to delete it by.
  if (closing && isAndroid()) {
    span.setAttribute('data-drawn-text', text)
    span.append(document.createComment(''))
  } else span.textContent = text
  // A callout's `[!NOTE]` reads left to right and does not decide the block's direction.
  if (kind === 'syntax-marker') span.dir = 'ltr'
  return span
}

/** The label a chip shows: its `renderHTML`'s text, which its node view mirrors. */
function chipLabel(chip: PMNode): string | null {
  return DOMSerializer.fromSchema(chip.type.schema).serializeNode(chip).textContent
}

type ChipStatus = (chip: PMNode) => 'active' | 'deleted' | undefined

/**
 * A broken chip shows its unresolved label, which already reads in its syntax.
 * A target not resolved yet shows that label too but is not broken: its title
 * lands without a transaction, so the syntax drawn around it stays right.
 */
function showsOwnSyntax(statusOf: ChipStatus) {
  return (chip: PMNode, unresolvedLabel: string) =>
    statusOf(chip) === 'deleted' && chipLabel(chip) === unresolvedLabel
}

function revealDecorations(state: EditorState, statusOf: ChipStatus): DecorationSet {
  const chips = revealedChipMarkers(state, showsOwnSyntax(statusOf)).map((m) =>
    // Its own class: `stopForClick` counts the drawn `.md-reveal-marker`s against `revealedMarkers`.
    Decoration.widget(m.pos, () => markerDom(m.text, 'chip-marker'), {
      side: m.side,
      key: `md-reveal-chip:${m.text}:${m.side}`,
    }),
  )
  const constructs = revealedConstructMarkers(state).map((m) =>
    Decoration.widget(m.pos, () => markerDom(m.text, 'syntax-marker'), {
      side: m.side,
      key: `md-reveal-syntax:${m.text}:${m.side}`,
    }),
  )
  // The node's element draws them (`.md-reveal-block-syntax` in editor.css): no text in the DOM.
  const blocks = revealedBlockSyntax(state).map((b) =>
    Decoration.node(b.from, b.to, {
      class: 'md-reveal-block-syntax',
      'data-reveal-open': b.open,
    }),
  )
  return DecorationSet.create(state.doc, [
    ...chips,
    ...constructs,
    ...blocks,
    ...revealedMarkers(state).map((m) =>
      Decoration.widget(m.pos, () => markerDom(m.text, 'marker', m.role === 'close'), {
        side: m.side,
        marks: m.marks,
        // PM redraws a widget only when its key changes, so the key carries
        // everything the DOM or its placement depends on.
        key: `md-reveal:${m.role}:${m.text}:${m.side}:${JSON.stringify(m.marks)}`,
      }),
    ),
  ])
}

/** Sets the heading's level, 0 making it a paragraph, keeping the caret's side of the `#` run and what typing carries. */
function setHeadingLevel(view: EditorView, marker: HeadingMarker, level: number): void {
  const { state } = view
  const headingPos = marker.pos - 1
  const tr =
    level === 0
      ? state.tr.setNodeMarkup(headingPos, state.schema.nodes['paragraph'])
      : state.tr.setNodeMarkup(headingPos, undefined, {
          ...state.doc.resolve(marker.pos).parent.attrs,
          level,
        })
  if (level > 0 && isOutsideHeadingMarker(state.selection)) {
    tr.setSelection(new OutsideHeadingMarker(tr.doc.resolve(marker.pos)))
  }
  // Its own undo step: ProseMirror would join it to an edit just before or after it.
  view.dispatch(closeHistory(tr.setStoredMarks(state.storedMarks)))
  view.dispatch(closeHistory(view.state.tr))
}

function deleteMarkerBeside(view: EditorView, side: 'before' | 'after'): boolean {
  const marker = markerBesideCaret(view.state, side)
  if (!marker) return false
  if (marker.kind === 'heading') {
    setHeadingLevel(view, marker, marker.level - 1)
    return true
  }
  const { from, to, mark } = marker.run
  view.dispatch(view.state.tr.removeMark(from, to, mark))
  return true
}

/**
 * Put the caret on the other side of the marker beside it: typing then
 * carries the marker's mark exactly when it did not before. A heading's `#`
 * run swaps the caret's selection.
 */
function crossMarkerBeside(view: EditorView, side: 'before' | 'after'): boolean {
  const { state } = view
  const marker = markerBesideCaret(state, side)
  if (!marker) return false
  if (marker.kind === 'heading') {
    const caret = isOutsideHeadingMarker(state.selection)
      ? TextSelection.create(state.doc, marker.pos)
      : new OutsideHeadingMarker(state.doc.resolve(marker.pos))
    // A new selection drops the stored marks: typing carries the same on both sides of the run.
    view.dispatch(state.tr.setSelection(caret).setStoredMarks(marksTypedAt(state, marker.pos)))
    return true
  }
  const { mark } = marker.run
  const typed = marksTypedAt(state, marker.pos)
  const next = mark.isInSet(typed) ? mark.removeFromSet(typed) : mark.addToSet(typed)
  // A mark the typed marks exclude cannot be added: let the arrow move on.
  if (Mark.sameSet(next, typed)) return false
  view.dispatch(state.tr.setStoredMarks(next))
  return true
}

/**
 * The arrow back through the text onto the edge of a run: land past the
 * markers there, on the side the caret came from. ProseMirror's default lands
 * inside a run's end and outside its start, which skips the marker's near
 * side. The arrow forward needs no help: the default is already the near side.
 */
function arriveFromAfter(view: EditorView): boolean {
  const { state } = view
  const { selection, doc } = state
  if (!selection.empty || !isMarkdownRevealEnabled()) return false
  // Only a child boundary one position back changes what typing carries; the native move lands there too.
  const $target = doc.resolve(selection.from - 1)
  const typed = $target.marks()
  let next = typed
  // Typing there leaves a run that ends there and carries one that starts there,
  // as it already carries a run going on through it.
  for (const run of revealedRunsAt(state, $target)) {
    next = run.to === $target.pos ? run.mark.removeFromSet(next) : run.mark.addToSet(next)
  }
  if (Mark.sameSet(next, typed)) return false
  view.dispatch(state.tr.setSelection(TextSelection.create(doc, $target.pos)).setStoredMarks(next))
  return true
}

/**
 * Put the caret at `$pos`, a textblock's edge, outside every revealed run
 * there: each one starts or ends at that edge.
 */
function landOutsideRuns($pos: ResolvedPos, view: EditorView): boolean {
  const { state } = view
  const typed = $pos.marks()
  let next = typed
  for (const run of revealedRunsAt(state, $pos)) next = run.mark.removeFromSet(next)
  if (Mark.sameSet(next, typed)) return false
  const caret = TextSelection.create(state.doc, $pos.pos)
  view.dispatch(state.tr.setSelection(caret).setStoredMarks(next).scrollIntoView())
  return true
}

/**
 * End on a textblock's last line: past every closing marker at its end, as
 * ArrowRight across each would put it, so typing there leaves the formatting.
 */
function endPastClosingMarkers(view: EditorView): boolean {
  const { selection } = view.state
  if (!selection.empty || !isMarkdownRevealEnabled() || !view.endOfTextblock('down')) return false
  return landOutsideRuns(view.state.doc.resolve(selection.$from.end()), view)
}

/**
 * An arrow out of a textblock into the next one (page mode's blocks): land on
 * the near side of the markers at the edge it enters, outside the formatting,
 * as a caret that walked there inside one block would be.
 */
function enterTextblockOutsideMarkers(
  view: EditorView,
  dir: 1 | -1,
  side: 'left' | 'right',
): boolean {
  const { selection, doc } = view.state
  if (!selection.empty || !isMarkdownRevealEnabled()) return false
  if (!view.endOfTextblock(side)) return false
  const { $head } = selection
  const into = Selection.findFrom(doc.resolve(dir === 1 ? $head.after() : $head.before()), dir)
  // A rule or a chip on the way is the next place: the editor selects it.
  if (!into?.empty) return false
  // The native arrow goes to the next block shown; landing in a hidden one would open it.
  if (isHiddenAt(view.state, into.head)) return false
  return landOutsideRuns(into.$head, view)
}

/**
 * ProseMirror steps over a chip or past a widget itself, the way it reads from
 * the editor's root on Chromium. Page mode's root runs left to right, so in an
 * Arabic or Hebrew block there it would step back, or stay put: step one place
 * through the text in `dir` here instead, as it would.
 */
function stepInRtlText(view: EditorView, dir: 1 | -1): boolean {
  const { selection, doc } = view.state
  if (!selection.empty || getComputedStyle(view.dom).direction === 'rtl') return false
  const { $head } = selection
  const node = dir === 1 ? $head.nodeAfter : $head.nodeBefore
  // The block's edge: nothing is left to step over.
  if (node === null) return false
  let size = node.nodeSize
  if (node.isText) {
    // Through text the editor steps itself, but not past a widget drawn at the caret.
    if (drawnIn(view.state).find($head.pos, $head.pos).length === 0) return false
    size = graphemeAt(node.textContent, dir)
  }
  const caret = TextSelection.create(doc, $head.pos + dir * size)
  view.dispatch(view.state.tr.setSelection(caret).scrollIntoView())
  return true
}

/**
 * The code units of the character of `text` a step in `dir` crosses: an
 * emoji, or a letter with its marks, is crossed whole, never split.
 */
function graphemeAt(text: string, dir: 1 | -1): number {
  const sizes = [...new Intl.Segmenter().segment(text)].map(({ segment }) => segment.length)
  return (dir === 1 ? sizes[0] : sizes.at(-1)) ?? 1
}

/** Where a click at a position with markers puts the caret. */
interface ClickedStop {
  pos: number
  marks: readonly Mark[]
  outsideHeading: boolean
}

/**
 * The caret a mousedown at a position with markers asks for: each marker
 * left of the click point ends up before the caret.
 */
function stopForClick(view: EditorView, event: MouseEvent): ClickedStop | null {
  // Ctrl/Cmd+Click opens a link (`external-link.ts`).
  if (event.ctrlKey || event.metaKey) return null
  const hit = view.posAtCoords({ left: event.clientX, top: event.clientY })
  if (!hit) return null
  const markers = revealedMarkers(view.state)
    .filter((m) => m.pos === hit.pos)
    .toSorted((a, b) => a.side - b.side)
  if (markers.length === 0) return null
  const drawn = [...view.dom.querySelectorAll('.md-reveal-marker')].filter(
    (el) => view.posAtDOM(el, 0) === hit.pos,
  )
  // The drawn markers no longer match the state: a composition froze them, or
  // the editor is not focused and draws none.
  if (drawn.length !== markers.length) return null
  const rtl = isRtlAt(view, hit.pos)
  // Before the click in the text: left of it, or right of it in right-to-left text.
  const beforeClick = drawn.map((el) => {
    const box = el.getBoundingClientRect()
    const centre = (box.left + box.right) / 2
    return rtl ? centre >= event.clientX : centre <= event.clientX
  })
  let marks = view.state.doc.resolve(hit.pos).marks()
  let outsideHeading = false
  markers.forEach((m, i) => {
    if (m.kind === 'heading') {
      outsideHeading = !beforeClick[i]
      return
    }
    // Before the caret: an opening marker whose mark typing carries, a closing one whose mark it does not.
    const carries = m.role === 'open' ? beforeClick[i] : !beforeClick[i]
    marks = carries ? m.run.mark.addToSet(marks) : m.run.mark.removeFromSet(marks)
  })
  return { pos: hit.pos, marks, outsideHeading }
}

/** The decorations the plugin draws for `state`. */
function drawnIn(state: EditorState): DecorationSet {
  return markdownRevealPluginKey.getState(state) ?? DecorationSet.empty
}

/** What is drawn, and where. */
function drawnAt(state: EditorState): string {
  return drawnIn(state)
    .find()
    .map((d) => `${d.from}:${d.to}:${d.spec.key}`)
    .join()
}

/** The word holding the character at `pos`, as the platform breaks words; none on a space, punctuation or a chip. */
export function wordAt(doc: PMNode, pos: number): TextSelection | null {
  const $pos = doc.resolve(pos)
  const block = $pos.parent
  if (!block.inlineContent) return null
  // One character per chip, so an offset in the text is an offset in the block.
  const text = block.textBetween(0, block.content.size, undefined, '\uFFFC')
  const word = new Intl.Segmenter(undefined, { granularity: 'word' })
    .segment(text)
    .containing($pos.parentOffset)
  if (!word?.isWordLike) return null
  const from = $pos.start() + word.index
  return TextSelection.create(doc, from, from + word.segment.length)
}

/** A press that may be the first of a double click: the character it was on, in which document, and what was drawn then. */
interface FirstPress {
  char: number
  doc: PMNode
  drawn: string
}

/** The press at the pointer, none off the editor's text. */
function pressAt(view: EditorView, event: MouseEvent): FirstPress | null {
  const { doc } = view.state
  const top = pressedLine(view, event)
  let left = event.clientX
  let hit = view.posAtCoords({ left, top })
  if (hit && !doc.resolve(hit.pos).parent.inlineContent) {
    // In the padding beside the text, where the browser takes the line's first word: read the text's edge.
    left = Math.max(left, view.coordsAtPos(Selection.near(doc.resolve(hit.pos)).from).left)
    hit = view.posAtCoords({ left, top })
  }
  if (!hit) return null
  const char = view.coordsAtPos(hit.pos).left > left ? hit.pos - 1 : hit.pos
  return { char, doc, drawn: drawnAt(view.state) }
}

/**
 * Chromium, asked by an Android keyboard to delete the character before the caret, puts the caret
 * back by counting, as if it had deleted one: after the handlers, so this waits for it.
 */
function keepCaret(view: EditorView): void {
  const { doc, selection } = view.state
  setTimeout(() => {
    if (view.isDestroyed || view.state.doc !== doc) return
    if (!view.state.selection.eq(selection)) view.dispatch(view.state.tr.setSelection(selection))
    // The page's caret too, where the editor has not read the move yet.
    view.focus()
  })
}

/**
 * Behind a marker an Android keyboard takes up the word it reads before the caret, and
 * writes it anew. Its Backspace makes it a letter shorter: that letter goes back, and the marker
 * goes. A suggestion that only drops the last letter reads the same. Any other puts letters in the
 * word's place, which keep its marks; only what follows the word has those typing there carries.
 */
function rewriteFormattedWord(old: EditorState, state: EditorState): Transaction | null {
  const marker = markerBesideCaret(old, 'before')
  if (marker?.kind !== 'mark') return null
  const { pos } = marker
  const word = old.doc.resolve(pos).nodeBefore
  const letter = pos - graphemeAt(old.doc.textBetween(marker.run.from, pos), -1)
  if (state.doc.eq(old.tr.delete(letter, pos).doc)) {
    const { from, to, mark } = marker.run
    return state.tr.replace(letter, letter, old.doc.slice(letter, pos)).removeMark(from, to, mark)
  }
  const start = old.doc.content.findDiffStart(state.doc.content)
  const end = old.doc.content.findDiffEnd(state.doc.content)
  if (!word || start === null || !end || start >= pos) return null
  const tr = state.tr
  // A keyboard may put a space in with its suggestion.
  const written = state.doc.textBetween(start, Math.max(start, end.b)).trimEnd()
  for (const mark of word.marks) tr.addMark(start, start + written.length, mark)
  return tr.setStoredMarks(old.storedMarks)
}

/** The side of the caret a delete key deletes. */
const DELETE_KEY_SIDE: Partial<Record<string, 'before' | 'after'>> = {
  Backspace: 'before',
  Delete: 'after',
}

/** The side of the caret a delete input deletes. */
const DELETE_INPUT_SIDE: Partial<Record<string, 'before' | 'after'>> = {
  deleteContentBackward: 'before',
  deleteContentForward: 'after',
}

/**
 * What ends a press on the editor, as `useEditorBlur` ends one. A release, or
 * no release at all: a native drag of the text (`dragstart`, not `dragend`,
 * which is fired at the dragged node and may never reach the root once the
 * drop has moved the text away) and a context menu that swallows it.
 */
const PRESS_ENDS = ['mouseup', 'dragstart', 'contextmenu'] as const

function createMarkdownRevealPlugin(statusOf: ChipStatus): Plugin<DecorationSet> {
  // Set by `view()`, which TipTap runs as it adds the plugin to the state, before any
  // transaction reaches `apply` or any listener runs.
  let pluginView: EditorView
  let editing: boolean
  let clicked: ClickedStop | null = null
  let firstPress: FirstPress | null = null
  let primaryButtonDown = false
  const redraw = (): void => {
    if (!pluginView.isDestroyed && !pluginView.composing) pluginView.dispatch(pluginView.state.tr)
  }
  const setEditing = (next: boolean, afterUpdate = false): void => {
    if (next === editing) return
    editing = next
    if (afterUpdate) queueMicrotask(redraw)
    else redraw()
  }
  const releaseButton = (): void => {
    if (!primaryButtonDown) return
    primaryButtonDown = false
    // After ProseMirror's own mouseup has placed the caret.
    setTimeout(redraw)
  }
  // Focus in an overlay (`data-editor-portal`, the link popover's URL field) leaves the edit as it was.
  const onFocusIn = ({ target }: Event): void => {
    if (!(target instanceof Element) || target.closest(EDITOR_PORTAL_SELECTOR)) return
    setEditing(pluginView.dom.contains(target))
  }
  // Focus left for nowhere: the body (Escape, a click on the page's background) or another window.
  const onFocusOut = (event: FocusEvent): void => {
    if (event.relatedTarget !== null) return
    primaryButtonDown = false
    // Removing a focused node view's DOM (the image's resize handle, as its width changes) fires
    // this inside ProseMirror's own view update, which a dispatch from here corrupts.
    setEditing(false, true)
  }
  return new Plugin<DecorationSet>({
    key: markdownRevealPluginKey,
    state: {
      init: () => DecorationSet.empty,
      apply: (tr, previous, _old, state) => {
        if (pluginView.composing || primaryButtonDown) return previous.map(tr.mapping, tr.doc)
        return editing ? revealDecorations(state, statusOf) : DecorationSet.empty
      },
    },
    view(view) {
      pluginView = view
      editing = view.hasFocus()
      const { root } = view
      root.addEventListener('focusin', onFocusIn)
      root.addEventListener('focusout', onFocusOut as EventListener)
      for (const type of PRESS_ENDS) root.addEventListener(type, releaseButton)
      return {
        destroy() {
          root.removeEventListener('focusin', onFocusIn)
          root.removeEventListener('focusout', onFocusOut as EventListener)
          for (const type of PRESS_ENDS) root.removeEventListener(type, releaseButton)
        },
      }
    },
    appendTransaction(trs, old, state) {
      const composed = isAndroid() && trs.some((tr) => tr.docChanged && tr.getMeta('composition'))
      return composed ? rewriteFormattedWord(old, state) : null
    },
    props: {
      decorations: drawnIn,
      handleKeyDown(view, event) {
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false
        const deletes = DELETE_KEY_SIDE[event.key]
        if (deletes) return deleteMarkerBeside(view, deletes)
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          const side = event.key === 'ArrowLeft' ? 'left' : 'right'
          const rtl = isRtlAt(view, view.state.selection.head)
          // Back through the text: ArrowLeft, or ArrowRight in right-to-left text.
          const back = (side === 'left') !== rtl
          const handled = back
            ? crossMarkerBeside(view, 'before') ||
              arriveFromAfter(view) ||
              enterTextblockOutsideMarkers(view, -1, side)
            : crossMarkerBeside(view, 'after') || enterTextblockOutsideMarkers(view, 1, side)
          return handled || (rtl && stepInRtlText(view, back ? -1 : 1))
        }
        if (event.key === 'End') return endPastClosingMarkers(view)
        return false
      },
      // `#` typed left of a heading's `#` run joins it.
      handleTextInput(view, _from, _to, text) {
        if (text !== '#') return false
        const marker = markerBesideCaret(view.state, 'after')
        if (marker?.kind !== 'heading') return false
        if (marker.level < DEEPEST_HEADING) setHeadingLevel(view, marker, marker.level + 1)
        return true
      },
      // ProseMirror counts an event these prevent as handled, and leaves it alone.
      handleDOMEvents: {
        // Android keyboards send Backspace as an input event, not a usable keydown.
        beforeinput(view, event) {
          const side = DELETE_INPUT_SIDE[event.inputType]
          if (!side || !deleteMarkerBeside(view, side)) return
          event.preventDefault()
          keepCaret(view)
        },
        // Judge the click against the markers the user saw, before the caret moves.
        mousedown(view, event) {
          clicked = stopForClick(view, event)
          if (event.button !== 0) return
          primaryButtonDown = true
          // ProseMirror missed the second press where that was handled below, so it takes the
          // third for no triple click, and the browser's own runs on into the next block.
          if (event.detail === 3) {
            const third = pressAt(view, event)
            if (third === null) return
            const { tr, doc } = view.state
            // On a marker at the line's start the press is before its text.
            const { $from } = Selection.near(doc.resolve(third.char))
            if (!$from.parent.isTextblock) return
            view.dispatch(tr.setSelection(TextSelection.create(doc, $from.start(), $from.end())))
            event.preventDefault()
            return
          }
          // Any other press may be a double click's first: its second comes right after it.
          if (event.detail !== 2) {
            firstPress = pressAt(view, event)
            return
          }
          const { doc } = view.state
          // The markers the first click drew moved the text, so the second press is on
          // something else (often a marker, where the browser selects nothing): select
          // the word the first press was on. Not after the roving editor took another
          // block's document, where that press's position means nothing.
          const moved = firstPress?.doc === doc && firstPress.drawn !== drawnAt(view.state)
          // The first press was on the block at rest, before this editor had its text, and put
          // the caret on the word; the markers drawn since have moved the text here too.
          const opened = firstPress?.doc !== doc && drawnAt(view.state) !== ''
          const { head } = view.state.selection
          const press = moved ? firstPress : pressAt(view, event)
          const word = opened
            ? (wordAt(doc, head) ?? wordAt(doc, head - 1))
            : press && wordAt(doc, press.char)
          if (!word) return
          // Null only in a frame that is not displayed, where nothing is pressed.
          const shown = getSelection() as globalThis.Selection
          const { anchorNode, anchorOffset } = shown
          view.dispatch(view.state.tr.setSelection(word))
          if (moved || opened || pressedLine(view, event) !== event.clientY) event.preventDefault()
          // The browser selects the word itself, and a drag extends it by words, but only from
          // a caret: give it back. The editor holds the word already because ProseMirror writes
          // the editor's selection over the page's 20 ms after focus, which on a busy page is
          // after this press and before the editor has read what the browser selected.
          else shown.collapse(anchorNode, anchorOffset)
        },
        compositionend(view) {
          // The composition's own transactions left the markers frozen; once
          // ProseMirror has finished it, draw them for where the caret is. Not
          // into a composition that started since: ProseMirror ends one when a
          // state with stored marks arrives, as it does past a marker.
          setTimeout(() => {
            if (!view.composing) view.dispatch(view.state.tr)
          })
          return false
        },
      },
      handleClick(view, pos) {
        if (clicked?.pos !== pos) return false
        const { marks, outsideHeading } = clicked
        clicked = null
        const { doc } = view.state
        const caret = outsideHeading
          ? new OutsideHeadingMarker(doc.resolve(pos))
          : TextSelection.create(doc, pos)
        view.dispatch(view.state.tr.setSelection(caret).setStoredMarks(marks))
        return true
      },
    },
  })
}

export const MarkdownReveal = Extension.create({
  name: 'markdownReveal',
  // Ahead of the link's own ArrowRight, which at the end of a block leaves the
  // link by typing a space (TipTap's `exitable`), and of every other mark's
  // and list's keys: a marker beside the caret owns them.
  priority: 1001,
  addProseMirrorPlugins() {
    const { extensionManager } = this.editor
    return [
      createMarkdownRevealPlugin((chip) => {
        const chipExtension = extensionManager.extensions.find((e) => e.name === chip.type.name)
        const status = chipExtension?.options?.resolveStatus as
          | ((id: string) => 'active' | 'deleted')
          | undefined
        return status?.(String(chip.attrs['id']))
      }),
    ]
  },
})
