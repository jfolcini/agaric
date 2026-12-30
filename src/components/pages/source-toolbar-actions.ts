/**
 * What *Edit as Markdown*'s toolbar and block menu do: the
 * block editor's toolbar buttons and block-menu rows, by id, each with the
 * text edit the buffer makes for it, or left out with the reason (D-c). The
 * parity test holds every id of the two to one or the other, so an action
 * added to the block editor fails it until the buffer answers for it.
 *
 * A toolbar action acts at the cursor, a block action on the block the cursor
 * is in, as the block editor's act on the focused block; the block menu's
 * rows act on the block the cursor was in when it opened.
 */

import type { Editor } from '@tiptap/core'
import type { Command } from '@tiptap/pm/state'

import type { BlockActions } from '@/components/block-tree/use-block-actions'
import type { BlockMenuActionId } from '@/components/editor/block-context-menu/types'
import { breakLine } from '@/editor/source-buffer'
import {
  cyclePriority,
  cycleTaskAt,
  dedentRange,
  deleteBlock,
  duplicateBlock,
  indentRange,
  insertTagTrigger,
  insertTrigger,
  MARK_SYNTAX,
  moveRange,
  type SourceBlock,
  turnInto,
} from '@/editor/source-buffer-blocks'

/** A dialog a toolbar action opens, which writes what is picked in it. */
export type SourceDialog = 'date' | 'due' | 'schedule' | 'emoji' | 'query'

export interface SourceToolbarContext {
  editor: Editor
  /** Runs `command` on the buffer, which keeps the focus. */
  run: (command: Command) => void
  /** The block the cursor is in. */
  block: SourceBlock | null
  openDialog: (dialog: SourceDialog) => void
  /** Cancel: the buffer's discard, asking first when it changed. */
  cancel: () => void
}

type SourceToolbarAction = (context: SourceToolbarContext) => void

/** The toolbar buttons the buffer shows, by id: what each does there. */
export const SOURCE_TOOLBAR_ACTIONS: Readonly<Record<string, SourceToolbarAction>> = {
  'toolbar.internalLink': ({ run }) => run(insertTrigger('[[', ']]')),
  'toolbar.insertBlockRef': ({ run }) => run(insertTrigger('((')),
  'toolbar.insertTag': ({ run }) => run(insertTagTrigger),
  'toolbar.insertQuery': ({ block, openDialog }) => {
    if (block !== null) openDialog('query')
  },
  'toolbar.emoji': ({ openDialog }) => openDialog('emoji'),
  'toolbar.newLine': ({ run }) => run(breakLine),
  'toolbar.cyclePriority': ({ block, run }) => {
    if (block !== null) run(cyclePriority(block))
  },
  'toolbar.insertDate': ({ openDialog }) => openDialog('date'),
  'toolbar.setDueDate': ({ block, openDialog }) => {
    if (block !== null) openDialog('due')
  },
  'toolbar.setScheduledDate': ({ block, openDialog }) => {
    if (block !== null) openDialog('schedule')
  },
  'toolbar.todoToggle': ({ block, run }) => {
    if (block !== null) run(cycleTaskAt(block.line))
  },
  'toolbar.undo': ({ editor }) => editor.chain().focus().undo().run(),
  'toolbar.redo': ({ editor }) => editor.chain().focus().redo().run(),
}

/**
 * The toolbar's popovers the buffer shows: Format's marks and Turn into's block
 * types with its own content, and the Date menu with its rows' actions above.
 */
export const SOURCE_TOOLBAR_MENUS: ReadonlySet<string> = new Set([
  'toolbar.format',
  'toolbar.turnInto',
  'toolbar.date',
])

/** Each of Format's marks as the markdown that wraps the selection. */
export const SOURCE_MARKS: Readonly<Record<string, readonly [open: string, close: string]>> = {
  'toolbar.bold': MARK_SYNTAX.bold,
  'toolbar.italic': MARK_SYNTAX.italic,
  'toolbar.code': MARK_SYNTAX.inlineCode,
  'toolbar.strikethrough': MARK_SYNTAX.strikethrough,
  'toolbar.highlight': MARK_SYNTAX.highlight,
  'toolbar.underline': MARK_SYNTAX.underline,
}

/** The toolbar buttons the buffer leaves out, each with why. */
export const SOURCE_TOOLBAR_EXCLUDED: Readonly<Record<string, string>> = {
  'toolbar.insertTable':
    'The grid inserts a table node; in the buffer a table is the `|` rows it reads as, typed as text.',
  'toolbar.attachFile':
    'It attaches to the saved block; the buffer has no way to show or undo an attachment.',
  'toolbar.tableOps': 'It acts on the table node the caret is in, and the buffer has none.',
  'toolbar.properties':
    'The drawer writes the saved block behind the buffer; there a property is its `key:: value` line.',
}

/** The block menu's rows the buffer shows. */
export const SOURCE_MENU_ROWS: ReadonlySet<BlockMenuActionId> = new Set<BlockMenuActionId>([
  'copyLink',
  'copyAs',
  'copyBlockRef',
  'copyPageRef',
  'cycleTodo',
  'cyclePriority',
  'clearPriority',
  'turnInto',
  'moveArrange',
  'indent',
  'dedent',
  'moveUp',
  'moveDown',
  'duplicate',
  'delete',
])

/** The block menu's rows the buffer leaves out, each with why. */
export const SOURCE_MENU_EXCLUDED: Readonly<Partial<Record<BlockMenuActionId, string>>> = {
  select: 'It starts a selection of blocks; the buffer selects text.',
  openInNewTab:
    'It opens the page link the menu was opened on; the buffer’s links are text and its menu opens from the toolbar.',
  openInSidePane:
    'It opens the page link the menu was opened on; the buffer’s links are text and its menu opens from the toolbar.',
  openLink:
    'It opens the link the menu was opened on; the buffer’s links are text and its menu opens from the toolbar.',
  copyUrl: 'It copies the link the menu was opened on, which the buffer’s menu never is.',
  copyPageLink: 'It copies the page link the menu was opened on, which the buffer’s menu never is.',
  cut: 'The buffer is text: its lines are selected and cut as text.',
  copy: 'The buffer is text: its lines are selected and copied as text.',
  paste: 'It pastes blocks after the saved block, behind the buffer; there text is pasted.',
  copyBlockContent: 'The buffer is the block’s Markdown: select its lines and copy them.',
  copyPlainText: 'It copies the saved block, not what the buffer holds.',
  copyMarkdown: 'The buffer is the block’s Markdown: select its lines and copy them.',
  share: 'It shares the saved block, not what the buffer holds.',
  dueDate: 'The toolbar’s *Date* menu writes it as the block’s `due_date:: value` line.',
  setTodo: 'It sets a task state on selected blocks; the buffer selects text, not blocks.',
  insertEmoji: 'The toolbar this menu opens from has its own emoji button.',
  merge:
    'Backspace at the start of a line is the buffer’s merge: it joins the line to the one above, keeping that block.',
  moveToPage: 'It moves saved blocks; the buffer’s lines are cut and pasted into the other page.',
  collapse: 'Folding hides a block’s children in the tree; the buffer shows every line.',
  zoomIn: 'Zoom shows one block’s subtree in the tree; the buffer is the whole page.',
  history: 'It lists the saved block’s versions, and restoring one would write behind the buffer.',
  properties:
    'The drawer writes the saved block behind the buffer; there a property is its `key:: value` line.',
}

/** The rows the menu shows for `block`: a block the save has yet to create has no reference to copy. */
export function sourceMenuRows(block: SourceBlock): ReadonlySet<BlockMenuActionId> {
  if (block.id !== null) return SOURCE_MENU_ROWS
  return new Set([...SOURCE_MENU_ROWS].filter((id) => id !== 'copyBlockRef' && id !== 'copyLink'))
}

/**
 * The block menu's actions on `block`, as the block editor's act on theirs:
 * indent and dedent take its children with it, as the move keys do, and a
 * top-level block has nowhere to dedent to.
 */
export function sourceBlockActions(
  run: (command: Command) => void,
  block: SourceBlock,
): BlockActions {
  return {
    onToggleTodo: () => run(cycleTaskAt(block.line)),
    onTogglePriority: (_id, next) => run(cyclePriority(block, next)),
    onTurnInto: (_id, type, calloutType) => run(turnInto(block, type, calloutType)),
    onIndent: () => run(indentRange(block.line, block.line)),
    onDedent: () => run(dedentRange(block.line, block.line)),
    onMoveUp: () => run(moveRange(block.line, block.line, -1)),
    onMoveDown: () => run(moveRange(block.line, block.line, 1)),
    onDuplicate: () => run(duplicateBlock(block)),
    onDelete: () => run(deleteBlock(block)),
  }
}
