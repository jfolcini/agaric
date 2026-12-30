/**
 * A link chip's new-tab paths, through the tabs store: a middle click or a
 * Ctrl/Cmd+click opens the target behind the active tab, and a click anywhere
 * else is left to the element under it. A Shift+click opens the target's page
 * in the side pane.
 */

import { invoke } from '@tauri-apps/api/core'
import { fireEvent, render, renderHook, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createPortal } from 'react-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import {
  delegatedLinkClickProps,
  modifiedClickProps,
  useOpenInBackgroundTab,
  useOpenLinkInNewTab,
  useOpenPageOnClick,
} from '@/hooks/useOpenInBackgroundTab'
import { SidePaneProvider, useSidePane } from '@/hooks/useSidePane'
import type { NavigateToPageFn } from '@/lib/block-events'
import { useNavigationStore } from '@/stores/navigation'
import { useTabsStore } from '@/stores/tabs'

/** Stands in for `useBlockNavigateToLink`: a page link opens its page, a block ref its block's page. */
function navigate(linkId: string, openPage: NavigateToPageFn): Promise<void> {
  if (linkId === 'REF') openPage('REF_PAGE', 'Ref page', 'REF')
  else openPage(linkId, 'Linked page')
  return Promise.resolve()
}

let phoneWidth = false
let touch = false
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => phoneWidth }))
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => touch }))

const onChipClick = vi.fn()
const onTextClick = vi.fn()

function Links(): React.ReactElement {
  const open = useOpenLinkInNewTab(navigate)
  return (
    <div {...(open ? delegatedLinkClickProps(open) : {})}>
      <button type="button" onClick={onTextClick}>
        block text
      </button>
      <button type="button" data-type="block-link" data-id="LINKED" onClick={onChipClick}>
        page link
      </button>
      <button type="button" data-type="block-ref" data-id="REF" onClick={onChipClick}>
        block ref
      </button>
    </div>
  )
}

function activeTop() {
  const { tabs, activeTabIndex } = useTabsStore.getState()
  return tabs[activeTabIndex]?.pageStack.at(-1)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(invoke).mockImplementation(mockInvokeCommands({ record_page_open: () => null }))
  phoneWidth = false
  touch = false
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [{ pageId: 'CUR', title: 'Current' }], label: 'Current' }],
    activeTabIndex: 0,
    tabsBySpace: {},
    activeTabIndexBySpace: {},
  })
  useNavigationStore.setState({ currentView: 'page-editor', selectedBlockId: null })
})

describe('link chips and new tabs', () => {
  it.each([{ ctrlKey: true }, { metaKey: true }])(
    'a click with %o on a page link opens it behind the active tab, without the chip’s own click',
    (modifier) => {
      render(<Links />)

      expect(fireEvent.click(screen.getByText('page link'), modifier)).toBe(false)

      expect(useTabsStore.getState().tabs).toHaveLength(2)
      expect(useTabsStore.getState().activeTabIndex).toBe(0)
      expect(activeTop()).toEqual({ pageId: 'CUR', title: 'Current' })
      expect(useTabsStore.getState().tabs[1]?.pageStack).toEqual([
        { pageId: 'LINKED', title: 'Linked page' },
      ])
      expect(useNavigationStore.getState().currentView).toBe('page-editor')
      expect(onChipClick).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['a Ctrl+click', (chip: HTMLElement) => fireEvent.click(chip, { ctrlKey: true })],
    [
      'a middle click',
      (chip: HTMLElement) => userEvent.setup().pointer({ keys: '[MouseMiddle]', target: chip }),
    ],
  ])('%s on a block ref opens its page behind the active tab, on the block', async (_, click) => {
    render(<Links />)

    await click(screen.getByText('block ref'))

    expect(activeTop()).toEqual({ pageId: 'CUR', title: 'Current' })
    expect(useTabsStore.getState().tabs[1]?.pageStack).toEqual([
      { pageId: 'REF_PAGE', title: 'Ref page' },
    ])
    expect(useNavigationStore.getState().selectedBlockId).toBeNull()

    useTabsStore.getState().switchTab(1)

    expect(activeTop()).toEqual({ pageId: 'REF_PAGE', title: 'Ref page' })
    expect(useNavigationStore.getState().selectedBlockId).toBe('REF')
  })

  it('a middle click on a chip opens it behind the active tab', async () => {
    const user = userEvent.setup()
    render(<Links />)

    await user.pointer({ keys: '[MouseMiddle]', target: screen.getByText('page link') })

    expect(useTabsStore.getState().tabs).toHaveLength(2)
    expect(useTabsStore.getState().activeTabIndex).toBe(0)
    expect(activeTop()).toEqual({ pageId: 'CUR', title: 'Current' })
    expect(useTabsStore.getState().tabs[1]?.pageStack).toEqual([
      { pageId: 'LINKED', title: 'Linked page' },
    ])
  })

  it('leaves a Ctrl+click off a chip, and a plain click on one, to the element', () => {
    render(<Links />)

    expect(fireEvent.click(screen.getByText('block text'), { ctrlKey: true })).toBe(true)
    fireEvent.click(screen.getByText('page link'))

    expect(onTextClick).toHaveBeenCalledTimes(1)
    expect(onTextClick.mock.calls[0]?.[0]).toMatchObject({ ctrlKey: true })
    expect(onChipClick).toHaveBeenCalledTimes(1)
    expect(useTabsStore.getState().tabs).toHaveLength(1)
  })
})

function PaneProbe(): React.ReactElement {
  return <output data-testid="pane-page">{useSidePane()?.pageId ?? 'closed'}</output>
}

function renderLinksBesideAPane() {
  render(
    <SidePaneProvider>
      <Links />
      <PaneProbe />
    </SidePaneProvider>,
  )
  return screen.getByTestId('pane-page')
}

describe('link chips and the side pane', () => {
  it.each([
    ['page link', 'LINKED'],
    ['block ref', 'REF_PAGE'],
  ])('a Shift+click on a %s opens its page in the pane, not in a tab', (chip, pageId) => {
    const panePage = renderLinksBesideAPane()
    expect(panePage).toHaveTextContent('closed')

    expect(fireEvent.click(screen.getByText(chip), { shiftKey: true })).toBe(false)

    expect(panePage).toHaveTextContent(pageId)
    expect(useTabsStore.getState().tabs).toHaveLength(1)
    expect(activeTop()).toEqual({ pageId: 'CUR', title: 'Current' })
    expect(onChipClick).not.toHaveBeenCalled()
  })

  it('a Ctrl+Shift+click opens a tab, as the browser’s does', () => {
    const panePage = renderLinksBesideAPane()

    fireEvent.click(screen.getByText('page link'), { ctrlKey: true, shiftKey: true })

    expect(panePage).toHaveTextContent('closed')
    expect(useTabsStore.getState().tabs).toHaveLength(2)
  })

  it('a Shift+press selects no text on a chip, and still extends the selection off one', () => {
    renderLinksBesideAPane()

    expect(fireEvent.mouseDown(screen.getByText('page link'), { shiftKey: true })).toBe(false)
    expect(fireEvent.mouseDown(screen.getByText('page link'))).toBe(true)
    expect(fireEvent.mouseDown(screen.getByText('block text'), { shiftKey: true })).toBe(true)
  })

  it('leaves a Shift+click off a chip to the element', () => {
    const panePage = renderLinksBesideAPane()

    expect(fireEvent.click(screen.getByText('block text'), { shiftKey: true })).toBe(true)

    expect(onTextClick).toHaveBeenCalledTimes(1)
    expect(panePage).toHaveTextContent('closed')
  })

  it.each([
    ['outside a pane provider', () => render(<Links />)],
    [
      'in a phone layout',
      () => {
        phoneWidth = true
        renderLinksBesideAPane()
      },
    ],
  ])('where there is no pane (%s), a Shift+click opens a background tab', (_, renderLinks) => {
    renderLinks()

    fireEvent.click(screen.getByText('page link'), { shiftKey: true })

    expect(screen.queryByTestId('pane-page')?.textContent ?? 'closed').toBe('closed')
    expect(useTabsStore.getState().tabs[1]?.pageStack).toEqual([
      { pageId: 'LINKED', title: 'Linked page' },
    ])
    expect(useTabsStore.getState().activeTabIndex).toBe(0)
  })
})

describe('a page’s name', () => {
  function Name() {
    const openPage = useOpenPageOnClick()
    return (
      <button type="button" onClick={(e) => openPage(e, 'NAMED', 'Named page')}>
        {useSidePane()?.pageId ?? 'closed'}
      </button>
    )
  }

  it.each([
    ['plain', {}, 'NAMED', 1, 'closed'],
    ['Ctrl', { ctrlKey: true }, 'CUR', 2, 'closed'],
    ['Cmd', { metaKey: true }, 'CUR', 2, 'closed'],
    ['Shift', { shiftKey: true }, 'CUR', 1, 'NAMED'],
  ])('opens on a %s click', (_, keys, onScreen, tabs, pane) => {
    render(<Name />, { wrapper: SidePaneProvider })
    const name = screen.getByRole('button')
    fireEvent.click(name, keys)
    expect(activeTop()?.pageId).toBe(onScreen)
    expect(useTabsStore.getState().tabs).toHaveLength(tabs)
    expect(name).toHaveTextContent(pane)
  })
})

it('a row leaves the keys on a click in the popover it opened to the popover (#8049)', () => {
  const openInTab = vi.fn()
  const openInPane = vi.fn()
  render(
    <div {...modifiedClickProps(openInTab, openInPane)}>
      row
      {createPortal(<div>popover</div>, document.body)}
    </div>,
  )
  for (const text of ['popover', 'row']) {
    const at = screen.getByText(text)
    // A Shift+press selects text in the popover, and none in the row.
    expect(fireEvent.mouseDown(at, { shiftKey: true })).toBe(text === 'popover')
    fireEvent.click(at, { shiftKey: true })
    fireEvent.click(at, { ctrlKey: true })
    const times = text === 'popover' ? 0 : 1
    expect(openInPane).toHaveBeenCalledTimes(times)
    expect(openInTab).toHaveBeenCalledTimes(times)
  }
})

describe('at phone width', () => {
  // A touch phone hides the tab bar, so a background tab could never be reached there.
  it.each([true, false])('opens background tabs only without touch (touch: %s)', (withTouch) => {
    phoneWidth = true
    touch = withTouch
    const { result } = renderHook(() => useOpenInBackgroundTab())
    expect(result.current === undefined).toBe(withTouch)
  })
})
