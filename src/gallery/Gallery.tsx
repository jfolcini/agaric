/**
 * The component gallery: one board per kind of component, with each state it
 * has, for the UI review tour (`e2e/ui-review/gallery.ts`) to shoot. It opens
 * at `/?boards=buttons,fields#gallery` in the mock build only (`main.tsx`). A
 * board shows only what the app uses.
 *
 * A state the pointer or the keyboard gives is not faked with a class: the
 * element says `data-force="hover"` (or `active`, `focus-visible`), and the tour
 * has the browser force that pseudo-class on it. A component that takes no such
 * attribute gets a wrapper that says `data-force-button`, for the button in it.
 */

import type { ComponentType, ReactElement } from 'react'

import { TooltipProvider } from '@/components/ui/tooltip'
import { BOARD_NAMES } from '@/gallery/board-names'
import { Alerts } from '@/gallery/boards/Alerts'
import { Badges } from '@/gallery/boards/Badges'
import { Buttons } from '@/gallery/boards/Buttons'
import { Callouts } from '@/gallery/boards/Callouts'
import { Choices } from '@/gallery/boards/Choices'
import { Fields } from '@/gallery/boards/Fields'
import { Headings } from '@/gallery/boards/Headings'
import { ListRows } from '@/gallery/boards/ListRows'
import { Menu } from '@/gallery/boards/Menu'
import { Overlays } from '@/gallery/boards/Overlays'
import { Surfaces } from '@/gallery/boards/Surfaces'
import { Tasks } from '@/gallery/boards/Tasks'
import { ViewStates } from '@/gallery/boards/ViewStates'
import { useTheme } from '@/hooks/useTheme'

const BOARDS: Record<(typeof BOARD_NAMES)[number], ComponentType> = {
  buttons: Buttons,
  fields: Fields,
  choices: Choices,
  surfaces: Surfaces,
  badges: Badges,
  tasks: Tasks,
  menu: Menu,
  'list-rows': ListRows,
  alerts: Alerts,
  'view-states': ViewStates,
  headings: Headings,
  overlays: Overlays,
  callouts: Callouts,
}

export function Gallery(): ReactElement {
  useTheme()
  const asked = new URLSearchParams(window.location.search).get('boards')?.split(',')
  return (
    <TooltipProvider>
      <main
        data-testid="gallery"
        className="flex h-dvh flex-col items-start overflow-y-auto p-6"
        // Wider than a shot's margin, or a board shows its neighbours.
        style={{ gap: '4rem' }}
      >
        {BOARD_NAMES.filter((name) => asked?.includes(name) ?? true).map((name) => {
          const Board = BOARDS[name]
          return (
            <section
              key={name}
              aria-label={name}
              className="flex max-w-full shrink-0 flex-col gap-4"
            >
              <Board />
            </section>
          )
        })}
      </main>
    </TooltipProvider>
  )
}
