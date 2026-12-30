/**
 * ToggleRow — a {@link SettingRow} whose control is a `Switch`.
 *
 * The `id` is the Switch's id, so the row's `Label htmlFor` names it and its
 * description describes it. The label is also the Switch's `aria-label`.
 */

import type React from 'react'

import { SettingRow, settingDescriptionId } from '@/components/ui/setting-row'
import { Switch } from '@/components/ui/switch'
import { useIsTouch } from '@/hooks/useIsTouch'

export interface ToggleRowProps {
  /** Stable id linking the Label (`htmlFor`) to the Switch (`id`). */
  id: string
  /** Label text for the row; also used as the Switch's accessible name. */
  label: string
  /** Muted helper paragraph rendered below the label. */
  description?: string
  /** What more there is to know, behind an ⓘ beside the label. */
  info?: string | undefined
  /** Current toggle state. */
  checked: boolean
  /** Called with the next state when the user toggles the Switch. */
  onCheckedChange: (checked: boolean) => void
  /** Disables the Switch (e.g. while a toggle round-trip is pending). */
  disabled?: boolean
  ref?: React.Ref<HTMLButtonElement>
  /** Optional test id forwarded onto the Switch. */
  'data-testid'?: string
}

export function ToggleRow({
  ref,
  id,
  label,
  description,
  info,
  checked,
  onCheckedChange,
  disabled,
  'data-testid': dataTestid,
}: ToggleRowProps): React.ReactElement {
  const isTouch = useIsTouch()
  return (
    // A switch is small enough to stay beside its label at any width.
    <SettingRow
      label={label}
      // A finger flips the switch from anywhere on the row's text; a mouse can select it.
      description={
        isTouch && description ? (
          <label htmlFor={id} className="block">
            {description}
          </label>
        ) : (
          description
        )
      }
      info={info}
      controlId={id}
      className="flex-row items-center gap-4 sm:flex-nowrap"
    >
      {/* Block-level, so no line box hangs a descender under it off centre. */}
      <Switch
        ref={ref}
        id={id}
        className="flex"
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        aria-label={label}
        aria-describedby={description ? settingDescriptionId(id) : undefined}
        data-testid={dataTestid}
      />
    </SettingRow>
  )
}
