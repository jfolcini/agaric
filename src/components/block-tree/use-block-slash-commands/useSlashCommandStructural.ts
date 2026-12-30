/**
 * Structural slash commands — anything that changes the block's content
 * structure: headings, callouts, code/quote blocks, lists, dividers,
 * tables, link/tag/query inserts.
 *
 * Heading commands (`h1`..`h6`) match a regex outside the prefix table —
 * we expose them here as a single prefix entry whose handler parses the
 * level off `item.id`. This keeps the dispatcher walk uniform across all
 * sub-hooks.
 */

import type { Editor } from '@tiptap/react'
import { useMemo } from 'react'
import { flushSync } from 'react-dom'

import {
  applyContentEdit,
  notifyUndo,
  openFamily,
  readCurrentContent,
  saveTyping,
} from '@/components/block-tree/use-block-slash-commands/helpers'
import type {
  SlashCommandContext,
  SlashHandlerTables,
} from '@/components/block-tree/use-block-slash-commands/types'
import { nextFootnoteLabel } from '@/editor/footnotes'
import type { PickerItem } from '@/editor/SuggestionList'
import { toggleCodeBlockSafely } from '@/editor/toggle-code-block-safely'
import { flushActiveDraft } from '@/lib/active-draft-flush'
import { newBlockId } from '@/lib/block-id'
import {
  type BlockTypeToken,
  convertBlockContent,
  detectBlockType,
  turnIdToBlockType,
} from '@/lib/block-type-convert'
import { EMBED_TOKEN_PREFIX } from '@/lib/embed-token'
import { listStyleForBlockType, setListStyle, showListStyle } from '@/lib/list-style'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { SHOW_SHORTCUTS_EVENT } from '@/lib/overlay-events'
import { detectTouch } from '@/lib/touch'
import { useBlockStore } from '@/stores/blocks'
import { clearTaskStates } from '@/stores/page-blocks'
import { holdUndoWhile } from '@/stores/undo-holds'

/**
 * A heading, a code block, a quote or a callout is not a list: these commands
 * clear the block's list style, as every Turn into target but the two lists
 * does. The editor's pending commit is flushed first, as
 * {@link handleListStyle} explains, so the style never goes without the change
 * `/code` and `/quote` make in the editor. Page mode clears it its own way.
 * A command whose edit was refused (`edited` is false) leaves the style alone:
 * the block is unchanged, and that refusal has already been toasted. The clear
 * joins the command's undo entry, which its edit recorded just before. The style
 * stops showing at once, so an Enter pressed before the edit answers continues
 * no list.
 */
async function clearListStyleFor(
  ctx: SlashCommandContext,
  failKey: string,
  edited: Promise<boolean> | true = true,
): Promise<void> {
  if (ctx.clearListStyle) {
    if (await edited) ctx.clearListStyle()
    return
  }
  const settle = showListStyle(ctx.blockId, 'none')
  if (!(await edited)) {
    settle(false)
    return
  }
  try {
    await flushActiveDraft()
    notifyUndo(ctx.rootParentId, await setListStyle(ctx.blockId, 'none'))
    settle(true)
  } catch (err) {
    settle(false)
    logger.error('useSlashCommandStructural', 'clearing the list style failed', undefined, err)
    notify.error(ctx.t(failKey))
  }
}

function handleHeading(ctx: SlashCommandContext, level: number): Promise<void> {
  return holdUndoWhile(ctx.rootParentId, async () => {
    const newContent = convertBlockContent(readCurrentContent(ctx), `h${level}` as BlockTypeToken)
    const edited = applyContentEdit(ctx, newContent, 'blockTree.setHeadingFailed')
    await clearListStyleFor(ctx, 'blockTree.clearListStyleFailed', edited)
  })
}

/** `/callout` and the toolbar's callout picker. A callout's new type replaces the one it had. */
export function handleCallout(ctx: SlashCommandContext, calloutType: string): Promise<void> {
  return holdUndoWhile(ctx.rootParentId, async () => {
    const newContent = convertBlockContent(readCurrentContent(ctx), 'callout', calloutType)
    const edited = applyContentEdit(ctx, newContent, 'slash.calloutFailed')
    await clearListStyleFor(ctx, 'slash.calloutFailed', edited)
  })
}

async function handleToggleBlock(
  ctx: SlashCommandContext,
  toggle: (editor: Editor) => void,
): Promise<void> {
  const editor = ctx.rovingEditor.editor
  if (!editor) return
  await holdUndoWhile(ctx.rootParentId, async () => {
    toggle(editor)
    await clearListStyleFor(ctx, 'blockTree.clearListStyleFailed')
  })
}

/**
 * `/numbered-list` and `/bullet-list` set the `listStyle`
 * block property instead of prepending a `1. ` / `- ` markdown marker: the
 * marker is drawn from that property (`ListMarker.tsx` /
 * `list-marker-decoration.ts`), not from `blocks.content`.
 *
 * But a property write is not a content edit: every OTHER structural command
 * goes through `applyContentEdit`, which serializes the live editor and
 * commits it, so the text the user had just typed is persisted as a side
 * effect. These two commit nothing, so typed text still sitting in the
 * editor's commit debounce (`useDebouncedContentCommit`,
 * `CONTENT_COMMIT_DEBOUNCE_MS`) would not be saved with the style, and a
 * Discard straight after would drop it. Flush the pending commit
 * first, through the same `flushActiveDraft` bridge export uses: it
 * is the editor's own commit path (`debounced.cancel()` + `commitNow()`), not
 * a second mechanism. It saves nothing for a block carrying an inline
 * `key:: value` line (`commitNow`'s carve-out), so Discard after a slash
 * command still drops typed text there. With nothing to save it still waits
 * for the block's create, which the property write would otherwise overtake.
 *
 * This is the one place that argument is written out. Every property-writing
 * slash command has the same shape and carries the same line against this
 * docblock: `useSlashCommandProperty`'s nine handlers, and the two tests that
 * pin the pair.
 *
 * A task is a list kind: once the style is written, the block
 * loses its task state, in the same undo entry.
 */
async function handleListStyle(
  ctx: SlashCommandContext,
  style: 'ordered' | 'bullet',
  failKey: string,
): Promise<void> {
  // A heading, quote, callout or code block shows no bullet or number, so a style
  // written on it would be hidden: making it a list is a kind change, which Turn into makes.
  // Not a list kind: `+ ` opens a paragraph to the editor, and Turn into would strip it.
  const kind = detectBlockType(readCurrentContent(ctx))
  if (kind !== 'paragraph' && listStyleForBlockType(kind) === 'none') {
    await turnInto(ctx, style === 'ordered' ? 'numbered-list' : 'bullet-list')
    return
  }
  await holdUndoWhile(ctx.rootParentId, async () => {
    // Before the flush answers: an Enter pressed meanwhile continues the list.
    const settle = showListStyle(ctx.blockId, style)
    try {
      await saveTyping(ctx)
      notifyUndo(ctx.rootParentId, await setListStyle(ctx.blockId, style), true)
      settle(true)
    } catch (err) {
      settle(false)
      logger.error('useSlashCommandStructural', `setListStyle(${style}) failed`, undefined, err)
      notify.error(ctx.t(failKey))
      return
    }
    await clearTaskStates(ctx.pageStore, [ctx.blockId])
  })
}

/**
 * `/turn <type>` converts the current block to the target block type,
 * reusing the shared `convertBlockContent` so the conversion logic is not
 * duplicated across the slash menu and the context-menu "Turn into" group.
 *
 * Additionally writes the `listStyle` property implied by
 * `type` (`listStyleForBlockType`): `'ordered'`/`'bullet'` for the two list
 * targets, `'none'` (cleared) for every other target, so converting a styled
 * block AWAY from a list does not leave it flagged as one. A block turned
 * into a list loses its task state, once the style is written. Both
 * join the edit's undo entry.
 */
async function handleTurnInto(ctx: SlashCommandContext, item: PickerItem): Promise<void> {
  const type = turnIdToBlockType(item.id)
  if (type) await turnInto(ctx, type)
}

/** {@link handleTurnInto} for a type: the toolbar's *Turn into* too. */
export function turnInto(ctx: SlashCommandContext, type: BlockTypeToken): Promise<void> {
  return holdUndoWhile(ctx.rootParentId, async () => {
    const newContent = convertBlockContent(readCurrentContent(ctx), type)
    const style = listStyleForBlockType(type)
    // Before the edit answers, as `handleListStyle` does.
    const settle = showListStyle(ctx.blockId, style)
    if (!(await applyContentEdit(ctx, newContent, 'slash.turnIntoFailed'))) {
      settle(false)
      return
    }
    try {
      notifyUndo(ctx.rootParentId, await setListStyle(ctx.blockId, style))
      settle(true)
    } catch (err) {
      settle(false)
      logger.error('useSlashCommandStructural', 'setListStyle (turn-into) failed', undefined, err)
      notify.error(ctx.t('slash.turnIntoFailed'))
      return
    }
    if (style !== 'none') await clearTaskStates(ctx.pageStore, [ctx.blockId])
  })
}

/**
 * `/divider` and *Turn into › Divider*: the rule goes in a new block below the
 * block's words, or in the block when it holds none, and the caret in a new block
 * below the rule. The focus moves before the creates answer, as Enter's does,
 * so the next keys land there; leaving the block saves its words.
 */
export async function handleDivider(ctx: SlashCommandContext): Promise<void> {
  if (ctx.insertDivider) {
    ctx.insertDivider()
    return
  }
  await holdUndoWhile(ctx.rootParentId, async () => {
    // Out of the turn that picked the command: the editor's own transaction is still running in it.
    await Promise.resolve()
    const { blockId, rovingEditor } = ctx
    const { createBelow, splitOff } = ctx.pageStore.getState()
    const belowId = newBlockId()
    let created: Promise<unknown>
    if (readCurrentContent(ctx).trim() === '') {
      const baseText = rovingEditor.storedMarkdown
      rovingEditor.mount(blockId, '---')
      created = splitOff(blockId, '---', '', belowId, { baseText })
    } else {
      const ruleId = newBlockId()
      created = Promise.all([createBelow(blockId, '---', ruleId), createBelow(ruleId, '', belowId)])
    }
    flushSync(() => useBlockStore.getState().setFocused(belowId))
    rovingEditor.editor?.view.focus()
    await created
    // A refused create has said so and taken its block away, and the caret with it.
    const { focusedBlockId } = useBlockStore.getState()
    if (focusedBlockId === belowId && !ctx.pageStore.getState().blocksById.has(belowId)) {
      useBlockStore.getState().setFocused(blockId)
    }
  })
}

/**
 * `/footnote`: the page's next free number at the caret, and the block that holds the note, with
 * the caret in it, after the page's last block, or the last one shown while a block is zoomed.
 */
async function handleFootnote(ctx: SlashCommandContext): Promise<void> {
  if (ctx.insertFootnote) {
    ctx.insertFootnote()
    return
  }
  await holdUndoWhile(ctx.rootParentId, async () => {
    // Out of the turn that picked the command, as in `handleDivider`.
    await Promise.resolve()
    const { rovingEditor, zoomedBlockId } = ctx
    const { blocks, createBelow } = ctx.pageStore.getState()
    const texts = [readCurrentContent(ctx), ...blocks.map((block) => block.content ?? '')]
    const used = texts.flatMap((text) =>
      Array.from(text.matchAll(/\[\^(\d+)\]/g), (m) => m[1] ?? ''),
    )
    const label = nextFootnoteLabel(new Set(used))
    const parentId = zoomedBlockId ?? ctx.rootParentId
    const last = blocks.findLast((block) => block.parent_id === parentId)?.id
    rovingEditor.editor?.commands.insertContent({ type: 'footnote_ref', attrs: { label } })
    const noteId = newBlockId()
    const created = createBelow(last ?? parentId ?? '', `[^${label}]: `, noteId, last === undefined)
    flushSync(() => useBlockStore.getState().setFocused(noteId))
    rovingEditor.editor?.view.focus()
    await created
    if (
      useBlockStore.getState().focusedBlockId === noteId &&
      !ctx.pageStore.getState().blocksById.has(noteId)
    ) {
      useBlockStore.getState().setFocused(ctx.blockId)
    }
  })
}

/**
 * `/duplicate` copies the current block + its subtree
 * right after the original at the same depth, through the same store action the
 * context-menu "Duplicate" row (`BlockTree.handleDuplicate`) and the
 * `duplicateBlock` keyboard binding use.
 *
 * The backend copies the STORED rows, so it needs the same
 * `flushActiveDraft()` the property-writing handlers take (see
 * {@link handleListStyle}): without it, duplicating inside the commit debounce
 * copies the block's pre-typing content.
 */
async function handleDuplicate(ctx: SlashCommandContext): Promise<void> {
  await flushActiveDraft()
  await ctx.pageStore.getState().duplicateBlock(ctx.blockId)
}

export function useSlashCommandStructural(): SlashHandlerTables {
  return useMemo<SlashHandlerTables>(() => {
    // h1..h6 — six exact entries beat carrying a regex through the dispatch
    // table. Keeps `SlashHandlerTables` as a plain `Record + prefix list`
    // shape with no special cases.
    const headingExact: Record<string, (ctx: SlashCommandContext) => Promise<void>> = {}
    for (let level = 1; level <= 6; level++) {
      headingExact[`h${level}`] = (ctx) => handleHeading(ctx, level)
    }

    return {
      exact: {
        ...headingExact,
        link: (ctx) => {
          ctx.rovingEditor.editor?.chain().focus().insertContent('[[').run()
        },
        'block-ref': (ctx) => {
          // Insert the `((` trigger to open the BlockRefPicker
          // (mirrors the `link` handler's `[[`).
          ctx.rovingEditor.editor?.chain().focus().insertContent('((').run()
        },
        tag: (ctx) => {
          ctx.rovingEditor.editor?.chain().focus().insertContent('@').run()
        },
        code: (ctx) => handleToggleBlock(ctx, (editor) => toggleCodeBlockSafely(editor)),
        quote: (ctx) =>
          handleToggleBlock(ctx, (editor) => editor.chain().focus().toggleBlockquote().run()),
        // Open the visual builder pre-populated instead of dumping raw
        // `{{query …}}` syntax; the builder inserts the generated expression.
        query: (ctx) => ctx.openQueryBuilder(),
        // Insert the `{{embed ` trigger to open the embed-target
        // picker, exactly the way `link` inserts `[[` and `block-ref` inserts
        // `((`. Selection there writes the finished `{{embed ((ULID))}}`
        // token; `StaticBlock` sniffs it on the next static render.
        embed: (ctx) => {
          ctx.rovingEditor.editor?.chain().focus().insertContent(EMBED_TOKEN_PREFIX).run()
        },
        // Open the browse-grid emoji picker; on select it inserts the
        // chosen native emoji at the caret (same active-editor insertContent
        // path the command palette uses for `[[Page]]` links).
        emoji: (ctx) => ctx.openEmojiPicker(),
        help: () => {
          window.dispatchEvent(new CustomEvent(SHOW_SHORTCUTS_EVENT))
        },
        callout: (ctx) => handleCallout(ctx, 'info'),
        turn: openFamily,
        'numbered-list': (ctx) => handleListStyle(ctx, 'ordered', 'slash.numberedListFailed'),
        'bullet-list': (ctx) => handleListStyle(ctx, 'bullet', 'slash.bulletListFailed'),
        // Duplicate the current block + its subtree.
        duplicate: (ctx) => handleDuplicate(ctx),
        move: (ctx) => ctx.openMoveToPage(ctx.blockId),
        divider: (ctx) => handleDivider(ctx),
        footnote: handleFootnote,
        // Opens the size grid at the caret; the grid inserts the table. A finger
        // gets the grid's first size at once, as rows and columns are easily added.
        table: (ctx) => {
          if (!detectTouch()) return ctx.openTablePicker()
          const size = { rows: 3, cols: 3, withHeaderRow: true }
          ctx.rovingEditor.editor?.chain().focus().insertTable(size).run()
        },
      },
      prefix: [
        // `turn-*` block-type conversions. Disjoint from the other
        // prefixes; grouped here with the structural commands.
        ['turn-', (ctx, item) => handleTurnInto(ctx, item)],
        ['callout-', (ctx, item) => handleCallout(ctx, item.id.replace('callout-', ''))],
      ],
    }
  }, [])
}
