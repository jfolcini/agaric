/**
 * TipTap extension: :: property picker (property name autocomplete).
 *
 * Intercepts the :: keystroke and opens a suggestion popup with
 * existing property names. On selection, inserts `key:: ` text and
 * calls the onSelect callback (a no-op today — see BlockTree).
 * The user types the value after the inserted text; the save-time
 * parser (`useBlockFlush` → `inline-property-parse.ts`) commits the
 * `key:: value` line to the property system when the block flushes.
 *
 * Follows the same pattern as AtTagPicker, BlockLinkPicker, and SlashCommand.
 */

import type { Editor } from '@tiptap/core'
import { Extension } from '@tiptap/core'
import { PluginKey } from '@tiptap/pm/state'

import { createPickerPlugin } from '@/editor/extensions/picker-plugin'
import type { PickerItem } from '@/editor/SuggestionList'
import { t } from '@/lib/i18n'

export const propertyPickerPluginKey = new PluginKey('propertyPicker')

export interface PropertyPickerOptions {
  /** Return property keys matching the query. Called on every keystroke after ::. */
  items: (query: string) => PickerItem[] | Promise<PickerItem[]>
  /** Called when a property is selected from the picker. */
  onSelect?: ((item: PickerItem, editor: Editor) => void) | undefined
}

export const PropertyPicker = Extension.create<PropertyPickerOptions>({
  name: 'propertyPicker',

  addOptions() {
    return {
      items: () => [],
      onSelect: undefined,
    }
  },

  addProseMirrorPlugins() {
    const extensionOptions = this.options
    return [
      createPickerPlugin({
        loggerComponent: 'PropertyPicker',
        displayName: t('editor.suggestion.properties'),
        pluginKey: propertyPickerPluginKey,
        char: '::',
        // A name typed before its colons, `Status::`, is the property's own.
        allowedPrefixes: [' ', '\u00A0', '\n'],
        editor: this.editor,
        items: (query) => extensionOptions.items(query),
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
