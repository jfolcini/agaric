/**
 * TipTap extension: [[ block-link picker (page autocomplete).
 *
 * Two ways to insert a block link:
 * 1. **Picker** — Type [[ to open the suggestion popup, select from list.
 * 2. **Input rule** — Type [[text]] (with closing brackets) to auto-resolve.
 *    If an exact-match page exists, links to it. Otherwise creates it.
 *
 * Both resolve to ULID, never writing [[title]] to storage. A `|label` after
 * the name is stored on the link unless it is the page's own title,
 * and a `#anchor` names the page titled with the whole text when one exists,
 * else the page before the `#`: typing `[[Page#Heading]]` never creates
 * `Page#Heading`. A page titled with the text up to a later `|`, or with
 * all of it, wins over the first `|`: `[[A | B]]` links `A | B`.
 *
 * Typed as `![[` (Obsidian's embed syntax) in an otherwise empty paragraph,
 * the same popup writes the pick as the embed `{{embed [[ULID]]}}` rather
 * than as a link, and so does a whole `![[text]]` typed there.
 *
 * An anchor kept when the page before its `#` is linked, typed whole or picked,
 * names a block of that page through `findAnchor`: `[[Page#Heading]]` and
 * `[[Page#^ULID]]` store the block ref `((ULID))`, or the embed
 * `{{embed ((ULID))}}`, and so does `[[#Heading]]` for the editor's own page.
 * An anchor that names no block links the page, and `[[#Heading]]` stays text.
 *
 * A `#` after a page's name in the popup lists that page's headings
 * (`searchHeadings`), and a pick refs the heading's block.
 */

import { type Content, type Editor, Extension, InputRule, type Range } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { PluginKey } from '@tiptap/pm/state'
import { Calendar } from 'lucide-react'

import { outsideUnclosedCode } from '@/editor/extensions/code-context'
import {
  createPickerPlugin,
  resolveAndInsertPickerToken,
  resolveRangeToPickerToken,
} from '@/editor/extensions/picker-plugin'
import { storableLinkLabel } from '@/editor/markdown-common'
import { PAGE_BLOCK } from '@/editor/page-mode/page-block-name'
import type { PickerItem } from '@/editor/SuggestionList'
import { displayPageTitle } from '@/lib/date-utils'
import { EMBED_TOKEN_PREFIX } from '@/lib/embed-token'
import { t } from '@/lib/i18n'
import { type LinkReading, linkBodyReadings, nameKey } from '@/lib/name-tokens'
import { compareUtf8Bytes } from '@/lib/sqlite-collation'
import { linkedDays } from '@/lib/typed-day'

export const blockLinkPickerPluginKey = new PluginKey('blockLinkPicker')

export interface BlockLinkPickerOptions {
  /** Return pages/blocks matching the query. Called on every keystroke after [[. */
  items: (query: string) => PickerItem[] | Promise<PickerItem[]>
  /** Create a new page with the given title. Returns the new block's ULID. */
  onCreate?: ((label: string) => Promise<string>) | undefined
  /**
   * The block an `anchor` (a heading's text or `^ULID`) names on page
   * `pageId`, or on the editor's own page when `pageId` is undefined.
   * Without it an anchor is dropped and the page is linked.
   */
  findAnchor?:
    | ((pageId: string | undefined, anchor: string) => Promise<string | undefined>)
    | undefined
  /** The headings holding `text` on page `pageId`, or on the editor's own page when undefined. */
  searchHeadings?: SearchHeadings | undefined
}

export type SearchHeadings = (pageId: string | undefined, text: string) => Promise<PickerItem[]>

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    blockLinkPicker: {
      resolveBlockLinkFromSelection: () => ReturnType
    }
  }
}

/**
 * The page `[[text]]` names among `items`, by the one rule the backend applies:
 * the title whose `nameKey` (trimmed, case-insensitive, NFC) is
 * `text`'s, else the alias whose `aliasText` keys so, else `undefined`, which
 * creates the page; where several pages hold the name, the lowest id does,
 * however `text` is spelled. Titles are compared whole, namespace
 * included (`item.title`), so typing an existing namespaced title creates no
 * twin; prefix-only alias hits (`[[my]]` for alias `my-alias`) never resolve.
 */
export function matchBlockLinkItem(items: PickerItem[], text: string): PickerItem | undefined {
  const pages = items.filter((item) => !item.isCreate && !item.isAlias)
  const lowest = (found: PickerItem[]) => found.toSorted((a, b) => compareUtf8Bytes(a.id, b.id))[0]
  const key = nameKey(text)
  return (
    lowest(pages.filter((item) => nameKey(item.title ?? item.label) === key)) ??
    lowest(
      items.filter(
        (item) => !item.isCreate && item.aliasText !== undefined && nameKey(item.aliasText) === key,
      ),
    )
  )
}

/**
 * The rows for `query`, with the journal day it names (`tomorrow`, `fri`) ahead
 * of all but a page of that very name. A day without a page yet is a create
 * item whose `title` is the page to make. A day without its year (`nov 20`) is
 * the next to come and, where it has a page, the last that went by, the nearer first.
 */
export async function itemsWithTypedDay(
  items: BlockLinkPickerOptions['items'],
  query: string,
): Promise<PickerItem[]> {
  const [day, before] = linkedDays(query)
  if (day === undefined) return items(query)
  const pageOf = async (title: string) => (await items(title)).find((item) => item.title === title)
  const [found, ofDay, ofBefore] = await Promise.all([
    items(query),
    pageOf(day),
    before === undefined ? undefined : pageOf(before),
  ])
  const dayItem = ofDay ?? {
    id: '__create_day__',
    label: displayPageTitle(day),
    title: day,
    icon: Calendar,
    isCreate: true,
  }
  const away = (title: string) => Math.abs(new Date(title).getTime() - Date.now())
  const days = ofBefore === undefined ? [dayItem] : [dayItem, ofBefore]
  days.sort((a, b) => away(a.title ?? '') - away(b.title ?? ''))
  const others = found.filter((item) => !days.some((shown) => shown.id === item.id))
  const named = matchBlockLinkItem(others, query)
  return [
    ...(named === undefined ? [] : [named]),
    ...days,
    ...others.filter((item) => item !== named),
  ]
}

/**
 * The popup's rows for `query`. Up to a `#` they are the pages. After it, they
 * are the headings of the page before it (the one of that name, else the first
 * found) or, with nothing before it, of the editor's own page, else pages. The
 * page itself follows until a heading's text is typed, and stands alone when
 * none holds it. A page whose title holds the `#` comes first.
 */
export async function linkItems(
  { items, searchHeadings }: Pick<BlockLinkPickerOptions, 'items' | 'searchHeadings'>,
  query: string,
): Promise<PickerItem[]> {
  const base = parseTypedLink(query)?.base
  const name = (query.split('|', 1)[0] ?? '').trim()
  const hash = name.indexOf('#')
  if (hash < 0 || searchHeadings === undefined) return itemsWithTypedDay(items, base ?? query)
  const text = name.slice(hash + 1).trim()
  if (base === undefined) {
    const own = await searchHeadings(undefined, text)
    return own.length > 0 ? own : itemsWithTypedDay(items, query)
  }
  const pages = await itemsWithTypedDay(items, base)
  // With the create item on top, the pages below it only hold the letters of the name.
  const found = pages[0]?.id === '__create__' ? undefined : pages.find((item) => !item.isCreate)
  const page = matchBlockLinkItem(pages, base) ?? found
  if (page === undefined) return pages
  const titled = pages.filter((item) => nameKey(item.title ?? item.label).includes(nameKey(name)))
  const headings = await searchHeadings(page.id, text)
  for (const item of headings) item.breadcrumb = page.label
  const withPage = (text === '' || headings.length === 0) && !titled.includes(page)
  return [...titled, ...headings, ...(withPage ? [page] : [])]
}

/** What a typed `[[…]]` body means (#5160 D9, D10). */
export interface TypedLink {
  /** The text before the first `|` and then before its first `#`, trimmed: the page it creates. */
  base: string
  /** The trimmed text after the first `|`, when there is one. */
  label: string | undefined
}

/**
 * Split a typed link body into its base and label; `null` for an anchor-only
 * `[[#heading]]`, which names no page.
 */
export function parseTypedLink(inner: string): TypedLink | null {
  const pipe = inner.indexOf('|')
  const name = (pipe < 0 ? inner : inner.slice(0, pipe)).trim()
  const label = pipe < 0 ? undefined : inner.slice(pipe + 1).trim() || undefined
  const hash = name.indexOf('#')
  const base = hash < 0 ? name : name.slice(0, hash).trim()
  if (base === '') return null
  return { base, label }
}

/**
 * The page an anchored link `name` falls back to: the text before
 * its first `#` when an anchor holding no `|` follows it, else `''`.
 */
function anchorBase(name: string): string {
  const hash = name.indexOf('#')
  return hash < 0 || name.slice(hash + 1).includes('|') ? '' : name.slice(0, hash).trim()
}

/**
 * The anchor an anchored link `name` keeps once {@link anchorBase} names its
 * page: the text after its first `#`; none when that is empty.
 */
function anchorOf(name: string): string | undefined {
  return name.slice(name.indexOf('#') + 1) || undefined
}

/** The anchor of an anchor-only `[[#anchor]]` body, which names no page. */
function ownPageAnchor(body: string): string | undefined {
  const pipe = body.indexOf('|')
  const name = (pipe < 0 ? body : body.slice(0, pipe)).trim()
  return name.startsWith('#') ? anchorOf(name) : undefined
}

/** Whether `name` names the picked `item` as {@link matchBlockLinkItem} compares. */
function namesItem(item: PickerItem, name: string): boolean {
  return name !== '' && matchBlockLinkItem([item], name) === item
}

/** The first of the typed `body`'s readings that names `item`, whole or before an anchor. */
function pickedReading(item: PickerItem, body: string): LinkReading | undefined {
  return linkBodyReadings(body).find(
    (reading) => namesItem(item, reading.name) || namesItem(item, anchorBase(reading.name)),
  )
}

/**
 * The label a picked `item` keeps from the typed `body`: the
 * text after the first of the body's readings that names the item as
 * {@link matchBlockLinkItem} compares, by its whole name or, as the input
 * rule reads it, the name before an anchor; none for the whole body, else the
 * text after the first `|`; never the item's own title.
 */
export function pickedLinkLabel(item: PickerItem, body: string): string | undefined {
  const label = (pickedReading(item, body) ?? linkBodyReadings(body).at(-1))?.label
  return label === (item.title ?? item.label) ? undefined : label
}

/**
 * The anchor a picked `item` keeps from the typed `body`: that of the
 * first reading naming the item by the name before its anchor, not whole.
 */
function pickedLinkAnchor(item: PickerItem, body: string): string | undefined {
  const reading = pickedReading(item, body)
  return reading === undefined || namesItem(item, reading.name) ? undefined : anchorOf(reading.name)
}

/**
 * The `block_link` node for `id`, labelled unless the label is empty or the
 * target's `title`, which the chip shows anyway and follows through renames.
 */
export function blockLinkNode(
  id: string,
  label: string | undefined,
  title: string | undefined,
): Record<string, unknown> {
  const stored = storableLinkLabel(label)
  return stored && stored !== title
    ? { type: 'block_link', attrs: { id, label: stored } }
    : { type: 'block_link', attrs: { id } }
}

/** The ref of block `id`, `((id))`, or its embed `{{embed ((id))}}`. */
function blockRefContent(id: string, embed: boolean): Content {
  const ref = { type: 'block_ref', attrs: { id } }
  return embed
    ? [{ type: 'text', text: EMBED_TOKEN_PREFIX }, ref, { type: 'text', text: '}}' }]
    : ref
}

/** The embed of page `id`, `{{embed [[id]]}}`; the link stays a node so it serializes bare. */
function pageEmbedContent(id: string): Content {
  return [
    { type: 'text', text: EMBED_TOKEN_PREFIX },
    { type: 'block_link', attrs: { id } },
    { type: 'text', text: '}}' },
  ]
}

/**
 * Whether the `!` at `bang` before a `[[` link typed up to `to` makes it an
 * embed: only when the embed will be its block's whole content, the one place
 * an embed renders, which is the whole text of a plain paragraph alone in the
 * block (block mode's doc, a page block in page mode). Elsewhere (`Hello![[`,
 * `\![[`, a heading, quote, list item, task or second paragraph) the `!` stays
 * text before a link. An embed keeps no label, which `{{embed [[ULID]]}}` has
 * no room for.
 */
function embedsAt(doc: PMNode, bang: number, to: number): boolean {
  if (doc.textBetween(bang, bang + 1) !== '!') return false
  const $bang = doc.resolve(bang)
  const paragraph = $bang.parent
  const block = $bang.node($bang.depth - 1)
  return (
    paragraph.type.name === 'paragraph' &&
    paragraph.attrs['todoState'] == null &&
    (block.type.name === 'doc' || block.type.name === PAGE_BLOCK) &&
    block.childCount === 1 &&
    $bang.parentOffset === 0 &&
    to === $bang.end()
  )
}

/**
 * A typed `[[…]]` (`text`, over `range`): whether it embeds, and the text its
 * token replaces. A `!` that makes no embed stays text before the link.
 */
function typedLinkIn(
  doc: PMNode,
  range: Range,
  text: string,
): { embed: boolean; range: Range; typed: string } {
  const bang = text.startsWith('!')
  const embed = bang && embedsAt(doc, range.from, range.to)
  const from = bang && !embed ? range.from + 1 : range.from
  return { embed, range: { from, to: range.to }, typed: text.slice(from - range.from) }
}

/** The link body typed after the popup's `[[` trigger over `range`, or `null` when unreadable. */
function typedBodyAt(editor: Editor, range: { from: number; to: number }): string | null {
  try {
    return editor.state.doc.textBetween(range.from, range.to).replace(/^\[\[/, '')
  } catch {
    // A range the document no longer holds.
    return null
  }
}

/**
 * The page a link name names among the `items` it is searched for: the
 * page titled with the whole name, else, when an anchor holding no `|` follows
 * its first `#`, the page before the `#`, with that anchor, which is never
 * minted into a title (N6).
 */
async function findTypedName(
  options: BlockLinkPickerOptions,
  name: string,
): Promise<{ item: PickerItem | undefined; anchor?: string | undefined }> {
  const whole = matchBlockLinkItem(await options.items(name), name)
  const base = anchorBase(name)
  if (whole !== undefined || base === '') return { item: whole }
  return { item: matchBlockLinkItem(await options.items(base), base), anchor: anchorOf(name) }
}

export const BlockLinkPicker = Extension.create<BlockLinkPickerOptions>({
  name: 'blockLinkPicker',

  addOptions() {
    return {
      items: () => [],
      onCreate: undefined,
      findAnchor: undefined,
      searchHeadings: undefined,
    }
  },

  addCommands() {
    const extensionOptions = this.options
    return {
      resolveBlockLinkFromSelection:
        () =>
        ({ editor, chain }) => {
          const { from, to } = editor.state.selection
          if (from === to) return false

          const selectedText = editor.state.doc.textBetween(from, to).trim()
          if (!selectedText) return false

          // The selection is prose, not link syntax: its whole text names the
          // page, so no `#` or `|` in it is read as an anchor or a label.
          resolveRangeToPickerToken(
            {
              editor,
              text: selectedText,
              range: { from, to },
              items: extensionOptions.items,
              matchItem: matchBlockLinkItem,
              tokenFor: (id) => blockLinkNode(id, undefined, undefined),
              onCreate: extensionOptions.onCreate,
              loggerComponent: 'BlockLinkPicker',
              errorMessage: 'resolveBlockLinkFromSelection failed, falling back to plain text',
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
      // Match [[text]] — auto-resolve to a block link on typing the closing ]]
      // — unless a `#` makes it the tag `#[[text]]`. A `!` before
      // it is matched too, to make the link an embed where `embedsAt` holds. An
      // earlier `[[` left open is not this link's: it can be a pick still loading.
      outsideUnclosedCode(
        new InputRule({
          find: /(?<!#)!?\[\[((?:(?!\[\[)[^\]])+)\]\]$/,
          handler: ({ state, range, match }) => {
            const body = match[1] ?? ''
            const link = parseTypedLink(body)
            const { findAnchor } = extensionOptions

            if (!link) {
              // `[[#anchor]]` names a block of this editor's page, else stays text.
              const anchor = ownPageAnchor(body)
              if (anchor === undefined || !findAnchor) return
              const { embed, ...taken } = typedLinkIn(state.doc, range, match[0])
              void resolveAndInsertPickerToken({
                editor,
                text: anchor,
                ...taken,
                items: async () => {
                  const block = await findAnchor(undefined, anchor)
                  return block === undefined ? [] : [{ id: block, label: anchor }]
                },
                matchItem: (blocks) => blocks[0],
                tokenFor: (id) => blockRefContent(id, embed),
                loggerComponent: 'BlockLinkPicker',
                errorMessage:
                  'Failed to resolve an anchor via input rule, falling back to plain text',
              })
              return
            }

            const { embed, ...taken } = typedLinkIn(state.doc, range, match[0])

            // The first of the body's readings that names a page wins, with that
            // reading's label and the block its anchor names; with none, the
            // first-`|` split creates its base.
            let found: PickerItem | undefined
            let label: string | undefined
            let block: string | undefined
            void resolveAndInsertPickerToken({
              editor,
              text: link.base,
              ...taken,
              items: async () => {
                for (const reading of linkBodyReadings(body)) {
                  const named = await findTypedName(extensionOptions, reading.name)
                  found = named.item
                  label = reading.label
                  if (found && named.anchor !== undefined) {
                    block = await findAnchor?.(found.id, named.anchor)
                  }
                  if (found !== undefined) break
                }
                return found ? [found] : []
              },
              matchItem: () => found,
              tokenFor: (id, item) => {
                if (block !== undefined) return blockRefContent(block, embed)
                return embed
                  ? pageEmbedContent(id)
                  : blockLinkNode(id, label, item ? (item.title ?? item.label) : link.base)
              },
              onCreate: extensionOptions.onCreate,
              loggerComponent: 'BlockLinkPicker',
              errorMessage:
                'Failed to resolve block link via input rule, falling back to plain text',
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
        loggerComponent: 'BlockLinkPicker',
        displayName: t('editor.suggestion.blockLinks'),
        pluginKey: blockLinkPickerPluginKey,
        char: '[[',
        allowedPrefixes: null,
        allowSpaces: true,
        // `#[[` starts a tag, not a page link.
        allow: ({ state, range }) => state.doc.textBetween(range.from - 1, range.from) !== '#',
        editor: this.editor,
        items: (query) => linkItems(extensionOptions, query),
        command: ({ editor, range, props }) => {
          const item = props as PickerItem
          const body = typedBodyAt(editor, range)
          const typed = body === null ? null : parseTypedLink(body)
          // An embed takes the `!` with it.
          const embed = embedsAt(editor.state.doc, range.from - 1, range.to)
          const replaced = embed ? { from: range.from - 1, to: range.to } : range
          const anchor = body === null ? undefined : pickedLinkAnchor(item, body)
          const { findAnchor } = extensionOptions
          if (item.isBlock) {
            editor
              .chain()
              .focus()
              .deleteRange(replaced)
              .insertContent(blockRefContent(item.id, embed))
              .run()
          } else if (item.isCreate && extensionOptions.onCreate) {
            const label = item.title ?? typed?.base ?? item.label
            resolveRangeToPickerToken({
              editor,
              range: replaced,
              text: label,
              onCreate: extensionOptions.onCreate,
              tokenFor: (id) =>
                embed ? pageEmbedContent(id) : blockLinkNode(id, typed?.label, label),
              loggerComponent: 'BlockLinkPicker',
              errorMessage: 'Failed to create page for block link',
            })
          } else if (anchor !== undefined && findAnchor) {
            // The block the anchor names on the picked page, else the page.
            const label = pickedLinkLabel(item, body ?? '')
            let block: string | undefined
            resolveRangeToPickerToken({
              editor,
              text: item.label,
              range: replaced,
              items: async () => {
                block = await findAnchor(item.id, anchor)
                return [item]
              },
              matchItem: () => item,
              tokenFor: (id) => {
                if (block !== undefined) return blockRefContent(block, embed)
                return embed
                  ? pageEmbedContent(id)
                  : blockLinkNode(id, label, item.title ?? item.label)
              },
              loggerComponent: 'BlockLinkPicker',
              errorMessage: 'Failed to resolve a picked anchor, falling back to plain text',
            })
          } else if (embed) {
            editor
              .chain()
              .focus()
              .deleteRange(replaced)
              .insertContent(pageEmbedContent(item.id))
              .run()
          } else {
            const label = body === null ? undefined : pickedLinkLabel(item, body)
            editor.chain().focus().deleteRange(range).insertBlockLink(item.id, label).run()
          }
        },
      }),
    ]
  },
})
