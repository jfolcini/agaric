/**
 * Tests for KeyboardShortcuts component (UX #9).
 *
 * Validates:
 *  - Renders the sheet content when open
 *  - Shows all shortcut entries
 *  - Global `?` key listener opens the sheet
 *  - Does NOT open when typing in an input
 *  - a11y compliance
 */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { KeyboardShortcuts } from '@/components/common/KeyboardShortcuts'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { t } from '@/lib/i18n'
import { setCustomShortcut } from '@/lib/keyboard-config/storage'
import { CLOSE_ALL_OVERLAYS_EVENT } from '@/lib/overlay-events'
import { __resetPlatformCacheForTests } from '@/lib/platform'
import { useNavigationStore } from '@/stores/navigation'

vi.mock('@/hooks/useKeyboardHints', () => ({ useKeyboardHints: vi.fn(() => true) }))

const originalPlatform = Object.getOwnPropertyDescriptor(navigator, 'platform')

function setPlatform(value: string): void {
  Object.defineProperty(navigator, 'platform', {
    value,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(navigator, 'userAgentData', {
    value: undefined,
    configurable: true,
    writable: true,
  })
  __resetPlatformCacheForTests()
}

function restorePlatform(): void {
  if (originalPlatform) {
    Object.defineProperty(navigator, 'platform', originalPlatform)
  }
  __resetPlatformCacheForTests()
}

describe('KeyboardShortcuts', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.mocked(useKeyboardHints).mockReturnValue(true)
    // Default tests to non-mac unless overridden.
    setPlatform('Linux x86_64')
  })

  afterEach(() => {
    restorePlatform()
  })

  it('renders sheet content when open', () => {
    render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

    expect(screen.getByText(t('shortcuts.title'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.sheetDescription'))).toBeInTheDocument()
  })

  it('does not render sheet content when closed', () => {
    render(<KeyboardShortcuts open={false} onOpenChange={vi.fn()} />)

    expect(screen.queryByText(t('shortcuts.title'))).not.toBeInTheDocument()
  })

  it('gives the focus back to what had it when it closes', async () => {
    const view = (open: boolean) => (
      <>
        <button type="button">Opener</button>
        <KeyboardShortcuts open={open} onOpenChange={vi.fn()} />
      </>
    )
    const { rerender } = render(view(false))
    const opener = screen.getByRole('button', { name: 'Opener' })
    opener.focus()
    rerender(view(true))
    await waitFor(() => expect(opener).not.toHaveFocus())

    rerender(view(false))

    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('shows all shortcut entries', () => {
    render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

    // Verify category headers
    expect(screen.getByText(t('keyboard.category.navigation'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.category.editing'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.category.pickers'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.category.undoRedo'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.category.historyView'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.category.global'))).toBeInTheDocument()

    // Verify all shortcuts are present
    expect(screen.getByText(t('keyboard.moveToPreviousBlock'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.moveToNextBlock'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.saveBlockAndClose'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.deleteBlock'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.mergeWithPrevious'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.mergeWithNext'))).toBeInTheDocument()
    // Tab indents / dedents, and a key of the user's own would.
    expect(screen.getAllByText(t('keyboard.indentBlock'))).toHaveLength(2)
    expect(screen.getAllByText(t('keyboard.dedentBlock'))).toHaveLength(2)
    // As those of a due date, which has none until one is set.
    expect(screen.getAllByText(t('keyboard.settings.noKey'))).toHaveLength(3)
    expect(screen.getByText(t('keyboard.tagPicker'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.blockLinkPicker'))).toBeInTheDocument()
    expect(screen.getAllByText(t('keyboard.slashCommandMenu')).length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText(t('keyboard.showKeyboardShortcuts'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.closeOverlays'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.toggleCodeBlock'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.moveBlockUp'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.moveBlockDown'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.focusSearch'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.createNewPage'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.collapseExpandChildren'))).toBeInTheDocument()

    // Verify key labels (one keycap per chord)
    expect(screen.getAllByText('Enter').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('Ctrl+Shift+↑').length).toBeGreaterThanOrEqual(1)
    // Bare `@` and `[[` now also appear in the Essential
    // group's trigger kbds, so there can be more than one match.
    expect(screen.getAllByText('@').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('[[').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('Escape').length).toBeGreaterThanOrEqual(1)

    // Verify conditions are rendered separately from keys: the pickers,
    // line break, bold/italic, going to the bar and finishing a canvas card's edit are
    // `inEditor`; the tab, interface-zoom and F6 shortcuts `desktopOnly`.
    expect(screen.getAllByText(t('keyboard.condition.inEditor')).length).toBe(12)
    expect(screen.getAllByText(t('keyboard.condition.desktopOnly')).length).toBe(19)
    expect(screen.getByText(t('keyboard.interfaceZoomIn'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.interfaceZoomOut'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.interfaceZoomReset'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.condition.atStart'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.condition.atEnd'))).toBeInTheDocument()
  })

  it('renders syntax section with formatting entries', () => {
    render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

    // Verify the syntax section header
    expect(screen.getByText(t('shortcuts.syntaxSection'))).toBeInTheDocument()

    // Verify syntax descriptions
    expect(screen.getByText(t('keyboard.syntax.bold'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.syntax.italic'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.syntax.inlineCode'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.syntax.strikethrough'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.syntax.highlight'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.syntax.heading'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.syntax.blockquote'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.syntax.codeBlock'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.syntax.todoCheckbox'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.syntax.doneCheckbox'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.syntax.tagReference'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.syntax.pageLink'))).toBeInTheDocument()

    // Verify syntax entries are rendered in monospace code elements.
    // #214 Phase 3 added three rows (`:`, `::`, `<u>`): 14 → 17.
    const syntaxTable = screen.getByTestId('syntax-table')
    const codeElements = syntaxTable.querySelectorAll('code')
    expect(codeElements.length).toBe(17)

    const codeTexts = Array.from(codeElements).map((el) => el.textContent)
    expect(codeTexts).toContain('**text**')
    expect(codeTexts).toContain('*text*')
    expect(codeTexts).toContain('`text`')
    expect(codeTexts).toContain('[[page]]')
    expect(codeTexts).toContain('@tag')
  })

  // The syntax cheat-sheet must document the `((` block-reference
  // picker trigger alongside the other 3 user-typed picker triggers
  // (`@tag`, `[[page]]`, `/command`).
  it('renders the ((block)) block-reference syntax entry', () => {
    render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

    const syntaxTable = screen.getByTestId('syntax-table')
    const codeTexts = Array.from(syntaxTable.querySelectorAll('code')).map((el) => el.textContent)
    expect(codeTexts).toContain('((block))')

    expect(screen.getByText(t('keyboard.syntax.blockReference'))).toBeInTheDocument()
  })

  // The global `showShortcuts` keydown listener (default `?`) moved
  // to `useAppDialogs`: App.tsx mounts this sheet on its first opening,
  // so an unmounted sheet could never open itself. The
  // open-via-`?` coverage (input/textarea/contenteditable guards, stray
  // modifiers, Settings rebind) lives in `useAppDialogs.test.ts`.
  it('does not install its own `?` listener (#754 — useAppDialogs owns it)', () => {
    const onOpenChange = vi.fn()
    render(<KeyboardShortcuts open={false} onOpenChange={onOpenChange} />)

    fireEvent.keyDown(document, { key: '?' })

    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('has no a11y violations when open', async () => {
    const { container } = render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // SheetBody (a ScrollArea) keeps the body on the header's gutter, and its
  // viewport's `[&>div]:!block` is what the `table-fixed` invariant below relies on.
  it('shortcuts table container is a scrollable SheetBody', () => {
    render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

    const table = screen.getByTestId('shortcuts-table')
    expect(table.dataset['slot']).toBe('sheet-body')
    expect(table.querySelector('[data-slot="scroll-area-viewport"]')).toHaveClass('[&>div]:!block')
  })

  // #3520 review (blocking): `table-fixed` alone stops a column growing,
  // but `<td>` overflow is `visible` — it does NOT clip, so an unwrappable
  // cell (e.g. the deep-links `<code>` chips) renders past its column
  // boundary and overlaps the next column's text instead. The e2e
  // overflow guard (`e2e/mobile-overflow.spec.ts`) can't see this because
  // the overlap stays inside the sheet's own right edge — and that file
  // stays `test.skip(!!process.env.CI, …)` regardless, so nothing in CI
  // enforces the class pairing. Assert both invariants directly here so a
  // future edit that drops either class fails a real CI test, not just a
  // code comment. jsdom does not run layout, so we assert on classes
  // (which are what actually control the CSS rules), never on measured
  // pixel geometry.
  it('all four shortcut tables keep table-fixed, and their unwrappable code chips keep break-all', () => {
    render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

    const container = screen.getByTestId('shortcuts-table')
    const tableTestIds = [
      'essential-table',
      'shortcuts-list-table',
      'syntax-table',
      'deep-links-table',
    ]
    for (const testId of tableTestIds) {
      const table = container.querySelector(`table[data-testid="${testId}"]`)
      expect(table, `expected a <table data-testid="${testId}">`).toBeTruthy()
      expect(
        table?.className,
        `${testId} must keep table-fixed (#3501) — dropping it lets an unwrappable cell inflate the column`,
      ).toContain('table-fixed')
    }

    // Every deep-link / syntax `<code>` chip must keep `break-all` — the
    // fix that lets a table-fixed column actually shrink an unwrappable
    // cell instead of letting it overlap the next column.
    const codeChips = container.querySelectorAll('table code')
    expect(codeChips.length).toBeGreaterThan(0)
    for (const chip of Array.from(codeChips)) {
      expect(
        chip.className,
        `code chip "${chip.textContent}" must keep break-all so it can shrink to its table-fixed column width`,
      ).toContain('break-all')
    }
  })

  // Category headers stick to the top of the scroll viewport so the
  // user keeps category context mid-list. Pin the Tailwind classes that
  // implement the sticky behavior + opaque sheet-surface background + layering.
  it('category headers are sticky to keep context while scrolling', () => {
    render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

    const categoryLabel = screen.getByText(t('keyboard.category.navigation'))
    const cell = categoryLabel.closest('td') as HTMLElement
    expect(cell).toBeTruthy()
    expect(cell.className).toContain('sticky')
    expect(cell.className).toContain('top-0')
    expect(cell.className).toContain('z-10')
    expect(cell.className).toContain('bg-popover')
  })

  it('each chord is one kbd element', () => {
    render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

    const kbds = screen.getByTestId('shortcuts-table').querySelectorAll('kbd')
    expect(kbds.length).toBeGreaterThanOrEqual(15)

    const kbdTexts = Array.from(kbds).map((el) => el.textContent)
    expect(kbdTexts).toContain('Ctrl+Shift+↑')
    expect(kbdTexts).toContain('Ctrl+Z')
    expect(kbdTexts).toContain('Enter')
    // Previous block's second alternative is an arrow too, not the word "Left".
    expect(kbdTexts).toContain('←')
    expect(kbdTexts).not.toContain('Left')
  })

  it('conditions are rendered as normal text, not inside kbd elements', () => {
    render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

    const kbds = screen.getByTestId('shortcuts-table').querySelectorAll('kbd')
    const kbdTexts = Array.from(kbds).map((el) => el.textContent)

    for (const text of kbdTexts) {
      expect(text).not.toContain(t('keyboard.condition.atStart'))
      expect(text).not.toContain(t('keyboard.condition.atEnd'))
      expect(text).not.toContain(t('keyboard.condition.onEmptyBlock'))
      expect(text).not.toContain(t('keyboard.condition.inEditor'))
      expect(text).not.toContain(t('keyboard.condition.desktopOnly'))
    }

    expect(screen.getByText(t('keyboard.condition.atStart'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.condition.atEnd'))).toBeInTheDocument()
    // The same counts as "shows all shortcut entries" above.
    expect(screen.getAllByText(t('keyboard.condition.inEditor'))).toHaveLength(12)
    expect(screen.getAllByText(t('keyboard.condition.desktopOnly'))).toHaveLength(19)
  })

  it('shows customized shortcuts when localStorage has overrides', () => {
    localStorage.setItem('agaric-keyboard-shortcuts', JSON.stringify({ focusSearch: 'Ctrl + G' }))
    render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

    // Find the row containing the "Focus search" description
    const focusSearchLabel = screen.getByText(t('keyboard.focusSearch'))
    const row = focusSearchLabel.closest('tr') as HTMLElement
    expect(row).toBeTruthy()

    // Within that row, verify the custom keybinding keys are shown
    const kbdTexts = Array.from(row.querySelectorAll('kbd')).map((el) => el.textContent)
    expect(kbdTexts).toContain('Ctrl+G')

    // The original default key 'F' should NOT appear in that row
    expect(kbdTexts).not.toContain('F')
  })

  // + bundled: macOS users see ⌘ (Cmd) instead of Ctrl in the help UI.
  describe('macOS platform display', () => {
    it('renders "⌘" instead of "Ctrl" on macOS', () => {
      setPlatform('MacIntel')
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const kbdTexts = Array.from(
        screen.getByTestId('shortcuts-table').querySelectorAll('kbd'),
      ).map((el) => el.textContent)

      expect(kbdTexts).toContain('\u2318Z')
      // "Ctrl" should not appear anywhere in the rendered kbd labels.
      expect(kbdTexts.join(' ')).not.toContain('Ctrl')
    })

    it('still shows "Ctrl" on non-mac platforms', () => {
      setPlatform('Linux x86_64')
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const kbdTexts = Array.from(
        screen.getByTestId('shortcuts-table').querySelectorAll('kbd'),
      ).map((el) => el.textContent)

      expect(kbdTexts).toContain('Ctrl+Z')
      expect(kbdTexts.join(' ')).not.toContain('\u2318')
    })
  })

  // Strikethrough rebound to Ctrl+Shift+S (was Ctrl+Shift+X).
  // Lock the resolved binding in at the display path.
  it('renders strikethrough as Ctrl + Shift + S (#211)', () => {
    setPlatform('Linux x86_64')
    render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

    const strikethroughLabel = screen.getByText(t('keyboard.strikethrough'))
    const row = strikethroughLabel.closest('tr') as HTMLElement
    const kbdTexts = Array.from(row.querySelectorAll('kbd')).map((el) => el.textContent)
    expect(kbdTexts).toEqual(['Ctrl+Shift+S'])
  })

  // CloseOverlays shortcut dispatches a window CustomEvent;
  // KeyboardShortcuts listens and calls onOpenChange(false). Verified
  // here without the full App so we catch regressions even when the
  // component is rendered standalone (e.g. from a future settings tab).
  describe('closeOverlays event', () => {
    it('dispatching agaric:closeAllOverlays while open calls onOpenChange(false)', () => {
      const onOpenChange = vi.fn()
      render(<KeyboardShortcuts open onOpenChange={onOpenChange} />)

      window.dispatchEvent(new CustomEvent(CLOSE_ALL_OVERLAYS_EVENT))

      expect(onOpenChange).toHaveBeenCalledWith(false)
    })

    it('dispatching agaric:closeAllOverlays while closed still calls onOpenChange(false) idempotently', () => {
      const onOpenChange = vi.fn()
      render(<KeyboardShortcuts open={false} onOpenChange={onOpenChange} />)

      window.dispatchEvent(new CustomEvent(CLOSE_ALL_OVERLAYS_EVENT))

      // The listener is unconditional (setOpen(false) is idempotent).
      // What we care about is that the handler ran without throwing.
      expect(onOpenChange).toHaveBeenCalledWith(false)
    })

    it('unsubscribes on unmount', () => {
      const onOpenChange = vi.fn()
      const { unmount } = render(<KeyboardShortcuts open onOpenChange={onOpenChange} />)

      unmount()
      window.dispatchEvent(new CustomEvent(CLOSE_ALL_OVERLAYS_EVENT))

      expect(onOpenChange).not.toHaveBeenCalled()
    })
  })

  // The footer "Customize" button navigates away to Settings → Keyboard.
  // Make the label say "Customize in Settings" and add a ChevronRight glyph
  // after the text to telegraph the navigation.
  describe('customize footer button', () => {
    it('button label reads "Customize in Settings"', () => {
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const button = screen.getByTestId('keyboard-customize-button')
      expect(button).toHaveTextContent('Customize in Settings')
    })

    it('button renders a ChevronRight icon after the label', () => {
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const button = screen.getByTestId('keyboard-customize-button')
      // lucide-react renders SVGs with a `lucide-chevron-right` class.
      const chevron = button.querySelector('svg.lucide-chevron-right')
      expect(chevron).not.toBeNull()
    })

    it('opens Settings on the Keyboard tab via the pending-tab handoff slot', () => {
      useNavigationStore.getState().setPendingSettingsTab(null)
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      fireEvent.click(screen.getByTestId('keyboard-customize-button'))

      expect(useNavigationStore.getState().currentView).toBe('settings')
      // The store slot SettingsView subscribes to while mounted is what
      // actually flips the tab when Settings is already the current view; the
      // localStorage write alone (below) only lands on a fresh mount.
      expect(useNavigationStore.getState().pendingSettingsTab).toBe('keyboard')
      expect(localStorage.getItem('agaric-settings-active-tab')).toBe('keyboard')
    })
  })

  // Filter input narrows the visible shortcuts by description, key
  // text, or category so users don't have to eyeball-scan the full list.
  describe('shortcut filter', () => {
    it('renders the filter input above the table', () => {
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const filterInput = screen.getByTestId('shortcuts-filter')
      expect(filterInput).toBeInTheDocument()
      expect(filterInput).toHaveAttribute('placeholder', t('keyboard.filterPlaceholder'))
      expect(filterInput).toHaveAttribute('aria-label', t('keyboard.filterLabel'))
    })

    it('typing into the filter narrows the visible shortcuts', () => {
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      // Sanity: an unrelated shortcut is visible before filtering.
      expect(screen.getByText(t('keyboard.focusSearch'))).toBeInTheDocument()
      expect(screen.getAllByText(t('keyboard.indentBlock'))).toHaveLength(2)

      const filterInput = screen.getByTestId('shortcuts-filter')
      fireEvent.change(filterInput, { target: { value: 'indent' } })

      // The matching shortcut stays visible…
      expect(screen.getAllByText(t('keyboard.indentBlock'))).toHaveLength(2)
      // …and unrelated ones disappear.
      expect(screen.queryByText(t('keyboard.focusSearch'))).not.toBeInTheDocument()
    })

    it('shows the empty-state message when no shortcuts match', () => {
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const filterInput = screen.getByTestId('shortcuts-filter')
      fireEvent.change(filterInput, { target: { value: 'zzznomatchzzz' } })

      expect(screen.getByTestId('shortcuts-filter-empty')).toHaveTextContent(
        t('keyboard.filterEmpty'),
      )
      // The shortcuts table should no longer show any rows.
      expect(screen.queryByText(t('keyboard.focusSearch'))).not.toBeInTheDocument()
    })

    it('clearing the filter restores the full list', () => {
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const filterInput = screen.getByTestId('shortcuts-filter')
      fireEvent.change(filterInput, { target: { value: 'indent' } })
      expect(screen.queryByText(t('keyboard.focusSearch'))).not.toBeInTheDocument()

      fireEvent.change(filterInput, { target: { value: '' } })

      expect(screen.getByText(t('keyboard.focusSearch'))).toBeInTheDocument()
      expect(screen.getAllByText(t('keyboard.indentBlock'))).toHaveLength(2)
      expect(screen.queryByTestId('shortcuts-filter-empty')).not.toBeInTheDocument()
    })
  })

  // Discoverability: the quick-capture global hotkey is OS-wide but was
  // never announced inside the app. Surface it in the help panel under
  // its own "Quick Capture" category, sourced from the same storage helper
  // SettingsView reads (so customisation flows through).
  describe('quick-capture hotkey announcement', () => {
    it('renders a Quick Capture category with the platform default chord', () => {
      setPlatform('Linux x86_64')
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      expect(screen.getByText(t('keyboard.category.quickCapture'))).toBeInTheDocument()
      const actionLabel = screen.getByText(t('keyboard.quickCapture.openDialog'))
      const row = actionLabel.closest('tr') as HTMLElement
      expect(row).toBeTruthy()

      // Linux/Windows default: Ctrl+Alt+N → one keycap.
      const kbdTexts = Array.from(row.querySelectorAll('kbd')).map((el) => el.textContent)
      expect(kbdTexts).toEqual(['Ctrl+Alt+N'])
    })

    it('renders the macOS default chord with the ⌘ glyph on macOS', () => {
      setPlatform('MacIntel')
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const actionLabel = screen.getByText(t('keyboard.quickCapture.openDialog'))
      const row = actionLabel.closest('tr') as HTMLElement
      const kbdTexts = Array.from(row.querySelectorAll('kbd')).map((el) => el.textContent)
      // `loadQuickCaptureShortcut()` returns `Cmd+Alt+N` on mac and
      // `acceleratorToKeys` rewrites `Cmd` → `Ctrl`, which `Kbd` draws as ⌘.
      expect(kbdTexts).toEqual(['⌘⌥N'])
    })

    it('reflects the user-customised chord persisted in localStorage', () => {
      setPlatform('Linux x86_64')
      localStorage.setItem('agaric:quickCaptureShortcut', 'Ctrl+Shift+J')
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const actionLabel = screen.getByText(t('keyboard.quickCapture.openDialog'))
      const row = actionLabel.closest('tr') as HTMLElement
      const kbdTexts = Array.from(row.querySelectorAll('kbd')).map((el) => el.textContent)
      expect(kbdTexts).toEqual(['Ctrl+Shift+J'])
    })
  })

  // Discoverability: `agaric://…` deep links work but were undocumented.
  // List the three routes the Rust router (`parse_deep_link`) accepts.
  describe('deep links section', () => {
    it('renders the section header and description', () => {
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      expect(screen.getByTestId('deep-links-section-title')).toHaveTextContent(
        t('keyboard.section.deepLinks'),
      )
      expect(screen.getByText(t('keyboard.deepLinks.description'))).toBeInTheDocument()
    })

    it('lists exactly the documented deep-link routes', () => {
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const table = screen.getByTestId('deep-links-table')
      const codeTexts = Array.from(table.querySelectorAll('code')).map((el) => el.textContent)
      expect(codeTexts).toEqual([
        'agaric://block/<ULID>',
        'agaric://page/<ULID>',
        'agaric://settings/<tab>',
        'agaric://settings/safe-mode',
      ])

      expect(screen.getByText(t('keyboard.deepLinks.block'))).toBeInTheDocument()
      expect(screen.getByText(t('keyboard.deepLinks.page'))).toBeInTheDocument()
      expect(screen.getByText(t('keyboard.deepLinks.settings'))).toBeInTheDocument()
      expect(screen.getByText(t('keyboard.deepLinks.safeMode'))).toBeInTheDocument()
    })

    it('has no a11y violations with the new sections rendered', async () => {
      const { container } = render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // Customised shortcuts in the help panel are flagged with a
  // "Customized" badge so users can tell which rows reflect their own
  // bindings vs. defaults.
  describe('customized badge', () => {
    it('renders a "Customized" badge in the row of an overridden shortcut', () => {
      setCustomShortcut('focusSearch', 'Ctrl + G')
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const focusSearchLabel = screen.getByText(t('keyboard.focusSearch'))
      const row = focusSearchLabel.closest('tr') as HTMLElement
      expect(row).toBeTruthy()
      expect(row.textContent).toContain(t('keyboard.settings.customized'))
    })

    it('does not render a "Customized" badge for default (un-overridden) shortcuts', () => {
      // No overrides set in localStorage.
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const focusSearchLabel = screen.getByText(t('keyboard.focusSearch'))
      const row = focusSearchLabel.closest('tr') as HTMLElement
      expect(row).toBeTruthy()
      expect(row.textContent).not.toContain(t('keyboard.settings.customized'))
    })
  })

  it('starts the essentials with what a beginner needs: Enter, Tab, a task, find anything', () => {
    render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

    expect(screen.getByTestId('shortcuts-filter')).toHaveFocus()
    const rows = Array.from(screen.getByTestId('essential-table').querySelectorAll('tbody tr'))
    expect(
      rows
        .slice(0, 4)
        .map((row) => [row.querySelector('kbd')?.textContent, row.lastElementChild?.textContent]),
    ).toEqual([
      ['Enter', 'Start a new line'],
      ['Tab', 'Move a line in'],
      ['Ctrl+Enter', 'Make a line a task'],
      ['Ctrl+K', 'Find anything'],
    ])
  })

  it('is the writing guide, with the syntax alone, on a touch device with no keyboard', async () => {
    vi.mocked(useKeyboardHints).mockReturnValue(false)
    const { baseElement } = render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

    const guide = screen.getByRole('dialog', { name: 'Writing guide' })
    expect(guide).toContainElement(document.activeElement as HTMLElement)
    expect(screen.getAllByRole('table')).toEqual([screen.getByTestId('syntax-table')])
    expect(baseElement.querySelector('kbd')).toBeNull()
    expect(screen.queryByTestId('shortcuts-filter')).not.toBeInTheDocument()
    expect(screen.queryByTestId('keyboard-customize-button')).not.toBeInTheDocument()
    expect(await axe(baseElement)).toHaveNoViolations()
  })

  it('a filter hides the essentials, so the first row is a match', async () => {
    const user = userEvent.setup()
    render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)
    const headers = [t('keyboard.shortcutHeader'), t('keyboard.actionHeader')]

    await user.type(screen.getByTestId('shortcuts-filter'), 'zoom')
    expect(screen.queryByTestId('essential-table')).not.toBeInTheDocument()
    const list = screen.getByTestId('shortcuts-list-table')
    expect(
      within(list)
        .getAllByRole('columnheader')
        .map((th) => th.textContent),
    ).toEqual(headers)
    for (const row of list.querySelectorAll('tbody tr:has(kbd)')) {
      expect(row).toHaveTextContent(/zoom/i)
    }

    await user.clear(screen.getByTestId('shortcuts-filter'))
    expect(screen.getByTestId('essential-table')).toBeInTheDocument()
    expect(within(list).queryByRole('columnheader')).not.toBeInTheDocument()
  })

  // The prominent "Essential" cheat sheet must source its chord entries
  // (undo, search) from the keybinding registry so it reflects user rebinds —
  // it previously hardcoded the literal chords while the catalog list below it
  // already honoured rebinds.
  describe('essential section reflects rebinds (#1711)', () => {
    it('renders the default chord for the undo essential entry', () => {
      setPlatform('Linux x86_64')
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const row = screen.getByText(t('keyboard.essential.undo')).closest('tr') as HTMLElement
      expect(row).toBeTruthy()
      const kbdTexts = Array.from(row.querySelectorAll('kbd')).map((el) => el.textContent)
      expect(kbdTexts).toEqual(['Ctrl+Z'])
    })

    it('reflects a rebound undo chord in the essential entry', () => {
      setPlatform('Linux x86_64')
      // Rebind the catalog `undoLastPageOp` shortcut.
      setCustomShortcut('undoLastPageOp', 'Ctrl + Shift + U')
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const row = screen.getByText(t('keyboard.essential.undo')).closest('tr') as HTMLElement
      expect(row).toBeTruthy()
      const kbdTexts = Array.from(row.querySelectorAll('kbd')).map((el) => el.textContent)
      // The Essential chip now mirrors the rebind, not the hardcoded default.
      expect(kbdTexts).toEqual(['Ctrl+Shift+U'])
    })

    it('reflects a rebound search chord in the essential entry', () => {
      setPlatform('Linux x86_64')
      // The "search" essential entry is backed by the `focusSearch` catalog id.
      setCustomShortcut('focusSearch', 'Ctrl + G')
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const row = screen.getByText(t('keyboard.essential.search')).closest('tr') as HTMLElement
      expect(row).toBeTruthy()
      const kbdTexts = Array.from(row.querySelectorAll('kbd')).map((el) => el.textContent)
      expect(kbdTexts).toEqual(['Ctrl+G'])
    })

    it('substitutes the platform mod glyph (⌘) for an essential chord on macOS', () => {
      setPlatform('MacIntel')
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const row = screen.getByText(t('keyboard.essential.undo')).closest('tr') as HTMLElement
      const kbdTexts = Array.from(row.querySelectorAll('kbd')).map((el) => el.textContent)
      expect(kbdTexts).toEqual(['⌘Z'])
    })
  })

  // The sheet's own labels must say what the key does.
  describe('labels (#6548)', () => {
    it('describes Enter as adding a block below, which is what it does', () => {
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const row = screen.getByText(t('keyboard.saveBlockAndClose')).closest('tr') as HTMLElement
      expect(Array.from(row.querySelectorAll('kbd')).map((el) => el.textContent)).toEqual(['Enter'])
      expect(t('keyboard.saveBlockAndClose')).toBe('Save block and add a new block below')
    })

    it('binds the Essential "Search your notes" row to the search-everywhere chord', () => {
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      const row = screen.getByText('Search your notes').closest('tr') as HTMLElement
      expect(Array.from(row.querySelectorAll('kbd')).map((el) => el.textContent)).toEqual([
        'Ctrl+Shift+F',
      ])
    })

    it('prints the Shortcut / Action header row once', () => {
      render(<KeyboardShortcuts open onOpenChange={vi.fn()} />)

      expect(
        screen.getAllByRole('columnheader', { name: t('keyboard.shortcutHeader') }),
      ).toHaveLength(1)
      expect(
        screen.getAllByRole('columnheader', { name: t('keyboard.actionHeader') }),
      ).toHaveLength(1)
    })
  })
})
