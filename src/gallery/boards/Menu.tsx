import { Copy, Pencil, Trash2 } from 'lucide-react'
import type { ReactElement } from 'react'

import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command'
import { Kbd } from '@/components/ui/kbd'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { MenuRowChevron } from '@/components/ui/menu-row'
import { Popover, PopoverAnchor } from '@/components/ui/popover'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { SectionGroupHeader } from '@/components/ui/section-group-header'
import { Separator } from '@/components/ui/separator'

/** A menu and the command list: the same rows, in each state. */
export function Menu(): ReactElement {
  return (
    <div className="flex flex-wrap items-start gap-6">
      <Popover open>
        <div className="w-64" style={{ height: '24rem' }}>
          <PopoverAnchor />
        </div>
        <MenuPopoverContent align="start" onOpenAutoFocus={(e) => e.preventDefault()}>
          <SectionGroupHeader>Edit</SectionGroupHeader>
          <PopoverMenuItem>
            <Pencil /> Rename
            <Kbd keys="F2" className="ml-auto" />
          </PopoverMenuItem>
          <PopoverMenuItem data-force="hover">
            <Copy /> Highlighted
          </PopoverMenuItem>
          <PopoverMenuItem data-force="focus focus-visible">
            <Copy /> Focused
          </PopoverMenuItem>
          <PopoverMenuItem active>
            <Copy /> Current
          </PopoverMenuItem>
          <PopoverMenuItem>
            <Copy /> Turn into <MenuRowChevron expanded={false} />
          </PopoverMenuItem>
          <PopoverMenuItem checked>
            <Copy /> Checked
          </PopoverMenuItem>
          <PopoverMenuItem disabled>
            <Copy /> Not now
          </PopoverMenuItem>
          <Separator className="my-1" />
          <PopoverMenuItem tone="destructive">
            <Trash2 /> Delete
          </PopoverMenuItem>
        </MenuPopoverContent>
      </Popover>
      <Command value="settings" className="h-auto w-72 border shadow-(--shadow-floating)">
        <CommandInput placeholder="Type a command" />
        <CommandList>
          <CommandGroup heading="Go to">
            <CommandItem value="journal">Journal</CommandItem>
            <CommandItem value="settings">Settings (highlighted)</CommandItem>
          </CommandGroup>
          <CommandSeparator />
          <CommandGroup heading="Page">
            <CommandItem value="new">New page</CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </div>
  )
}
