/**
 * PropertyField — a single editable property row (name label + value input + optional
 * remove button).
 *
 * Named for its role (an editable field for one property) to disambiguate from
 * the generated wire type `PropertyRow` (lib/tauri) and the typed dispatcher
 * `PropertyRowEditor`.
 *
 * Extracted from `BlockPropertyDrawer` into its own leaf component so
 * that both `BlockPropertyDrawer` and `BuiltinDateFields` can import it without
 * forming an import cycle.
 */

import type { LucideIcon } from 'lucide-react'
import { X } from 'lucide-react'
import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DateField } from '@/components/properties/DateField'
import { UnfitValueMark } from '@/components/properties/UnfitValueMark'
import { Button } from '@/components/ui/button'
import { InfoPopover } from '@/components/ui/info-popover'
import { Input } from '@/components/ui/input'
import { TruncatedText } from '@/components/ui/truncated-text'
import { readNumber } from '@/lib/property-save-utils'
import { readRepeatRule } from '@/lib/repeat-utils'
import { unsavedField } from '@/lib/unsaved-field'
import { cn } from '@/lib/utils'

export interface PropertyFieldProps {
  /**
   * The raw property key (e.g. `repeat`, `status`). Used to surface
   * key-specific affordances such as the `repeat` syntax help popover
   *. When omitted, no key-specific UI is rendered.
   */
  propKey?: string
  /** Optional icon before the label. */
  icon?: LucideIcon | undefined
  /** The property's name, shown as the row's label. */
  label: string
  /** The stored value. A new one shows at once, except over text being typed. */
  value: string
  /** HTML input type, or "date" for the date editor. Defaults to the browser default (text). */
  inputType?: string
  /** The value is a number, typed in a text field. */
  number?: boolean | undefined
  /** Accessible label for the input element. */
  ariaLabel: string
  /** Optional stable selector applied as `data-testid` on the value input (for E2E specs). */
  testId?: string | undefined
  /** Called with the changed value: when the input loses focus or Enter is pressed, or a date is picked. */
  onSave: (value: string) => void
  /** When provided, renders the X (remove) button. Omit or pass null/undefined to hide it. */
  onRemove?: (() => void) | null | undefined
  /** Accessible label for the remove button. */
  removeAriaLabel?: string
  /** The value doesn't fit its key's definition: the field carries a mark. */
  unfit?: boolean | undefined
  /** Save an untouched field too: a draft row's caller drops it on an empty save. */
  forceSaveOnBlur?: boolean | undefined
}

export function PropertyField({
  propKey,
  icon: Icon,
  label,
  value,
  inputType,
  number = false,
  ariaLabel,
  testId,
  onSave,
  onRemove,
  removeAriaLabel,
  unfit = false,
  forceSaveOnBlur = false,
}: PropertyFieldProps): React.ReactElement {
  const { t } = useTranslation()
  const [draft, setDraft] = useState(value)
  const [editing, setEditing] = useState(false)
  // Another value was handed over and not refused yet: the stored one is a change too.
  const [sent, setSent] = useState<string | null>(null)
  const [lastValue, setLastValue] = useState(value)
  if (value !== lastValue) {
    setLastValue(value)
    setSent(null)
    if (!editing) setDraft(value)
  }
  // Writing the untouched value back could overwrite a newer one that just synced in, be refused
  // or rewritten to fit, or write a ref's title as text.
  const isSending = sent !== null && sent !== value
  const save = (next: string): void => {
    if (!forceSaveOnBlur && !isSending && next === value) return
    setSent(next)
    onSave(next)
  }
  // A rule handed over and not taken was refused, and leaving the field again is no new try.
  const [offered, setOffered] = useState<string | null>(null)
  const isDate = inputType === 'date'
  const isRepeat = propKey === 'repeat'

  const input = isDate ? (
    <DateField value={value} ariaLabel={ariaLabel} testId={testId} onPick={save} />
  ) : (
    <Input
      size="sm"
      className={cn((isRepeat || unfit) && 'flex-1')}
      type={inputType}
      inputMode={number ? 'decimal' : undefined}
      aria-label={ariaLabel}
      {...(testId !== undefined ? { 'data-testid': testId } : {})}
      value={draft}
      onBlur={() => {
        setEditing(false)
        const typed = number && value !== '' && draft.trim() !== '' ? readNumber(draft) : undefined
        const isSame = !isSending && typed != null && typed === readNumber(value)
        // The stored text comes back over "12,0", which changes nothing, and over no number.
        if (isSame || typed === null) setDraft(value)
        if (isSame) return
        const next = isRepeat ? readRepeatRule(draft, t) : draft
        setDraft(typed === null ? value : next)
        if (isRepeat && next === offered) return
        setOffered(next)
        save(next)
      }}
      onChange={(e) => {
        setEditing(true)
        setOffered(null)
        setDraft(e.target.value)
      }}
      {...unsavedField(draft !== value, () => {
        // Untouched again, so a save still running shows its value here.
        setEditing(false)
        setSent(null)
        setDraft(value)
      })}
    />
  )
  const mark = unfit && propKey !== undefined && <UnfitValueMark propKey={propKey} value={value} />

  return (
    <div className="grid grid-cols-[auto_1fr_auto] items-center gap-2">
      {/* A plain label, not a chip: a bordered name read as a button (#7040 O7). */}
      <PropertyFieldLabel icon={Icon} label={label} />
      <div className="flex-1">
        {/* when the row is the `repeat` property, wrap the Input
            and its ⓘ help trigger in a flex container, as a value
            that doesn't fit wraps it with its mark. */}
        {isRepeat ? (
          <div className="flex items-center gap-1">
            {input}
            <InfoPopover
              variant="icon"
              ariaLabel={t('property.repeatHelpLabel')}
              content={
                <div className="w-72 space-y-2 text-xs">
                  <p className="font-medium">{t('property.repeatHelpTitle')}</p>
                  <dl className="space-y-1">
                    <div>
                      <dt className="font-mono inline">++ </dt>
                      <dd className="inline text-muted-foreground">
                        {t('property.repeatHelpCatchup')}
                      </dd>
                    </div>
                    <div>
                      <dt className="font-mono inline">.+ </dt>
                      <dd className="inline text-muted-foreground">
                        {t('property.repeatHelpFromCompletion')}
                      </dd>
                    </div>
                  </dl>
                  <p className="text-muted-foreground italic">{t('property.repeatHelpExample')}</p>
                </div>
              }
            />
            {mark}
          </div>
        ) : unfit ? (
          <div className="flex items-center gap-1">
            {input}
            {mark}
          </div>
        ) : (
          input
        )}
      </div>
      {onRemove && (
        <Button
          variant="ghost"
          size="icon-xs"
          className="shrink-0 text-muted-foreground hover:text-destructive active:text-destructive active:scale-95"
          aria-label={removeAriaLabel}
          onClick={onRemove}
        >
          <X className="h-3 w-3" />
        </Button>
      )}
    </div>
  )
}

/** The width of every property row's name, so that their fields stand in one column. */
export const PROPERTY_LABEL_WIDTH = 'w-28 shrink-0 coarse:w-22'

/** A property row's name: muted text, with the built-in's icon. */
export function PropertyFieldLabel({
  icon: Icon,
  label,
}: {
  icon?: LucideIcon | undefined
  label: string
}): React.ReactElement {
  return (
    <span
      data-slot="property-label"
      className={cn('flex items-center gap-1 text-xs text-muted-foreground', PROPERTY_LABEL_WIDTH)}
    >
      {Icon && <Icon className="h-3 w-3 shrink-0" />}
      <TruncatedText>{label}</TruncatedText>
    </span>
  )
}
