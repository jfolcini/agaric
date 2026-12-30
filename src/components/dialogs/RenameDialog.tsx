/**
 * RenameDialog — reusable modal for renaming an entity.
 *
 * Uses Dialog (not AlertDialog) because the modal contains a form input.
 * Generic via optional
 * title / description / placeholder / ariaLabel props.
 *
 * Validates the entered name before invoking onConfirm.
 *  - Strips ASCII control characters (U+0000–U+001F, U+007F).
 *  - Trims leading/trailing whitespace.
 *  - Disallows empty names.
 *  - Caps length at `maxLength`, MAX_RENAME_LENGTH (64) characters by default.
 * Errors are shown inline via aria-invalid + a `FieldError`.
 *
 * On a phone (`usePhoneLayout`) the dialog
 * renders as a bottom Sheet so the form input + footer buttons sit within
 * thumb reach. The desktop path keeps the regular Radix `Dialog` (not
 * `AlertDialog`) so dismiss-on-outside-click / Escape works without
 * confirmation gating. Both paths share the same controlled `open` /
 * `onOpenChange` API.
 */

import type React from 'react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { DialogBody } from '@/components/ui/dialog'
import { FieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { cleanPath, pathParts } from '@/lib/page-tree'

export const MAX_RENAME_LENGTH = 64

// Strip ASCII control chars (\u0000-\u001F, \u007F). Keeps printable text intact.
// oxlint-disable-next-line eslint/no-control-regex -- validation strips control chars by design
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/g

export function sanitizeRenameInput(raw: string): string {
  return raw.replace(CONTROL_CHARS, '').trim()
}

export type RenameValidationError = 'empty' | 'tooLong' | null

export function validateRenameInput(
  raw: string,
  maxLength: number | null = MAX_RENAME_LENGTH,
): RenameValidationError {
  const cleaned = sanitizeRenameInput(raw)
  if (cleaned.length === 0) return 'empty'
  if (maxLength !== null && cleaned.length > maxLength) return 'tooLong'
  return null
}

interface RenameDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /**
   * An answer to wait for is why the name was refused, which keeps the dialog open, or `null`.
   * Until it comes the dialog cannot be closed: a refusal needs somewhere to stand.
   */
  onConfirm: (name: string) => void | Promise<string | null>
  currentName: string
  title?: string
  description?: string
  placeholder?: string
  ariaLabel?: string
  className?: string
  /** The longest name allowed; `null` for one of any length, as a page's title is. */
  maxLength?: number | null
  /** The name is a path, as `Work/Plans` is: each part is trimmed, and an empty one goes. */
  isPath?: boolean
  /** A caller's own refusal of a cleaned name, shown like the built-in ones. */
  validate?: (name: string) => string | null
  /** Where the focus goes when the dialog closes, if not back to what had it. */
  onCloseAutoFocus?: (event: Event) => void
}

export function RenameDialog({
  open,
  onOpenChange,
  onConfirm,
  currentName,
  title,
  description,
  placeholder,
  ariaLabel,
  className,
  maxLength = MAX_RENAME_LENGTH,
  isPath = false,
  validate,
  onCloseAutoFocus,
}: RenameDialogProps): React.ReactElement {
  const { t } = useTranslation()
  const [name, setName] = useState(currentName)
  const [touched, setTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const [refused, setRefused] = useState<{ name: string; reason: string } | null>(null)
  const errorId = useId()

  // Reset when dialog opens with new name, in the same render: the field selects
  // the name as it mounts.
  const seed = open ? currentName : null
  const [seededWith, setSeededWith] = useState(seed)
  if (seededWith !== seed) {
    setSeededWith(seed)
    if (seed !== null) {
      setName(seed)
      setTouched(false)
      setRefused(null)
    }
  }

  const sanitized = sanitizeRenameInput(name)
  const cleaned = isPath ? cleanPath(sanitized) : sanitized
  const builtinError = validateRenameInput(cleaned, maxLength)
  const callerError =
    builtinError === null
      ? (validate?.(cleaned) ?? (refused?.name === cleaned ? refused.reason : null))
      : null
  const validationError = builtinError ?? callerError
  // Show inline error after the user has interacted with the input or
  // attempted to submit (avoids flagging the empty initial state).
  const showError = touched && validationError !== null
  const builtinMessages = {
    empty: t('rename.errorEmpty'),
    tooLong: t('rename.errorTooLong', { max: maxLength }),
  }
  const errorMessage = builtinError === null ? callerError : builtinMessages[builtinError]

  const handleSave = async () => {
    if (validationError !== null) {
      setTouched(true)
      return
    }
    if (saving) return
    const answer = onConfirm(cleaned)
    if (answer !== undefined) {
      setSaving(true)
      const reason = await answer.finally(() => setSaving(false))
      if (reason !== null) {
        setTouched(true)
        setRefused({ name: cleaned, reason })
        return
      }
    }
    onOpenChange(false)
  }

  const parts = useDialogOrSheet('dialog')
  const { Root, Content, Header, Title, Description, Footer } = parts

  const formBody = (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void handleSave()
      }}
    >
      <Input
        value={name}
        onChange={(e) => {
          // Strip control chars eagerly so paste of binary noise can't
          // even appear in the field. Trimming is deferred until submit
          // so users can still type spaces between words.
          setName(e.target.value.replace(CONTROL_CHARS, ''))
          if (!touched) setTouched(true)
        }}
        onFocus={({ target }) => {
          // As it opens only: coming back to the field must not select what was typed since.
          if (touched) return
          // Typing replaces the name, and keeps the folder it is in.
          const ownName = isPath ? (pathParts(name).at(-1) ?? '') : name
          target.setSelectionRange(name.length - ownName.length, name.length)
        }}
        onBlur={() => setTouched(true)}
        placeholder={placeholder ?? t('rename.placeholder')}
        aria-label={ariaLabel ?? t('device.deviceNameLabel')}
        readOnly={saving}
        aria-invalid={showError ? true : undefined}
        aria-describedby={showError ? errorId : undefined}
        maxLength={maxLength === null ? undefined : maxLength * 2}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- rename dialog opens on demand; focus the name input on open so the user can edit/replace the name immediately
        autoFocus
      />
      {showError ? <FieldError id={errorId}>{errorMessage}</FieldError> : null}
    </form>
  )

  return (
    <Root
      open={open}
      onOpenChange={(next) => {
        if (!saving) onOpenChange(next)
      }}
    >
      <Content className={className} onCloseAutoFocus={onCloseAutoFocus}>
        <Header>
          <Title>{title ?? t('rename.title')}</Title>
          <Description>{description ?? t('rename.deviceName')}</Description>
        </Header>
        {/*
          route the body through DialogBody on desktop so a tall
          body scrolls and the footer stays pinned. The mobile Sheet path
          keeps its native flow — the shared SheetContent viewport cap is
          sufficient for this short form, while a SheetBody would introduce
          a nested scroll context.
        */}
        {parts.isMobile ? formBody : <DialogBody>{formBody}</DialogBody>}
        <Footer>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t('rename.cancel')}
          </Button>
          <Button onClick={() => void handleSave()} disabled={saving || validationError !== null}>
            {t('rename.save')}
          </Button>
        </Footer>
      </Content>
    </Root>
  )
}
