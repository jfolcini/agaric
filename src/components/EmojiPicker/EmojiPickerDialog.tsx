/**
 * <EmojiPickerDialog> — the responsive shell around <EmojiPicker>.
 *
 * Renders the picker in a centred `Dialog` on pointer/desktop and a bottom
 * `Sheet` on mobile (coarse pointer / narrow viewport), mirroring how
 * `BlockPropertyDrawer` adapts. What a pick does (insert at the caret, set the
 * page's icon) lives in each surface, not here.
 *
 * Closing on select is the default (most callers insert one emoji and dismiss)
 * but can be disabled via `closeOnSelect={false}` for a "keep picking" flow.
 *
 * Both shells carry `data-editor-portal`: opened from a block (`/emoji`, the
 * toolbar button), the pick inserts at the roving editor's caret, so taking
 * focus must not unmount that editor (`useEditorBlur`).
 *
 * On touch without a keyboard the shell itself takes the focus: in the search box it would bring up
 * the soft keyboard, over the emoji. Else the search box does, as the first control in the shell.
 * With an `autoFocus` of its own it had it before the shell's focus trap listened, which then could
 * not give it back when an editor opened together with the picker took it a frame later.
 */

import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { EmojiPicker } from '@/components/EmojiPicker/EmojiPicker'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'

export interface EmojiPickerDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Called with the chosen native emoji `char` (skin tone already applied). */
  onSelect: (char: string) => void
  /** What the picked emoji is for; without one, it is inserted. */
  heading?: string
  /** Dismiss the dialog/sheet after a selection (default true). */
  closeOnSelect?: boolean
}

export function EmojiPickerDialog({
  open,
  onOpenChange,
  onSelect,
  heading,
  closeOnSelect = true,
}: EmojiPickerDialogProps) {
  const { t } = useTranslation()
  const phoneLayout = usePhoneLayout()
  const hasKeyboard = useKeyboardHints()
  const focusShell = (event: Event) => {
    if (hasKeyboard) return
    event.preventDefault()
    ;(event.currentTarget as HTMLElement).focus()
  }

  const handleSelect = useCallback(
    (char: string) => {
      onSelect(char)
      if (closeOnSelect) onOpenChange(false)
    },
    [onSelect, closeOnSelect, onOpenChange],
  )

  if (phoneLayout) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="bottom" data-editor-portal="" onOpenAutoFocus={focusShell}>
          <SheetHeader>
            <SheetTitle>{heading ?? t('emojiPicker.title')}</SheetTitle>
            <SheetDescription className="sr-only">
              {t('emojiPicker.dialogDescription')}
            </SheetDescription>
          </SheetHeader>
          <EmojiPicker onSelect={handleSelect} />
        </SheetContent>
      </Sheet>
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Mouse: just wider than the 8-column grid. Touch keeps the room its
          44px category tabs and skin-tone buttons need. */}
      <DialogContent
        className="sm:max-w-sm coarse:sm:max-w-md"
        data-editor-portal=""
        onOpenAutoFocus={focusShell}
      >
        <DialogHeader>
          <DialogTitle>{heading ?? t('emojiPicker.title')}</DialogTitle>
          <DialogDescription className="sr-only">
            {t('emojiPicker.dialogDescription')}
          </DialogDescription>
        </DialogHeader>
        <EmojiPicker onSelect={handleSelect} />
      </DialogContent>
    </Dialog>
  )
}
