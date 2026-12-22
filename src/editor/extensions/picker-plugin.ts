/**
 * Shared `addProseMirrorPlugins()` shell for the 5 picker extensions
 * (AtTagPicker, BlockLinkPicker, BlockRefPicker, SlashCommand,
 * PropertyPicker). Captures the duplicated `Suggestion(...)` boilerplate:
 *   - the items try/catch + logger.warn wrapper
 *   - the createSuggestionRenderer(displayName, pluginKey) wiring
 *   - the editor / pluginKey / char passthrough
 *
 * Per-picker variations (allowSpaces, allowedPrefixes, command body,
 * optional render override for slash-command's auto-execute timer) are
 * passed through cfg without defaulting — preserving each picker's
 * existing behaviour byte-equivalently.
 */

import type { ChainedCommands, Content, Editor, Range } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import type { PluginKey, Transaction } from '@tiptap/pm/state'
import { Suggestion, type SuggestionOptions } from '@tiptap/suggestion'

import { createSuggestionRenderer } from '@/editor/suggestion-renderer'
import type { PickerItem } from '@/editor/SuggestionList'
import { logger } from '@/lib/logger'

export interface PickerPluginConfig {
  /** Component name passed to `logger.warn` (e.g. 'BlockLinkPicker'). */
  loggerComponent: string
  /** Display name shown in the suggestion popup header (e.g. 'Page links'). */
  displayName: string
  /** Plugin key used by both Suggestion and the renderer. */
  pluginKey: PluginKey
  /** Trigger character(s) — '@', '[[', '((', '/', '::'. */
  char: string
  /** Whether the suggestion popup allows spaces in queries. Omit to use the TipTap default (false). */
  allowSpaces?: boolean
  /** Explicit allowedPrefixes list. Omit to use the TipTap default ([' ']). */
  allowedPrefixes?: string[] | null
  /**
   * Optional gate deciding whether a match should open the popup at all.
   * Omit to use the TipTap default (always allow). Used by the emoji `:`
   * picker to require `:` + ≥2 word-chars so it stays dormant for a bare
   * `:`, a trailing `: `, and the `::` property trigger.
   */
  allow?: SuggestionOptions<PickerItem>['allow']
  /** Editor reference (passed via this.editor at the call site). */
  editor: Editor
  /** Items callback wrapped by the helper with try/catch + logger.warn. */
  items: (query: string) => PickerItem[] | Promise<PickerItem[]>
  /** Picker-specific command body (insertion logic). */
  command: NonNullable<SuggestionOptions<PickerItem>['command']>
  /**
   * Optional render override. When omitted, the helper provides
   * `() => createSuggestionRenderer(displayName, pluginKey)`.
   * SlashCommand passes a custom render that wraps the base renderer
   * with auto-execute timer logic.
   */
  render?: SuggestionOptions<PickerItem>['render']
}

export function createPickerPlugin(cfg: PickerPluginConfig) {
  return Suggestion<PickerItem>({
    editor: cfg.editor,
    pluginKey: cfg.pluginKey,
    char: cfg.char,
    ...(cfg.allowSpaces !== undefined ? { allowSpaces: cfg.allowSpaces } : {}),
    ...(cfg.allowedPrefixes !== undefined ? { allowedPrefixes: cfg.allowedPrefixes } : {}),
    // Text already being made a token opens no picker, though it still reads as one's query.
    allow: (props) => !isPending(cfg.editor, props.range) && (cfg.allow?.(props) ?? true),
    items: async ({ query }) => {
      try {
        return await cfg.items(query)
      } catch (err) {
        logger.warn(cfg.loggerComponent, 'items callback failed, returning empty', { query }, err)
        return []
      }
    },
    command: cfg.command,
    render:
      cfg.render ?? (() => createSuggestionRenderer(cfg.displayName, cfg.pluginKey, cfg.char)),
  })
}

// Text on its way to being a token.
//
// A typed `[[Name]]`, `#name` or `((text))`, and the name of a page or tag
// being created, stays in the document as typed until its lookup answers and
// the token takes its place. Whatever saves or splits the block meanwhile then
// has the text, and an answer that brings no token leaves it as it is.
//
// The roving editor is a singleton: switching blocks swaps the document
// in-place (`replaceDocSilently`), so an offset taken before the lookup can
// point into another block when it answers. It is mapped through every
// transaction instead, and the token lands only where the typed text still is.

interface PendingText {
  /** Where the text starts; `null` once it was deleted across, as a block switch does. */
  from: number | null
  readonly size: number
}

const pendingTexts = new WeakMap<Editor, Set<PendingText>>()

function isPending(editor: Editor, range: Range): boolean {
  return [...(pendingTexts.get(editor) ?? [])].some(
    ({ from, size }) => from !== null && range.from < from + size && range.to > from,
  )
}

function trackPendingText(editor: Editor, range: Range) {
  const pending: PendingText = { from: range.from, size: range.to - range.from }
  const texts = pendingTexts.get(editor) ?? new Set()
  pendingTexts.set(editor, texts.add(pending))
  const onTransaction = ({ transaction }: { transaction: Transaction }) => {
    if (pending.from === null) return
    const mapped = transaction.mapping.mapResult(pending.from)
    pending.from = mapped.deletedAcross ? null : mapped.pos
  }
  editor.on('transaction', onTransaction)
  return {
    pending,
    stop: () => {
      editor.off('transaction', onTransaction)
      texts.delete(pending)
    },
  }
}

export interface ResolveAndInsertPickerTokenOptions {
  /** Live editor reference. */
  editor: Editor
  /** The name searched for and created (e.g. `myTag`, `My Page`). */
  text: string
  /** The text the token replaces, e.g. `[[My Page|label]]`. */
  typed: string
  /** Where `typed` is, or will be once an input rule's keystroke lands. */
  range: Range
  /** Async items lookup; none creates `text` at once. */
  items?: (query: string) => PickerItem[] | Promise<PickerItem[]>
  /**
   * Per-picker exact-match predicate. Returns the matched item; `undefined`
   * when nothing matches (create, when the picker can).
   */
  matchItem?: (items: PickerItem[], text: string) => PickerItem | undefined
  /**
   * Builds the TipTap content descriptor for the resolved id; `item` is the
   * matched picker item, absent on the create path.
   */
  tokenFor: (id: string, item?: PickerItem) => Content
  /** Optional "no match, create new" branch — returns the new resolved id. */
  onCreate?: ((text: string) => Promise<string>) | undefined
  /** Component name passed to `logger.warn` (e.g. `'BlockLinkPicker'`). */
  loggerComponent: string
  /** Error message used when the `items` callback or the create throws. */
  errorMessage: string
}

/**
 * Look up what `typed` names, or create it, and put its token in the text's
 * place. The text stays when nothing is found, when the lookup fails, and when
 * it was edited, or its block left, before the answer came.
 */
export async function resolveAndInsertPickerToken({
  editor,
  text,
  typed,
  range,
  items,
  matchItem,
  tokenFor,
  onCreate,
  loggerComponent,
  errorMessage,
}: ResolveAndInsertPickerTokenOptions): Promise<void> {
  const { pending, stop } = trackPendingText(editor, range)
  const place = (): Range | null => {
    if (editor.isDestroyed) return null
    const { from, size } = pending
    const { doc } = editor.state
    // `textBetween` throws past the document's end, where a shortened text's range can run.
    const end = Math.min((from ?? 0) + size, doc.content.size)
    if (from !== null && doc.textBetween(from, end) === typed) return { from, to: end }
    logger.warn(loggerComponent, 'typed text edited or left before its lookup answered', { text })
    return null
  }
  const insert = (token: Content) => {
    const at = place()
    if (!at) return
    editor
      .chain()
      .focus()
      .command(({ tr }) => {
        // One undo brings back the typed text.
        closeHistory(tr)
        return true
      })
      // The caret stays after anything typed while the lookup ran.
      .insertContentAt(at, token, { updateSelection: false })
      .run()
  }

  try {
    const match = items && matchItem?.(await items(text), text)
    if (match) insert(tokenFor(match.id, match))
    // A page or tag whose token has no place left is not created.
    else if (onCreate && place()) insert(tokenFor(await onCreate(text)))
  } catch (err) {
    logger.warn(loggerComponent, errorMessage, { text }, err)
  } finally {
    stop()
  }
}

/**
 * {@link resolveAndInsertPickerToken} for text the document already holds: a
 * selection, or a picker's trigger and query. The caret goes to its end, and
 * as pending text it closes the popup, so a second Enter or click in it does
 * not run again. A command passes its own `chain`, whose transaction would
 * otherwise put the selection back.
 */
export function resolveRangeToPickerToken(
  options: Omit<ResolveAndInsertPickerTokenOptions, 'typed'>,
  chain: () => ChainedCommands = () => options.editor.chain(),
): void {
  const { editor, range } = options
  const typed = editor.state.doc.textBetween(range.from, range.to)
  void resolveAndInsertPickerToken({ ...options, typed })
  chain().focus().setTextSelection(range.to).run()
}
