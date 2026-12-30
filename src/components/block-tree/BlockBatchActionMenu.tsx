/**
 * BlockBatchActionMenu — the bar for selected blocks: how many, their *State*,
 * *Priority*, *Date* and *Tag*, *Copy*, *Cut*, *Move to page…*, *Delete* (which asks first) and
 * *Clear selection*.
 *
 * It shows from two selected blocks: the one block Escape selects acts through
 * its own menu and keys, and a bar for it shifted the page. On a phone it shows
 * from one picked block, under the list, where it shifts nothing: a phone has
 * no Escape key of its own, and the bar's ✕ ends the selection.
 *
 * Not to be confused with the floating long-press / right-click menu in
 * `src/components/editor/BlockContextMenu.tsx`.
 */

import { Copy, FileOutput, Scissors, X } from 'lucide-react'
import type React from 'react'
import { Suspense, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { reportCopyFailed } from '@/components/block-tree/copy-blocks'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { TaskCheckbox } from '@/components/editor/TaskMarkerButton'
import { usePinToolbar } from '@/components/FormattingToolbar/pinned-toolbar'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import type { TagCacheRow } from '@/lib/bindings'
import { formatDate } from '@/lib/date-utils'
import { lazyPart } from '@/lib/lazy-with-preload'
import { marksTextBar } from '@/lib/mark-above'
import { notify } from '@/lib/notify'
import { PRIORITY_LEVELS } from '@/lib/priority-levels'
import { TASK_STATES } from '@/lib/task-states'
import { cn } from '@/lib/utils'
import { selectIsPicking, useBlockStore } from '@/stores/blocks'

// Lazy: the calendar and the tag search (cmdk) load when they are opened.
const BlockDatePicker = lazyPart(() =>
  import('@/components/block-tree/BlockDatePicker').then((m) => ({ default: m.BlockDatePicker })),
)
const TagSearchList = lazyPart(() =>
  import('@/components/filters/forms/TagSearchList').then((m) => ({ default: m.TagSearchList })),
)

interface BlockBatchActionMenuProps {
  selectedBlockIds: string[]
  /** A batch has yet to answer: *Move to page…* and *Delete* wait for it. */
  batchInProgress: boolean
  batchDeleteConfirm: boolean
  onBatchSetTodo: (state: string | null) => void | Promise<void>
  onBatchSetPriority: (priority: string | null) => void | Promise<void>
  /** `day` is `YYYY-MM-DD`; `null` clears the date. */
  onBatchSetDate: (day: string | null) => void | Promise<void>
  onBatchAddTag: (tag: TagCacheRow) => void | Promise<void>
  /** Ask which page the selection goes to. */
  onMoveToPage: () => void
  /** Copy the selection, or `cut` it. Whether there was anything to copy. */
  onCopy: (cut: boolean) => Promise<boolean>
  onBatchDelete: () => void | Promise<void>
  onSetBatchDeleteConfirm: (open: boolean) => void
  onClearSelection: () => void
}

interface BarMenuProps {
  label: string
  /** The menu's rows; `close` closes it. */
  children: (close: () => void) => React.ReactNode
}

/** A button of the bar and the choices it opens. Modal: the click that closes it keeps the selection. */
function BarMenu({ label, children }: BarMenuProps): React.ReactElement {
  const [open, setOpen] = useState(false)
  return (
    <Popover modal sheetTitle={label} open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="xs">
          {label}
        </Button>
      </PopoverTrigger>
      <MenuPopoverContent align="start" className="w-48" aria-label={label}>
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0" aria-label={label}>
          {children(() => setOpen(false))}
        </ul>
      </MenuPopoverContent>
    </Popover>
  )
}

export function BlockBatchActionMenu(props: BlockBatchActionMenuProps): React.ReactElement | null {
  // The whole selection, not this tree's share: one block selected in each of
  // two journal days is a selection of two, and each day's bar acts on its own.
  // A boolean, so a selection change re-renders every day's bar only when it flips.
  const phoneLayout = usePhoneLayout()
  const shown = useBlockStore((s) =>
    phoneLayout ? selectIsPicking(s) : s.selectedBlockIds.length >= 2,
  )
  if (props.selectedBlockIds.length === 0 || !shown) return null
  return <SelectionBar {...props} phoneLayout={phoneLayout} />
}

function SelectionBar({
  selectedBlockIds,
  batchInProgress,
  batchDeleteConfirm,
  onBatchSetTodo,
  onBatchSetPriority,
  onBatchSetDate,
  onBatchAddTag,
  onMoveToPage,
  onCopy,
  onBatchDelete,
  onSetBatchDeleteConfirm,
  onClearSelection,
  phoneLayout,
}: BlockBatchActionMenuProps & { phoneLayout: boolean }): React.ReactElement {
  const { t } = useTranslation()
  const [dateOpen, setDateOpen] = useState(false)
  const [tagOpen, setTagOpen] = useState(false)
  usePinToolbar(phoneLayout)

  return (
    <>
      <div
        ref={marksTextBar}
        // Above the block list, which stacks its rows at z-10, and opaque: rows
        // scroll under it and must not show through. On a phone it sticks to the foot of the
        // screen, past the scroller's own room there, or under the last block of a short page.
        className={cn(
          'batch-toolbar sticky z-20 flex flex-wrap items-center rounded-lg border bg-background shadow-(--shadow-resting)',
          phoneLayout
            ? 'bottom-[calc(-1*(var(--pane-gutter)+var(--phone-nav-h)))] mt-2 gap-1.5 p-2'
            : 'top-(--recents-foot) mb-2 gap-2 p-3',
        )}
        data-testid="batch-toolbar"
      >
        <span className="mr-auto text-sm font-medium tabular-nums">
          {selectedBlockIds.length} {t('blockContext.selected')}
        </span>

        <BarMenu label={t('blockContext.state')}>
          {(close) =>
            [...TASK_STATES, null].map((state) => (
              <li key={state}>
                <PopoverMenuItem
                  onClick={() => {
                    close()
                    void onBatchSetTodo(state)
                  }}
                >
                  <TaskCheckbox state={state} />
                  {state ?? t('blockContext.noStatus')}
                </PopoverMenuItem>
              </li>
            ))
          }
        </BarMenu>

        <BarMenu label={t('blockContext.priority')}>
          {(close) =>
            [...PRIORITY_LEVELS, null].map((level) => (
              <li key={level}>
                <PopoverMenuItem
                  onClick={() => {
                    close()
                    void onBatchSetPriority(level)
                  }}
                >
                  {level === null ? t('blockContext.noPriority') : t(`toolbar.priority${level}`)}
                </PopoverMenuItem>
              </li>
            ))
          }
        </BarMenu>

        <Button variant="outline" size="xs" onClick={() => setDateOpen(true)}>
          {t('blockContext.date')}
        </Button>

        <Popover
          modal
          open={tagOpen}
          onOpenChange={setTagOpen}
          sheetTitle={t('blockContext.addTag')}
        >
          <PopoverTrigger asChild>
            <Button variant="outline" size="xs">
              {t('blockContext.tag')}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-64 p-1" aria-label={t('blockContext.addTag')}>
            <Suspense fallback={null}>
              <TagSearchList
                onSelect={(tag) => {
                  setTagOpen(false)
                  void onBatchAddTag(tag)
                }}
              />
            </Suspense>
          </PopoverContent>
        </Popover>

        <IconButton
          variant="outline"
          size="icon-xs"
          tooltip={t('pageHeader.copy')}
          ariaLabel={t('pageHeader.copy')}
          onClick={() => {
            onCopy(false).then((copied) => {
              if (copied) notify.success(t('diagramViewer.copied'))
            }, reportCopyFailed)
          }}
        >
          <Copy />
        </IconButton>

        <IconButton
          variant="outline"
          size="icon-xs"
          tooltip={t('pageHeader.cut')}
          ariaLabel={t('pageHeader.cut')}
          disabled={batchInProgress}
          onClick={() => void onCopy(true).catch(reportCopyFailed)}
        >
          <Scissors />
        </IconButton>

        <IconButton
          variant="outline"
          size="icon-xs"
          tooltip={t('contextMenu.moveToPage')}
          ariaLabel={t('contextMenu.moveToPage')}
          disabled={batchInProgress}
          onClick={onMoveToPage}
        >
          <FileOutput />
        </IconButton>

        <Button
          variant="ghost"
          size="xs"
          disabled={batchInProgress}
          onClick={() => onSetBatchDeleteConfirm(true)}
        >
          {t('blockContext.delete')}
        </Button>

        <IconButton
          variant="ghost"
          size="icon-xs"
          tooltip={t('history.clearSelectionButton')}
          ariaLabel={t('history.clearSelectionButton')}
          onClick={() => onClearSelection()}
        >
          <X />
        </IconButton>
      </div>
      {dateOpen && (
        <Suspense fallback={null}>
          <BlockDatePicker
            clearable
            onSelect={(day) => {
              setDateOpen(false)
              if (day) void onBatchSetDate(formatDate(day))
            }}
            onClear={() => {
              setDateOpen(false)
              void onBatchSetDate(null)
            }}
            onClose={() => setDateOpen(false)}
          />
        </Suspense>
      )}
      <ConfirmDialog
        open={batchDeleteConfirm}
        onOpenChange={onSetBatchDeleteConfirm}
        titleKey="blockContext.deleteConfirmTitle"
        confirmKey="action.moveToTrash"
        values={{ count: selectedBlockIds.length }}
        onConfirm={onBatchDelete}
      />
    </>
  )
}
