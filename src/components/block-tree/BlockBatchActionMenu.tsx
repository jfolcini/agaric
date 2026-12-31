/**
 * BlockBatchActionMenu — the bar for selected blocks: how many, their *State*,
 * *Priority*, *Date* and *Tag*, *Copy*, *Cut*, *Move to page…*, *Delete* (which asks first) and
 * *Clear selection*.
 *
 * It shows from two selected blocks: the one block Escape selects acts through
 * its own menu and keys. On a phone it shows from one picked block: a phone has
 * no Escape key of its own, and the bar's ✕ ends the selection.
 *
 * The journal week and stream mount one tree per day, each with its share of the
 * selection. One bar stands for them all, and acts on every share.
 *
 * Not to be confused with the floating long-press / right-click menu in
 * `src/components/editor/BlockContextMenu.tsx`.
 */

import { Copy, FileOutput, Scissors, X } from 'lucide-react'
import type React from 'react'
import { Suspense, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { reportCopyFailed } from '@/components/block-tree/copy-blocks'
import {
  actOnShares,
  type SelectionShare,
  type SelectionShares,
  useSelectionShares,
} from '@/components/block-tree/selection-shares'
import { SelectionBar } from '@/components/common/SelectionBar'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { TaskCheckbox } from '@/components/editor/TaskMarkerButton'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { formatDate } from '@/lib/date-utils'
import { lazyPart } from '@/lib/lazy-with-preload'
import { notify } from '@/lib/notify'
import { PRIORITY_LEVELS } from '@/lib/priority-levels'
import { TASK_STATES } from '@/lib/task-states'
import { selectIsPicking, useBlockStore } from '@/stores/blocks'

// Lazy: the calendar and the tag search (cmdk) load when they are opened.
const BlockDatePicker = lazyPart(() =>
  import('@/components/block-tree/BlockDatePicker').then((m) => ({ default: m.BlockDatePicker })),
)
const TagSearchList = lazyPart(() =>
  import('@/components/filters/forms/TagSearchList').then((m) => ({ default: m.TagSearchList })),
)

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

export function BlockBatchActionMenu(props: SelectionShare): React.ReactElement | null {
  const phoneLayout = usePhoneLayout()
  // The whole selection, not this tree's share: one block selected in each of
  // two journal days is a selection of two.
  const shown = useBlockStore((s) =>
    phoneLayout ? selectIsPicking(s) : s.selectedBlockIds.length >= 2,
  )
  const shares = useSelectionShares(props, shown && props.selectedBlockIds.length > 0)
  return shares && <BlockSelectionBar shares={shares} />
}

function BlockSelectionBar({ shares }: { shares: SelectionShares }): React.ReactElement {
  const { t } = useTranslation()
  const [dateOpen, setDateOpen] = useState(false)
  const [tagOpen, setTagOpen] = useState(false)
  const [first] = shares
  const count = shares.reduce((n, share) => n + share.selectedBlockIds.length, 0)
  const words = shares.reduce((n, share) => n + share.words, 0)
  const inside = shares.reduce((n, share) => n + share.countInside(), 0)
  const batchInProgress = shares.some((share) => share.batchInProgress)
  const setDate = (day: string | null) =>
    void actOnShares(shares, (share) => share.onBatchSetDate(day))

  return (
    <>
      <SelectionBar className="batch-toolbar gap-2" data-testid="batch-toolbar">
        <span className="mr-auto text-sm font-medium tabular-nums">
          {count} {t('blockContext.selected')}
          <span className="font-normal text-muted-foreground max-[400px]:hidden">
            {' · '}
            {t('metadata.wordCount', { count: words })}
          </span>
        </span>

        <BarMenu label={t('blockContext.state')}>
          {(close) =>
            [...TASK_STATES, null].map((state) => (
              <li key={state}>
                <PopoverMenuItem
                  onClick={() => {
                    close()
                    void actOnShares(shares, (share) => share.onBatchSetTodo(state))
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
                    void actOnShares(shares, (share) => share.onBatchSetPriority(level))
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
                canCreate
                onSelect={(tag) => {
                  setTagOpen(false)
                  void actOnShares(shares, (share) => share.onBatchAddTag(tag))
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
            first.onCopy(false).then((copied) => {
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
          onClick={() => void first.onCopy(true).catch(reportCopyFailed)}
        >
          <Scissors />
        </IconButton>

        <IconButton
          variant="outline"
          size="icon-xs"
          tooltip={t('contextMenu.moveToPage')}
          ariaLabel={t('contextMenu.moveToPage')}
          disabled={batchInProgress}
          onClick={first.onMoveToPage}
        >
          <FileOutput />
        </IconButton>

        <Button
          variant="ghost"
          size="xs"
          disabled={batchInProgress}
          onClick={() => first.onSetBatchDeleteConfirm(true)}
        >
          {t('blockContext.delete')}
        </Button>

        <IconButton
          variant="ghost"
          size="icon-xs"
          tooltip={t('history.clearSelectionButton')}
          ariaLabel={t('history.clearSelectionButton')}
          onClick={() => first.onClearSelection()}
        >
          <X />
        </IconButton>
      </SelectionBar>
      {dateOpen && (
        <Suspense fallback={null}>
          <BlockDatePicker
            mode="due"
            count={count}
            onSelect={(day) => {
              setDateOpen(false)
              if (day) setDate(formatDate(day))
            }}
            onClear={() => {
              setDateOpen(false)
              setDate(null)
            }}
            onClose={() => setDateOpen(false)}
          />
        </Suspense>
      )}
      <ConfirmDialog
        open={first.batchDeleteConfirm}
        onOpenChange={first.onSetBatchDeleteConfirm}
        titleKey="blockContext.deleteConfirmTitle"
        confirmKey="action.moveToTrash"
        values={{ count }}
        {...(inside > 0 && {
          descriptionKey: 'blockContext.deleteConfirmInside',
          descriptionValues: { count: inside },
        })}
        onConfirm={() => actOnShares(shares, (share) => share.onBatchDelete())}
      />
    </>
  )
}
