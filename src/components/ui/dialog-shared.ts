import { createContext, type FocusEvent, type MouseEvent, useRef } from 'react'

// Whether the modal is open, for its content: Radix keeps its own state to itself. A `Dialog` or
// `AlertDialog` left to a trigger counts as closed, and Radix gives the focus back to that.
export const ModalOpenContext = createContext(false)

// Shared content-shell class string for Dialog and AlertDialog primitives.
//
// PERF: hoisted from an inline string in render — twMerge then only re-parses
// the caller's `className` rather than this whole base on every render.
// LAYOUT: `flex flex-col + overflow-hidden` pin header/footer while the
// body owns the scrollable region.
//
// Single source of truth so modal and alert-modal chrome stay in lockstep
// (one definition, not two duplicates kept in sync by comment).
// A closing one takes no clicks, so a double click runs its button once.
export const DIALOG_CONTENT_BASE =
  'bg-popover text-popover-foreground outline-none data-[state=closed]:pointer-events-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-1/2 left-1/2 z-50 flex flex-col w-full max-w-[calc(100%-2rem)] max-h-[calc(100dvh-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 overflow-hidden rounded-xl border p-6 shadow-(--shadow-overlay) duration-moderate sm:max-w-lg'

// Scrim behind every dialog, alert dialog and sheet. A dark page's text is
// light, so dark themes take the heavier wash to sink it below the overlay's
// own muted text. A closed scrim takes no taps while it fades out, so a tap
// meant for the view below reaches it; `!` beats the `pointer-events: auto`
// Radix sets on the overlay inline.
// It leaves with its dialog, at the same pace: asked for again between the two,
// the dialog would get a new scrim above it and take no press.
export const OVERLAY_SCRIM_CLASS =
  'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:!pointer-events-none data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 duration-moderate bg-black/20 dark:bg-black/70'

// Radix ScrollArea's Viewport wraps its children in an inner
// `<div style="min-width:100%; display:table">`. `display:table` shrink-wraps
// wide content instead of respecting the viewport width, which can make modal
// body content overflow horizontally without a horizontal scrollbar. The
// important `block` override keeps children constrained to the viewport while
// `px-6` restores the content gutter removed by each body's `-mx-6`. `py-1`
// does the same vertically against each body's `-my-1`: the viewport clips its
// overflow, so without it a focused first or last field loses the top or
// bottom of its 3px focus ring.
export const DIALOG_BODY_VIEWPORT_CLASS = 'px-6 py-1 [&>div]:!block'

// A toast is not the scrim: dismissing one leaves an open modal, and what was
// typed in it, where they were. For a modal's `onInteractOutside`.
export function keepOpenOnToast(event: Event): void {
  if (event.target instanceof Element && event.target.closest('[data-sonner-toaster]')) {
    event.preventDefault()
  }
}

/**
 * The second press of a double click on what opens a modal lands on its scrim: it closes nothing
 * and takes no focus from the modal's field. `onMouseDown` is the scrim's, where the browser says
 * which press it is; `keepOpen` is for the modal's `onInteractOutside`, which comes after it.
 */
export function useSecondPressGuard() {
  const isSecond = useRef(false)
  return {
    onMouseDown: (event: MouseEvent) => {
      isSecond.current = event.detail > 1
      if (isSecond.current) event.preventDefault()
    },
    keepOpen: (event: Event) => {
      if (isSecond.current) event.preventDefault()
    },
  }
}

// Nothing behind an open modal takes the focus from it, as the journal's editor
// does when it opens at startup. Radix's focus trap alone misses an `autoFocus`
// field, focused before the trap listens, and selects a field it does get back,
// so the next key would replace what was typed. What is behind a modal is in the
// app's `#root`, or in another modal, which Radix marks `aria-hidden`; the modal
// itself is so too while one it opened slides away, and its own fields may take
// the focus from that one. For a modal's `onBlur`.
export function keepFocusFromBehind(event: FocusEvent<HTMLElement>): void {
  if (
    event.currentTarget.dataset['state'] === 'open' &&
    !event.currentTarget.contains(event.relatedTarget) &&
    event.relatedTarget?.closest('[aria-hidden="true"], #root')
  ) {
    event.target.focus()
  }
}
