/**
 * Shared types for the slash-command sub-hooks. Each sub-hook returns a
 * partial dispatch table (`exact` + `prefix` slices); the parent dispatcher
 * merges them and walks the merged tables on every `handleSlashCommand` call.
 *
 * Handlers are pure `(ctx, item) => Promise<void> | void` functions — they
 * do *not* close over React state. Per-call "current" values (latest
 * `rootParentId`, `t`, `rovingEditor`, …) are read off the `ctx` argument
 * built by the dispatcher from refs. This is what lets each sub-hook return
 * a `useMemo`-stable dispatch table with an empty dep array — no
 * `oxlint-disable react-hooks/exhaustive-deps` needed.
 */

import type { TFunction } from 'i18next'
import type { RefObject } from 'react'
import type { StoreApi } from 'zustand'

import type { PickerItem } from '@/editor/SuggestionList'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import type { PageBlockState } from '@/stores/page-blocks'

export type DatePickerMode = 'date' | 'due' | 'schedule' | 'repeat-until'

export type TFn = TFunction

/**
 * Immutable, dispatcher-only snapshot of the hook state used by a single
 * `handleSlashCommand` invocation. Built from the latest refs at call time so
 * downstream handlers always see the current `rootParentId`, `rovingEditor`,
 * `t`, etc. without rebuilding the memoised callback.
 */
export interface SlashCommandContext {
  blockId: string
  rootParentId: string | null
  rovingEditor: Pick<RovingEditorHandle, 'editor' | 'mount' | 'activeBlockId' | 'storedMarkdown'>
  pageStore: StoreApi<PageBlockState>
  datePickerCursorPos: RefObject<number | undefined>
  setDatePickerMode: (mode: DatePickerMode) => void
  /** `word`: the day its field opens on, `today`. */
  setDatePickerOpen: (open: boolean, word?: string) => void
  t: TFn
  openTemplatePicker: () => Promise<void>
  /** Open the visual query builder (#215) pre-populated for the focused block. */
  openQueryBuilder: () => void
  /** Open the browse-grid emoji picker (#286); on select it inserts at the caret. */
  openEmojiPicker: () => void
  /** Open the table size grid at the caret; it inserts the picked table. */
  openTablePicker: () => void
  /**
   * Open the block property drawer on `key`'s field. Used by the
   * `/assignee` · `/location` commands (and their `Custom…` presets) instead
   * of persisting an empty `value_text` the real backend rejects.
   */
  openPropertyDrawer: (blockId: string, key?: string) => void
  /** Open the voice-note recorder (#5364); the recording attaches to `blockId`. */
  openVoiceNoteRecorder: (blockId: string) => void
  /** Open the *New meeting* dialog, linking the meeting from `blockId` (#5364). */
  openMeetingDialog: (blockId: string) => void
  /** Open *Move to page…* for `blockId`. */
  openMoveToPage: (blockId: string) => void
  /**
   * The block's text where the editor's document holds more than the block:
   * page mode's is the page, so a content command reads the block's
   * text there and writes it back into the document, which saves it. Block
   * mode leaves it out: its document is the block, written with `edit_block`.
   */
  blockText?: { read: () => string; write: (markdown: string) => void }
  /**
   * Where the file `/attach` picks goes, in place of the upload here: page
   * mode's, once a save has created the block. The dialog still opens
   * as the command is picked: WebKit opens no file dialog outside the key or
   * click that asked for it.
   */
  attachFiles?: (files: File[]) => void
  /**
   * Clears the block's list style in place of `setListStyle`: page mode's
   * shows the change at once and writes it once a save has created the block,
   * so a command that runs as it is picked can clear it too.
   */
  clearListStyle?: () => void
  /** Puts a divider below the block's words, in place of the block store: page mode's, in its document. */
  insertDivider?: () => void
  /** Puts a footnote at the caret and its note at the page's end, as `insertDivider` puts a divider. */
  insertFootnote?: () => void
  /** The block block mode is zoomed into, whose blocks are all it shows. */
  zoomedBlockId?: string | null
}

export type SlashHandler = (ctx: SlashCommandContext, item: PickerItem) => Promise<void> | void

/**
 * A sub-hook's contribution to the merged dispatch table.
 *
 * `exact` is keyed by literal `PickerItem.id`. `prefix` is an ordered list
 * of `[prefix, handler]` pairs scanned by the dispatcher *after* exact
 * lookup misses; earlier entries win. Sub-hooks own the relative order of
 * their own prefixes — the dispatcher concatenates contributions in a
 * fixed order (see `useBlockSlashCommands.ts`).
 */
export interface SlashHandlerTables {
  exact: Record<string, SlashHandler>
  prefix: ReadonlyArray<readonly [string, SlashHandler]>
}
