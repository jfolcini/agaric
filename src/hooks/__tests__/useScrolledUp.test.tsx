/** The direction the view was last scrolled in, for a bar that slides away. */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'

import { listenersLeftBy } from '@/__tests__/helpers/listeners'
import { useScrolledUp, useScrollPast } from '@/hooks/useScrolledUp'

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

describe('useScrolledUp', () => {
  beforeEach(() => {
    render(<Probe />)
  })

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
    expect(listenersLeftBy(document, () => render(<Probe />).unmount())).toEqual([])
  })
})

describe('useScrollPast', () => {
  function Row(): React.ReactElement {
    const row = useRef<HTMLDivElement>(null)
    return (
      <>
        <output>{useScrollPast(row)}</output>
        <div
          ref={(el) => {
            row.current = el
            if (el) Object.defineProperty(el, 'offsetHeight', { value: 37 })
          }}
        />
        <div id="main-content" data-testid="main">
          <div data-testid="list" />
        </div>
      </>
    )
  }

  const wheelTo = (testId: string, top: number) => {
    fireEvent.wheel(screen.getByTestId(testId))
    scrollTo(testId, top)
  }

  beforeEach(() => {
    render(<Row />)
  })

  it("is at the top until the row's own height has scrolled by, whoever scrolls", () => {
    wheelTo('main', 37)
    expect(direction()).toBe('top')
    wheelTo('main', 45)
    expect(direction()).toBe('down')
    // Jitter under the slop has no direction.
    wheelTo('main', 47)
    expect(direction()).toBe('down')
    wheelTo('main', 400)
    wheelTo('main', 392)
    expect(direction()).toBe('up')
    wheelTo('main', 400)
    fireEvent.click(document.body)
    scrollTo('main', 37)
    expect(direction()).toBe('top')
  })

  it("keeps its answer through the app's own scrolls", () => {
    scrollTo('main', 500)
    expect(direction()).toBe('up')
    wheelTo('main', 600)
    fireEvent.click(document.body)
    scrollTo('main', 200)
    expect(direction()).toBe('down')
  })

  it('leaves out a list with its own scroller', () => {
    wheelTo('list', 300)
    expect(direction()).toBe('top')
  })

  it.each([
    ...['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].map((key) => [
      key,
      'down',
    ]),
    // Enter in Find in page goes to a match.
    ['Enter', 'up'],
  ])('after the key %j a scroll down reads as %s', (key, expected) => {
    fireEvent.keyDown(document.body, { key })
    scrollTo('main', 300)
    expect(direction()).toBe(expected)
  })

  it.each([
    ['the main button, which drags the scrollbar', 0, 'down'],
    ["a mouse's own Back button", 3, 'up'],
  ])('after %s a scroll down reads as such', (_, button, expected) => {
    fireEvent.pointerDown(document.body, { button })
    scrollTo('main', 300)
    expect(direction()).toBe(expected)
  })

  // The row draws nothing in Settings, and the hook goes on listening.
  it('is past a row that is not drawn at the first scroll', () => {
    cleanup()
    function NoRow() {
      return (
        <>
          <output>{useScrollPast({ current: null })}</output>
          <div id="main-content" data-testid="main" />
        </>
      )
    }
    render(<NoRow />)
    wheelTo('main', 45)
    expect(direction()).toBe('down')
  })
})
