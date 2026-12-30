/**
 * Tests for the Sheet component.
 *
 * Validates:
 *  - displayName is set on all exported components
 *  - ref forwarding for styled sub-components (Header, Footer)
 *  - a finger pulls a bottom sheet down, and the drawer to the left, away
 *  - useBottomSheetOpen follows open bottom sheets, stacked and uncontrolled ones included
 */

import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import * as React from 'react'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  useBottomSheetOpen,
} from '@/components/ui/sheet'

const BOTTOM_CAP = 'max-h-[calc(100dvh-var(--phone-header-h)-var(--safe-area-top))]'

// ---------------------------------------------------------------------------
// displayName
// ---------------------------------------------------------------------------

describe('Sheet displayName', () => {
  it.each([
    ['Sheet', Sheet],
    ['SheetTrigger', SheetTrigger],
    ['SheetContent', SheetContent],
    ['SheetBody', SheetBody],
    ['SheetHeader', SheetHeader],
    ['SheetFooter', SheetFooter],
    ['SheetTitle', SheetTitle],
    ['SheetDescription', SheetDescription],
  ])('%s has displayName', (name, Component) => {
    expect(Component.displayName).toBe(name)
  })
})

// ---------------------------------------------------------------------------
// ref forwarding — simple HTML sub-components
// ---------------------------------------------------------------------------

describe('Sheet ref forwarding', () => {
  it('SheetHeader forwards ref to div', () => {
    const ref = React.createRef<HTMLDivElement>()
    render(<SheetHeader ref={ref}>Header</SheetHeader>)
    expect(ref.current).toBeInstanceOf(HTMLDivElement)
    expect(ref.current?.getAttribute('data-slot')).toBe('sheet-header')
  })

  it('SheetFooter forwards ref to div', () => {
    const ref = React.createRef<HTMLDivElement>()
    render(<SheetFooter ref={ref}>Footer</SheetFooter>)
    expect(ref.current).toBeInstanceOf(HTMLDivElement)
    expect(ref.current?.getAttribute('data-slot')).toBe('sheet-footer')
  })
})

// ---------------------------------------------------------------------------
// a11y
// ---------------------------------------------------------------------------

describe('Sheet a11y', () => {
  it('has no accessibility violations', async () => {
    const { baseElement } = render(
      <Sheet open>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>Test Sheet</SheetTitle>
            <SheetDescription>Test description</SheetDescription>
          </SheetHeader>
          <p>Sheet body</p>
        </SheetContent>
      </Sheet>,
    )
    const results = await axe(baseElement, {
      rules: { region: { enabled: false } },
    })
    expect(results).toHaveNoViolations()
  })

  // The bottom-sheet shell is the shape the three fixes produce
  // together: a height-capped container whose SheetBody owns the scroll
  // region and forces the Radix viewport wrapper back to `block`. Drive it
  // with real interaction so the audit runs against a focused, typed-into
  // sheet rather than an inert first paint.
  it('bottom sheet with a SheetBody stays keyboard-operable and axe-clean after interaction', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn((e: React.SubmitEvent) => e.preventDefault())
    const { baseElement } = render(
      <Sheet open>
        <SheetContent side="bottom">
          <SheetHeader>
            <SheetTitle>Interactive Sheet</SheetTitle>
            <SheetDescription>Sheet with a scrollable body</SheetDescription>
          </SheetHeader>
          <SheetBody>
            <form onSubmit={onSubmit}>
              <label htmlFor="sheet-note">Note</label>
              <input id="sheet-note" name="note" />
              <button type="submit">Save note</button>
            </form>
          </SheetBody>
        </SheetContent>
      </Sheet>,
    )

    const input = screen.getByLabelText('Note')
    await user.type(input, 'hello')
    expect(input).toHaveValue('hello')
    await user.click(screen.getByRole('button', { name: 'Save note' }))
    expect(onSubmit).toHaveBeenCalledTimes(1)

    // The shell contract still holds with content and focus inside it.
    expect(screen.getByRole('dialog')).toHaveClass(BOTTOM_CAP)
    expect(input.closest('[data-slot="scroll-area-viewport"]')).toHaveClass('[&>div]:!block')

    const results = await axe(baseElement, { rules: { region: { enabled: false } } })
    expect(results).toHaveNoViolations()
  })
})

// ---------------------------------------------------------------------------
// SheetContent base classes — height/overflow/padding contract
// ---------------------------------------------------------------------------

describe('SheetContent base classes', () => {
  it('SheetContent is `flex flex-col overflow-hidden` on the 16/24 px gutter so SheetBody can constrain its height', () => {
    render(
      <Sheet open>
        <SheetContent aria-describedby={undefined}>
          <SheetHeader>
            <SheetTitle>Test Sheet</SheetTitle>
          </SheetHeader>
        </SheetContent>
      </Sheet>,
    )
    const dialog = screen.getByRole('dialog')
    // The view's own gutter, which widens at `md`; a `sm:` step would sit a
    // sheet's text 24 px in against a 16 px view gutter from 640 to 767 px.
    expect(dialog).toHaveClass('flex', 'flex-col', 'overflow-hidden', 'p-(--pane-gutter)')
    expect(dialog).not.toHaveClass('sm:p-6')
  })

  it.each([
    ['top', 'max-h-[calc(100dvh-2rem)]'],
    ['bottom', BOTTOM_CAP],
  ] as const)('%s sheets use the exact dynamic viewport height cap', (side, cap) => {
    render(
      <Sheet open>
        <SheetContent side={side} aria-describedby={undefined}>
          <SheetHeader>
            <SheetTitle>{side} Sheet</SheetTitle>
          </SheetHeader>
        </SheetContent>
      </Sheet>,
    )
    // The cap must live *in the primitive*, so an edge-anchored sheet whose
    // content exceeds the viewport bounds itself instead of pushing its
    // header off-screen under `overflow-hidden`. Exact token, and `dvh` —
    // `vh` measures against the tallest mobile-chrome state (docs/UX.md).
    expect(screen.getByRole('dialog')).toHaveClass(cap)
  })

  it('a caller className still wins over the primitive cap (deliberate overrides)', () => {
    render(
      <Sheet open>
        <SheetContent side="bottom" className="max-h-[90dvh]" aria-describedby={undefined}>
          <SheetHeader>
            <SheetTitle>Override Sheet</SheetTitle>
          </SheetHeader>
        </SheetContent>
      </Sheet>,
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveClass('max-h-[90dvh]')
    expect(dialog).not.toHaveClass(BOTTOM_CAP)
  })

  // A sheet spans the screen from edge to edge, so a radius would curve away
  // from the screen's own corner (docs/UX.md).
  it.each(['top', 'right', 'bottom', 'left'] as const)('%s sheets have square corners', (side) => {
    render(
      <Sheet open>
        <SheetContent side={side} aria-describedby={undefined}>
          <SheetHeader>
            <SheetTitle>{side} Sheet</SheetTitle>
          </SheetHeader>
        </SheetContent>
      </Sheet>,
    )
    expect(screen.getByRole('dialog').className).not.toMatch(/\brounded/)
  })

  // Both side-anchored arms, not just one: they are `h-full` already, so the
  // edge-anchored cap would be dead weight there — and a regression that added
  // it to only one side would otherwise slip through.
  it.each(['left', 'right'] as const)(
    '%s sheets do not inherit the top/bottom dynamic viewport height cap',
    (side) => {
      render(
        <Sheet open>
          <SheetContent side={side} aria-describedby={undefined}>
            <SheetHeader>
              <SheetTitle>{side} Sheet</SheetTitle>
            </SheetHeader>
          </SheetContent>
        </Sheet>,
      )
      const dialog = screen.getByRole('dialog')
      expect(dialog).toHaveClass('h-full')
      expect(dialog).not.toHaveClass('max-h-[calc(100dvh-2rem)]')
      expect(dialog).not.toHaveClass(BOTTOM_CAP)
    },
  )
})

// ---------------------------------------------------------------------------
// SheetBody — scrollable slot
// ---------------------------------------------------------------------------

describe('a press between the parts of a sheet', () => {
  it('leaves the focus in the field, and one on a part does not', () => {
    render(
      <Sheet open>
        <SheetContent side="bottom">
          <SheetHeader>
            <SheetTitle>Note</SheetTitle>
          </SheetHeader>
          <SheetBody>Text</SheetBody>
          <SheetFooter>
            <button type="button">Save</button>
          </SheetFooter>
        </SheetContent>
      </Sheet>,
    )
    // `fireEvent` answers whether the browser goes on to move the focus.
    const takesFocus = (selector: string) => {
      const part = document.querySelector(selector)
      if (part === null) throw new Error(selector)
      return fireEvent.mouseDown(part)
    }
    for (const slot of ['sheet-content', 'sheet-header', 'sheet-footer', 'scroll-area-viewport'])
      expect(takesFocus(`[data-slot="${slot}"]`), slot).toBe(false)
    expect(takesFocus('[data-slot="sheet-title"]')).toBe(true)
    expect(takesFocus('[data-slot="sheet-footer"] button')).toBe(true)
  })
})

describe('SheetBody', () => {
  it('renders children inside a flex-1 min-h-0 ScrollArea so the body owns the scroll', () => {
    render(
      <Sheet open>
        <SheetContent aria-describedby={undefined}>
          <SheetHeader>
            <SheetTitle>Test Sheet</SheetTitle>
          </SheetHeader>
          <SheetBody>
            <p data-testid="body-child">Body content</p>
          </SheetBody>
        </SheetContent>
      </Sheet>,
    )
    const child = screen.getByTestId('body-child')
    // SheetBody renders a ScrollArea wrapping a content div. Walk up to
    // the ScrollArea root (which carries data-slot="sheet-body") to
    // assert the height contract.
    const scrollRoot = child.closest('[data-slot="sheet-body"]')
    expect(scrollRoot).not.toBeNull()
    expect(scrollRoot).toHaveClass('flex-1', 'min-h-0', '-mx-(--pane-gutter)')
  })

  it('viewport carries the shared gutter and Radix width workaround classes', () => {
    render(
      <Sheet open>
        <SheetContent aria-describedby={undefined}>
          <SheetHeader>
            <SheetTitle>Test Sheet</SheetTitle>
          </SheetHeader>
          <SheetBody>
            <p data-testid="body-child">Body content</p>
          </SheetBody>
        </SheetContent>
      </Sheet>,
    )
    const child = screen.getByTestId('body-child')
    const viewport = child.closest('[data-slot="scroll-area-viewport"]')
    expect(viewport).not.toBeNull()
    expect(viewport).toHaveClass('px-(--pane-gutter)', '[&>div]:!block')
  })

  it('SheetBody forwards ref to the ScrollArea root', () => {
    const ref = React.createRef<HTMLDivElement>()
    render(
      <Sheet open>
        <SheetContent aria-describedby={undefined}>
          <SheetHeader>
            <SheetTitle>Test Sheet</SheetTitle>
          </SheetHeader>
          <SheetBody ref={ref}>
            <p>Body content</p>
          </SheetBody>
        </SheetContent>
      </Sheet>,
    )
    expect(ref.current).toBeInstanceOf(HTMLDivElement)
    expect(ref.current?.getAttribute('data-slot')).toBe('sheet-body')
  })

  // SheetBody extends ComponentProps<'div'> so a11y / test
  // attributes reach the scroll container (the body owns the scrollable region).
  it('forwards aria-* / data-* onto the scroll container', () => {
    render(
      <Sheet open>
        <SheetContent aria-describedby={undefined}>
          <SheetHeader>
            <SheetTitle>Test Sheet</SheetTitle>
          </SheetHeader>
          <SheetBody
            aria-label="Body region"
            aria-describedby="body-desc"
            data-testid="sheet-body"
            data-custom="x"
          >
            <p>Body content</p>
          </SheetBody>
        </SheetContent>
      </Sheet>,
    )
    const body = screen.getByTestId('sheet-body')
    expect(body.getAttribute('data-slot')).toBe('sheet-body')
    expect(body.getAttribute('aria-label')).toBe('Body region')
    expect(body.getAttribute('aria-describedby')).toBe('body-desc')
    expect(body.getAttribute('data-custom')).toBe('x')
  })
})

// ---------------------------------------------------------------------------
// useBottomSheetOpen
// ---------------------------------------------------------------------------

describe('useBottomSheetOpen', () => {
  function Probe(): React.ReactElement {
    return <output data-testid="probe">{String(useBottomSheetOpen())}</output>
  }

  function Sheets({
    a,
    b,
    side = 'bottom',
  }: {
    a: boolean
    b: boolean
    side?: 'bottom' | 'right'
  }): React.ReactElement {
    return (
      <>
        <Probe />
        <Sheet open={a}>
          <SheetContent side={side}>
            <SheetTitle>A</SheetTitle>
            <SheetDescription>A</SheetDescription>
          </SheetContent>
        </Sheet>
        <Sheet open={b}>
          <SheetContent side="bottom">
            <SheetTitle>B</SheetTitle>
            <SheetDescription>B</SheetDescription>
          </SheetContent>
        </Sheet>
      </>
    )
  }

  const probe = () => screen.getByTestId('probe').textContent

  it('stays true until the last of two stacked bottom sheets closes', () => {
    const { rerender } = render(<Sheets a={false} b={false} />)
    expect(probe()).toBe('false')
    rerender(<Sheets a b={false} />)
    expect(probe()).toBe('true')
    rerender(<Sheets a b />)
    rerender(<Sheets a={false} b />)
    expect(probe()).toBe('true')
    rerender(<Sheets a={false} b={false} />)
    expect(probe()).toBe('false')
  })

  it('follows a sheet its trigger opens and its close button closes', async () => {
    const user = userEvent.setup()
    render(
      <>
        <Probe />
        <Sheet>
          <SheetTrigger>Open</SheetTrigger>
          <SheetContent side="bottom">
            <SheetTitle>A</SheetTitle>
            <SheetDescription>A</SheetDescription>
          </SheetContent>
        </Sheet>
      </>,
    )
    expect(probe()).toBe('false')
    await user.click(screen.getByRole('button', { name: 'Open' }))
    expect(probe()).toBe('true')
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(probe()).toBe('false')
  })

  it('ignores a side sheet', () => {
    render(<Sheets a b={false} side="right" />)
    expect(probe()).toBe('false')
  })
})

// ---------------------------------------------------------------------------
// A finger that pulls it away
// ---------------------------------------------------------------------------

describe('a sheet pulled by a finger', () => {
  type Side = 'bottom' | 'left' | 'right' | 'top'

  interface PulledProps {
    side?: Side
    onOpenChange?: (open: boolean) => void
    open?: boolean
    children?: React.ReactNode
  }

  function pulled({ side = 'bottom', children, ...root }: PulledProps = {}) {
    const ui = (props: PulledProps) => (
      <Sheet defaultOpen {...props}>
        <SheetContent side={side}>
          <SheetTitle>Pulled</SheetTitle>
          <SheetDescription>Pulled</SheetDescription>
          {children}
        </SheetContent>
      </Sheet>
    )
    const view = render(ui(root))
    const sheet = screen.getByRole('dialog')
    sheet.getBoundingClientRect = () => new DOMRect(0, 0, 300, 600)
    return { ...view, ui, sheet }
  }

  /** A finger on `el` through `points`, `ms` between each; `up` lifts it. */
  function drag(el: Element, points: Array<[x: number, y: number]>, { ms = 200, up = true } = {}) {
    let now = 1000
    const send = (type: string, touches: Array<{ clientX: number; clientY: number }>) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'touches', { value: touches })
      Object.defineProperty(event, 'changedTouches', { value: touches })
      Object.defineProperty(event, 'timeStamp', { value: now })
      fireEvent(el, event)
    }
    for (const [i, [clientX, clientY]] of points.entries()) {
      if (i > 0) now += ms
      send(i === 0 ? 'touchstart' : 'touchmove', [{ clientX, clientY }])
    }
    if (up) send('touchend', [])
  }
  const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))
  const isOpen = () => screen.queryByRole('dialog') !== null

  it.each<[Side, [number, number], string]>([
    ['bottom', [100, 190], '0 90px'],
    ['left', [10, 100], '-90px'],
    ['right', [190, 100], ''],
    ['top', [100, 10], ''],
  ])('a %s sheet follows the finger', (side, to, translate) => {
    const { sheet } = pulled({ side })
    drag(sheet, [[100, 100], to], { up: false })
    expect(sheet.style.translate).toBe(translate)
  })

  it.each<[Side, [number, number], boolean]>([
    ['bottom', [100, 300], true],
    ['bottom', [100, 301], false],
    ['left', [0, 100], true],
    ['left', [-1, 100], false],
  ])('a slow pull of a %s sheet to %j leaves it open: %s', async (side, to, open) => {
    const { sheet } = pulled({ side })
    const partWay: [number, number] = side === 'bottom' ? [100, 120] : [80, 100]
    drag(sheet, [[100, 100], partWay, to], { ms: 390 })
    await frame()
    expect(isOpen()).toBe(open)
    // Back in its place.
    if (open) expect(sheet.getAttribute('style') ?? '').not.toMatch(/translate|transition/)
  })

  it.each([
    [81, 200, true],
    [41, 80, false],
    [41, 100, true],
    [40, 10, true],
  ])('a flick of %i px in %i ms leaves it open: %s', async (travel, ms, open) => {
    const { sheet } = pulled()
    drag(
      sheet,
      [
        [100, 100],
        [100, 100 + travel],
      ],
      { ms },
    )
    await frame()
    expect(isOpen()).toBe(open)
  })

  it.each<[string, Array<[number, number]>, number]>([
    [
      'sideways first',
      [
        [100, 100],
        [130, 110],
        [130, 400],
      ],
      20,
    ],
    [
      'up first',
      [
        [100, 100],
        [100, 80],
        [100, 400],
      ],
      20,
    ],
    [
      'after a hold',
      [
        [100, 100],
        [100, 400],
      ],
      401,
    ],
  ])('a finger that goes %s moves nothing', async (_name, points, ms) => {
    const { sheet } = pulled()
    drag(sheet, points, { ms })
    expect(sheet.style.translate).toBe('')
    await frame()
    expect(isOpen()).toBe(true)
  })

  it.each([
    ['scrolled rows', (el: HTMLElement) => (el.scrollTop = 20)],
    ['a slider', (el: HTMLElement) => (el.style.touchAction = 'none')],
    ['a reader’s pages', (el: HTMLElement) => (el.style.overscrollBehaviorY = 'none')],
  ])('%s keep the finger', (_name, make) => {
    pulled({
      children: (
        <div data-testid="inner">
          <b>row</b>
        </div>
      ),
    })
    make(screen.getByTestId('inner'))
    drag(screen.getByText('row'), [
      [100, 100],
      [100, 400],
    ])
    expect(isOpen()).toBe(true)
  })

  it('a second finger stops nothing the first began, and starts nothing', () => {
    const { sheet } = pulled()
    const touches = [
      { clientX: 100, clientY: 100 },
      { clientX: 200, clientY: 100 },
    ]
    fireEvent.touchStart(sheet, { touches, changedTouches: touches })
    const moved = [{ clientX: 100, clientY: 400 }]
    fireEvent.touchMove(sheet, { touches: moved, changedTouches: moved })
    expect(sheet.style.translate).toBe('')
    drag(
      sheet,
      [
        [100, 100],
        [100, 150],
      ],
      { up: false },
    )
    fireEvent.touchStart(sheet, { touches, changedTouches: touches })
    expect(sheet.style.translate).toBe('0 50px')
    fireEvent.touchCancel(sheet)
    expect(sheet.style.translate).toBe('')
  })

  it('goes back when what holds it keeps it open, and tells it once', async () => {
    const onOpenChange = vi.fn()
    const { sheet } = pulled({ open: true, onOpenChange })
    drag(sheet, [
      [100, 100],
      [100, 500],
    ])
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
    await frame()
    expect(sheet.style.translate).toBe('')
  })

  it('stays where a tap outside is refused, a recording one', async () => {
    const onOpenChange = vi.fn()
    render(
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent side="bottom" onInteractOutside={(e) => e.preventDefault()}>
          <SheetTitle>Recording</SheetTitle>
          <SheetDescription>Recording</SheetDescription>
        </SheetContent>
      </Sheet>,
    )
    const sheet = screen.getByRole('dialog')
    drag(sheet, [
      [100, 100],
      [100, 500],
    ])
    expect(onOpenChange).not.toHaveBeenCalled()
    await frame()
    expect(sheet.style.translate).toBe('')
  })

  it('opens in its place again before its exit has ended', () => {
    // An exit animation, which keeps the closed sheet's element until it ends.
    const exit = document.createElement('style')
    exit.textContent = '[data-state="closed"] { animation-name: exit }'
    document.head.append(exit)
    onTestFinished(() => exit.remove())
    const onOpenChange = vi.fn()
    const { sheet, rerender, ui } = pulled({ open: true, onOpenChange })
    drag(sheet, [
      [100, 100],
      [100, 500],
    ])
    rerender(ui({ open: false, onOpenChange }))
    expect(sheet).toHaveAttribute('data-state', 'closed')
    expect(sheet.style.translate).toBe('0 400px')
    rerender(ui({ open: true, onOpenChange }))
    expect(screen.getByRole('dialog')).toBe(sheet)
    expect(sheet.style.translate).toBe('')
  })

  it('leaves alone a finger in a sheet it opened', () => {
    pulled({
      children: (
        <Sheet defaultOpen>
          <SheetContent side="right">
            <SheetTitle>Inner</SheetTitle>
            <SheetDescription>Inner</SheetDescription>
          </SheetContent>
        </Sheet>
      ),
    })
    drag(
      screen.getByRole('dialog', { name: 'Inner' }),
      [
        [100, 100],
        [100, 500],
      ],
      { up: false },
    )
    const outer = screen.getAllByText('Pulled')[0]?.closest<HTMLElement>('[role="dialog"]')
    expect(outer?.style.translate).toBe('')
  })
})
