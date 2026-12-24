/**
 * PageBar — when a page's name and actions are in the top bar. Where they stand and what they make
 * room for is measured in `e2e/page-title-scrolls.spec.ts` and `e2e/phone-top-bar.spec.ts`.
 */

import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  PageActions,
  PageActionsRoom,
  PageBar,
  usePageActionsPlace,
} from '@/components/layout/PageBar'
import { t } from '@/lib/i18n'
import { pageIconsQueryKey } from '@/lib/page-icons'
import { queryClient } from '@/lib/query-client'
import { useNavigationStore } from '@/stores/navigation'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useInPageFindStore } from '@/stores/useInPageFindStore'

let touch = false
let phone = false
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => touch }))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => phone }))

const TARGET = '01HZ0000000000000000000001'
let report: (...shown: boolean[]) => void
let observed: Element[]

beforeEach(() => {
  observed = []
  touch = false
  phone = false
  useInPageFindStore.setState({ open: false })
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: IntersectionObserverCallback) {
        report = (...shown) =>
          act(() =>
            callback(
              shown.map((isIntersecting) => ({ isIntersecting })) as IntersectionObserverEntry[],
              this as unknown as IntersectionObserver,
            ),
          )
      }
      observe(el: Element) {
        observed.push(el)
      }
      disconnect() {
        observed = []
      }
    },
  )
})
afterEach(() => vi.unstubAllGlobals())

const name = () => screen.getByTestId('page-bar-name')
const titleRow = document.createElement('div')

/** A page as `PageHeader` lays it out: the bar, and the title's row with the actions or their room. */
function Page({ text = 'Projects', menuOpen = false }: { text?: string; menuOpen?: boolean }) {
  const place = usePageActionsPlace(titleRow)
  const actions = (
    <PageActions place={place} menuOpen={menuOpen}>
      <button type="button" onClick={() => place.hold(true)}>
        Hold
      </button>
      <button type="button" onClick={() => place.hold(false)}>
        Let go
      </button>
    </PageActions>
  )
  return (
    <>
      <div data-testid="bar">
        <PageBar pageId={TARGET} name={text} titleShown={place.titleShown}>
          {place.inBar && actions}
        </PageBar>
      </div>
      <div data-testid="title">{place.inBar ? <PageActionsRoom /> : actions}</div>
    </>
  )
}
const actionsIn = (part: 'bar' | 'title') =>
  within(screen.getByTestId(part)).queryByRole('button', { name: 'Hold' }) !== null

describe('PageBar', () => {
  it('has the name and the actions only while the title is off the screen', async () => {
    const { container, unmount } = render(<Page />)
    expect(observed).toEqual([titleRow])
    expect(name()).toHaveClass('invisible')
    expect([actionsIn('bar'), actionsIn('title')]).toEqual([false, true])
    report(true, false)
    expect(name()).toHaveTextContent('Projects')
    expect(name()).not.toHaveClass('invisible')
    expect([actionsIn('bar'), actionsIn('title')]).toEqual([true, false])
    expect(await axe(container)).toHaveNoViolations()
    report(false, true)
    expect(name()).toHaveClass('invisible')
    expect([actionsIn('bar'), actionsIn('title')]).toEqual([false, true])
    unmount()
    expect(observed).toEqual([])
  })

  it('leaves held actions where they are until they are let go', () => {
    render(<Page />)
    fireEvent.click(screen.getByRole('button', { name: 'Hold' }))
    report(false)
    expect(name()).not.toHaveClass('invisible')
    expect(actionsIn('title')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Let go' }))
    expect(actionsIn('bar')).toBe(true)
  })

  it('leaves the actions where the keyboard is on them, and not where a mouse was', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await user.tab()
    while (document.activeElement?.textContent !== 'Hold') await user.tab()
    report(false)
    expect(actionsIn('title')).toBe(true)
    act(() => screen.getByRole('button', { name: 'Hold' }).blur())
    expect(actionsIn('bar')).toBe(true)
    // Their room keeps the title's lines as they were.
    expect(screen.getByTestId('title')).not.toBeEmptyDOMElement()
  })

  it('watches a title’s row from when there is one', () => {
    const { rerender } = renderHook(({ row }) => usePageActionsPlace(row), {
      initialProps: { row: null as Element | null },
    })
    expect(observed).toEqual([])
    rerender({ row: titleRow })
    expect(observed).toEqual([titleRow])
  })

  it.each(['wheel', 'keydown', 'pointerdown'])(
    'shows the name at once, and fades it from the reader’s own scroll on: %s',
    (gesture) => {
      const view = document.createElement('div')
      view.id = 'main-content'
      document.body.append(view)
      onTestFinished(() => view.remove())
      render(<Page />)
      report(false)
      fireEvent.scroll(view)
      expect(name()).not.toHaveClass('duration-normal')
      fireEvent(view, new Event(gesture))
      expect(name()).toHaveClass('duration-normal')
    },
  )

  it('lets the actions go once the focus leaves them, but not for the menu they opened', () => {
    const { rerender } = render(<Page menuOpen />)
    const hold = () => screen.getByRole('button', { name: 'Hold' })
    fireEvent.click(hold())
    report(false)
    fireEvent.blur(hold(), { relatedTarget: document.body })
    expect(actionsIn('title')).toBe(true)
    rerender(<Page />)
    fireEvent.blur(hold(), { relatedTarget: screen.getByRole('button', { name: 'Let go' }) })
    expect(actionsIn('title')).toBe(true)
    fireEvent.blur(hold(), { relatedTarget: document.body })
    expect(actionsIn('bar')).toBe(true)
  })

  it('goes to the top of the page on a click, with the focus', async () => {
    const view = document.createElement('div')
    view.id = 'main-content'
    view.tabIndex = -1
    document.body.append(view)
    view.scrollTop = 300
    render(<Page />)
    report(false)
    await userEvent.setup().click(name())
    expect(view.scrollTop).toBe(0)
    expect(view).toHaveFocus()
    view.remove()
  })

  it("has the page's icon before its name, and not in it", () => {
    queryClient.setQueryData<ReadonlyMap<string, string>>(
      pageIconsQueryKey('S1'),
      new Map([[TARGET, '🌱']]),
    )
    useSpaceStore.setState({ currentSpaceId: 'S1' })
    render(<Page />)
    report(false)
    expect(screen.getByRole('button', { name: 'Projects' })).toHaveTextContent(/^🌱\s*Projects$/)
    act(() => queryClient.clear())
  })

  it("shows a link in the page's name by its name, and the last part of a path", () => {
    useResolveStore.getState().set(TARGET, 'Budget', false)
    render(<Page text={`2026/About [[${TARGET}]]`} />)
    expect(name()).toHaveTextContent(/^About Budget$/)
  })

  it('gives its place to Find in page', () => {
    render(<Page />)
    report(false)
    act(() => useInPageFindStore.setState({ open: true }))
    expect(name().parentElement).toHaveClass('hidden')
    expect(actionsIn('bar')).toBe(true)
    act(() => useInPageFindStore.setState({ open: false }))
    expect(name().parentElement).not.toHaveClass('hidden')
  })

  it('on a touch phone always has the actions, and the whole name', () => {
    touch = true
    phone = true
    render(<Page text="2026/Projects" />)
    expect(actionsIn('bar')).toBe(true)
    expect(screen.getByTestId('title')).toBeEmptyDOMElement()
    expect(name()).toHaveClass('invisible')
    act(() => useInPageFindStore.setState({ open: true }))
    report(false)
    expect(name()).toHaveTextContent('2026/Projects')
    expect(name().parentElement).not.toHaveClass('hidden')
  })

  it('has Back on a touch phone alone, where there is a step back', async () => {
    // The history takes a view down once the change is over.
    useNavigationStore.getState().setView('settings')
    await Promise.resolve()
    useNavigationStore.getState().setView('tags')
    await Promise.resolve()
    const back = () => screen.queryByRole('button', { name: t('nav.back') })
    const { unmount } = render(<Page />)
    expect(back()).toBeNull()
    unmount()
    touch = true
    phone = true
    render(<Page />)
    expect(back()).toBeInTheDocument()
  })
})
