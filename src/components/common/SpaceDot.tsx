import type { ComponentProps } from 'react'

import type { SpaceRow } from '@/lib/bindings'
import { accentVar } from '@/lib/space-accent'
import { DEFAULT_ACCENT_TOKEN } from '@/stores/space'

/** A space's colour before its name, as `SpaceTopStripe` paints it once the space is current. */
export function SpaceDot({
  space,
  ...props
}: { space: Pick<SpaceRow, 'accent_color'> } & ComponentProps<'span'>) {
  return (
    <span
      aria-hidden="true"
      className="h-2 w-2 shrink-0 rounded-full"
      // An unset accent is the default, not `--accent-current`: that is the
      // active space's colour, wrong on any other space's row.
      style={{ backgroundColor: accentVar(space.accent_color || DEFAULT_ACCENT_TOKEN) }}
      {...props}
    />
  )
}
