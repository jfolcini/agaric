import { render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  PageBrowserCreateRow,
  useTypedDayPage,
} from '@/components/PageBrowser/PageBrowserCreateRow'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'

vi.mock('@/lib/bindings', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  commands: { getJournalPageByDate: vi.fn() },
}))

beforeEach(() => {
  queryClient.clear()
  vi.mocked(commands.getJournalPageByDate).mockReset()
})

describe('PageBrowserCreateRow', () => {
  it('opens the day typed', async () => {
    const onOpen = vi.fn()
    const { container } = render(
      <PageBrowserCreateRow
        name="2026-11-20"
        dayPage={{ id: 'DAY', content: '2026-11-20' }}
        onOpen={onOpen}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Open “Fri, Nov 20, 2026”' }))
    expect(onOpen.mock.calls).toEqual([['DAY', '2026-11-20']])
    expect(await axe(container)).toHaveNoViolations()
  })

  it('asks for a whole day only, and offers no day when the look-up fails', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    vi.mocked(commands.getJournalPageByDate).mockRejectedValue(new Error('locked'))
    const { result, rerender } = renderHook(({ typed }) => useTypedDayPage(typed, 'SPACE'), {
      initialProps: { typed: '2026-11' },
    })
    expect(commands.getJournalPageByDate).not.toHaveBeenCalled()

    rerender({ typed: '2026-11-20' })
    await waitFor(() => expect(warn).toHaveBeenCalledTimes(1))
    expect(result.current).toBeNull()
  })
})
