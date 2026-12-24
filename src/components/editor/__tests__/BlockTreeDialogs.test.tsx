/**
 * BlockTreeDialogs — each dialog is lazy and mounts on its first opening, so
 * a BlockTree on screen does not fetch the dialog chunks. The stubs render
 * whenever mounted, which is what the gate controls.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { BlockTreeDialogs } from '@/components/editor/BlockTreeDialogs'

vi.mock('@/components/dialogs/QueryBuilderModal', () => ({
  QueryBuilderModal: ({ onSave }: { onSave: (expression: string) => void }) => (
    <button type="button" data-testid="query-builder-stub" onClick={() => onSave('tag:x')}>
      save
    </button>
  ),
}))
vi.mock('@/components/EmojiPicker/EmojiPickerDialog', () => ({
  EmojiPickerDialog: () => <div data-testid="emoji-picker-stub" />,
}))
vi.mock('@/components/attachments/VoiceNoteDialog', () => ({
  VoiceNoteDialog: ({ blockId }: { blockId: string }) => (
    <div data-testid="voice-note-stub">{blockId}</div>
  ),
}))
vi.mock('@/components/attachments/MeetingDialog', () => ({
  MeetingDialog: ({ linkBlockId, open }: { linkBlockId: string; open: boolean }) => (
    <div data-testid="meeting-stub" data-open={open}>
      {linkBlockId}
      <input aria-label="title" />
    </div>
  ),
}))
vi.mock('@/components/block-tree/MoveToPageDialog', () => ({
  MoveToPageDialog: ({ excludedIds, open }: { excludedIds: string[]; open: boolean }) => (
    <div data-testid="move-to-page-stub" data-open={open}>
      {excludedIds}
      <input aria-label="search" />
    </div>
  ),
}))
vi.mock('@/components/editor/BlockHistorySheet', () => ({
  BlockHistorySheet: ({
    blockId,
    open,
    onOpenChange,
  }: {
    blockId: string
    open: boolean
    onOpenChange: (open: boolean) => void
  }) => (
    <div data-testid="history-sheet-stub" data-open={open}>
      {blockId}
      <button type="button" onClick={() => onOpenChange(true)}>
        open
      </button>
      <button type="button" onClick={() => onOpenChange(false)}>
        close
      </button>
    </div>
  ),
}))
vi.mock('@/components/editor/BlockPropertyDrawerSheet', () => ({
  BlockPropertyDrawerSheet: ({ blockId }: { blockId: string }) => (
    <div data-testid="property-drawer-stub">{blockId}</div>
  ),
}))

const STUBS = [
  'query-builder-stub',
  'emoji-picker-stub',
  'voice-note-stub',
  'meeting-stub',
  'move-to-page-stub',
  'history-sheet-stub',
  'property-drawer-stub',
]

interface Open {
  queryBuilderOpen?: boolean
  emojiPickerOpen?: boolean
  voiceNoteBlockId?: string | null
  meetingBlockId?: string | null
  moving?: string | null
  historyBlockId?: string | null
  propertyDrawerBlockId?: string | null
  handleQuerySave?: (expression: string) => Promise<void>
  setHistoryBlockId?: (id: unknown) => void
}

function dialogs(open: Open) {
  return (
    <BlockTreeDialogs
      queryBuilderOpen={open.queryBuilderOpen ?? false}
      setQueryBuilderOpen={vi.fn()}
      handleQuerySave={open.handleQuerySave ?? vi.fn()}
      emojiPickerOpen={open.emojiPickerOpen ?? false}
      setEmojiPickerOpen={vi.fn()}
      handleEmojiSelect={vi.fn()}
      voiceNoteBlockId={open.voiceNoteBlockId ?? null}
      setVoiceNoteBlockId={vi.fn()}
      meetingBlockId={open.meetingBlockId ?? null}
      moveToPage={
        open.moving == null
          ? null
          : { excludedIds: [open.moving], searchPages: vi.fn(), onPick: vi.fn(), onClose: vi.fn() }
      }
      historyBlockId={open.historyBlockId ?? null}
      setHistoryBlockId={open.setHistoryBlockId ?? vi.fn()}
      propertyDrawerBlockId={open.propertyDrawerBlockId ?? null}
      setPropertyDrawerBlockId={vi.fn()}
    />
  )
}

const renderDialogs = (open: Open) => render(dialogs(open))

describe('BlockTreeDialogs', () => {
  it('mounts no dialog while all are closed', async () => {
    renderDialogs({})
    // Settle the lazy imports, so a dialog mounted while closed has rendered.
    await act(() =>
      Promise.all([
        import('@/components/dialogs/QueryBuilderModal'),
        import('@/components/EmojiPicker/EmojiPickerDialog'),
        import('@/components/attachments/VoiceNoteDialog'),
        import('@/components/attachments/MeetingDialog'),
        import('@/components/block-tree/MoveToPageDialog'),
        import('@/components/editor/BlockHistorySheet'),
        import('@/components/editor/BlockPropertyDrawerSheet'),
      ]),
    )
    for (const id of STUBS) expect(screen.queryByTestId(id)).not.toBeInTheDocument()
  })

  it('mounts each dialog once it is open', async () => {
    renderDialogs({
      queryBuilderOpen: true,
      emojiPickerOpen: true,
      voiceNoteBlockId: 'BLOCK_V',
      historyBlockId: 'BLOCK_H',
      propertyDrawerBlockId: 'BLOCK_P',
    })
    expect(await screen.findByTestId('query-builder-stub')).toBeInTheDocument()
    expect(await screen.findByTestId('emoji-picker-stub')).toBeInTheDocument()
    expect(await screen.findByTestId('voice-note-stub')).toHaveTextContent('BLOCK_V')
    expect(await screen.findByTestId('history-sheet-stub')).toHaveTextContent('BLOCK_H')
    expect(await screen.findByTestId('property-drawer-stub')).toHaveTextContent('BLOCK_P')
  })

  it('keeps a window that closes, on the block it was opened for', async () => {
    const { rerender } = renderDialogs({
      meetingBlockId: 'BLOCK_M',
      moving: 'BLOCK_X',
      historyBlockId: 'BLOCK_H',
    })
    for (const id of ['meeting-stub', 'move-to-page-stub', 'history-sheet-stub']) {
      expect(await screen.findByTestId(id)).toHaveAttribute('data-open', 'true')
    }

    rerender(dialogs({}))
    for (const [id, block] of [
      ['meeting-stub', 'BLOCK_M'],
      ['move-to-page-stub', 'BLOCK_X'],
      ['history-sheet-stub', 'BLOCK_H'],
    ] as const) {
      expect(screen.getByTestId(id)).toHaveTextContent(block)
      expect(screen.getByTestId(id)).toHaveAttribute('data-open', 'false')
    }

    rerender(dialogs({ historyBlockId: 'BLOCK_I' }))
    expect(screen.getByTestId('history-sheet-stub')).toHaveTextContent('BLOCK_I')
    rerender(dialogs({}))
    expect(screen.getByTestId('history-sheet-stub')).toHaveTextContent('BLOCK_I')
  })

  it.each([
    ['meeting-stub', { meetingBlockId: 'BLOCK_M' }],
    ['move-to-page-stub', { moving: 'BLOCK_X' }],
  ])('starts the window empty when it opens again: %s', async (id, open) => {
    const { rerender } = renderDialogs(open)
    const field = within(await screen.findByTestId(id)).getByRole('textbox')
    fireEvent.change(field, { target: { value: 'typed before' } })
    rerender(dialogs({}))
    expect(within(screen.getByTestId(id)).getByRole('textbox')).toHaveValue('typed before')
    rerender(dialogs(open))
    expect(within(screen.getByTestId(id)).getByRole('textbox')).toHaveValue('')
  })

  it('lets go of the block when its history closes, and only then', async () => {
    const setHistoryBlockId = vi.fn()
    renderDialogs({ historyBlockId: 'BLOCK_H', setHistoryBlockId })
    fireEvent.click(await screen.findByRole('button', { name: 'open' }))
    expect(setHistoryBlockId).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'close' }))
    expect(setHistoryBlockId).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('hands on the query that was built', async () => {
    const handleQuerySave = vi.fn(() => Promise.resolve())
    renderDialogs({ queryBuilderOpen: true, handleQuerySave })
    fireEvent.click(await screen.findByRole('button', { name: 'save' }))
    expect(handleQuerySave).toHaveBeenCalledExactlyOnceWith('tag:x')
  })

  it('has no a11y violations', async () => {
    const { container } = renderDialogs({ historyBlockId: 'BLOCK_H' })
    await screen.findByTestId('history-sheet-stub')
    expect(await axe(container)).toHaveNoViolations()
  })
})
