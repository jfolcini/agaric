/**
 * The side pane's page (#6550): a second page, read-only, beside the view.
 *
 * Pane state is React state behind a context, not a store: the provider wraps
 * the shell, so a link anywhere in it can open the pane and `SidePane` renders
 * what is held.
 */

import type { ReactElement, ReactNode } from 'react'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { announce } from '@/lib/announcer'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

interface SidePaneContextValue {
  /** The page the pane shows, or `null` while it is closed. */
  pageId: string | null
  open: (pageId: string) => void
  close: () => void
}

const SidePaneContext = createContext<SidePaneContextValue | undefined>(undefined)

export function SidePaneProvider({ children }: { children: ReactNode }): ReactElement {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  // Held with the space it was opened in: a page id means nothing in another space, and on
  // the way back it may name a page trashed meanwhile that the flushed resolve cache reads
  // as live, so a switch closes the pane rather than hiding it.
  const [held, setHeld] = useState<{ pageId: string; spaceId: string | null } | null>(null)
  if (held !== null && held.spaceId !== spaceId) setHeld(null)
  const pageId = held?.pageId ?? null

  const open = useCallback((id: string) => setHeld({ pageId: id, spaceId }), [spaceId])
  const close = useCallback(() => setHeld(null), [])

  // The resolve store hears of every page trashed or moved out of the space, a batch the
  // name-change bus leaves unannounced included.
  useEffect(() => {
    if (pageId === null) return undefined
    const closeIfGone = (): void => {
      if (useResolveStore.getState().resolveStatus(pageId) === 'deleted') setHeld(null)
    }
    closeIfGone()
    return useResolveStore.subscribe(closeIfGone)
  }, [pageId])

  const value = useMemo(() => ({ pageId, open, close }), [pageId, open, close])
  return <SidePaneContext.Provider value={value}>{children}</SidePaneContext.Provider>
}

/** The pane's state; `undefined` outside a provider, where there is no pane. */
export function useSidePane(): SidePaneContextValue | undefined {
  return useContext(SidePaneContext)
}

export type OpenInSidePane = (pageId: string, title: string) => void

/** The opener, or `undefined` where there is no pane: outside a provider, and in a phone layout. */
export function useOpenInSidePane(): OpenInSidePane | undefined {
  const { t } = useTranslation()
  const open = useContext(SidePaneContext)?.open
  const phoneLayout = usePhoneLayout()
  const announced = useCallback<OpenInSidePane>(
    (pageId, title) => {
      open?.(pageId)
      // Focus stays where it was, so a screen reader would hear nothing.
      announce(t('sidePane.opened', { title }))
    },
    [open, t],
  )
  return open === undefined || phoneLayout ? undefined : announced
}
