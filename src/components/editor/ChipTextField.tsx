/**
 * ChipTextField — the text field of a chip's value or name. Enter or leaving it
 * saves what is typed; a refusal keeps the text and says under it what is wrong.
 */

import type React from 'react'
import { useEffect, useId, useRef, useState } from 'react'

import { FieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { isComposingKey } from '@/lib/composing-key'
import type { UiCopy } from '@/lib/i18n'
import { notify } from '@/lib/notify'

export interface ChipTextFieldProps {
  label: string
  stored: string
  inputMode?: 'decimal' | undefined
  /** Writes the changed text; answers why it is refused, or `null` once it is written. */
  save: (text: string) => Promise<UiCopy | null>
  /** Why the text cannot be saved, said as it is typed; `null` when it may. */
  check?: ((text: string) => UiCopy | null) | undefined
  /** True while the open field's save runs, whose answer then closes the popup or keeps it. */
  savingRef: React.RefObject<boolean>
  onDone: () => void
  /** Told of the first change, which a definition that lands later must not replace. */
  onTyped?: (() => void) | undefined
}

export function ChipTextField(props: ChipTextFieldProps): React.ReactElement {
  const { label, stored, inputMode, save, check, savingRef, onDone, onTyped } = props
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

  const typed = text.trim()
  const commit = async (): Promise<void> => {
    if (typed === stored) {
      onDone()
      return
    }
    if (savingRef.current || typed === refused?.text) return
    savingRef.current = true
    const answer = await save(typed)
    if (isOpen.current) savingRef.current = false
    if (answer === null) onDone()
    else if (isOpen.current) setRefused({ text: typed, reason: answer })
    // Escape or another chip has closed it meanwhile.
    else notify.error(answer)
  }

  const reason = check?.(typed) ?? (refused?.text === typed ? refused.reason : null)
  const isRefused = reason !== null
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
        data-unsaved={typed !== stored || undefined}
        aria-describedby={isRefused ? errorId : undefined}
        onChange={(e) => {
          setText(e.target.value)
          onTyped?.()
        }}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || isComposingKey(e)) return
          e.preventDefault()
          void commit()
        }}
      />
      {isRefused && <FieldError id={errorId}>{reason}</FieldError>}
    </>
  )
}
