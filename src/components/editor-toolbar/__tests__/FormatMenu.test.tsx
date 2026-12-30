/**
 * Tests for FormatMenu, the "Format" popover's content: the inline mark toggles, reachable from
 * the toolbar without a selection and on touch, where it also has the Link button that the
 * selection bubble keeps hidden there.
 */

import { fireEvent, render, screen } from '@testing-library/react'
import type React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { FormatMenu } from '@/components/editor-toolbar/FormatMenu'
import { t } from '@/lib/i18n'

// ── Mocks ────────────────────────────────────────────────────────────────

const mockEditorState = {
  bold: false,
  italic: false,
  code: false,
  strike: false,
  canStrike: true,
  canHighlight: true,
  underline: false,
  highlight: false,
}

vi.mock('@tiptap/react', () => ({
  useEditorState: () => mockEditorState,
}))

const touch = vi.hoisted(() => ({ is: true }))
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => touch.is }))

vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode; asChild?: boolean }) => (
    <>{children}</>
  ),
  TooltipContent: ({ children }: { children: React.ReactNode }) => (
    <span data-testid="tooltip-content">{children}</span>
  ),
}))

// ── Editor mock helpers ─────────────────────────────────────────────────

const mockRun = vi.fn()
const mockToggleBold = vi.fn(() => ({ run: mockRun }))
const mockFocus = vi.fn(() => ({ toggleBold: mockToggleBold }))
const mockChain = vi.fn(() => ({ focus: mockFocus }))
const mockGetAttributes = vi.fn(() => ({}))
const mockIsActive = vi.fn(() => false)
const mockCanToggleStrike = vi.fn(() => true)
const mockCan = vi.fn(() => ({ toggleStrike: mockCanToggleStrike }))

function makeEditor() {
  return {
    chain: mockChain,
    getAttributes: mockGetAttributes,
    isActive: mockIsActive,
    can: mockCan,
    state: {
      doc: { resolve: vi.fn(() => ({})), textBetween: vi.fn(() => '') },
      selection: { from: 0, to: 0 },
    },
    schema: { marks: { link: { name: 'link' } } },
  } as never
}

describe('FormatMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockEditorState.bold = false
    mockEditorState.italic = false
    mockEditorState.code = false
    mockEditorState.strike = false
    mockEditorState.canStrike = true
    mockEditorState.canHighlight = true
    mockEditorState.underline = false
    mockEditorState.highlight = false
    mockGetAttributes.mockReturnValue({})
    mockIsActive.mockReturnValue(false)
    mockCanToggleStrike.mockReturnValue(true)
  })

  it('renders the 6 mark toggles reachable without a selection, ungated by touch', () => {
    render(<FormatMenu editor={makeEditor()} onClose={vi.fn()} />)
    for (const key of [
      'toolbar.bold',
      'toolbar.italic',
      'toolbar.code',
      'toolbar.strikethrough',
      'toolbar.highlight',
      'toolbar.underline',
    ]) {
      expect(screen.getByRole('button', { name: t(key) })).toBeInTheDocument()
    }
  })

  // IconButtons, so a touch press-and-hold shows the name; the
  // shortcut follows it, from the keyboard catalog (Bold's too).
  it.each([
    ['toolbar.bold', 'Ctrl+B'],
    ['toolbar.underline', 'Ctrl+U'],
    ['toolbar.code', 'Ctrl+Shift+K'],
  ])('the %s toggle is an IconButton whose tooltip shows the name, then %s', (label, keys) => {
    render(<FormatMenu editor={makeEditor()} onClose={vi.fn()} />)
    const btn = screen.getByRole('button', { name: t(label) })
    expect(btn).toHaveAttribute('data-slot', 'icon-button')
    const tip = btn.nextElementSibling as HTMLElement
    expect(tip).toHaveAttribute('data-testid', 'tooltip-content')
    expect(tip.firstChild?.textContent).toBe(t(label))
    expect(tip.querySelector('kbd')).toHaveTextContent(keys)
  })

  it('has no a11y violations', async () => {
    const { container } = render(<FormatMenu editor={makeEditor()} onClose={vi.fn()} />)
    expect(await axe(container)).toHaveNoViolations()
  })

  it('on touch, Link closes the popover and opens the link one at the selection', () => {
    const dom = document.createElement('div')
    const opened = vi.fn()
    dom.addEventListener('open-link-popover', (e) => opened((e as CustomEvent).detail))
    const onClose = vi.fn()
    const editor = {
      ...(makeEditor() as object),
      view: { dom },
      state: { selection: { from: 2, to: 6 } },
    } as never
    render(<FormatMenu editor={editor} onClose={onClose} />)

    fireEvent.click(screen.getByRole('button', { name: t('toolbar.link') }))

    expect(onClose).toHaveBeenCalledOnce()
    expect(opened).toHaveBeenCalledExactlyOnceWith({ from: 2, to: 6 })
  })

  it('without touch there is no Link button: the selection bubble has it', () => {
    touch.is = false
    render(<FormatMenu editor={makeEditor()} onClose={vi.fn()} />)
    expect(screen.queryByRole('button', { name: t('toolbar.link') })).toBeNull()
    touch.is = true
  })

  it('reflects active marks via aria-pressed', () => {
    mockEditorState.bold = true
    render(<FormatMenu editor={makeEditor()} onClose={vi.fn()} />)
    expect(screen.getByRole('button', { name: t('toolbar.bold') })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByRole('button', { name: t('toolbar.italic') })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  })

  it('disables what the selection cannot take', () => {
    mockEditorState.canStrike = false
    mockEditorState.canHighlight = false
    render(<FormatMenu editor={makeEditor()} onClose={vi.fn()} />)
    for (const key of ['toolbar.strikethrough', 'toolbar.highlight']) {
      expect(screen.getByRole('button', { name: t(key) })).toBeDisabled()
    }
    for (const swatch of screen.getAllByRole('radio')) expect(swatch).toBeDisabled()
    for (const key of ['toolbar.bold', 'toolbar.italic', 'toolbar.code']) {
      expect(screen.getByRole('button', { name: t(key) })).not.toBeDisabled()
    }
  })

  it('prevents default on pointerdown to preserve editor focus', () => {
    render(<FormatMenu editor={makeEditor()} onClose={vi.fn()} />)
    const btn = screen.getByRole('button', { name: t('toolbar.bold') })
    const event = new PointerEvent('pointerdown', { bubbles: true, cancelable: true })
    const prevented = !btn.dispatchEvent(event)
    expect(prevented).toBe(true)
  })
})
