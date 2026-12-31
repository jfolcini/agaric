/**
 * Tests for BlockBatchActionMenu — the bar for selected blocks: when it shows,
 * what each of its menus writes, and the Delete that asks first.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { stubInvoke } from '@/__tests__/helpers/invoke'
import { BlockBatchActionMenu } from '@/components/block-tree/BlockBatchActionMenu'
import { usePinnedToolbarShown } from '@/components/FormattingToolbar/pinned-toolbar'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import type { TagCacheRow } from '@/lib/bindings'
import { dayFromToday } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import { useBlockStore } from '@/stores/blocks'
import { useSpaceStore } from '@/stores/space'

vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: vi.fn(() => false) }))

/** The menus are portalled, so the audit is over the body, which has no landmarks here. */
const AXE_POPOVER = { rules: { region: { enabled: false } } }

beforeEach(() => {
  vi.mocked(toast.success).mockClear()
  vi.mocked(toast.error).mockClear()
  vi.mocked(usePhoneLayout).mockReturnValue(false)
})

interface Overrides {
  selectedBlockIds?: string[]
  /** The global selection the tree's share comes from; its share by default. */
  wholeSelection?: string[]
  batchInProgress?: boolean
  batchDeleteConfirm?: boolean
  onBatchSetTodo?: (state: string | null) => void
  onBatchSetPriority?: (priority: string | null) => void
  onBatchSetDate?: (day: string | null) => void
  onBatchAddTag?: (tag: TagCacheRow) => void
  onMoveToPage?: () => void
  onCopy?: (cut: boolean) => Promise<boolean>
  onBatchDelete?: () => void
  countInside?: () => number
  onSetBatchDeleteConfirm?: (open: boolean) => void
  onClearSelection?: () => void
}

function renderToolbar({ wholeSelection, ...overrides }: Overrides = {}) {
  const props = {
    pageId: 'PAGE_01',
    selectedBlockIds: ['BLOCK_01', 'BLOCK_02'],
    words: 7,
    batchInProgress: false,
    batchDeleteConfirm: false,
    onBatchSetTodo: vi.fn(),
    onBatchSetPriority: vi.fn(),
    onBatchSetDate: vi.fn(),
    onBatchAddTag: vi.fn(),
    onMoveToPage: vi.fn(),
    onMoveTo: vi.fn(() => Promise.resolve(true)),
    onCopy: vi.fn(() => Promise.resolve(true)),
    onBatchDelete: vi.fn(),
    countInside: () => 0,
    onSetBatchDeleteConfirm: vi.fn(),
    onClearSelection: vi.fn(),
    ...overrides,
  }
  useBlockStore.setState({ selectedBlockIds: wholeSelection ?? props.selectedBlockIds })
  const result = render(<BlockBatchActionMenu {...props} />)
  return { ...result, props }
}

describe('BlockBatchActionMenu', () => {
  // ── Rendering ──────────────────────────────────────────────────────
  it('renders nothing when no blocks are selected', () => {
    const { container } = renderToolbar({ selectedBlockIds: [] })
    expect(container.innerHTML).toBe('')
    expect(screen.queryByTestId('batch-toolbar')).not.toBeInTheDocument()
  })

  // The one block Escape selects gets no bar.
  it('renders nothing for a selection of one block', () => {
    const { container } = renderToolbar({ selectedBlockIds: ['A'] })
    expect(container.innerHTML).toBe('')
  })

  it('renders nothing on a phone when nothing is selected here', () => {
    vi.mocked(usePhoneLayout).mockReturnValue(true)
    const { container } = renderToolbar({ selectedBlockIds: [], wholeSelection: ['A', 'B'] })
    expect(container.innerHTML).toBe('')
  })

  // The phone's bottom bar gives its place to a toolbar pinned at the foot.
  it.each([true, false])('phone %s: is pinned at the foot only on a phone', (phone) => {
    vi.mocked(usePhoneLayout).mockReturnValue(phone)
    const { unmount } = renderToolbar()
    const { result } = renderHook(() => usePinnedToolbarShown())
    expect(result.current).toBe(phone)
    act(() => unmount())
    expect(result.current).toBe(false)
  })

  it('says how many blocks and words are selected', () => {
    renderToolbar()
    expect(screen.getByTestId('batch-toolbar')).toHaveTextContent(/^2 selected · 7 words/)
  })

  // A phone has no Escape: the bar's ✕ ends the selection.
  it('shows from one picked block on a phone', () => {
    vi.mocked(usePhoneLayout).mockReturnValue(true)
    renderToolbar({ selectedBlockIds: ['A'] })
    // Selected as `Escape` leaves it.
    expect(screen.queryByTestId('batch-toolbar')).not.toBeInTheDocument()

    act(() => {
      useBlockStore.getState().clearSelected()
      useBlockStore.getState().toggleSelected('A')
    })
    expect(screen.getByTestId('batch-toolbar')).toBeInTheDocument()
  })

  it('opens State as a bottom sheet on a phone, which a pick closes', async () => {
    vi.mocked(usePhoneLayout).mockReturnValue(true)
    const { props } = renderToolbar()
    await userEvent.click(screen.getByRole('button', { name: t('blockContext.state') }))
    const sheet = await screen.findByRole('dialog', { name: t('blockContext.state') })
    expect(sheet).toHaveAttribute('data-slot', 'sheet-content')
    expect(await axe(sheet)).toHaveNoViolations()

    await userEvent.click(within(sheet).getByRole('button', { name: 'DOING' }))
    expect(props.onBatchSetTodo).toHaveBeenCalledExactlyOnceWith('DOING')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  // One block selected in each of two journal days is a selection of two.
  it("renders for a tree's one block when the whole selection holds two", () => {
    renderToolbar({ selectedBlockIds: ['A'], wholeSelection: ['A', 'ON_ANOTHER_DAY'] })
    expect(screen.getByTestId('batch-toolbar')).toHaveTextContent(`1 ${t('blockContext.selected')}`)
  })

  it('wraps its actions so a phone-width viewport never scrolls sideways', () => {
    renderToolbar()

    // jsdom has no layout, so the class is all there is to pin: without
    // flex-wrap the toolbar is wider than a 390px viewport.
    expect(screen.getByTestId('batch-toolbar')).toHaveClass('flex', 'flex-wrap')
  })

  it('renders the toolbar with the selected count when blocks are selected', () => {
    renderToolbar({ selectedBlockIds: ['A', 'B', 'C'] })

    const toolbar = screen.getByTestId('batch-toolbar')
    expect(toolbar).toBeInTheDocument()
    // Count and the "selected" label share one span: "3 selected".
    expect(within(toolbar).getByText(`3 ${t('blockContext.selected')}`)).toBeInTheDocument()
  })

  // ── State and Priority ─────────────────────────────────────────────
  it.each([
    [t('blockContext.state'), ['TODO', 'DOING', 'DONE', 'CANCELLED', t('blockContext.noStatus')]],
    [
      t('blockContext.priority'),
      [
        t('toolbar.priority1'),
        t('toolbar.priority2'),
        t('toolbar.priority3'),
        t('blockContext.noPriority'),
      ],
    ],
  ])('%s opens on its choices, with no a11y violations', async (name, choices) => {
    const user = userEvent.setup()
    renderToolbar()

    await user.click(screen.getByRole('button', { name }))

    const rows = within(screen.getByRole('list', { name })).getAllByRole('button')
    expect(rows.map((row) => row.textContent)).toEqual(choices)
    expect(await axe(document.body, AXE_POPOVER)).toHaveNoViolations()
  })

  it.each([
    ['CANCELLED', 'CANCELLED'],
    [t('blockContext.noStatus'), null],
  ])('State %s sets %s and closes the menu', async (name, state) => {
    const user = userEvent.setup()
    const { props } = renderToolbar()

    await user.click(screen.getByRole('button', { name: t('blockContext.state') }))
    await user.click(screen.getByRole('button', { name }))

    expect(props.onBatchSetTodo).toHaveBeenCalledExactlyOnceWith(state)
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })

  it.each([
    [t('toolbar.priority2'), '2'],
    [t('blockContext.noPriority'), null],
  ])('Priority %s sets %s and closes the menu', async (name, priority) => {
    const user = userEvent.setup()
    const { props } = renderToolbar()

    await user.click(screen.getByRole('button', { name: t('blockContext.priority') }))
    await user.click(screen.getByRole('button', { name }))

    expect(props.onBatchSetPriority).toHaveBeenCalledExactlyOnceWith(priority)
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })

  // ── Date and Tag ───────────────────────────────────────────────────
  it('Date sets the picked day', async () => {
    const user = userEvent.setup()
    const { props } = renderToolbar()

    await user.click(screen.getByRole('button', { name: t('blockContext.date') }))
    await screen.findByRole('grid')
    const today = document.querySelector(`[data-day="${dayFromToday(0)}"] button`)
    await user.click(today as HTMLElement)

    expect(props.onBatchSetDate).toHaveBeenCalledExactlyOnceWith(dayFromToday(0))
    expect(screen.queryByRole('grid')).not.toBeInTheDocument()
  })

  it('Date clears the date, and closing its calendar changes nothing', async () => {
    const user = userEvent.setup()
    const { props } = renderToolbar()

    await user.click(screen.getByRole('button', { name: t('blockContext.date') }))
    await screen.findByRole('grid')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('grid')).not.toBeInTheDocument()
    expect(props.onBatchSetDate).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: t('blockContext.date') }))
    await user.click(await screen.findByRole('button', { name: t('dateChip.clear') }))
    expect(props.onBatchSetDate).toHaveBeenCalledExactlyOnceWith(null)
    expect(screen.queryByRole('grid')).not.toBeInTheDocument()
  })

  it('Tag adds the picked tag and closes its search', async () => {
    const tag = { tag_id: 'TAG_1', name: 'work', usage_count: 1, updated_at: '2026-01-01' }
    stubInvoke(vi.mocked(invoke), { list_all_tags_in_space: () => [tag] })
    useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
    const user = userEvent.setup()
    const { props } = renderToolbar()

    await user.click(screen.getByRole('button', { name: t('blockContext.tag') }))
    await user.click(await screen.findByRole('option', { name: /work/ }))

    expect(props.onBatchAddTag).toHaveBeenCalledExactlyOnceWith(tag)
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
  })

  it('asks where the selection goes to', async () => {
    const user = userEvent.setup()
    const { props } = renderToolbar()
    await user.click(screen.getByRole('button', { name: t('contextMenu.moveToPage') }))
    expect(props.onMoveToPage).toHaveBeenCalledTimes(1)
  })

  it('copies the selection and says so, and cuts it', async () => {
    const user = userEvent.setup()
    const { props } = renderToolbar()
    await user.click(screen.getByRole('button', { name: t('pageHeader.copy') }))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledExactlyOnceWith(t('diagramViewer.copied')),
    )
    await user.click(screen.getByRole('button', { name: t('pageHeader.cut') }))
    expect(vi.mocked(props.onCopy).mock.calls).toEqual([[false], [true]])
    expect(toast.success).toHaveBeenCalledTimes(1)
  })

  it('says when a copy failed, and says nothing when there was nothing to copy', async () => {
    const user = userEvent.setup()
    const onCopy = vi
      .fn<(cut: boolean) => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error('denied'))
    renderToolbar({ onCopy })
    await user.click(screen.getByRole('button', { name: t('pageHeader.copy') }))
    expect(toast.success).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: t('pageHeader.copy') }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('palette.copyFailed')))
  })

  // ── Delete + confirm dialog ────────────────────────────────────────
  it('Delete button opens the confirm dialog (does not delete immediately)', async () => {
    const user = userEvent.setup()
    const { props } = renderToolbar()

    await user.click(screen.getByRole('button', { name: t('blockContext.delete') }))

    expect(props.onSetBatchDeleteConfirm).toHaveBeenCalledWith(true)
    // The actual delete is deferred to the dialog's confirm action.
    expect(props.onBatchDelete).not.toHaveBeenCalled()
  })

  it('does not render the confirm dialog while batchDeleteConfirm is false', () => {
    renderToolbar({ batchDeleteConfirm: false })

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('renders the confirm dialog with the selected count when batchDeleteConfirm is true', () => {
    renderToolbar({ selectedBlockIds: ['A', 'B'], batchDeleteConfirm: true })

    const dialog = screen.getByRole('alertdialog')
    expect(
      within(dialog).getByText(t('blockContext.deleteConfirmTitle', { count: 2 })),
    ).toBeInTheDocument()
  })

  // Hardcoded literal (not re-derived via t()) so a regression
  // in the catalog's plural forms reddens this.
  it('uses singular wording in the confirm dialog title for a 1-block selection', () => {
    renderToolbar({
      selectedBlockIds: ['A'],
      wholeSelection: ['A', 'ON_ANOTHER_DAY'],
      batchDeleteConfirm: true,
    })

    const dialog = screen.getByRole('alertdialog')
    expect(within(dialog).getByText('Move 1 block to the Trash?')).toBeInTheDocument()
  })

  it('uses plural wording in the confirm dialog title for a multi-block selection', () => {
    renderToolbar({ selectedBlockIds: ['A', 'B', 'C'], batchDeleteConfirm: true })

    const dialog = screen.getByRole('alertdialog')
    expect(within(dialog).getByText('Move 3 blocks to the Trash?')).toBeInTheDocument()
  })

  it.each([
    [0, null],
    [1, 'The 1 block inside them goes too.'],
    [3, 'The 3 blocks inside them go too.'],
  ])('with %i more blocks inside, the dialog says so: %s', (count, words) => {
    renderToolbar({ batchDeleteConfirm: true, countInside: () => count })
    const dialog = screen.getByRole('alertdialog')
    if (words === null) expect(dialog).not.toHaveTextContent(/inside/)
    else expect(within(dialog).getByText(words)).toBeInTheDocument()
  })

  it('confirm action in the dialog calls onBatchDelete', async () => {
    const user = userEvent.setup()
    const { props } = renderToolbar({ batchDeleteConfirm: true })

    await user.click(screen.getByRole('button', { name: t('action.moveToTrash') }))

    expect(props.onBatchDelete).toHaveBeenCalledTimes(1)
  })

  it('is not red, in the bar or in the dialog: the Trash brings the blocks back', () => {
    const { unmount } = renderToolbar({ batchDeleteConfirm: false })
    expect(screen.getByRole('button', { name: t('blockContext.delete') })).not.toHaveClass(
      'bg-destructive',
    )
    unmount()
    renderToolbar({ batchDeleteConfirm: true })
    expect(screen.getByRole('button', { name: t('action.moveToTrash') })).not.toHaveClass(
      'bg-destructive',
    )
  })

  it('cancel in the dialog requests the dialog to close (onSetBatchDeleteConfirm(false))', async () => {
    const user = userEvent.setup()
    const { props } = renderToolbar({ batchDeleteConfirm: true })

    await user.click(screen.getByRole('button', { name: t('dialog.cancel') }))

    expect(props.onSetBatchDeleteConfirm).toHaveBeenCalledWith(false)
    expect(props.onBatchDelete).not.toHaveBeenCalled()
  })

  // ── Clear selection ────────────────────────────────────────────────
  it('Clear-selection (X) button calls onClearSelection', async () => {
    const user = userEvent.setup()
    const { props } = renderToolbar()

    await user.click(screen.getByRole('button', { name: t('history.clearSelectionButton') }))

    expect(props.onClearSelection).toHaveBeenCalledTimes(1)
  })

  // ── Disabled state ─────────────────────────────────────────────────
  // The next change goes after the one being written; what takes the blocks away waits.
  it('waits with Delete and Move to page while a batch is in progress, not with the rest', () => {
    renderToolbar({ batchInProgress: true })

    const toolbar = screen.getByTestId('batch-toolbar')
    const enabled = (name: string) =>
      !within(toolbar).getByRole<HTMLButtonElement>('button', { name }).disabled
    expect(enabled(t('blockContext.delete'))).toBe(false)
    expect(enabled(t('contextMenu.moveToPage'))).toBe(false)
    for (const name of ['state', 'priority', 'date', 'tag'] as const)
      expect(enabled(t(`blockContext.${name}`))).toBe(true)
  })

  it('keeps the Clear-selection (X) button enabled while a batch is in progress', () => {
    renderToolbar({ batchInProgress: true })

    const toolbar = screen.getByTestId('batch-toolbar')
    expect(
      within(toolbar).getByRole('button', { name: t('history.clearSelectionButton') }),
    ).toBeEnabled()
  })

  // ── a11y ───────────────────────────────────────────────────────────
  it('has no a11y violations (toolbar only)', async () => {
    const { container } = renderToolbar()

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})
