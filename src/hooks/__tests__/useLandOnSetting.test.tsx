import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SettingRow } from '@/components/ui/setting-row'
import { type SettingLanding, useLandOnSetting } from '@/hooks/useLandOnSetting'

let resized: (() => void) | null = null
const scrolled = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly callback: () => void
      constructor(callback: () => void) {
        this.callback = callback
      }
      observe() {
        resized = this.callback
      }
      disconnect() {
        resized = null
      }
    },
  )
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (
    this: Element,
    options,
  ) {
    scrolled(this, options)
  })
})
afterEach(() => {
  scrolled.mockClear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const THEME: SettingLanding = { tab: 'appearance', label: 'Theme' }

function Section({ landing, rows }: { landing: SettingLanding | null; rows: string[] }) {
  useLandOnSetting(landing)
  return (
    <>
      <h2 id="settings-section-title" tabIndex={-1}>
        Appearance
      </h2>
      <div id="settings-panel-appearance">
        {rows.map((label) => (
          <SettingRow key={label} label={label} description={`About ${label}`}>
            <button type="button">change</button>
          </SettingRow>
        ))}
      </div>
    </>
  )
}

const rowOf = (label: string) => screen.getByText(label).closest('[data-slot="setting-row"]')

describe('useLandOnSetting', () => {
  it('scrolls to the row, focuses it and tints it for a moment', () => {
    render(<Section landing={THEME} rows={['Zoom', 'Theme']} />)

    expect(scrolled.mock.calls).toEqual([[rowOf('Theme'), { block: 'center' }]])
    expect(rowOf('Theme')).toHaveFocus()
    // Out of the Tab order.
    expect(rowOf('Theme')).toHaveAttribute('tabindex', '-1')
    expect(rowOf('Theme')).toHaveAttribute('data-landed')
    expect(rowOf('Zoom')).not.toHaveAttribute('data-landed')

    act(() => {
      vi.advanceTimersByTime(1999)
    })
    expect(rowOf('Theme')).toHaveAttribute('data-landed')
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(rowOf('Theme')).not.toHaveAttribute('data-landed')
    expect(resized).toBeNull()
  })

  it('holds the title until a late row is there, and follows it while others push it on', () => {
    const { rerender } = render(<Section landing={THEME} rows={['Zoom']} />)
    expect(screen.getByRole('heading')).toHaveFocus()
    expect(scrolled).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(4000)
    })
    rerender(<Section landing={THEME} rows={['Zoom', 'Theme']} />)
    act(() => {
      resized?.()
    })
    expect(rowOf('Theme')).toHaveFocus()

    act(() => {
      screen.getAllByRole('button')[1]?.focus()
    })
    rerender(<Section landing={THEME} rows={['Zoom', 'Motion', 'Theme']} />)
    act(() => {
      resized?.()
    })
    expect(scrolled).toHaveBeenCalledTimes(2)
    expect(scrolled).toHaveBeenLastCalledWith(rowOf('Theme'), { block: 'center' })
    // Scrolled again, but the focus the user moved on stays theirs.
    expect(rowOf('Theme')).not.toHaveFocus()

    // The tint, and the watch on the rows, get their whole time, past the wait for the row.
    act(() => {
      vi.advanceTimersByTime(1999)
    })
    expect(rowOf('Theme')).toHaveAttribute('data-landed')
    expect(resized).not.toBeNull()
  })

  it('stops waiting for a row that never comes', () => {
    render(<Section landing={THEME} rows={['Zoom']} />)
    act(() => {
      vi.advanceTimersByTime(4999)
    })
    expect(resized).not.toBeNull()
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(resized).toBeNull()
  })

  it('a section itself keeps the focus on its title; without a landing nothing moves', () => {
    const { rerender } = render(<Section landing={null} rows={['Theme']} />)
    expect(document.body).toHaveFocus()

    rerender(<Section landing={{ tab: 'appearance', label: 'Appearance' }} rows={['Theme']} />)
    expect(screen.getByRole('heading')).toHaveFocus()
    expect(scrolled).not.toHaveBeenCalled()
  })

  it('the next landing takes the tint off the last', () => {
    const { rerender } = render(<Section landing={THEME} rows={['Zoom', 'Theme']} />)
    rerender(<Section landing={{ tab: 'appearance', label: 'Zoom' }} rows={['Zoom', 'Theme']} />)
    expect(rowOf('Theme')).not.toHaveAttribute('data-landed')
    expect(rowOf('Zoom')).toHaveAttribute('data-landed')
  })

  it('tints a row landed on again for its whole time', () => {
    const { rerender } = render(<Section landing={THEME} rows={['Theme']} />)
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    rerender(<Section landing={{ ...THEME }} rows={['Theme']} />)
    act(() => {
      vi.advanceTimersByTime(1999)
    })
    expect(rowOf('Theme')).toHaveAttribute('data-landed')
  })
})
