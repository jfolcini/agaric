/**
 * LoadingSkeleton -- reusable skeleton loading placeholder.
 *
 * Renders N skeleton rows inside a `space-y-2` wrapper. The `list-row` variant
 * draws the list it stands in for instead: one card (`listCardVariants`) of
 * rows split by the list's dividers, each holding a text bar.
 *
 * Per docs/UX.md, loading containers should expose `role="status"` and
 * `aria-busy="true"` so assistive tech announces the loading state.
 * When the `loading` prop is set, the primitive wraps its output in an
 * a11y-compliant `<div role="status" aria-busy="true" aria-label="…">`
 * so call sites no longer have to repeat that scaffolding by hand.
 */

import { useTranslation } from 'react-i18next'

import { listCardVariants, listRowVariants } from '@/components/ui/list-item'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

/**
 * Variant maps to a sensible default height per use-case so
 * call sites don't need to remember which `h-*` matches a list-row vs a
 * heading vs a button. Explicit `height` still wins as an escape hatch.
 */
export type LoadingSkeletonVariant = 'text' | 'heading' | 'button' | 'list-row'

const VARIANT_HEIGHT: Record<LoadingSkeletonVariant, string> = {
  text: 'h-4',
  heading: 'h-6',
  button: 'h-9',
  'list-row': 'h-4',
}

interface LoadingSkeletonProps extends React.ComponentProps<'div'> {
  /** Number of skeleton rows to render. */
  count?: number
  /** Visual variant — picks a sensible default height. Defaults to `'text'`. */
  variant?: LoadingSkeletonVariant
  /** Tailwind height class for each skeleton row (e.g. "h-4", "h-8"). Overrides `variant`. */
  height?: string
  /**
   * When `true`, wrap the rendered rows in an a11y-compliant container
   * (`<div role="status" aria-busy="true" aria-label={ariaLabel}>`) so
   * screen readers announce the loading state. Defaults to `true` — set
   * it to `false` only when the caller is already providing its own
   * busy wrapper and just needs the bare skeleton rows.
   *
   * Note: callers that wrap `<LoadingSkeleton>` in their own
   * `<div aria-busy="true">` continue to work because the new wrapper
   * is purely additive (nested `aria-busy` regions are valid).
   */
  loading?: boolean
  /**
   * Label announced by assistive tech when `loading` is `true`. Defaults
   * to `"Loading"`. Pass a more specific label (e.g. `"Loading pages"`)
   * when the caller knows the domain.
   */
  ariaLabel?: string
}

export function LoadingSkeleton({
  count = 3,
  variant = 'text',
  height,
  className,
  loading = true,
  ariaLabel,
  ...rest
}: LoadingSkeletonProps) {
  const { t } = useTranslation()
  const heightClass = height ?? VARIANT_HEIGHT[variant]
  const wrapperA11y = loading
    ? { 'aria-busy': true as const, role: 'status', 'aria-label': ariaLabel ?? t('common.loading') }
    : {}
  const rows = Array.from({ length: count })
  if (variant === 'list-row') {
    return (
      <div
        className={cn('appear-late', listCardVariants({ className }))}
        {...wrapperA11y}
        {...rest}
      >
        {rows.map((_, i) => (
          // oxlint-disable-next-line react/no-array-index-key -- static placeholder rows with no underlying data; index is the only available key
          <div key={i} className={listRowVariants({ interactive: false })}>
            <Skeleton className={cn(heightClass, 'w-1/2 rounded-sm')} />
          </div>
        ))}
      </div>
    )
  }
  return (
    <div className={cn('space-y-2', className)} {...wrapperA11y} {...rest}>
      {rows.map((_, i) => (
        // oxlint-disable-next-line react/no-array-index-key -- static placeholder grid of `count` identical, non-reorderable skeletons with no underlying data; index is the only available key
        <Skeleton key={i} className={cn(heightClass, 'w-full rounded-lg')} />
      ))}
    </div>
  )
}
