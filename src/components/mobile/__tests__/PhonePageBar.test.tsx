/**
 * PhonePageBar — when a page's name is in the top bar. Where it stands and what it makes room for
 * is measured in `e2e/phone-top-bar.spec.ts`.
 */

import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { PhonePageBar } from '@/components/mobile/PhonePageBar'
import { pageIconsQueryKey } from '@/lib/page-icons'
import { queryClient } from '@/lib/query-client'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

const TARGET = '01HZ0000000000000000000001'
let report: (...shown: boolean[]) => void
let observed: Element[]

beforeEach(() => {
  observed = []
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

const name = () => screen.queryByTestId('phone-page-name')
const title = document.createElement('div')
const renderBar = (text = 'Projects') =>
  render(
    <PhonePageBar pageId="P1" name={text} titleElement={title}>
      <button type="button">More</button>
    </PhonePageBar>,
  )

describe('PhonePageBar', () => {
  it('names the page only while its title is off the screen', async () => {
    const { container, unmount } = renderBar()
    expect(observed).toEqual([title])
    expect(name()).toBeNull()
    report(true, false)
    expect(name()).toHaveTextContent('Projects')
    expect(await axe(container)).toHaveNoViolations()
    report(false, true)
    expect(name()).toBeNull()
    expect(screen.getByRole('button', { name: 'More' })).toBeInTheDocument()
    unmount()
    expect(observed).toEqual([])
  })

  it('goes to the top of the page on a tap', async () => {
    const view = document.createElement('div')
    view.id = 'main-content'
    document.body.append(view)
    view.scrollTop = 300
    renderBar()
    report(false)
    await userEvent.setup().click(name() as HTMLElement)
    expect(view.scrollTop).toBe(0)
    view.remove()
  })

  it("has the page's icon before its name, and not in it", async () => {
    queryClient.setQueryData<ReadonlyMap<string, string>>(
      pageIconsQueryKey('S1'),
      new Map([['P1', '🌱']]),
    )
    useSpaceStore.setState({ currentSpaceId: 'S1' })
    renderBar()
    report(false)
    const button = screen.getByRole('button', { name: 'Projects' })
    expect(button).toHaveTextContent(/^🌱\s*Projects$/)
  })

  it("shows a link in the page's name by its name", () => {
    useResolveStore.getState().set(TARGET, 'Budget', false)
    renderBar(`About [[${TARGET}]]`)
    report(false)
    expect(name()).toHaveTextContent('About Budget')
  })
})
