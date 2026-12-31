import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { goToToday } from '@/hooks/go-to-today'
import { useJournalStore } from '@/stores/journal'

describe('goToToday', () => {
  const today = new Date(2026, 5, 10, 12)

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(today)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(['agenda', 'stream'] as const)('%s switches to daily on today', (mode) => {
    useJournalStore.setState({ mode })
    goToToday()

    const state = useJournalStore.getState()
    expect(state.mode).toBe('daily')
    expect(state.currentDate).toEqual(today)
    expect(state.scrollToDate).toBeNull()
    expect(state.caretInBlankToday).toBe(true)
  })

  it.each([
    ['weekly', new Date(2026, 5, 8)],
    ['monthly', new Date(2026, 5, 30)],
  ] as const)('%s with today in it goes on to the day', (mode, currentDate) => {
    useJournalStore.setState({ mode, currentDate })
    goToToday()

    const state = useJournalStore.getState()
    expect(state.mode).toBe('daily')
    expect(state.currentDate).toEqual(today)
    expect(state.caretInBlankToday).toBe(true)
  })

  // The pane is from 50 to 650 px, and the name 30 px high.
  it.each([
    [20, 0, 'weekly'],
    [50, 0, 'daily'],
    [600, 0, 'daily'],
    [630, 0, 'weekly'],
    [500, 100, 'daily'],
    [530, 100, 'weekly'],
  ])(
    "in today's week, its name %i px down over a bar of %i px, Today leaves %s",
    (top, bar, mode) => {
      const rect = (el: Element, box: Partial<DOMRect>) => {
        el.getBoundingClientRect = () => box as DOMRect
      }
      document.body.innerHTML =
        '<main data-slot="main-content"><section id="journal-2026-06-10"><h2></h2></section></main>'
      const pane = document.querySelector('main') as HTMLElement
      pane.style.scrollPaddingBottom = `${bar}px`
      rect(pane, { top: 50, bottom: 650 })
      rect(document.querySelector('h2') as Element, { top, bottom: top + 30 })
      useJournalStore.setState({ mode: 'weekly', currentDate: today })
      goToToday()
      document.body.replaceChildren()

      const state = useJournalStore.getState()
      expect(state.mode).toBe(mode)
      expect(state.scrollToDate).toBe(mode === 'weekly' ? '2026-06-10' : null)
    },
  )

  it.each([
    ['weekly', new Date(2026, 5, 7)],
    ['monthly', new Date(2026, 4, 31)],
  ] as const)('%s elsewhere keeps the mode and scrolls to today', (mode, currentDate) => {
    useJournalStore.setState({ mode, currentDate })
    goToToday()

    const state = useJournalStore.getState()
    expect(state.mode).toBe(mode)
    expect(state.currentDate).toEqual(today)
    expect(state.scrollToDate).toBe('2026-06-10')
    expect(state.caretInBlankToday).toBe(false)
  })

  it('daily only sets the date', () => {
    goToToday()

    const state = useJournalStore.getState()
    expect(state.mode).toBe('daily')
    expect(state.currentDate).toEqual(today)
    expect(state.scrollToDate).toBeNull()
    expect(state.caretInBlankToday).toBe(true)
  })
})
