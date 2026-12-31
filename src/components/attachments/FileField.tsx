/** FileField — one optional file of a form: a button to choose it, then its name and an X. */

import { Paperclip, X } from 'lucide-react'
import type React from 'react'
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'

export interface FileFieldProps {
  /** For the field's `Label`, where it has one. */
  id?: string
  /** The field's name, as its label says it. */
  label: string
  /** The button's text while no file is chosen. */
  choose: string
  accept: string
  file: File | null
  autoFocus?: boolean
  onChange: (file: File | null) => void
}

export function FileField({
  id,
  label,
  choose,
  accept,
  file,
  autoFocus,
  onChange,
}: FileFieldProps): React.ReactElement {
  const { t } = useTranslation()
  const inputRef = useRef<HTMLInputElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  return (
    <div className="flex min-w-0 items-center gap-1">
      <input
        ref={inputRef}
        id={id}
        type="file"
        aria-label={label}
        accept={accept}
        className="hidden"
        onChange={(e) => {
          // A dismissed chooser empties the field in some webviews, and keeps the file here.
          const chosen = e.target.files?.[0]
          if (chosen) onChange(chosen)
          // The same file can be chosen again after the X.
          e.target.value = ''
        }}
      />
      <Button
        ref={buttonRef}
        type="button"
        variant="outline"
        className="min-w-0 shrink justify-start"
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the caller's, for a field shown on demand
        autoFocus={autoFocus}
        aria-description={label}
        onClick={() => inputRef.current?.click()}
      >
        <Paperclip />
        <span className="truncate">{file?.name ?? choose}</span>
      </Button>
      {file && (
        <IconButton
          type="button"
          variant="ghost"
          ariaLabel={t('meeting.removeFile', { filename: file.name })}
          tooltip={t('meeting.removeFile', { filename: file.name })}
          onClick={() => {
            onChange(null)
            buttonRef.current?.focus()
          }}
        >
          <X />
        </IconButton>
      )}
    </div>
  )
}
