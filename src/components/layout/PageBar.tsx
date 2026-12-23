/**
 * PageBar — an open page's part of the top bar: its name while its own title is off the screen,
 * and the bookmark and menu that go with the name. On a touch phone those are always there, and
 * Back stands before them, in the menu button's place, where there is a step back.
 */

import type React from 'react'
import { useEffect, useState } from 'react'

import { PhoneBackButton } from '@/components/common/HistoryNavButtons'
import { PageIcon } from '@/components/common/PageIcon'
import { HeaderBar, useOnPhone } from '@/components/layout/ViewHeaderOutlet'
import { PageTitleText } from '@/components/pages/PageTitleEditor'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { getPageDisplayName } from '@/lib/page-display'
import { scrollViewToTop } from '@/lib/scroll-view-to-top'
import { cn } from '@/lib/utils'
import { useInPageFindStore } from '@/stores/useInPageFindStore'

export interface PageActionsPlace {
  /** A touch phone, whose bar always has the actions. */
  onPhone: boolean
  /** Any of the title's row is on the screen, or the browser has not looked yet. */
  titleShown: boolean
  /** Where the actions stand: in the bar while the title is away, a step behind it while held. */
  inBar: boolean
  /** Keeps the actions where they are: moving mounts them anew, which would drop an open menu or the focus. */
  hold: (held: boolean) => void
}

/** Whether a page's bookmark and menu stand beside its title or, once that is away, in the bar. */
export function usePageActionsPlace(titleRow: Element | null): PageActionsPlace {
  const onPhone = useOnPhone()
  const [titleShown, setTitleShown] = useState(true)
  const [held, hold] = useState(false)
  const [inBar, setInBar] = useState(onPhone)
  useEffect(() => {
    if (titleRow === null) return
    const observer = new IntersectionObserver((entries) => {
      setTitleShown(entries.at(-1)?.isIntersecting ?? true)
    })
    observer.observe(titleRow)
    return () => observer.disconnect()
  }, [titleRow])
  const wanted = onPhone || !titleShown
  if (!held && inBar !== wanted) setInBar(wanted)
  return { onPhone, titleShown, inBar, hold }
}

/** The page's bookmark and menu, which stay put while the keyboard is on them. */
export function PageActions({
  place,
  menuOpen,
  children,
}: {
  place: PageActionsPlace
  menuOpen: boolean
  children: React.ReactNode
}): React.ReactElement {
  // An open menu's focus events come here too, through React's tree.
  const own = (e: React.FocusEvent) => e.currentTarget.contains(e.target)
  return (
    <div
      className={cn('flex shrink-0 items-center', place.inBar ? 'gap-1' : 'gap-2')}
      onFocus={(e) => own(e) && place.hold(e.target.matches(':focus-visible'))}
      onBlur={(e) =>
        own(e) && !menuOpen && !e.currentTarget.contains(e.relatedTarget) && place.hold(false)
      }
    >
      {children}
    </div>
  )
}

/** The actions' room beside the title while they are in the bar, so the title breaks as it did. */
export function PageActionsRoom(): React.ReactElement | null {
  return useOnPhone() ? null : (
    <div aria-hidden="true" className="h-8 w-18 shrink-0 coarse:h-11 coarse:w-24" />
  )
}

interface PageBarProps {
  pageId: string
  name: string
  /** The title in the page, which the bar's name stands in for, is on the screen. */
  titleShown: boolean
  /** The bookmark and the page's menu, while they stand in the bar. */
  children: React.ReactNode
}

export function PageBar({ pageId, name, titleShown, children }: PageBarProps): React.ReactElement {
  const onPhone = useOnPhone()
  // The find field takes the name's room; a phone has it elsewhere.
  const finding = useInPageFindStore((s) => s.open) && !onPhone
  return (
    <HeaderBar>
      {onPhone && <PhoneBackButton />}
      <div
        className={cn('min-w-0', onPhone ? 'flex-1' : 'max-w-[40ch] text-sm', finding && 'hidden')}
      >
        <PageBarName
          key={pageId}
          pageId={pageId}
          name={name}
          shown={!titleShown}
          onPhone={onPhone}
        />
      </div>
      {children}
    </HeaderBar>
  )
}

function PageBarName({
  pageId,
  name,
  shown,
  onPhone,
}: {
  pageId: string
  name: string
  shown: boolean
  onPhone: boolean
}): React.ReactElement {
  // A page that opens scrolled shows its name at once: it fades for the reader's own scroll alone.
  const [fades, setFades] = useState(false)
  useEffect(() => {
    const scroller = document.getElementById('main-content')
    const gone = new AbortController()
    for (const type of ['wheel', 'keydown', 'pointerdown']) {
      const options = { passive: true, once: true, signal: gone.signal }
      scroller?.addEventListener(type, () => setFades(true), options)
    }
    return () => gone.abort()
  }, [])

  const toTop = () => {
    scrollViewToTop()
    // The name goes once the title is back, and would drop the focus.
    document.getElementById('main-content')?.focus({ preventScroll: true })
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-testid="page-bar-name"
          onClick={toTop}
          className={cn(
            'block max-w-full truncate rounded-md px-1 outline-none focus-ring-visible coarse:min-h-(--touch-target)',
            onPhone ? 'text-base font-semibold' : 'py-1 font-medium',
            fades && 'transition-[opacity,visibility] duration-normal',
            !shown && 'invisible opacity-0',
          )}
        >
          <PageIcon pageId={pageId} className="mr-2 align-[1px]" />
          <PageTitleText text={onPhone ? name : getPageDisplayName(name, 'leaf').label} />
        </button>
      </TooltipTrigger>
      <TooltipContent>
        <PageTitleText text={name} />
      </TooltipContent>
    </Tooltip>
  )
}
