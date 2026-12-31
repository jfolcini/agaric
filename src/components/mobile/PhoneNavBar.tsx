/**
 * PhoneNavBar — a touch phone's bar at the bottom: Journal, Agenda, Capture, Pages, Search. The
 * drawer holds the rest. A tablet and a narrow mouse window have the sidebar and no bar.
 *
 * It gives its place to the keyboard while a text field has focus, and to an editing toolbar or a
 * selection's bar while one is pinned there (`pinned-toolbar.ts`). The scrollers keep
 * `--phone-nav-h` at their foot all the while, so hiding it moves nothing. On a phone on its side
 * it also slides away while the view scrolls down.
 */

import { PenLine } from 'lucide-react'
import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { usePinnedToolbarShown } from '@/components/FormattingToolbar/pinned-toolbar'
import { useIsTouch } from '@/hooks/useIsTouch'
import { type NavRow, useJournalNavRows } from '@/hooks/useJournalNavRows'
import { useIsShortScreen, usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useScrolledUp } from '@/hooks/useScrolledUp'
import { useLeaveFieldWithKeyboard, useTyping } from '@/hooks/useTyping'
import { PAGES_NAV_ITEM, SEARCH_NAV_ITEM } from '@/lib/nav-items'
import { getPinnedSearchScope } from '@/lib/pinned-search-scope'
import { scrollViewToTop } from '@/lib/scroll-view-to-top'
import { cn } from '@/lib/utils'
import { useNavigationStore } from '@/stores/navigation'
import { useSearchSheetStore } from '@/stores/useSearchSheetStore'

const CELL = 'group flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 outline-none'

/** How far the names grow with Android's text size: *Recherche* still fits a cell of a 360 px phone. */
const MAX_NAME_SCALE = 1.15

/** Android's text size, by which its web view multiplies every font size, `html`'s 16 px too. */
const systemTextScale = () => parseFloat(getComputedStyle(document.documentElement).fontSize) / 16

/**
 * The look of a cell under a finger. `:active` alone is too late: a touch gets it after a moment,
 * and by then a tap may have begun to draw the next view, which nothing is painted before.
 */
function usePressed() {
  const [pressed, setPressed] = useState(false)
  const release = () => setPressed(false)
  return {
    'data-pressed': pressed || undefined,
    onPointerDown: () => setPressed(true),
    onPointerUp: release,
    onPointerCancel: release,
    onPointerLeave: release,
  }
}

function NavCell({
  row: { id, icon: Icon, label, active, select },
  opensDialog = false,
}: {
  row: NavRow
  opensDialog?: boolean
}): React.ReactElement {
  const short = useIsShortScreen()
  const pressed = usePressed()
  return (
    <button
      type="button"
      {...pressed}
      data-testid={`phone-nav-${id}`}
      aria-current={active ? 'page' : undefined}
      aria-haspopup={opensDialog ? 'dialog' : undefined}
      onClick={select}
      className={cn(CELL, active ? 'font-medium text-foreground' : 'text-muted-foreground')}
    >
      <span
        className={cn(
          'flex h-7 w-14 items-center justify-center rounded-md group-focus-visible:ring-3 group-focus-visible:ring-ring group-data-pressed:bg-accent',
          active && 'bg-accent',
        )}
      >
        <Icon className="size-6" aria-hidden="true" />
      </span>
      <span className={short ? 'sr-only' : 'max-w-full truncate leading-[calc(4/3)]'}>{label}</span>
    </button>
  )
}

interface PhoneNavBarProps {
  setQuickCaptureOpen: (open: boolean) => void
}

function PhoneNavBarContent({ setQuickCaptureOpen }: PhoneNavBarProps): React.ReactElement {
  const { t } = useTranslation()
  const short = useIsShortScreen()
  const scrolledUp = useScrolledUp()
  const typing = useTyping()
  useLeaveFieldWithKeyboard()
  const toolbarPinned = usePinnedToolbarShown()
  const currentView = useNavigationStore((s) => s.currentView)
  const setView = useNavigationStore((s) => s.setView)
  const capturePressed = usePressed()
  // A change of it starts the web view anew.
  const [nameSize] = useState(() => 0.75 * Math.min(1, MAX_NAME_SCALE / systemTextScale()))
  const [journal, agenda] = useJournalNavRows(currentView, setView)
  const shown = !typing && !toolbarPinned && (scrolledUp || !short)

  const onPages = currentView === 'pages' || currentView === 'page-editor'
  const onSearch = currentView === 'search'
  const rows = {
    journal,
    agenda: { ...agenda, select: agenda.active ? scrollViewToTop : agenda.select },
    pages: {
      id: PAGES_NAV_ITEM.id,
      icon: PAGES_NAV_ITEM.icon,
      label: t(PAGES_NAV_ITEM.labelKey),
      active: onPages,
      select: () => {
        // From the top of an open page the tap goes on to the list: nothing else on a phone
        // leads there in one step.
        if (!onPages || !scrollViewToTop()) setView('pages')
      },
    },
    search: {
      id: SEARCH_NAV_ITEM.id,
      icon: SEARCH_NAV_ITEM.icon,
      label: t(SEARCH_NAV_ITEM.labelKey),
      active: onSearch,
      // A scope pinned in the sheet wins over All pages.
      select: onSearch
        ? scrollViewToTop
        : () => useSearchSheetStore.getState().open$(getPinnedSearchScope() ?? 'all-pages'),
    },
  }

  return (
    <nav
      aria-label={t('phoneNav.label')}
      data-testid="phone-nav-bar"
      style={{ fontSize: `${nameSize}rem` }}
      // `invisible` takes a hidden bar out of the tab order and the accessibility tree too.
      className={cn(
        'fixed inset-x-0 bottom-0 z-30 flex h-[calc(var(--nav-bar-h)+var(--safe-area-bottom))] border-t bg-background pb-(--safe-area-bottom)',
        short && 'transition-[translate,visibility] duration-normal ease-smooth',
        !shown && 'invisible',
        !shown && short && 'translate-y-full',
      )}
    >
      <NavCell row={rows.journal} />
      <NavCell row={rows.agenda} />
      <button
        type="button"
        {...capturePressed}
        data-testid="phone-nav-capture"
        aria-label={t('quickCapture.openButton')}
        aria-haspopup="dialog"
        onClick={() => setQuickCaptureOpen(true)}
        className={CELL}
      >
        {/* The brand colour: one of the two marks that wear it. */}
        <span
          className={cn(
            'flex items-center justify-center rounded-full bg-brand text-brand-foreground group-data-pressed:bg-brand/80 group-focus-visible:ring-3 group-focus-visible:ring-ring',
            short ? 'size-10' : 'size-12',
          )}
        >
          <PenLine className="size-6" aria-hidden="true" />
        </span>
      </button>
      <NavCell row={rows.pages} />
      <NavCell row={rows.search} opensDialog={!onSearch} />
    </nav>
  )
}

export function PhoneNavBar(props: PhoneNavBarProps): React.ReactElement | null {
  const isTouch = useIsTouch()
  const phoneLayout = usePhoneLayout()
  return isTouch && phoneLayout ? <PhoneNavBarContent {...props} /> : null
}
