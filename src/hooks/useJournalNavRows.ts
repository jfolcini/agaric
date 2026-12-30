/**
 * The two ways into the journal that the sidebar and the phone's bottom bar list: Journal, which
 * always opens a dated mode, from the Agenda the one it was opened from, and, pressed again there,
 * goes to today; and Agenda, one tap from anywhere.
 */

import { CheckSquare } from 'lucide-react'
import type { ElementType } from 'react'
import { useTranslation } from 'react-i18next'

import { JOURNAL_NAV_ITEM } from '@/lib/nav-items'
import { scrollViewToTop } from '@/lib/scroll-view-to-top'
import { activeSpaceKey } from '@/stores/active-space'
import { useJournalStore } from '@/stores/journal'
import type { View } from '@/types/view'

export interface NavRow {
  id: string
  icon: ElementType
  label: string
  active: boolean
  select: () => void
}

export function useJournalNavRows(
  currentView: View,
  onSelectView: (view: Exclude<View, 'page-editor'>) => void,
): [journal: NavRow, agenda: NavRow] {
  const { t } = useTranslation()
  const mode = useJournalStore((s) => s.mode)
  const setMode = useJournalStore((s) => s.setMode)
  const goToToday = useJournalStore((s) => s.goToToday)
  const onAgenda = mode === 'agenda'
  const onJournal = currentView === 'journal' && !onAgenda
  return [
    {
      id: 'journal',
      icon: JOURNAL_NAV_ITEM.icon,
      label: t(JOURNAL_NAV_ITEM.labelKey),
      active: onJournal,
      select: () => {
        if (onJournal) {
          scrollViewToTop()
          goToToday()
          return
        }
        if (onAgenda) {
          const { modeBeforeAgendaBySpace } = useJournalStore.getState()
          setMode(modeBeforeAgendaBySpace[activeSpaceKey()] ?? 'daily')
        }
        onSelectView('journal')
      },
    },
    {
      id: 'agenda',
      icon: CheckSquare,
      label: t('journal.agendaTab'),
      active: currentView === 'journal' && onAgenda,
      select: () => {
        setMode('agenda')
        onSelectView('journal')
      },
    },
  ]
}
