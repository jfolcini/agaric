/**
 * TipTap extension: :: property picker (property name, then value autocomplete).
 *
 * Intercepts the :: keystroke and opens a suggestion popup with
 * existing property names. On selection, inserts `key:: ` text and
 * calls the onSelect callback (a no-op today — see BlockTree).
 * The user types the value after the inserted text; the save-time
 * parser (`useBlockFlush` → `inline-property-parse.ts`) commits the
 * `key:: value` line to the property system when the block flushes.
 *
 * After `key:: ` a second list offers the values of a property with fixed
 * choices. It stands only while a choice holds what is typed, so any other
 * value, and `Enter` after a whole one, are typed as without it.
 *
 * Follows the same pattern as AtTagPicker, BlockLinkPicker, and SlashCommand.
 */

import type { Editor } from '@tiptap/core'
import { Extension } from '@tiptap/core'
import { type EditorState, PluginKey } from '@tiptap/pm/state'
import { matchSorter, rankings } from 'match-sorter'

import { createPickerPlugin } from '@/editor/extensions/picker-plugin'
import type { PickerItem } from '@/editor/SuggestionList'
import { t } from '@/lib/i18n'

export const propertyPickerPluginKey = new PluginKey('propertyPicker')
export const propertyChoicePluginKey = new PluginKey('propertyChoice')

/** What stands between a key and its value. */
const SEPARATOR = ':: '

export interface PropertyPickerOptions {
  /** Return property keys matching the query. Called on every keystroke after ::. */
  items: (query: string) => PickerItem[] | Promise<PickerItem[]>
  /** Called when a property is selected from the picker. */
  onSelect?: ((item: PickerItem, editor: Editor) => void) | undefined
  /** The values a property is chosen from; none for one that takes any value, or not loaded yet. */
  choices: (key: string) => string[]
}

/** The choices that hold the typed text, a whole one and one it begins first, unless it is one already. */
function openChoices(choices: string[], typed: string): string[] {
  const text = typed.trim()
  if (choices.includes(text)) return []
  return matchSorter(choices, text, {
    threshold: rankings.CONTAINS,
    baseSort: (a, b) => a.index - b.index,
  })
}

/** The part of the line of `pos` before it. */
function lineBefore(state: EditorState, pos: number): string {
  const { parent, parentOffset } = state.doc.resolve(pos)
  const text = parent.textBetween(0, parentOffset, undefined, '\n')
  return text.slice(text.lastIndexOf('\n') + 1)
}

/** Whether nothing follows `pos` on its line. */
function endsLine(state: EditorState, pos: number): boolean {
  const { parent, parentOffset } = state.doc.resolve(pos)
  return /^(?:\n|$)/.test(parent.textBetween(parentOffset, parent.content.size, undefined, '\n'))
}

export const PropertyPicker = Extension.create<PropertyPickerOptions>({
  name: 'propertyPicker',

  addOptions() {
    return {
      items: () => [],
      onSelect: undefined,
      choices: () => [],
    }
  },

  addProseMirrorPlugins() {
    const extensionOptions = this.options
    let choices: string[] = []
    let startsLine = false
    return [
      createPickerPlugin({
        loggerComponent: 'PropertyPicker',
        displayName: t('editor.suggestion.properties'),
        pluginKey: propertyPickerPluginKey,
        char: '::',
        // A name typed before its colons, `Status::`, is the property's own.
        allowedPrefixes: [' ', '\u00A0', '\n'],
        allow: ({ state, range }) => {
          startsLine = lineBefore(state, range.from).trim() === ''
          return true
        },
        editor: this.editor,
        items: async (query) => {
          // Loads the choices, so their list opens as soon as a key is picked.
          extensionOptions.choices(query)
          const makes = startsLine
          // `::before` in a sentence: a line that starts with other words sets no property.
          return (await extensionOptions.items(query)).filter((item) => makes || !item.isCreate)
        },
        command: ({ editor, range, props }) => {
          const item = props as PickerItem
          // Replace the :: trigger + query with `key:: `
          editor.chain().focus().deleteRange(range).insertContent(`${item.label}:: `).run()
          // Notify parent to create the property
          extensionOptions.onSelect?.(item, editor)
        },
      }),
      createPickerPlugin({
        loggerComponent: 'PropertyPicker',
        displayName: t('editor.suggestion.propertyValues'),
        pluginKey: propertyChoicePluginKey,
        char: SEPARATOR,
        allowSpaces: true,
        allowedPrefixes: null,
        allow: ({ state, range }) => {
          if (!endsLine(state, range.to)) return false
          choices = extensionOptions.choices(lineBefore(state, range.from).trim())
          const typed = state.doc.textBetween(range.from + SEPARATOR.length, range.to)
          return openChoices(choices, typed).length > 0
        },
        editor: this.editor,
        items: (query) => openChoices(choices, query).map((value) => ({ id: value, label: value })),
        command: ({ editor, range, props }) => {
          const { label } = props as PickerItem
          const typed = { from: range.from + SEPARATOR.length, to: range.to }
          editor
            .chain()
            .focus()
            .deleteRange(typed)
            .insertContent({ type: 'text', text: label })
            .run()
        },
      }),
    ]
  },
})
