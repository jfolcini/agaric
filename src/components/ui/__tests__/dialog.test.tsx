/**
 * Tests for the Dialog component.
 *
 * Validates:
 *  - displayName is set on all exported components
 *  - ref forwarding for styled sub-components (Header, Footer, Title, Description)
 *  - a press in a toast leaves the dialog open, as does the second press of the double click
 *    that opened it; one elsewhere outside closes it
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import * as React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { uncaughtErrors } from '@/__tests__/helpers/uncaught-errors'
import { AlertDialog, AlertDialogContent, AlertDialogTitle } from '@/components/ui/alert-dialog'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'

// ---------------------------------------------------------------------------
// displayName
// ---------------------------------------------------------------------------

describe('Dialog displayName', () => {
  it.each([
    ['Dialog', Dialog],
    ['DialogTrigger', DialogTrigger],
    ['DialogPortal', DialogPortal],
    ['DialogOverlay', DialogOverlay],
    ['DialogContent', DialogContent],
    ['DialogBody', DialogBody],
    ['DialogHeader', DialogHeader],
    ['DialogFooter', DialogFooter],
    ['DialogTitle', DialogTitle],
    ['DialogDescription', DialogDescription],
  ])('%s has displayName', (name, Component) => {
    expect(Component.displayName).toBe(name)
  })
})

// ---------------------------------------------------------------------------
// ref forwarding — simple HTML sub-components
// ---------------------------------------------------------------------------

describe('Dialog ref forwarding', () => {
  it('DialogHeader forwards ref to div', () => {
    const ref = React.createRef<HTMLDivElement>()
    render(<DialogHeader ref={ref}>Header</DialogHeader>)
    expect(ref.current).toBeInstanceOf(HTMLDivElement)
    expect(ref.current?.getAttribute('data-slot')).toBe('dialog-header')
  })

  it('DialogFooter forwards ref to div', () => {
    const ref = React.createRef<HTMLDivElement>()
    render(<DialogFooter ref={ref}>Footer</DialogFooter>)
    expect(ref.current).toBeInstanceOf(HTMLDivElement)
    expect(ref.current?.getAttribute('data-slot')).toBe('dialog-footer')
  })
})

// ---------------------------------------------------------------------------
// Responsive viewport cap
// ---------------------------------------------------------------------------

describe('DialogContent viewport cap', () => {
  it('caps height to dynamic viewport with flex-col + overflow-hidden so the body scrolls', () => {
    // DialogContent owns the viewport cap + pinned header/footer;
    // DialogBody owns the scrollable region.
    const { baseElement } = render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
          <DialogDescription>Description</DialogDescription>
        </DialogContent>
      </Dialog>,
    )
    const content = baseElement.querySelector('[data-slot="dialog-content"]')
    expect(content).not.toBeNull()
    expect(content?.className).toContain('max-h-[calc(100dvh-2rem)]')
    expect(content?.className).toContain('flex')
    expect(content?.className).toContain('flex-col')
    expect(content?.className).toContain('overflow-hidden')
  })

  // Dialogs sit at the modal radius tier (rounded-xl, 14px) — rounder
  // than in-flow cards (rounded-lg) so a modal never reads softer than the
  // card beneath it.
  it('uses the modal radius tier (rounded-xl)', () => {
    const { baseElement } = render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
          <DialogDescription>Description</DialogDescription>
        </DialogContent>
      </Dialog>,
    )
    const content = baseElement.querySelector('[data-slot="dialog-content"]')
    expect(content?.className).toContain('rounded-xl')
    expect(content?.className).not.toContain('rounded-lg')
  })

  it('DialogBody renders a ScrollArea-backed slot with the flex-1 min-h-0 scroll pattern', () => {
    const { baseElement } = render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
          <DialogDescription>Description</DialogDescription>
          <DialogBody>
            <p>Body</p>
          </DialogBody>
        </DialogContent>
      </Dialog>,
    )
    const body = baseElement.querySelector('[data-slot="dialog-body"]')
    expect(body).not.toBeNull()
    expect(body?.className).toContain('flex-1')
    expect(body?.className).toContain('min-h-0')
  })

  it('DialogBody viewport carries the shared gutter and Radix width workaround classes', () => {
    const { baseElement } = render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
          <DialogDescription>Description</DialogDescription>
          <DialogBody>
            <p>Body</p>
          </DialogBody>
        </DialogContent>
      </Dialog>,
    )
    const viewport = baseElement.querySelector('[data-slot="scroll-area-viewport"]')
    expect(viewport).not.toBeNull()
    expect(viewport).toHaveClass('px-6', '[&>div]:!block')
  })
})

// ---------------------------------------------------------------------------
// DialogBody attribute forwarding
// ---------------------------------------------------------------------------

describe('DialogBody attribute forwarding', () => {
  it('forwards aria-* / data-* onto the scroll container', () => {
    const { baseElement } = render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
          <DialogDescription>Description</DialogDescription>
          <DialogBody
            aria-label="Body region"
            aria-describedby="body-desc"
            data-testid="dialog-body"
            data-custom="x"
          >
            <p>Body</p>
          </DialogBody>
        </DialogContent>
      </Dialog>,
    )
    const body = baseElement.querySelector('[data-slot="dialog-body"]')
    expect(body).not.toBeNull()
    expect(body?.getAttribute('aria-label')).toBe('Body region')
    expect(body?.getAttribute('aria-describedby')).toBe('body-desc')
    expect(body?.getAttribute('data-testid')).toBe('dialog-body')
    expect(body?.getAttribute('data-custom')).toBe('x')
  })

  it('forwards ref to the scroll container', () => {
    const ref = React.createRef<HTMLDivElement>()
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
          <DialogDescription>Description</DialogDescription>
          <DialogBody ref={ref}>
            <p>Body</p>
          </DialogBody>
        </DialogContent>
      </Dialog>,
    )
    expect(ref.current).toBeInstanceOf(HTMLDivElement)
    expect(ref.current?.getAttribute('data-slot')).toBe('dialog-body')
  })
})

// ---------------------------------------------------------------------------
// a11y
// ---------------------------------------------------------------------------

describe('DialogContent outside presses (#7165)', () => {
  function Harness({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
    return (
      <>
        <ol data-sonner-toaster="">
          <li>
            <button type="button">Close toast</button>
          </li>
        </ol>
        <button type="button">Elsewhere</button>
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogTitle>Title</DialogTitle>
            <DialogDescription>Description</DialogDescription>
          </DialogContent>
        </Dialog>
      </>
    )
  }

  // A modal sets `pointer-events: none` on the body, which user-event honours.
  const press = (name: string) =>
    userEvent
      .setup({ pointerEventsCheck: 0 })
      .click(screen.getByRole('button', { name, hidden: true }))

  it('stays open for a press in a toast', async () => {
    const onOpenChange = vi.fn()
    render(<Harness onOpenChange={onOpenChange} />)
    await press('Close toast')
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('closes for a press elsewhere outside', async () => {
    const onOpenChange = vi.fn()
    render(<Harness onOpenChange={onOpenChange} />)
    await press('Elsewhere')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it.each([
    ['Dialog', Dialog, DialogContent, DialogTitle, 'dialog-overlay'],
    ['Sheet', Sheet, SheetContent, SheetTitle, 'sheet-overlay'],
  ] as const)('the scrim of a %s ignores the second press of a double click', async (...on) => {
    const [, Root, Content, Title, slot] = on
    function Opener() {
      const [open, setOpen] = React.useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open
          </button>
          <Root open={open} onOpenChange={setOpen}>
            <Content aria-describedby={undefined}>
              <Title>Title</Title>
              <input aria-label="Name" />
            </Content>
          </Root>
        </>
      )
    }
    render(<Opener />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Open' }))
    const field = await screen.findByRole('textbox', { name: 'Name' })
    act(() => field.focus())
    const scrim = document.querySelector<HTMLElement>(`[data-slot="${slot}"]`) as HTMLElement
    const pressScrim = (detail: number) => {
      fireEvent.pointerDown(scrim)
      const kept = fireEvent.mouseDown(scrim, { detail })
      fireEvent.click(scrim, { detail })
      return kept
    }
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(pressScrim(2)).toBe(false)
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(field).toBeInTheDocument()
    expect(pressScrim(1)).toBe(true)
    await waitFor(() => expect(field).not.toBeInTheDocument())
  })
})

// The New page window opened at boot kept its title unfocused: the journal's editor,
// opening behind it, took the focus and the focus trap did not take it back.
// That a half-typed title survives it is `e2e/new-page-dialog.spec.ts`: jsdom lets a
// focus change go on after a blur handler moved the focus.
describe('an autoFocus field in a modal', () => {
  it.each([
    ['Dialog', Dialog, DialogContent, DialogTitle],
    ['AlertDialog', AlertDialog, AlertDialogContent, AlertDialogTitle],
    ['Sheet', Sheet, SheetContent, SheetTitle],
  ] as const)('of a %s keeps the focus from what is behind it', (_name, Root, Content, Title) => {
    render(
      <React.StrictMode>
        <button type="button">Behind</button>
        <Root open>
          <Content aria-describedby={undefined}>
            <Title>Title</Title>
            <input aria-label="First" />
            {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- what is tested */}
            <input aria-label="Name" autoFocus />
          </Content>
        </Root>
      </React.StrictMode>,
    )
    const field = screen.getByRole('textbox', { name: 'Name' })
    expect(field).toHaveFocus()

    act(() => screen.getByRole('button', { name: 'Behind', hidden: true }).focus())
    expect(field).toHaveFocus()
  })

  it('lets the focus go where nothing takes it', () => {
    render(
      <Dialog open>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Title</DialogTitle>
          <input aria-label="Name" />
        </DialogContent>
      </Dialog>,
    )
    const errors = uncaughtErrors()
    fireEvent.blur(screen.getByRole('textbox', { name: 'Name' }), { relatedTarget: null })
    expect(errors).toEqual([])
  })

  // The journal's day comes in after the window has opened: Radix hid what was there then, and
  // never what holds a live region.
  it('keeps the focus from what came in behind it later', () => {
    const app = (late: boolean) => (
      <div id="root">
        <div aria-live="polite" />
        {late && <button type="button">Late</button>}
        <Dialog open>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>Title</DialogTitle>
            {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- what is tested */}
            <input aria-label="Name" autoFocus />
          </DialogContent>
        </Dialog>
      </div>
    )
    const { rerender } = render(app(false))
    rerender(app(true))
    act(() => screen.getByRole('button', { name: 'Late' }).focus())
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus()
  })
})

describe('Dialog a11y', () => {
  it('has no accessibility violations', async () => {
    const { baseElement } = render(
      <Dialog open>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Test Dialog</DialogTitle>
            <DialogDescription>Test description</DialogDescription>
          </DialogHeader>
          <p>Dialog body</p>
        </DialogContent>
      </Dialog>,
    )
    const results = await axe(baseElement, {
      rules: { region: { enabled: false } },
    })
    expect(results).toHaveNoViolations()
  })
})
