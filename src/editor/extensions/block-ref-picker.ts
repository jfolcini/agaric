/**
 * TipTap extension: (( block-ref picker (block autocomplete).
 *
 * Three ways to insert a block reference:
 * 1. **Picker** — Type (( to open the suggestion popup, select from list.
 * 2. **Input rule** — Type ((text)) (with closing parens) to auto-resolve
 *    when an exact-match block exists, or as ((ULID)), a copied reference typed
 *    out. On no match the typed ((text)) stays.
 * 3. **Command** — `resolveBlockRefFromSelection` resolves the current
 *    selection to a block_ref via the same exact-match rule.
 *
 * All paths resolve to ULID — never writes ((content)) to storage, only ((ULID)).
 */

import { Extension, InputRule } from '@tiptap/core'
import { PluginKey } from '@tiptap/pm/state'

import { outsideUnclosedCode } from '@/editor/extensions/code-context'
import {
  createPickerPlugin,
  resolveAndInsertPickerToken,
  resolveRangeToPickerToken,
} from '@/editor/extensions/picker-plugin'
import { ULID_RE } from '@/editor/markdown-common'
import type { PickerItem } from '@/editor/SuggestionList'
import { t } from '@/lib/i18n'

export const blockRefPickerPluginKey = new PluginKey('blockRefPicker')

export interface BlockRefPickerOptions {
  /** Return blocks matching the query. Called on every keystroke after ((. */
  items: (query: string) => PickerItem[] | Promise<PickerItem[]>
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    blockRefPicker: {
      resolveBlockRefFromSelection: () => ReturnType
    }
  }
}

/** Exact-match predicate for the BlockRef resolve paths (label only, no alias). */
function matchBlockRefItem(items: PickerItem[], text: string): PickerItem | undefined {
  const lower = text.toLowerCase()
  return items.find((item) => !item.isCreate && item.label.toLowerCase() === lower)
}

export const BlockRefPicker = Extension.create<BlockRefPickerOptions>({
  name: 'blockRefPicker',

  addOptions() {
    return {
      items: () => [],
    }
  },

  addCommands() {
    const extensionOptions = this.options
    return {
      resolveBlockRefFromSelection:
        () =>
        ({ editor, chain }) => {
          const { from, to } = editor.state.selection
          if (from === to) return false

          const selectedText = editor.state.doc.textBetween(from, to).trim()
          if (!selectedText) return false

          // No `onCreate` — block refs reference existing blocks only (unlike
          // block links, which can create pages).
          resolveRangeToPickerToken(
            {
              editor,
              text: selectedText,
              range: { from, to },
              items: extensionOptions.items,
              matchItem: matchBlockRefItem,
              tokenFor: (id) => ({ type: 'block_ref', attrs: { id } }),
              loggerComponent: 'BlockRefPicker',
              errorMessage: 'resolveBlockRefFromSelection failed, falling back to plain text',
            },
            chain,
          )
          return true
        },
    }
  },

  addInputRules() {
    const extensionOptions = this.options
    const editor = this.editor
    return [
      // Match ((text)) — auto-resolve to a block ref on typing the closing )).
      // An earlier `((` left open is not this ref's: it can be a pick still loading.
      outsideUnclosedCode(
        new InputRule({
          find: /\(\(((?:(?!\(\()[^)])+)\)\)$/,
          handler: ({ range, match }) => {
            const innerText = (match[1] ?? '').trim()
            if (!innerText) return

            // The document is left to the keystroke; the lookup replaces the text.
            void resolveAndInsertPickerToken({
              editor,
              text: innerText,
              typed: match[0],
              range,
              items: ULID_RE.test(innerText)
                ? () => [{ id: innerText, label: innerText }]
                : extensionOptions.items,
              matchItem: matchBlockRefItem,
              tokenFor: (id) => ({ type: 'block_ref', attrs: { id } }),
              loggerComponent: 'BlockRefPicker',
              errorMessage:
                'Failed to resolve block ref via input rule, falling back to plain text',
            })
          },
        }),
      ),
    ]
  },

  addProseMirrorPlugins() {
    const extensionOptions = this.options
    return [
      createPickerPlugin({
        loggerComponent: 'BlockRefPicker',
        displayName: t('editor.suggestion.blockReferences'),
        pluginKey: blockRefPickerPluginKey,
        char: '((',
        allowSpaces: true,
        allowedPrefixes: null,
        editor: this.editor,
        items: (query) => extensionOptions.items(query),
        command: ({ editor, range, props }) => {
          const item = props as PickerItem
          editor.chain().focus().deleteRange(range).insertBlockRef(item.id).run()
        },
      }),
    ]
  },
})
