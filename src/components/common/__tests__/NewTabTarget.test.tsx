import {
  act,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createPortal } from 'react-dom'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { CTRL_Q, keyReachesWindow } from '@/__tests__/helpers/keys'
import { useBlockTouchLongPress } from '@/components/block-tree/use-block-touch-long-press'
import { NewTabTarget } from '@/components/common/NewTabTarget'
import { droppedPageId } from '@/lib/page-drag'
import { LONG_PRESS_DELAY } from '@/lib/touch-press'
import { useNavigationStore } from '@/stores/navigation'
import { useTabsStore } from '@/stores/tabs'

let touch = false
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => touch }))

const onClick = vi.fn()

function renderTarget() {
  return render(
    <NewTabTarget pageId="TARGET" title="Target page">
      <button type="button" onClick={onClick}>
        Target page
      </button>
    </NewTabTarget>,
  )
}

const openBlockMenu = vi.fn()

/** A block row wired like `SortableBlock`, holding a target (a query-table `PageLink`). */
function BlockRow(): React.ReactElement {
  const { handleTouchStart, handleTouchEnd, handleContextMenu } = useBlockTouchLongPress({
    openContextMenu: openBlockMenu,
    isDraggingRef: { current: false },
  })
  return (
    <div
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onContextMenu={handleContextMenu}
    >
      <NewTabTarget pageId="TARGET" title="Target page">
        <button type="button">Target page</button>
      </NewTabTarget>
    </div>
  )
}

function tabLabels(): string[] {
  return useTabsStore.getState().tabs.map((tab) => tab.label)
}

const desktopWidth = window.innerWidth

beforeEach(() => {
  vi.clearAllMocks()
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [{ pageId: 'CUR', title: 'Current' }], label: 'Current' }],
    activeTabIndex: 0,
    tabsBySpace: {},
    activeTabIndexBySpace: {},
  })
  useNavigationStore.setState({ currentView: 'pages', selectedBlockId: null })
})

afterEach(() => {
  window.innerWidth = desktopWidth
  touch = false
})

describe('NewTabTarget', () => {
  it('opens the page in a background tab on a middle click, without the click', async () => {
    const user = userEvent.setup()
    renderTarget()

    await user.pointer({ keys: '[MouseMiddle]', target: screen.getByRole('button') })

    expect(tabLabels()).toEqual(['Current', 'Target page'])
    expect(useTabsStore.getState().tabs[1]?.pageStack).toEqual([
      { pageId: 'TARGET', title: 'Target page' },
    ])
    expect(useTabsStore.getState().activeTabIndex).toBe(0)
    expect(useNavigationStore.getState().currentView).toBe('pages')
    expect(onClick).not.toHaveBeenCalled()
  })

  it('cancels the browser’s own middle-button actions, and only those', () => {
    renderTarget()
    const button = screen.getByRole('button')

    expect(fireEvent.mouseDown(button, { button: 1 })).toBe(false)
    expect(fireEvent.mouseUp(button, { button: 1 })).toBe(false)
    expect(fireEvent.mouseDown(button, { button: 0 })).toBe(true)
  })

  it('drags the page it opens, when asked to', () => {
    render(
      <NewTabTarget pageId="TARGET" title="Target page" dragsPage>
        <button type="button">Target page</button>
      </NewTabTarget>,
    )
    const button = screen.getByRole('button')
    const dragStart = createEvent.dragStart(button, { dataTransfer: {} }) as DragEvent

    fireEvent(button, dragStart)

    expect(button).toHaveAttribute('draggable', 'true')
    expect(droppedPageId(dragStart.dataTransfer)).toBe('TARGET')
  })

  // A draggable element takes the press that would select its text: a search
  // snippet or a reference preview.
  it('leaves the element undraggable otherwise', () => {
    renderTarget()
    const button = screen.getByRole('button')
    const dragStart = createEvent.dragStart(button, { dataTransfer: {} }) as DragEvent

    fireEvent(button, dragStart)

    expect(button).not.toHaveAttribute('draggable')
    expect(droppedPageId(dragStart.dataTransfer)).toBeNull()
  })

  it('leaves a primary click to the element', async () => {
    const user = userEvent.setup()
    renderTarget()

    await user.click(screen.getByRole('button'))

    expect(onClick).toHaveBeenCalledTimes(1)
    expect(tabLabels()).toEqual(['Current'])
  })

  it('offers "Open in new tab" in its context menu', async () => {
    const user = userEvent.setup()
    renderTarget()

    await user.pointer({ keys: '[MouseRight]', target: screen.getByRole('button') })
    await user.click(await screen.findByRole('menuitem', { name: 'Open in new tab' }))

    expect(tabLabels()).toEqual(['Current', 'Target page'])
    expect(useTabsStore.getState().activeTabIndex).toBe(0)
    expect(useNavigationStore.getState().currentView).toBe('pages')
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
  })

  it('opens only the innermost target when targets nest', async () => {
    const user = userEvent.setup()
    render(
      <NewTabTarget pageId="OUTER" title="Outer">
        <div>
          <NewTabTarget pageId="INNER" title="Inner">
            <button type="button">Inner</button>
          </NewTabTarget>
        </div>
      </NewTabTarget>,
    )
    const inner = screen.getByRole('button', { name: 'Inner' })

    await user.pointer({ keys: '[MouseMiddle]', target: inner })
    await user.pointer({ keys: '[MouseRight]', target: inner })

    expect(await screen.findAllByRole('menu')).toHaveLength(1)
    expect(tabLabels()).toEqual(['Current', 'Inner'])
  })

  it('inside a block, a right click opens its menu and not the block menu too', async () => {
    const user = userEvent.setup()
    render(<BlockRow />)

    await user.pointer({ keys: '[MouseRight]', target: screen.getByRole('button') })

    expect(await screen.findAllByRole('menu')).toHaveLength(1)
    expect(openBlockMenu).not.toHaveBeenCalled()
  })

  it('inside a block, an Android long-press opens its menu and not the block menu on release', async () => {
    vi.useFakeTimers()
    try {
      render(<BlockRow />)
      const target = screen.getByRole('button')

      fireEvent.touchStart(target, { touches: [{ clientX: 10, clientY: 20 }] })
      act(() => {
        vi.advanceTimersByTime(LONG_PRESS_DELAY)
      })
      // Android's own long-press `contextmenu`, while the finger is still down.
      fireEvent.contextMenu(target)
      fireEvent.touchEnd(target, { touches: [] })

      expect(screen.getAllByRole('menu')).toHaveLength(1)
      expect(openBlockMenu).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('inside a block, a long-press that opens its menu by timer opens no block menu on release', () => {
    vi.useFakeTimers()
    try {
      render(<BlockRow />)
      const target = screen.getByRole('button')

      fireEvent.touchStart(target, { touches: [{ clientX: 10, clientY: 20 }] })
      fireEvent.pointerDown(target, { pointerType: 'touch' })
      // Past Radix's own long-press, with no native `contextmenu`.
      act(() => {
        vi.advanceTimersByTime(1000)
      })
      expect(screen.getAllByRole('menu')).toHaveLength(1)
      fireEvent.touchEnd(target, { touches: [] })

      expect(screen.getAllByRole('menu')).toHaveLength(1)
      expect(openBlockMenu).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('inside a block, a hold released before its menu opens opens the block menu', () => {
    vi.useFakeTimers()
    try {
      render(<BlockRow />)
      const target = screen.getByRole('button')

      fireEvent.touchStart(target, { touches: [{ clientX: 10, clientY: 20 }] })
      fireEvent.pointerDown(target, { pointerType: 'touch' })
      act(() => {
        vi.advanceTimersByTime(LONG_PRESS_DELAY)
      })
      fireEvent.pointerUp(target, { pointerType: 'touch' })
      fireEvent.touchEnd(target, { touches: [] })
      act(() => {
        vi.advanceTimersByTime(1000)
      })

      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
      expect(openBlockMenu).toHaveBeenCalledWith(10, 20, undefined, undefined)
    } finally {
      vi.useRealTimers()
    }
  })

  it('on a touch phone, which shows no tabs, renders the element alone', async () => {
    window.innerWidth = 500
    touch = true
    const user = userEvent.setup()
    renderTarget()

    await user.pointer({ keys: '[MouseMiddle]', target: screen.getByRole('button') })
    fireEvent.contextMenu(screen.getByRole('button'))

    expect(tabLabels()).toEqual(['Current'])
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('without items, keeps the small menu in a narrow window with a mouse', async () => {
    window.innerWidth = 500
    renderTarget()
    fireEvent.contextMenu(screen.getByRole('button'))
    expect(await screen.findByRole('menuitem', { name: 'Open in new tab' })).toBeVisible()
  })

  describe('with items of its own', () => {
    const onItem = vi.fn()
    const onListKey = vi.fn()

    function renderWithItems() {
      return render(
        // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- stands for the list whose keys a row's bubble to
        <div onKeyDown={onListKey}>
          <NewTabTarget
            pageId="TARGET"
            title="Target page"
            items={[{ icon: null, label: 'Tomorrow', onSelect: onItem }]}
          >
            <button type="button" onClick={onClick}>
              Target page
            </button>
          </NewTabTarget>
        </div>,
      )
    }

    it('offers them above its page, and runs one from the keyboard, unheard by the list', async () => {
      const user = userEvent.setup()
      renderWithItems()
      const button = screen.getByRole('button')
      button.focus()
      // The focus is back when the item runs, so what it opens can take it.
      onItem.mockImplementation(() => expect(screen.queryByRole('menu')).toBeNull())

      fireEvent.contextMenu(button)
      const items = await screen.findAllByRole('menuitem')
      expect(items.map((item) => item.textContent)).toEqual(['Tomorrow', 'Open in new tab'])
      await user.keyboard('{ArrowDown}{Enter}')

      await waitFor(() => expect(onItem).toHaveBeenCalledTimes(1))
      expect(onListKey).not.toHaveBeenCalled()

      fireEvent.contextMenu(button)
      await screen.findByRole('menu')
      expect(keyReachesWindow(document.activeElement as Element, CTRL_Q)).toBe(true)
    })

    it.each([
      ['a touch phone, which shows no tabs', true, ['Tomorrow']],
      ['a narrow window with a mouse', false, ['Tomorrow', 'Open in new tab']],
    ])('shows them in a bottom sheet on %s', async (_name, isTouch, labels) => {
      window.innerWidth = 500
      touch = isTouch
      const user = userEvent.setup()
      const { baseElement } = renderWithItems()
      const target = screen.getByRole('button', { name: 'Target page' })
      expect(fireEvent.contextMenu(target)).toBe(false)
      const sheet = await screen.findByRole('dialog', { name: 'Block actions' })
      expect(
        within(sheet)
          .getAllByRole('button')
          .map((row) => row.textContent),
      ).toEqual(labels)
      expect(await axe(baseElement, { rules: { region: { enabled: false } } })).toHaveNoViolations()

      await user.click(within(sheet).getByRole('button', { name: 'Tomorrow' }))
      await waitFor(() => expect(onItem).toHaveBeenCalledTimes(1))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('names the element at the top of its sheet, and draws the row that deletes red, below a line', async () => {
      window.innerWidth = 500
      render(
        <NewTabTarget
          pageId="TARGET"
          title="Target page"
          items={[
            { icon: null, label: 'Tomorrow', onSelect: onItem },
            { icon: null, label: 'Delete', onSelect: onItem, destructive: true },
          ]}
        >
          <button type="button">Row</button>
        </NewTabTarget>,
      )
      fireEvent.contextMenu(screen.getByRole('button', { name: 'Row' }))
      const sheet = await screen.findByRole('dialog', { name: 'Block actions' })
      expect(within(sheet).getByText('Target page')).toBeInTheDocument()
      const row = within(sheet).getByRole('button', { name: 'Delete' })
      expect(row).toHaveClass('text-destructive')
      expect(row.previousElementSibling).toHaveAttribute('data-slot', 'separator')
    })

    it('offers them below its page with `newTabFirst`, in a sheet named by `menuTitle`', async () => {
      window.innerWidth = 500
      touch = false
      render(
        <NewTabTarget
          pageId="TARGET"
          title="Target page"
          items={[{ icon: null, label: 'Tomorrow', onSelect: onItem }]}
          newTabFirst
          menuTitle="Page actions"
        >
          <button type="button">Target page</button>
        </NewTabTarget>,
      )
      fireEvent.contextMenu(screen.getByRole('button', { name: 'Target page' }))
      const sheet = await screen.findByRole('dialog', { name: 'Page actions' })
      const rows = within(sheet).getAllByRole('button')
      expect(rows.map((row) => row.textContent)).toEqual(['Open in new tab', 'Tomorrow'])
    })

    it('has them alone on what is no page', async () => {
      render(
        <NewTabTarget
          pageId={null}
          title="Money"
          items={[{ icon: null, label: 'Rename', onSelect: onItem }]}
          menuTitle="Folder actions"
        >
          <button type="button">Money</button>
        </NewTabTarget>,
      )
      fireEvent.contextMenu(screen.getByRole('button', { name: 'Money' }))
      const items = await screen.findAllByRole('menuitem')
      expect(items.map((item) => item.textContent)).toEqual(['Rename'])
    })

    it.each([
      ['a phone', 500, 'dialog', 'button'],
      ['a desktop', 1280, 'menu', 'menuitem'],
    ])('on %s says what a choice comes to', async (_name, width, menu, row) => {
      window.innerWidth = width
      touch = false
      render(
        <NewTabTarget
          pageId="TARGET"
          title="Target page"
          items={[{ icon: null, label: 'Next week', note: 'Mon, Jan 4', onSelect: onItem }]}
        >
          <button type="button">Target page</button>
        </NewTabTarget>,
      )
      fireEvent.contextMenu(screen.getByRole('button', { name: 'Target page' }))
      const opened = within(await screen.findByRole(menu))
      expect(opened.getByRole(row, { name: 'Next week Mon, Jan 4' })).toBeInTheDocument()
    })

    describe('held by a finger', () => {
      const at = { touches: [{ clientX: 10, clientY: 20 }] }
      const pass = () => act(() => void vi.advanceTimersByTime(LONG_PRESS_DELAY))
      beforeEach(() => {
        touch = true
        vi.useFakeTimers()
      })
      afterEach(() => vi.useRealTimers())

      it.each([
        ['a phone', 500, 'dialog'],
        ['a tablet', 1280, 'menu'],
      ])('on %s opens them when it is let go, not before', (_name, width, role) => {
        window.innerWidth = width
        renderWithItems()
        const target = screen.getByRole('button', { name: 'Target page' })
        fireEvent.touchStart(target, at)
        expect(fireEvent.touchEnd(target, { touches: [] }), 'a tap').toBe(true)
        expect(screen.queryByRole(role)).not.toBeInTheDocument()

        fireEvent.pointerDown(target, { pointerType: 'touch' })
        fireEvent.touchStart(target, at)
        pass()
        expect(fireEvent.contextMenu(target), 'Android’s own, during the hold').toBe(false)
        act(() => void vi.advanceTimersByTime(1000))
        expect(screen.queryByRole(role)).not.toBeInTheDocument()
        expect(fireEvent.touchEnd(target, { touches: [] }), 'no tap').toBe(false)
        expect(screen.getByRole(role)).toBeInTheDocument()
      })

      it('claims the menu’s event, so nothing around it opens a menu of its own', () => {
        window.innerWidth = 1280
        const around: boolean[] = []
        render(
          <div onContextMenu={(e) => around.push(e.defaultPrevented)}>
            <NewTabTarget
              pageId="TARGET"
              title="Target page"
              items={[{ icon: null, label: 'Tomorrow', onSelect: onItem }]}
            >
              <button type="button">Target page</button>
            </NewTabTarget>
          </div>,
        )
        const target = screen.getByRole('button', { name: 'Target page' })
        fireEvent.touchStart(target, at)
        pass()
        fireEvent.touchEnd(target, { touches: [] })
        expect(screen.getByRole('menu')).toBeInTheDocument()
        expect(around).toEqual([true])
      })

      it('claims it from the editor it is drawn in too', () => {
        window.innerWidth = 1280
        const view = document.createElement('div')
        const block = document.createElement('div')
        view.append(block)
        document.body.append(view)
        onTestFinished(() => view.remove())
        const around: boolean[] = []
        view.addEventListener('contextmenu', (e) => around.push(e.defaultPrevented))
        render(
          createPortal(
            <NewTabTarget
              pageId="TARGET"
              title="Target page"
              items={[{ icon: null, label: 'Tomorrow', onSelect: onItem }]}
            >
              <button type="button">Target page</button>
            </NewTabTarget>,
            block,
          ),
        )
        const target = screen.getByRole('button', { name: 'Target page' })
        fireEvent.touchStart(target, at)
        pass()
        fireEvent.touchEnd(target, { touches: [] })
        expect(around).toEqual([true])
      })

      it('opens the one row it has without items during the hold, on a tablet', () => {
        window.innerWidth = 1280
        renderTarget()
        const target = screen.getByRole('button', { name: 'Target page' })
        fireEvent.pointerDown(target, { pointerType: 'touch' })
        fireEvent.touchStart(target, at)
        act(() => void vi.advanceTimersByTime(1000))
        expect(screen.getByRole('menuitem', { name: 'Open in new tab' })).toBeInTheDocument()
      })

      it('opens them the same way a second time, and leaves a mouse its press', () => {
        window.innerWidth = 500
        renderWithItems()
        const target = screen.getByRole('button', { name: 'Target page' })
        expect(fireEvent.pointerDown(target, { pointerType: 'mouse' })).toBe(true)
        const hold = () => {
          fireEvent.touchStart(target, at)
          pass()
          fireEvent.contextMenu(target)
        }
        hold()
        fireEvent.touchEnd(target, { touches: [] })
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        hold()
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      })

      it('opens nothing once it has moved, which drags the element', () => {
        window.innerWidth = 500
        renderWithItems()
        const target = screen.getByRole('button', { name: 'Target page' })
        fireEvent.touchStart(target, at)
        pass()
        fireEvent.touchMove(target, { touches: [{ clientX: 10, clientY: 80 }] })
        fireEvent.touchEnd(target, { touches: [] })
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      })

      it('opens the row’s for a hold on a link in it, and not the link’s', () => {
        window.innerWidth = 1280
        render(
          <NewTabTarget
            pageId="TARGET"
            title="Target page"
            items={[{ icon: null, label: 'Tomorrow', onSelect: onItem }]}
          >
            <div>
              <NewTabTarget pageId="LINK" title="Link">
                <button type="button">Link</button>
              </NewTabTarget>
            </div>
          </NewTabTarget>,
        )
        const link = screen.getByRole('button', { name: 'Link' })
        fireEvent.pointerDown(link, { pointerType: 'touch' })
        fireEvent.touchStart(link, at)
        pass()
        fireEvent.contextMenu(link)
        act(() => void vi.advanceTimersByTime(1000))
        expect(screen.queryByRole('menu')).not.toBeInTheDocument()
        fireEvent.touchEnd(link, { touches: [] })
        expect(within(screen.getByRole('menu')).getByText('Tomorrow')).toBeInTheDocument()
      })

      it('leaves a press outside the row, in a popover it opened, to that', () => {
        window.innerWidth = 500
        render(
          <NewTabTarget
            pageId="TARGET"
            title="Target page"
            items={[{ icon: null, label: 'Tomorrow', onSelect: onItem }]}
          >
            <div>{createPortal(<input aria-label="Date" />, document.body)}</div>
          </NewTabTarget>,
        )
        const field = screen.getByRole('textbox', { name: 'Date' })
        // Prevented, a tap would not focus it.
        expect(fireEvent.pointerDown(field, { pointerType: 'touch' })).toBe(true)
      })

      it('leaves the hold of a checkbox in it to that', () => {
        window.innerWidth = 500
        render(
          <NewTabTarget
            pageId="TARGET"
            title="Target page"
            items={[{ icon: null, label: 'Tomorrow', onSelect: onItem }]}
          >
            <div>
              <button
                type="button"
                className="task-marker"
                aria-label="Task"
                onContextMenu={(e) => e.preventDefault()}
              />
            </div>
          </NewTabTarget>,
        )
        const checkbox = screen.getByRole('button', { name: 'Task' })
        fireEvent.touchStart(checkbox, at)
        pass()
        fireEvent.contextMenu(checkbox)
        fireEvent.touchEnd(checkbox, { touches: [] })
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      })
    })

    it('a narrow window with a mouse keeps the middle click', async () => {
      window.innerWidth = 500
      const user = userEvent.setup()
      renderWithItems()
      await user.pointer({ keys: '[MouseMiddle]', target: screen.getByRole('button') })
      expect(tabLabels()).toEqual(['Current', 'Target page'])
    })

    it('leaves a right click in a popover of the element’s own to that', async () => {
      window.innerWidth = 500
      render(
        <NewTabTarget
          pageId="TARGET"
          title="Target page"
          items={[{ icon: null, label: 'Tomorrow', onSelect: onItem }]}
        >
          <div>{createPortal(<input aria-label="Type a date" />, document.body)}</div>
        </NewTabTarget>,
      )
      expect(fireEvent.contextMenu(screen.getByRole('textbox'))).toBe(true)
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })

  it('has no a11y violations, closed and with its menu open', async () => {
    const user = userEvent.setup()
    const { container, baseElement } = renderTarget()
    expect(await axe(container)).toHaveNoViolations()

    await user.pointer({ keys: '[MouseRight]', target: screen.getByRole('button') })
    await screen.findByRole('menu')
    // The bare test page has no landmarks for the portal to sit in.
    expect(await axe(baseElement, { rules: { region: { enabled: false } } })).toHaveNoViolations()
  })
})
