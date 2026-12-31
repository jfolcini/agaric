/**
 * Tests for the Popover components.
 *
 * Validates:
 *  - displayName is set on all exports
 *  - PopoverContent forwards ref
 *  - Render output and a11y compliance
 *  - `sheetTitle`: a bottom sheet on a phone, an anchored popover elsewhere
 */

import { act, fireEvent, render, screen } from '@testing-library/react'
import * as React from 'react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  AnchoredPopoverContent,
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'

const mockUsePhoneLayout = vi.hoisted(() => vi.fn(() => false))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: mockUsePhoneLayout }))

beforeEach(() => {
  mockUsePhoneLayout.mockReturnValue(false)
})

describe('Popover displayNames', () => {
  it('Popover has displayName', () => {
    expect(Popover.displayName).toBe('Popover')
  })

  it('PopoverTrigger has displayName', () => {
    expect(PopoverTrigger.displayName).toBe('PopoverTrigger')
  })

  it('PopoverAnchor has displayName', () => {
    expect(PopoverAnchor.displayName).toBe('PopoverAnchor')
  })

  it('PopoverContent has displayName', () => {
    expect(PopoverContent.displayName).toBe('PopoverContent')
  })
})

describe('PopoverContent', () => {
  it('forwards ref to the content element', async () => {
    const ref = React.createRef<HTMLDivElement>()

    render(
      <Popover defaultOpen>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent aria-label="Popover" ref={ref}>
          Popover body
        </PopoverContent>
      </Popover>,
    )

    const content = await screen.findByText('Popover body')
    expect(content).toBeInTheDocument()
    expect(ref.current).toBeInstanceOf(HTMLDivElement)
    expect(ref.current?.getAttribute('data-slot')).toBe('popover-content')
  })

  it('is never wider than the window, whatever width its caller gives it', async () => {
    render(
      <Popover defaultOpen>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent aria-label="Popover" className="w-auto">
          Popover body
        </PopoverContent>
      </Popover>,
    )

    expect(await screen.findByText('Popover body')).toHaveClass(
      'w-auto',
      'max-w-[calc(100vw-2rem)]',
    )
  })

  it('renders with data-slot="popover-content"', async () => {
    render(
      <Popover defaultOpen>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent aria-label="Popover">Content here</PopoverContent>
      </Popover>,
    )

    const content = await screen.findByText('Content here')
    expect(content.closest('[data-slot="popover-content"]')).toBeInTheDocument()
  })

  it('leaves the focus with a popover opened just after it closed, which would close otherwise', async () => {
    render(
      <>
        <Popover>
          <PopoverTrigger>First</PopoverTrigger>
          <PopoverContent aria-label="First">First body</PopoverContent>
        </Popover>
        <Popover>
          <PopoverTrigger>Second</PopoverTrigger>
          <PopoverContent aria-label="Second">
            <input aria-label="Field" />
          </PopoverContent>
        </Popover>
      </>,
    )
    const first = screen.getByRole('button', { name: 'First' })
    fireEvent.click(first)
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())

    fireEvent.keyDown(screen.getByText('First body'), { key: 'Escape' })
    expect(screen.queryByText('First body')).not.toBeInTheDocument()
    // Before the timer that gives the first trigger the focus back.
    fireEvent.click(screen.getByRole('button', { name: 'Second' }))
    act(() => void vi.runAllTimers())
    expect(screen.getByLabelText('Field')).toHaveFocus()

    fireEvent.keyDown(screen.getByLabelText('Field'), { key: 'Escape' })
    act(() => void vi.runAllTimers())
    expect(screen.getByRole('button', { name: 'Second' })).toHaveFocus()
  })

  // The cap is Radix's collision-aware available height, with the old
  // `100dvh` expression demoted to a fallback for when that var is unset — in
  // practice, jsdom/happy-dom, where nothing ever lays the popper out enough
  // to run the `size()` middleware's `apply`. It's not `avoidCollisions={false}`:
  // that only gates `shift`/`flip` in `@radix-ui/react-popper`, not `size()`.
  // It cannot be `100dvh` alone: on Android the soft keyboard does not shrink
  // the layout viewport, so a `dvh` cap let popovers extend under the
  // keyboard and past the top of the screen. The Radix var, by contrast, IS
  // keyboard-aware on its own — floating-ui measures the collision boundary
  // with `window.visualViewport` — which is why the popover does not (and must
  // not) also add the keyboard height as bottom `collisionPadding`; that would
  // subtract it twice. The HEIGHT CAP specifically is covered end-to-end in
  // `e2e/formatting-toolbar-mobile.spec.ts` (it asserts the available-height
  // variable). That spec does NOT cover `collisionPadding`'s 4px inset —
  // nothing does; see the `collisionPadding` block below, which says so. The
  // two statements are about different geometry, not in conflict.
  it('caps height to the collision-aware available height, falling back to the dynamic viewport', async () => {
    render(
      <Popover defaultOpen>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent aria-label="Popover">Content</PopoverContent>
      </Popover>,
    )
    const content = await screen.findByText('Content')
    const root = content.closest('[data-slot="popover-content"]')
    expect(root).not.toBeNull()
    expect(root?.className).toContain(
      'max-h-[max(var(--radix-popover-content-available-height,calc(100dvh-4rem)),8rem)]',
    )
  })

  // `collisionPadding` defaults to `EDGE_PADDING_PX` (4px), not
  // Radix's own default of `0`. That default is real geometry, not
  // decoration: it feeds `detectOverflow`'s `paddingObject`, which
  // floating-ui's `size()` folds into `maximumClippingHeight` for every
  // popover in the app (31 production call sites, none of which pass the
  // prop; #4339 estimated ~45, but 31 is the measured figure) — see the
  // comment on `EDGE_PADDING_PX` in `../popover.tsx` for the full chain.
  //
  // That geometry only manifests once `size()` actually lays the popper out,
  // which happy-dom never does (the same reason the max-height test above
  // asserts the class expression rather than a computed pixel value). A
  // render-based test can't tell a real 4px inset from Radix's 0px default,
  // because `collisionPadding` isn't reflected anywhere in the DOM — no
  // attribute, no style — until layout runs. So this asserts the one thing
  // this environment CAN observe: that `PopoverContent`'s default flows
  // through to the underlying Radix element unchanged. It calls
  // `AnchoredPopoverContent` as a plain function rather than rendering it — React 19
  // allows `ref` as an ordinary prop, so the component is a plain arrow
  // function with no ref-forwarding wrapper of any kind, and calling it runs
  // exactly the body React would run — and reads the element tree it returns
  // directly, with no DOM involved. (The wrapper is named without using the
  // legacy API's identifier on purpose: `no-legacy-react-apis` is a text
  // scan, so spelling it out here would fail the hook on a comment.) That
  // is deliberately narrower than "the popover avoids the viewport edge by
  // 4px"; it goes red the moment the default itself regresses (removed, or
  // drifts from 4), which is what shipped untested at #4339. NOTHING covers
  // that wider, real-browser claim: grepping `collisionPadding` and
  // `data-side` across `e2e/` finds only comment mentions, and the one spec
  // that touches this area (the height-cap test above,
  // `e2e/formatting-toolbar-mobile.spec.ts`) asserts the available-height
  // variable, not the 4px inset. Stated here, in full, rather than restated
  // in `../popover.tsx`'s docblock too — that file's `EDGE_PADDING_PX`
  // comment points back to this paragraph instead, so the claim has one
  // home and cannot go stale in one copy while the other still reads as
  // current.
  // The direct-call technique is hook-fragile: `PopoverContent` reads the
  // popover's sheet context, so these tests call its hook-free anchored form,
  // `AnchoredPopoverContent`, which carries the default.
  // Both direct-call tests assume `PopoverContent` returns exactly
  // Portal -> Content. If a wrapper element is ever inserted between them,
  // `portal.props.children` is undefined and the padding assertion dies with
  // a TypeError naming neither the padding nor the shape change. Assert the
  // shape first so the failure says which of the two actually broke.
  //
  // The shape check and the `collisionPadding`-key
  // check used to be ONE `expect`, both worded as "retarget these tests".
  // That misattributes the case where the shape is still exactly
  // Portal -> Content but `collisionPadding` itself is gone (the
  // destructure default AND the `collisionPadding={collisionPadding}` JSX
  // forward both deleted): the child element and its props object both
  // exist, so this is not a test-shape problem at all, it's the #4339
  // default (or its forwarding) regressing in `PopoverContent` — and a
  // maintainer told to "retarget the tests" for that would be chasing the
  // wrong file. Splitting into two `expect`s gives each failure its own,
  // correctly-attributed message.
  const contentOf = (portal: { props: { children?: { props?: Record<string, unknown> } } }) => {
    const props = portal.props.children?.props
    // Shape check keys on `data-slot`, not mere props EXISTENCE: an
    // inserted wrapper element (say, a `<div>` between Portal and Content)
    // has a props object of its own too — `{ children: <Content .../> }` —
    // so a bare `props !== undefined` check would sail straight through a
    // broken shape and land on the `collisionPadding` check below holding
    // the WRONG props object, misreporting a shape break as a removed
    // default. `data-slot="popover-content"` is set unconditionally in the
    // JSX below, independent of `collisionPadding`'s fate, so it reads back
    // true exactly when the child under Portal really is `Content`.
    expect(
      props?.['data-slot'] === 'popover-content',
      'PopoverContent no longer returns Portal -> Content; retarget these direct-call tests rather than relaxing them',
    ).toBe(true)
    // Checking that `collisionPadding` is PRESENT, not merely that `props`
    // exists: an inserted wrapper element has props of its own, so a
    // `toBeDefined()` on `props` passes and the real assertion then fails as
    // an opaque "expected undefined to be 4". Keying on the prop under test
    // is what makes the removed-default case say so, distinctly from the
    // shape check above.
    expect(
      props !== undefined && 'collisionPadding' in props,
      'PopoverContent returns Portal -> Content, but no longer forwards collisionPadding at all — the #4339 default (or its forwarding) regressed, not these tests',
    ).toBe(true)
    return portal.props.children as { props: { collisionPadding?: number } }
  }

  // The `4` is restated here rather than imported. `EDGE_PADDING_PX` is not
  // exported, and exporting it so this arm could assert against the source of
  // truth would make the arm follow the constant instead of pinning it — a
  // bump to 8 would then redden nothing. Restating it keeps this a deliberate
  // change-detector: bumping the default is a decision that should have to
  // touch its test, test title included.
  it('defaults collisionPadding to EDGE_PADDING_PX (4), not Radix default of 0', () => {
    const portal = AnchoredPopoverContent({ children: 'Content' })
    expect(contentOf(portal).props.collisionPadding).toBe(4)
  })

  // A default and a hardcoded constant both satisfy the assertion above —
  // neither proves a caller-supplied value actually reaches Radix instead of
  // being clobbered by the default. This is the failure class #4339 is about
  // in the first place: an app-wide value change with nothing pinning the
  // contract around it. Same direct-call technique as the default test.
  it('still passes through a caller-supplied collisionPadding instead of forcing the default', () => {
    const portal = AnchoredPopoverContent({ children: 'Content', collisionPadding: 12 })
    expect(contentOf(portal).props.collisionPadding).toBe(12)
  })

  it('has no a11y violations', async () => {
    const { baseElement } = render(
      <Popover defaultOpen>
        <PopoverTrigger>Open popover</PopoverTrigger>
        <PopoverContent aria-label="Popover content">Accessible popover content</PopoverContent>
      </Popover>,
    )
    const results = await axe(baseElement)
    expect(results).toHaveNoViolations()
  })
})

describe('Popover sheetTitle (the phone form)', () => {
  function renderPicker(sheetTitle?: string) {
    return render(
      <Popover {...(sheetTitle === undefined ? {} : { sheetTitle })}>
        <PopoverTrigger>Open picker</PopoverTrigger>
        <PopoverContent className="w-64 p-3" aria-label="Tag picker">
          <input aria-label="Search tags" />
        </PopoverContent>
      </Popover>,
    )
  }

  it('is a bottom sheet named by the title on a phone', async () => {
    mockUsePhoneLayout.mockReturnValue(true)
    const { baseElement } = renderPicker('Add tag')
    fireEvent.click(screen.getByRole('button', { name: 'Open picker' }))

    const sheet = await screen.findByRole('dialog', { name: 'Add tag' })
    expect(sheet).toHaveAttribute('data-slot', 'sheet-content')
    expect(sheet.className).toContain('bottom-0')
    expect(screen.getByRole('textbox', { name: 'Search tags' })).toBeInTheDocument()
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull()
    // The anchored box's width and padding do not narrow the sheet's body.
    const body = screen.getByRole('textbox', { name: 'Search tags' }).parentElement
    expect(body).toHaveClass('w-auto', 'p-0')
    expect(body).not.toHaveClass('w-64')
    expect(await axe(baseElement)).toHaveNoViolations()
  })

  it('stays an anchored popover off a phone', async () => {
    const { baseElement } = renderPicker('Add tag')
    fireEvent.click(screen.getByRole('button', { name: 'Open picker' }))

    const content = await screen.findByRole('dialog', { name: 'Tag picker' })
    expect(content).toHaveAttribute('data-slot', 'popover-content')
    expect(document.querySelector('[data-slot="sheet-content"]')).toBeNull()
    expect(await axe(baseElement)).toHaveNoViolations()
  })

  it('without sheetTitle stays anchored on a phone', async () => {
    mockUsePhoneLayout.mockReturnValue(true)
    renderPicker()
    fireEvent.click(screen.getByRole('button', { name: 'Open picker' }))

    expect(await screen.findByRole('dialog', { name: 'Tag picker' })).toHaveAttribute(
      'data-slot',
      'popover-content',
    )
  })

  it('leaves a plain popover nested in its sheet anchored', async () => {
    mockUsePhoneLayout.mockReturnValue(true)
    render(
      <Popover sheetTitle="Add filter" defaultOpen>
        <PopoverTrigger>Open filter</PopoverTrigger>
        <PopoverContent aria-label="Add filter">
          <Popover defaultOpen>
            <PopoverTrigger>Pick colour</PopoverTrigger>
            <PopoverContent aria-label="Colours">Swatches</PopoverContent>
          </Popover>
        </PopoverContent>
      </Popover>,
    )

    expect(await screen.findByRole('dialog', { name: 'Add filter' })).toHaveAttribute(
      'data-slot',
      'sheet-content',
    )
    expect(await screen.findByText('Swatches')).toHaveAttribute('data-slot', 'popover-content')
  })
})
