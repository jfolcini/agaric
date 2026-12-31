/**
 * Tabs — Radix Tabs for a control that swaps one panel for another.
 *
 * Variants, set once on `Tabs`:
 *  - `underline` (default): muted labels on a hairline. The selected tab is
 *    `text-foreground font-medium` over a 2 px `tab-indicator` bar that covers
 *    the hairline beneath it. The bar is the tab's only border, so its corners
 *    stay square. The mouse's fill and the keyboard's ring are those of a
 *    sidebar row, on a rounded layer behind the label (`::before`): a tab not
 *    selected fills with half the `accent` when hovered, and a held tab with all of it.
 *  - `vertical`: the Settings rail. It stands on the page, so its fill is the
 *    page's: the selected tab is the `accent` pill in `font-medium`, a
 *    hovered one half that fill at the regular weight; arrow keys are Up/Down.
 *
 * Radix gives each tablist one tab stop, arrow keys, Home and End; the tab
 * stop is the selected tab. Every switcher here is controlled and mounts only
 * the selected panel, so a tab that is not selected carries no
 * `aria-controls`: it would name a panel that is not in the document.
 *
 * The look follows `aria-selected`: a tooltip on a tab overwrites Radix's `data-state`.
 */

import { cva } from 'class-variance-authority'
import { Tabs as TabsPrimitive } from 'radix-ui'
import type * as React from 'react'
import { createContext, useContext, useMemo } from 'react'

import { cn } from '@/lib/utils'

type TabsVariant = 'underline' | 'vertical'

const tabsListVariants = cva('flex', {
  variants: {
    variant: {
      underline: 'items-end gap-4 border-b border-border',
      vertical: 'flex-col gap-0.5',
    },
  },
  defaultVariants: { variant: 'underline' },
})

const tabsTriggerVariants = cva(
  'inline-flex items-center gap-1.5 text-sm whitespace-nowrap text-muted-foreground transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0 coarse:min-h-(--touch-target)',
  {
    variants: {
      variant: {
        // `-mb-px` lays the bar over the list's hairline. Forced colours paint a
        // transparent bar too, over the hairline, so there it gives way to a margin.
        underline: [
          '-mb-px justify-center border-b-2 border-transparent px-1 py-2 hover:text-foreground focus-visible:text-foreground aria-selected:border-tab-indicator aria-selected:font-medium aria-selected:text-foreground forced-colors:not-aria-selected:mb-px forced-colors:not-aria-selected:border-b-0',
          // Out of flow, so wider than the tab moves no label and no gap. It takes no pointer,
          // or the tab's target would grow with it; its inset keeps the ring off the bar.
          'relative isolate before:pointer-events-none before:absolute before:-inset-x-1.5 before:inset-y-1.5 before:-z-10 before:rounded-md before:transition-colors',
          // A mouse press selects the tab at once, so the pressed fill cannot ask for one not selected.
          'not-aria-selected:hover:before:bg-accent/50 active:before:bg-accent',
          // `focus-ring-visible`, on the layer.
          'focus-visible:outline-none focus-visible:before:outline-3 focus-visible:before:outline-offset-2 focus-visible:before:outline-ring bare-touch:focus-visible:before:outline-none in-data-pointer:focus-visible:before:outline-none',
          // Forced colours box the chosen tab and turn that box into its ring (`preferences.css`).
          'forced-colors:aria-selected:before:outline-none',
        ],
        vertical:
          'w-full justify-start rounded-md px-3 py-1.5 text-left whitespace-normal focus-ring-visible in-data-pointer:focus-visible:outline-none not-aria-selected:hover:bg-accent/50 not-aria-selected:hover:text-accent-foreground aria-selected:bg-accent aria-selected:font-medium aria-selected:text-accent-foreground',
      },
    },
    defaultVariants: { variant: 'underline' },
  },
)

const TabsContext = createContext<{ variant: TabsVariant; value: string }>({
  variant: 'underline',
  value: '',
})

type TabsProps = Omit<
  React.ComponentProps<typeof TabsPrimitive.Root>,
  'value' | 'defaultValue' | 'orientation'
> & {
  value: string
  variant?: TabsVariant
}

function Tabs({ variant = 'underline', value, ...props }: TabsProps) {
  const context = useMemo(() => ({ variant, value }), [variant, value])
  return (
    <TabsContext.Provider value={context}>
      <TabsPrimitive.Root
        data-slot="tabs"
        value={value}
        orientation={variant === 'vertical' ? 'vertical' : 'horizontal'}
        {...props}
      />
    </TabsContext.Provider>
  )
}

function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  const { variant } = useContext(TabsContext)
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    />
  )
}

function TabsTrigger({
  className,
  value,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  const tabs = useContext(TabsContext)
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      value={value}
      className={cn(tabsTriggerVariants({ variant: tabs.variant }), className)}
      // Radix keeps the tab stop on the last-focused tab, which goes stale when
      // the value changes from outside it (a shortcut, a day clicked in Week view).
      tabIndex={value === tabs.value ? 0 : -1}
      {...props}
      {...(value === tabs.value ? {} : { 'aria-controls': undefined })}
    />
  )
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn('focus-ring-visible', className)}
      {...props}
    />
  )
}

export { Tabs, TabsContent, TabsList, TabsTrigger }
