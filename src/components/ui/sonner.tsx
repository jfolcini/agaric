import type * as React from 'react'
import { useEffect } from 'react'
import { Toaster as Sonner, type ToasterProps, useSonner } from 'sonner'

const TOAST_BUTTON =
  'h-7! rounded-md! border! border-input! bg-background! px-3! text-xs! text-foreground! hover:bg-accent! coarse:h-9! coarse:text-sm! touch-hit-area'

/** `onShown` runs once a new toast is on the page. */
const Toaster = ({
  ref,
  onShown,
  ...props
}: ToasterProps & { ref?: React.Ref<HTMLElement>; onShown?: () => void }) => {
  const newest = useSonner().toasts[0]?.id
  useEffect(() => {
    if (newest === undefined || onShown === undefined) return
    // Sonner draws it in a timer of its own, set beside that of `useSonner`.
    const drawn = setTimeout(onShown)
    return () => clearTimeout(drawn)
  }, [newest, onShown])
  return (
    // Sonner gives the focus back once its last toast has gone, so a press of
    // *Undo* would take it seconds later from whatever has it by then. A pressed
    // button lets go of it, and sonner gives it back at once.
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- hears the clicks of the toasts' own buttons, Enter and Space included
    <div
      className="contents"
      onClick={(e) => (e.target as Element).closest<HTMLElement>('button')?.blur()}
    >
      <Sonner
        ref={ref}
        data-slot="toaster"
        className="toaster group"
        // Its own Alt+T is *Go to today*'s.
        hotkey={['F8']}
        // Sonner's `richColors` palette is a fixed set of hsl values; mapping it
        // onto the alert tokens makes success/info/warning/error toasts follow
        // every theme, like the callouts that use the same tokens.
        style={
          {
            fontFamily: 'var(--font-sans)',
            '--normal-bg': 'var(--popover)',
            '--normal-text': 'var(--popover-foreground)',
            '--normal-border': 'var(--border)',
            '--success-bg': 'var(--alert-tip)',
            '--success-text': 'var(--alert-tip-foreground)',
            '--success-border': 'var(--alert-tip-border)',
            '--info-bg': 'var(--alert-info)',
            '--info-text': 'var(--alert-info-foreground)',
            '--info-border': 'var(--alert-info-border)',
            '--warning-bg': 'var(--alert-warning)',
            '--warning-text': 'var(--alert-warning-foreground)',
            '--warning-border': 'var(--alert-warning-border)',
            '--error-bg': 'var(--alert-error)',
            '--error-text': 'var(--alert-error-foreground)',
            '--error-border': 'var(--alert-error-border)',
            '--border-radius': 'var(--radius-md)',
          } as React.CSSProperties
        }
        // Sonner's stylesheet is unlayered, so a layered utility needs `!` to beat its
        // shadow, its type size and its filled button, here the outlined small `Button`.
        // The close button is laid out inside the toast by `controls.css`; the room before it
        // keeps its touch area off the action's.
        toastOptions={{
          classNames: {
            toast: 'shadow-(--shadow-floating)! text-sm!',
            actionButton: `${TOAST_BUTTON} coarse:mr-3.5!`,
            // The first of two, whose touch areas do not meet.
            cancelButton: `${TOAST_BUTTON} coarse:mr-1.5!`,
            closeButton: 'touch-hit-area',
          },
        }}
        {...props}
      />
    </div>
  )
}

Toaster.displayName = 'Toaster'

export { Toaster }
