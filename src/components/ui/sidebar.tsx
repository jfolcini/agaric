import { cva, type VariantProps } from 'class-variance-authority'
import { PanelLeftIcon } from 'lucide-react'
import { Slot } from 'radix-ui'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { useSidebarKeyboard } from '@/components/ui/sidebar/use-sidebar-keyboard'
import {
  SIDEBAR_WIDTH_ICON_PX,
  useSidebarRailDrag,
} from '@/components/ui/sidebar/use-sidebar-rail-drag'
import {
  SIDEBAR_WIDTH_MIN,
  type SidebarState,
  useSidebarState,
} from '@/components/ui/sidebar/use-sidebar-state'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useFocusMode } from '@/hooks/useFocusMode'
import { cn } from '@/lib/utils'

const SIDEBAR_WIDTH_MOBILE = 'min(18rem, 85vw)'
const SIDEBAR_WIDTH_ICON = '3rem'

type SidebarContextProps = SidebarState

const SidebarContext = React.createContext<SidebarContextProps | null>(null)

function useSidebar() {
  const context = React.useContext(SidebarContext)
  if (!context) {
    throw new Error('useSidebar must be used within a SidebarProvider.')
  }

  return context
}

const SidebarProvider = ({
  ref,
  defaultOpen = true,
  open: openProp,
  onOpenChange: setOpenProp,
  className,
  style,
  children,
  ...props
}: React.ComponentProps<'div'> & {
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  ref?: React.Ref<HTMLDivElement>
}) => {
  const sidebar = useSidebarState({ defaultOpen, open: openProp, onOpenChange: setOpenProp })
  const {
    state,
    open,
    setOpen,
    isMobile,
    openMobile,
    setOpenMobile,
    toggleSidebar,
    sidebarWidth,
    setSidebarWidth,
    isResizing,
    setIsResizing,
  } = sidebar

  // Adds a keyboard shortcut to toggle the sidebar. Focus mode hides it: asking for it leaves.
  const focusMode = useFocusMode()
  useSidebarKeyboard(focusMode.on ? focusMode.leave : toggleSidebar)

  // Perf 17: list every captured value — including the `useState` setters
  // `setOpenMobile` / `setIsResizing` which React guarantees stable. The
  // explicit deps list documents the full closure.
  const contextValue = React.useMemo<SidebarContextProps>(
    () => ({
      state,
      open,
      setOpen,
      isMobile,
      openMobile,
      setOpenMobile,
      toggleSidebar,
      sidebarWidth,
      setSidebarWidth,
      isResizing,
      setIsResizing,
    }),
    [
      state,
      open,
      setOpen,
      isMobile,
      openMobile,
      setOpenMobile,
      toggleSidebar,
      sidebarWidth,
      setSidebarWidth,
      isResizing,
      setIsResizing,
    ],
  )

  return (
    <SidebarContext.Provider value={contextValue}>
      <div
        ref={ref}
        data-slot="sidebar-wrapper"
        data-resizing={isResizing || undefined}
        data-focus-mode={focusMode.on || undefined}
        style={
          {
            // The page keeps half of a window made smaller; the width is kept for the big one.
            '--sidebar-width': `min(${sidebarWidth}px, 50vw)`,
            '--sidebar-width-icon': SIDEBAR_WIDTH_ICON,
            ...style,
          } as React.CSSProperties
        }
        className={cn(
          'group/sidebar-wrapper flex h-svh w-full has-data-[variant=inset]:bg-sidebar',
          className,
        )}
        {...props}
      >
        {children}
      </div>
    </SidebarContext.Provider>
  )
}
SidebarProvider.displayName = 'SidebarProvider'

const Sidebar = ({
  ref,
  side = 'left',
  variant = 'sidebar',
  collapsible = 'offcanvas',
  className,
  children,
  ...props
}: React.ComponentProps<'div'> & {
  side?: 'left' | 'right'
  variant?: 'sidebar' | 'floating' | 'inset'
  collapsible?: 'offcanvas' | 'icon' | 'none'
  ref?: React.Ref<HTMLDivElement>
}) => {
  const { isMobile, state, openMobile, setOpenMobile, isResizing } = useSidebar()
  const { t } = useTranslation()

  if (collapsible === 'none') {
    return (
      <div
        ref={ref}
        data-slot="sidebar"
        className={cn(
          'flex h-full w-(--sidebar-width) flex-col bg-sidebar text-sidebar-foreground',
          className,
        )}
        {...props}
      >
        {children}
      </div>
    )
  }

  if (isMobile) {
    // Mobile is offcanvas for EVERY `collapsible` variant: no persistent
    // rail, no layout gap, nothing pinned to the edge. The whole viewport
    // width belongs to content, and navigation lives behind the header
    // hamburger (`SidebarTrigger`, rendered on mobile by App.tsx) or Ctrl+B.
    // No left-edge swipe: on Android gesture navigation that is system Back.
    //
    // No persistent 48-px icon rail beside this Sheet on mobile: the header
    // renders a hamburger, and at a 360-px viewport a rail would charge 48 px —
    // 13% of the screen — for a strictly worse copy of what the Sheet offers.
    // The `collapsible` prop selects only the DESKTOP collapsed state (icon
    // rail vs. fully off-canvas).
    return (
      <Sheet open={openMobile} onOpenChange={setOpenMobile} {...props}>
        <SheetContent
          data-sidebar="sidebar"
          data-slot="sidebar"
          data-mobile="true"
          className="w-(--sidebar-width) bg-sidebar p-0 sm:p-0 text-sidebar-foreground [&>button]:hidden"
          style={
            {
              '--sidebar-width': SIDEBAR_WIDTH_MOBILE,
            } as React.CSSProperties
          }
          side={side}
          // Auto-focusing the first control (the space switcher) pops its
          // keyboard tooltip over the logo on a phone. Focusing the drawer
          // keeps the focus trap intact.
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            if (e.currentTarget instanceof HTMLElement) e.currentTarget.focus()
          }}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>{t('sidebar.label')}</SheetTitle>
            <SheetDescription>{t('sidebar.mobileDescription')}</SheetDescription>
          </SheetHeader>
          <nav aria-label={t('sidebar.label')} className="flex h-full w-full flex-col">
            {children}
          </nav>
        </SheetContent>
      </Sheet>
    )
  }

  return (
    <div
      ref={ref}
      className="group peer hidden text-sidebar-foreground md:block"
      data-state={state}
      data-collapsible={state === 'collapsed' ? collapsible : ''}
      data-variant={variant}
      data-side={side}
      data-slot="sidebar"
    >
      {/* This is what handles the sidebar gap on desktop */}
      <div
        data-slot="sidebar-gap"
        className={cn(
          'relative w-(--sidebar-width) bg-transparent transition-[width] duration-moderate ease-out',
          isResizing && '!transition-none',
          'group-data-[collapsible=offcanvas]:w-0',
          'group-data-[side=right]:rotate-180',
          variant === 'floating' || variant === 'inset'
            ? 'group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4)))]'
            : 'group-data-[collapsible=icon]:w-(--sidebar-width-icon)',
        )}
      />
      <div
        data-slot="sidebar-container"
        className={cn(
          'fixed inset-y-0 z-10 hidden h-svh w-(--sidebar-width) transition-[left,right,width] duration-moderate ease-out md:flex',
          isResizing && '!transition-none',
          side === 'left'
            ? 'left-0 group-data-[collapsible=offcanvas]:left-[calc(var(--sidebar-width)*-1)]'
            : 'right-0 group-data-[collapsible=offcanvas]:right-[calc(var(--sidebar-width)*-1)]',
          // Adjust the padding for floating and inset variants.
          variant === 'floating' || variant === 'inset'
            ? 'p-2 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4))+2px)]'
            : 'group-data-[collapsible=icon]:w-(--sidebar-width-icon) group-data-[side=left]:border-r group-data-[side=right]:border-l',
          className,
        )}
        {...props}
      >
        <nav
          aria-label={t('sidebar.label')}
          data-sidebar="sidebar"
          data-slot="sidebar-inner"
          className="flex h-full w-full flex-col bg-sidebar group-data-[variant=floating]:rounded-lg group-data-[variant=floating]:border group-data-[variant=floating]:border-sidebar-border group-data-[variant=floating]:shadow-(--shadow-resting)"
        >
          {children}
        </nav>
      </div>
    </div>
  )
}
Sidebar.displayName = 'Sidebar'

const SidebarTrigger = ({
  ref,
  className,
  onClick,
  children,
  ...props
}: React.ComponentProps<typeof Button>) => {
  const { toggleSidebar } = useSidebar()
  const { t } = useTranslation()

  return (
    <Button
      ref={ref}
      data-sidebar="trigger"
      data-slot="sidebar-trigger"
      variant="ghost"
      size="icon"
      className={cn('size-7 coarse:size-(--touch-target)', className)}
      onClick={(event) => {
        onClick?.(event)
        toggleSidebar()
      }}
      {...props}
    >
      <PanelLeftIcon />
      <span className="sr-only">{t('sidebar.toggleSidebar')}</span>
      {children}
    </Button>
  )
}
SidebarTrigger.displayName = 'SidebarTrigger'

/** How far an arrow key moves the sidebar's edge, in px. */
const RAIL_KEY_STEP = 16

const SidebarRail = ({ ref, className, ...props }: React.ComponentProps<'div'>) => {
  const { t } = useTranslation()
  const { isMobile, toggleSidebar, setSidebarWidth, sidebarWidth, setIsResizing, setOpen, open } =
    useSidebar()
  const { onPointerDown } = useSidebarRailDrag({
    open,
    sidebarWidth,
    setSidebarWidth,
    setOpen,
    setIsResizing,
    toggleSidebar,
  })

  // A width kept for a larger window shows as half of this one.
  const widest = Math.floor(window.innerWidth * 0.5)
  const shown = Math.min(Math.round(sidebarWidth), widest)

  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = { ArrowLeft: -RAIL_KEY_STEP, ArrowRight: RAIL_KEY_STEP }[e.key]
    if (e.key === 'Enter') toggleSidebar()
    else if (step === undefined) return
    else if (!open) setOpen(step > 0)
    else if (step < 0 && shown <= SIDEBAR_WIDTH_MIN) setOpen(false)
    else if (step < 0 || shown < widest) setSidebarWidth(shown + step)
    e.preventDefault()
  }

  // The narrow window's drawer has one width.
  if (isMobile) return null

  return (
    <div
      ref={ref}
      data-sidebar="rail"
      data-slot="sidebar-rail"
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a focusable separator is the ARIA window splitter; <hr> takes no focus and no value
      role="separator"
      aria-orientation="vertical"
      aria-label={t('sidebar.resize')}
      aria-valuenow={open ? shown : SIDEBAR_WIDTH_ICON_PX}
      aria-valuemin={SIDEBAR_WIDTH_ICON_PX}
      aria-valuemax={widest}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the window splitter is the one separator ARIA makes focusable, to resize from the keyboard
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      className={cn(
        // The rail is a drag-to-resize handle and is only meaningful on
        // fine-pointer (mouse) input. On touch, the sidebar is a Sheet
        // overlay and the rail's resize state isn't read by the mobile
        // layout. Hide on pointer-coarse devices (docs/ux/touch.md).
        // Outside the sidebar, whose scrollbar lies along the same edge.
        'absolute inset-y-0 z-20 hidden w-2 transition-all ease-out group-data-[side=left]:left-full group-data-[side=right]:right-full after:absolute after:inset-y-0 after:w-[2px] focus-ring-visible hover:after:bg-sidebar-border group-data-[side=right]:after:right-0 sm:flex coarse:hidden',
        'in-data-[side=left]:cursor-col-resize in-data-[side=right]:cursor-col-resize',
        '[[data-side=left][data-state=collapsed]_&]:cursor-e-resize [[data-side=right][data-state=collapsed]_&]:cursor-w-resize',
        'group-data-[collapsible=offcanvas]:translate-x-0 group-data-[collapsible=offcanvas]:after:left-full hover:group-data-[collapsible=offcanvas]:bg-sidebar',
        '[[data-side=left][data-collapsible=offcanvas]_&]:-right-2',
        '[[data-side=right][data-collapsible=offcanvas]_&]:-left-2',
        className,
      )}
      {...props}
    />
  )
}
SidebarRail.displayName = 'SidebarRail'

const SidebarInset = ({ ref, className, ...props }: React.ComponentProps<'main'>) => (
  <main
    ref={ref}
    data-slot="sidebar-inset"
    className={cn(
      // Belt-and-braces: `overflow-x-hidden` stops any lateral
      // overflow from a SidebarInset descendant (e.g., a long tab row)
      // from bleeding to the document and pushing the app shell off the
      // viewport. Vertical overflow is unaffected.
      'relative flex min-w-0 w-full flex-1 flex-col overflow-x-hidden bg-background',
      // How far the pinned sidebar reaches in from the left; unset under a Sheet, which pins nothing.
      'md:peer-data-[state=expanded]:[--sidebar-cover:var(--sidebar-width)] md:peer-data-[state=collapsed]:[--sidebar-cover:var(--sidebar-width-icon)]',
      'md:peer-data-[variant=inset]:m-2 md:peer-data-[variant=inset]:ml-0 md:peer-data-[variant=inset]:rounded-xl md:peer-data-[variant=inset]:shadow-(--shadow-resting) md:peer-data-[variant=inset]:peer-data-[state=collapsed]:ml-2',
      className,
    )}
    {...props}
  />
)

SidebarInset.displayName = 'SidebarInset'

const SidebarHeader = ({ ref, className, ...props }: React.ComponentProps<'div'>) => (
  <div
    ref={ref}
    data-slot="sidebar-header"
    data-sidebar="header"
    className={cn('flex flex-col gap-2 p-2', className)}
    {...props}
  />
)

SidebarHeader.displayName = 'SidebarHeader'

const SidebarFooter = ({ ref, className, ...props }: React.ComponentProps<'div'>) => (
  <div
    ref={ref}
    data-slot="sidebar-footer"
    data-sidebar="footer"
    className={cn('flex flex-col gap-2 px-4 py-2 group-data-[collapsible=icon]:px-2', className)}
    {...props}
  />
)

SidebarFooter.displayName = 'SidebarFooter'

// Agaric override: use ScrollArea per AGENTS.md mandate.
// The original shadcn primitive uses bare `overflow-auto`; AGENTS.md §
// "Mandatory patterns" requires `ScrollArea` for every scrollable container.
// Keep this comment in place so future shadcn pulls don't silently revert.
//
// We omit `dir` from the forwarded div props because Radix's ScrollArea.Root
// requires `Direction` ('ltr' | 'rtl'), not the loose `string | undefined`
// from HTMLAttributes. Callers that actually need dir can set it on children.
const SidebarContent = ({
  ref,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<'div'>, 'dir'>) => (
  <ScrollArea
    ref={ref}
    data-slot="sidebar-content"
    data-sidebar="content"
    className={cn(
      'flex min-h-0 flex-1 flex-col group-data-[collapsible=icon]:overflow-hidden',
      className,
    )}
    // Radix wraps the content in a `display: table` div that grows to the
    // widest label, so a narrowed sidebar scrolled sideways instead of
    // truncating. Forcing it to a full-height flex column pins the nav to the
    // sidebar width and lets a group take `mt-auto` to sit at the bottom.
    viewportClassName="goes-on-below [&>div]:!flex [&>div]:min-h-full [&>div]:flex-col [&>div]:gap-2"
    {...props}
  >
    {children}
  </ScrollArea>
)

SidebarContent.displayName = 'SidebarContent'

const SidebarGroup = ({ ref, className, ...props }: React.ComponentProps<'div'>) => (
  <div
    ref={ref}
    data-slot="sidebar-group"
    data-sidebar="group"
    className={cn(
      'relative flex w-full min-w-0 flex-col px-4 py-2 group-data-[collapsible=icon]:px-2',
      className,
    )}
    {...props}
  />
)

SidebarGroup.displayName = 'SidebarGroup'

const SidebarGroupLabel = ({
  ref,
  className,
  asChild = false,
  ...props
}: React.ComponentProps<'div'> & { asChild?: boolean; ref?: React.Ref<HTMLDivElement> }) => {
  const Comp = asChild ? Slot.Root : 'div'

  return (
    <Comp
      ref={ref}
      data-slot="sidebar-group-label"
      data-sidebar="group-label"
      className={cn(
        'flex h-8 shrink-0 items-center rounded-md px-2 text-xs font-medium text-muted-foreground transition-[margin,opacity] duration-moderate ease-out focus-ring-visible [&>svg]:size-4 [&>svg]:shrink-0',
        // Collapse height (`-mt-8`) AND width (`w-0 overflow-hidden`) in the
        // icon rail: the label text ("Workspace"/"System") otherwise keeps its
        // ~78px min-content width and — because the nav lives in a ScrollArea
        // that lets content exceed the 48px rail — over-widens the group, so
        // centered icons land off the rail's vertical axis. Zeroing the width
        // lets the group clamp to the rail so every icon centers identically.
        'group-data-[collapsible=icon]:-mt-8 group-data-[collapsible=icon]:w-0 group-data-[collapsible=icon]:overflow-hidden group-data-[collapsible=icon]:p-0 group-data-[collapsible=icon]:opacity-0',
        className,
      )}
      {...props}
    />
  )
}
SidebarGroupLabel.displayName = 'SidebarGroupLabel'

const SidebarGroupContent = ({ ref, className, ...props }: React.ComponentProps<'div'>) => (
  <div
    ref={ref}
    data-slot="sidebar-group-content"
    data-sidebar="group-content"
    className={cn('w-full text-sm', className)}
    {...props}
  />
)

SidebarGroupContent.displayName = 'SidebarGroupContent'

const SidebarMenu = ({ ref, className, ...props }: React.ComponentProps<'ul'>) => (
  <ul
    ref={ref}
    data-slot="sidebar-menu"
    data-sidebar="menu"
    className={cn(
      'flex w-full min-w-0 flex-col gap-1 group-data-[collapsible=icon]:items-center',
      className,
    )}
    {...props}
  />
)

SidebarMenu.displayName = 'SidebarMenu'

const SidebarMenuItem = ({ ref, className, ...props }: React.ComponentProps<'li'>) => (
  <li
    ref={ref}
    data-slot="sidebar-menu-item"
    data-sidebar="menu-item"
    className={cn('group/menu-item relative', className)}
    {...props}
  />
)

SidebarMenuItem.displayName = 'SidebarMenuItem'

const sidebarMenuButtonVariants = cva(
  // Touch gets 44 px targets (`--touch-target`): the default size's rows and
  // the desktop icon-only rail's buttons. A fine pointer keeps 32 px.
  "peer/menu-button flex w-full items-center gap-2 overflow-hidden rounded-md p-2 text-left text-sm transition-[width,height,padding] max-md:group-has-data-[sidebar=menu-action]/menu-item:pr-8 coarse:group-has-data-[sidebar=menu-action]/menu-item:pr-8 group-focus-within/menu-item:group-has-data-[sidebar=menu-action]/menu-item:pr-8 group-hover/menu-item:group-has-data-[sidebar=menu-action]/menu-item:pr-8 group-data-[collapsible=icon]:size-8! group-data-[collapsible=icon]:p-2! group-data-[collapsible=icon]:justify-center coarse:group-data-[collapsible=icon]:size-(--touch-target)! hover:bg-sidebar-accent/50 hover:text-sidebar-accent-foreground focus-ring-visible active:bg-sidebar-accent active:text-sidebar-accent-foreground disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-[active=true]:bg-sidebar-accent data-[active=true]:hover:bg-sidebar-accent data-[active=true]:font-medium data-[active=true]:text-sidebar-accent-foreground data-[state=open]:hover:bg-sidebar-accent data-[state=open]:hover:text-sidebar-accent-foreground group-data-[collapsible=icon]:[&>span:not([data-page-icon])]:sr-only [&>span:last-child]:truncate [&>svg]:size-4 [&>svg]:shrink-0 [&>svg:not([class*='text-'])]:text-icon",
  {
    variants: {
      variant: {
        default: 'hover:bg-sidebar-accent/50 hover:text-sidebar-accent-foreground',
        outline:
          'bg-background border border-sidebar-border hover:bg-sidebar-accent hover:text-sidebar-accent-foreground hover:shadow-[0_0_0_1px_var(--sidebar-accent)]',
      },
      size: {
        default: 'h-8 text-sm coarse:h-(--touch-target)',
        sm: 'h-7 text-xs',
        lg: 'h-12 text-sm group-data-[collapsible=icon]:p-0!',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

const SidebarMenuButton = ({
  ref,
  asChild = false,
  isActive = false,
  variant = 'default',
  size = 'default',
  tooltip,
  className,
  ...props
}: React.ComponentProps<'button'> & {
  asChild?: boolean
  isActive?: boolean
  tooltip?: string | React.ComponentProps<typeof TooltipContent>
  ref?: React.Ref<HTMLButtonElement>
} & VariantProps<typeof sidebarMenuButtonVariants>) => {
  const Comp = asChild ? Slot.Root : 'button'
  const { isMobile, state } = useSidebar()

  const button = (
    <Comp
      ref={ref}
      data-slot="sidebar-menu-button"
      data-sidebar="menu-button"
      data-size={size}
      data-active={isActive}
      className={cn(sidebarMenuButtonVariants({ variant, size }), className)}
      // The drawer leaves with the tap, and touch has no hover to move the icon.
      onClickCapture={(e: React.MouseEvent<HTMLElement>) => {
        if (isMobile) e.currentTarget.dataset['tapped'] = ''
      }}
      {...props}
    />
  )

  if (!tooltip) {
    return button
  }

  if (typeof tooltip === 'string') {
    tooltip = {
      children: tooltip,
    }
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent
        side="right"
        align="center"
        hidden={state !== 'collapsed' || isMobile}
        {...tooltip}
      />
    </Tooltip>
  )
}
SidebarMenuButton.displayName = 'SidebarMenuButton'

const SidebarMenuAction = ({
  ref,
  className,
  asChild = false,
  showOnHover = false,
  ...props
}: React.ComponentProps<'button'> & {
  asChild?: boolean
  showOnHover?: boolean
  ref?: React.Ref<HTMLButtonElement>
}) => {
  const Comp = asChild ? Slot.Root : 'button'

  return (
    <Comp
      ref={ref}
      data-slot="sidebar-menu-action"
      data-sidebar="menu-action"
      className={cn(
        // `inset-y-0 my-auto` with a set height: the middle of a row of any height.
        'absolute inset-y-0 right-1 my-auto flex size-5 items-center justify-center rounded-md p-0 text-sidebar-foreground transition-transform peer-hover/menu-button:text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-ring-visible [&>svg]:size-4 [&>svg]:shrink-0',
        // Increases the hit area of the button on mobile and on touch.
        'after:absolute after:-inset-2 md:not-coarse:after:hidden',
        'group-data-[collapsible=icon]:hidden',
        showOnHover &&
          'group-focus-within/menu-item:opacity-100 group-hover/menu-item:opacity-100 peer-data-[active=true]/menu-button:text-sidebar-accent-foreground data-[state=open]:opacity-100 md:not-coarse:opacity-0',
        className,
      )}
      {...props}
    />
  )
}
SidebarMenuAction.displayName = 'SidebarMenuAction'

const SidebarMenuBadge = ({ ref, className, ...props }: React.ComponentProps<'div'>) => (
  <div
    ref={ref}
    data-slot="sidebar-menu-badge"
    data-sidebar="menu-badge"
    className={cn(
      'pointer-events-none absolute inset-y-0 right-1 my-auto flex h-5 min-w-5 items-center justify-center rounded-md px-1 text-xs font-medium text-sidebar-foreground tabular-nums select-none',
      'peer-hover/menu-button:text-sidebar-accent-foreground peer-data-[active=true]/menu-button:text-sidebar-accent-foreground',
      'group-data-[collapsible=icon]:hidden',
      className,
    )}
    {...props}
  />
)

SidebarMenuBadge.displayName = 'SidebarMenuBadge'

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
}
