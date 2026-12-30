/**
 * Public surface types for `useBlockSlashCommands`. Kept in a sibling file so
 * the orchestrator at `../useBlockSlashCommands.ts` can import them without
 * pulling in the implementation-detail `SlashCommandContext` /
 * `SlashHandler` shapes from `./types`.
 */

import type { RefObject } from 'react'
import type { StoreApi } from 'zustand'

import type { DatePickerMode, TFn } from '@/components/block-tree/use-block-slash-commands/types'
import type { UseSlashCommandTemplateReturn } from '@/components/block-tree/use-block-slash-commands/useSlashCommandTemplate'
import type { PickerItem } from '@/editor/SuggestionList'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import type { ListStyleSyntaxHandler } from '@/hooks/useListStyleSyntax'
import type { TodoState } from '@/lib/task-states'
import type { PageBlockState } from '@/stores/page-blocks'

export interface UseBlockSlashCommandsParams {
  focusedBlockId: string | null
  rootParentId: string | null
  zoomedBlockId?: string | null
  pageStore: StoreApi<PageBlockState>
  rovingEditor: Pick<RovingEditorHandle, 'editor' | 'mount' | 'activeBlockId' | 'storedMarkdown'>
  datePickerCursorPos: RefObject<number | undefined>
  setDatePickerMode: (mode: DatePickerMode) => void
  setDatePickerOpen: (open: boolean, word?: string) => void
  load: () => Promise<void>
  t: TFn
  /** Open the visual query builder for the focused block (#215). */
  openQueryBuilder: () => void
  /** Open the browse-grid emoji picker for the focused block (#286). */
  openEmojiPicker: () => void
  /** Open the block property drawer for value entry (#2656). */
  openPropertyDrawer: (blockId: string, key?: string) => void
  /** Open the voice-note recorder for a block (#5364). */
  openVoiceNoteRecorder: (blockId: string) => void
  /** Open the *New meeting* dialog, linking the meeting from `blockId` (#5364). */
  openMeetingDialog: (blockId: string) => void
  /** Open *Move to page…* for a block. */
  openMoveToPage: (blockId: string) => void
}

export interface UseBlockSlashCommandsReturn {
  handleSlashCommand: (item: PickerItem) => Promise<void>
  handleTemplateSelect: (templatePageId: string) => Promise<void>
  handleCheckboxSyntax: (state: TodoState | null) => void
  /** #4552 — persist a `listStyle` set from the block-level `1. ` / `- ` input rule. */
  handleListStyleSyntax: ListStyleSyntaxHandler
  TemplatePicker: UseSlashCommandTemplateReturn['TemplatePicker']
  templatePages: Array<{ id: string; content: string; preview: string | null }>
  setTemplatePickerOpen: (open: boolean) => void
  /** The `/table` size grid (`BlockTablePicker`). */
  tablePickerOpen: boolean
  setTablePickerOpen: (open: boolean) => void
}
