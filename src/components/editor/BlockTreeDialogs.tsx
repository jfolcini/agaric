/**
 * BlockTreeDialogs — the block-level dialog MOUNTS extracted from BlockTree:
 * visual query builder, emoji picker, voice-note
 * recorder, block-history sheet and property drawer. State + handlers
 * live in `useBlockDialogs`; this is a pure presentational child fed entirely
 * by props.
 *
 * Each dialog is lazy and mounted on its first opening, so its chunk loads on
 * first use instead of riding every BlockTree onto the boot path.
 */
import type { Dispatch, SetStateAction } from 'react'
import type React from 'react'
import { Suspense } from 'react'

import type { MoveToPageRequest } from '@/components/block-tree/MoveToPageDialog'
import { LazyOverlay } from '@/components/common/LazyOverlay'
import { useLast } from '@/hooks/useLast'
import { lazyPart } from '@/lib/lazy-with-preload'

const QueryBuilderModal = lazyPart(() =>
  import('@/components/dialogs/QueryBuilderModal').then((m) => ({
    default: m.QueryBuilderModal,
  })),
)
const EmojiPickerDialog = lazyPart(() =>
  import('@/components/EmojiPicker/EmojiPickerDialog').then((m) => ({
    default: m.EmojiPickerDialog,
  })),
)
const VoiceNoteDialog = lazyPart(() =>
  import('@/components/attachments/VoiceNoteDialog').then((m) => ({
    default: m.VoiceNoteDialog,
  })),
)
const MeetingDialog = lazyPart(() =>
  import('@/components/attachments/MeetingDialog').then((m) => ({
    default: m.MeetingDialog,
  })),
)
const MoveToPageDialog = lazyPart(() =>
  import('@/components/block-tree/MoveToPageDialog').then((m) => ({
    default: m.MoveToPageDialog,
  })),
)
const BlockHistorySheet = lazyPart(() =>
  import('@/components/editor/BlockHistorySheet').then((m) => ({
    default: m.BlockHistorySheet,
  })),
)
const BlockPropertyDrawerSheet = lazyPart(() =>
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
  onMeetingCreated?: () => Promise<void>
  /** What *Move to page…* asks with while it is open; a tree without it leaves this out. */
  moveToPage?: MoveToPageRequest | null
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
  const lastMeetingBlockId = useLast(meetingBlockId)
  const lastMoveToPage = useLast(moveToPage)
  const lastHistoryBlockId = useLast(historyBlockId)
  return (
    <>
      {/* Visual query builder for the /query slash command (#215) */}
      <LazyOverlay open={queryBuilderOpen} name="Query builder" nameKey="queryBuilder.title">
        <QueryBuilderModal
          open={queryBuilderOpen}
          onOpenChange={setQueryBuilderOpen}
          onSave={(expression) => void handleQuerySave(expression)}
        />
      </LazyOverlay>

      {/* Browse-grid emoji picker for the /emoji slash command (#286) */}
      <LazyOverlay open={emojiPickerOpen} name="Emoji picker" nameKey="emojiPicker.title">
        <EmojiPickerDialog
          open={emojiPickerOpen}
          onOpenChange={setEmojiPickerOpen}
          onSelect={handleEmojiSelect}
        />
      </LazyOverlay>

      {/* Microphone recorder for the /voice slash command (#5364) */}
      {voiceNoteBlockId && (
        <Suspense fallback={null}>
          <VoiceNoteDialog blockId={voiceNoteBlockId} onClose={() => setVoiceNoteBlockId(null)} />
        </Suspense>
      )}

      {/* New meeting dialog for the /meeting slash command (#5364) */}
      <LazyOverlay
        open={meetingBlockId != null}
        name="New meeting"
        nameKey="errorBoundary.section.newMeeting"
      >
        {lastMeetingBlockId !== null && (
          <MeetingDialog
            open={meetingBlockId != null}
            linkBlockId={lastMeetingBlockId}
            onClose={() => setMeetingBlockId?.(null)}
            onCreated={() => onMeetingCreated?.()}
          />
        )}
      </LazyOverlay>

      <LazyOverlay open={moveToPage != null} name="Move to page" nameKey="moveToPage.title">
        {lastMoveToPage !== null && (
          <MoveToPageDialog {...lastMoveToPage} open={moveToPage != null} />
        )}
      </LazyOverlay>

      {/* History side-sheet for per-block history */}
      <LazyOverlay open={historyBlockId !== null} name="Block history" nameKey="history.title">
        <BlockHistorySheet
          blockId={lastHistoryBlockId}
          open={historyBlockId !== null}
          onOpenChange={() => setHistoryBlockId(null)}
        />
      </LazyOverlay>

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
