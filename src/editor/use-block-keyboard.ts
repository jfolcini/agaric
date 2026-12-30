/**
 * useBlockKeyboard — keyboard boundary handling for the roving editor.
 *
 * ArrowUp on the first visual line → prev block, ArrowDown on the last → next
 * block, at the x the run of them started at. ArrowLeft / ArrowRight past the
 * edge they point at, by letter or by word → prev block from the start, next
 * block from the end; in a right-to-left paragraph ArrowRight leaves from the
 * start and ArrowLeft from the end. PageUp / PageDown → the block a page away.
 * Ctrl+Home / Ctrl+End at the block's start / end → the page's first / last.
 * Shift+ArrowUp/Down at the block's edge → block selection.
 * Backspace on empty → delete block + focus prev. Delete at the end → join the
 * next block. Enter → create new sibling. Tab → indent. Shift+Tab → dedent.
 */

import type { Editor } from '@tiptap/core'
import type { EditorState as ProseMirrorState } from '@tiptap/pm/state'
import { useCallback, useEffect, useMemo, useRef } from 'react'

import { focusViewToolbar } from '@/editor/editor-portal'
import { getSelectionProbe } from '@/editor/pm-selection-probe'
import { readDomSelection } from '@/editor/read-dom-selection'
import { linkAtCaret, markerBesideCaret } from '@/editor/revealed-markers'
import { enterOpensMath } from '@/editor/selected-math'
import { isTabIndentEnabled } from '@/lib/editor-preferences'
import { matchesShortcutBinding } from '@/lib/keyboard-config'
import { isTabKey } from '@/lib/keyboard-config/keys'
import { isMac } from '@/lib/platform'

/**
 * Check whether a suggestion popup (.suggestion-popup) is currently visible.
 * Used to suppress arrow-key block navigation when a popup menu is open,
 * so Up/Down scroll the menu instead of switching blocks.
 *
 * Exported because the unlocked embed's own capture-phase Escape handler
 * needs the SAME bail, and a second copy of the detached-node reasoning below
 * would be one to keep in sync.
 */
export function isSuggestionPopupVisible(): boolean {
  const popup = document.querySelector('.suggestion-popup') as HTMLElement | null
  if (!popup) return false
  // A `.suggestion-popup` element can survive in memory after being detached
  // from the document (e.g. a leaked TipTap renderer). `checkVisibility()`
  // returns `false` for detached nodes in modern browsers, but `offsetParent`
  // is `null` for both `display:none` and detached nodes — so the fallback
  // path can't tell them apart. Bail explicitly on detached nodes so a stale
  // popup never swallows arrow-key block navigation.
  if (!popup.isConnected) return false
  return typeof popup.checkVisibility === 'function'
    ? popup.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    : popup.offsetParent !== null
}

/**
 * Whether an open picker has something to choose, or may yet: it hides its popup
 * until its first results, but an Enter or Tab pressed before them is still its
 * pick. One that says "No results" takes neither, but for the slash menu a
 * command opened: both close it, or its trigger would be written with the block.
 */
export function pickerHasChoice(editor: Editor): boolean {
  return (
    editor.view.dom.getAttribute('aria-expanded') === 'true' ||
    (editor.storage.slashCommand?.isPickerOpen(editor) ?? false)
  )
}

/**
 * Whether `event` is the visible popup's: Enter picks an item, if there is one,
 * Escape closes it, and Backspace deletes a character of the query rather than
 * merging blocks.
 */
function isShownPopupsKey(event: KeyboardEvent, editor: Editor): boolean {
  return (
    (event.key === 'Enter' || event.key === 'Escape' || event.key === 'Backspace') &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    isSuggestionPopupVisible() &&
    (event.key !== 'Enter' || pickerHasChoice(editor))
  )
}

function isOpenPickersPick(event: KeyboardEvent, editor: Editor): boolean {
  return (
    (event.key === 'Enter' || isTabKey(event)) &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    pickerHasChoice(editor)
  )
}

/**
 * Is an inline `{{query …}}` ghost-text hint currently on screen?
 *
 * The QueryHint extension (src/editor/extensions/query-hint.ts) renders its
 * completion as a `.query-hint` widget decoration and accepts it on Tab via
 * the editor's own ProseMirror `handleKeyDown`. But this block-level handler
 * is attached capture-phase (see the `attach()` comment below), so it runs
 * BEFORE ProseMirror and — with Tab-indent enabled — would dedent/indent the
 * block before the hint plugin ever sees the Tab. Let Tab fall through while a
 * hint is active so the ghost text is accepted instead. Mirrors the
 * `isSuggestionPopupVisible()` guard but for the popup-less ghost hint.
 *
 * Crucially this gates ONLY Tab. Enter is never routed through here — the
 * hint plugin doesn't render a `.suggestion-popup`, so `isSuggestionPopupVisible`
 * stays false and Enter always reaches `onEnterSave`.
 */
function isQueryHintActive(): boolean {
  const hint = document.querySelector('.query-hint') as HTMLElement | null
  if (!hint || !hint.isConnected) return false
  return typeof hint.checkVisibility === 'function'
    ? hint.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    : hint.offsetParent !== null
}

export interface DeleteBlockOpts {
  /**
   * Where to place the cursor when deletion focuses the PREVIOUS block
   * (forwarded to `RovingEditorHandle.mount`'s `cursorPlacement`).
   * When deletion focuses the next block instead (first block deleted),
   * the caret goes to its start.
   */
  cursorPlacement?: 'end'
  /** Focus the next block, not the previous one: Delete on an empty block. */
  forward?: boolean
}

/**
 * Every action inert, for a focused block this tree's store does not own
 * (an unlocked embed borrows the host tree's editable row).
 *
 * Passed INSTEAD of detaching the keymap, and the difference matters: the
 * bindings `preventDefault()` before they call back, so an attached-but-inert
 * keymap SWALLOWS the structural chords, while a detached one merely stops
 * intercepting them and lets ProseMirror act. Enter is the worked example —
 * with no handler, ProseMirror inserts a paragraph and `runUnmountFlush`'s
 * `shouldSplitOnBlur` turns that into a real split of the source block. Plain
 * typing and TipTap's own formatting keymap never route through here, so they
 * are untouched either way, which is what "text edits only" means.
 */
export const INERT_BLOCK_KEYBOARD_CALLBACKS: BlockKeyboardCallbacks = {
  onFocusPrev: () => {},
  onFocusNext: () => {},
  onDeleteBlock: () => {},
  onIndent: () => {},
  onDedent: () => {},
  onFlush: () => null,
  onMergeWithPrev: () => {},
  onMergeWithNext: () => {},
  onEnterSave: () => {},
  onEscapeSave: () => {},
}

export interface BlockKeyboardCallbacks {
  /**
   * Save the block and focus the previous one, if there is one; with `caretX`
   * (an ArrowUp), with the caret on its last line at that viewport x.
   */
  onFocusPrev: (caretX?: number) => void
  /**
   * Save the block and focus the next one, if there is one; with `caretX` (an
   * ArrowDown), with the caret on its first line at that viewport x.
   */
  onFocusNext: (caretX?: number) => void
  /** Scroll a page up (-1) or down (1), the caret going to the text now at its height. */
  onPageStep?: ((direction: 1 | -1) => void) | undefined
  /** Save the block and go to the start of the page's first block or the end of its last. */
  onFocusEdge?: ((edge: 'first' | 'last') => void) | undefined
  /**
   * Leave editing with this block and its neighbour in `direction` block-selected
   * (Shift+Arrow past the block's edge). The caller flushes first.
   */
  onSelectWithNeighbour?: ((direction: 'up' | 'down') => void) | undefined
  /** Delete the current block (empty + backspace). Receives cursor placement hint. */
  onDeleteBlock: (opts: DeleteBlockOpts) => void
  /** Indent the current block (Tab). */
  onIndent: () => void
  /** Dedent the current block (Shift+Tab). */
  onDedent: () => void
  /** Save the block before Shift+Arrow leaves it for block selection. Returns new markdown or null. */
  onFlush: () => string | null
  /** Merge current block with previous (Backspace at start of non-empty block). */
  onMergeWithPrev: () => void | Promise<void>
  /** Join the next block to the current one (Delete at its end). */
  onMergeWithNext: () => void | Promise<void>
  /** Flush current content and close the editor. Called on Enter. */
  onEnterSave: () => void | Promise<void>
  /** Escape pressed — save, leave editing, select the block (#5160 D17). */
  onEscapeSave: () => void
  /** Move block up among siblings (Ctrl/Cmd+Shift+ArrowUp). */
  onMoveUp?: (() => void) | undefined
  /** Move block down among siblings (Ctrl/Cmd+Shift+ArrowDown). */
  onMoveDown?: (() => void) | undefined
  /** Toggle task state (Ctrl/Cmd+Enter). */
  onToggleTodo?: (() => void) | undefined
  /** Toggle collapse/expand children (Ctrl/Cmd+.). */
  onToggleCollapse?: (() => void) | undefined
  /** Show block properties drawer (Ctrl/Cmd+Shift+P). */
  onShowProperties?: (() => void) | undefined
  /** Show block history drawer (#976 item 15 — default Ctrl/Cmd+Shift+Y). */
  onShowHistory?: (() => void) | undefined
  /** Duplicate the current block + its subtree (#976 item 13 — default Ctrl/Cmd+Shift+J). */
  onDuplicate?: (() => void) | undefined
  /** Open the "Turn into" type picker for the current block (#976 item 14 — default Ctrl/Cmd+Shift+L). */
  onTurnInto?: (() => void) | undefined
  /** Follow the page link or block ref at the caret, as a click on it does (default Alt+Enter). */
  onFollowLink?: ((linkId: string) => void) | undefined
  /**
   * Copy or cut the block the caret is in, with everything under it. Returns
   * whether it took the press, as `onPageHistory` does.
   */
  onCopyBlock?: ((cut: boolean) => boolean) | undefined
  /** Leave editing with every block selected: Select all, with the block's text selected already. */
  onSelectAllBlocks?: (() => void) | undefined
  /**
   * Page-level undo or redo, for a press the editor's own history cannot take.
   * Returns whether it took the press; when it did not, the key goes
   * on to ProseMirror.
   */
  onPageHistory?: ((direction: 'undo' | 'redo') => boolean) | undefined
  /**
   * Whether the current block is the sole remaining block on the page.
   * When true, Backspace on an empty block is a no-op (prevents empty page).
   */
  isLastBlock?: (() => boolean) | undefined
}

/** Minimal editor shape needed by the key handler (for testability). */
export interface EditorState {
  selection: { from: number; to: number; empty: boolean }
  doc: {
    content: { size: number }
    /**
     * Present on a real ProseMirror doc; plain test doubles may omit it, in
     * which case the boundary checks fall back to the legacy numeric probes.
     */
    resolve?: (pos: number) => unknown
  }
}

/**
 * Structural doc-boundary probes. The old numeric checks (`from <= 1`,
 * `to >= docSize - 1`) are only correct when the doc's first/last child is a
 * flat textblock: inside a blockquote/callout/list the first text position is
 * 2+ (extra opening tokens), so both flags were permanently false — Backspace
 * at the visual start never merged and boundary arrows never navigated (a
 * keyboard dead-end at the first block). On a real PM doc, compare against
 * `Selection.atStart/atEnd` (the first/last selectable position, duck-typed
 * via `doc.resolve` — never `instanceof`, see the anti-pattern note in
 * AGENTS.md). Test doubles without `resolve` keep the numeric fallback.
 *
 * The real `Selection` class is reached through `getSelectionProbe()`
 * rather than a static `@tiptap/pm/state` import, so this cold-start-path module
 * stays off the editor chunk. The probe is registered by the editor-runtime
 * chunk on load; a real ProseMirror doc (with `resolve`) can only exist once
 * that chunk has loaded, so whenever the probe path is taken the probe is set.
 */
function isAtDocStart(state: EditorState): boolean {
  const { from, empty } = state.selection
  if (!empty) return false
  const probe = getSelectionProbe()
  if (probe && typeof state.doc.resolve === 'function') {
    return probe.atStartFrom(state.doc) === from
  }
  return from <= 1
}

/** A real ProseMirror state, which a revealed Markdown marker needs, rather than a test double. */
function isProseMirrorState(state: EditorState): state is EditorState & ProseMirrorState {
  return typeof state.doc.resolve === 'function'
}

/** `$head` is in the first (`'up'`) or last (`'down'`) row of a table that starts / ends the doc. */
function isInEdgeRow($head: ProseMirrorState['selection']['$head'], dir: 'up' | 'down'): boolean {
  if ($head.depth < 3 || $head.node(2).type.name !== 'tableRow') return false
  const count = (depth: number) => (dir === 'up' ? 0 : $head.node(depth).childCount - 1)
  return $head.index(0) === count(0) && $head.index(1) === count(1)
}

/** What is selected is no text but a block of its own, a display equation or a rule. */
function onBlockAtom(state: EditorState): boolean {
  return (
    isProseMirrorState(state) &&
    'node' in state.selection &&
    !state.selection.$from.parent.inlineContent
  )
}

/**
 * The caret is on the block's first (`'up'`) or last (`'down'`) visual line, so
 * that arrow leaves the block: ProseMirror's `endOfTextblock` for the
 * line, in the doc's first / last textblock or table row. Without a view, the doc's start / end.
 */
function isOnEdgeLine(editor: EditorLike, dir: 'up' | 'down'): boolean {
  const { state, view } = editor
  if (dir === 'up' ? isAtDocStart(state) : isAtDocEnd(state)) return true
  if (onBlockAtom(state)) {
    const { from, to } = state.selection
    return dir === 'up' ? from === 0 : to === state.doc.content.size
  }
  const probe = getSelectionProbe()
  if (!view || !probe || !isProseMirrorState(state) || !state.selection.empty) return false
  const { doc, selection }: ProseMirrorState = state
  const edge = dir === 'up' ? probe.atStartFrom(doc) : probe.atEndTo(doc)
  const { $head } = selection
  const onEdge = doc.resolve(edge).parent === $head.parent || isInEdgeRow($head, dir)
  return onEdge && view.endOfTextblock(dir)
}

/** The selection's moving end is at the doc's start (`'up'`) or end (`'down'`). */
function isHeadAtEdge(state: EditorState, dir: 'up' | 'down'): boolean {
  const probe = getSelectionProbe()
  if (!probe || !isProseMirrorState(state)) return false
  const { head } = state.selection
  return head === (dir === 'up' ? probe.atStartFrom(state.doc) : probe.atEndTo(state.doc))
}

function isAllSelected(state: EditorState): boolean {
  const probe = getSelectionProbe()
  const { from, to, empty } = state.selection
  if (empty || !probe || !isProseMirrorState(state)) return false
  return from <= probe.atStartFrom(state.doc) && to >= probe.atEndTo(state.doc)
}

/** #5689 — a revealed Markdown marker sits right beside the caret on `side`. */
function hasMarkerBeside(state: EditorState, side: 'before' | 'after'): boolean {
  return isProseMirrorState(state) && markerBesideCaret(state, side) !== null
}

function isAtDocEnd(state: EditorState): boolean {
  const { to, empty } = state.selection
  if (!empty) return false
  const probe = getSelectionProbe()
  if (probe && typeof state.doc.resolve === 'function') {
    return probe.atEndTo(state.doc) === to
  }
  return to >= state.doc.content.size - 1
}

/** The ProseMirror view calls the boundary arrows need; absent on test doubles. */
interface ViewLike {
  endOfTextblock: (dir: 'up' | 'down' | 'left' | 'right') => boolean
  coordsAtPos: (pos: number) => { left: number }
}

export interface EditorLike {
  state: EditorState
  isEmpty: boolean
  /** Absent on test doubles: ArrowUp / ArrowDown then leave only at the doc's start / end. */
  view?: ViewLike
  /**
   * Node-type probe (TipTap's `Editor.isActive(name)`). Optional so plain
   * test doubles keep working — when absent, the selection is assumed to be
   * in a plain text block (node-type guards disabled).
   */
  isActive?: (name: string) => boolean
  /** TipTap's `Editor.can()`; absent on test doubles, which then always have history. */
  can?: () => { undo: () => boolean; redo: () => boolean }
}

/**
 * Pure key-down handler for block keyboard navigation.
 * Extracted from the hook for direct unit testing.
 */
export function handleBlockKeyDown(
  event: KeyEvent,
  editor: EditorLike,
  callbacks: BlockKeyboardCallbacks,
): void {
  const { view } = editor
  const ctx: KeyContext = {
    atStart: isAtDocStart(editor.state),
    atEnd: isAtDocEnd(editor.state),
    onFirstLine: isOnEdgeLine(editor, 'up'),
    onLastLine: isOnEdgeLine(editor, 'down'),
    headAtStart: isHeadAtEdge(editor.state, 'up'),
    headAtEnd: isHeadAtEdge(editor.state, 'down'),
    // ProseMirror reads the paragraph's direction from the DOM; a test double runs left to right.
    leaves: (side) =>
      view
        ? view.endOfTextblock(side)
        : side === 'left'
          ? isAtDocStart(editor.state)
          : isAtDocEnd(editor.state),
    caretX: () =>
      view && isProseMirrorState(editor.state)
        ? view.coordsAtPos(editor.state.selection.head).left
        : null,
    isEmpty: editor.isEmpty,
    caretOnly: editor.state.selection.empty,
    allSelected: isAllSelected(editor.state),
    // Node-type guards: inside a code block or table, Enter must
    // insert a newline/paragraph (ProseMirror's newlineInCode / splitBlock)
    // instead of flushing the block, and Backspace must defer to the node's
    // own handling (e.g. CodeBlock's clear-on-empty) instead of deleting or
    // merging the whole block.
    inCodeBlock: editor.isActive?.('codeBlock') ?? false,
    inTable: editor.isActive?.('table') ?? false,
    // When a multi-item list has been pasted into a block, the caret
    // can sit inside a listItem. Enter must defer to ProseMirror's
    // splitListItem so the block can gain items, rather than flushing and
    // creating a new sibling block.
    inList: editor.isActive?.('listItem') ?? false,
    onBlockAtom: onBlockAtom(editor.state),
    onMath: isProseMirrorState(editor.state) && enterOpensMath(editor.state),
    // A revealed Markdown marker beside the caret takes Backspace and the
    // arrow toward it (`markdown-reveal.ts`), so those keys stay in the block.
    markerBeforeCaret: hasMarkerBeside(editor.state, 'before'),
    markerAfterCaret: hasMarkerBeside(editor.state, 'after'),
    link: isProseMirrorState(editor.state) ? linkAtCaret(editor.state) : null,
    canHistory: (direction) => editor.can?.()[direction]() ?? true,
  }
  for (const rule of KEY_RULES) {
    if (rule.match(event, ctx)) {
      rule.handle(event, callbacks, ctx)
      return
    }
  }
}

// ---------------------------------------------------------------------------
// Dispatch infrastructure
// ---------------------------------------------------------------------------

type KeyEvent = Pick<
  KeyboardEvent,
  'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey' | 'preventDefault'
> & { code?: string; repeat?: boolean }

interface KeyContext {
  atStart: boolean
  atEnd: boolean
  /** The caret is on the block's first / last visual line (#6537). */
  onFirstLine: boolean
  onLastLine: boolean
  /** The selection's head is at the block's start / end, collapsed or not. */
  headAtStart: boolean
  headAtEnd: boolean
  /** An arrow toward `side` would leave the caret's textblock; a call, as only ArrowLeft / ArrowRight ask. */
  leaves: (side: 'left' | 'right') => boolean
  /** The caret's viewport x; a call, as only a boundary arrow asks. Null on a test double. */
  caretX: () => number | null
  isEmpty: boolean
  /** Nothing is selected. */
  caretOnly: boolean
  /** The selection holds all of the block's text. */
  allSelected: boolean
  /** Selection is inside a code block (#725 — Enter/Backspace guards). */
  inCodeBlock: boolean
  /** Selection is inside a table (#725 — Enter/Backspace guards). */
  inTable: boolean
  /** Selection is inside a list item (#2276 — Enter defers to splitListItem). */
  inList: boolean
  /** A block of its own is selected (`onBlockAtom`), on whose sides no caret can be. */
  onBlockAtom: boolean
  /** An equation is selected, and Enter opens its LaTeX (`enterOpensMath`). */
  onMath: boolean
  /** A revealed Markdown marker sits right before / after the caret (#5689). */
  markerBeforeCaret: boolean
  markerAfterCaret: boolean
  /** The page link or block ref at the caret (`linkAtCaret`). */
  link: string | null
  /** Whether the editor's own history can undo / redo; a call, as only Ctrl+Z / Ctrl+Y ask. */
  canHistory: (direction: 'undo' | 'redo') => boolean
}

const hasCommandKey = (e: KeyEvent): boolean => e.ctrlKey || e.metaKey || e.altKey

const isPlain = (e: KeyEvent): boolean => !e.shiftKey && !hasCommandKey(e)

/** An arrow by word: Ctrl+Arrow, Option+Arrow on macOS. */
const isByWord = (e: KeyEvent): boolean =>
  !e.shiftKey && !e.metaKey && (isMac() ? e.altKey && !e.ctrlKey : e.ctrlKey && !e.altKey)

/**
 * Which way ArrowLeft / ArrowRight leaves the block, if it does: past the edge
 * it points at, which is the start (`'prev'`) or the end (`'next'`) by the
 * paragraph's direction, or past a block of its own that is selected there. An
 * empty block, at both, runs left to right. A revealed marker on that side takes
 * the plain arrow.
 */
function horizontalExit(e: KeyEvent, ctx: KeyContext): 'prev' | 'next' | null {
  const side = e.key === 'ArrowLeft' ? 'left' : e.key === 'ArrowRight' ? 'right' : null
  const byWord = isByWord(e)
  if (side === null || !(isPlain(e) || byWord)) return null
  if (ctx.onBlockAtom) {
    if (side === 'left') return ctx.onFirstLine ? 'prev' : null
    return ctx.onLastLine ? 'next' : null
  }
  if (!(ctx.atStart || ctx.atEnd) || !ctx.leaves(side)) return null
  const back = ctx.atStart && !(ctx.atEnd && side === 'right')
  if (!byWord && (back ? ctx.markerBeforeCaret : ctx.markerAfterCaret)) return null
  return back ? 'prev' : 'next'
}

/** Which end of the page the key names: Ctrl+Home / Ctrl+End, Cmd+ArrowUp / Cmd+ArrowDown on macOS. */
function pageEdge(e: KeyEvent): 'first' | 'last' | null {
  const mac = isMac()
  if (e.shiftKey || e.altKey || e.metaKey !== mac || e.ctrlKey === mac) return null
  if (e.key === (mac ? 'ArrowUp' : 'Home')) return 'first'
  return e.key === (mac ? 'ArrowDown' : 'End') ? 'last' : null
}

interface KeyRule {
  match: (event: KeyEvent, ctx: KeyContext) => boolean
  handle: (event: KeyEvent, callbacks: BlockKeyboardCallbacks, ctx: KeyContext) => void
}

/**
 * Ordered rule table. First match wins. Ordering matters: mod-combinations
 * must precede their plain-key equivalents (e.g. `Ctrl+Enter` before `Enter`).
 * Extracted to module scope so `handleBlockKeyDown` stays well under the
 * cognitive-complexity budget.
 */
const KEY_RULES: ReadonlyArray<KeyRule> = [
  // The chord rules below are routed through `matchesShortcutBinding`
  // so Settings rebinds are honoured. The positional rules further
  // down (Enter / Backspace / boundary arrows) stay hardcoded — their
  // semantics are inseparable from those keys and the catalog marks them
  // `rebindable: false`.
  // The four restructure callbacks below — and the Tab pair further down —
  // must NOT flush here: each reads the editor's markdown, flushes, moves, and
  // remounts with what it read, and `unmount()` wipes the doc, so an earlier
  // flush empties the capture. The boundary-arrow rules below do not flush
  // either: the focus handlers they call save the block once they have a
  // neighbour to step onto, as past the page's edge there is none.
  // Undo / redo the editor's history cannot take go to the page's.
  // `undoLastPageOp` carries no Shift, so it never takes Ctrl+Shift+Z.
  {
    match: (e, ctx) => matchesShortcutBinding(e, 'undoLastPageOp') && !ctx.canHistory('undo'),
    handle: (e, cb) => {
      if (cb.onPageHistory?.('undo')) e.preventDefault()
    },
  },
  {
    match: (e, ctx) => matchesShortcutBinding(e, 'redoLastUndoneOp') && !ctx.canHistory('redo'),
    handle: (e, cb) => {
      if (cb.onPageHistory?.('redo')) e.preventDefault()
    },
  },
  // With text selected, copy and cut are the browser's, on that text.
  {
    match: (e, ctx) => matchesShortcutBinding(e, 'copyBlocks') && ctx.caretOnly,
    handle: (e, cb) => {
      if (cb.onCopyBlock?.(false)) e.preventDefault()
    },
  },
  {
    match: (e, ctx) => matchesShortcutBinding(e, 'cutBlocks') && ctx.caretOnly,
    handle: (e, cb) => {
      // Held down, it would go on to the block the caret is then in.
      if (e.repeat || cb.onCopyBlock?.(true)) e.preventDefault()
    },
  },
  // The first press takes the block's text, the next one every block.
  {
    match: (e, ctx) =>
      matchesShortcutBinding(e, 'selectAllBlocks') && (ctx.isEmpty || ctx.allSelected),
    handle: (e, cb) => {
      if (cb.onSelectAllBlocks === undefined) return
      e.preventDefault()
      cb.onFlush()
      cb.onSelectAllBlocks()
    },
  },
  // `moveBlockUp` (default Ctrl/Cmd+Shift+ArrowUp): move block up among siblings
  {
    match: (e) => matchesShortcutBinding(e, 'moveBlockUp'),
    handle: (e, cb) => {
      e.preventDefault()
      cb.onMoveUp?.()
    },
  },
  // `moveBlockDown` (default Ctrl/Cmd+Shift+ArrowDown): move block down among siblings
  {
    match: (e) => matchesShortcutBinding(e, 'moveBlockDown'),
    handle: (e, cb) => {
      e.preventDefault()
      cb.onMoveDown?.()
    },
  },
  // `indentBlock` (no default key): indent block
  {
    match: (e) => matchesShortcutBinding(e, 'indentBlock'),
    handle: (e, cb) => {
      e.preventDefault()
      cb.onIndent()
    },
  },
  // `dedentBlock` (no default key): dedent block
  {
    match: (e) => matchesShortcutBinding(e, 'dedentBlock'),
    handle: (e, cb) => {
      e.preventDefault()
      cb.onDedent()
    },
  },
  // Tab / Shift+Tab: indent / dedent the current block. Tab is the
  // universal outliner restructure key (Logseq, Workflowy, Roam, Notion);
  // the actions above are the same moves for a key of the user's own. When a suggestion
  // popup is open the hook defers Tab to the Suggestion plugin (Tab-to-accept)
  // BEFORE this rule is reached, so this fires only for plain block editing.
  // Suppressed inside code blocks/tables, mirroring the Enter rule
  // above: a table's own `Tab: goToNextCell`/`Shift-Tab: goToPreviousCell`
  // keymap (@tiptap/extension-table) must run instead of indenting the whole
  // block, and a code block's indents its lines (`CodeBlockWithShortcut`).
  {
    match: (e, ctx) =>
      isTabKey(e) && !e.shiftKey && !hasCommandKey(e) && !ctx.inCodeBlock && !ctx.inTable,
    handle: (e, cb) => {
      e.preventDefault()
      cb.onIndent()
    },
  },
  {
    match: (e, ctx) =>
      isTabKey(e) && e.shiftKey && !hasCommandKey(e) && !ctx.inCodeBlock && !ctx.inTable,
    handle: (e, cb) => {
      e.preventDefault()
      cb.onDedent()
    },
  },
  // `cycleTaskState` (default Ctrl/Cmd+Enter or Ctrl/Cmd+L): toggle task state
  {
    match: (e) => matchesShortcutBinding(e, 'cycleTaskState'),
    handle: (e, cb) => {
      e.preventDefault()
      cb.onToggleTodo?.()
    },
  },
  // `collapseExpand` (default Ctrl/Cmd+.): toggle collapse/expand children
  {
    match: (e) => matchesShortcutBinding(e, 'collapseExpand'),
    handle: (e, cb) => {
      e.preventDefault()
      cb.onToggleCollapse?.()
    },
  },
  // Configurable shortcut (default Ctrl/Cmd+Shift+P): show properties drawer
  {
    match: (e) => matchesShortcutBinding(e, 'openPropertiesDrawer'),
    handle: (e, cb) => {
      e.preventDefault()
      cb.onShowProperties?.()
    },
  },
  // Configurable shortcut (default Ctrl/Cmd+Shift+Y): show the
  // block-specific history drawer, mirroring the properties-drawer rule above.
  {
    match: (e) => matchesShortcutBinding(e, 'openBlockHistory'),
    handle: (e, cb) => {
      e.preventDefault()
      cb.onShowHistory?.()
    },
  },
  // Configurable shortcut (default Ctrl/Cmd+Shift+J): duplicate
  // the focused block + its subtree through `BlockTree.handleDuplicate`, which
  // the context-menu "Duplicate" row also fires.
  {
    match: (e) => matchesShortcutBinding(e, 'duplicateBlock'),
    handle: (e, cb) => {
      e.preventDefault()
      cb.onDuplicate?.()
    },
  },
  // Configurable shortcut (default Ctrl/Cmd+Shift+L): open the
  // "Turn into" type picker for the focused block (surfaces the same conversion
  // family as the context-menu submenu and the `/turn` slash command).
  {
    match: (e) => matchesShortcutBinding(e, 'turnIntoBlock'),
    handle: (e, cb) => {
      e.preventDefault()
      cb.onTurnInto?.()
    },
  },
  // `followLink` (default Alt+Enter): ahead of Enter, which would take Alt+Enter too.
  {
    match: (e, ctx) => ctx.link !== null && matchesShortcutBinding(e, 'followLink'),
    handle: (e, cb, ctx) => {
      e.preventDefault()
      if (ctx.link !== null) cb.onFollowLink?.(ctx.link)
    },
  },
  // Enter (without Shift): save + create new sibling. Suppressed inside
  // code blocks and tables so ProseMirror's own Enter handling runs
  // instead (newlineInCode inserts a newline in the fence; splitBlock adds a
  // paragraph in the table cell), and inside list items so
  // splitListItem can add an item to a pasted multi-item list rather than
  // flushing the block. Exiting those nodes still works via
  // Escape / ArrowDown-at-end.
  {
    match: (e, ctx) =>
      e.key === 'Enter' &&
      !e.shiftKey &&
      !ctx.inCodeBlock &&
      !ctx.inTable &&
      !ctx.inList &&
      !ctx.onMath,
    handle: (e, cb) => {
      e.preventDefault()
      void cb.onEnterSave()
    },
  },
  // Escape: save, leave editing, select the block
  {
    match: (e) => e.key === 'Escape',
    handle: (e, cb) => {
      e.preventDefault()
      cb.onEscapeSave()
    },
  },
  // `toggleBlockSelectionKbd` (default Ctrl+Space, ⌘⇧Enter on a Mac): leave the block as
  // Escape does, selected and with the block-select cursor on it. An
  // open picker keeps the chord.
  {
    match: (e) =>
      matchesShortcutBinding(e, 'toggleBlockSelectionKbd') && !isSuggestionPopupVisible(),
    handle: (e, cb) => {
      e.preventDefault()
      cb.onEscapeSave()
    },
  },
  // Shift+ArrowUp / Shift+ArrowDown with the selection already at the block's
  // edge: block selection takes over, from this block and its neighbour.
  // Before the edge Shift+Arrow is the text selection's.
  {
    match: (e, ctx) =>
      (e.key === 'ArrowUp' ? ctx.headAtStart : e.key === 'ArrowDown' && ctx.headAtEnd) &&
      e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !isSuggestionPopupVisible(),
    handle: (e, cb) => {
      e.preventDefault()
      cb.onFlush()
      cb.onSelectWithNeighbour?.(e.key === 'ArrowUp' ? 'up' : 'down')
    },
  },
  // ArrowUp on the first visual line, ArrowLeft / ArrowRight out of the start
  // (`horizontalExit`) → previous block (suppressed when popup open); ArrowUp
  // keeps the caret's x.
  // Shift+Arrow before the edge extends the text selection (the rule above takes
  // it at the edge). By word, Left / Right leave from the very start / end alike.
  {
    match: (e, ctx) =>
      (e.key === 'ArrowUp' ? ctx.onFirstLine && isPlain(e) : horizontalExit(e, ctx) === 'prev') &&
      !isSuggestionPopupVisible(),
    handle: (e, cb, ctx) => {
      e.preventDefault()
      const x = e.key === 'ArrowUp' ? ctx.caretX() : null
      cb.onFocusPrev(x ?? undefined)
    },
  },
  // ArrowDown on the last visual line, ArrowLeft / ArrowRight out of the end → next block
  // (suppressed when popup open); ArrowDown keeps the caret's x.
  {
    match: (e, ctx) =>
      (e.key === 'ArrowDown' ? ctx.onLastLine && isPlain(e) : horizontalExit(e, ctx) === 'next') &&
      !isSuggestionPopupVisible(),
    handle: (e, cb, ctx) => {
      e.preventDefault()
      const x = e.key === 'ArrowDown' ? ctx.caretX() : null
      cb.onFocusNext(x ?? undefined)
    },
  },
  // The browser scrolls the page and leaves the caret, and the next letter scrolls back to it.
  {
    match: (e) =>
      (e.key === 'PageUp' || e.key === 'PageDown') && isPlain(e) && !isSuggestionPopupVisible(),
    handle: (e, cb) => {
      if (cb.onPageStep === undefined) return
      e.preventDefault()
      cb.onPageStep(e.key === 'PageUp' ? -1 : 1)
    },
  },
  // The first press goes to the block's own start or end, as Select all takes its text first.
  {
    match: (e, ctx) => {
      const edge = pageEdge(e)
      if (edge === null || isSuggestionPopupVisible()) return false
      if (ctx.onBlockAtom) return edge === 'first' ? ctx.onFirstLine : ctx.onLastLine
      return edge === 'first' ? ctx.atStart : ctx.atEnd
    },
    handle: (e, cb) => {
      if (cb.onFocusEdge === undefined) return
      e.preventDefault()
      cb.onFocusEdge(e.key === 'Home' || e.key === 'ArrowUp' ? 'first' : 'last')
    },
  },
  // Backspace on empty block → delete block (unless sole remaining block).
  // Suppressed inside code blocks/tables: an "empty" code block or
  // table should be unwrapped/edited by ProseMirror's Backspace handling
  // (e.g. CodeBlock clears itself back to a paragraph), not deleted whole.
  // An empty heading's revealed `#` run is deleted first.
  {
    match: (e, ctx) =>
      e.key === 'Backspace' &&
      ctx.isEmpty &&
      !ctx.inCodeBlock &&
      !ctx.inTable &&
      !ctx.markerBeforeCaret,
    handle: (e, cb) => {
      e.preventDefault()
      if (cb.isLastBlock?.()) return
      cb.onDeleteBlock({ cursorPlacement: 'end' })
    },
  },
  // Backspace at start of non-empty block → merge with previous (p2-t11).
  // Suppressed inside code blocks/tables: merging a fence/table into
  // the previous block as raw text mangles its markdown.
  {
    match: (e, ctx) =>
      e.key === 'Backspace' &&
      ctx.atStart &&
      !ctx.isEmpty &&
      !ctx.inCodeBlock &&
      !ctx.inTable &&
      !ctx.markerBeforeCaret,
    handle: (e, cb) => {
      e.preventDefault()
      void cb.onMergeWithPrev()
    },
  },
  // Delete at the block's end → join the next block, with Backspace's guards:
  // a code block's or table's Delete is its own. Shift+Delete cuts.
  {
    match: (e, ctx) =>
      e.key === 'Delete' &&
      !e.shiftKey &&
      ctx.atEnd &&
      !ctx.inCodeBlock &&
      !ctx.inTable &&
      !ctx.markerAfterCaret &&
      !isSuggestionPopupVisible(),
    handle: (e, cb) => {
      e.preventDefault()
      void cb.onMergeWithNext()
    },
  },
]

/** The chords that move or copy the block. */
const BLOCK_CHORDS = [
  'moveBlockUp',
  'moveBlockDown',
  'indentBlock',
  'dedentBlock',
  'duplicateBlock',
  'copyBlocks',
  'cutBlocks',
]

/**
 * Whether `event` waits for the *Turn into* list to close: what that is typed in stands in the
 * block until then, and would be moved or copied with it.
 */
const isHeldByOpenMenu = (event: KeyboardEvent, editor: Editor): boolean =>
  BLOCK_CHORDS.some((id) => matchesShortcutBinding(event, id)) &&
  editor.storage.slashCommand?.isPickerOpen(editor) === true

const isHeldArrow = (e: KeyboardEvent): boolean =>
  e.repeat && e.key.startsWith('Arrow') && isPlain(e)

const isVertical = (e: KeyEvent): boolean =>
  (e.key === 'ArrowUp' || e.key === 'ArrowDown') && isPlain(e)

/**
 * A run of ArrowUp / ArrowDown, which keeps the x it started at over a shorter line on the
 * way. Any other key or a press ends it.
 */
function useArrowRun() {
  const x = useRef<number | null>(null)
  // The last arrow out of a block is not drawn yet. A held arrow repeats faster than a slow
  // machine steps, and what queues up would run on after its release.
  const stepping = useRef(false)

  const end = useCallback(() => {
    x.current = null
  }, [])
  const start = useCallback((editor: Editor) => {
    x.current ??= editor.view.coordsAtPos(editor.state.selection.head).left
  }, [])
  const step = useCallback(
    (focus: (caretX?: number) => void) => (caretX?: number) => {
      stepping.current = true
      requestAnimationFrame(() => {
        stepping.current = false
      })
      focus(caretX === undefined ? undefined : (x.current ?? caretX))
    },
    [],
  )

  useEffect(() => {
    // A visit to the page's title, whose arrows go to the text's start.
    const endOutside = ({ target }: KeyboardEvent) => {
      if (target instanceof Element && target.closest('.ProseMirror') === null) end()
    }
    document.addEventListener('pointerdown', end, true)
    document.addEventListener('keydown', endOutside, true)
    return () => {
      document.removeEventListener('pointerdown', end, true)
      document.removeEventListener('keydown', endOutside, true)
    }
  }, [end])

  return useMemo(() => ({ end, start, stepping, step }), [end, start, step])
}

export function useBlockKeyboard(editor: Editor | null, callbacks: BlockKeyboardCallbacks): void {
  const {
    onFocusPrev,
    onFocusNext,
    onPageStep,
    onFocusEdge,
    onSelectWithNeighbour,
    onDeleteBlock,
    onIndent,
    onDedent,
    onFlush,
    onMergeWithPrev,
    onMergeWithNext,
    onEnterSave,
    onEscapeSave,
    onMoveUp,
    onMoveDown,
    onToggleTodo,
    onToggleCollapse,
    onShowProperties,
    onShowHistory,
    onDuplicate,
    onTurnInto,
    onFollowLink,
    onPageHistory,
    onCopyBlock,
    onSelectAllBlocks,
    isLastBlock,
  } = callbacks

  const run = useArrowRun()

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (!editor) return
      if (!isVertical(event)) run.end()

      // A key typed into a control, inside a node view (an image's collapse
      // toggle or resize handle) or beside the text (a bubble menu's button),
      // belongs to that control: the block rules would act on the editor's
      // stale selection. Escape still leaves editing.
      // The container (`currentTarget`) never holds focus: only unit tests dispatch on it.
      const { target, currentTarget } = event
      if (event.key !== 'Escape' && target !== editor.view.dom && target !== currentTarget) return

      // IME / composition guard: while a CJK (or other) input-method
      // candidate is open, Enter confirms the candidate, Backspace/Arrows
      // navigate it, etc. Intercepting those here would split/merge/navigate
      // blocks instead of editing the composition. Defer entirely to the
      // browser + ProseMirror until the composition commits. `keyCode === 229`
      // is the legacy signal for engines that don't set `isComposing`.
      // oxlint-disable-next-line typescript/no-deprecated -- Safari's IME-confirm Enter and Android soft keyboards are marked only by keyCode 229
      if (event.isComposing || event.keyCode === 229) return

      // Before the rules below read the caret.
      readDomSelection(editor.view)

      if (run.stepping.current && isHeldArrow(event)) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (isVertical(event)) run.start(editor)

      if (isShownPopupsKey(event, editor)) return
      if (isOpenPickersPick(event, editor)) return
      if (isHeldByOpenMenu(event, editor)) {
        event.preventDefault()
        event.stopPropagation()
        return
      }

      // Tab now indents/dedents blocks. Two reasons to let Tab pass
      // through to the browser/ProseMirror untouched:
      //   1. A suggestion popup has a choice → defer to the Suggestion plugin's
      //      Tab-to-accept instead of restructuring the outline.
      //   2. The accessibility opt-out is OFF → restore Tab as the focus-
      //      navigation key for keyboard/AT users (indent stays on the
      //      keys given to it in Settings). See `isTabIndentEnabled`.
      const picking = isSuggestionPopupVisible() && pickerHasChoice(editor)
      if (isTabKey(event) && (picking || isQueryHintActive() || !isTabIndentEnabled())) {
        // The view's toolbar renders outside the block: Shift+Tab still reaches
        // it first, as it did when it headed the block.
        if (event.shiftKey && !picking && !isQueryHintActive() && focusViewToolbar())
          event.preventDefault()
        return
      }

      handleBlockKeyDown(event, editor, {
        onFocusPrev: run.step(onFocusPrev),
        onFocusNext: run.step(onFocusNext),
        onPageStep,
        onFocusEdge,
        onSelectWithNeighbour,
        onDeleteBlock,
        onIndent,
        onDedent,
        onFlush,
        onMergeWithPrev,
        onMergeWithNext,
        onEnterSave,
        onEscapeSave,
        onMoveUp,
        onMoveDown,
        onToggleTodo,
        onToggleCollapse,
        onShowProperties,
        onShowHistory,
        onDuplicate,
        onTurnInto,
        onFollowLink,
        onPageHistory,
        onCopyBlock,
        onSelectAllBlocks,
        isLastBlock,
      })
      // When our handler called preventDefault(), also stop propagation so
      // ProseMirror's keydown handler on the editor DOM doesn't process the
      // same key (e.g. Enter creating an unwanted paragraph).
      if (event.defaultPrevented) {
        event.stopPropagation()
      }
    },
    [
      editor,
      run,
      onFocusPrev,
      onFocusNext,
      onPageStep,
      onFocusEdge,
      onSelectWithNeighbour,
      onDeleteBlock,
      onIndent,
      onDedent,
      onFlush,
      onMergeWithPrev,
      onMergeWithNext,
      onEnterSave,
      onEscapeSave,
      onMoveUp,
      onMoveDown,
      onToggleTodo,
      onToggleCollapse,
      onShowProperties,
      onShowHistory,
      onDuplicate,
      onTurnInto,
      onFollowLink,
      onPageHistory,
      onCopyBlock,
      onSelectAllBlocks,
      isLastBlock,
    ],
  )

  // `beforeinput` fallback for IMEs (notably Android Gboard) that report
  // `keyCode === 229` for Enter/Backspace, so `handleKeyDown` bails before the
  // KEY_RULES run and block create/delete/merge never fires. `beforeinput`
  // carries a reliable semantic `inputType` independent of the keyCode quirk.
  //
  // No double-fire on desktop: when `handleKeyDown` handles a key it calls
  // `preventDefault()`, which suppresses the subsequent `beforeinput`. This
  // handler therefore only acts when keydown bailed (the Gboard path) or for
  // input the key rules intentionally don't own (mid-text backspace → defer to
  // ProseMirror). Genuine IME composition produces `insertCompositionText` /
  // sets `isComposing`, never `insertParagraph`, so composition is unaffected.
  const handleBeforeInput = useCallback(
    (event: InputEvent) => {
      if (!editor) return
      // Input into a node view's control (a math source field) is that control's,
      // as in `handleKeyDown`.
      if (event.target !== editor.view.dom) return
      if (event.isComposing) return

      const it = event.inputType
      if (it !== 'insertParagraph' && it !== 'deleteContentBackward') return

      // Defer to the Suggestion plugin while its popup is open (Enter selects an
      // item, Backspace edits the query) — mirrors the keydown popup guard.
      if (pickerHasChoice(editor)) return
      if (it === 'deleteContentBackward' && isSuggestionPopupVisible()) return

      // Inside a code block / table, Enter and Backspace belong to ProseMirror
      // (newline in the fence, paragraph/cell edits) — same guard as keydown.
      if ((editor.isActive?.('codeBlock') ?? false) || (editor.isActive?.('table') ?? false)) return

      // Structural boundary probe — same fix as the keydown path (see
      // isAtDocStart): `from <= 1` never held inside blockquote/list docs.
      const atStart = isAtDocStart(editor.state)

      if (it === 'insertParagraph') {
        // Inside a list item, defer to ProseMirror's splitListItem so a
        // pasted multi-item list can gain items (mirrors the keydown Enter
        // guard). Scoped to Enter only; Backspace in a list is unchanged.
        if (editor.isActive?.('listItem') ?? false) return
        event.preventDefault()
        void onEnterSave()
        return
      }

      // deleteContentBackward: only the block-structural cases. Mid-text
      // backspace falls through (no preventDefault) so ProseMirror deletes the
      // character normally.
      if (hasMarkerBeside(editor.state, 'before')) return
      if (editor.isEmpty) {
        event.preventDefault()
        if (isLastBlock?.()) return
        onDeleteBlock({ cursorPlacement: 'end' })
      } else if (atStart) {
        event.preventDefault()
        void onMergeWithPrev()
      }
    },
    [editor, onEnterSave, onDeleteBlock, onMergeWithPrev, isLastBlock],
  )

  useEffect(() => {
    if (!editor) return

    let listenerCleanup: (() => void) | undefined

    const attach = () => {
      listenerCleanup?.()
      listenerCleanup = undefined

      let dom: HTMLElement
      try {
        dom = editor.view.dom
      } catch {
        // EditorContent hasn't mounted yet — view.dom throws in TipTap v3
        // when the underlying EditorView doesn't exist.  The 'mount' listener
        // below will retry once the view is ready.
        return
      }
      // Attach on the parent element with capture:true so our handler fires
      // BEFORE ProseMirror's keydown handler (which is on dom itself in the
      // bubble phase). Without this, ProseMirror processes Enter first and
      // inserts a paragraph before we can intercept it.
      const container = dom.parentElement
      if (!container) return
      container.addEventListener('keydown', handleKeyDown, true)
      // `beforeinput` fires on the contenteditable itself; capture:true
      // keeps us ahead of ProseMirror's own input handling.
      dom.addEventListener('beforeinput', handleBeforeInput as EventListener, true)
      listenerCleanup = () => {
        container.removeEventListener('keydown', handleKeyDown, true)
        dom.removeEventListener('beforeinput', handleBeforeInput as EventListener, true)
      }
    }

    attach()
    editor.on('mount', attach)

    return () => {
      // Don't touch a destroyed editor — `editor.off()` on a torn-down editor
      // can no-op and leak the 'mount' listener across destroy/recreate
      // cycles. Check `Editor.isDestroyed`, not `editor.view?.isDestroyed`:
      // in TipTap v3 `editor.view` is a Proxy stub once the editor is destroyed
      // and reports `false`. The DOM listeners were attached to the (now-gone)
      // view's container, so they are released with it; on a live editor we
      // still run `listenerCleanup` to detach them.
      if (editor.isDestroyed) return
      editor.off('mount', attach)
      listenerCleanup?.()
    }
  }, [editor, handleKeyDown, handleBeforeInput])
}
