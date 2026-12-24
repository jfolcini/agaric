/**
 * FilterPill — a chip that can be taken away: its text, then a × with a 24 px
 * target. Delete and Backspace on the × remove it too.
 *
 * With `onClick` the text is a button (it edits what the chip says), and every
 * prop that is not the pill's own goes to that button, so
 * `<PopoverTrigger asChild>` can wrap the pill. `onMouseDown` goes to the × as
 * well: a pill beside an open editor keeps the caret there with it.
 */

import { X } from 'lucide-react'
import type React from 'react'
import { useEffectEvent, useLayoutEffect, useRef } from 'react'

import { Badge, type BadgeProps } from '@/components/ui/badge'
import { TruncatedText } from '@/components/ui/truncated-text'
import { cn } from '@/lib/utils'

// No `title`: a native title never shows on a tap. An explanation goes in an ⓘ beside
// the pill; a long label is already a `TruncatedText`.
interface FilterPillOwnProps {
  /** The label to display in the pill. */
  label: string
  /**
   * Called when the remove button is clicked or Delete/Backspace is pressed. A
   * removal that can be refused resolves to `false` when it was: the pill stays.
   */
  onRemove: () => void | Promise<boolean>
  /** Accessible label for the remove button (e.g., "Remove filter status = TODO"). */
  removeAriaLabel: string
  /**
   * The pill was removed with the focus on its ×, which goes to the next pill's;
   * this one has no next pill to take it.
   */
  onFocusLost?: (pill: HTMLElement) => void
  tone?: BadgeProps['tone']
  style?: React.CSSProperties | undefined
  /** Optional className for the Badge wrapper. */
  className?: string
  /** Optional aria-label for the Badge group wrapper. Defaults to `label`. */
  groupAriaLabel?: string
}

export type FilterPillProps = FilterPillOwnProps &
  Omit<React.ComponentProps<'button'>, keyof FilterPillOwnProps | 'children' | 'title'>

/** The × of the first pill after `pill` in its row. */
function nextRemoveButton(pill: HTMLElement): HTMLElement | null | undefined {
  let next = pill.nextElementSibling
  while (next && !next.matches('[data-slot="filter-pill"]')) next = next.nextElementSibling
  return next?.querySelector<HTMLElement>(':scope > button:last-child')
}

export function FilterPill({
  label,
  onRemove,
  onFocusLost,
  removeAriaLabel,
  tone = 'secondary',
  style,
  className,
  groupAriaLabel,
  ...rest
}: FilterPillProps): React.ReactElement {
  const removeRef = useRef<HTMLButtonElement>(null)
  // Set by the × itself: a pill that leaves with its whole view hands on no focus.
  const removed = useRef(false)
  const remove = async () => {
    removed.current = true
    if ((await onRemove()) === false) removed.current = false
  }
  const passFocusOn = useEffectEvent((button: HTMLButtonElement) => {
    const pill = button.parentElement
    if (!pill || !removed.current || document.activeElement !== button) return
    const next = nextRemoveButton(pill)
    if (next) next.focus()
    else onFocusLost?.(pill)
  })
  // A layout cleanup runs before the node is removed.
  useLayoutEffect(() => {
    const button = removeRef.current
    return () => {
      if (button) passFocusOn(button)
    }
  }, [])
  // A long tag/path/property value must not stretch the pill to an
  // unbounded width (which wraps the chip to its own line and can push
  // Add-filter / Clear-all off-screen on narrow viewports). Cap the pill and
  // truncate the label.
  return (
    <Badge
      data-slot="filter-pill"
      tone={tone}
      style={style}
      {...(rest.onClick ? {} : (rest as React.ComponentProps<'span'>))}
      className={cn(
        'filter-pill min-w-0 max-w-[min(16rem,100%)] shrink-0 gap-1 text-xs',
        // A filter is a control and takes a control's corner. A tag or an alias
        // keeps the corner its chip has everywhere else.
        tone === 'secondary' && 'rounded-md',
        className,
      )}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- role is forwarded to a <Badge> wrapper grouping a label + remove button; <fieldset>/<optgroup> etc. would break the inline pill layout and carry form/list semantics
      role="group"
      aria-label={groupAriaLabel ?? label}
    >
      {rest.onClick ? (
        <button
          type="button"
          className="-my-0.5 -ms-2 flex min-w-0 cursor-pointer rounded-sm py-0.5 ps-2 hover:bg-accent focus-ring-visible touch-hit-area"
          {...rest}
        >
          <TruncatedText>{label}</TruncatedText>
        </button>
      ) : (
        <TruncatedText>{label}</TruncatedText>
      )}
      <button
        ref={removeRef}
        type="button"
        // The margins cancel all but the glyph of its 24 px box, so it sits as far
        // from the pill's edge as the label does and adds no height; the 44 px
        // target is invisible.
        className="-my-1.5 -ms-1 -me-1.5 inline-flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-muted-foreground/20 active:bg-muted-foreground/20 active:scale-95 focus-ring-visible touch-hit-area"
        onMouseDown={rest.onMouseDown}
        onClick={() => void remove()}
        onKeyDown={(e: React.KeyboardEvent) => {
          if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault()
            void remove()
          }
        }}
        aria-label={removeAriaLabel}
      >
        <X className="h-3 w-3 coarse:size-3.5" />
      </button>
    </Badge>
  )
}
