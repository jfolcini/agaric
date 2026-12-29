/**
 * SaveViewDialog — name-entry modal for saving the current Pages view or
 * query as a named saved view. Validates only non-empty + a length cap; a name
 * the space already holds is refused by the save itself (`saveView` in
 * `src/lib/saved-views.ts`), which reads the space's titles. The dialog stays
 * open on such a name and says why.
 */

import type React from 'react'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { FieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export const MAX_SAVED_VIEW_NAME_LENGTH = 64

/** Lowest ASCII control-char code point (NUL). */
const ASCII_CONTROL_LOW_MAX = 31
/** DEL code point — the one control char above the printable ASCII range. */
const ASCII_DEL = 127

/**
 * Strip ASCII control characters (code points 0-31 and DEL/127) by
 * iterating code points rather than a regex character class — a literal
 * control-char escape sequence in a regex is fragile across this file's
 * write/read pipeline (control bytes can get transcoded), so this stays
 * byte-code-driven and easy to reason about instead.
 */
function stripControlChars(raw: string): string {
  let out = ''
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0
    if (code <= ASCII_CONTROL_LOW_MAX || code === ASCII_DEL) continue
    out += ch
  }
  return out
}

export function sanitizeSavedViewName(raw: string): string {
  return stripControlChars(raw).trim()
}

export type SaveViewNameError = 'empty' | 'tooLong' | null

export function validateSavedViewName(raw: string): SaveViewNameError {
  const cleaned = sanitizeSavedViewName(raw)
  if (cleaned.length === 0) return 'empty'
  if (cleaned.length > MAX_SAVED_VIEW_NAME_LENGTH) return 'tooLong'
  return null
}

export interface SaveViewDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Saves under the sanitized name; resolves to why that name is refused, which keeps the dialog open. */
  onConfirm: (name: string) => Promise<string | null>
}

export function SaveViewDialog({
  open,
  onOpenChange,
  onConfirm,
}: SaveViewDialogProps): React.ReactElement {
  const { t } = useTranslation()
  const [name, setName] = useState('')
  const [touched, setTouched] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const errorId = useId()
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)

  // Reset on every open so a previous attempt's text doesn't linger.
  useEffect(() => {
    if (open) {
      // oxlint-disable-next-line react/set-state-in-effect -- clears the draft name on each reopen; a plain derive would discard the user's edits; the guarded adjust is out of scope; see #4407
      setName('')
      setTouched(false)
      setRefusal(null)
    }
  }, [open])

  const validationError = validateSavedViewName(name)
  const showError = refusal !== null || (touched && validationError !== null)
  const errorMessage =
    validationError === 'empty'
      ? t('pageBrowser.savedViews.nameEmpty')
      : validationError === 'tooLong'
        ? t('pageBrowser.savedViews.nameTooLong', { max: MAX_SAVED_VIEW_NAME_LENGTH })
        : refusal

  const handleSave = async () => {
    if (validationError !== null) {
      setTouched(true)
      return
    }
    if (saving) return
    setSaving(true)
    const refused = await onConfirm(sanitizeSavedViewName(name))
    setSaving(false)
    setRefusal(refused)
    if (refused === null) onOpenChange(false)
    else inputRef.current?.focus()
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="save-view-dialog">
        <DialogHeader>
          <DialogTitle>{t('pageBrowser.savedViews.dialogTitle')}</DialogTitle>
          <DialogDescription>{t('pageBrowser.savedViews.dialogDescription')}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void handleSave()
            }}
          >
            <Label htmlFor={inputId} className="sr-only">
              {t('pageBrowser.savedViews.nameLabel')}
            </Label>
            <Input
              id={inputId}
              ref={inputRef}
              value={name}
              onChange={(e) => {
                setName(stripControlChars(e.target.value))
                setRefusal(null)
                if (!touched) setTouched(true)
              }}
              onBlur={() => setTouched(true)}
              placeholder={t('pageBrowser.savedViews.namePlaceholder')}
              aria-invalid={showError ? true : undefined}
              aria-describedby={showError ? errorId : undefined}
              maxLength={MAX_SAVED_VIEW_NAME_LENGTH * 2}
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- dialog opens on demand; focus the name input immediately
              autoFocus
            />
            {showError && errorMessage ? (
              <FieldError id={errorId}>{errorMessage}</FieldError>
            ) : null}
          </form>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('pageBrowser.savedViews.cancel')}
          </Button>
          <Button
            onClick={() => void handleSave()}
            disabled={validationError !== null}
            loading={saving}
          >
            {t('pageBrowser.savedViews.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
