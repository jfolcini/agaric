/**
 * BlockDatePicker — the date editor (`DateEditor`) in a dialog, for a block's
 * due or scheduled date, a repeat's end or a link to a day. *Clear* shows only
 * while the block has the date, and always for a selection of blocks.
 *
 * No trigger opens the dialog, so `useReturnFocus` gives the focus back. On a
 * phone it is a bottom sheet (`useDialogOrSheet`), in thumb reach.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import type { DatePickerMode } from '@/components/block-tree/use-block-date-picker'
import { DateEditor } from '@/components/common/DateEditor'
import { DialogBody } from '@/components/ui/dialog'
import { SheetBody } from '@/components/ui/sheet'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { useReturnFocus } from '@/hooks/useReturnFocus'
import { parseISODate } from '@/stores/journal'

const TITLE_KEYS: Partial<Record<DatePickerMode, string>> = {
  due: 'datePicker.dueTitle',
  schedule: 'datePicker.scheduledTitle',
}

export function BlockDatePicker({
  mode,
  value = null,
  onSelect,
  onClose,
  onClear,
  clearable = false,
}: {
  /** Which date the picker edits; a due or scheduled date names the title. */
  mode?: DatePickerMode
  /** The edited date the block already has (YYYY-MM-DD): selected, in view, and clearable. */
  value?: string | null
  onSelect: (day: Date | undefined) => void
  onClose: () => void
  /** Removes `value`; offered only while there is one, or `clearable`. */
  onClear?: () => void
  /** Offer *Clear* without a `value`: several blocks have no one date. */
  clearable?: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const title = t(TITLE_KEYS[mode ?? 'date'] ?? 'journal.datePickerLabel')
  const parts = useDialogOrSheet('dialog')
  const { Root, Content, Header, Title, Description } = parts
  const returnFocus = useReturnFocus(true)

  const body = (
    <DateEditor
      value={value}
      onPick={(date) => onSelect(parseISODate(date) ?? undefined)}
      onClear={value === null && !clearable ? undefined : onClear}
    />
  )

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
        onCloseAutoFocus={returnFocus}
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
