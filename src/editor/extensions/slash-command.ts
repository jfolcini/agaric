/**
 * TipTap extension: / slash command picker.
 *
 * Intercepts the / keystroke at a block start or after whitespace and
 * opens a suggestion popup with available commands (TODO, DOING, DONE,
 * Date). A `/` mid-word (URLs, `6/15`, "and/or") does not trigger it
 * (`allowedPrefixes`, matching AtTagPicker).
 * On selection, delegates to the onCommand callback.
 *
 * Selection is always explicit: the command runs only on Enter or click
 * (handled by the Suggestion plugin / SuggestionList). There is no
 * silent auto-execute — matching Notion/Logseq behaviour.
 *
 * Follows the same pattern as AtTagPicker and BlockLinkPicker.
 */

import { type Editor, Extension } from '@tiptap/core'
import { PluginKey, TextSelection, type Transaction } from '@tiptap/pm/state'

import { createPickerPlugin } from '@/editor/extensions/picker-plugin'
import { createSuggestionRenderer } from '@/editor/suggestion-renderer'
import type { PickerItem } from '@/editor/SuggestionList'
import { t } from '@/lib/i18n'
import { isTabKey } from '@/lib/keyboard-config/keys'
import { commandName } from '@/lib/slash-commands'

export const slashCommandPluginKey = new PluginKey('slashCommand')

/**
 * The editors `openSlashPicker` has the menu open in, and how much text follows the caret there. The menu
 * stands in code too, which is turned into text there, and on letters that find nothing, or the ones
 * typed after it closed would go into the block.
 */
const openedByCommand = new WeakMap<Editor, number>()

/**
 * Open the slash picker on `query` without the user typing it (the
 * `turnIntoBlock` chord). The picker opens only for a `/` at a
 * textblock start or after whitespace (see `allowedPrefixes`), so the trigger
 * goes at the start of the caret's textblock, not at the caret. The caret goes
 * between two spaces after it: what is typed there narrows the list, `/turn quo`,
 * and glued to the block's first word, a caret moved into that word would
 * stretch the picker's range over it. When the picker closes, whatever is left
 * of the inserted text is deleted (after a pick, only the last space) and the caret
 * goes back, so the block text is left as it was.
 */
export function openSlashPicker(editor: Editor, query: string): void {
  // The key pressed again: a second trigger beside the first would take the block's text with it.
  if (openedByCommand.has(editor)) return
  const trigger = `/${query}  `
  const { from: caretBefore, $from } = editor.state.selection
  let from = $from.start()
  let to = from + trigger.length
  let caret = caretBefore + trigger.length
  // The block's own text and the second space.
  openedByCommand.set(editor, $from.parent.content.size + 1)
  editor
    .chain()
    .focus()
    .command(({ tr }) => {
      tr.insertText(trigger, from)
      tr.setSelection(TextSelection.create(tr.doc, to - 1))
      return true
    })
    .setMeta('addToHistory', false)
    .run()

  const onTransaction = ({ transaction }: { transaction: Transaction }) => {
    const { mapping } = transaction
    from = mapping.map(from)
    to = mapping.map(to)
    caret = mapping.map(caret)
    if (slashCommandPluginKey.getState(editor.state)?.active) return
    editor.off('transaction', onTransaction)
    openedByCommand.delete(editor)
    const tr = editor.state.tr.delete(from, to)
    tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(caret)))
    editor.view.dispatch(tr.setMeta('addToHistory', false))
  }
  editor.on('transaction', onTransaction)
}

/** The browser types a paragraph's last space as a no-break one. */
const plainSpaces = (text: string) => text.replaceAll('\u00A0', ' ')

/** For block mode's keys and commands, which load without the editor's code: on the editor they are handed. */
export interface SlashCommandStorage {
  /** {@link openSlashPicker} here, at once: a key pressed next narrows the list. */
  openPicker: (editor: Editor, query: string) => void
  /** Whether that menu is open: `Enter` and `Tab` are its own, with nothing to pick too. */
  isPickerOpen: (editor: Editor) => boolean
}

declare module '@tiptap/core' {
  interface Storage {
    /** Absent in an editor without the menu, a canvas card's. */
    slashCommand?: SlashCommandStorage
  }
}

export interface SlashCommandOptions {
  /** Return slash commands matching the query. Called on every keystroke after /. */
  items: (query: string) => PickerItem[] | Promise<PickerItem[]>
  /**
   * Execute the selected command. The active editor is NOT passed here:
   * production handlers obtain it independently (via `rovingEditor` in the
   * slash-command context), so an `editor` parameter would be dead.
   */
  onCommand: (item: PickerItem) => void
}

export const SlashCommand = Extension.create<SlashCommandOptions, SlashCommandStorage>({
  name: 'slashCommand',

  addOptions() {
    return {
      items: () => [],
      onCommand: () => {},
    }
  },

  addStorage() {
    return {
      openPicker: openSlashPicker,
      isPickerOpen: (editor) => openedByCommand.has(editor),
    }
  },

  // What is typed in the menu `openSlashPicker` opened is taken out again: an undo of it would only move the caret.
  dispatchTransaction({ transaction, next }) {
    if (openedByCommand.has(this.editor)) transaction.setMeta('addToHistory', false)
    next(transaction)
  },

  addProseMirrorPlugins() {
    const extensionOptions = this.options
    const editor = this.editor
    return [
      createPickerPlugin({
        loggerComponent: 'SlashCommand',
        displayName: t('editor.suggestion.slashCommands'),
        pluginKey: slashCommandPluginKey,
        char: '/',
        // Only open the slash menu when `/` is at the start of the
        // block or preceded by whitespace, matching AtTagPicker. Without
        // this guard the picker fired mid-word on any `/` (URLs, `6/15`,
        // "and/or"). ProseMirror normalises a trailing space inside a
        // paragraph to NBSP (`\u00A0`), so we accept it alongside the
        // regular space; `\n` covers a preceding hard break.
        allowedPrefixes: [' ', '\u00A0', '\n'],
        allowInCode: () => openedByCommand.has(editor),
        allowSpaces: true,
        // A name is typed as the menu shows it, `/heading 2`, or as its alias, `/turn quote`; other
        // text goes on past its space (`/ or`, `/date night`) or its second slash (`/usr/bin`)
        // without the menu.
        allow: ({ state, range }) => {
          const after = openedByCommand.get(editor)
          if (after !== undefined) return state.doc.resolve(range.to).end() - range.to >= after
          const typed = plainSpaces(state.doc.textBetween(range.from + 1, range.to)).toLowerCase()
          if (!/[\s/]/.test(typed)) return true
          const items = extensionOptions.items(typed)
          return (
            Array.isArray(items) &&
            items.some((item) =>
              [commandName(item), ...(item.aliases ?? [])].some((name) =>
                name.toLowerCase().startsWith(typed),
              ),
            )
          )
        },
        editor,
        items: (query) => extensionOptions.items(plainSpaces(query)),
        command: ({ editor: cmdEditor, range, props }) => {
          cmdEditor.chain().focus().deleteRange(range).run()
          extensionOptions.onCommand(props as PickerItem)
        },
        render: () => {
          const list = createSuggestionRenderer(
            t('editor.suggestion.slashCommands'),
            slashCommandPluginKey,
            '/',
          )
          return {
            ...list,
            onKeyDown: (props) => {
              if (list.onKeyDown(props)) return true
              const closes = props.event.key === 'Enter' || isTabKey(props.event)
              if (!closes || !openedByCommand.has(editor)) return false
              // Nothing is found to pick: the list goes, and the line is not split or moved.
              editor.view.dispatch(editor.state.tr.setMeta(slashCommandPluginKey, { exit: true }))
              return true
            },
          }
        },
      }),
    ]
  },
})
