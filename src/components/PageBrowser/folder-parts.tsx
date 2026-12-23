/**
 * What a row that holds pages has, in the Pages view: a folder's row
 * (`FolderRow`) and the row of a page with pages under it (`PageRow`).
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { ChevronToggle } from '@/components/ui/chevron-toggle'
import { cn } from '@/lib/utils'

/** The style of a row the list's virtualizer places `start` px down. */
export const virtualRowStyle = (start: number): React.CSSProperties => ({
  position: 'absolute',
  top: 0,
  left: 0,
  width: '100%',
  transform: `translateY(${start}px)`,
})

/** Where a row's content starts: the row's own padding, and a step per folder it is in. */
export const rowInset = (depth: number): number => 12 + depth * 16

/**
 * The arrow that folds a row's pages away. It covers the row's height and what
 * is before it, and with `children` it is the whole row's button.
 */
export function FolderToggle({
  expanded,
  disabled,
  depth,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<'button'>, 'disabled'> & {
  expanded: boolean
  disabled: boolean
  depth: number
}): React.ReactElement {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      disabled={disabled}
      className={cn(
        '-my-2.5 -ml-3 flex shrink-0 items-center self-stretch gap-1 border-none bg-transparent py-2.5 pr-1 text-left text-sm focus-ring-visible focus-visible:-outline-offset-3',
        className,
      )}
      style={{ paddingLeft: rowInset(depth) }}
      {...props}
    >
      <ChevronToggle isExpanded={expanded} />
      {children}
    </button>
  )
}

/** How many pages a row holds, as a section heading writes its count; nothing until it is known. */
export function FolderCount({ count }: { count: number | undefined }): React.ReactElement | null {
  const { t } = useTranslation()
  if (count === undefined) return null
  return (
    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">{t('pageBrowser.countAll', { count })}</span>
    </span>
  )
}
