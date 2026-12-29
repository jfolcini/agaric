/**
 * ChipTextField — the text field of a chip's value or name. Enter or leaving it
 * saves what is typed; a refusal keeps the text and says under it what is wrong.
 */

import type React from 'react'
import { useEffect, useId, useRef, useState } from 'react'

import { FieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import type { UiCopy } from '@/lib/i18n'
import { notify } from '@/lib/notify'

export interface ChipTextFieldProps {
  label: string
  stored: string
  inputMode?: 'decimal' | undefined
  /** Writes the changed text; answers why it is refused, or `null` once it is written. */
  save: (text: string) => Promise<UiCopy | null>
  /** True while the open field's save runs, whose answer then closes the popup or keeps it. */
  savingRef: React.RefObject<boolean>
  onDone: () => void
  /** Told of the first change, which a definition that lands later must not replace. */
  onTyped?: (() => void) | undefined
}

export function ChipTextField(props: ChipTextFieldProps): React.ReactElement {
  const { label, stored, inputMode, save, savingRef, onDone, onTyped } = props
  const [text, setText] = useState(stored)
  const [refused, setRefused] = useState<{ text: string; reason: UiCopy } | null>(null)
  const errorId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const isOpen = useRef(false)
  useEffect(() => {
    isOpen.current = true
    inputRef.current?.setSelectionRange(stored.length, stored.length)
    return () => {
      isOpen.current = false
      // The next chip's field, not this one's answer, decides over the popup now.
      savingRef.current = false
    }
    // oxlint-disable-next-line react/exhaustive-deps -- the caret goes behind the text once, as the field opens
  }, [])

  const commit = async (): Promise<void> => {
    const typed = text.trim()
    if (typed === stored) {
      onDone()
      return
    }
    if (savingRef.current || typed === refused?.text) return
    savingRef.current = true
    const reason = await save(typed)
    if (isOpen.current) savingRef.current = false
    if (reason === null) onDone()
    else if (isOpen.current) setRefused({ text: typed, reason })
    // Escape or another chip has closed it meanwhile.
    else notify.error(reason)
  }

  const isRefused = refused !== null && refused.text === text.trim()
  return (
    <>
      <Input
        ref={inputRef}
        size="sm"
        type="text"
        inputMode={inputMode}
        // As wide as the chip in the popup by it, and as the sheet of a phone.
        className="w-full"
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the one control of a popup that opens on demand
        autoFocus
        value={text}
        aria-label={label}
        aria-invalid={isRefused}
        data-unsaved={text.trim() !== stored || undefined}
        aria-describedby={isRefused ? errorId : undefined}
        onChange={(e) => {
          setText(e.target.value)
          onTyped?.()
        }}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
          e.preventDefault()
          void commit()
        }}
      />
      {isRefused && <FieldError id={errorId}>{refused.reason}</FieldError>}
    </>
  )
}
