/**
 * useOpenDayOnClick: a click opens the day, and the presses that open a page
 * elsewhere (middle button, Ctrl, Shift) open the day's page there.
 */

import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const openPage = vi.hoisted(() => vi.fn())
const openBehind = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/useOpenInBackgroundTab', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useOpenInBackgroundTab')>()),
  useOpenPageOnClick: () => openPage,
  useOpenInBackgroundTab: () => openBehind,
}))

import { useOpenDayOnClick } from '@/hooks/useOpenDayOnClick'

const open = vi.fn()
function Day({ pageId }: { pageId: string | null }) {
  return (
    <button type="button" {...useOpenDayOnClick({ pageId, dateStr: '2025-01-15' }, open)}>
      15
    </button>
  )
}
const day = () => screen.getByRole('button')
const middle = { button: 1 }

describe('useOpenDayOnClick', () => {
  beforeEach(() => vi.clearAllMocks())

  it('opens the day on a click, and its page elsewhere with Ctrl, Cmd, Shift or the middle button', () => {
    render(<Day pageId="PAGE" />)
    fireEvent.click(day())
    expect(open).toHaveBeenCalledOnce()
    for (const key of ['ctrlKey', 'metaKey', 'shiftKey']) fireEvent.click(day(), { [key]: true })
    expect(openPage.mock.calls.map(([, ...page]) => page)).toEqual(
      Array.from({ length: 3 }, () => ['PAGE', '2025-01-15']),
    )
    fireEvent(day(), new MouseEvent('auxclick', { bubbles: true, ...middle }))
    expect(openBehind).toHaveBeenCalledExactlyOnceWith('PAGE', '2025-01-15')
    expect(open).toHaveBeenCalledOnce()
  })

  it('opens a day with no page where it is, and nothing with the middle button', () => {
    render(<Day pageId={null} />)
    fireEvent.click(day(), { ctrlKey: true })
    fireEvent(day(), new MouseEvent('auxclick', { bubbles: true, ...middle }))
    expect(open).toHaveBeenCalledOnce()
    expect(openPage).not.toHaveBeenCalled()
    expect(openBehind).not.toHaveBeenCalled()
  })
})
