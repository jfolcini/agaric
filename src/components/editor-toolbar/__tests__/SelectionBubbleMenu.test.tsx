/**
 * Tests for SelectionBubbleMenu component (Layer A).
 *
 * The bubble menu hosts the 5 mark toggles (Bold, Italic, Code, Strike,
 * Highlight) and the External Link button + popover, hoisted out of
 * FormattingToolbar. It renders only when the editor selection is non-empty.
 *
 * Validates:
 *  - Visibility predicate: bubble renders on non-empty selection,
 *    hidden on empty selection
 *  - Mark toggles dispatch the correct editor chain commands
 *  - Active marks get aria-pressed=true + bg-accent
 *  - onPointerDown + preventDefault preserves editor focus
 *  - External link popover wiring (open via click, open via Ctrl+K event,
 *    pre-fills URL/label, savedSelection threading)
 *  - role="toolbar" + aria-controls + aria-labels
 * Tooltips draw the keys
 * Max-w-[calc(100vw-2rem)] viewport-clamp on link popover
 *  - axe audit
 */

import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { SelectionBubbleMenu } from '@/components/editor-toolbar/SelectionBubbleMenu'
import { t } from '@/lib/i18n'
import { resetAllShortcuts, setCustomShortcut } from '@/lib/keyboard-config'

// ── Mocks ────────────────────────────────────────────────────────────────

// Control the BubbleMenu visibility predicate via a shared flag so tests
// can assert show/hide behaviour. The real BubbleMenu portals into a
// generated div; we render `children` inline conditionally on `shouldShow`.
let bubbleMenuSelectionEmpty = false
// Whether the mocked selection is a TextSelection (true) or a
// NodeSelection-like over an atom/chip (false). The bubble must hide for the latter.
let bubbleMenuIsTextSelection = true
/** What the editor is dragging, null for nothing. */
let bubbleMenuDragging: object | null = null

vi.mock('@tiptap/react/menus', () => ({
  BubbleMenu: ({
    children,
    shouldShow,
    role: _role,
    'aria-label': ariaLabel,
    'aria-controls': ariaControls,
    className,
    'data-testid': dataTestId,
  }: {
    children: React.ReactNode
    shouldShow?: (props: {
      state: { selection: { empty: boolean; node?: unknown } }
      editor: unknown
      element: HTMLElement
      view: unknown
      from: number
      to: number
    }) => boolean
    editor: unknown
    role?: string
    'aria-label'?: string
    'aria-controls'?: string
    className?: string
    'data-testid'?: string
  }) => {
    // A NodeSelection carries a `node` property; a TextSelection /
    // AllSelection does not. The component duck-types on that (module-copy-safe,
    // unlike `instanceof TextSelection`).
    const fakeSelection = bubbleMenuIsTextSelection
      ? { empty: bubbleMenuSelectionEmpty }
      : { empty: bubbleMenuSelectionEmpty, node: {} }
    const fakeProps = {
      state: { selection: fakeSelection },
      editor: {} as unknown,
      element: document.createElement('div'),
      view: { dragging: bubbleMenuDragging } as unknown,
      from: 0,
      to: 0,
    }
    const visible = shouldShow ? shouldShow(fakeProps) : true
    if (!visible) return null
    // The real BubbleMenu always renders a toolbar; hardcoding the role
    // here lets oxlint's a11y checker see that aria-label is valid.
    // The `role` prop from the unit under test is asserted in dedicated
    // tests via screen.getByRole('toolbar', { name: t('toolbar.selectionFormatting') }).
    return (
      <div
        role="toolbar"
        aria-label={ariaLabel}
        aria-controls={ariaControls}
        className={className}
        data-testid={dataTestId}
      >
        {children}
      </div>
    )
  },
}))

const mockGetMarkRange = vi.fn()
vi.mock('@tiptap/core', () => ({
  getMarkRange: (...args: unknown[]) => mockGetMarkRange(...args),
}))

// Mock useEditorState to return controlled state
const mockEditorState = {
  bold: false,
  italic: false,
  code: false,
  strike: false,
  // Mirrors `editor.can().toggleStrike()`; false inside inline
  // `code` / `codeBlock` where the strike mark is schema-excluded.
  canStrike: true,
  underline: false,
  highlight: false,
  link: false,
  words: 1,
}

vi.mock('@tiptap/react', () => ({
  useEditorState: () => mockEditorState,
}))

// Control the coarse-pointer (touch) detection so we can assert the
// bubble is suppressed on touch and unchanged on desktop.
let mockIsTouch = false
vi.mock('@/hooks/useIsTouch', () => ({
  useIsTouch: () => mockIsTouch,
}))

// Mock Separator — Radix UI Separator needs browser APIs
vi.mock('@/components/ui/separator', () => ({
  Separator: ({ orientation, className }: { orientation?: string; className?: string }) => (
    <div data-testid="separator" data-orientation={orientation} className={className} />
  ),
}))

// Mock Tooltip primitives — Radix portals tooltip content lazily; render
// The label inline so tests can assert on tooltip text.
vi.mock('@/components/ui/tooltip', () => ({
  TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode; asChild?: boolean }) => (
    <>{children}</>
  ),
  TooltipContent: ({ children }: { children: React.ReactNode }) => (
    <span data-testid="tooltip-content">{children}</span>
  ),
}))

// Mock Popover components — render children inline for testing
let popoverIdx = 0
vi.mock('@/components/ui/popover', () => ({
  Popover: ({
    children,
    open,
  }: {
    children: React.ReactNode
    open?: boolean
    onOpenChange?: (open: boolean) => void
  }) => {
    const id = `popover-${popoverIdx++}`
    return (
      <div data-testid={id} data-popover data-open={String(!!open)}>
        {children}
      </div>
    )
  },
  PopoverAnchor: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverContent: ({
    children,
    className,
  }: {
    children: React.ReactNode
    align?: string
    className?: string
  }) => (
    <div data-testid="popover-content" className={className}>
      {children}
    </div>
  ),
}))

// Mock LinkEditPopover — render a simple stub with data attributes for props
vi.mock('@/components/editor-toolbar/LinkEditPopover', () => ({
  LinkEditPopover: ({
    isEditing,
    initialUrl,
    initialLabel,
    onClose,
    savedSelection,
  }: {
    editor: unknown
    isEditing: boolean
    initialUrl: string
    initialLabel: string
    onClose: () => void
    savedSelection?: { from: number; to: number } | null
  }) => (
    <div
      data-testid="link-edit-popover-mock"
      data-is-editing={String(!!isEditing)}
      data-initial-url={initialUrl}
      data-initial-label={initialLabel}
      data-saved-selection={savedSelection ? JSON.stringify(savedSelection) : ''}
    >
      <button type="button" onClick={onClose} data-testid="close-popover">
        Close
      </button>
    </div>
  ),
}))

// ── Editor mock helpers ──────────────────────────────────────────────────

const mockRun = vi.fn()
const mockToggleBold = vi.fn(() => ({ run: mockRun }))
const mockToggleItalic = vi.fn(() => ({ run: mockRun }))
const mockToggleCode = vi.fn(() => ({ run: mockRun }))
const mockToggleStrike = vi.fn(() => ({ run: mockRun }))
const mockToggleHighlight = vi.fn(() => ({ run: mockRun }))
const mockToggleUnderline = vi.fn(() => ({ run: mockRun }))
const mockSetLink = vi.fn(() => ({ run: mockRun }))
const mockUnsetLink = vi.fn(() => ({ run: mockRun }))
const mockInsertContent = vi.fn(() => ({ run: mockRun }))
const mockFocus = vi.fn(() => ({
  toggleBold: mockToggleBold,
  toggleItalic: mockToggleItalic,
  toggleCode: mockToggleCode,
  toggleStrike: mockToggleStrike,
  toggleHighlight: mockToggleHighlight,
  toggleUnderline: mockToggleUnderline,
  setLink: mockSetLink,
  unsetLink: mockUnsetLink,
  insertContent: mockInsertContent,
}))
const mockChain = vi.fn(() => ({
  focus: mockFocus,
}))
const mockGetAttributes = vi.fn(() => ({}))

/** Shared editor DOM element so Ctrl+K event listener can be tested. */
const mockEditorDom = document.createElement('div')

const mockResolve = vi.fn(() => ({}))
const mockTextBetween = vi.fn(() => '')
const mockIsActive = vi.fn((_name?: string) => false)

function makeEditor() {
  return {
    chain: mockChain,
    getAttributes: mockGetAttributes,
    isActive: mockIsActive,
    state: {
      doc: {
        resolve: mockResolve,
        textBetween: mockTextBetween,
      },
      selection: { from: 0, to: 0, $from: { pos: 0, nodeAfter: null } },
    },
    schema: {
      marks: {
        link: { name: 'link' },
      },
    },
    view: { dom: mockEditorDom },
  } as never
}

describe('SelectionBubbleMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    popoverIdx = 0
    // Default to "selection is a non-empty TextSelection" so the bubble renders
    // for most tests.
    bubbleMenuSelectionEmpty = false
    bubbleMenuIsTextSelection = true
    bubbleMenuDragging = null
    mockIsTouch = false
    mockEditorState.bold = false
    mockEditorState.italic = false
    mockEditorState.code = false
    mockEditorState.strike = false
    mockEditorState.canStrike = true
    mockEditorState.highlight = false
    mockEditorState.link = false
    mockGetAttributes.mockReturnValue({})
    mockResolve.mockReturnValue({})
    mockTextBetween.mockReturnValue('')
    mockIsActive.mockReturnValue(false)
    mockGetMarkRange.mockReturnValue(undefined)
  })

  // ── Visibility predicate ──────────────────────────────────────────────

  describe('visibility', () => {
    it('hides while words are dragged, which may go to the line under it', () => {
      bubbleMenuDragging = {}
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      expect(screen.queryByTestId('selection-bubble-menu')).not.toBeInTheDocument()
    })

    it('renders when selection is non-empty', () => {
      bubbleMenuSelectionEmpty = false
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      expect(screen.getByTestId('selection-bubble-menu')).toBeInTheDocument()
      expect(
        screen.getByRole('toolbar', { name: t('toolbar.selectionFormatting') }),
      ).toBeInTheDocument()
    })

    it('does not render when selection is empty', () => {
      bubbleMenuSelectionEmpty = true
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      expect(screen.queryByTestId('selection-bubble-menu')).toBeNull()
      expect(screen.queryByRole('button', { name: t('toolbar.bold') })).toBeNull()
    })

    // A non-empty NodeSelection (a selected block-link/block-ref chip or
    // image atom) must NOT show the mark bubble; the toggles are meaningless there.
    it('does not render over a non-empty NodeSelection (atom/chip)', () => {
      bubbleMenuSelectionEmpty = false
      bubbleMenuIsTextSelection = false
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      expect(screen.queryByTestId('selection-bubble-menu')).toBeNull()
    })

    // On coarse-pointer (touch) devices the floating bubble collides
    // with the OS's native selection handles, so it must be suppressed even over
    // a non-empty text selection; mobile formatting goes through the toolbar.
    it('does not render on touch (coarse pointer) even with a non-empty selection', () => {
      mockIsTouch = true
      bubbleMenuSelectionEmpty = false
      bubbleMenuIsTextSelection = true
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      expect(screen.queryByTestId('selection-bubble-menu')).toBeNull()
    })

    it('still renders on desktop (fine pointer) for a non-empty selection', () => {
      mockIsTouch = false
      bubbleMenuSelectionEmpty = false
      bubbleMenuIsTextSelection = true
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      expect(screen.getByTestId('selection-bubble-menu')).toBeInTheDocument()
    })

    it('hides all mark toggles when selection is empty', () => {
      bubbleMenuSelectionEmpty = true
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      for (const label of [
        t('toolbar.bold'),
        t('toolbar.italic'),
        t('toolbar.code'),
        t('toolbar.strikethrough'),
        t('toolbar.highlight'),
        t('toolbar.underline'),
        t('toolbar.link'),
      ]) {
        expect(screen.queryByRole('button', { name: label })).toBeNull()
      }
    })
  })

  // An existing link's URL/label had NO touch-reachable edit path:
  // this bubble is the only place `LinkEditPopover` mounts, and the blanket
  // `!isTouch` above suppressed it unconditionally. A caret resting inside a
  // link (an empty selection from a tap, not a drag) doesn't fight the OS
  // selection handles the way a live drag-selection does, so `shouldShow`
  // lets exactly that case through on touch.
  describe('#3276 f3 — touch-reachable link editing (caret in link)', () => {
    it('does not render on touch with an empty selection when the caret is NOT in a link', () => {
      mockIsTouch = true
      bubbleMenuSelectionEmpty = true
      mockIsActive.mockReturnValue(false)
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      expect(screen.queryByTestId('selection-bubble-menu')).toBeNull()
    })

    it('renders on touch with an empty selection when the caret IS inside an existing link', () => {
      mockIsTouch = true
      bubbleMenuSelectionEmpty = true
      mockIsActive.mockImplementation((name: unknown) => name === 'link')
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      expect(screen.getByTestId('selection-bubble-menu')).toBeInTheDocument()
      // The touch-reachable link affordance itself must be present, not just
      // the bubble container.
      expect(screen.getByRole('button', { name: t('toolbar.link') })).toBeInTheDocument()
    })

    it('still does not render on touch for a LIVE (non-empty) selection, even inside a link', () => {
      mockIsTouch = true
      bubbleMenuSelectionEmpty = false
      mockIsActive.mockImplementation((name: unknown) => name === 'link')
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      expect(screen.queryByTestId('selection-bubble-menu')).toBeNull()
    })

    it('is unaffected on desktop — non-empty selection still shows regardless of link state', () => {
      mockIsTouch = false
      bubbleMenuSelectionEmpty = false
      mockIsActive.mockReturnValue(false)
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      expect(screen.getByTestId('selection-bubble-menu')).toBeInTheDocument()
    })
  })

  // ── Rendering ────────────────────────────────────────────────────────

  describe('rendering', () => {
    // The bubble container gains an entry animation matching the
    // tooltip/suggestion popups (animate-in fade-in-0 zoom-in-95). The
    // duration-fast token collapses to 0 under prefers-reduced-motion.
    it('carries the enter-animation utility classes on the container', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const container = screen.getByTestId('selection-bubble-menu')
      expect(container.className).toContain('animate-in')
      expect(container.className).toContain('fade-in-0')
      expect(container.className).toContain('zoom-in-95')
      expect(container.className).toContain('duration-fast')
      expect(container.className).toContain('ease-smooth')
    })

    it('renders the 6 mark toggles + External link button', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      expect(screen.getByRole('button', { name: t('toolbar.bold') })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: t('toolbar.italic') })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: t('toolbar.code') })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: t('toolbar.strikethrough') })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: t('toolbar.highlight') })).toBeInTheDocument()
      // Underline was missing from the bubble unit test entirely; the
      // bubble renders all 6 marks from createMarkToggles, Underline included.
      expect(screen.getByRole('button', { name: t('toolbar.underline') })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: t('toolbar.link') })).toBeInTheDocument()
    })

    it('#216 C2 — mark buttons expose canonical aria-keyshortcuts', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      // Derived from the keyboard config, normalised to ARIA token form.
      expect(screen.getByRole('button', { name: t('toolbar.bold') })).toHaveAttribute(
        'aria-keyshortcuts',
        'Control+B',
      )
      expect(screen.getByRole('button', { name: t('toolbar.italic') })).toHaveAttribute(
        'aria-keyshortcuts',
        'Control+I',
      )
      expect(screen.getByRole('button', { name: t('toolbar.code') })).toHaveAttribute(
        'aria-keyshortcuts',
        'Control+Shift+K',
      )
      expect(screen.getByRole('button', { name: t('toolbar.strikethrough') })).toHaveAttribute(
        'aria-keyshortcuts',
        'Control+Shift+S',
      )
      expect(screen.getByRole('button', { name: t('toolbar.highlight') })).toHaveAttribute(
        'aria-keyshortcuts',
        'Control+Shift+H',
      )
    })

    it('has role="toolbar" with aria-label "Selection formatting"', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const toolbar = screen.getByRole('toolbar', {
        name: t('toolbar.selectionFormatting'),
      })
      expect(toolbar).toBeInTheDocument()
    })

    it('renders one separator between marks and external link', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const seps = screen.getAllByTestId('separator')
      expect(seps).toHaveLength(1)
      expect(seps[0]).toHaveAttribute('data-orientation', 'vertical')
    })

    it('uses semantic theming tokens (bg-popover, border-border)', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const bubble = screen.getByTestId('selection-bubble-menu')
      expect(bubble.className).toContain('bg-popover')
      expect(bubble.className).toContain('border-border')
    })
  })

  // ── Active mark state ────────────────────────────────────────────────

  describe('active marks', () => {
    it('shows bold as pressed when active', () => {
      mockEditorState.bold = true
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const btn = screen.getByRole('button', { name: t('toolbar.bold') })
      expect(btn).toHaveAttribute('aria-pressed', 'true')
      expect(btn.className).toContain('bg-accent')
    })

    it('shows italic as pressed when active', () => {
      mockEditorState.italic = true
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const btn = screen.getByRole('button', { name: t('toolbar.italic') })
      expect(btn).toHaveAttribute('aria-pressed', 'true')
      expect(btn.className).toContain('bg-accent')
    })

    it('shows code as pressed when active', () => {
      mockEditorState.code = true
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const btn = screen.getByRole('button', { name: t('toolbar.code') })
      expect(btn).toHaveAttribute('aria-pressed', 'true')
      expect(btn.className).toContain('bg-accent')
    })

    it('shows underline as pressed when active (#1170 selector fix)', () => {
      mockEditorState.underline = true
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const btn = screen.getByRole('button', { name: t('toolbar.underline') })
      expect(btn).toHaveAttribute('aria-pressed', 'true')
      expect(btn.className).toContain('bg-accent')
    })

    it('shows marks as not pressed when inactive', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)

      for (const label of [
        t('toolbar.bold'),
        t('toolbar.italic'),
        t('toolbar.code'),
        t('toolbar.strikethrough'),
        t('toolbar.highlight'),
      ]) {
        const btn = screen.getByRole('button', { name: label })
        expect(btn).toHaveAttribute('aria-pressed', 'false')
        // bg-accent must not be a standalone class (hover:bg-accent comes
        // from the ghost variant).
        const classes = btn.className.split(/\s+/)
        expect(classes).not.toContain('bg-accent')
      }
    })
  })

  // Strikethrough is a no-op inside inline `code` / `codeBlock`
  // (schema excludes the strike mark there); the button must grey out
  // rather than render as an available-but-inert control.
  describe('disabled marks (#2995)', () => {
    it('disables strikethrough when editor.can().toggleStrike() is false (code context)', () => {
      mockEditorState.canStrike = false
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const btn = screen.getByRole('button', { name: t('toolbar.strikethrough') })
      expect(btn).toBeDisabled()
    })

    it('enables strikethrough when editor.can().toggleStrike() is true (normal text)', () => {
      mockEditorState.canStrike = true
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const btn = screen.getByRole('button', { name: t('toolbar.strikethrough') })
      expect(btn).not.toBeDisabled()
    })

    it('does not disable the other mark toggles when strikethrough is disabled', () => {
      mockEditorState.canStrike = false
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      for (const label of [
        t('toolbar.bold'),
        t('toolbar.italic'),
        t('toolbar.code'),
        t('toolbar.highlight'),
        t('toolbar.underline'),
      ]) {
        expect(screen.getByRole('button', { name: label })).not.toBeDisabled()
      }
    })

    it('passes axe audit with strikethrough disabled', async () => {
      mockEditorState.canStrike = false
      const { container } = render(<SelectionBubbleMenu editor={makeEditor()} />)
      expect(await axe(container)).toHaveNoViolations()
    })
  })

  // ── Button actions ───────────────────────────────────────────────────

  describe('button actions', () => {
    it('toggles bold via editor chain on pointerdown', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const btn = screen.getByRole('button', { name: t('toolbar.bold') })

      const event = new PointerEvent('pointerdown', { bubbles: true, cancelable: true })
      const preventSpy = vi.spyOn(event, 'preventDefault')
      fireEvent(btn, event)

      expect(preventSpy).toHaveBeenCalled()
      expect(mockChain).toHaveBeenCalled()
      expect(mockFocus).toHaveBeenCalled()
      expect(mockToggleBold).toHaveBeenCalled()
      expect(mockRun).toHaveBeenCalled()
    })

    it('toggles italic via editor chain on pointerdown', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      fireEvent.pointerDown(screen.getByRole('button', { name: t('toolbar.italic') }))
      expect(mockToggleItalic).toHaveBeenCalled()
      expect(mockRun).toHaveBeenCalled()
    })

    it('toggles code via editor chain on pointerdown', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      fireEvent.pointerDown(screen.getByRole('button', { name: t('toolbar.code') }))
      expect(mockToggleCode).toHaveBeenCalled()
      expect(mockRun).toHaveBeenCalled()
    })

    it('toggles strikethrough via editor chain on pointerdown', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      fireEvent.pointerDown(screen.getByRole('button', { name: t('toolbar.strikethrough') }))
      expect(mockToggleStrike).toHaveBeenCalled()
      expect(mockRun).toHaveBeenCalled()
    })

    it('toggles highlight via editor chain on pointerdown', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      fireEvent.pointerDown(screen.getByRole('button', { name: t('toolbar.highlight') }))
      expect(mockToggleHighlight).toHaveBeenCalled()
      expect(mockRun).toHaveBeenCalled()
    })

    // Underline was never rendered nor exercised by the bubble unit
    // test. Assert its pointerdown drives the toggleUnderline chain command.
    it('toggles underline via editor chain on pointerdown', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      fireEvent.pointerDown(screen.getByRole('button', { name: t('toolbar.underline') }))
      expect(mockToggleUnderline).toHaveBeenCalled()
      expect(mockRun).toHaveBeenCalled()
    })

    it('mark-toggle preserves editor focus by calling preventDefault on pointerdown', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      for (const label of [
        t('toolbar.bold'),
        t('toolbar.italic'),
        t('toolbar.code'),
        t('toolbar.strikethrough'),
        t('toolbar.highlight'),
        t('toolbar.underline'),
      ]) {
        const btn = screen.getByRole('button', { name: label })
        const event = new PointerEvent('pointerdown', { bubbles: true, cancelable: true })
        const prevented = !btn.dispatchEvent(event)
        expect(prevented).toBe(true)
      }
    })
  })

  describe('keyboard activation (#6159)', () => {
    it('Enter or Space on a mark toggle (a click with detail 0) toggles the mark', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      fireEvent.click(screen.getByRole('button', { name: t('toolbar.bold') }), { detail: 0 })
      expect(mockToggleBold).toHaveBeenCalledTimes(1)
      expect(mockRun).toHaveBeenCalledTimes(1)
    })

    it('a pointer press toggles once: its own click (detail 1) does not toggle again', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const btn = screen.getByRole('button', { name: t('toolbar.italic') })
      fireEvent.pointerDown(btn)
      fireEvent.click(btn, { detail: 1 })
      expect(mockToggleItalic).toHaveBeenCalledTimes(1)
    })

    it('a keyboard click on External link opens the link popover', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      fireEvent.click(screen.getByRole('button', { name: t('toolbar.link') }), { detail: 0 })
      expect(document.querySelector('[data-popover]')).toHaveAttribute('data-open', 'true')
    })
  })

  // ── Link popover actions ─────────────────────────────────────────────

  describe('link popover', () => {
    it('opens link popover when clicking External link button', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const linkBtn = screen.getByRole('button', { name: t('toolbar.link') })
      const popover = document.querySelector('[data-popover]') as HTMLElement
      expect(popover).toHaveAttribute('data-open', 'false')

      fireEvent.pointerDown(linkBtn)

      const popoverAfter = document.querySelector('[data-popover]') as HTMLElement
      expect(popoverAfter).toHaveAttribute('data-open', 'true')
    })

    it('opens the highlight colour swatches from its own button (#6759)', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const colorPopover = screen.getByTestId('highlight-color-picker').closest('[data-popover]')
      expect(colorPopover).toHaveAttribute('data-open', 'false')

      fireEvent.pointerDown(screen.getByRole('button', { name: t('toolbar.highlightColor') }))

      expect(colorPopover).toHaveAttribute('data-open', 'true')
      // The link popover stays closed.
      expect(document.querySelector('[data-popover]')).toHaveAttribute('data-open', 'false')
    })

    it('passes isEditing=false and empty initialUrl when no link is active', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)

      const mock = screen.getByTestId('link-edit-popover-mock')
      expect(mock).toHaveAttribute('data-is-editing', 'false')
      expect(mock).toHaveAttribute('data-initial-url', '')
    })

    it('passes isEditing=true and pre-filled URL when link is active', () => {
      mockEditorState.link = true
      mockGetAttributes.mockReturnValue({ href: 'https://example.com' })
      render(<SelectionBubbleMenu editor={makeEditor()} />)

      const mock = screen.getByTestId('link-edit-popover-mock')
      expect(mock).toHaveAttribute('data-is-editing', 'true')
      expect(mock).toHaveAttribute('data-initial-url', 'https://example.com')
    })

    it('closes popover when LinkEditPopover calls onClose', async () => {
      const user = userEvent.setup()
      render(<SelectionBubbleMenu editor={makeEditor()} />)

      // Open the popover first
      fireEvent.pointerDown(screen.getByRole('button', { name: t('toolbar.link') }))
      const closeBtn = screen.getByTestId('close-popover')
      const popover = closeBtn.closest('[data-popover]') as HTMLElement
      expect(popover).toHaveAttribute('data-open', 'true')

      // Click the close button in the mocked LinkEditPopover
      await user.click(closeBtn)
      const linkEditMock = screen.getByTestId('link-edit-popover-mock')
      const popoverAfter = linkEditMock.closest('[data-popover]') as HTMLElement
      expect(popoverAfter).toHaveAttribute('data-open', 'false')
    })

    it('opens empty on plain text after it was dismissed on a link', () => {
      const selection = { from: 3, to: 7, $from: { pos: 3, nodeAfter: null } }
      const editor = Object.assign(makeEditor() as object, {
        state: { doc: { resolve: mockResolve, textBetween: mockTextBetween }, selection },
      }) as never
      mockTextBetween.mockImplementation(((from: number) =>
        from === 3 ? 'plain' : 'the link') as never)
      mockGetAttributes.mockReturnValue({ href: 'https://previous.example' })
      mockGetMarkRange.mockReturnValue({ from: 20, to: 28 })
      render(<SelectionBubbleMenu editor={editor} />)
      act(() => {
        mockEditorDom.dispatchEvent(new CustomEvent('open-link-popover'))
      })
      const popover = screen.getByTestId('link-edit-popover-mock')
      expect(popover).toHaveAttribute('data-initial-url', 'https://previous.example')

      // Pressed while open, the button closes the popover; the next press opens it here.
      const button = screen.getByRole('button', { name: t('toolbar.link') })
      fireEvent.pointerDown(button)
      expect(popover.closest('[data-popover]')).toHaveAttribute('data-open', 'false')
      mockGetMarkRange.mockReturnValue(undefined)
      fireEvent.pointerDown(button)

      expect(popover.closest('[data-popover]')).toHaveAttribute('data-open', 'true')
      expect(popover).toHaveAttribute('data-is-editing', 'false')
      expect(popover).toHaveAttribute('data-initial-url', '')
      expect(popover).toHaveAttribute('data-initial-label', 'plain')
      expect(popover).toHaveAttribute('data-saved-selection', JSON.stringify({ from: 3, to: 7 }))
    })

    it('opens from its button on a link with the link, all of it selected', () => {
      mockEditorState.link = true
      mockTextBetween.mockReturnValue('the link')
      mockGetAttributes.mockReturnValue({ href: 'https://here.example' })
      mockGetMarkRange.mockReturnValue({ from: 20, to: 28 })
      const { rerender } = render(<SelectionBubbleMenu editor={makeEditor()} />)
      fireEvent.pointerDown(screen.getByRole('button', { name: t('toolbar.link') }))
      // Opening moves the focus, after which the editor can report no link at the caret.
      mockEditorState.link = false
      rerender(<SelectionBubbleMenu editor={makeEditor()} />)

      const popover = screen.getByTestId('link-edit-popover-mock')
      expect(popover).toHaveAttribute('data-is-editing', 'true')
      expect(popover).toHaveAttribute('data-initial-url', 'https://here.example')
      expect(popover).toHaveAttribute('data-initial-label', 'the link')
      expect(popover).toHaveAttribute('data-saved-selection', JSON.stringify({ from: 20, to: 28 }))
    })

    it('Ctrl+K at a caret at the edge of a link opens it, saving no selection without one', () => {
      mockTextBetween.mockReturnValue('the link')
      mockGetMarkRange.mockReturnValue({ from: 20, to: 28 })
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const ctrlK = (at: number) =>
        act(() => {
          mockEditorDom.dispatchEvent(
            new CustomEvent('open-link-popover', { detail: { from: at, to: at } }),
          )
        })
      ctrlK(20)
      const popover = screen.getByTestId('link-edit-popover-mock')
      // The caret there carries no link mark, so the editor names no URL.
      expect(popover).toHaveAttribute('data-initial-url', '')
      expect(popover).toHaveAttribute('data-initial-label', 'the link')

      mockGetMarkRange.mockReturnValue(undefined)
      ctrlK(5)
      expect(popover).toHaveAttribute('data-saved-selection', '')
    })

    it('Ctrl+K reads the editor it is given now', () => {
      const { rerender } = render(<SelectionBubbleMenu editor={makeEditor()} />)
      const dom = document.createElement('div')
      const next = Object.assign(makeEditor() as object, {
        view: { dom },
        state: {
          doc: { resolve: mockResolve, textBetween: () => 'next link' },
          selection: { from: 2, to: 2, $from: { pos: 2, nodeAfter: null } },
        },
        getAttributes: () => ({ href: 'https://next.example' }),
      }) as never
      mockGetMarkRange.mockReturnValue({ from: 1, to: 9 })
      rerender(<SelectionBubbleMenu editor={next} />)

      act(() => {
        dom.dispatchEvent(new CustomEvent('open-link-popover'))
      })

      const popover = screen.getByTestId('link-edit-popover-mock')
      expect(popover.closest('[data-popover]')).toHaveAttribute('data-open', 'true')
      expect(popover).toHaveAttribute('data-initial-url', 'https://next.example')
      expect(popover).toHaveAttribute('data-initial-label', 'next link')
    })

    it('opens popover on Ctrl+K custom event from editor DOM', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)

      const popover = document.querySelector('[data-popover]') as HTMLElement
      expect(popover).toHaveAttribute('data-open', 'false')

      // Simulate the custom event dispatched by the ExternalLink extension
      act(() => {
        mockEditorDom.dispatchEvent(new CustomEvent('open-link-popover', { bubbles: true }))
      })

      const popoverAfter = document.querySelector('[data-popover]') as HTMLElement
      expect(popoverAfter).toHaveAttribute('data-open', 'true')
    })

    it.each([
      ['block_ref', 2, 'false'],
      ['tag_ref', 2, 'false'],
      ['block_link', 2, 'true'],
      ['block_ref', 9, 'true'],
    ])('Ctrl+K on a %s chip selected as far as %s: the form is open: %s', (name, to, open) => {
      const editor = makeEditor() as { state: { selection: object } }
      const nodeAfter = { type: { name }, nodeSize: 1 }
      editor.state.selection = { from: 1, to, $from: { pos: 1, nodeAfter } }
      render(<SelectionBubbleMenu editor={editor as never} />)

      act(() => {
        mockEditorDom.dispatchEvent(
          new CustomEvent('open-link-popover', { detail: { from: 1, to } }),
        )
      })

      expect(document.querySelector('[data-popover]')).toHaveAttribute('data-open', open)
    })

    it('Ctrl+K event with selection range passes savedSelection to popover', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)

      act(() => {
        mockEditorDom.dispatchEvent(
          new CustomEvent('open-link-popover', {
            bubbles: true,
            detail: { from: 5, to: 15 },
          }),
        )
      })

      const popoverAfter = document.querySelector('[data-popover]') as HTMLElement
      expect(popoverAfter).toHaveAttribute('data-open', 'true')

      const popoverMock = screen.getByTestId('link-edit-popover-mock')
      expect(popoverMock).toHaveAttribute(
        'data-saved-selection',
        JSON.stringify({ from: 5, to: 15 }),
      )
    })

    it('shows External link as pressed when link is active', () => {
      mockEditorState.link = true
      mockGetAttributes.mockReturnValue({ href: 'https://example.com' })
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const btn = screen.getByRole('button', { name: t('toolbar.link') })
      expect(btn).toHaveAttribute('aria-pressed', 'true')
      expect(btn.className).toContain('bg-accent')
    })

    it('passes initialLabel="" when no link is active', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const mock = screen.getByTestId('link-edit-popover-mock')
      expect(mock).toHaveAttribute('data-initial-label', '')
    })

    it('passes link text as initialLabel when link is active', () => {
      mockEditorState.link = true
      mockGetAttributes.mockReturnValue({ href: 'https://example.com' })
      mockGetMarkRange.mockReturnValue({ from: 5, to: 17 })
      mockTextBetween.mockReturnValue('Example Site')
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const mock = screen.getByTestId('link-edit-popover-mock')
      expect(mock).toHaveAttribute('data-initial-label', 'Example Site')
    })

    it('passes selected text as initialLabel when Ctrl+K with selection', () => {
      mockTextBetween.mockReturnValue('selected text')
      render(<SelectionBubbleMenu editor={makeEditor()} />)

      act(() => {
        mockEditorDom.dispatchEvent(
          new CustomEvent('open-link-popover', {
            bubbles: true,
            detail: { from: 5, to: 18 },
          }),
        )
      })

      const mock = screen.getByTestId('link-edit-popover-mock')
      expect(mock).toHaveAttribute('data-initial-label', 'selected text')
    })

    it('Ctrl+K inside existing link uses full mark range for savedSelection', () => {
      mockEditorState.link = true
      mockIsActive.mockReturnValue(true)
      mockGetMarkRange.mockReturnValue({ from: 3, to: 20 })
      mockGetAttributes.mockReturnValue({ href: 'https://example.com' })
      render(<SelectionBubbleMenu editor={makeEditor()} />)

      act(() => {
        mockEditorDom.dispatchEvent(
          new CustomEvent('open-link-popover', {
            bubbles: true,
            detail: { from: 8, to: 12 },
          }),
        )
      })

      const mock = screen.getByTestId('link-edit-popover-mock')
      expect(mock).toHaveAttribute('data-saved-selection', JSON.stringify({ from: 3, to: 20 }))
    })

    it('External link prevents default on pointerdown to preserve editor focus', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const btn = screen.getByRole('button', { name: t('toolbar.link') })
      const event = new PointerEvent('pointerdown', { bubbles: true, cancelable: true })
      const prevented = !btn.dispatchEvent(event)
      expect(prevented).toBe(true)
    })
  })

  // ── aria-controls linking ────────────────────────────────────────────

  describe('aria-controls', () => {
    it('sets aria-controls to editor-{blockId} when blockId is provided', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} blockId="B1" />)
      const toolbar = screen.getByRole('toolbar', { name: t('toolbar.selectionFormatting') })
      expect(toolbar).toHaveAttribute('aria-controls', 'editor-B1')
    })

    it('does not set aria-controls when blockId is omitted', () => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      const toolbar = screen.getByRole('toolbar', { name: t('toolbar.selectionFormatting') })
      expect(toolbar).not.toHaveAttribute('aria-controls')
    })
  })

  // ── Tooltip labels ────────────────────────────────────────────────────

  describe('keyboard shortcut tooltips', () => {
    /** Collect rendered tooltip strings (Radix Tooltip content is mocked above). */
    function tooltipTexts(): string[] {
      return screen.getAllByTestId('tooltip-content').map((el) => el.textContent ?? '')
    }

    it.each([
      ['Bold', 'Ctrl+B'],
      ['Inline code', 'Ctrl+Shift+K'],
      ['External link', 'Ctrl+K'],
    ])("%s's tooltip draws its keys, %s", (name, keys) => {
      render(<SelectionBubbleMenu editor={makeEditor()} />)
      expect(tooltipTexts()).toContain(`${name}${keys}`)
      expect(screen.getByText(keys).tagName).toBe('KBD')
    })

    it('a tooltip follows a rebinding', () => {
      setCustomShortcut('inlineCode', 'Ctrl + Alt + C')
      try {
        render(<SelectionBubbleMenu editor={makeEditor()} />)
        expect(tooltipTexts()).toContain('Inline codeCtrl+Alt+C')
      } finally {
        resetAllShortcuts()
      }
    })
  })

  // ── Accessibility ────────────────────────────────────────────────────

  describe('a11y', () => {
    it('passes axe audit when bubble menu is visible', async () => {
      bubbleMenuSelectionEmpty = false
      const { container } = render(<SelectionBubbleMenu editor={makeEditor()} />)
      expect(await axe(container)).toHaveNoViolations()
    })

    it('passes axe audit with active marks', async () => {
      mockEditorState.bold = true
      mockEditorState.italic = true
      const { container } = render(<SelectionBubbleMenu editor={makeEditor()} />)
      expect(await axe(container)).toHaveNoViolations()
    })

    it('passes axe audit when bubble menu is hidden (empty selection)', async () => {
      bubbleMenuSelectionEmpty = true
      const { container } = render(<SelectionBubbleMenu editor={makeEditor()} />)
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})
