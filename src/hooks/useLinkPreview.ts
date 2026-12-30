/**
 * useLinkPreview — hover/focus detection hook for external link preview tooltips.
 *
 * Attaches pointer event handlers to the TipTap editor DOM to detect hover
 * over `.external-link` elements. Also attaches focusin/focusout handlers so
 * keyboard-only users (Tab navigation) get the same preview affordance as
 * Mouse users. Returns the hovered/focused URL, cached/fetched
 * metadata, anchor rect for tooltip positioning, and loading state.
 *
 * Opens 150ms after the pointer or the focus came, so that nothing flickers as the pointer
 * crosses a text, and closes on a press. Uses a stale-request ref to cancel outdated fetches
 * when the user moves between links quickly.
 *
 * Escape dismisses the preview when shown, but only when no other handler
 * has already consumed the event (`event.defaultPrevented` check). This is
 * additive — the editor's own Escape semantics (blur, cancel suggestion)
 * are preserved.
 *
 *
 */

import { useCallback, useEffect, useRef, useState } from 'react'

import { unwrap } from '@/lib/app-error'
import { commands, type LinkMetadata } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { CLOSE_ALL_OVERLAYS_EVENT } from '@/lib/overlay-events'
import { isMobilePlatform } from '@/lib/platform'
import { PREFERENCES, readPreference } from '@/lib/preferences'

export interface LinkPreviewState {
  url: string | null
  metadata: LinkMetadata | null
  anchorRect: DOMRect | null
  isLoading: boolean
}

const INITIAL_STATE: LinkPreviewState = {
  url: null,
  metadata: null,
  anchorRect: null,
  isLoading: false,
}

const DEBOUNCE_MS = 150

export function useLinkPreview(container: HTMLElement | null): LinkPreviewState {
  const [state, setState] = useState<LinkPreviewState>(INITIAL_STATE)

  // Ref to track the current hovered/focused URL — used to discard stale fetches
  const activeUrlRef = useRef<string | null>(null)
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pressedRef = useRef(false)

  const clearDebounce = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
  }, [])

  // Shared open-preview implementation used by both pointerenter and focusin.
  const openPreview = useCallback(
    (anchor: HTMLElement) => {
      const href = anchor.getAttribute('href') ?? anchor.getAttribute('data-href')
      if (!href) return

      const rect = anchor.getBoundingClientRect()
      activeUrlRef.current = href

      // A pointer only passing over the link opens nothing.
      clearDebounce()
      debounceTimerRef.current = setTimeout(() => {
        // Guard: if user already moved away, skip
        if (activeUrlRef.current !== href) return

        setState({
          url: href,
          metadata: null,
          anchorRect: rect,
          isLoading: true,
        })

        // Try cache first
        commands
          .getLinkMetadata(href)
          .then(unwrap)
          .then((cached) => {
            if (activeUrlRef.current !== href) return
            if (cached) {
              setState((prev) => ({
                ...prev,
                metadata: cached,
                isLoading: false,
              }))
              return
            }
            // Cache miss — the gated fetch. Off, close the preview
            // rather than leave a shell up that reads as a failed fetch.
            if (!readPreference(PREFERENCES.linkPreviewHoverFetch)) {
              setState(INITIAL_STATE)
              return
            }
            return commands
              .fetchLinkMetadata(href)
              .then(unwrap)
              .then((fetched) => {
                if (activeUrlRef.current !== href) return
                setState((prev) => ({
                  ...prev,
                  metadata: fetched,
                  isLoading: false,
                }))
              })
          })
          .catch((err: unknown) => {
            if (activeUrlRef.current !== href) return
            logger.warn('useLinkPreview', 'metadata fetch failed', { url: href }, err)
            setState((prev) => ({ ...prev, isLoading: false }))
          })
      }, DEBOUNCE_MS)
    },
    [clearDebounce],
  )

  // Shared dismiss implementation used by pointerleave, focusout, and Escape.
  const dismissPreview = useCallback(() => {
    activeUrlRef.current = null
    clearDebounce()
    setState(INITIAL_STATE)
  }, [clearDebounce])

  const handlePointerEnter = useCallback(
    (e: Event) => {
      const target = e.target as HTMLElement
      // Match both editor links (<a class="external-link">) and
      // static-rendered links (<span class="external-link" data-href="...">)
      const anchor = target.closest('.external-link') as HTMLElement | null
      // The caret a press puts in a link draws it anew, under a pointer that rests.
      if (!anchor || pressedRef.current) return
      openPreview(anchor)
    },
    [openPreview],
  )

  const handlePointerLeave = useCallback(
    (e: Event) => {
      const target = e.target as HTMLElement
      const anchor = target.closest('.external-link') as HTMLElement | null
      if (!anchor) return
      dismissPreview()
    },
    [dismissPreview],
  )

  const handleFocusIn = useCallback(
    (e: Event) => {
      const target = e.target as HTMLElement | null
      if (!target) {
        logger.warn('useLinkPreview', 'focusin fired with null target')
        return
      }
      const anchor = target.closest('.external-link') as HTMLElement | null
      // The focus a press brings asks for no preview.
      if (!anchor || pressedRef.current) return
      openPreview(anchor)
    },
    [openPreview],
  )

  // A press follows the link or puts the caret in it.
  const handlePointerDown = useCallback(() => {
    pressedRef.current = true
    dismissPreview()
  }, [dismissPreview])

  const handleFocusOut = useCallback(
    (e: Event) => {
      const target = e.target as HTMLElement | null
      if (!target) {
        logger.warn('useLinkPreview', 'focusout fired with null target')
        return
      }
      const anchor = target.closest('.external-link') as HTMLElement | null
      if (!anchor) return
      dismissPreview()
    },
    [dismissPreview],
  )

  // Window-level Escape dismissal. Additive: bails out when another handler
  // has already consumed the event (defaultPrevented), so the existing
  // editor / suggestion / modal Escape semantics keep working.
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      pressedRef.current = false
      if (e.key !== 'Escape') return
      if (e.defaultPrevented) return
      if (activeUrlRef.current === null) return
      e.preventDefault()
      dismissPreview()
    },
    [dismissPreview],
  )

  useEffect(() => {
    // No previews on a phone, where a hold on a link is not pointing at it, and
    // Settings has no switch for the fetch.
    if (!container || isMobilePlatform()) return

    container.addEventListener('pointerenter', handlePointerEnter, true)
    container.addEventListener('pointerleave', handlePointerLeave, true)
    const move = (e: PointerEvent) => {
      if (e.buttons === 0) pressedRef.current = false
    }
    container.addEventListener('pointerdown', handlePointerDown, true)
    window.addEventListener('pointermove', move, true)
    container.addEventListener('focusin', handleFocusIn)
    container.addEventListener('focusout', handleFocusOut)
    window.addEventListener('keydown', handleKeyDown)
    // The app's own Escape listener, where it runs first, prevents the key and sends this.
    window.addEventListener(CLOSE_ALL_OVERLAYS_EVENT, dismissPreview)

    return () => {
      container.removeEventListener('pointerenter', handlePointerEnter, true)
      container.removeEventListener('pointerleave', handlePointerLeave, true)
      container.removeEventListener('pointerdown', handlePointerDown, true)
      window.removeEventListener('pointermove', move, true)
      container.removeEventListener('focusin', handleFocusIn)
      container.removeEventListener('focusout', handleFocusOut)
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener(CLOSE_ALL_OVERLAYS_EVENT, dismissPreview)
      activeUrlRef.current = null
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
    }
  }, [
    container,
    handlePointerEnter,
    handlePointerLeave,
    handlePointerDown,
    handleFocusIn,
    handleFocusOut,
    handleKeyDown,
    dismissPreview,
  ])

  return state
}
