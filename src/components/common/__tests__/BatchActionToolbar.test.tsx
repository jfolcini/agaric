/**
 * Tests for BatchActionToolbar component.
 *
 * Validates:
 *  - Renders selection count badge
 *  - Renders children (action buttons)
 *  - Applies custom className
 *  - Updates count on prop change
 *  - Has toolbar role with accessible label
 *  - a11y compliance
 */

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { BatchActionToolbar } from '@/components/common/BatchActionToolbar'
import { runBackChain } from '@/lib/back-chain'
import { t } from '@/lib/i18n'

const NO_LIST = { current: null }

describe('BatchActionToolbar', () => {
  it('renders selection count badge', () => {
    render(
      <BatchActionToolbar onClear={vi.fn()} listRef={NO_LIST} selectedCount={3}>
        <button type="button">Action</button>
      </BatchActionToolbar>,
    )

    expect(screen.getByText('3 selected')).toBeInTheDocument()
  })

  it('renders children', () => {
    render(
      <BatchActionToolbar onClear={vi.fn()} listRef={NO_LIST} selectedCount={1}>
        <button type="button">Revert</button>
        <button type="button">Clear</button>
      </BatchActionToolbar>,
    )

    expect(screen.getByRole('button', { name: 'Revert' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Clear' })).toBeInTheDocument()
  })

  it('ends the selection with the ✕ at its end', async () => {
    const onClear = vi.fn()
    render(
      <BatchActionToolbar listRef={NO_LIST} selectedCount={1} onClear={onClear}>
        <button type="button">Action</button>
      </BatchActionToolbar>,
    )
    const last = within(screen.getByRole('toolbar')).getAllByRole('button').at(-1)
    expect(last).toHaveAccessibleName(t('history.clearSelectionButton'))
    await userEvent.click(last as HTMLElement)
    expect(onClear).toHaveBeenCalledTimes(1)
  })

  it('ends the selection on Android’s Back, while it is shown', () => {
    const onClear = vi.fn()
    const { unmount } = render(
      <BatchActionToolbar listRef={NO_LIST} selectedCount={1} onClear={onClear}>
        <button type="button">Action</button>
      </BatchActionToolbar>,
    )
    expect(runBackChain()).toBe(true)
    expect(onClear).toHaveBeenCalledExactlyOnceWith()
    unmount()
    expect(runBackChain()).toBe(false)
  })

  it('applies custom className', () => {
    render(
      <BatchActionToolbar
        onClear={vi.fn()}
        listRef={NO_LIST}
        selectedCount={1}
        className="my-custom-class"
      >
        <button type="button">Action</button>
      </BatchActionToolbar>,
    )

    const toolbar = screen.getByRole('toolbar')
    expect(toolbar).toHaveClass('my-custom-class')
  })

  it('updates selection count when prop changes', () => {
    const { rerender } = render(
      <BatchActionToolbar onClear={vi.fn()} listRef={NO_LIST} selectedCount={2}>
        <button type="button">Action</button>
      </BatchActionToolbar>,
    )

    expect(screen.getByText('2 selected')).toBeInTheDocument()

    rerender(
      <BatchActionToolbar onClear={vi.fn()} listRef={NO_LIST} selectedCount={7}>
        <button type="button">Action</button>
      </BatchActionToolbar>,
    )

    expect(screen.getByText('7 selected')).toBeInTheDocument()
  })

  it('has toolbar role with accessible label', () => {
    render(
      <BatchActionToolbar onClear={vi.fn()} listRef={NO_LIST} selectedCount={4}>
        <button type="button">Action</button>
      </BatchActionToolbar>,
    )

    const toolbar = screen.getByRole('toolbar')
    expect(toolbar).toHaveAccessibleName('4 selected')
  })

  it('wires the range-select hint to the toolbar via aria-describedby', () => {
    render(
      <BatchActionToolbar onClear={vi.fn()} listRef={NO_LIST} selectedCount={2}>
        <button type="button">Action</button>
      </BatchActionToolbar>,
    )

    const toolbar = screen.getByRole('toolbar')
    expect(toolbar.getAttribute('aria-describedby')).toBe('batch-range-select-hint')

    const hint = screen.getByTestId('batch-range-select-hint')
    expect(hint.getAttribute('id')).toBe('batch-range-select-hint')
  })

  it('omits aria-describedby when the range-select hint is suppressed', () => {
    render(
      <BatchActionToolbar
        onClear={vi.fn()}
        listRef={NO_LIST}
        selectedCount={2}
        suppressRangeSelectHint
      >
        <button type="button">Action</button>
      </BatchActionToolbar>,
    )

    const toolbar = screen.getByRole('toolbar')
    expect(toolbar.getAttribute('aria-describedby')).toBeNull()
    expect(screen.queryByTestId('batch-range-select-hint')).not.toBeInTheDocument()
  })

  it('forwards click events on child buttons', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()

    render(
      <BatchActionToolbar onClear={vi.fn()} listRef={NO_LIST} selectedCount={1}>
        <button type="button" onClick={onClick}>
          Do something
        </button>
      </BatchActionToolbar>,
    )

    await user.click(screen.getByRole('button', { name: 'Do something' }))
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  describe('a11y', () => {
    it('has no a11y violations', async () => {
      const { container } = render(
        <BatchActionToolbar onClear={vi.fn()} listRef={NO_LIST} selectedCount={3}>
          <button type="button">Revert</button>
          <button type="button">Clear</button>
        </BatchActionToolbar>,
      )

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })

    it('has no a11y violations with custom className', async () => {
      const { container } = render(
        <BatchActionToolbar
          onClear={vi.fn()}
          listRef={NO_LIST}
          selectedCount={1}
          className="extra-class"
        >
          <button type="button">Action</button>
        </BatchActionToolbar>,
      )

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  describe('its place', () => {
    const desktopWidth = window.innerWidth
    const setWidth = (value: number) =>
      Object.defineProperty(window, 'innerWidth', { configurable: true, value })
    const room = () => document.documentElement.style.getPropertyValue('--phone-nav-h')
    afterEach(() => {
      setWidth(desktopWidth)
      vi.restoreAllMocks()
    })

    function renderToolbar(height: number) {
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(height)
      return render(
        <BatchActionToolbar onClear={vi.fn()} listRef={NO_LIST} selectedCount={1}>
          <button type="button">Action</button>
        </BatchActionToolbar>,
      )
    }

    it('stands at the foot of the screen, and the views keep its height free there', async () => {
      setWidth(390)
      const { container, unmount } = renderToolbar(112)
      expect(screen.getByRole('toolbar')).toHaveClass('fixed', 'bottom-0')
      expect(room()).toBe('calc(112px - var(--safe-area-bottom))')
      expect(await axe(container)).toHaveNoViolations()
      unmount()
      await waitFor(() => expect(room()).toBe(''))
    })

    it('keeps up with its height as its buttons wrap, until it goes', () => {
      let resized = () => {}
      const disconnect = vi.fn()
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe: () => void
          constructor(callback: () => void) {
            this.observe = () => {
              resized = callback
            }
          }
          disconnect = disconnect
        },
      )
      setWidth(390)
      const { unmount } = renderToolbar(112)
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(64)
      resized()
      expect(room()).toBe('calc(64px - var(--safe-area-bottom))')
      unmount()
      expect(disconnect).toHaveBeenCalledTimes(1)
      vi.unstubAllGlobals()
    })

    it('elsewhere floats over the pane, and the views keep its height and margin free', async () => {
      const { unmount } = renderToolbar(56)
      expect(screen.getByRole('toolbar')).toHaveClass('absolute', 'bottom-4')
      expect(room()).toBe('calc(56px + 1rem)')
      unmount()
      await waitFor(() => expect(room()).toBe(''))
    })
  })
})
