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
import { PluginKey } from '@tiptap/pm/state'

import { createPickerPlugin } from '@/editor/extensions/picker-plugin'
import type { PickerItem } from '@/editor/SuggestionList'
import { matchesSearchFolded } from '@/lib/fold-for-search'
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

/** The choices that hold the typed text, unless it is one of them already. */
function openChoices(choices: string[], typed: string): string[] {
  const text = typed.trim()
  if (choices.includes(text)) return []
  return text === '' ? choices : choices.filter((choice) => matchesSearchFolded(choice, text))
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
    return [
      createPickerPlugin({
        loggerComponent: 'PropertyPicker',
        displayName: t('editor.suggestion.propertyValues'),
        pluginKey: propertyChoicePluginKey,
        char: SEPARATOR,
        allowSpaces: true,
        allowedPrefixes: null,
        allow: ({ state, range }) => {
          const $from = state.doc.resolve(range.from)
          const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\n')
          const key = before.slice(before.lastIndexOf('\n') + 1).trim()
          choices = extensionOptions.choices(key)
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
      createPickerPlugin({
        loggerComponent: 'PropertyPicker',
        displayName: t('editor.suggestion.properties'),
        pluginKey: propertyPickerPluginKey,
        char: '::',
        // A name typed before its colons, `Status::`, is the property's own.
        allowedPrefixes: [' ', '\u00A0', '\n'],
        editor: this.editor,
        items: (query) => {
          // Loads the choices, so their list opens as soon as a key is picked.
          extensionOptions.choices(query)
          return extensionOptions.items(query)
        },
        command: ({ editor, range, props }) => {
          const item = props as PickerItem
          // Replace the :: trigger + query with `key:: `
          editor.chain().focus().deleteRange(range).insertContent(`${item.label}:: `).run()
          // Notify parent to create the property
          extensionOptions.onSelect?.(item, editor)
        },
      }),
    ]
  },
})
