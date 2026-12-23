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
import { useTranslation } from 'react-i18next'

import { usePinnedToolbarShown } from '@/components/FormattingToolbar/pinned-toolbar'
import { useIsTouch } from '@/hooks/useIsTouch'
import { type NavRow, useJournalNavRows } from '@/hooks/useJournalNavRows'
import { useIsShortScreen, usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useScrolledUp } from '@/hooks/useScrolledUp'
import { useTyping } from '@/hooks/useTyping'
import { PAGES_NAV_ITEM, SEARCH_NAV_ITEM } from '@/lib/nav-items'
import { getPinnedSearchScope } from '@/lib/pinned-search-scope'
import { cn } from '@/lib/utils'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { useSearchSheetStore } from '@/stores/useSearchSheetStore'

/** The view's scroller and the lists that scroll inside it (Pages, Agenda, Search). */
const SCROLLERS =
  '#main-content, #main-content [data-slot="scroll-area-viewport"], #main-content .overflow-y-auto'

/** Scrolls the view to its top; false when it was there. */
function scrollViewToTop(): boolean {
  const scrolled = [...document.querySelectorAll(SCROLLERS)].filter((el) => el.scrollTop > 0)
  for (const el of scrolled) el.scrollTop = 0
  return scrolled.length > 0
}

const CELL = 'group flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 outline-none'

function NavCell({
  row: { id, icon: Icon, label, active, select },
  opensDialog = false,
}: {
  row: NavRow
  opensDialog?: boolean
}): React.ReactElement {
  const short = useIsShortScreen()
  return (
    <button
      type="button"
      data-testid={`phone-nav-${id}`}
      aria-current={active ? 'page' : undefined}
      aria-haspopup={opensDialog ? 'dialog' : undefined}
      onClick={select}
      className={cn(CELL, active ? 'font-medium text-foreground' : 'text-muted-foreground')}
    >
      <span
        className={cn(
          'flex h-7 w-14 items-center justify-center rounded-md group-focus-visible:ring-3 group-focus-visible:ring-ring group-active:bg-accent',
          active && 'bg-accent',
        )}
      >
        <Icon className="size-6" aria-hidden="true" />
      </span>
      <span className={short ? 'sr-only' : 'max-w-full truncate text-xs leading-4'}>{label}</span>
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
  const toolbarPinned = usePinnedToolbarShown()
  const currentView = useNavigationStore((s) => s.currentView)
  const setView = useNavigationStore((s) => s.setView)
  const [journal, agenda] = useJournalNavRows(currentView, setView)
  const shown = !typing && !toolbarPinned && (scrolledUp || !short)

  const onPages = currentView === 'pages' || currentView === 'page-editor'
  const onSearch = currentView === 'search'
  const rows = {
    journal: {
      ...journal,
      select: () => {
        if (!journal.active) return journal.select()
        scrollViewToTop()
        useJournalStore.getState().goToToday()
      },
    },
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
      // `invisible` takes a hidden bar out of the tab order and the accessibility tree too.
      className={cn(
        'fixed inset-x-0 bottom-0 z-30 flex h-[calc(var(--phone-nav-h)+var(--safe-area-bottom))] border-t bg-background pb-(--safe-area-bottom)',
        short && 'transition-[translate,visibility] duration-normal ease-smooth',
        !shown && 'invisible',
        !shown && short && 'translate-y-full',
      )}
    >
      <NavCell row={rows.journal} />
      <NavCell row={rows.agenda} />
      <button
        type="button"
        data-testid="phone-nav-capture"
        aria-label={t('quickCapture.openButton')}
        aria-haspopup="dialog"
        onClick={() => setQuickCaptureOpen(true)}
        className={CELL}
      >
        {/* Brand red: one of the two marks that wear it. */}
        <span
          className={cn(
            'flex items-center justify-center rounded-full bg-brand text-brand-foreground group-active:bg-brand/80 group-focus-visible:ring-3 group-focus-visible:ring-ring',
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
