/**
 * BlockDatePicker — the date editor (`DateEditor`) for a block's due or
 * scheduled date, a repeat's end or a link to a day: beside the chip it was
 * opened from, as in the task lists, or in a dialog without one. *Clear* shows
 * only while the block has the date, and always for a selection of blocks.
 *
 * On a phone it is a bottom sheet (`useDialogOrSheet`), in thumb reach.
 */

import type React from 'react'
import { useEffect, useEffectEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { DatePickerMode } from '@/components/block-tree/use-block-date-picker'
import { DateEditor } from '@/components/common/DateEditor'
import { DialogBody } from '@/components/ui/dialog'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { SheetBody } from '@/components/ui/sheet'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useReturnFocus } from '@/hooks/useReturnFocus'
import { scrollParentY } from '@/lib/scroll-parent'
import { parseISODate } from '@/stores/journal'

const TITLE_KEYS: Record<DatePickerMode, string> = {
  date: 'datePicker.linkTitle',
  due: 'datePicker.dueTitle',
  schedule: 'datePicker.scheduledTitle',
  'repeat-until': 'datePicker.repeatUntilTitle',
}

/** The picker beside `chip`, which goes when the chip does: its block scrolled away, or its page left. */
function BesideChip({
  chip,
  name,
  onClose,
  children,
}: {
  chip: HTMLElement
  name: string
  onClose: () => void
  children: React.ReactNode
}): React.ReactElement {
  const returnFocus = useReturnFocus(true, undefined, undefined)
  const close = useEffectEvent(onClose)
  useEffect(() => {
    const observer = new MutationObserver(() => {
      if (!chip.isConnected) close()
    })
    observer.observe(document.body, { childList: true, subtree: true })
    // Page mode keeps the chip of a block scrolled away: gone as far as block mode takes it out.
    const inView = new IntersectionObserver(
      (entries) => {
        if (entries.at(-1)?.isIntersecting === false) close()
      },
      { root: scrollParentY(chip), rootMargin: '200px 0px' },
    )
    inView.observe(chip)
    return () => {
      observer.disconnect()
      inView.disconnect()
    }
  }, [chip])
  return (
    <Popover
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <PopoverAnchor virtualRef={{ current: chip }} />
      <PopoverContent
        align="start"
        className="date-picker-popup w-auto"
        aria-label={name}
        data-testid="date-picker-popup"
        data-editor-portal=""
        {...returnFocus}
      >
        {children}
      </PopoverContent>
    </Popover>
  )
}

export function BlockDatePicker({
  mode,
  value = null,
  word,
  onSelect,
  onClose,
  onClear,
  count,
  anchor = null,
}: {
  /** Which date the picker edits, for its title. */
  mode: DatePickerMode
  /** The edited date the block already has (YYYY-MM-DD): selected, in view, and clearable. */
  value?: string | null
  /** The day its field opens on, `today`: Enter takes it. */
  word?: string | undefined
  onSelect: (day: Date | undefined) => void
  onClose: () => void
  /** Removes `value`; offered only while there is one, or with a `count`. */
  onClear?: () => void
  /** How many blocks get the date: they have no one `value`. */
  count?: number | undefined
  /** The chip it was opened from. */
  anchor?: HTMLElement | null
}): React.ReactElement {
  const { t } = useTranslation()
  const selectionKey =
    mode === 'schedule' ? 'datePicker.selectionScheduledTitle' : 'datePicker.selectionTitle'
  const title = count === undefined ? t(TITLE_KEYS[mode]) : t(selectionKey, { count })
  const parts = useDialogOrSheet('dialog')
  const isTouch = useIsTouch()
  const { Root, Content, Header, Title, Description } = parts
  const [opened, setOpened] = useState({ anchor, nth: 0 })
  if (opened.anchor !== anchor) setOpened({ anchor, nth: opened.nth + 1 })

  const body = (
    <DateEditor
      value={value}
      word={word}
      onPick={(date) => onSelect(parseISODate(date) ?? undefined)}
      onClear={value === null && count === undefined ? undefined : onClear}
    />
  )

  if (anchor !== null && !parts.isMobile) {
    return (
      // One per chip: the press that moves it to another chip is outside of the one it closes.
      <BesideChip key={opened.nth} chip={anchor} name={title} onClose={onClose}>
        {body}
      </BesideChip>
    )
  }

  return (
    <Root
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <Content
        aria-label={title}
        // Wide enough for the quick picks and *Clear* on one line.
        className={
          parts.isMobile
            ? 'date-picker-popup'
            : 'date-picker-popup max-w-[calc(100vw-2rem)] sm:max-w-sm'
        }
        data-testid="date-picker-popup"
        data-editor-portal=""
        // The block's menu, a sheet too, takes the focus back from `DateEditor` until this one has it.
        onOpenAutoFocus={(e) => {
          if (!parts.isMobile || !isTouch) return
          e.preventDefault()
          ;(e.currentTarget as HTMLElement).focus()
        }}
      >
        <Header>
          <Title>{title}</Title>
          <Description className="sr-only">{t('dateChip.placeholder')}</Description>
        </Header>
        {/* The calendar can outgrow a sheet lifted above the soft keyboard,
            so the body scrolls there too. */}
        {parts.isMobile ? <SheetBody>{body}</SheetBody> : <DialogBody>{body}</DialogBody>}
      </Content>
    </Root>
  )
}
