/**
 * SpaceAccentBadge — collapsed-sidebar identity affordance.
 *
 * Renders a 32px (44px on touch) circular button with the first letter
 * of the active space's name centred on top of its `accent_color`.
 * Clicking the badge cycles to the next space alphabetically (matching
 * The cycle-shortcut concept). When the sidebar is collapsed
 * to its icon-only rail, this is the only visual cue the user has of
 * which space is active — without it, the rail is identical across
 * every space.
 *
 * Accessibility:
 *  - `aria-label` carries the space name + click affordance.
 *  - The tooltip shows the name, as the other icons of the rail show theirs.
 *  - 44px touch target on `coarse:` per AGENTS.md.
 *  - `focus-ring-visible` matches the Button / Input focus pattern.
 *
 * The background is the per-space `--accent-…` CSS variable (e.g.
 * `var(--accent-emerald)`) darkened under the white letter, with a fallback
 * to `var(--accent-current)` so an unset / unknown token still renders.
 */

import { useTranslation } from 'react-i18next'

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { SpaceRow } from '@/lib/bindings'
import { accentInitialFill } from '@/lib/space-accent'
import { cn } from '@/lib/utils'
import { useSpaceStore } from '@/stores/space'

interface SpaceAccentBadgeProps {
  /** The space whose initial + accent the badge renders. */
  space: SpaceRow
  /**
   * Optional click override. Defaults to "cycle to next space
   * alphabetically" — the parent rarely needs to override this, but
   * tests pass an explicit handler to assert behaviour.
   */
  onClick?: () => void
  /** Extra class names — composed via `cn()`. */
  className?: string
}

/**
 * Cycle to the next space alphabetically (wrapping around). Pulled
 * out so tests + the default `onClick` can share a single source of
 * truth — the parent SidebarHeader binds it on render and unit tests
 * stub it out via the `onClick` prop. Does nothing when there is one
 * (or zero) space, matching the spec ("click cycles to the next
 * space" — N=1 has no "next").
 */
function cycleToNextSpace(currentId: string | null): void {
  const { availableSpaces, setCurrentSpace } = useSpaceStore.getState()
  if (availableSpaces.length <= 1) return
  const currentIdx = availableSpaces.findIndex((s) => s.id === currentId)
  // `findIndex` returns -1 when `currentId` is null / unknown — wrap
  // to index 0 in that case so the user still gets a deterministic
  // outcome (jumps to the alphabetical first space).
  const nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % availableSpaces.length
  const nextSpace = availableSpaces[nextIdx]
  if (nextSpace == null) return
  if (nextSpace.id === currentId) return
  setCurrentSpace(nextSpace.id)
}

export function SpaceAccentBadge({
  space,
  onClick,
  className,
}: SpaceAccentBadgeProps): React.JSX.Element {
  const { t } = useTranslation()
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)

  // First letter of the space name, uppercased. Empty / whitespace
  // names get a `?` placeholder so the badge always shows something
  // — defensive against a sync peer with a bare-empty name.
  const firstChar = space.name.trim().charAt(0).toUpperCase() || '?'

  const handleClick = () => {
    if (onClick) {
      onClick()
      return
    }
    cycleToNextSpace(currentSpaceId)
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={handleClick}
          aria-label={t('space.accentBadge', { name: space.name })}
          data-testid="space-accent-badge"
          data-space-id={space.id}
          style={{ backgroundColor: accentInitialFill(space.accent_color) }}
          className={cn(
            'flex h-8 w-8 shrink-0 items-center justify-center rounded-full',
            'text-sm font-semibold text-white shadow-(--shadow-resting)',
            // Touch target — bumps the hit area to 44px on coarse pointers
            // without changing the 32px visual footprint, matching
            // AGENTS.md "Mandatory patterns" for touch-target sizing.
            'coarse:h-(--touch-target) coarse:w-(--touch-target)',
            // Focus ring matches the Button / Input pattern in the design
            // system — see AGENTS.md "Mandatory patterns".
            'outline-none focus-ring-visible',
            // Subtle hover affordance — the colour stays the same; only
            // the ring widens so the click target remains visually
            // anchored to the accent colour.
            'transition-shadow duration-fast hover:ring-2 hover:ring-ring/30',
            className,
          )}
        >
          <span aria-hidden="true">{firstChar}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">{space.name}</TooltipContent>
    </Tooltip>
  )
}
