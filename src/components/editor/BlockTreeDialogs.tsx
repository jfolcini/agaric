/**
 * BlockTreeDialogs — the block-level dialog MOUNTS extracted from BlockTree:
 * visual query builder, emoji picker, voice-note
 * recorder, block-history sheet and property drawer. State + handlers
 * live in `useBlockDialogs`; this is a pure presentational child fed entirely
 * by props.
 *
 * Each dialog is lazy and mounted only while open, so its chunk loads on
 * first use instead of riding every BlockTree onto the boot path.
 */
import type { Dispatch, SetStateAction } from 'react'
import type React from 'react'
import { type ComponentProps, lazy, Suspense } from 'react'

const QueryBuilderModal = lazy(() =>
  import('@/components/dialogs/QueryBuilderModal').then((m) => ({
    default: m.QueryBuilderModal,
  })),
)
const EmojiPickerDialog = lazy(() =>
  import('@/components/EmojiPicker/EmojiPickerDialog').then((m) => ({
    default: m.EmojiPickerDialog,
  })),
)
const VoiceNoteDialog = lazy(() =>
  import('@/components/attachments/VoiceNoteDialog').then((m) => ({
    default: m.VoiceNoteDialog,
  })),
)
const MeetingDialog = lazy(() =>
  import('@/components/attachments/MeetingDialog').then((m) => ({
    default: m.MeetingDialog,
  })),
)
const MoveToPageDialog = lazy(() =>
  import('@/components/block-tree/MoveToPageDialog').then((m) => ({
    default: m.MoveToPageDialog,
  })),
)
const BlockHistorySheet = lazy(() =>
  import('@/components/editor/BlockHistorySheet').then((m) => ({
    default: m.BlockHistorySheet,
  })),
)
const BlockPropertyDrawerSheet = lazy(() =>
  import('@/components/editor/BlockPropertyDrawerSheet').then((m) => ({
    default: m.BlockPropertyDrawerSheet,
  })),
)

interface BlockTreeDialogsProps {
  queryBuilderOpen: boolean
  setQueryBuilderOpen: Dispatch<SetStateAction<boolean>>
  handleQuerySave: (expression: string) => Promise<void>
  emojiPickerOpen: boolean
  setEmojiPickerOpen: Dispatch<SetStateAction<boolean>>
  handleEmojiSelect: (char: string) => void
  voiceNoteBlockId: string | null
  setVoiceNoteBlockId: Dispatch<SetStateAction<string | null>>
  /** The block `/meeting` ran in; a tree without the dialog leaves these out. */
  meetingBlockId?: string | null
  setMeetingBlockId?: Dispatch<SetStateAction<string | null>>
  /** Reload the blocks once a meeting's link is written into one. */
  onMeetingCreated?: () => void
  /** What *Move to page…* asks with while it is open; a tree without it leaves this out. */
  moveToPage?: ComponentProps<typeof MoveToPageDialog> | null
  historyBlockId: string | null
  setHistoryBlockId: Dispatch<SetStateAction<string | null>>
  propertyDrawerBlockId: string | null
  setPropertyDrawerBlockId: Dispatch<SetStateAction<string | null>>
  /** The property whose field the drawer opens on. */
  propertyDrawerKey?: string | undefined
}

export function BlockTreeDialogs({
  queryBuilderOpen,
  setQueryBuilderOpen,
  handleQuerySave,
  emojiPickerOpen,
  setEmojiPickerOpen,
  handleEmojiSelect,
  voiceNoteBlockId,
  setVoiceNoteBlockId,
  meetingBlockId,
  setMeetingBlockId,
  onMeetingCreated,
  moveToPage,
  historyBlockId,
  setHistoryBlockId,
  propertyDrawerBlockId,
  setPropertyDrawerBlockId,
  propertyDrawerKey,
}: BlockTreeDialogsProps): React.ReactElement {
  return (
    <>
      {/* Visual query builder for the /query slash command (#215) */}
      {queryBuilderOpen && (
        <Suspense fallback={null}>
          <QueryBuilderModal
            open={queryBuilderOpen}
            onOpenChange={setQueryBuilderOpen}
            onSave={(expression) => void handleQuerySave(expression)}
          />
        </Suspense>
      )}

      {/* Browse-grid emoji picker for the /emoji slash command (#286) */}
      {emojiPickerOpen && (
        <Suspense fallback={null}>
          <EmojiPickerDialog
            open={emojiPickerOpen}
            onOpenChange={setEmojiPickerOpen}
            onSelect={handleEmojiSelect}
          />
        </Suspense>
      )}

      {/* Microphone recorder for the /voice slash command (#5364) */}
      {voiceNoteBlockId && (
        <Suspense fallback={null}>
          <VoiceNoteDialog blockId={voiceNoteBlockId} onClose={() => setVoiceNoteBlockId(null)} />
        </Suspense>
      )}

      {/* New meeting dialog for the /meeting slash command (#5364) */}
      {meetingBlockId && (
        <Suspense fallback={null}>
          <MeetingDialog
            linkBlockId={meetingBlockId}
            onClose={() => setMeetingBlockId?.(null)}
            onCreated={() => onMeetingCreated?.()}
          />
        </Suspense>
      )}

      {moveToPage && (
        <Suspense fallback={null}>
          <MoveToPageDialog {...moveToPage} />
        </Suspense>
      )}

      {/* History side-sheet for per-block history */}
      {historyBlockId && (
        <Suspense fallback={null}>
          <BlockHistorySheet
            blockId={historyBlockId}
            open
            onOpenChange={(open) => {
              if (!open) setHistoryBlockId(null)
            }}
          />
        </Suspense>
      )}

      {/* Property drawer for per-block properties */}
      {propertyDrawerBlockId && (
        <Suspense fallback={null}>
          <BlockPropertyDrawerSheet
            blockId={propertyDrawerBlockId}
            focusKey={propertyDrawerKey}
            open
            onOpenChange={(open) => {
              if (!open) setPropertyDrawerBlockId(null)
            }}
          />
        </Suspense>
      )}
    </>
  )
}
