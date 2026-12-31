/**
 * Page mode's extensions: block mode's own content, chips and pickers
 * (`contentExtensions`, the same list the roving editor builds from), under
 * page mode's document, ids and keys. Block mode's slash menu and `::` and
 * `{{` pickers come with `commands`, which runs a picked command on the
 * caret's block (`page-slash-commands.tsx`); the `:` emoji picker and
 * the `{{query` hint come always. Markdown text pasted comes in as the blocks
 * block mode's paste makes, list items with their styles (`page-paste.ts`);
 * text naming a page or holding a foreign form goes to `blockPath`. A task
 * marker, typed or pasted, stays text until the caret leaves its block, which then
 * takes the task state (`page-tasks.ts`). The stock `- ` and `1. ` rules,
 * which make an in-block list, are off: page mode's own make the block a
 * bullet or numbered block, as block mode's list-style rule does
 * (`page-lists.ts`). In page mode the document owns text and structure. With
 * the *Show Markdown syntax around the cursor* setting on, block mode's reveal
 * draws the syntax around the caret here too (`MarkdownReveal`). A collapsed
 * block hides the deeper blocks after it, a collapsed heading its section too
 * (`page-collapse.ts`), and the grip on the block under the pointer drags it
 * with them (`page-drag.ts`).
 */

import type { Extensions } from '@tiptap/core'
import { Placeholder, type PlaceholderOptions } from '@tiptap/extensions'

import { DropMark } from '@/editor/extensions/drop-mark'
import { EmojiPicker } from '@/editor/extensions/emoji-picker'
import { MarkdownReveal } from '@/editor/extensions/markdown-reveal'
import { PropertyPicker } from '@/editor/extensions/property-picker'
import { QueryHint } from '@/editor/extensions/query-hint'
import { QueryPicker } from '@/editor/extensions/query-picker'
import { SlashCommand } from '@/editor/extensions/slash-command'
import { PageBlockKeys } from '@/editor/page-mode/page-block-actions'
import { PageBlockFocus } from '@/editor/page-mode/page-block-focus'
import { PageBlockIds } from '@/editor/page-mode/page-block-ids'
import { PageCollapse } from '@/editor/page-mode/page-collapse'
import { pageCopy } from '@/editor/page-mode/page-copy'
import { PageDividerRule } from '@/editor/page-mode/page-divider'
import { PageBlock, PageDocument } from '@/editor/page-mode/page-document'
import { PageDrag } from '@/editor/page-mode/page-drag'
import { PageKeys, type PageKeysOptions } from '@/editor/page-mode/page-keys'
import { type PageListSource, pageListKeys } from '@/editor/page-mode/page-lists'
import { type BlockPathPaste, PagePaste } from '@/editor/page-mode/page-paste'
import { PageRenderedKeys } from '@/editor/page-mode/page-rendered'
import { type PageTaskSource, pageTasks } from '@/editor/page-mode/page-tasks'
import type { PickerItem } from '@/editor/SuggestionList'
import {
  type ContentExtensionOptions,
  contentExtensions,
  embedTargets,
} from '@/editor/use-roving-editor'
import type { PropertyChoices } from '@/lib/property-fit'
import type { TodoState } from '@/lib/task-states'
import { KIND_KEYS } from '@/stores/empty-block-cleanup'

/** Block mode's slash menu and `::` picker, and what runs a picked command. */
export interface PageCommandPickers {
  searchSlashCommands: (query: string) => PickerItem[]
  /** Run the `/` menu's pick, or the `{{` picker's query, as block mode's dispatch does. */
  onSlashCommand: (item: PickerItem) => void
  searchPropertyKeys: (query: string) => Promise<PickerItem[]>
  /** The fixed values of a property, offered after its `key:: `. */
  propertyChoices: (key: string) => PropertyChoices
}

export interface PageModeExtensionOptions extends Omit<ContentExtensionOptions, 'listInputRules'> {
  /** Shown in the empty block the cursor is in. */
  placeholder: PlaceholderOptions['placeholder']
  /** Mints a new block's id; a test passes a deterministic one. */
  mintId?: () => string
  /** The page whose collapsed blocks (block mode's layout) the document hides and saves; none keeps them in memory. */
  pageId?: string
  /** The blocks' task states, drawn as block mode's checkbox; none, or no `lists`, draws none. */
  tasks?: PageTaskSource
  /** The blocks' list styles, drawn as block mode's marker, with its list keys; none draws none. */
  lists?: PageListSource
  /** The `/` menu and the `::` and `{{` pickers; none offers them. */
  commands?: PageCommandPickers
  /** Takes a paste only block mode's block path reads (`page-paste.ts`); none keeps it here. */
  blockPath?: (paste: BlockPathPaste) => void
}

export function pageModeExtensions(options: PageModeExtensionOptions): Extensions {
  const content = contentExtensions({ ...options, listInputRules: false })
  return [
    PageDocument,
    ...(options.tasks === undefined || options.lists === undefined
      ? [PageBlock]
      : pageTasks(options.tasks, options.lists.lists)),
    ...content.text,
    ...content.lists,
    ...content.blocks,
    ...content.inline,
    ...content.chips,
    // Where block mode places them, behind the other pickers and ahead of
    // `PageRenderedKeys`, so an open menu keeps its arrows.
    ...(options.commands === undefined ? [] : commandPickers(options, options.commands)),
    EmojiPicker,
    // Ahead of `PageKeys`' Tab: the hint takes Tab only while it shows.
    QueryHint.extend({ priority: 1001 }),
    PagePaste.configure({
      lists: options.lists,
      todoStateOf: (id) => (options.tasks?.blockOf(id)?.todo_state ?? null) as TodoState | null,
      blockPath: options.blockPath,
    }),
    ...pageCopy(options.lists, options.tasks),
    PageBlockIds.configure(options.mintId === undefined ? {} : { mintId: options.mintId }),
    PageKeys.configure({
      onNavigate: options.onNavigate,
      carries: options.tasks && carriesOf(options.tasks, options.lists),
    }),
    PageDividerRule,
    PageBlockKeys.configure(options.tasks ? { duplicate: options.tasks.duplicate } : {}),
    PageRenderedKeys,
    ...(options.lists === undefined ? [] : [pageListKeys(options.lists)]),
    // After `pageListKeys` and at its priority: among equals the one registered
    // last acts first, and a marker before the caret takes Backspace before the
    // list key and the block join do.
    MarkdownReveal,
    PageBlockFocus,
    PageCollapse.configure({ pageId: options.pageId ?? null }),
    PageDrag,
    DropMark,
    // Block mode's placeholder, on the empty paragraph the cursor is in.
    Placeholder.configure({
      placeholder: options.placeholder,
      includeChildren: true,
      emptyNodeClass: 'is-editor-empty',
    }),
  ]
}

/** What a block carries besides its text, for `PageKeys`. */
function carriesOf(
  tasks: PageTaskSource,
  lists: PageListSource | undefined,
): PageKeysOptions['carries'] {
  return (id, withKind) => {
    const block = tasks.blockOf(id)
    return (
      [block?.priority, block?.due_date, block?.scheduled_date].some((value) => value != null) ||
      tasks.propertiesOf(id).some(({ key }) => !KIND_KEYS.has(key)) ||
      tasks.attachmentsOf(id).length > 0 ||
      tasks.tagsOf(id).length > 0 ||
      tasks.refCountOf(id) > 0 ||
      (withKind && (block?.todo_state != null || (lists?.lists.styleOf(id) ?? 'none') !== 'none'))
    )
  }
}

function commandPickers(options: PageModeExtensionOptions, commands: PageCommandPickers) {
  return [
    SlashCommand.configure({
      items: commands.searchSlashCommands,
      onCommand: commands.onSlashCommand,
    }),
    // Its pick is the `key:: ` text, which becomes the property once the caret leaves the block.
    PropertyPicker.configure({
      items: commands.searchPropertyKeys,
      choices: commands.propertyChoices,
    }),
    QueryPicker.configure({
      onCommand: commands.onSlashCommand,
      embedItems: (query: string) =>
        embedTargets(query, options.searchPages, options.searchBlockRefs),
    }),
  ]
}
