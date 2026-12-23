/**
 * SettingRow — the one settings row: label and description on the left, the
 * row's control on the right from `sm` up, stacked on phones; `stacked` puts a
 * control as wide as the row (a grid of cards) below the label everywhere.
 *
 * With `controlId` the label is a `<Label htmlFor>` naming the control and the
 * description gets `settingDescriptionId(controlId)`; the caller puts
 * `aria-describedby={settingDescriptionId(controlId)}` on the control, because
 * only it knows which element inside `children` is the control.
 *
 * The description is one sentence; what more there is to know is `info`, behind an ⓘ.
 */

import type * as React from 'react'
import { useTranslation } from 'react-i18next'

import { InfoPopover } from '@/components/ui/info-popover'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

interface SettingRowBaseProps {
  description?: React.ReactNode
  /** Id of the row's control; wires the label to it and ids the description. */
  controlId?: string
  /** The control(s), right side. */
  children: React.ReactNode
  stacked?: boolean
  className?: string
}

export type SettingRowProps = SettingRowBaseProps &
  (
    | { label: React.ReactNode; info?: undefined }
    // The ⓘ is named after the label.
    | { label: string; info: string | undefined }
  )

export function settingDescriptionId(controlId: string): string {
  return `${controlId}-description`
}

export function SettingRow({
  label,
  description,
  info,
  controlId,
  children,
  stacked = false,
  className,
}: SettingRowProps): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div
      data-slot="setting-row"
      className={cn(
        // From `sm` the control sits beside the label and wraps below it when the
        // row is too narrow for both: `sm` is a viewport width, but a row's room
        // is its card's, which the sidebar and the Settings rail shrink.
        'flex flex-col gap-2',
        !stacked &&
          'sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-4 sm:gap-y-2',
        // The row a search landed on (`useLandOnSetting`); the spread keeps its text in place.
        'focus-ring-visible rounded-sm transition-[background-color,box-shadow] duration-500 data-landed:bg-accent data-landed:shadow-[0_0_0_0.5rem_var(--accent)]',
        className,
      )}
    >
      <div className={cn('min-w-0 flex-1 space-y-1', !stacked && 'sm:basis-48')}>
        <div className="flex items-center gap-1.5">
          {controlId ? (
            <Label htmlFor={controlId} muted={false} className="block">
              {label}
            </Label>
          ) : (
            <p className="text-sm font-medium">{label}</p>
          )}
          {info !== undefined && (
            <InfoPopover
              variant="icon"
              ariaLabel={t('settings.moreAbout', { setting: label })}
              content={info}
            />
          )}
        </div>
        {description ? (
          <p
            id={controlId ? settingDescriptionId(controlId) : undefined}
            className="text-xs text-muted-foreground"
          >
            {description}
          </p>
        ) : null}
      </div>
      <div className={stacked ? '@container' : 'max-w-full shrink-0'}>{children}</div>
    </div>
  )
}
