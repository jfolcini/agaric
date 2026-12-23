/**
 * PhonePageBar — a page's part of a touch phone's top bar: Back (where there is a step back, in
 * the menu button's place), the page's name while its own title is off the screen, and the
 * page's actions.
 */

import type React from 'react'
import { useEffect, useState } from 'react'

import { PhoneBackButton } from '@/components/common/HistoryNavButtons'
import { PageIcon } from '@/components/common/PageIcon'
import { HeaderBar } from '@/components/layout/ViewHeaderOutlet'
import { PageTitleText } from '@/components/pages/PageTitleEditor'
import { scrollViewToTop } from '@/lib/scroll-view-to-top'

interface PhonePageBarProps {
  pageId: string
  name: string
  /** The title in the page, which the bar's name stands in for. */
  titleElement: HTMLElement | null
  /** The bookmark and the page's menu. */
  children: React.ReactNode
}

export function PhonePageBar({
  pageId,
  name,
  titleElement,
  children,
}: PhonePageBarProps): React.ReactElement {
  const [titleShown, setTitleShown] = useState(true)
  useEffect(() => {
    if (titleElement === null) return
    const observer = new IntersectionObserver((entries) => {
      setTitleShown(entries.at(-1)?.isIntersecting ?? true)
    })
    observer.observe(titleElement)
    return () => observer.disconnect()
  }, [titleElement])

  return (
    <HeaderBar>
      <PhoneBackButton />
      <div className="min-w-0 flex-1">
        {!titleShown && (
          <button
            type="button"
            data-testid="phone-page-name"
            onClick={scrollViewToTop}
            className="block min-h-(--touch-target) max-w-full truncate rounded-md px-1 text-base font-semibold outline-none focus-ring-visible animate-in fade-in-0 duration-normal"
          >
            <PageIcon pageId={pageId} className="mr-2 align-[-0.125em]" />
            <PageTitleText text={name} />
          </button>
        )}
      </div>
      {children}
    </HeaderBar>
  )
}
