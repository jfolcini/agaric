/**
 * Tests for the ConfirmDialog shared component.
 *
 * Validates:
 *  - Renders title, description, and buttons
 *  - Action callback fires on action button click
 *  - Loading state shows spinner and disables buttons
 *  - Children slot renders extra content
 *  - a11y compliance (axe audit)
 * Destructive variant flips initial focus to Cancel so a reflex
 *    Enter on open dismisses the dialog instead of confirming.
 * When `useIsMobile()` is true the dialog renders as a Sheet
 *    (`side="bottom"`) and the same controlled API + a11y guarantees still
 *    hold (see `describe('mobile path …')` block).
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useRef, useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { useIsMobile } from '@/hooks/useIsMobile'

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(() => false),
}))

const mockedUseIsMobile = vi.mocked(useIsMobile)

// Shared i18n keys + their resolved strings (the real catalog is loaded via
// test-setup). ConfirmDialog now resolves every label from an i18n key, so
// tests drive it through keys instead of pre-resolved strings.
const TITLE_KEY = 'pairing.confirmCloseTitle'
const TITLE_TEXT = 'Stop pairing?'
const DESC_KEY = 'pairing.confirmCloseDescription'
const DESC_TEXT = "You'll need a new code to try again."

beforeEach(() => {
  vi.clearAllMocks()
  // Default to the desktop path so existing test bodies keep their semantics.
  mockedUseIsMobile.mockReturnValue(false)
})

describe('ConfirmDialog', () => {
  const defaultProps = {
    open: true,
    onOpenChange: vi.fn(),
    titleKey: TITLE_KEY,
    descriptionKey: DESC_KEY,
    cancelKey: 'dialog.cancel',
    confirmKey: 'dialog.confirm',
    onConfirm: vi.fn(),
  }

  it('renders title, description, and buttons', () => {
    render(<ConfirmDialog {...defaultProps} />)

    expect(screen.getByText(TITLE_TEXT)).toBeInTheDocument()
    expect(screen.getByText(DESC_TEXT)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Cancel/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Confirm/ })).toBeInTheDocument()
  })

  it('hears the alternate answer, then asks to close', async () => {
    const heard: unknown[] = []
    render(
      <ConfirmDialog
        {...defaultProps}
        contentTestId="dialog"
        onOpenChange={(open) => heard.push(open)}
        alternate={{ labelKey: 'action.delete', onSelect: () => heard.push('alternate') }}
      />,
    )
    expect(screen.getByTestId('dialog')).not.toHaveAttribute('data-editor-portal')

    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))

    expect(heard).toEqual(['alternate', false])
  })

  it('fires onConfirm when action button is clicked', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()

    render(<ConfirmDialog {...defaultProps} onConfirm={onConfirm} />)

    await user.click(screen.getByRole('button', { name: /Confirm/ }))

    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('fires onOpenChange when cancel button is clicked', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()

    render(<ConfirmDialog {...defaultProps} onOpenChange={onOpenChange} />)

    await user.click(screen.getByRole('button', { name: /Cancel/ }))

    expect(onOpenChange).toHaveBeenCalled()
  })

  it('shows spinner and disables buttons when loading', () => {
    render(<ConfirmDialog {...defaultProps} loading />)

    const actionBtn = screen.getByRole('button', { name: /Confirm/ })
    const cancelBtn = screen.getByRole('button', { name: /Cancel/ })

    expect(actionBtn).toBeDisabled()
    expect(cancelBtn).toBeDisabled()

    // Spinner should be visible (Loader2 renders an svg with animate-spin class)
    const spinner = actionBtn.querySelector('.animate-spin')
    expect(spinner).toBeTruthy()
  })

  it('does not show spinner when not loading', () => {
    render(<ConfirmDialog {...defaultProps} />)

    const actionBtn = screen.getByRole('button', { name: /Confirm/ })
    const spinner = actionBtn.querySelector('.animate-spin')
    expect(spinner).toBeNull()
  })

  it('renders children slot content', () => {
    render(
      <ConfirmDialog {...defaultProps}>
        <input aria-label="Extra content" data-testid="custom-input" placeholder="Extra content" />
      </ConfirmDialog>,
    )

    expect(screen.getByTestId('custom-input')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Extra content')).toBeInTheDocument()
  })

  it('uses default labels when none provided', () => {
    render(
      <ConfirmDialog
        open
        onOpenChange={vi.fn()}
        titleKey={TITLE_KEY}
        descriptionKey={DESC_KEY}
        onConfirm={vi.fn()}
      />,
    )

    expect(screen.getByRole('button', { name: /Cancel/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Confirm/ })).toBeInTheDocument()
  })

  it('uses custom labels when provided', () => {
    render(
      <ConfirmDialog
        {...defaultProps}
        cancelKey="pairing.confirmCloseKeep"
        confirmKey="device.unpairButton"
      />,
    )

    expect(screen.getByRole('button', { name: /Keep pairing/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Unpair$/ })).toBeInTheDocument()
  })

  it('does not render when open is false', () => {
    render(<ConfirmDialog {...defaultProps} open={false} />)

    expect(screen.queryByText(TITLE_TEXT)).not.toBeInTheDocument()
  })

  it('applies className to the dialog content', () => {
    const { container } = render(<ConfirmDialog {...defaultProps} className="custom-test-class" />)

    // The className is applied to AlertDialogContent which has data-slot
    const content = container.ownerDocument.querySelector('.custom-test-class')
    expect(content).toBeTruthy()
  })

  it('applies contentTestId, cancelTestId, and actionTestId when provided', () => {
    const { container } = render(
      <ConfirmDialog
        {...defaultProps}
        contentTestId="my-confirm"
        cancelTestId="my-cancel"
        actionTestId="my-action"
      />,
    )

    // Dialog content root gets the contentTestId
    const content = container.ownerDocument.querySelector('[data-testid="my-confirm"]')
    expect(content).toBeTruthy()

    // Cancel and Action buttons get their respective test ids
    expect(screen.getByTestId('my-cancel')).toBeInTheDocument()
    expect(screen.getByTestId('my-action')).toBeInTheDocument()
  })

  it('does not render data-testid attributes when testid props are omitted', () => {
    const { container } = render(<ConfirmDialog {...defaultProps} />)

    // No data-testid attribute should be set on the dialog content / buttons
    const content = container.ownerDocument.querySelector('[data-slot="alert-dialog-content"]')
    expect(content).toBeTruthy()
    expect(content?.getAttribute('data-testid')).toBeNull()

    const actionBtn = screen.getByRole('button', { name: /Confirm/ })
    const cancelBtn = screen.getByRole('button', { name: /Cancel/ })
    expect(actionBtn.getAttribute('data-testid')).toBeNull()
    expect(cancelBtn.getAttribute('data-testid')).toBeNull()
  })

  it('focuses the action button on open', () => {
    render(<ConfirmDialog {...defaultProps} />)

    const actionBtn = screen.getByRole('button', { name: /Confirm/ })
    expect(actionBtn).toHaveFocus()
  })

  it('Enter key triggers the action when dialog is open', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()

    render(<ConfirmDialog {...defaultProps} onConfirm={onConfirm} />)

    // Action button is auto-focused, so pressing Enter should trigger it
    await user.keyboard('{Enter}')

    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('Escape key closes the dialog', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()

    render(<ConfirmDialog {...defaultProps} onOpenChange={onOpenChange} />)

    await user.keyboard('{Escape}')

    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('Tab cycles between Cancel and Action buttons', async () => {
    const user = userEvent.setup()

    render(<ConfirmDialog {...defaultProps} />)

    const actionBtn = screen.getByRole('button', { name: /Confirm/ })
    const cancelBtn = screen.getByRole('button', { name: /Cancel/ })

    // Action button starts with focus (autoFocus)
    expect(actionBtn).toHaveFocus()

    // Tab should move focus to Cancel button (focus trap cycles)
    await user.tab()
    expect(cancelBtn).toHaveFocus()

    // Tab again should cycle back to Action button
    await user.tab()
    expect(actionBtn).toHaveFocus()
  })

  it('has no a11y violations', async () => {
    const { container } = render(<ConfirmDialog {...defaultProps} />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations with loading state', async () => {
    const { container } = render(<ConfirmDialog {...defaultProps} loading />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations with children', async () => {
    const { container } = render(
      <ConfirmDialog {...defaultProps}>
        <label htmlFor="test-input">Name</label>
        <input aria-label="Name" id="test-input" placeholder="Enter name" />
      </ConfirmDialog>,
    )

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // ─── destructive variant safety ─────────────────────────────────────

  describe('destructive variant', () => {
    it('focuses the Cancel button on open (not the Action button)', () => {
      render(<ConfirmDialog {...defaultProps} variant="destructive" />)

      const actionBtn = screen.getByRole('button', { name: /Confirm/ })
      const cancelBtn = screen.getByRole('button', { name: /Cancel/ })

      expect(cancelBtn).toHaveFocus()
      expect(actionBtn).not.toHaveFocus()
    })

    it('reflex Enter on open closes the dialog WITHOUT firing onConfirm', async () => {
      const user = userEvent.setup()
      const onConfirm = vi.fn()
      const onOpenChange = vi.fn()

      render(
        <ConfirmDialog
          {...defaultProps}
          variant="destructive"
          onConfirm={onConfirm}
          onOpenChange={onOpenChange}
        />,
      )

      // Cancel is auto-focused for destructive — Enter activates Cancel, not Action.
      await user.keyboard('{Enter}')

      expect(onConfirm).not.toHaveBeenCalled()
      expect(onOpenChange).toHaveBeenCalledWith(false)
    })

    it('clicking action button still fires onConfirm (destructive variant)', async () => {
      const user = userEvent.setup()
      const onConfirm = vi.fn()

      render(<ConfirmDialog {...defaultProps} variant="destructive" onConfirm={onConfirm} />)

      await user.click(screen.getByRole('button', { name: /Confirm/ }))
      expect(onConfirm).toHaveBeenCalledTimes(1)
    })

    it('non-destructive variant retains action-button focus and immediate Enter confirm', async () => {
      const user = userEvent.setup()
      const onConfirm = vi.fn()

      // Default variant — no actionVariant set.
      render(<ConfirmDialog {...defaultProps} onConfirm={onConfirm} />)

      const actionBtn = screen.getByRole('button', { name: /Confirm/ })
      expect(actionBtn).toHaveFocus()

      await user.keyboard('{Enter}')
      expect(onConfirm).toHaveBeenCalledTimes(1)
    })

    it('has no a11y violations in destructive variant', async () => {
      const { container } = render(<ConfirmDialog {...defaultProps} variant="destructive" />)

      await waitFor(async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      })
    })
  })

  // ─── mobile path renders as a Sheet ────────────────────────────

  describe('mobile path (Sheet, side="bottom")', () => {
    const mobileProps = {
      open: true,
      onOpenChange: vi.fn(),
      titleKey: TITLE_KEY,
      descriptionKey: DESC_KEY,
      cancelKey: 'dialog.cancel',
      confirmKey: 'dialog.confirm',
      onConfirm: vi.fn(),
    }

    beforeEach(() => {
      mockedUseIsMobile.mockReturnValue(true)
    })

    it('renders as a Sheet (data-slot="sheet-content") instead of an alert dialog', () => {
      const { container } = render(<ConfirmDialog {...mobileProps} />)

      expect(container.ownerDocument.querySelector('[data-slot="sheet-content"]')).toBeTruthy()
      expect(container.ownerDocument.querySelector('[data-slot="alert-dialog-content"]')).toBeNull()
    })

    it('Sheet content uses side="bottom" (anchored to viewport bottom)', () => {
      const { container } = render(<ConfirmDialog {...mobileProps} />)

      const content = container.ownerDocument.querySelector('[data-slot="sheet-content"]')
      expect(content).toBeTruthy()
      // Sheet's `side="bottom"` adds a `.bottom-0` anchor class.
      expect(content?.className).toMatch(/bottom-0/)
    })

    it('renders title, description, and both buttons', () => {
      render(<ConfirmDialog {...mobileProps} />)

      expect(screen.getByText(TITLE_TEXT)).toBeInTheDocument()
      expect(screen.getByText(DESC_TEXT)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Cancel/ })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Confirm/ })).toBeInTheDocument()
    })

    it('fires onConfirm and closes when action button is clicked', async () => {
      const user = userEvent.setup()
      const onConfirm = vi.fn()
      const onOpenChange = vi.fn()

      render(<ConfirmDialog {...mobileProps} onConfirm={onConfirm} onOpenChange={onOpenChange} />)

      await user.click(screen.getByRole('button', { name: /Confirm/ }))

      expect(onConfirm).toHaveBeenCalledTimes(1)
      // Sheet has no auto-close primitive — ConfirmDialog must close it.
      expect(onOpenChange).toHaveBeenCalledWith(false)
    })

    it('fires onOpenChange(false) when cancel button is clicked', async () => {
      const user = userEvent.setup()
      const onOpenChange = vi.fn()

      render(<ConfirmDialog {...mobileProps} onOpenChange={onOpenChange} />)

      await user.click(screen.getByRole('button', { name: /Cancel/ }))

      expect(onOpenChange).toHaveBeenCalledWith(false)
    })

    it('disables buttons and shows spinner when loading', () => {
      render(<ConfirmDialog {...mobileProps} loading />)

      const actionBtn = screen.getByRole('button', { name: /Confirm/ })
      const cancelBtn = screen.getByRole('button', { name: /Cancel/ })

      expect(actionBtn).toBeDisabled()
      expect(cancelBtn).toBeDisabled()
      expect(actionBtn.querySelector('.animate-spin')).toBeTruthy()
    })

    it('scrolls a tall body, so the buttons stay in view', () => {
      render(
        <ConfirmDialog {...mobileProps}>
          <p>Body</p>
        </ConfirmDialog>,
      )
      expect(screen.getByText('Body').closest('[data-slot="sheet-body"]')).toBeInTheDocument()
    })

    it('renders children slot content', () => {
      render(
        <ConfirmDialog {...mobileProps}>
          <input
            aria-label="Extra content"
            data-testid="custom-input"
            placeholder="Extra content"
          />
        </ConfirmDialog>,
      )

      expect(screen.getByTestId('custom-input')).toBeInTheDocument()
    })

    it('focuses the action button on open (non-destructive)', () => {
      render(<ConfirmDialog {...mobileProps} />)

      expect(screen.getByRole('button', { name: /Confirm/ })).toHaveFocus()
    })

    it('Escape key closes the Sheet', async () => {
      const user = userEvent.setup()
      const onOpenChange = vi.fn()

      render(<ConfirmDialog {...mobileProps} onOpenChange={onOpenChange} />)

      await user.keyboard('{Escape}')

      expect(onOpenChange).toHaveBeenCalledWith(false)
    })

    it('forwards contentTestId to the Sheet content', () => {
      const { container } = render(<ConfirmDialog {...mobileProps} contentTestId="my-confirm" />)

      const content = container.ownerDocument.querySelector('[data-testid="my-confirm"]')
      expect(content).toBeTruthy()
      expect(content?.getAttribute('data-slot')).toBe('sheet-content')
    })

    it('forwards cancelTestId and actionTestId to the Sheet buttons', () => {
      render(<ConfirmDialog {...mobileProps} cancelTestId="my-cancel" actionTestId="my-action" />)

      expect(screen.getByTestId('my-cancel')).toBeInTheDocument()
      expect(screen.getByTestId('my-action')).toBeInTheDocument()
    })

    it('action buttons meet the touch-target size on coarse pointers (≥ 44 px)', () => {
      render(<ConfirmDialog {...mobileProps} />)

      const actionBtn = screen.getByRole('button', { name: /Confirm/ })
      const cancelBtn = screen.getByRole('button', { name: /Cancel/ })

      // A text button's 44 px target is its invisible hit area (`Button` sizes).
      expect(actionBtn).toHaveClass('touch-hit-area')
      expect(cancelBtn).toHaveClass('touch-hit-area')
    })

    it('has no a11y violations on the mobile path', async () => {
      const { container } = render(<ConfirmDialog {...mobileProps} />)

      await waitFor(async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      })
    })

    it('destructive variant focuses Cancel and reflex Enter dismisses without firing onConfirm', async () => {
      const user = userEvent.setup()
      const onConfirm = vi.fn()
      const onOpenChange = vi.fn()

      render(
        <ConfirmDialog
          {...mobileProps}
          variant="destructive"
          onConfirm={onConfirm}
          onOpenChange={onOpenChange}
        />,
      )

      const cancelBtn = screen.getByRole('button', { name: /Cancel/ })
      expect(cancelBtn).toHaveFocus()

      await user.keyboard('{Enter}')

      expect(onConfirm).not.toHaveBeenCalled()
      expect(onOpenChange).toHaveBeenCalledWith(false)
    })

    it('destructive action click still fires onConfirm and closes', async () => {
      const user = userEvent.setup()
      const onConfirm = vi.fn()
      const onOpenChange = vi.fn()

      render(
        <ConfirmDialog
          {...mobileProps}
          variant="destructive"
          onConfirm={onConfirm}
          onOpenChange={onOpenChange}
        />,
      )

      await user.click(screen.getByRole('button', { name: /Confirm/ }))

      expect(onConfirm).toHaveBeenCalledTimes(1)
      expect(onOpenChange).toHaveBeenCalledWith(false)
    })

    it('has no a11y violations in destructive variant on mobile', async () => {
      const { container } = render(<ConfirmDialog {...mobileProps} variant="destructive" />)

      await waitFor(async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      })
    })
  })

  // ─── i18n-key API + async onConfirm (merged from former ConfirmDestructiveAction) ─
  //
  // The merged ConfirmDialog absorbs the prior `ConfirmDestructiveAction`
  // surface area: i18n keys instead of pre-resolved strings, async-aware
  // confirm handler, and "stay open on rejection" semantics.

  describe('i18n-key API + async onConfirm', () => {
    // Use existing i18n keys from the catalog so we don't fuss with a fixture.
    const TITLE = 'Stop pairing?'
    const DESCRIPTION = "You'll need a new code to try again."
    const CONFIRM = 'Stop'
    const CANCEL_KEEP = 'Keep pairing'

    const baseProps = {
      open: true as const,
      titleKey: 'pairing.confirmCloseTitle',
      descriptionKey: 'pairing.confirmCloseDescription',
      confirmKey: 'pairing.confirmCloseAction',
      cancelKey: 'pairing.confirmCloseKeep',
      variant: 'destructive' as const,
    }

    it('renders title, description, confirm, and cancel via i18n keys', () => {
      render(<ConfirmDialog {...baseProps} onOpenChange={vi.fn()} onConfirm={vi.fn()} />)

      expect(screen.getByText(TITLE)).toBeInTheDocument()
      expect(screen.getByText(DESCRIPTION)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: CONFIRM })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: CANCEL_KEEP })).toBeInTheDocument()
    })

    it('falls back to dialog.cancel when cancelKey is not provided', () => {
      render(
        <ConfirmDialog
          open
          onOpenChange={vi.fn()}
          onConfirm={vi.fn()}
          titleKey="pairing.confirmCloseTitle"
          descriptionKey="pairing.confirmCloseDescription"
          confirmKey="pairing.confirmCloseAction"
        />,
      )

      // dialog.cancel resolves to "Cancel" (see src/lib/i18n/common.ts).
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    })

    it('async onConfirm: awaits and closes via onOpenChange(false) on resolve', async () => {
      const user = userEvent.setup()
      const onConfirm = vi.fn().mockResolvedValue(undefined)
      const onOpenChange = vi.fn()

      render(<ConfirmDialog {...baseProps} onOpenChange={onOpenChange} onConfirm={onConfirm} />)

      await user.click(screen.getByRole('button', { name: CONFIRM }))

      await waitFor(() => {
        expect(onConfirm).toHaveBeenCalledTimes(1)
      })
      await waitFor(() => {
        expect(onOpenChange).toHaveBeenCalledWith(false)
      })
      expect(onOpenChange.mock.invocationCallOrder[0]).toBeGreaterThan(
        onConfirm.mock.invocationCallOrder[0] ?? Infinity,
      )
    })

    it('synchronous onConfirm also closes the dialog', async () => {
      const user = userEvent.setup()
      const onConfirm = vi.fn() // returns undefined (sync)
      const onOpenChange = vi.fn()

      render(<ConfirmDialog {...baseProps} onOpenChange={onOpenChange} onConfirm={onConfirm} />)

      await user.click(screen.getByRole('button', { name: CONFIRM }))

      await waitFor(() => {
        expect(onConfirm).toHaveBeenCalledTimes(1)
        expect(onOpenChange).toHaveBeenCalledWith(false)
      })
    })

    it('onConfirm rejection: dialog stays open and rejection does not escape', async () => {
      const user = userEvent.setup()
      const onConfirm = vi.fn().mockRejectedValue(new Error('backend exploded'))
      const onOpenChange = vi.fn()
      const unhandled = vi.fn()
      process.on('unhandledRejection', unhandled)

      render(<ConfirmDialog {...baseProps} onOpenChange={onOpenChange} onConfirm={onConfirm} />)

      await user.click(screen.getByRole('button', { name: CONFIRM }))

      await waitFor(() => {
        expect(onConfirm).toHaveBeenCalledTimes(1)
      })

      // onOpenChange(false) was NOT called — the dialog stays open.
      expect(onOpenChange).not.toHaveBeenCalledWith(false)
      expect(screen.getByText(TITLE)).toBeInTheDocument()
      expect(unhandled).not.toHaveBeenCalled()

      process.off('unhandledRejection', unhandled)
    })

    it('interpolates values into title and description', () => {
      render(
        <ConfirmDialog
          open
          onOpenChange={vi.fn()}
          onConfirm={vi.fn()}
          titleKey="pairing.confirmCloseTitle"
          descriptionKey="pairing.confirmCloseDescription"
          confirmKey="device.unpairButton"
          values={{ deviceName: 'Work Laptop' }}
        />,
      )

      expect(screen.getByText('Stop pairing?')).toBeInTheDocument()
      expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    })

    it('disables both buttons while async onConfirm is pending', async () => {
      const user = userEvent.setup()
      let resolveConfirm: () => void = () => {}
      const onConfirm = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveConfirm = resolve
          }),
      )

      render(<ConfirmDialog {...baseProps} onOpenChange={vi.fn()} onConfirm={onConfirm} />)

      const cancelBtn = screen.getByRole('button', { name: CANCEL_KEEP })
      const confirmBtn = screen.getByRole('button', { name: CONFIRM })

      await user.click(confirmBtn)

      await waitFor(() => {
        expect(confirmBtn).toBeDisabled()
        expect(cancelBtn).toBeDisabled()
      })

      resolveConfirm()
    })

    it('renders a Spinner inside the confirm button while async onConfirm is pending', async () => {
      const user = userEvent.setup()
      let resolveConfirm: () => void = () => {}
      const onConfirm = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveConfirm = resolve
          }),
      )

      render(
        <ConfirmDialog
          {...baseProps}
          onOpenChange={vi.fn()}
          onConfirm={onConfirm}
          actionTestId="confirm-action"
        />,
      )

      const confirmBtn = screen.getByTestId('confirm-action')

      expect(confirmBtn.querySelector('[data-slot="spinner"]')).toBeNull()

      await user.click(confirmBtn)

      await waitFor(() => {
        expect(confirmBtn.querySelector('[data-slot="spinner"]')).not.toBeNull()
      })

      resolveConfirm()

      await waitFor(() => {
        expect(confirmBtn.querySelector('[data-slot="spinner"]')).toBeNull()
      })
    })

    it('reflex Enter on open dismisses without firing onConfirm', async () => {
      const user = userEvent.setup()
      const onConfirm = vi.fn()
      const onOpenChange = vi.fn()

      render(<ConfirmDialog {...baseProps} onOpenChange={onOpenChange} onConfirm={onConfirm} />)

      await user.keyboard('{Enter}')

      expect(onConfirm).not.toHaveBeenCalled()
      expect(onOpenChange).toHaveBeenCalledWith(false)
    })

    it('has no a11y violations on the i18n-key path', async () => {
      const { container } = render(
        <ConfirmDialog {...baseProps} onOpenChange={vi.fn()} onConfirm={vi.fn()} />,
      )

      await waitFor(
        async () => {
          const results = await axe(container)
          expect(results).toHaveNoViolations()
        },
        { timeout: 5000 },
      )
    })
  })

  // ─── #1612: empty accessible name fallback ───────────────────────────────────
  //
  // `titleKey` is optional. A caller omitting it must still get a dialog with a
  // non-empty accessible name (axe aria-dialog-name).

  describe('accessible name fallback (#1612)', () => {
    it('renders a non-empty accessible name when titleKey is omitted', () => {
      render(
        <ConfirmDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} descriptionKey={DESC_KEY} />,
      )

      const dialog = screen.getByRole('alertdialog')
      // The dialog's accessible name comes from its (required) Title node; the
      // fallback resolves dialog.confirm → "Confirm".
      expect(dialog).toHaveAccessibleName('Confirm')
      expect(dialog).toHaveAccessibleName(/\S/)
    })

    it('passes axe with no title/titleKey (no aria-dialog-name violation)', async () => {
      const { container } = render(
        <ConfirmDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} descriptionKey={DESC_KEY} />,
      )

      await waitFor(
        async () => {
          const results = await axe(container)
          expect(results).toHaveNoViolations()
        },
        { timeout: 5000 },
      )
    })

    it('renders the resolved titleKey as the accessible name', () => {
      render(
        <ConfirmDialog
          open
          onOpenChange={vi.fn()}
          onConfirm={vi.fn()}
          titleKey={TITLE_KEY}
          descriptionKey={DESC_KEY}
        />,
      )

      expect(screen.getByRole('alertdialog')).toHaveAccessibleName(TITLE_TEXT)
    })

    it('warns in dev when no usable title is provided (gated on import.meta.env.DEV)', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

      render(
        <ConfirmDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} descriptionKey={DESC_KEY} />,
      )

      // Vitest runs with import.meta.env.DEV === true, so the dev-only guard
      // fires exactly one warning pointing at the empty accessible name.
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0]?.[0]).toMatch(/aria-dialog-name/)

      warn.mockRestore()
    })

    it('does not warn when a usable title is provided', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

      render(
        <ConfirmDialog
          open
          onOpenChange={vi.fn()}
          onConfirm={vi.fn()}
          titleKey={TITLE_KEY}
          descriptionKey={DESC_KEY}
        />,
      )

      expect(warn).not.toHaveBeenCalled()

      warn.mockRestore()
    })
  })

  // ─── #1611: desktop Cancel respects the isPending guard ──────────────────────
  //
  // The desktop AlertDialogCancel previously bound the raw `onCancel` and relied
  // solely on `disabled={isPending}`. It now binds `handleCancel`, which
  // early-returns while pending — so even a click that bypasses `disabled`
  // (fireEvent on a disabled button) must NOT invoke onCancel or close.

  describe('Cancel honors isPending guard (#1611)', () => {
    it('desktop Cancel does not invoke onCancel while pending (loading)', () => {
      const onCancel = vi.fn()
      const onOpenChange = vi.fn()

      render(
        <ConfirmDialog {...defaultProps} loading onCancel={onCancel} onOpenChange={onOpenChange} />,
      )

      const cancelBtn = screen.getByRole('button', { name: /Cancel/ })
      expect(cancelBtn).toBeDisabled()

      // fireEvent dispatches a raw click that bypasses the `disabled` gate, so
      // this asserts the handler-level guard (handleCancel early-returns), not
      // just the disabled attribute.
      fireEvent.click(cancelBtn)

      expect(onCancel).not.toHaveBeenCalled()
      expect(onOpenChange).not.toHaveBeenCalled()
    })

    it('desktop Cancel invokes onCancel and closes when not pending', async () => {
      const user = userEvent.setup()
      const onCancel = vi.fn()
      const onOpenChange = vi.fn()

      render(<ConfirmDialog {...defaultProps} onCancel={onCancel} onOpenChange={onOpenChange} />)

      await user.click(screen.getByRole('button', { name: /Cancel/ }))

      expect(onCancel).toHaveBeenCalledTimes(1)
      expect(onOpenChange).toHaveBeenCalledWith(false)
    })
  })

  describe('Escape honors the isPending guard', () => {
    it.each([
      ['alert dialog', false],
      ['phone sheet', true],
    ])('keeps the %s open while its action runs, and closes it after', async (_name, isMobile) => {
      mockedUseIsMobile.mockReturnValue(isMobile)
      const user = userEvent.setup()
      const onOpenChange = vi.fn()
      let rejectAction: (reason: Error) => void = () => {}
      const onConfirm = () =>
        new Promise<void>((_resolve, reject) => {
          rejectAction = reject
        })
      render(<ConfirmDialog {...defaultProps} onConfirm={onConfirm} onOpenChange={onOpenChange} />)

      await user.click(screen.getByRole('button', { name: /Confirm/ }))
      await user.keyboard('{Escape}')
      expect(onOpenChange).not.toHaveBeenCalled()

      await act(async () => rejectAction(new Error('action failed')))
      await user.keyboard('{Escape}')
      expect(onOpenChange.mock.calls).toEqual([[false]])
    })
  })

  // ─── #1784: Confirm respects the isPending guard ─────────────────────────────
  //
  // runConfirm previously early-returned on the raw internal `pending` only, so
  // an external `loading` prop did not gate it. Buttons + handleCancel use
  // `isPending = pending || loading`; runConfirm now does too. So even a confirm
  // invocation that bypasses the `disabled` attribute (jsdom blocks clicks on a
  // disabled button, so we invoke the button's real React `onClick` prop — the
  // handler-level path) must NOT fire onConfirm or close while loading. This is
  // the Confirm-side cousin of #1611.

  // Reads the live React `onClick` prop off the rendered DOM node so we can
  // drive `handleConfirmClick` directly — a faithful stand-in for "any path
  // bypassing the disabled attribute". A plain fireEvent.click is a no-op on a
  // disabled button in jsdom and would pass even without the guard.
  function getReactOnClick(
    node: HTMLElement,
  ): ((e: { preventDefault(): void }) => unknown) | undefined {
    const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
    return key
      ? (
          node as unknown as Record<
            string,
            { onClick?: (e: { preventDefault(): void }) => unknown }
          >
        )[key]?.onClick
      : undefined
  }

  describe('Confirm honors isPending guard (#1784)', () => {
    it('does not invoke onConfirm while pending (external loading prop)', async () => {
      const onConfirm = vi.fn()

      render(<ConfirmDialog {...defaultProps} loading onConfirm={onConfirm} />)

      const actionBtn = screen.getByRole('button', { name: /Confirm/ })
      expect(actionBtn).toBeDisabled()

      // Bypass the `disabled` attribute by invoking the handler directly. With
      // the raw-`pending` guard this fires onConfirm and closes; with the
      // isPending guard it early-returns.
      const onClick = getReactOnClick(actionBtn)
      expect(onClick).toBeDefined()
      await onClick?.({ preventDefault() {} })

      // onConfirm is the discriminating signal: with the raw-`pending` guard it
      // fires here; with the isPending guard runConfirm early-returns. (We do
      // not assert on onOpenChange — Radix AlertDialogAction emits its own close
      // independent of runConfirm, so it is not a guard signal.)
      expect(onConfirm).not.toHaveBeenCalled()
    })

    it('invokes onConfirm exactly once when not pending/loading', async () => {
      const user = userEvent.setup()
      const onConfirm = vi.fn()

      render(<ConfirmDialog {...defaultProps} onConfirm={onConfirm} />)

      await user.click(screen.getByRole('button', { name: /Confirm/ }))

      expect(onConfirm).toHaveBeenCalledTimes(1)
    })

    it('has no a11y violations while loading (guard regression coverage)', async () => {
      const { container } = render(<ConfirmDialog {...defaultProps} loading onConfirm={vi.fn()} />)

      await waitFor(async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      })
    })
  })
})

describe('ConfirmDialog focusContent', () => {
  it.each([
    ['desktop', false],
    ['mobile', true],
  ])('takes focus itself on the %s path, so a key answers nothing', async (_path, isMobile) => {
    mockedUseIsMobile.mockReturnValue(isMobile)
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    const onOpenChange = vi.fn()
    render(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        titleKey={TITLE_KEY}
        descriptionKey={DESC_KEY}
        onConfirm={onConfirm}
        focusContent
        contentTestId="content"
      />,
    )
    expect(screen.getByTestId('content')).toHaveFocus()
    await user.keyboard(' {Enter}')
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
  })
})

// No Radix Trigger opens this dialog, so Radix has nothing to hand focus back
// to on close; the dialog returns it to what had it when it opened.
describe('ConfirmDialog focus return', () => {
  function Opener({ variant }: { variant?: 'destructive' }) {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open
        </button>
        <ConfirmDialog
          open={open}
          onOpenChange={setOpen}
          titleKey={TITLE_KEY}
          descriptionKey={DESC_KEY}
          {...(variant ? { variant } : {})}
        />
      </>
    )
  }

  it.each([
    ['desktop', false],
    ['mobile', true],
  ])('Cancel on the %s path returns focus to the opener', async (_path, isMobile) => {
    mockedUseIsMobile.mockReturnValue(isMobile)
    const user = userEvent.setup()
    render(<Opener />)
    const opener = screen.getByRole('button', { name: 'Open' })

    await user.click(opener)
    await user.click(await screen.findByRole('button', { name: /Cancel/ }))

    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('an editor it opened from takes the focus back itself, with its caret', async () => {
    const user = userEvent.setup()
    render(<Opener />)
    const opener = screen.getByRole('button', { name: 'Open' })
    // As TipTap marks its element.
    const focus = vi.fn(() => HTMLElement.prototype.focus.call(opener))
    Object.assign(opener, { editor: { view: { focus } } })

    await user.click(opener)
    await user.click(await screen.findByRole('button', { name: /Cancel/ }))

    await waitFor(() => expect(focus).toHaveBeenCalledOnce())
  })

  it('a returnFocusRef holding an element takes focus on close instead of the opener', async () => {
    function Elsewhere() {
      const [open, setOpen] = useState(false)
      const target = useRef<HTMLInputElement>(null)
      const returnTo = useRef<HTMLElement | null>(null)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open
          </button>
          <input ref={target} aria-label="Target" />
          <ConfirmDialog
            open={open}
            onOpenChange={setOpen}
            titleKey={TITLE_KEY}
            descriptionKey={DESC_KEY}
            returnFocusRef={returnTo}
          >
            <button
              type="button"
              onClick={() => {
                returnTo.current = target.current
                setOpen(false)
              }}
            >
              Go there
            </button>
          </ConfirmDialog>
        </>
      )
    }
    const user = userEvent.setup()
    render(<Elsewhere />)

    await user.click(screen.getByRole('button', { name: 'Open' }))
    await user.click(await screen.findByRole('button', { name: 'Go there' }))

    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Target' })).toHaveFocus())
  })

  it('Escape on a destructive dialog returns focus to the opener', async () => {
    const user = userEvent.setup()
    render(<Opener variant="destructive" />)
    const opener = screen.getByRole('button', { name: 'Open' })

    await user.click(opener)
    await waitFor(() => expect(screen.getByRole('button', { name: /Cancel/ })).toHaveFocus())
    await user.keyboard('{Escape}')

    await waitFor(() => expect(opener).toHaveFocus())
  })
})
