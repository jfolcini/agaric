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
 * choices, and a property that holds several offers the rest after each comma.
 * It stands only while a choice holds what is typed, so any other
 * value, and `Enter` after a whole one, are typed as without it.
 *
 * Follows the same pattern as AtTagPicker, BlockLinkPicker, and SlashCommand.
 */

import type { Editor } from '@tiptap/core'
import { Extension } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { type EditorState, PluginKey } from '@tiptap/pm/state'
import { matchSorter, rankings } from 'match-sorter'

import { createPickerPlugin } from '@/editor/extensions/picker-plugin'
import { serialize } from '@/editor/markdown-serializer'
import type { PickerItem } from '@/editor/SuggestionList'
import { t } from '@/lib/i18n'
import { NO_CHOICES, type PropertyChoices } from '@/lib/property-fit'
import { joinListItems, splitListItems } from '@/lib/property-list'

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
  choices: (key: string) => PropertyChoices
}

/** Whether a line that ends in `value` saves it as it stands: `_later` would be stored `\\_later`. */
function savesAsTyped(value: string): boolean {
  const text = `key:: ${value}`
  return (
    serialize({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    }) === text
  )
}

/** Where the value being typed starts in `typed`: in a list, after the last comma that ends an item. */
function valueStart(typed: string, multiple: boolean): number {
  if (!multiple) return 0
  let comma = typed.lastIndexOf(',')
  // One in quotes or brackets takes what follows it into its item.
  while (comma > 0 && splitListItems(`${typed.slice(0, comma)},x`).at(-1) !== 'x')
    comma = typed.lastIndexOf(',', comma - 1)
  return comma + 1
}

/**
 * The choices that hold the typed text, a whole one and one it begins first, unless it is one
 * already; in a list, those not in it yet.
 */
function openChoices({ values, multiple }: PropertyChoices, typed: string): string[] {
  const start = valueStart(typed, multiple)
  const text = typed.slice(start).trim()
  const taken = multiple ? splitListItems(typed.slice(0, start)) : []
  const written = values
    .filter((value) => !taken.includes(value))
    .map((value) => (multiple ? joinListItems([value]) : value))
  if (written.includes(text)) return []
  return matchSorter(written.filter(savesAsTyped), text, {
    threshold: rankings.CONTAINS,
    baseSort: (a, b) => a.index - b.index,
  })
}

/** A chip, which is no part of a key, stands in the text as one character. */
const leafText = (node: PMNode): string => (node.type.name === 'hardBreak' ? '\n' : '\uFFFC')

/** The part of the line of `pos` before it. */
function lineBefore(state: EditorState, pos: number): string {
  const { parent, parentOffset } = state.doc.resolve(pos)
  const text = parent.textBetween(0, parentOffset, undefined, leafText)
  return text.slice(text.lastIndexOf('\n') + 1)
}

/** Whether nothing follows `pos` on its line. */
function endsLine(state: EditorState, pos: number): boolean {
  const { parent, parentOffset } = state.doc.resolve(pos)
  return /^(?:\n|$)/.test(
    parent.textBetween(parentOffset, parent.content.size, undefined, leafText),
  )
}

/** Close the list a picked choice's own sign has opened: `@home` is a value, not the start of a tag. */
function closeOpened({ state, view }: Editor): void {
  const { tr } = state
  for (const plugin of state.plugins)
    if (plugin.getState(state)?.active === true) tr.setMeta(plugin, { exit: true })
  view.dispatch(tr.setMeta('addToHistory', false))
}

export const PropertyPicker = Extension.create<PropertyPickerOptions>({
  name: 'propertyPicker',

  addOptions() {
    return {
      items: () => [],
      onSelect: undefined,
      choices: () => NO_CHOICES,
    }
  },

  addProseMirrorPlugins() {
    const extensionOptions = this.options
    let choices = NO_CHOICES
    return [
      createPickerPlugin({
        loggerComponent: 'PropertyPicker',
        displayName: t('editor.suggestion.properties'),
        pluginKey: propertyPickerPluginKey,
        char: '::',
        // A name typed before its colons, `Status::`, is the property's own.
        allowedPrefixes: [' ', '\u00A0', '\n'],
        // `::before` in a sentence: a line that starts with other words sets no property.
        allow: ({ state, range }) => lineBefore(state, range.from).trim() === '',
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
          const from = range.from + SEPARATOR.length
          const start = valueStart(editor.state.doc.textBetween(from, range.to), choices.multiple)
          editor
            .chain()
            .focus()
            .deleteRange({ from: from + start, to: range.to })
            .insertContent({ type: 'text', text: start === 0 ? label : ` ${label}` })
            .run()
          closeOpened(editor)
        },
      }),
    ]
  },
})
