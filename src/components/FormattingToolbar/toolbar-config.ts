/**
 * Toolbar button configuration arrays extracted from FormattingToolbar.
 *
 * Each `create*` factory returns a `ToolbarButtonConfig[]` ready to
 * be consumed by `ToolbarButtonGroup`.  Factories that need editor
 * interaction accept an `Editor` parameter; pure-event configs are
 * plain functions with no parameters.
 */

import type { Editor } from '@tiptap/react'
import type { LucideIcon } from 'lucide-react'
import {
  AtSign,
  Bold,
  CalendarDays,
  CheckSquare,
  Code,
  CornerDownLeft,
  FileSymlink,
  Highlighter,
  IndentDecrease,
  IndentIncrease,
  Italic,
  ListFilter,
  Paperclip,
  Parentheses,
  Redo2,
  Settings2,
  Smile,
  Strikethrough,
  Underline,
  Undo2,
} from 'lucide-react'

import { DATE_ICONS } from '@/lib/date-icons'
import { dispatchBlockCommand } from '@/stores/block-command-bus'

// ── Shared constants ────────────────────────────────────────────────────

/** The frame of an editor bubble menu. */
export const bubbleMenuClass =
  'z-50 flex items-center gap-0.5 rounded-md border border-border bg-popover px-1 py-0.5 shadow-(--shadow-floating) animate-in fade-in-0 zoom-in-95 duration-fast ease-smooth'

/** Languages available in the code block language selector popover. */
export const CODE_LANGUAGES = [
  'javascript',
  'typescript',
  'python',
  'rust',
  'bash',
  'sql',
  'html',
  'css',
  'json',
  'go',
  'java',
  'c',
  'cpp',
  'ruby',
  'markdown',
  'yaml',
  'toml',
] as const

/** Short display labels shown on the toolbar button when a code block language is active. */
export const LANG_SHORT: Record<string, string> = {
  javascript: 'JS',
  typescript: 'TS',
  python: 'PY',
  rust: 'RS',
  bash: 'SH',
  sql: 'SQL',
  html: 'HTML',
  css: 'CSS',
  json: 'JSON',
  go: 'GO',
  java: 'JA',
  c: 'C',
  cpp: 'C++',
  ruby: 'RB',
  markdown: 'MD',
  yaml: 'YML',
  toml: 'TOML',
}

// ── Types ───────────────────────────────────────────────────────────────

export interface ToolbarButtonConfig {
  icon: LucideIcon
  label: string
  tip: string
  activeKey?: string
  disabledWhenFalse?: string
  action: () => void
  /**
   * Overflow priority used by `useToolbarOverflow` (Layer B).
   * Higher = stays visible longer under width pressure. 100 = always visible,
   * 30 = drops first. Optional; defaults to 0 (drops first) when unset.
   * Applied only to buttons rendered inside the always-visible toolbar; the
   * mark toggles fed into `SelectionBubbleMenu` ignore this field.
   */
  priority?: number
}

// ── Factory functions ───────────────────────────────────────────────────

/** Each mark and its key in `markToggleState` for whether it can be toggled. */
const MARKS = {
  bold: 'canBold',
  italic: 'canItalic',
  code: 'canCode',
  strike: 'canStrike',
  highlight: 'canHighlight',
  underline: 'canUnderline',
}

/**
 * What `createMarkToggles`' buttons show at the selection: each mark on or off, and whether its
 * toggle does anything there, as in code only code does. All off for an editor not there yet.
 */
export function markToggleState(editor: Editor | null): Record<string, boolean> {
  return Object.fromEntries(
    Object.entries(MARKS).flatMap(([mark, can]) => [
      [mark, editor?.isActive(mark) ?? false],
      [can, editor?.can().toggleMark(mark) ?? false],
    ]),
  )
}

export function createMarkToggles(editor: Editor): ToolbarButtonConfig[] {
  return [
    {
      icon: Bold,
      label: 'toolbar.bold',
      tip: 'toolbar.boldTip',
      activeKey: 'bold',
      disabledWhenFalse: 'canBold',
      action: () => editor.chain().focus().toggleBold().run(),
    },
    {
      icon: Italic,
      label: 'toolbar.italic',
      tip: 'toolbar.italicTip',
      activeKey: 'italic',
      disabledWhenFalse: 'canItalic',
      action: () => editor.chain().focus().toggleItalic().run(),
    },
    {
      icon: Code,
      label: 'toolbar.code',
      tip: 'toolbar.codeTip',
      activeKey: 'code',
      disabledWhenFalse: 'canCode',
      action: () => editor.chain().focus().toggleCode().run(),
    },
    {
      icon: Strikethrough,
      label: 'toolbar.strikethrough',
      tip: 'toolbar.strikethroughTip',
      activeKey: 'strike',
      disabledWhenFalse: 'canStrike',
      action: () => editor.chain().focus().toggleStrike().run(),
    },
    {
      icon: Highlighter,
      label: 'toolbar.highlight',
      tip: 'toolbar.highlightTip',
      activeKey: 'highlight',
      disabledWhenFalse: 'canHighlight',
      action: () => editor.chain().focus().toggleHighlight().run(),
    },
    {
      // Underline. Takes the bubble menu to 7 marks + Link,
      // within the ≤8-button calm-UI ceiling the issue adopts.
      icon: Underline,
      label: 'toolbar.underline',
      tip: 'toolbar.underlineTip',
      activeKey: 'underline',
      disabledWhenFalse: 'canUnderline',
      action: () => editor.chain().focus().toggleUnderline().run(),
    },
  ]
}

/**
 * Mark-toggle button label key → keyboard-config shortcut id. Shared by
 * `FormatMenu`, `SelectionBubbleMenu` and the toolbar (`TOOLBAR_SHORTCUT_IDS`)
 * so the mark-toggle surfaces can never surface divergent shortcut hints.
 */
export const MARK_TOGGLE_SHORTCUT_IDS: Record<string, string> = {
  'toolbar.bold': 'bold',
  'toolbar.italic': 'italic',
  'toolbar.underline': 'underline',
  'toolbar.code': 'inlineCode',
  'toolbar.strikethrough': 'strikethrough',
  'toolbar.highlight': 'highlight',
}

export function createRefsAndBlocks(editor: Editor): ToolbarButtonConfig[] {
  return [
    {
      icon: FileSymlink,
      label: 'toolbar.internalLink',
      tip: 'toolbar.pageLinkTip',
      priority: 60,
      action: () => {
        const { from, to } = editor.state.selection
        if (from !== to) {
          editor.commands.resolveBlockLinkFromSelection()
        } else {
          editor.chain().focus().insertContent('[[').run()
        }
      },
    },
    {
      // Block-ref creation parity. Mirrors the page-link button
      // above: resolve a selection into a `((ref))`, or insert the `((`
      // trigger to open the BlockRefPicker when there's no selection.
      icon: Parentheses,
      label: 'toolbar.insertBlockRef',
      tip: 'toolbar.blockRefTip',
      priority: 60,
      action: () => {
        const { from, to } = editor.state.selection
        if (from !== to) {
          editor.commands.resolveBlockRefFromSelection()
        } else {
          editor.chain().focus().insertContent('((').run()
        }
      },
    },
    {
      icon: AtSign,
      label: 'toolbar.insertTag',
      tip: 'toolbar.tagTip',
      priority: 60,
      action: () => {
        // The AtTagPicker extension only opens the suggestion popup when
        // `@` is preceded by whitespace or is at the start of a block
        // (`allowedPrefixes: [' ', '\u00A0', '\n']` — see `at-tag-picker.ts`).
        // Inserting a bare `@` mid-text would therefore type the glyph
        // without triggering the picker, which is surprising for a button
        // labelled via t('toolbar.insertTag'). Prepend a space when the previous char
        // isn't already a valid prefix so clicking the button reliably
        // opens the picker regardless of caret position.
        const { from } = editor.state.selection
        const prev = from > 0 ? editor.state.doc.textBetween(from - 1, from) : ''
        const needsSpace = prev !== '' && prev !== ' ' && prev !== '\u00A0' && prev !== '\n'
        editor
          .chain()
          .focus()
          .insertContent(needsSpace ? ' @' : '@')
          .run()
      },
    },
    {
      // Embed a live query block. Opens the visual query builder for
      // the focused block (one click), the mouse-first twin of the `/query`
      // slash command and the `{{` picker. Distinct ListFilter icon (not the
      // search magnifier) to signal "embedded query view", not find-in-notes.
      // Long-tail insert: low priority so it overflows before high-frequency
      // structure buttons under width pressure.
      icon: ListFilter,
      label: 'toolbar.insertQuery',
      tip: 'toolbar.queryTip',
      priority: 30,
      action: () => dispatchBlockCommand('OPEN_QUERY_BUILDER'),
    },
    {
      // Open the browse-grid emoji picker (the mouse-first twin of the
      // `:` typeahead and the `/emoji` slash command). Routes through the
      // focus-keyed block bus so the dialog targets the focused block and
      // inserts at its caret. Long-tail insert: low priority so it overflows
      // before high-frequency structure buttons under width pressure.
      icon: Smile,
      label: 'toolbar.emoji',
      tip: 'toolbar.emojiTip',
      priority: 40,
      action: () => dispatchBlockCommand('OPEN_EMOJI_PICKER'),
    },
  ]
}

/** The *Turn into* button's, which others rank around. */
export const TURN_INTO_PRIORITY = 94

/**
 * Group 1, the structural inserts. The block-type transforms
 * (ordered list / divider / callout) into the "Turn into" popover; the table
 * picker and the contextual table-ops trigger are wired in `items.ts`.
 */
export function createStructureButtons(editor: Editor): ToolbarButtonConfig[] {
  return [
    {
      // A line break inside the block, the Shift+Enter action for
      // virtual keyboards, which have no Shift+Enter. Above Turn into so it
      // survives the overflow collapse at phone width, where it is the only
      // way to type one.
      icon: CornerDownLeft,
      label: 'toolbar.newLine',
      tip: 'toolbar.newLineTip',
      priority: 95,
      action: () => editor.chain().focus().setHardBreak().run(),
    },
    {
      // The one way to a photo or a file on a phone, but for typing `/attach`: it has no drop.
      icon: Paperclip,
      label: 'toolbar.attachFile',
      tip: 'toolbar.attachFileTip',
      priority: 45,
      action: () => dispatchBlockCommand('ATTACH_FILE'),
    },
  ]
}

/**
 * Indent and Outdent, on touch only: a phone's keyboard has no Tab, and
 * indenting is an outliner's most frequent structural action. Ranked just below
 * the TODO toggle (80), so a bar with room for only some of them keeps TODO, but
 * above it and Turn into beside a Block actions button, whose menu holds
 * those: a phone 320 px wide then has room for the two, not for one of them.
 */
export function createIndentButtons(
  onIndent: () => void,
  onOutdent: () => void,
  hasBlockMenu = false,
): ToolbarButtonConfig[] {
  const priority = hasBlockMenu ? 95 : 78
  return [
    {
      icon: IndentIncrease,
      label: 'toolbar.indent',
      tip: 'toolbar.indentTip',
      priority,
      action: onIndent,
    },
    {
      icon: IndentDecrease,
      label: 'toolbar.outdent',
      tip: 'toolbar.outdentTip',
      priority,
      action: onOutdent,
    },
  ]
}

/**
 * The Date menu's rows (`renderDateMenu`): one toolbar button for the three. The
 * menu ranks as its rows do. Each row has a slash twin (`/date`, `/due`,
 * `/scheduled`), so it is long-tail on the bar: the TODO toggle (80) and
 * priority cycle (75) outlast it.
 */
export function createDateButtons(): ToolbarButtonConfig[] {
  return [
    {
      icon: CalendarDays,
      label: 'toolbar.insertDate',
      tip: 'toolbar.insertDateTip',
      priority: 40,
      action: () => dispatchBlockCommand('OPEN_DATE_PICKER'),
    },
    {
      icon: DATE_ICONS.due,
      label: 'toolbar.setDueDate',
      tip: 'toolbar.dueDateTip',
      priority: 40,
      action: () => dispatchBlockCommand('OPEN_DUE_DATE_PICKER'),
    },
    {
      icon: DATE_ICONS.scheduled,
      label: 'toolbar.setScheduledDate',
      tip: 'toolbar.scheduledDateTip',
      priority: 40,
      action: () => dispatchBlockCommand('OPEN_SCHEDULED_DATE_PICKER'),
    },
  ]
}

/**
 * The Task group's own buttons: the state toggle leads it, Properties ends it, and
 * `buildToolbarItems` sets the priority cycle and the Date menu between them. Beside a
 * Block actions button the toggle ranks just above Turn into: one tap against a menu.
 */
export function createTaskButtons(hasBlockMenu = false): ToolbarButtonConfig[] {
  return [
    {
      icon: CheckSquare,
      label: 'toolbar.todoToggle',
      tip: 'toolbar.todoToggleTip',
      priority: hasBlockMenu ? TURN_INTO_PRIORITY + 0.5 : 80,
      action: () => dispatchBlockCommand('TOGGLE_TODO_STATE'),
    },
    {
      icon: Settings2,
      label: 'toolbar.properties',
      tip: 'toolbar.propertiesTip',
      priority: 40,
      action: () => dispatchBlockCommand('OPEN_BLOCK_PROPERTIES'),
    },
  ]
}

/**
 * Undo and Redo never leave the bar with a fine pointer. On touch they
 * give way to the TODO toggle, the page link and the tag (60), and to Indent and
 * Outdent: the bar holds a handful of 44 px buttons, and More starts with them.
 */
export function createHistoryButtons(editor: Editor, touch = false): ToolbarButtonConfig[] {
  const priority = touch ? 55 : 100
  return [
    {
      icon: Undo2,
      label: 'toolbar.undo',
      tip: 'toolbar.undoTip',
      disabledWhenFalse: 'canUndo',
      priority,
      action: () => editor.chain().focus().undo().run(),
    },
    {
      icon: Redo2,
      label: 'toolbar.redo',
      tip: 'toolbar.redoTip',
      disabledWhenFalse: 'canRedo',
      priority,
      action: () => editor.chain().focus().redo().run(),
    },
  ]
}
