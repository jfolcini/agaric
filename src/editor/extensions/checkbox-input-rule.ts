/**
 * TipTap extension: live checkbox syntax detection.
 *
 * Detects a typed checkbox of the shared alphabet (`[ ]` TODO, `[/]` DOING,
 * `[x]` / `[X]` DONE, `[-]` CANCELLED — `TASK_MARKER_TO_STATE`) at the start
 * of a block and immediately strips the syntax, calling the onCheckbox
 * callback to set the block's state. `[] ` is `[ ] `, as in Notion. `- [ ] ` and a bare
 * `[ ] ` mean the same thing, as they do in the Edit as Markdown buffer.
 *
 * A typed `- ` makes the block a bullet on its space (`ListStyleInputRule`), so
 * the bare rule reads the `[ ] ` that follows it; the task takes the style off. In
 * a quote or a later paragraph TipTap's `BulletList` rule wraps the `- ` in a list
 * instead: there the bare rule replaces a single, freshly-created item with a
 * paragraph holding the text that followed the trigger and fires onCheckbox.
 * Inside a real multi-item list the rule stays inert. The bulk-insert path
 * (`- [ ] ` matched in one shot, e.g. applyInputRules) still hits the direct
 * rule. Text that comes in one piece with the checkbox's space, as a phone's
 * keyboard sends it, stays after it.
 *
 * Ctrl+Z gives the checkbox back as text, and with it the state the block had (`onCheckbox(null)`)
 * and the list style the task took off (`onListStyle`).
 */

import { Extension, InputRule } from '@tiptap/core'
import { isHistoryTransaction } from '@tiptap/pm/history'
import type { Node as PMNode } from '@tiptap/pm/model'
import { type EditorState, TextSelection } from '@tiptap/pm/state'

import { listMarkerOf } from '@/editor/extensions/list-marker-decoration'
import { GivenByMarker, MarkerBefore } from '@/editor/extensions/typed-marker'
import type { ListStyle } from '@/lib/list-style'
import type { TodoState } from '@/lib/task-states'
import { taskStateFromMarker } from '@/lib/task-states'

export interface CheckboxInputRuleOptions {
  /** The typed state; `null` puts back the one the block had before it. */
  onCheckbox: ((state: TodoState | null) => void) | null
  onListStyle: ((style: ListStyle) => void) | null
}

/** A checkbox of the shared alphabet and its space; group 1 is the marker. */
const CHECKBOX = String.raw`\[([ xX/-]?)\] `
/** What came with it: not on Enter, whose text is `\n`. */
const REST = String.raw`[^\n]*$`

/** `- [ ] ` at the start of a textblock, typed or inserted in one go. */
const DIRECT_RE = new RegExp(`^- ${CHECKBOX}${REST}`)

/**
 * `[ ] ` at the start of a textblock: a bare checkbox at the block's start, or
 * the tail of a typed `- [ ] ` inside the bullet item BulletList's rule just
 * created.
 */
const BARE_RE = new RegExp(`^${CHECKBOX}${REST}`)

const STARTS_RE = new RegExp(`^(?:- )?${CHECKBOX}`)

/** Either, for page mode's rule (`page-tasks.ts`). */
export const TYPED_CHECKBOX_RE = new RegExp(`^(?:- )?${CHECKBOX}${REST}`)

/** How long the checkbox is that the textblock starts with before the caret, or 0. */
export function checkboxLength({ selection: { $from } }: EditorState): number {
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\uFFFC')
  return STARTS_RE.exec(before)?.[0].length ?? 0
}

/** Whether the block, a whole document, starts with a checkbox as text. */
function startsWithCheckbox(doc: PMNode): boolean {
  let text = doc.firstChild
  while (text && !text.isTextblock) text = text.firstChild
  return text !== null && STARTS_RE.test(text.textContent)
}

/** The document is its one block. */
const THE_BLOCK = ''

export const CheckboxInputRule = Extension.create<
  CheckboxInputRuleOptions,
  { before: MarkerBefore; given: GivenByMarker<{ state: TodoState | null; style: ListStyle }> }
>({
  name: 'checkboxInputRule',

  addOptions() {
    return { onCheckbox: null, onListStyle: null }
  },

  addStorage() {
    return {
      before: new MarkerBefore((state) => checkboxLength(state) > 0),
      given: new GivenByMarker(),
    }
  },

  addProseMirrorPlugins() {
    return [this.storage.before.plugin()]
  },

  addInputRules() {
    const { editor, storage } = this
    /** `checkboxLength`, or 0 for a checkbox that was there before the text just typed. */
    const typedLength = (state: EditorState): number =>
      storage.before.isIn(state, editor.state) ? 0 : checkboxLength(state)
    const fire = (match: RegExpMatchArray): void => {
      const todoState = taskStateFromMarker(match[1] || ' ')
      if (!todoState) return
      const { style } = listMarkerOf(editor.state)
      storage.given.give(THE_BLOCK, { state: null, style }, { state: todoState, style: 'none' })
      this.options.onCheckbox?.(todoState)
    }

    // Direct path: `- [ ] ` matched at the start of a textblock that was
    // NOT wrapped into a bullet list (bulk insert, or contexts without
    // BulletList). Strip the trigger and fire.
    const directRule = new InputRule({
      find: DIRECT_RE,
      handler: ({ state, range, match }) => {
        const length = typedLength(state)
        if (length === 0) return null
        state.tr.delete(range.from, range.from + length)
        fire(match)
        return undefined
      },
    })

    // Bare path: `[ ] ` at the start of the block's first textblock makes it
    // a task (X11), and typed inside the single bullet item BulletList just
    // created from `- ` replaces that one-item list with a paragraph
    // holding the text after the trigger, the cursor where it was in it. Returns
    // null — leaving the typed text intact — inside a real list, and anywhere
    // but the block's start (a table cell, a quote, a later paragraph).
    const bareRule = new InputRule({
      find: BARE_RE,
      handler: ({ state, range, match }) => {
        const { $from } = state.selection
        const length = typedLength(state)
        if (length === 0) return null
        const listItem = $from.node(-1)
        if (listItem?.type.name !== 'listItem') {
          if ($from.depth !== 1 || $from.index(0) !== 0) return null
          state.tr.delete(range.from, range.from + length)
          fire(match)
          return undefined
        }
        const list = $from.node(-2)
        if (list?.type.name !== 'bulletList' || list.childCount !== 1) return null
        // The one paragraph it becomes cannot hold a nested list.
        if (listItem.childCount !== 1) return null

        const paragraphType = state.schema.nodes['paragraph']
        if (!paragraphType) return null

        const listDepth = $from.depth - 2
        const from = $from.before(listDepth)
        const to = $from.after(listDepth)
        const text = $from.parent.content.cut(length)
        const caret = from + 1 + $from.parentOffset - length
        state.tr.replaceRangeWith(from, to, paragraphType.create(null, text))
        state.tr.setSelection(TextSelection.create(state.tr.doc, caret))
        fire(match)
        return undefined
      },
    })

    return [directRule, bareRule]
  },

  onTransaction({ transaction }) {
    const { given } = this.storage
    if (!transaction.docChanged) {
      // How `mount` empties the history: what this held was the last block's.
      if (isHistoryTransaction(transaction)) given.forget()
      return
    }
    for (const [, had] of given.changed(transaction, this.editor.state, startsWithCheckbox)) {
      this.options.onCheckbox?.(had.state)
      // Out of this dispatch, as `ListStyleInputRule`'s: the marker the write shows is one too.
      if (had.style !== 'none') queueMicrotask(() => this.options.onListStyle?.(had.style))
    }
  },
})
