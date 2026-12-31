import { Tooltip as TooltipPrimitive } from 'radix-ui'
import * as React from 'react'

import { useLongPress } from '@/hooks/useLongPress'
import { cn } from '@/lib/utils'

/**
 * Whether the last input was a key that moves the focus. Only then does the focus
 * open a tooltip: a menu or a dialog that closes gives its trigger the focus back,
 * and the label would lie over the page with nobody asking for it. The focus is
 * `:focus-visible` after an Escape too, so that does not tell them apart.
 */
let movesFocus = false
const FOCUS_KEYS = /^(Tab|Home|End|Arrow(Up|Down|Left|Right))$/
window.addEventListener('keydown', (e) => (movesFocus = FOCUS_KEYS.test(e.key)), true)
window.addEventListener('pointerdown', () => (movesFocus = false), true)

function TooltipProvider({
  delayDuration = 0,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
  )
}
TooltipProvider.displayName = 'TooltipProvider'

/**
 * What `Tooltip` shares with its `TooltipTrigger`: the trigger element, so the
 * tooltip can tell when its trigger's own Select or menu is open, whether a
 * press ended the hover, and, with `openOnLongPress`, the press-and-hold
 * handlers.
 *
 * Radix hover tooltips never open on a coarse-pointer tap, so the label of an
 * icon-only control — which lives in the tooltip — is invisible to sighted
 * touch users (it survives only as `aria-label` for assistive tech). The
 * press-and-hold fallback closes that gap; it is opt-in so the other call sites
 * keep pure hover/focus semantics.
 */
const TooltipTriggerContext = React.createContext<{
  setTrigger: (node: HTMLElement | null) => void
  setPressed: (pressed: boolean) => void
  longPress: {
    onPointerDown: (e: React.PointerEvent) => void
    onPointerUp: () => void
    onPointerLeave: () => void
    onPointerMove: (e: React.PointerEvent) => void
  } | null
} | null>(null)

interface TooltipProps extends React.ComponentProps<typeof TooltipPrimitive.Root> {
  /**
   * Surface the tooltip on a press-and-hold. Lets icon-only controls
   * expose their label to sighted touch users, who never get the hover tooltip.
   * Defaults to off so non-touch / non-icon call sites are unaffected.
   */
  openOnLongPress?: boolean
}

/**
 * The trigger is, or wraps, the trigger of a Select, Popover or menu that is
 * open. A disclosure button (a collapse chevron) also sets `aria-expanded`, but
 * opens no popup, so its tooltip still shows.
 */
const OPEN_POPUP_TRIGGER =
  '[aria-expanded="true"]:is([aria-haspopup]:not([aria-haspopup="false"]), [role="combobox"])'

function isTriggerMenuOpen(trigger: HTMLElement | null): boolean {
  if (trigger == null) return false
  return trigger.matches(OPEN_POPUP_TRIGGER) || trigger.querySelector(OPEN_POPUP_TRIGGER) != null
}

/**
 * A tooltip is the topmost Radix layer, so it takes the Escape pressed over an
 * open popover. It closes alone: the editor behind a toolbar menu would take
 * the same key as leaving the block.
 */
function keepEscapeFromBehindPopover(e: KeyboardEvent): void {
  if (document.querySelector('[data-slot="popover-content"][data-state="open"]') !== null) {
    e.stopPropagation()
  }
}

function Tooltip({ openOnLongPress = false, open, onOpenChange, ...props }: TooltipProps) {
  const triggerRef = React.useRef<HTMLElement | null>(null)
  const pressedRef = React.useRef(false)
  const [internalOpen, setInternalOpen] = React.useState(false)
  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      // A tooltip that opens over its trigger's open menu is the topmost Radix
      // layer, so it takes the Escape meant for the menu and the clicks on its
      // options. Hover (Radix's delay timer outlives the click that opens the
      // menu) and focus (returned to the trigger) both reach here.
      if (next && (pressedRef.current || isTriggerMenuOpen(triggerRef.current))) return
      setInternalOpen(next)
      onOpenChange?.(next)
    },
    [onOpenChange],
  )

  const setTrigger = React.useCallback((node: HTMLElement | null) => {
    triggerRef.current = node
  }, [])
  // A press ends the hover before it: the tooltip closes and stays closed
  // until the pointer leaves or focus arrives. Radix does that on the `click`,
  // which never comes when the press itself opens a dialog over the trigger (a
  // toolbar button acts on `pointerdown`); the tooltip then opened above that
  // dialog and took its Escape.
  const setPressed = React.useCallback(
    (pressed: boolean) => {
      pressedRef.current = pressed
      if (pressed) handleOpenChange(false)
    },
    [handleOpenChange],
  )

  // A tooltip already open when its menu opens closes then: Radix leaves it
  // open when it opened in the same moment as the press that opened the menu.
  React.useEffect(() => {
    const trigger = triggerRef.current
    if (!internalOpen || trigger == null) return
    const closeIfMenuOpen = () => {
      if (isTriggerMenuOpen(trigger)) handleOpenChange(false)
    }
    // The menu can have opened before this effect ran.
    closeIfMenuOpen()
    const observer = new MutationObserver(closeIfMenuOpen)
    observer.observe(trigger, { subtree: true, attributeFilter: ['aria-expanded'] })
    return () => observer.disconnect()
  }, [internalOpen, handleOpenChange])

  // Radix closes on the next move of the pointer after it leaves the trigger, and
  // outside the window there is none.
  React.useEffect(() => {
    if (!internalOpen) return
    const close = () => handleOpenChange(false)
    document.documentElement.addEventListener('mouseleave', close)
    return () => document.documentElement.removeEventListener('mouseleave', close)
  }, [internalOpen, handleOpenChange])

  const longPress = useLongPress({ onLongPress: () => setInternalOpen(true) })
  const context = React.useMemo(
    () => ({ setTrigger, setPressed, longPress: openOnLongPress ? longPress : null }),
    [setTrigger, setPressed, openOnLongPress, longPress],
  )

  // A call site that controls `open` itself owns it entirely. The same tree
  // shape as below, so a call site that switches to controlling it (to keep a
  // tooltip shut) does not remount its trigger and drop the focus on it.
  if (open !== undefined) {
    return (
      <TooltipTriggerContext.Provider value={null}>
        <TooltipPrimitive.Root
          data-slot="tooltip"
          open={open}
          {...(onOpenChange === undefined ? {} : { onOpenChange })}
          {...props}
        />
      </TooltipTriggerContext.Provider>
    )
  }

  return (
    <TooltipTriggerContext.Provider value={context}>
      <TooltipPrimitive.Root
        data-slot="tooltip"
        open={internalOpen}
        onOpenChange={handleOpenChange}
        {...props}
      />
    </TooltipTriggerContext.Provider>
  )
}
Tooltip.displayName = 'Tooltip'

const TooltipTrigger = ({
  ref,
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerMove,
  onFocus,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) => {
  const context = React.useContext(TooltipTriggerContext)
  const longPress = context?.longPress
  const setTrigger = context?.setTrigger
  const setPressed = context?.setPressed
  const composedRef = React.useCallback(
    (node: HTMLButtonElement | null) => {
      setTrigger?.(node)
      if (typeof ref === 'function') return ref(node)
      if (ref != null) ref.current = node
    },
    [setTrigger, ref],
  )
  return (
    <TooltipPrimitive.Trigger
      ref={composedRef}
      data-slot="tooltip-trigger"
      // Compose the consumer's handlers with the long-press fallback so
      // a press-and-hold opens the tooltip without clobbering drag / focus
      // handlers the trigger already carries. No-op when long-press is off.
      onPointerDown={(e) => {
        onPointerDown?.(e)
        setPressed?.(true)
        longPress?.onPointerDown(e)
      }}
      onPointerUp={(e) => {
        onPointerUp?.(e)
        longPress?.onPointerUp()
      }}
      onPointerLeave={(e) => {
        onPointerLeave?.(e)
        setPressed?.(false)
        longPress?.onPointerLeave()
      }}
      onFocus={(e) => {
        onFocus?.(e)
        setPressed?.(false)
        // Radix opens on every focus it is not kept from.
        if (!movesFocus) e.preventDefault()
      }}
      onPointerMove={(e) => {
        onPointerMove?.(e)
        longPress?.onPointerMove(e)
      }}
      {...props}
    />
  )
}
TooltipTrigger.displayName = 'TooltipTrigger'

const TooltipContent = ({
  ref,
  className,
  sideOffset = 0,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) => (
  <TooltipPrimitive.Portal>
    <TooltipPrimitive.Content
      ref={ref}
      data-slot="tooltip-content"
      sideOffset={sideOffset}
      collisionPadding={8}
      onEscapeKeyDown={keepEscapeFromBehindPopover}
      className={cn(
        // Inverted in every theme, the text colour as its fill: in dark the popover fill
        // vanished over the card it opened on. Children inherit the text
        // colour: dim a secondary line with `opacity-90`; a fixed token
        // (`text-muted-foreground`) or `opacity-80` falls below 4.5:1 on some themes.
        // A keycap at the tip's edge stands over the arrow, which is drawn last.
        '[&_kbd]:relative [&_kbd]:z-51 z-50 w-fit origin-(--radix-tooltip-content-transform-origin) animate-in rounded-md border border-transparent bg-foreground px-3 py-1.5 text-xs text-balance text-background shadow-(--shadow-floating) fade-in-0 zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95',
        className,
      )}
      {...props}
    >
      {children}
      <TooltipPrimitive.Arrow className="z-50 size-2 sm:size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-sm bg-foreground fill-foreground" />
    </TooltipPrimitive.Content>
  </TooltipPrimitive.Portal>
)

TooltipContent.displayName = 'TooltipContent'

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger }
