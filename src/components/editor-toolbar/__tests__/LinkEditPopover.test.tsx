/**
 * Tests for LinkEditPopover component.
 *
 * Validates:
 *  - Renders URL input with autoFocus
 *  - Apply button calls editor.setLink with normalized URL
 *  - Remove button calls editor.unsetLink (only when isEditing)
 *  - Enter key in input applies the link
 *  - Escape key closes the popover and refocuses editor
 *  - Empty/whitespace URL does not call setLink
 *  - a11y: axe audit
 *
 * `normalizeUrl` / `isAllowedUrl` unit tests live in
 * `src/lib/__tests__/url-validation.test.ts`.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { LinkEditPopover } from '@/components/editor-toolbar/LinkEditPopover'
import { blockId, openPage, rowsOf } from '@/editor/page-mode/__tests__/page-mode-fixtures'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'

// ── Mock UI components ───────────────────────────────────────────────────
// Button renders a real <button>, but we mock it to avoid any Radix/CSS
// dependencies while preserving behaviour.

vi.mock('@/components/ui/button', () => ({
  Button: ({
    size: _size,
    variant: _variant,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { size?: string; variant?: string }) => (
    <button {...props} />
  ),
}))

vi.mock('@/components/ui/label', () => ({
  Label: ({
    size: _size,
    children,
    ...props
  }: React.LabelHTMLAttributes<HTMLLabelElement> & { size?: string }) => (
    <label {...props}>{children}</label>
  ),
}))

// `useLinkMetadata` calls `commands.fetchLinkMetadata` from `@/lib/bindings`
// directly (the links domain). The spy still resolves/rejects with the
// bare metadata; the shim adds the `{ status: 'ok', data }` envelope `unwrap`
// expects and lets rejections through untouched.
const mockFetchLinkMetadata = vi.hoisted(() => vi.fn().mockResolvedValue({}))

vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      fetchLinkMetadata: (...args: unknown[]) =>
        mockFetchLinkMetadata(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

vi.mock('@/lib/logger', () => ({
  logger: {
    warn: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
  },
}))

// ── Editor mock helpers ──────────────────────────────────────────────────

const mockRun = vi.fn()
const mockCaretAtEnd = vi.fn(() => ({ run: mockRun }))
const mockSetLink = vi.fn(() => ({ run: mockRun, setTextSelection: mockCaretAtEnd }))
const mockInsertContent = vi.fn(() => ({ run: mockRun }))
const mockUnsetLink = vi.fn(() => ({ run: mockRun }))
const mockSetTextSelection = vi.fn(() => ({
  setLink: mockSetLink,
  insertContent: mockInsertContent,
}))
const mockFocus = vi.fn(() => ({
  setLink: mockSetLink,
  unsetLink: mockUnsetLink,
  setTextSelection: mockSetTextSelection,
  insertContent: mockInsertContent,
}))
const mockChain = vi.fn(() => ({ focus: mockFocus }))
const mockCommandsFocus = vi.fn()
const mockRemoveStoredMark = vi.fn().mockReturnThis()
const mockTr = { removeStoredMark: mockRemoveStoredMark }
const mockDispatch = vi.fn()
const mockLinkMarkType = { name: 'link' }

function makeEditor() {
  return {
    chain: mockChain,
    commands: { focus: mockCommandsFocus },
    schema: { marks: { link: mockLinkMarkType } },
    state: { tr: mockTr, selection: { from: 0, to: 0 }, doc: { nodesBetween: vi.fn() } },
    view: { dispatch: mockDispatch },
  } as never
}

// ── LinkEditPopover component ────────────────────────────────────────────

describe('LinkEditPopover', () => {
  const onClose = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  // ── Rendering ──────────────────────────────────────────────────────────

  describe('rendering', () => {
    it('renders the popover container with data-testid', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )
      expect(screen.getByTestId('link-edit-popover')).toBeInTheDocument()
    })

    it('renders URL input with autoFocus', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )
      const input = screen.getByTestId('link-url-input')
      expect(input).toBeInTheDocument()
      expect(input).toHaveAttribute('type', 'url')
      expect(input).toHaveAttribute('placeholder', t('linkEdit.urlPlaceholder'))
      // autoFocus is set in the JSX
      expect(input).toHaveFocus()
    })

    // Ctrl+K with a selection still focuses the URL input — when the user
    // highlights text and presses Ctrl+K, the label is pre-filled from the
    // selection and the URL is what they intend to type next.
    it('focuses URL input even when opened with a pre-filled label', () => {
      const { unmount } = render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel="selected text"
          onClose={onClose}
          savedSelection={{ from: 5, to: 18 }}
        />,
      )
      expect(screen.getByTestId('link-url-input')).toHaveFocus()
      expect(screen.getByTestId('link-label-input')).not.toHaveFocus()
      unmount()

      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
          savedSelection={null}
        />,
      )
      expect(screen.getByTestId('link-url-input')).toHaveFocus()
      expect(screen.getByTestId('link-label-input')).not.toHaveFocus()
    })

    it('renders Apply button when creating new link', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )
      expect(screen.getByRole('button', { name: t('linkEdit.apply') })).toBeInTheDocument()
    })

    it('renders Update button when editing existing link', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing
          initialUrl="https://example.com"
          initialLabel=""
          onClose={onClose}
        />,
      )
      expect(screen.getByRole('button', { name: t('linkEdit.update') })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: t('linkEdit.apply') })).not.toBeInTheDocument()
    })

    it('does NOT render Remove button when not editing', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )
      expect(screen.queryByRole('button', { name: t('linkEdit.remove') })).not.toBeInTheDocument()
    })

    it('renders Remove button when editing an existing link', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing
          initialUrl="https://example.com"
          initialLabel=""
          onClose={onClose}
        />,
      )
      expect(screen.getByRole('button', { name: t('linkEdit.remove') })).toBeInTheDocument()
    })

    it('pre-fills input with initialUrl when editing', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing
          initialUrl="https://example.com"
          initialLabel=""
          onClose={onClose}
        />,
      )
      expect(screen.getByTestId('link-url-input')).toHaveValue('https://example.com')
    })
  })

  // ── Apply action ───────────────────────────────────────────────────────

  describe('apply', () => {
    it('calls editor.insertContent with normalized URL on Apply click', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const input = screen.getByTestId('link-url-input')
      fireEvent.change(input, { target: { value: 'example.com' } })
      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.apply') }))

      expect(mockChain).toHaveBeenCalledWith()
      expect(mockFocus).toHaveBeenCalledWith()
      expect(mockInsertContent).toHaveBeenCalledWith({
        type: 'text',
        text: 'https://example.com',
        marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
      })
      expect(mockRun).toHaveBeenCalledWith()
      expect(onClose).toHaveBeenCalledWith()
    })

    it('applies link on Enter key in input', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const input = screen.getByTestId('link-url-input')
      fireEvent.change(input, { target: { value: 'https://example.com' } })
      fireEvent.keyDown(input, { key: 'Enter' })

      expect(mockInsertContent).toHaveBeenCalledWith({
        type: 'text',
        text: 'https://example.com',
        marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
      })
      expect(onClose).toHaveBeenCalledWith()
    })

    it('does NOT call setLink when URL is empty', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.apply') }))

      expect(mockSetLink).not.toHaveBeenCalled()
      expect(mockCommandsFocus).toHaveBeenCalledWith()
      expect(onClose).toHaveBeenCalledWith()
    })

    it('does NOT call setLink when URL is whitespace-only', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const input = screen.getByTestId('link-url-input')
      fireEvent.change(input, { target: { value: '   ' } })
      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.apply') }))

      expect(mockSetLink).not.toHaveBeenCalled()
      expect(mockCommandsFocus).toHaveBeenCalledWith()
      expect(onClose).toHaveBeenCalledWith()
    })

    it('Apply button prevents pointerdown default (preserves editor focus)', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const applyBtn = screen.getByRole('button', { name: t('linkEdit.apply') })
      const event = new PointerEvent('pointerdown', { bubbles: true, cancelable: true })
      const preventSpy = vi.spyOn(event, 'preventDefault')
      fireEvent(applyBtn, event)

      expect(preventSpy).toHaveBeenCalledWith()
    })

    it('triggers metadata prefetch after applying link', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const input = screen.getByTestId('link-url-input')
      fireEvent.change(input, { target: { value: 'example.com' } })
      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.apply') }))

      expect(mockFetchLinkMetadata).toHaveBeenCalledWith('https://example.com')
    })

    // IPC error-path coverage. The metadata-prefetch IPC is
    // fire-and-forget — the apply flow must complete (link inserted,
    // popover closed) and the rejection must be surfaced through
    // logger.warn rather than swallowed silently. A regression where
    // the .catch() is dropped or the logger call goes missing would
    // be invisible at runtime; this test pins the contract.
    it('logs a warning when fetchLinkMetadata rejects (apply still completes)', async () => {
      mockFetchLinkMetadata.mockRejectedValueOnce(new Error('network down'))

      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const input = screen.getByTestId('link-url-input')
      fireEvent.change(input, { target: { value: 'example.com' } })
      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.apply') }))

      // Apply still completed — popover closed, link insert dispatched
      // (no savedSelection + isEditing=false → insertContent path).
      expect(onClose).toHaveBeenCalledWith()
      expect(mockInsertContent).toHaveBeenCalled()

      // Wait for the rejected promise to reach the .catch handler. The
      // exact arguments mirror LinkEditPopover.tsx — module name +
      // message + payload object + the captured Error.
      await waitFor(() => {
        expect(logger.warn).toHaveBeenCalledWith(
          'LinkEditPopover',
          'link metadata prefetch failed',
          { url: 'https://example.com' },
          expect.any(Error),
        )
      })
    })

    it('removes stored link mark after applying link', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const input = screen.getByTestId('link-url-input')
      fireEvent.change(input, { target: { value: 'https://example.com' } })
      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.apply') }))

      expect(mockRemoveStoredMark).toHaveBeenCalledWith(mockLinkMarkType)
      expect(mockDispatch).toHaveBeenCalledWith(mockTr)
    })
  })

  // ── Remove action ──────────────────────────────────────────────────────

  describe('remove', () => {
    it('calls editor.unsetLink on Remove click', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing
          initialUrl="https://example.com"
          initialLabel=""
          onClose={onClose}
        />,
      )

      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.remove') }))

      expect(mockChain).toHaveBeenCalledWith()
      expect(mockFocus).toHaveBeenCalledWith()
      expect(mockUnsetLink).toHaveBeenCalledWith()
      expect(mockRun).toHaveBeenCalledWith()
      expect(onClose).toHaveBeenCalledWith()
    })

    it('Remove button prevents pointerdown default (preserves editor focus)', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing
          initialUrl="https://example.com"
          initialLabel=""
          onClose={onClose}
        />,
      )

      const removeBtn = screen.getByRole('button', { name: t('linkEdit.remove') })
      const event = new PointerEvent('pointerdown', { bubbles: true, cancelable: true })
      const preventSpy = vi.spyOn(event, 'preventDefault')
      fireEvent(removeBtn, event)

      expect(preventSpy).toHaveBeenCalledWith()
    })
  })

  // ── Escape key ─────────────────────────────────────────────────────────

  describe('escape', () => {
    it('closes popover and refocuses editor on Escape', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const input = screen.getByTestId('link-url-input')
      fireEvent.keyDown(input, { key: 'Escape' })

      expect(mockCommandsFocus).toHaveBeenCalledWith()
      expect(onClose).toHaveBeenCalledWith()
      // setLink should NOT be called
      expect(mockSetLink).not.toHaveBeenCalled()
    })

    it('prevents default on Escape to avoid other handlers', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const input = screen.getByTestId('link-url-input')
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      const preventSpy = vi.spyOn(event, 'preventDefault')
      fireEvent(input, event)

      expect(preventSpy).toHaveBeenCalledWith()
    })
  })

  // ── Input state ────────────────────────────────────────────────────────

  describe('input state', () => {
    it('updates internal state as user types', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const input = screen.getByTestId('link-url-input')
      fireEvent.change(input, { target: { value: 'new-url.com' } })
      expect(input).toHaveValue('new-url.com')
    })

    it('allows editing existing URL', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing
          initialUrl="https://old.com"
          initialLabel=""
          onClose={onClose}
        />,
      )

      const input = screen.getByTestId('link-url-input')
      expect(input).toHaveValue('https://old.com')

      fireEvent.change(input, { target: { value: 'https://new.com' } })
      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.update') }))

      expect(mockInsertContent).toHaveBeenCalledWith({
        type: 'text',
        text: 'https://new.com',
        marks: [{ type: 'link', attrs: { href: 'https://new.com' } }],
      })
    })
  })

  // ── Accessibility ──────────────────────────────────────────────────────

  describe('a11y', () => {
    it('passes axe audit (new link)', async () => {
      const { container } = render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )
      expect(await axe(container)).toHaveNoViolations()
    })

    it('passes axe audit (editing existing link)', async () => {
      const { container } = render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing
          initialUrl="https://example.com"
          initialLabel=""
          onClose={onClose}
        />,
      )
      expect(await axe(container)).toHaveNoViolations()
    })
  })

  // ── Rejected URL error ─────────────────────────────────────────────────

  describe('rejected URL error', () => {
    it('shows error for javascript: URLs and does not close', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const input = screen.getByTestId('link-url-input')
      fireEvent.change(input, { target: { value: 'javascript:alert(1)' } })
      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.apply') }))

      // Error should be visible
      expect(screen.getByRole('alert')).toHaveTextContent(
        'javascript: and data: URLs are not allowed',
      )

      // Should NOT close the popover
      expect(onClose).not.toHaveBeenCalled()

      // Should NOT call setLink
      expect(mockSetLink).not.toHaveBeenCalled()
    })

    it('shows error for data: URLs', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const input = screen.getByTestId('link-url-input')
      fireEvent.change(input, { target: { value: 'data:text/html,test' } })
      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.apply') }))

      expect(screen.getByRole('alert')).toHaveTextContent(
        'javascript: and data: URLs are not allowed',
      )
      expect(onClose).not.toHaveBeenCalled()
    })

    it('clears error when user types', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const input = screen.getByTestId('link-url-input')

      // Trigger the error
      fireEvent.change(input, { target: { value: 'javascript:void(0)' } })
      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.apply') }))
      expect(screen.getByRole('alert')).toBeInTheDocument()

      // Type a new value — error should clear
      fireEvent.change(input, { target: { value: 'https://safe.com' } })
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    // When the URL is rejected, the input itself must visually
    // signal the error (`Input` paints it from `aria-invalid`) in addition to the inline
    // error text below it.
    it('marks the URL input invalid while the error is shown', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const input = screen.getByTestId('link-url-input')
      expect(input).not.toHaveAttribute('aria-invalid')

      fireEvent.change(input, { target: { value: 'javascript:alert(1)' } })
      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.apply') }))

      expect(input).toHaveAttribute('aria-invalid', 'true')
      expect(input).toHaveAccessibleDescription(screen.getByRole('alert').textContent ?? '')

      // After typing the error clears.
      fireEvent.change(input, { target: { value: 'https://example.com' } })
      expect(input).not.toHaveAttribute('aria-invalid')
    })
  })

  // ── Selection restoration ──────────────────────────────────────

  describe('selection restoration', () => {
    it('restores saved selection before applying link', () => {
      const mockInsertContentLocal = vi.fn(() => ({ run: mockRun }))
      const mockSetTextSelectionLocal = vi.fn(() => ({
        setLink: mockSetLink,
        insertContent: mockInsertContentLocal,
      }))
      const mockFocusWithSelection = vi.fn(() => ({
        setTextSelection: mockSetTextSelectionLocal,
        setLink: mockSetLink,
        insertContent: mockInsertContentLocal,
      }))
      const mockChainWithSelection = vi.fn(() => ({ focus: mockFocusWithSelection }))

      const editorWithSelection = {
        chain: mockChainWithSelection,
        commands: { focus: mockCommandsFocus },
        schema: { marks: { link: mockLinkMarkType } },
        state: { tr: mockTr, doc: { nodesBetween: vi.fn() } },
        view: { dispatch: mockDispatch },
      } as never

      render(
        <LinkEditPopover
          editor={editorWithSelection}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
          savedSelection={{ from: 5, to: 15 }}
        />,
      )

      const input = screen.getByTestId('link-url-input')
      fireEvent.change(input, { target: { value: 'https://example.com' } })
      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.apply') }))

      expect(mockChainWithSelection).toHaveBeenCalledWith()
      expect(mockFocusWithSelection).toHaveBeenCalledWith()
      expect(mockSetTextSelectionLocal).toHaveBeenCalledWith({ from: 5, to: 15 })
      expect(mockSetLink).toHaveBeenCalledWith({ href: 'https://example.com' })
      expect(mockCaretAtEnd).toHaveBeenCalledWith(15)
      expect(mockInsertContentLocal).not.toHaveBeenCalled()
      expect(mockRun).toHaveBeenCalledWith()
      expect(mockRemoveStoredMark).toHaveBeenCalledWith(mockLinkMarkType)
      expect(mockDispatch).toHaveBeenCalledWith(mockTr)
    })

    it('leaves an edited link selected, with no caret put after it', () => {
      mockCaretAtEnd.mockClear()
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing
          initialUrl="https://old.example"
          initialLabel="words"
          onClose={onClose}
          savedSelection={{ from: 5, to: 10 }}
        />,
      )
      const input = screen.getByTestId('link-url-input')
      fireEvent.change(input, { target: { value: 'https://new.example' } })
      fireEvent.keyDown(input, { key: 'Enter' })

      expect(mockSetLink).toHaveBeenCalledWith({ href: 'https://new.example' })
      expect(mockCaretAtEnd).not.toHaveBeenCalled()
    })

    it('does not restore selection when savedSelection is null', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
          savedSelection={null}
        />,
      )

      const input = screen.getByTestId('link-url-input')
      fireEvent.change(input, { target: { value: 'https://example.com' } })
      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.apply') }))

      // Should use the regular chain().focus().insertContent() path
      expect(mockChain).toHaveBeenCalledWith()
      expect(mockFocus).toHaveBeenCalledWith()
      expect(mockInsertContent).toHaveBeenCalledWith({
        type: 'text',
        text: 'https://example.com',
        marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
      })
    })

    it('does not restore selection when savedSelection is collapsed (from === to)', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
          savedSelection={{ from: 5, to: 5 }}
        />,
      )

      const input = screen.getByTestId('link-url-input')
      fireEvent.change(input, { target: { value: 'https://example.com' } })
      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.apply') }))

      expect(mockChain).toHaveBeenCalledWith()
      expect(mockFocus).toHaveBeenCalledWith()
      expect(mockInsertContent).toHaveBeenCalledWith({
        type: 'text',
        text: 'https://example.com',
        marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
      })
      expect(mockRemoveStoredMark).toHaveBeenCalledWith(mockLinkMarkType)
      expect(mockDispatch).toHaveBeenCalledWith(mockTr)
    })
  })

  // ── Label field ──────────────────────────────────────────────

  describe('label field', () => {
    it('renders label input with empty initial value for new links', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )
      const labelInput = screen.getByTestId('link-label-input')
      expect(labelInput).toBeInTheDocument()
      expect(labelInput).toHaveValue('')
    })

    it('renders label input pre-filled with initial label', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel="My Link"
          onClose={onClose}
        />,
      )
      expect(screen.getByTestId('link-label-input')).toHaveValue('My Link')
    })

    it('apply with label inserts labeled linked text (no selection)', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const labelInput = screen.getByTestId('link-label-input')
      const urlInput = screen.getByTestId('link-url-input')
      fireEvent.change(labelInput, { target: { value: 'Click here' } })
      fireEvent.change(urlInput, { target: { value: 'https://example.com' } })
      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.apply') }))

      expect(mockInsertContent).toHaveBeenCalledWith({
        type: 'text',
        text: 'Click here',
        marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
      })
    })

    it('apply with empty label falls back to URL as text (no selection)', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const urlInput = screen.getByTestId('link-url-input')
      fireEvent.change(urlInput, { target: { value: 'https://example.com' } })
      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.apply') }))

      expect(mockInsertContent).toHaveBeenCalledWith({
        type: 'text',
        text: 'https://example.com',
        marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
      })
    })

    it('apply with selection + unchanged label preserves formatting (uses setLink)', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing
          initialUrl=""
          initialLabel="existing text"
          onClose={onClose}
          savedSelection={{ from: 5, to: 17 }}
        />,
      )

      const urlInput = screen.getByTestId('link-url-input')
      fireEvent.change(urlInput, { target: { value: 'https://example.com' } })
      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.update') }))

      expect(mockSetTextSelection).toHaveBeenCalledWith({ from: 5, to: 17 })
      expect(mockSetLink).toHaveBeenCalledWith({ href: 'https://example.com' })
      expect(mockInsertContent).not.toHaveBeenCalled()
    })

    it('apply with selection + changed label replaces with new text', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel="old text"
          onClose={onClose}
          savedSelection={{ from: 5, to: 13 }}
        />,
      )

      const labelInput = screen.getByTestId('link-label-input')
      const urlInput = screen.getByTestId('link-url-input')
      fireEvent.change(labelInput, { target: { value: 'new label' } })
      fireEvent.change(urlInput, { target: { value: 'https://example.com' } })
      fireEvent.click(screen.getByRole('button', { name: t('linkEdit.apply') }))

      expect(mockSetTextSelection).toHaveBeenCalledWith({ from: 5, to: 13 })
      expect(mockInsertContent).toHaveBeenCalledWith({
        type: 'text',
        text: 'new label',
        marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
      })
    })

    it('Enter key in label input applies the link', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const labelInput = screen.getByTestId('link-label-input')
      const urlInput = screen.getByTestId('link-url-input')
      fireEvent.change(labelInput, { target: { value: 'My label' } })
      fireEvent.change(urlInput, { target: { value: 'https://example.com' } })
      fireEvent.keyDown(labelInput, { key: 'Enter' })

      expect(mockInsertContent).toHaveBeenCalledWith({
        type: 'text',
        text: 'My label',
        marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
      })
      expect(onClose).toHaveBeenCalledWith()
    })

    it('Escape key in label input closes popover', () => {
      render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )

      const labelInput = screen.getByTestId('link-label-input')
      fireEvent.keyDown(labelInput, { key: 'Escape' })

      expect(mockCommandsFocus).toHaveBeenCalledWith()
      expect(onClose).toHaveBeenCalledWith()
    })

    it('passes axe audit with label field', async () => {
      const { container } = render(
        <LinkEditPopover
          editor={makeEditor()}
          isEditing={false}
          initialUrl=""
          initialLabel=""
          onClose={onClose}
        />,
      )
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})

// ── #5160 D9 — opened on a selected [[page]] chip, the popover edits its label ──

describe('LinkEditPopover on a block_link chip (#5160 D9)', () => {
  const onClose = vi.fn()
  const setBlockLinkLabel = vi.fn(() => ({ run: mockRun }))
  const setNodeSelection = vi.fn(() => ({ setBlockLinkLabel }))
  const focus = vi.fn(() => ({ setNodeSelection }))

  function chipEditor(label: string | null, at = 3) {
    return {
      chain: () => ({ focus }),
      commands: { focus: mockCommandsFocus },
      schema: { marks: { link: mockLinkMarkType } },
      state: {
        tr: mockTr,
        selection: { from: at, to: at + 1 },
        doc: {
          nodesBetween: vi.fn(),
          nodeAt: (pos: number) =>
            pos === at ? { type: { name: 'block_link' }, attrs: { id: 'PAGE', label } } : null,
        },
      },
      view: { dispatch: mockDispatch },
    } as never
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows one label field, pre-filled from the chip, and no URL field', () => {
    render(
      <LinkEditPopover
        editor={chipEditor('the plan')}
        isEditing={false}
        initialUrl=""
        initialLabel=""
        onClose={onClose}
        savedSelection={{ from: 3, to: 4 }}
      />,
    )
    const input = screen.getByTestId('block-link-label-input')
    expect(input).toHaveValue('the plan')
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute('placeholder', t('linkEdit.blockLinkLabelPlaceholder'))
    expect(screen.queryByTestId('link-url-input')).not.toBeInTheDocument()
    expect(screen.getByLabelText(t('linkEdit.label'))).toBe(input)
  })

  it('Update applies the typed label to the chip through setBlockLinkLabel and closes', () => {
    render(
      <LinkEditPopover
        editor={chipEditor(null)}
        isEditing={false}
        initialUrl=""
        initialLabel=""
        onClose={onClose}
        savedSelection={{ from: 3, to: 4 }}
      />,
    )
    fireEvent.change(screen.getByTestId('block-link-label-input'), {
      target: { value: 'see the plan' },
    })
    fireEvent.click(screen.getByRole('button', { name: t('linkEdit.update') }))
    expect(setNodeSelection).toHaveBeenCalledWith(3)
    expect(setBlockLinkLabel).toHaveBeenCalledWith('see the plan')
    expect(mockRun).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('Enter applies and Escape closes without applying', () => {
    render(
      <LinkEditPopover
        editor={chipEditor('old')}
        isEditing={false}
        initialUrl=""
        initialLabel=""
        onClose={onClose}
        savedSelection={{ from: 3, to: 4 }}
      />,
    )
    const input = screen.getByTestId('block-link-label-input')
    fireEvent.change(input, { target: { value: 'new' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(setBlockLinkLabel).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(setBlockLinkLabel).toHaveBeenCalledWith('new')
  })

  it('reads the live selection when no range was saved, and is the URL form off a chip', () => {
    const { unmount } = render(
      <LinkEditPopover
        editor={chipEditor('x', 7)}
        isEditing={false}
        initialUrl=""
        initialLabel=""
        onClose={onClose}
      />,
    )
    expect(screen.getByTestId('block-link-label-input')).toHaveValue('x')
    unmount()
    render(
      <LinkEditPopover
        editor={chipEditor('x', 7)}
        isEditing={false}
        initialUrl=""
        initialLabel=""
        onClose={onClose}
        savedSelection={{ from: 1, to: 2 }}
      />,
    )
    expect(screen.queryByTestId('block-link-label-input')).not.toBeInTheDocument()
    expect(screen.getByTestId('link-url-input')).toBeInTheDocument()
  })

  it('passes axe audit', async () => {
    const { container } = render(
      <LinkEditPopover
        editor={chipEditor('the plan')}
        isEditing={false}
        initialUrl=""
        initialLabel=""
        onClose={onClose}
        savedSelection={{ from: 3, to: 4 }}
      />,
    )
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('LinkEditPopover on selected words', () => {
  let editor: Editor

  const applyTo = (content: string, from: number, to: number) => {
    editor = openPage(content.split('|').map((text, i) => [blockId(i + 1), 0, text]))
    editor.commands.setTextSelection({ from, to })
    render(
      <LinkEditPopover
        editor={editor as never}
        isEditing={false}
        initialUrl=""
        initialLabel={editor.state.doc.textBetween(from, to)}
        onClose={vi.fn()}
        savedSelection={{ from, to }}
      />,
    )
    const field = screen.queryByTestId('link-label-input')
    fireEvent.change(screen.getByTestId('link-url-input'), {
      target: { value: 'https://example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: t('linkEdit.apply') }))
    return field
  }
  const stored = () => rowsOf(editor.state.doc).map(([, , text]) => text)

  afterEach(() => editor.destroy())

  it('keeps their bold, and goes on writing after them', () => {
    expect(applyTo('a **b** c', 2, 7)).toBeInTheDocument()
    expect(stored()).toEqual(['[a **b** c](https://example.com)'])
    editor.commands.insertContent('!')
    expect(stored()).toEqual(['[a **b** c](https://example.com)!'])
  })

  it.each([
    ['a page link', `see [[${blockId(9)}]] now`, 2, 11, `[[${blockId(9)}]]`],
    ['two blocks', 'one|two', 2, 12, '[two](https://example.com)'],
  ])('keeps %s among them, and offers no link text', (_what, content, from, to, kept) => {
    expect(applyTo(content, from, to)).toBeNull()
    expect(stored().join('|')).toContain(kept)
    expect(stored()).toHaveLength(content.split('|').length)
  })
})
