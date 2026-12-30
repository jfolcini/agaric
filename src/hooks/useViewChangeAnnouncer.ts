/**
 * useViewChangeAnnouncer — says where you are, once another view, page, journal mode or date is
 * on the screen, however it got there: a button, a key, a link, Back. So nothing that goes
 * somewhere announces itself. Silent on the first render, for a change of language, and for a
 * change of space, which is no step to a place.
 */

import { useEffect, useEffectEvent, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { announce } from '@/lib/announcer'
import { useJournalStore } from '@/stores/journal'
import { locationName } from '@/stores/location-name'
import { useNavigationStore } from '@/stores/navigation'
import { currentNavLocation, periodStart } from '@/stores/navigation-history'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

export function useViewChangeAnnouncer(): void {
  const { t } = useTranslation()
  const view = useNavigationStore((s) => s.currentView)
  const period = useJournalStore((s) => `${s.mode} ${periodStart(s.mode, s.currentDate)}`)
  const pageId = useTabsStore((s) => s.tabs[s.activeTabIndex]?.pageStack.at(-1)?.pageId)
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const place = view === 'journal' ? period : view === 'page-editor' ? pageId : view
  const last = useRef({ place, spaceId })
  const announcePlace = useEffectEvent(() => {
    const here = currentNavLocation()
    if (here !== null) announce(t('announce.navigatedTo', { view: locationName(here) }))
  })

  useEffect(() => {
    const { place: from, spaceId: fromSpace } = last.current
    last.current = { place, spaceId }
    if (place !== from && spaceId === fromSpace) announcePlace()
  }, [place, spaceId])
}
