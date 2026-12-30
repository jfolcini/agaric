import { Info } from 'lucide-react'
import type { ReactElement } from 'react'

import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Kbd } from '@/components/ui/kbd'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/** What floats and dims nothing; a dialog's scrim covers a board, so the tour shoots it in the app. */
export function Overlays(): ReactElement {
  return (
    <div className="flex flex-wrap items-start gap-6">
      <Calendar mode="single" selected={new Date(2026, 10, 27)} showWeekNumber />
      <div className="h-20 w-40">
        <Tooltip open>
          <TooltipTrigger asChild>
            <Button variant="outline">
              <Info /> Tooltip
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            Search <Kbd keys="Ctrl+K" />
          </TooltipContent>
        </Tooltip>
      </div>
      <div className="w-72" style={{ height: '8rem' }}>
        <Popover open>
          <PopoverAnchor asChild>
            <Button variant="outline">Popover</Button>
          </PopoverAnchor>
          <PopoverContent
            align="start"
            aria-label="Popover"
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            <p className="text-sm">An explanation long enough to wrap onto a second line here.</p>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  )
}
