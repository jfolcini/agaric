import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { usePageRefs } from '@/components/SearchPanel/usePageRefs'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { notifyPageAdded } from '@/lib/name-change-bus'
import { queryClient } from '@/lib/query-client'

const PAGE = '01HZPAGE0000000000000000AA'
const TITLES = ['Ursula', 'Nobody']

describe('usePageRefs', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    queryClient.clear()
  })

  it('maps the titles a page has to its id', async () => {
    vi.spyOn(commands, 'resolvePageTitle').mockImplementation(async (title) => ({
      status: 'ok',
      data: { title, page_id: title === 'Ursula' ? PAGE : null },
    }))
    const { result } = renderHook(() => usePageRefs(TITLES, 'SPACE_A'))
    expect(result.current.pending).toBe(true)
    await waitFor(() => expect(result.current.pending).toBe(false))
    expect(result.current.pages).toEqual(new Map([['Ursula', PAGE]]))
  })

  it('looks up the titles a changed query names', async () => {
    vi.spyOn(commands, 'resolvePageTitle').mockImplementation(async (title) => ({
      status: 'ok',
      data: { title, page_id: `id of ${title}` },
    }))
    const { result, rerender } = renderHook(({ titles }) => usePageRefs(titles, 'SPACE_A'), {
      initialProps: { titles: ['Ursula'] },
    })
    await waitFor(() => expect(result.current.pages.get('Ursula')).toBe('id of Ursula'))
    rerender({ titles: ['Octavia'] })
    await waitFor(() =>
      expect(result.current.pages).toEqual(new Map([['Octavia', 'id of Octavia']])),
    )
  })

  it('finds a page added since, and leaves the other queries alone', async () => {
    let id: string | null = null
    vi.spyOn(commands, 'resolvePageTitle').mockImplementation(async (title) => ({
      status: 'ok',
      data: { title, page_id: id },
    }))
    queryClient.setQueryData(['anotherQuery'], 1)
    const { result } = renderHook(() => usePageRefs(['Ursula'], 'SPACE_A'))
    await waitFor(() => expect(result.current.pending).toBe(false))
    expect(result.current.pages).toEqual(new Map())

    id = PAGE
    act(() => notifyPageAdded(PAGE, 'Ursula', 'SPACE_A'))
    await waitFor(() => expect(result.current.pages).toEqual(new Map([['Ursula', PAGE]])))
    expect(queryClient.getQueryState(['anotherQuery'])?.isInvalidated).toBe(false)
  })

  it('holds no search and looks nothing up without a space', () => {
    const resolve = vi.spyOn(commands, 'resolvePageTitle')
    const { result } = renderHook(() => usePageRefs(TITLES, null))
    expect(result.current).toEqual({ pages: new Map(), pending: false })
    expect(resolve).not.toHaveBeenCalled()
  })

  it('logs a failed lookup and leaves its titles unknown', async () => {
    const failure = new Error('transport failed')
    vi.spyOn(commands, 'resolvePageTitle').mockRejectedValue(failure)
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const { result } = renderHook(() => usePageRefs(TITLES, 'SPACE_A'))
    await waitFor(() => expect(result.current.pending).toBe(false))
    expect(result.current.pages).toEqual(new Map())
    expect(warn).toHaveBeenCalledWith(
      'SearchPanel',
      'page resolution failed',
      { spaceId: 'SPACE_A' },
      failure,
    )
  })
})
