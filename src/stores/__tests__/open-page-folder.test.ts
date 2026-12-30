import { invoke } from '@tauri-apps/api/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makePageHeading } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { queryClient } from '@/lib/query-client'
import { useNavigationStore } from '@/stores/navigation'
import { openPageFolder } from '@/stores/open-page-folder'
import { selectPageFiltersForSpace, usePageBrowserFiltersStore } from '@/stores/pageBrowserFilters'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

const SPACE = 'SPACE_A'

const folderShown = () =>
  selectPageFiltersForSpace(usePageBrowserFiltersStore.getState(), SPACE).flatMap((f) =>
    f.type === 'PathGlob' && !f.exclude ? [f.pattern] : [],
  )

describe('openPageFolder', () => {
  beforeEach(() => {
    queryClient.clear()
    useSpaceStore.setState({ currentSpaceId: SPACE })
    usePageBrowserFiltersStore.setState({ filtersBySpace: {}, folder: null, nextAddId: 0 })
    useNavigationStore.setState({ currentView: 'page-editor', pendingPageBrowserFilter: null })
  })

  it('opens the page that has the path as its title', async () => {
    stubInvoke(vi.mocked(invoke), {
      list_all_pages_in_space: () => [
        makePageHeading({ id: 'OTHER', content: 'Work/Site/Plan' }),
        makePageHeading({ id: 'SITE', content: 'Work/Site' }),
      ],
      record_page_open: () => null,
    })
    const navigateToPage = vi.spyOn(useTabsStore.getState(), 'navigateToPage')

    await openPageFolder('Work/Site')

    expect(navigateToPage.mock.calls).toEqual([['SITE', 'Work/Site']])
    expect(folderShown()).toEqual([])
  })

  it('shows Pages at the folder when no page has that title, without the last search, until it is left', async () => {
    stubInvoke(vi.mocked(invoke), {
      list_all_pages_in_space: () => [makePageHeading({ id: 'PLAN', content: 'Work/Site/Plan' })],
    })

    await openPageFolder('Work/Site')

    expect(useNavigationStore.getState().currentView).toBe('pages')
    expect(useNavigationStore.getState().pendingPageBrowserFilter).toBe('')
    expect(folderShown()).toEqual(['Work/Site/*'])

    useNavigationStore.getState().setView('journal')
    expect(folderShown()).toEqual([])
  })

  it('shows the folder when the page list cannot be read', async () => {
    stubInvoke(vi.mocked(invoke), {
      list_all_pages_in_space: () => Promise.reject(new Error('unread')),
    })

    await openPageFolder('Work')

    expect(useNavigationStore.getState().currentView).toBe('pages')
    expect(folderShown()).toEqual(['Work/*'])
  })

  it('goes nowhere while no space is open', async () => {
    useSpaceStore.setState({ currentSpaceId: null })
    useNavigationStore.setState({ currentView: 'page-editor' })
    await openPageFolder('Work')
    expect(useNavigationStore.getState().currentView).toBe('page-editor')
  })
})
