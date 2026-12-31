/**
 * Tests for the Tooltip components.
 *
 * Validates:
 *  - displayName is set on all exports
 *  - TooltipContent forwards ref (via open tooltip)
 *  - Render output and a11y compliance
 *  - A tooltip on a Select trigger is closed while that Select is open
 *  - A press on the trigger ends the hover before it
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import * as React from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

// The real Radix Select, not the global test-setup mock: its `aria-expanded`
// and its Escape layer are what this file exercises.
vi.unmock('@/components/ui/select')

import { Popover, PopoverContent } from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'

// jsdom lacks the pointer-capture APIs Radix Select calls on open.
beforeAll(() => {
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false
  }
  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = () => {}
  }
})

/** Helper: querySelector that throws on null. */
function q(container: HTMLElement, selector: string): Element {
  const el = container.querySelector(selector)
  if (!el) throw new Error(`Element not found: ${selector}`)
  return el
}

/** The focus as Tab brings it: no other focus opens a tooltip. */
function tabTo(trigger: HTMLElement): void {
  fireEvent.keyDown(window, { key: 'Tab' })
  fireEvent.focusIn(trigger)
}

describe('Tooltip displayNames', () => {
  it('TooltipProvider has displayName', () => {
    expect(TooltipProvider.displayName).toBe('TooltipProvider')
  })

  it('Tooltip has displayName', () => {
    expect(Tooltip.displayName).toBe('Tooltip')
  })

  it('TooltipTrigger has displayName', () => {
    expect(TooltipTrigger.displayName).toBe('TooltipTrigger')
  })

  it('TooltipContent has displayName', () => {
    expect(TooltipContent.displayName).toBe('TooltipContent')
  })
})

describe('TooltipContent', () => {
  it('forwards ref to the content element', () => {
    const ref = React.createRef<HTMLDivElement>()

    render(
      <TooltipProvider delayDuration={0}>
        <Tooltip open>
          <TooltipTrigger>Hover me</TooltipTrigger>
          <TooltipContent ref={ref}>Tooltip text</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    )

    // Radix renders tooltip text in both the visible content and a hidden a11y span.
    // Use the ref directly to verify ref forwarding works (ref is a prop in React 19).
    expect(ref.current).toBeInstanceOf(HTMLDivElement)
    expect(ref.current?.getAttribute('data-slot')).toBe('tooltip-content')
  })

  it('renders with data-slot="tooltip-content"', () => {
    const { baseElement } = render(
      <TooltipProvider delayDuration={0}>
        <Tooltip open>
          <TooltipTrigger>Hover</TooltipTrigger>
          <TooltipContent>Content</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    )

    const content = q(baseElement, '[data-slot="tooltip-content"]')
    expect(content).toBeInTheDocument()
  })

  // Tooltips are transient labels, not mini-popovers: an inverted surface in
  // every theme, dark ones included; the arrow must take the same fill
  // or it reads as a stray wedge.
  it('renders an inverted surface with a matching arrow in every theme', () => {
    const { baseElement } = render(
      <TooltipProvider delayDuration={0}>
        <Tooltip open>
          <TooltipTrigger>Hover</TooltipTrigger>
          <TooltipContent>Content</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    )

    const content = q(baseElement, '[data-slot="tooltip-content"]')
    expect(content.classList.contains('bg-foreground')).toBe(true)
    expect(content.classList.contains('text-background')).toBe(true)
    expect(content.classList.contains('border-transparent')).toBe(true)
    expect(content.className).not.toContain('popover')

    const arrow = q(content as HTMLElement, 'svg')
    expect(arrow.classList.contains('bg-foreground')).toBe(true)
    expect(arrow.classList.contains('fill-foreground')).toBe(true)
    expect(arrow.getAttribute('class')).not.toContain('popover')
  })

  it('has no a11y violations', async () => {
    const { baseElement } = render(
      <main>
        <TooltipProvider delayDuration={0}>
          <Tooltip open>
            <TooltipTrigger asChild>
              <button type="button">Hover me</button>
            </TooltipTrigger>
            <TooltipContent>Helpful tooltip</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </main>,
    )
    // Tooltip portals render outside landmarks by design; exclude the region rule
    const results = await axe(baseElement, {
      rules: { region: { enabled: false } },
    })
    expect(results).toHaveNoViolations()
  })
})

// ---------------------------------------------------------------------------
// Press-and-hold fallback — Radix hover tooltips never open on a
// coarse-pointer tap, so icon-only controls can opt into `openOnLongPress` to
// surface their label to sighted touch users on a press-and-hold.
// ---------------------------------------------------------------------------

describe('Tooltip openOnLongPress (#1735)', () => {
  it('opens on a press-and-hold when openOnLongPress is set', async () => {
    vi.useFakeTimers()
    try {
      render(
        <TooltipProvider delayDuration={0}>
          <Tooltip openOnLongPress>
            <TooltipTrigger asChild>
              <button type="button" data-testid="lp" aria-label="Search" />
            </TooltipTrigger>
            <TooltipContent>Search</TooltipContent>
          </Tooltip>
        </TooltipProvider>,
      )
      expect(screen.queryAllByRole('tooltip')).toHaveLength(0)
      fireEvent.pointerDown(screen.getByTestId('lp'), { clientX: 5, clientY: 5 })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600)
      })
      const tooltips = screen.getAllByRole('tooltip')
      expect(tooltips.length).toBeGreaterThan(0)
      expect(tooltips[0]).toHaveTextContent('Search')
    } finally {
      vi.useRealTimers()
    }
  })

  it('does NOT open on a press-and-hold without the opt-in (other call sites unaffected)', async () => {
    vi.useFakeTimers()
    try {
      render(
        <TooltipProvider delayDuration={0}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" data-testid="plain" aria-label="Plain" />
            </TooltipTrigger>
            <TooltipContent>Plain</TooltipContent>
          </Tooltip>
        </TooltipProvider>,
      )
      fireEvent.pointerDown(screen.getByTestId('plain'), { clientX: 5, clientY: 5 })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600)
      })
      expect(screen.queryAllByRole('tooltip')).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

// ---------------------------------------------------------------------------
// A tooltip on a Select trigger. Opening over the open listbox makes it
// the topmost Radix layer: Escape closes the tooltip instead of the listbox, and
// the tooltip covers the options. The space switcher wraps its trigger in a
// `<span>`; the Pages sort control makes the Select trigger the tooltip trigger.
// ---------------------------------------------------------------------------

function SelectWithTooltip({
  spanWrapped,
  onTooltipOpenChange,
}: {
  spanWrapped: boolean
  onTooltipOpenChange?: (open: boolean) => void
}) {
  const trigger = (
    <SelectTrigger aria-label="Sort order">
      <SelectValue />
    </SelectTrigger>
  )
  return (
    <main>
      <TooltipProvider delayDuration={0}>
        <Select defaultValue="a">
          <Tooltip {...(onTooltipOpenChange ? { onOpenChange: onTooltipOpenChange } : {})}>
            <TooltipTrigger asChild>
              {spanWrapped ? <span>{trigger}</span> : trigger}
            </TooltipTrigger>
            <TooltipContent>Sort is remembered</TooltipContent>
          </Tooltip>
          <SelectContent>
            <SelectItem value="a">Alphabetical</SelectItem>
            <SelectItem value="b">Created</SelectItem>
          </SelectContent>
        </Select>
      </TooltipProvider>
    </main>
  )
}

/** The tooltip, whether or not the open Select has aria-hidden it. */
const tooltipContent = () => document.querySelector('[data-slot="tooltip-content"]')

describe('Tooltip on a Select trigger (#5908)', () => {
  it.each([
    ['wrapped in a span', true],
    ['as the trigger itself', false],
  ])(
    'does not open while the listbox is open, so Escape closes the listbox (%s)',
    async (_shape, spanWrapped) => {
      const user = userEvent.setup()
      const onOpenChange = vi.fn()
      const { baseElement } = render(
        <SelectWithTooltip spanWrapped={spanWrapped} onTooltipOpenChange={onOpenChange} />,
      )
      const trigger = screen.getByRole('combobox', { name: 'Sort order' })

      await user.click(trigger)
      expect(await screen.findByRole('listbox')).toBeInTheDocument()
      onOpenChange.mockClear()

      // Focus coming back to the trigger is what opens it while the menu is up.
      // Not even for a frame: a closing tooltip stays the topmost layer while
      // it animates out.
      tabTo(trigger)
      expect(onOpenChange).not.toHaveBeenCalledWith(true)
      expect(tooltipContent()).toBeNull()

      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())

      // With the listbox closed the same focus does open it.
      tabTo(trigger)
      expect(tooltipContent()).not.toBeNull()

      const results = await axe(baseElement, { rules: { region: { enabled: false } } })
      expect(results).toHaveNoViolations()
    },
  )

  // The space switcher's shape: the Select trigger prevents the pointerdown
  // before it reaches the span, so Radix skips the tooltip trigger's own close.
  it('closes when the Select opens in the same moment it did, so Escape closes the listbox', async () => {
    const user = userEvent.setup()
    render(<SelectWithTooltip spanWrapped />)
    const trigger = screen.getByRole('combobox', { name: 'Sort order' })

    // Opened and pressed in one task: Radix's own pointerdown-outside
    // dismissal is not attached yet, and the Select prevents the trigger's.
    tabTo(trigger)
    expect(tooltipContent()).not.toBeNull()
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })

    expect(await screen.findByRole('listbox')).toBeInTheDocument()
    await waitFor(() => expect(tooltipContent()).toBeNull())

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())
  })
})

// A toolbar button acts on `pointerdown` and prevents its default, which also
// skips Radix's own handler. When the press opens a dialog over the button, no
// `click` follows to cancel the pending hover, and the tooltip opened above the
// dialog and took its Escape.
describe('Tooltip on a trigger that acts on pointerdown', () => {
  function renderPressButton() {
    render(
      <Tooltip delayDuration={300}>
        <TooltipTrigger asChild>
          <button type="button" aria-label="Open image" onPointerDown={(e) => e.preventDefault()} />
        </TooltipTrigger>
        <TooltipContent>Open image</TooltipContent>
      </Tooltip>,
    )
    return screen.getByRole('button', { name: 'Open image' })
  }
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

  it.each([
    ['is still pending', 100],
    ['has opened the tooltip', 400],
  ])('a press ends a hover that %s', async (_state, hovered) => {
    vi.useFakeTimers()
    try {
      const button = renderPressButton()
      fireEvent.pointerMove(button)
      await wait(hovered)
      expect(tooltipContent() !== null).toBe(hovered > 300)

      fireEvent.pointerDown(button)
      await wait(600)
      expect(tooltipContent()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    [
      'a new hover',
      (button: HTMLElement) => {
        fireEvent.pointerLeave(button)
        fireEvent.pointerMove(button)
      },
    ],
    ['focus', (button: HTMLElement) => tabTo(button)],
  ])('%s after the press opens it again', async (_name, arrive) => {
    vi.useFakeTimers()
    try {
      const button = renderPressButton()
      fireEvent.pointerMove(button)
      fireEvent.pointerDown(button)

      arrive(button)
      await wait(600)
      expect(tooltipContent()).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

// No `pointermove` follows once the pointer is outside the window, which Radix waits for.
describe('Tooltip on a trigger the pointer leaves the window from', () => {
  it('closes', async () => {
    render(
      <Tooltip delayDuration={0}>
        <TooltipTrigger>At the edge</TooltipTrigger>
        <TooltipContent>Label</TooltipContent>
      </Tooltip>,
    )
    const trigger = screen.getByRole('button', { name: 'At the edge' })
    fireEvent.pointerMove(trigger)
    await waitFor(() => expect(tooltipContent()).not.toBeNull())

    fireEvent.pointerLeave(trigger)
    expect(tooltipContent()).not.toBeNull()
    act(() => void document.documentElement.dispatchEvent(new MouseEvent('mouseleave')))
    expect(tooltipContent()).toBeNull()
  })
})

// A collapse chevron sets aria-expanded but opens no popup: its tooltip still
// shows while the block is expanded.
describe('Tooltip on a focus no key moved', () => {
  it.each([
    ['Tab', true],
    ['ArrowRight', true],
    ['Escape', false],
    ['Enter', false],
  ])('after %s, opens: %s', async (key, opens) => {
    render(
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger>Page actions</TooltipTrigger>
          <TooltipContent>More to do</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    )
    fireEvent.keyDown(document.body, { key })
    act(() => screen.getByRole('button', { name: 'Page actions' }).focus())
    expect(screen.queryByRole('tooltip') !== null).toBe(opens)
  })
})

describe('Tooltip on a disclosure button', () => {
  it('opens while the button is expanded', () => {
    render(
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" aria-expanded="true" aria-label="Collapse">
              v
            </button>
          </TooltipTrigger>
          <TooltipContent>Collapse</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    )
    tabTo(screen.getByRole('button', { name: 'Collapse' }))
    expect(tooltipContent()).not.toBeNull()
  })
})

describe('Escape on a tooltip', () => {
  it.each([
    ['is kept from what is behind an open popover', true, 0],
    ['reaches what is behind it with no popover open', false, 1],
  ])('%s', (_name, popoverOpen, reached) => {
    const heard = vi.fn()
    document.body.addEventListener('keydown', heard)
    try {
      render(
        <TooltipProvider>
          <Popover open={popoverOpen}>
            <PopoverContent aria-label="Format">Bold</PopoverContent>
          </Popover>
          <Tooltip>
            <TooltipTrigger>Undo</TooltipTrigger>
            <TooltipContent>Undo</TooltipContent>
          </Tooltip>
        </TooltipProvider>,
      )
      tabTo(screen.getByText('Undo'))
      expect(tooltipContent()).not.toBeNull()

      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(tooltipContent()).toBeNull()
      expect(heard).toHaveBeenCalledTimes(reached)
    } finally {
      document.body.removeEventListener('keydown', heard)
    }
  })
})
