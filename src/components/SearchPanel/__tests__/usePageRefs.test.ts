import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { usePageRefs } from '@/components/SearchPanel/usePageRefs'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'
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
