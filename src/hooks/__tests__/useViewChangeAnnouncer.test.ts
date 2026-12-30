/** useViewChangeAnnouncer — what is said once another place is on the screen. */

import { invoke } from '@tauri-apps/api/core'
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { useViewChangeAnnouncer } from '@/hooks/useViewChangeAnnouncer'
import { announce } from '@/lib/announcer'
import { i18n } from '@/lib/i18n'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))

const openPage = (id: string, title: string) => useTabsStore.getState().navigateToPage(id, title)

/** What `go` had the screen reader say. */
function said(go: () => void): string[] {
  vi.mocked(announce).mockClear()
  act(go)
  return vi.mocked(announce).mock.calls.map(([message]) => message)
}

beforeEach(() => {
  vi.mocked(invoke).mockImplementation(mockInvokeCommands({ record_page_open: () => null }))
  useSpaceStore.setState({ currentSpaceId: 'SPACE' })
  useNavigationStore.setState({ currentView: 'journal' })
  useJournalStore.getState().navigateToDate(new Date(2025, 0, 15), 'daily')
  useTabsStore.setState({ tabs: [{ id: '0', pageStack: [], label: '' }], activeTabIndex: 0 })
  useResolveStore.setState({ cache: new Map() })
  vi.clearAllMocks()
})

describe('useViewChangeAnnouncer', () => {
  it('says nothing on mount, nor for the place that is on the screen', () => {
    renderHook(() => useViewChangeAnnouncer())
    expect(announce).not.toHaveBeenCalled()
    expect(said(() => useNavigationStore.getState().setView('journal'))).toEqual([])
  })

  it('names a view', () => {
    renderHook(() => useViewChangeAnnouncer())
    expect(said(() => useNavigationStore.getState().setView('pages'))).toEqual([
      'Navigated to Pages',
    ])
  })

  it('names the day, week or month, and the journal’s other modes', () => {
    renderHook(() => useViewChangeAnnouncer())
    const { step, openMode } = useJournalStore.getState()
    expect(said(() => step(1))).toEqual(['Navigated to Thursday, January 16, 2025'])
    expect(said(() => openMode('monthly'))).toEqual(['Navigated to January 2025'])
    expect(said(() => openMode('weekly'))[0]).toMatch(/^Navigated to Jan 13\W+19, 2025$/)
    expect(said(() => openMode('stream'))).toEqual(['Navigated to Stream'])
    expect(said(() => openMode('agenda'))).toEqual(['Navigated to Agenda'])
  })

  it('names a page by its title now, once per page', () => {
    renderHook(() => useViewChangeAnnouncer())
    expect(said(() => openPage('A', 'Alpha'))).toEqual(['Navigated to Alpha'])
    expect(said(() => openPage('B', 'Bravo'))).toEqual(['Navigated to Bravo'])
    act(() => useResolveStore.getState().set('A', 'Alpha renamed', false))
    expect(said(() => useTabsStore.getState().goBack())).toEqual(['Navigated to Alpha renamed'])
  })

  it('says nothing for a change of space', () => {
    renderHook(() => useViewChangeAnnouncer())
    expect(
      said(() => {
        useNavigationStore.setState({ currentView: 'pages' })
        useSpaceStore.setState({ currentSpaceId: 'OTHER' })
      }),
    ).toEqual([])
  })

  it('speaks the language of the moment, and not for a change of it', async () => {
    const original = i18n.language
    try {
      renderHook(() => useViewChangeAnnouncer())
      i18n.addResourceBundle('qa', 'translation', {
        'announce.navigatedTo': 'QA {{view}}',
        'sidebar.pages': 'QA pages',
      })
      await act(async () => {
        await i18n.changeLanguage('qa')
      })
      expect(announce).not.toHaveBeenCalled()
      expect(said(() => useNavigationStore.getState().setView('pages'))).toEqual(['QA QA pages'])
    } finally {
      await act(async () => {
        await i18n.changeLanguage(original)
      })
      i18n.removeResourceBundle('qa', 'translation')
    }
  })
})
