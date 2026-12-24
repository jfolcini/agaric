import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { TasksBesideContext } from '@/components/agenda/ColumnScrollArea'
import { DayPicture } from '@/components/journal/DayPicture'
import {
  ViewHeaderOutletProvider,
  ViewHeaderOutletSlot,
} from '@/components/layout/ViewHeaderOutlet'
import { __resetThemeStoreForTests } from '@/hooks/useTheme'
import { drawFlyAgaricCap } from '@/lib/fly-agaric-cap'
import { drawFoxfire } from '@/lib/foxfire'
import { drawSporePrint } from '@/lib/spore-print'

const window_ = vi.hoisted(() => ({ touch: false, phone: false, paneWidth: 1100 }))

vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => window_.touch }))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => window_.phone }))
vi.mock('@/hooks/usePaneAtLeast', () => ({
  usePaneAtLeast: (width: number) => window_.paneWidth >= width,
}))
vi.mock('@/components/editor/useLazyRovingEditor', () => ({
  scheduleIdle: (draw: () => void) => {
    const id = setTimeout(draw)
    return () => clearTimeout(id)
  },
}))
vi.mock('@/lib/spore-print', () => ({ drawSporePrint: vi.fn() }))
vi.mock('@/lib/fly-agaric-cap', () => ({ drawFlyAgaricCap: vi.fn() }))
vi.mock('@/lib/foxfire', () => ({ drawFoxfire: vi.fn() }))

const drawn = vi.mocked(drawSporePrint)
const box = () => document.querySelector<HTMLElement>('[data-day-picture]')

const outlet = () => document.querySelector('[data-testid="view-header-outlet"]')

const inApp = (props: React.ComponentProps<typeof DayPicture>, tasksBeside = false) => (
  <ViewHeaderOutletProvider>
    <ViewHeaderOutletSlot />
    <TasksBesideContext.Provider value={tasksBeside}>
      <DayPicture key={props.date} {...props} />
    </TasksBesideContext.Provider>
  </ViewHeaderOutletProvider>
)

function show(
  date: string,
  props: Partial<React.ComponentProps<typeof DayPicture>> = {},
  tasksBeside = false,
) {
  const view = render(inApp({ date, previewsTemplate: false, ...props }, tasksBeside))
  act(() => {
    vi.runAllTimers()
  })
  return view
}

beforeEach(() => {
  vi.useFakeTimers()
  drawn.mockClear()
  Object.assign(window_, { touch: false, phone: false, paneWidth: 1100 })
  localStorage.clear()
  localStorage.setItem('agaric:look', 'spore')
  localStorage.setItem('theme-preference', 'light')
  __resetThemeStoreForTests()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    scale: vi.fn(),
  } as unknown as CanvasRenderingContext2D as never)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('DayPicture (#7594)', () => {
  it('hangs from the day’s heading beside the notes, drawn at two pixels to one after they paint', async () => {
    render(inApp({ date: '2026-11-01', previewsTemplate: false }))
    expect(drawn).not.toHaveBeenCalled()
    act(() => {
      vi.runAllTimers()
    })
    expect(outlet()).not.toBeNull()
    expect(box()?.parentElement).toBe(outlet())
    expect(box()).toHaveAttribute('data-day-picture', 'notes')
    expect(box()).toHaveAttribute('aria-hidden', 'true')
    const canvas = box()?.querySelector('canvas')
    expect([canvas?.width, canvas?.style.width]).toEqual([480, '240px'])
    expect(drawn).toHaveBeenCalledTimes(1)
    expect(drawn.mock.calls[0]?.[1]).toMatchObject({
      date: '2026-11-01',
      dark: false,
      print: { radius: 164, strength: 0.95 },
    })
    vi.useRealTimers()
    expect(await axe(document.body)).toHaveNoViolations()
  })

  it.each([
    ['small', 854],
    ['medium', 936],
    ['large', 1018],
  ])(
    'needs 140 px free beside the notes, whose column follows their text size: %s',
    (size, pane) => {
      localStorage.setItem('agaric-font-size', size)
      window_.paneWidth = pane - 1
      show('2026-11-02')
      expect(box()).toBeNull()
      window_.paneWidth = pane
      show('2026-11-02')
      expect(box()).toHaveAttribute('data-day-picture', 'notes')
    },
  )

  it('stands behind the head of the tasks where they are beside the notes', () => {
    show('2026-11-03', {}, true)
    expect(box()).toHaveAttribute('data-day-picture', 'tasks')
  })

  describe('the fade, which starts at the head of the tasks', () => {
    let headTop: number
    let resized: () => void
    const fade = () => box()?.style.getPropertyValue('--tasks-head')
    beforeEach(() => {
      headTop = 230
      // The app's boxes around the day.
      const pane = document.createElement('div')
      pane.innerHTML = '<div id="main-content"><div data-testid="day-tasks"></div></div>'
      document.body.append(pane)
      onTestFinished(() => pane.remove())
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: Element,
      ) {
        return new DOMRect(0, this === pane ? 100 : headTop, 10, 10)
      })
      vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
        this: HTMLElement,
      ) {
        return this === pane ? 60 : 10
      })
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(callback: () => void) {
            resized = callback
          }
          observe() {}
          disconnect() {}
        },
      )
    })
    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it('is as far below the heading as they are, also once they moved', () => {
      show('2026-11-03', {}, true)
      expect(fade()).toBe('180px')
      headTop = 250
      resized()
      expect(fade()).toBe('200px')
    })

    it('is not there beside the notes, nor in Plain', () => {
      const { unmount } = show('2026-11-03')
      expect(box()).toHaveAttribute('data-day-picture', 'notes')
      expect(fade()).toBe('')
      unmount()
      localStorage.setItem('agaric:look', 'plain')
      __resetThemeStoreForTests()
      show('2026-11-03', {}, true)
      expect(box()).toBeNull()
    })
  })

  it('scrolls with the notes on a phone, and leaves a template’s preview alone', () => {
    Object.assign(window_, { touch: true, phone: true, paneWidth: 412 })
    const { container, unmount } = show('2026-11-04')
    expect(box()).toHaveAttribute('data-day-picture', 'phone')
    expect(container).toContainElement(box())
    unmount()
    show('2026-11-04', { previewsTemplate: true })
    expect(box()).toBeNull()
  })

  it('has none in Plain, nor in a narrow window with a mouse', () => {
    Object.assign(window_, { phone: true, paneWidth: 412 })
    show('2026-11-05')
    expect(box()).toBeNull()
    Object.assign(window_, { phone: false, paneWidth: 1100 })
    localStorage.setItem('agaric:look', 'plain')
    show('2026-11-05')
    expect(box()).toBeNull()
  })

  it('draws a day once per light and dark, and keeps the last six', () => {
    const visit = (date: string) => show(date).unmount()
    for (const day of ['06', '07', '08', '09', '10', '11', '06']) visit(`2026-11-${day}`)
    expect(drawn).toHaveBeenCalledTimes(6)
    visit('2026-11-12')
    // The 7th was seen longest ago, as the 6th was seen again.
    visit('2026-11-06')
    expect(drawn).toHaveBeenCalledTimes(7)
    visit('2026-11-07')
    expect(drawn).toHaveBeenCalledTimes(8)

    localStorage.setItem('theme-preference', 'dark')
    __resetThemeStoreForTests()
    show('2026-11-07')
    expect(drawn).toHaveBeenCalledTimes(9)
    expect(drawn.mock.calls[8]?.[1]).toMatchObject({ dark: true, print: { strength: 0.86 } })
  })

  it.each([
    { look: 'fly-agaric', draw: drawFlyAgaricCap },
    { look: 'foxfire', draw: drawFoxfire },
  ])('is the cap or the stand in $look, in the place it has there', ({ look, draw }) => {
    localStorage.setItem('agaric:look', look)
    __resetThemeStoreForTests()
    show('2026-11-13', {}, true)
    expect(drawn).not.toHaveBeenCalled()
    expect(draw).toHaveBeenCalledTimes(1)
    expect(vi.mocked(draw).mock.calls[0]?.[1]).toMatchObject({
      date: '2026-11-13',
      cap: { radius: 138 },
      stand: { left: 104, right: 260 },
    })
  })
})
