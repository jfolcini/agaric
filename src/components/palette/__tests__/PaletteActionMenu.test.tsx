/**
 * Tests for PaletteActionMenu, the menu of one row of the command palette. That it stands under
 * its row, a browser has to show: `e2e/palette-modes.spec.ts`.
 */

import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  type PaletteAction,
  PaletteActionMenu,
  type PaletteActionMenuProps,
} from '@/components/palette/PaletteActionMenu'
import { __resetPlatformCacheForTests } from '@/lib/platform'

const ORIGINAL_PLATFORM = navigator.platform

function setPlatform(value: string): void {
  Object.defineProperty(navigator, 'platform', { value, configurable: true })
  __resetPlatformCacheForTests()
}

afterEach(() => {
  setPlatform(ORIGINAL_PLATFORM)
})

const ACTIONS: ReadonlyArray<PaletteAction> = [
  { id: 'open', label: 'Open in new tab', hint: 'Ctrl + Enter' },
  { id: 'bookmark', label: 'Bookmark' },
  { id: 'delete', label: 'Delete page' },
]

function renderMenu(overrides: Partial<PaletteActionMenuProps> = {}) {
  const props: PaletteActionMenuProps = {
    row: document.createElement('div'),
    actions: ACTIONS,
    onAction: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  }
  const result = render(<PaletteActionMenu {...props} />)
  return { ...result, props }
}

describe('PaletteActionMenu', () => {
  // ── Rendering ──────────────────────────────────────────────────────
  it('renders one menuitem per action with its label', () => {
    renderMenu()

    const menu = screen.getByRole('menu')
    expect(menu).toBeInTheDocument()

    const items = screen.getAllByRole('menuitem')
    expect(items).toHaveLength(ACTIONS.length)
    expect(screen.getByText('Open in new tab')).toBeInTheDocument()
    expect(screen.getByText('Bookmark')).toBeInTheDocument()
    expect(screen.getByText('Delete page')).toBeInTheDocument()
  })

  it('exposes a stable testid per action id', () => {
    renderMenu()

    expect(screen.getByTestId('palette-action-open')).toBeInTheDocument()
    expect(screen.getByTestId('palette-action-bookmark')).toBeInTheDocument()
    expect(screen.getByTestId('palette-action-delete')).toBeInTheDocument()
  })

  it('renders nothing when the action list is empty', () => {
    renderMenu({ actions: [] })

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument()
  })

  // The catalog's `Ctrl` is the platform mod key.
  it.each([
    ['Linux x86_64', 'Ctrl+Enter'],
    ['Win32', 'Ctrl+Enter'],
    ['MacIntel', '⌘Enter'],
  ])('renders the optional hint chip as decorative (aria-hidden) on %s', (platform, keys) => {
    setPlatform(platform)
    renderMenu()

    const hint = screen.getByTestId('palette-action-open-hint')
    expect(Array.from(hint.querySelectorAll('kbd')).map((k) => k.textContent)).toEqual([keys])
    expect(hint).toHaveAttribute('aria-hidden', 'true')
  })

  // ── Activation ─────────────────────────────────────────────────────
  it('clicking an action fires onAction with that action id', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu()

    await user.click(screen.getByText('Bookmark'))

    expect(props.onAction).toHaveBeenCalledTimes(1)
    expect(props.onAction).toHaveBeenCalledWith('bookmark')
  })

  it('clicking a different action fires onAction with its own id', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu()

    await user.click(screen.getByText('Delete page'))

    expect(props.onAction).toHaveBeenCalledWith('delete')
  })

  // ── Focus + keyboard navigation ────────────────────────────────────
  it('focuses the first action on mount', () => {
    renderMenu()

    const items = screen.getAllByRole('menuitem')
    expect(items[0]).toHaveFocus()
  })

  it('Enter on the focused (first) item activates it', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu()

    // First item is focused on mount; Enter activates the native button.
    await user.keyboard('{Enter}')

    expect(props.onAction).toHaveBeenCalledWith('open')
  })

  it('the arrow keys move the focus among the actions, and wrap', async () => {
    const user = userEvent.setup()
    renderMenu()
    const items = screen.getAllByRole('menuitem')
    await user.keyboard('{ArrowDown}')
    expect(items[1]).toHaveFocus()
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(items.at(-1)).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(items[0]).toHaveFocus()
  })

  // ── Escape + dismissal ─────────────────────────────────────────────
  it('Escape closes the menu via onClose', () => {
    const { props } = renderMenu()

    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })

    expect(props.onClose).toHaveBeenCalledTimes(1)
    expect(props.onAction).not.toHaveBeenCalled()
  })

  it('a press outside the menu closes it', async () => {
    const { props } = renderMenu()
    await userEvent.setup({ pointerEventsCheck: 0 }).click(document.body)
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('pointerdown inside the menu does not close it', () => {
    const { props } = renderMenu()

    fireEvent.pointerDown(screen.getByText('Open in new tab'))

    expect(props.onClose).not.toHaveBeenCalled()
  })

  // ── a11y ───────────────────────────────────────────────────────────
  it('has no a11y violations', async () => {
    renderMenu()

    const results = await axe(screen.getByRole('menu'))
    expect(results).toHaveNoViolations()
  })
})
