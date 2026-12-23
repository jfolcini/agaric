/** The direction the view was last scrolled in, for a bar that slides away. */

import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { useScrolledUp } from '@/hooks/useScrolledUp'

function Probe(): React.ReactElement {
  return (
    <>
      <output>{useScrolledUp() ? 'up' : 'down'}</output>
      <div id="main-content">
        <div data-testid="scroller" />
      </div>
      <div data-testid="popup-list" />
    </>
  )
}

function scrollTo(testId: string, top: number): void {
  const el = screen.getByTestId(testId)
  act(() => {
    el.scrollTop = top
    el.dispatchEvent(new Event('scroll'))
  })
}

const direction = () => screen.getByRole('status').textContent

let unmount: () => void
beforeEach(() => {
  ;({ unmount } = render(<Probe />))
})

describe('useScrolledUp', () => {
  it('is down after a scroll down, and up after a scroll up', () => {
    fireEvent.touchStart(screen.getByTestId('scroller'))
    scrollTo('scroller', 200)
    expect(direction()).toBe('down')
    // Jitter under the slop changes nothing, a scroll of just the slop does.
    scrollTo('scroller', 193)
    expect(direction()).toBe('down')
    scrollTo('scroller', 192)
    expect(direction()).toBe('up')
  })

  it('counts a touch that a control in the view keeps to itself', () => {
    const scroller = screen.getByTestId('scroller')
    scroller.addEventListener('touchstart', (e) => e.stopPropagation())
    fireEvent.touchStart(scroller)
    scrollTo('scroller', 200)
    expect(direction()).toBe('down')
  })

  // A restore lands in steps as the view's content loads (68 px, then 108 px on
  // the real backend), so no step may read as a scroll down.
  it('takes a scroll restore, in however many steps, for no scroll at all', () => {
    scrollTo('scroller', 68)
    scrollTo('scroller', 108)
    expect(direction()).toBe('up')
    fireEvent.wheel(screen.getByTestId('scroller'))
    // Counted from where the restore left it.
    scrollTo('scroller', 104)
    expect(direction()).toBe('up')
    scrollTo('scroller', 400)
    expect(direction()).toBe('down')
  })

  it("takes a scroll down that a tap led to for the app's, and one up for a way back", () => {
    const scroller = screen.getByTestId('scroller')
    // A row that keeps its click to itself, too.
    scroller.addEventListener('click', (e) => e.stopPropagation())
    const tap = () => {
      fireEvent.touchStart(scroller)
      fireEvent.click(scroller)
    }
    tap()
    scrollTo('scroller', 200)
    expect(direction()).toBe('up')
    fireEvent.touchStart(scroller)
    scrollTo('scroller', 400)
    expect(direction()).toBe('down')
    tap()
    scrollTo('scroller', 0)
    expect(direction()).toBe('up')
  })

  it("ignores a popup's list outside the view's content", () => {
    fireEvent.touchStart(screen.getByTestId('popup-list'))
    scrollTo('popup-list', 144)
    expect(direction()).toBe('up')
  })

  it('stops listening once the bar is gone', () => {
    unmount()
    const removed = vi.spyOn(document, 'removeEventListener')
    const added = vi.spyOn(document, 'addEventListener')
    onTestFinished(() => {
      vi.restoreAllMocks()
    })
    const listeners = (calls: typeof added.mock.calls) =>
      calls.map(
        ([type, , options]) => `${type} ${String((options as { capture?: boolean })?.capture)}`,
      )

    render(<Probe />).unmount()

    expect(listeners(removed.mock.calls)).toEqual(listeners(added.mock.calls))
  })
})
