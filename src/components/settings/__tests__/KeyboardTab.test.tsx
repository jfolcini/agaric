/**
 * Tests for KeyboardTab component.
 *
 * Validates:
 *  - Renders all categories
 *  - Shows shortcut descriptions
 *  - Edit button opens input
 *  - Save persists changes
 *  - Cancel discards changes
 *  - Reset single shortcut
 *  - Reset all with confirmation dialog
 *  - Conflict warning displayed
 *  - An empty binding is no key
 *  - A shortcut is set by pressing it
 *  - The system-wide quick-capture row leads the tab and persists its chord
 *  - axe a11y audit
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { stubInvoke } from '@/__tests__/helpers/invoke'
import { KeyboardTab } from '@/components/settings/KeyboardTab'
import { t } from '@/lib/i18n'
import { setLocale } from '@/lib/i18n/set-locale'
import type { ShortcutBinding } from '@/lib/keyboard-config'
import { loadQuickCaptureShortcut } from '@/lib/quick-capture-shortcut'

const mockGetCurrentShortcuts = vi.fn()
const mockSetCustomShortcut = vi.fn()
const mockResetShortcut = vi.fn()
const mockResetAllShortcuts = vi.fn()
const mockFindConflicts = vi.fn()

vi.mock('@/lib/keyboard-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/keyboard-config')>()),
  getCurrentShortcuts: (...args: unknown[]) => mockGetCurrentShortcuts(...args),
  setCustomShortcut: (...args: unknown[]) => mockSetCustomShortcut(...args),
  resetShortcut: (...args: unknown[]) => mockResetShortcut(...args),
  resetAllShortcuts: (...args: unknown[]) => mockResetAllShortcuts(...args),
  findConflicts: (...args: unknown[]) => mockFindConflicts(...args),
}))

// The quick-capture row probes a new chord through the global-shortcut plugin.
const mockShortcutRegister = vi.fn()
const mockShortcutUnregister = vi.fn()
vi.mock('@tauri-apps/plugin-global-shortcut', () => ({
  register: mockShortcutRegister,
  unregister: mockShortcutUnregister,
}))

const MOCK_SHORTCUTS: (ShortcutBinding & { isCustom: boolean })[] = [
  {
    id: 'prevBlock',
    keys: 'Arrow Up / Left',
    category: 'keyboard.category.navigation',
    description: 'keyboard.moveToPreviousBlock',
    condition: 'keyboard.condition.atStart',
    isCustom: false,
  },
  {
    id: 'nextBlock',
    keys: 'Arrow Down / Right',
    category: 'keyboard.category.navigation',
    description: 'keyboard.moveToNextBlock',
    condition: 'keyboard.condition.atEnd',
    isCustom: false,
  },
  {
    id: 'saveBlock',
    keys: 'Enter',
    category: 'keyboard.category.editing',
    description: 'keyboard.saveBlockAndClose',
    isCustom: false,
  },
  {
    id: 'indentBlock',
    keys: 'Ctrl + Shift + Arrow Right',
    category: 'keyboard.category.editing',
    description: 'keyboard.indentBlock',
    isCustom: true,
  },
  {
    // Documentation-only entry: hardcoded at the consumption site,
    // so the tab must NOT offer an edit affordance for it.
    id: 'tagPicker',
    keys: '@',
    category: 'keyboard.category.pickers',
    description: 'keyboard.tagPicker',
    condition: 'keyboard.condition.inEditor',
    rebindable: false,
    isCustom: false,
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  mockGetCurrentShortcuts.mockReturnValue(MOCK_SHORTCUTS)
  mockFindConflicts.mockReturnValue([])
  mockShortcutRegister.mockResolvedValue(undefined)
  mockShortcutUnregister.mockResolvedValue(undefined)
  stubInvoke(vi.mocked(invoke), { get_on_wayland: () => false })
  localStorage.removeItem('agaric:quickCaptureShortcut')
})

describe('KeyboardTab', () => {
  it('renders all categories', () => {
    render(<KeyboardTab />)

    expect(screen.getByText(t('keyboard.category.navigation'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.category.editing'))).toBeInTheDocument()
  })

  it('shows shortcut descriptions', () => {
    render(<KeyboardTab />)

    expect(screen.getByText(t('keyboard.moveToPreviousBlock'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.moveToNextBlock'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.saveBlockAndClose'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.indentBlock'))).toBeInTheDocument()
  })

  it('shows kbd elements for shortcut keys', () => {
    render(<KeyboardTab />)

    // Check for kbd elements
    const kbdElements = screen.getAllByText((_, element) => element?.tagName === 'KBD')
    expect(kbdElements.length).toBeGreaterThan(0)
  })

  it('gives the focus back to the row once a shortcut is saved, left or reset', async () => {
    const custom = { ...MOCK_SHORTCUTS[3], isCustom: true } as (typeof MOCK_SHORTCUTS)[number]
    mockGetCurrentShortcuts.mockReturnValue([...MOCK_SHORTCUTS.slice(0, 3), custom])
    const user = userEvent.setup()
    render(<KeyboardTab />)
    const action = t(custom.description)
    const edit = () =>
      screen.getByRole('button', { name: t('keyboard.settings.editShortcutFor', { action }) })
    for (const key of ['{Enter}', '{Escape}']) {
      edit().focus()
      await user.keyboard('{Enter}')
      expect(screen.getByPlaceholderText(t('keyboard.settings.typeNewBinding'))).toHaveFocus()
      await user.keyboard(key)
      expect(edit()).toHaveFocus()
    }
    screen
      .getByRole('button', { name: t('keyboard.settings.resetShortcutFor', { action }) })
      .focus()
    await user.keyboard('{Enter}')
    expect(edit()).toHaveFocus()
  })

  it('edit button opens input', async () => {
    const user = userEvent.setup()
    render(<KeyboardTab />)

    const editButtons = screen.getAllByRole('button', { name: /Edit shortcut for/i })
    expect(editButtons.length).toBeGreaterThan(0)

    await user.click(editButtons[0] as HTMLElement)

    // Input field should be visible
    const input = screen.getByPlaceholderText('Press the new keys')
    expect(input).toBeInTheDocument()
  })

  it('save persists changes', async () => {
    const user = userEvent.setup()
    render(<KeyboardTab />)

    const editButtons = screen.getAllByRole('button', { name: /Edit shortcut for/i })
    await user.click(editButtons[0] as HTMLElement)

    const input = screen.getByPlaceholderText('Press the new keys')
    await user.clear(input)
    await user.type(input, 'Ctrl + P')

    const saveButton = screen.getByRole('button', { name: t('keyboard.settings.saveButton') })
    await user.click(saveButton)

    expect(mockSetCustomShortcut).toHaveBeenCalledWith('prevBlock', 'Ctrl + P')
  })

  it('cancel discards changes', async () => {
    const user = userEvent.setup()
    render(<KeyboardTab />)

    const editButtons = screen.getAllByRole('button', { name: /Edit shortcut for/i })
    await user.click(editButtons[0] as HTMLElement)

    const input = screen.getByPlaceholderText('Press the new keys')
    await user.clear(input)
    await user.type(input, 'Ctrl + P')

    const cancelButton = screen.getByRole('button', { name: t('keyboard.settings.cancelButton') })
    await user.click(cancelButton)

    // Should not have called setCustomShortcut
    expect(mockSetCustomShortcut).not.toHaveBeenCalled()

    // Input should be gone
    expect(screen.queryByPlaceholderText('Press the new keys')).not.toBeInTheDocument()
  })

  it('says so where an action has no key, and offers to set one', () => {
    mockGetCurrentShortcuts.mockReturnValue(
      MOCK_SHORTCUTS.map((s) =>
        s.id === 'indentBlock' ? Object.assign({}, s, { keys: '', isCustom: false }) : s,
      ),
    )
    render(<KeyboardTab />)

    expect(screen.getByText(t('keyboard.settings.noKey'))).toBeInTheDocument()
    expect(
      screen.getByRole('button', {
        name: t('keyboard.settings.editShortcutFor', { action: t('keyboard.indentBlock') }),
      }),
    ).toBeInTheDocument()
  })

  it('reset single shortcut calls resetShortcut and updates UI', async () => {
    const user = userEvent.setup()

    // After resetShortcut is called, getCurrentShortcuts should return the default (non-custom) binding
    const shortcutsAfterReset = MOCK_SHORTCUTS.map((s) =>
      s.id === 'indentBlock' ? Object.assign({}, s, { keys: 'Tab', isCustom: false }) : s,
    )
    mockResetShortcut.mockImplementation(() => {
      mockGetCurrentShortcuts.mockReturnValue(shortcutsAfterReset)
    })

    render(<KeyboardTab />)

    // Before reset: "Customized" badge should be visible
    expect(screen.getByText('Customized')).toBeInTheDocument()
    // Before reset: "Reset to default" link should be visible
    expect(screen.getByText('Reset to default')).toBeInTheDocument()

    // Click reset
    await user.click(screen.getByText('Reset to default'))

    expect(mockResetShortcut).toHaveBeenCalledWith('indentBlock')

    // After reset: "Customized" badge should disappear
    await waitFor(() => {
      expect(screen.queryByText('Customized')).not.toBeInTheDocument()
    })

    // After reset: "Reset to default" link should also disappear
    expect(screen.queryByText('Reset to default')).not.toBeInTheDocument()

    // After reset: shortcut key display should revert to the default value
    expect(screen.getByText('Tab')).toBeInTheDocument()
  })

  it('reset all with confirmation dialog', async () => {
    const user = userEvent.setup()
    render(<KeyboardTab />)

    const resetAllButton = screen.getByRole('button', { name: 'Reset all to defaults' })
    await user.click(resetAllButton)

    // One of the shortcuts is changed.
    expect(await screen.findByText('Your change is lost.')).toBeInTheDocument()
    const confirm = screen.getByRole('button', { name: 'Reset all' })
    expect(confirm).not.toHaveClass('bg-destructive')
    await user.click(confirm)

    expect(mockResetAllShortcuts).toHaveBeenCalled()
  })

  it('offers no reset of all shortcuts while none is changed', () => {
    mockGetCurrentShortcuts.mockReturnValue(MOCK_SHORTCUTS.filter((shortcut) => !shortcut.isCustom))
    render(<KeyboardTab />)

    expect(screen.getByRole('button', { name: 'Reset all to defaults' })).toBeDisabled()
  })

  it('conflict warning displayed', () => {
    mockFindConflicts.mockReturnValue([
      {
        ids: ['prevBlock', 'nextBlock'],
        keys: 'Arrow Up / Left',
        category: 'keyboard.category.navigation',
      },
    ])

    render(<KeyboardTab />)

    // Should show conflict warning with the description of the conflicting shortcut
    expect(screen.getAllByText(/Conflicts with:/i).length).toBeGreaterThan(0)
  })

  it('says that a key is taken before it is saved', async () => {
    const { findConflicts } =
      await vi.importActual<typeof import('@/lib/keyboard-config')>('@/lib/keyboard-config')
    mockFindConflicts.mockImplementation(findConflicts)
    const user = userEvent.setup()
    render(<KeyboardTab />)
    await user.click(
      screen.getByRole('button', {
        name: t('keyboard.settings.editShortcutFor', { action: t('keyboard.saveBlockAndClose') }),
      }),
    )
    const input = screen.getByPlaceholderText(t('keyboard.settings.typeNewBinding'))
    const warning = t('keyboard.settings.conflictWarning', { shortcuts: t('keyboard.indentBlock') })

    await user.clear(input)
    await user.type(input, 'ctrl+shift+Arrow Right')

    expect(input).toHaveAccessibleDescription(warning)
    expect(mockSetCustomShortcut).not.toHaveBeenCalled()
    await user.type(input, '{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}Left')
    expect(screen.queryByText(warning)).not.toBeInTheDocument()
  })

  it('the search field keeps the shortcuts it matches, by action, key or category', async () => {
    const user = userEvent.setup()
    render(<KeyboardTab />)
    const search = screen.getByRole('textbox', { name: t('keyboard.filterLabel') })
    const shown = () =>
      MOCK_SHORTCUTS.filter((s) => screen.queryByText(t(s.description)) !== null).map((s) => s.id)

    await user.type(search, ` ${t('keyboard.indentBlock').toUpperCase()} `)
    expect(shown()).toEqual(['indentBlock'])
    expect(screen.queryByText(t('keyboard.filterEmpty'))).toBeNull()

    await user.clear(search)
    await user.type(search, ' arrow up ')
    expect(shown()).toEqual(['prevBlock'])

    // As the keys are drawn, without the blanks they are stored with.
    await user.clear(search)
    await user.type(search, 'ctrl+shift')
    expect(shown()).toEqual(['indentBlock'])

    for (const spelling of ['ctrl +', 'ctrl shift', 'cmd shift', '⌘⇧', '⌘']) {
      await user.clear(search)
      await user.type(search, spelling)
      expect(shown(), spelling).toEqual(['indentBlock'])
    }

    // The badge of a changed one.
    await user.clear(search)
    await user.type(search, 'customized')
    expect(shown()).toEqual(['indentBlock'])

    await user.clear(search)
    await user.type(search, t('keyboard.category.editing'))
    expect(shown()).toEqual(['saveBlock', 'indentBlock'])

    await user.clear(search)
    await user.type(search, 'no such thing')
    expect(shown()).toEqual([])
    expect(screen.getByText(t('keyboard.filterEmpty'))).toBeInTheDocument()
  })

  it('a search keeps the shortcut being edited, with what is typed', async () => {
    const user = userEvent.setup()
    render(<KeyboardTab />)
    await user.click(
      screen.getByRole('button', {
        name: t('keyboard.settings.editShortcutFor', { action: t('keyboard.saveBlockAndClose') }),
      }),
    )
    await user.type(screen.getByPlaceholderText(t('keyboard.settings.typeNewBinding')), 'x')
    const typed = screen.getByPlaceholderText<HTMLInputElement>(
      t('keyboard.settings.typeNewBinding'),
    ).value

    await user.type(screen.getByRole('textbox', { name: t('keyboard.filterLabel') }), 'arrow up')

    expect(screen.getByPlaceholderText(t('keyboard.settings.typeNewBinding'))).toHaveValue(typed)
    expect(screen.queryByText(t('keyboard.indentBlock'))).not.toBeInTheDocument()
  })

  it('an emptied binding is saved as no key', async () => {
    const user = userEvent.setup()
    render(<KeyboardTab />)

    const editButtons = screen.getAllByRole('button', { name: /Edit shortcut for/i })
    await user.click(editButtons[0] as HTMLElement)
    const input = screen.getByPlaceholderText('Press the new keys')
    await user.clear(input)

    expect(input).not.toHaveAttribute('aria-invalid')
    expect(input).not.toHaveAttribute('aria-describedby')
    await user.click(screen.getByRole('button', { name: t('keyboard.settings.saveButton') }))
    expect(mockSetCustomShortcut).toHaveBeenCalledExactlyOnceWith('prevBlock', '')
  })

  it('takes a shortcut by pressing it, and the app does not act on the press', async () => {
    const user = userEvent.setup()
    const reached = vi.fn()
    window.addEventListener('keydown', reached)
    onTestFinished(() => window.removeEventListener('keydown', reached))
    render(<KeyboardTab />)
    const editButtons = screen.getAllByRole('button', { name: /Edit shortcut for/i })
    await user.click(editButtons[0] as HTMLElement)
    const input = screen.getByPlaceholderText('Press the new keys')

    expect(
      fireEvent.keyDown(input, { key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true }),
    ).toBe(false)
    expect(input).toHaveValue('Ctrl + Shift + K')
    expect(reached).not.toHaveBeenCalled()

    // Another press replaces it; copying does not.
    fireEvent.keyDown(input, { key: 'F7', code: 'F7' })
    expect(fireEvent.keyDown(input, { key: 'c', code: 'KeyC', ctrlKey: true })).toBe(true)
    expect(input).toHaveValue('F7')

    await user.keyboard('{Enter}')
    expect(mockSetCustomShortcut).toHaveBeenCalledExactlyOnceWith('prevBlock', 'F7')
  })

  it('an action without a key opens with no error, and still says what is wrong with one typed', async () => {
    const user = userEvent.setup()
    mockGetCurrentShortcuts.mockReturnValue(
      MOCK_SHORTCUTS.map((s) => (s.id === 'indentBlock' ? Object.assign({}, s, { keys: '' }) : s)),
    )
    render(<KeyboardTab />)
    await user.click(
      screen.getByRole('button', {
        name: t('keyboard.settings.editShortcutFor', { action: t('keyboard.indentBlock') }),
      }),
    )
    const input = screen.getByPlaceholderText(t('keyboard.settings.typeNewBinding'))
    expect(input).toHaveValue('')
    expect(input).not.toHaveAttribute('aria-invalid')

    await user.type(input, 'Ctrl')
    expect(input).toHaveAttribute('aria-invalid', 'true')
  })

  it('modifier-only binding (e.g. "Ctrl + Shift") disables Save and shows inline error', async () => {
    const user = userEvent.setup()
    render(<KeyboardTab />)

    const editButtons = screen.getAllByRole('button', { name: /Edit shortcut for/i })
    await user.click(editButtons[0] as HTMLElement)

    const input = screen.getByPlaceholderText('Press the new keys')
    await user.clear(input)
    await user.type(input, 'Ctrl + Shift')

    // Save should be disabled when only modifiers are typed.
    const saveButton = screen.getByRole('button', { name: t('keyboard.settings.saveButton') })
    expect(saveButton).toBeDisabled()

    // Inline error must be visible and wired via aria-describedby + aria-invalid.
    const error = screen.getByText('Binding must include at least one non-modifier key')
    expect(error).toBeInTheDocument()
    expect(error).toHaveAttribute('role', 'alert')
    const errorId = error.getAttribute('id')
    expect(errorId).toMatch(/^kbd-validation-error-/)
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-describedby')).toBe(errorId)

    // setCustomShortcut must NOT be called for modifier-only input.
    expect(mockSetCustomShortcut).not.toHaveBeenCalled()
  })

  it('valid binding ("Ctrl + E") clears the validation error and enables Save', async () => {
    const user = userEvent.setup()
    render(<KeyboardTab />)

    const editButtons = screen.getAllByRole('button', { name: /Edit shortcut for/i })
    await user.click(editButtons[0] as HTMLElement)

    const input = screen.getByPlaceholderText('Press the new keys')
    await user.clear(input)
    await user.type(input, 'Ctrl + E')

    // No validation error visible.
    expect(
      screen.queryByText('Binding must include at least one non-modifier key'),
    ).not.toBeInTheDocument()

    // Save enabled and aria attributes cleared.
    const saveButton = screen.getByRole('button', { name: t('keyboard.settings.saveButton') })
    expect(saveButton).not.toBeDisabled()
    expect(input.getAttribute('aria-invalid')).toBeNull()
    expect(input.getAttribute('aria-describedby')).toBeNull()
  })

  // `parseChord` accepts any leftover token as the key, so
  // `Ctrl + Shift + Esc` used to save an override the matcher can never fire
  // on (it compares `esc` literally against `KeyboardEvent.key === 'Escape'`),
  // silently costing the action its working shortcut.
  it('#3308: unknown key name ("Ctrl + Shift + Esc") disables Save and shows a distinct error', async () => {
    const user = userEvent.setup()
    render(<KeyboardTab />)

    const editButtons = screen.getAllByRole('button', { name: /Edit shortcut for/i })
    await user.click(editButtons[0] as HTMLElement)

    const input = screen.getByPlaceholderText('Press the new keys')
    await user.clear(input)
    await user.type(input, 'Ctrl + Shift + Esc')

    const saveButton = screen.getByRole('button', { name: t('keyboard.settings.saveButton') })
    expect(saveButton).toBeDisabled()

    // The message is the unknown-key one, NOT the modifier-only one.
    const error = screen.getByRole('alert')
    expect(error).toHaveTextContent(t('keyboard.settings.validationUnknownKey'))
    expect(
      screen.queryByText('Binding must include at least one non-modifier key'),
    ).not.toBeInTheDocument()

    // Wired to the input for assistive tech, same as the modifier-only error.
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-describedby')).toBe(error.getAttribute('id'))

    expect(mockSetCustomShortcut).not.toHaveBeenCalled()
  })

  it('#3308: Enter does not save a binding with an unknown key name', async () => {
    const user = userEvent.setup()
    render(<KeyboardTab />)

    const editButtons = screen.getAllByRole('button', { name: /Edit shortcut for/i })
    await user.click(editButtons[0] as HTMLElement)

    const input = screen.getByPlaceholderText('Press the new keys')
    await user.clear(input)
    await user.type(input, 'Cmd + Return{Enter}')

    expect(mockSetCustomShortcut).not.toHaveBeenCalled()
    expect(input).toBeInTheDocument()
    expect(input).toHaveValue('Cmd + Return')
    expect(screen.getByRole('alert')).toHaveTextContent(t('keyboard.settings.validationUnknownKey'))
  })

  it(': conflict warning renders inside the keys column, not as a row sibling', () => {
    mockFindConflicts.mockReturnValue([
      {
        ids: ['prevBlock', 'nextBlock'],
        keys: 'Arrow Up / Left',
        category: 'keyboard.category.navigation',
      },
    ])

    render(<KeyboardTab />)

    const warning = screen.getAllByText(/Conflicts with:/i)[0] as HTMLElement
    expect(warning).toBeInTheDocument()

    // Walk up to the nearest keys-column container (data-testid="kbd-keys-column").
    let ancestor: HTMLElement | null = warning.parentElement
    while (ancestor && ancestor.getAttribute('data-testid') !== 'kbd-keys-column') {
      ancestor = ancestor.parentElement
    }
    expect(ancestor).not.toBeNull()
  })

  // A row reads like a setting: what the shortcut does, then its keys, then the
  // actions. The keys column stays a direct child of the row (e2e locates rows by it).
  it('orders each row as action name, keys, then actions', () => {
    render(<KeyboardTab />)

    const name = screen.getByText(t('keyboard.indentBlock'))
    const row = name.parentElement as HTMLElement
    const reset = screen.getByRole('button', {
      name: t('keyboard.settings.resetShortcutFor', { action: t('keyboard.indentBlock') }),
    })

    expect(row.children[0]).toBe(name)
    expect(row.children[1]).toHaveAttribute('data-testid', 'kbd-keys-column')
    expect(row.children[1]).toHaveTextContent('Ctrl+Shift+→')
    expect(row.children[2]).toContainElement(reset)
  })

  it('is edited, searched and saved in the key names of the app’s language', async () => {
    onTestFinished(() => act(() => setLocale('en')))
    await setLocale('de')
    const user = userEvent.setup()
    render(<KeyboardTab />)
    const search = screen.getByRole('textbox', { name: t('keyboard.filterLabel') })
    await user.type(search, 'strg+umschalt')
    await user.click(
      screen.getByRole('button', {
        name: t('keyboard.settings.editShortcutFor', { action: t('keyboard.indentBlock') }),
      }),
    )
    const input = screen.getByPlaceholderText(t('keyboard.settings.typeNewBinding'))
    expect(input).toHaveValue('Strg + Umschalt + Pfeil rechts')

    await user.clear(input)
    await user.type(input, 'strg + Bild auf / Ctrl + Entf{Enter}')
    expect(mockSetCustomShortcut).toHaveBeenCalledWith(
      'indentBlock',
      'Ctrl + Page Up / Ctrl + Delete',
    )
  })

  it('takes the quick-capture chord in the key names of the app’s language', async () => {
    onTestFinished(() => act(() => setLocale('en')))
    await setLocale('de')
    const user = userEvent.setup()
    localStorage.setItem('agaric:quickCaptureShortcut', 'Ctrl+Shift+N')
    render(<KeyboardTab />)
    await user.click(screen.getByTestId('quick-capture-shortcut-edit'))
    const input = screen.getByTestId('quick-capture-shortcut-input')
    expect(input).toHaveValue('Strg+Umschalt+N')
    await user.clear(input)
    await user.type(input, 'Strg+Bild auf')
    await user.click(screen.getByTestId('quick-capture-shortcut-save'))
    await waitFor(() => expect(loadQuickCaptureShortcut()).toBe('Ctrl+PageUp'))
    expect(await screen.findByText('Strg+Bild auf')).toBeInTheDocument()
  })

  it('shows format hint below the input while editing', async () => {
    const user = userEvent.setup()
    render(<KeyboardTab />)

    // Hint is supplementary context — only shown while editing.
    expect(
      screen.queryByText(
        'Press the keys, or type them as in Ctrl + Shift + E. Leave empty for no key.',
      ),
    ).not.toBeInTheDocument()

    const editButtons = screen.getAllByRole('button', { name: /Edit shortcut for/i })
    await user.click(editButtons[0] as HTMLElement)

    // Placeholder remains intact (the hint does not replace it).
    expect(screen.getByPlaceholderText('Press the new keys')).toBeInTheDocument()

    // Hint is rendered with muted styling so it does not compete with the input.
    const hint = screen.getByText(
      'Press the keys, or type them as in Ctrl + Shift + E. Leave empty for no key.',
    )
    expect(hint).toBeInTheDocument()
    expect(hint).toHaveClass('text-muted-foreground')
  })

  it('#724: rebindable entries get an edit button, documentation-only entries do not', () => {
    render(<KeyboardTab />)

    // Rebindable entries (no `rebindable: false`) keep the pencil.
    expect(
      screen.getByRole('button', {
        name: t('keyboard.settings.editShortcutFor', {
          action: t('keyboard.moveToPreviousBlock'),
        }),
      }),
    ).toBeInTheDocument()

    // The documentation-only entry is still LISTED (discoverability)…
    expect(screen.getByText(t('keyboard.tagPicker'))).toBeInTheDocument()
    // …but offers no edit affordance: a saved override would never be honoured.
    expect(
      screen.queryByRole('button', {
        name: t('keyboard.settings.editShortcutFor', { action: t('keyboard.tagPicker') }),
      }),
    ).not.toBeInTheDocument()
  })

  it('shows "Customized" badge for custom shortcuts', () => {
    render(<KeyboardTab />)

    const badge = screen.getByText('Customized')
    expect(badge).toBeInTheDocument()
    // Must be rendered as the Badge UI primitive, not plain text.
    expect(badge).toHaveAttribute('data-slot', 'badge')
    expect(badge).toHaveAttribute('data-variant', 'secondary')
  })

  it('save via Enter key', async () => {
    const user = userEvent.setup()
    render(<KeyboardTab />)

    const editButtons = screen.getAllByRole('button', { name: /Edit shortcut for/i })
    await user.click(editButtons[0] as HTMLElement)

    const input = screen.getByPlaceholderText('Press the new keys')
    await user.clear(input)
    await user.type(input, 'Ctrl + P{Enter}')

    expect(mockSetCustomShortcut).toHaveBeenCalledWith('prevBlock', 'Ctrl + P')
    expect(screen.queryByPlaceholderText('Press the new keys')).not.toBeInTheDocument()
  })

  it('Enter rejects a modifier-only binding without leaving the edit error state', async () => {
    const user = userEvent.setup()
    render(<KeyboardTab />)

    const editButtons = screen.getAllByRole('button', { name: /Edit shortcut for/i })
    await user.click(editButtons[0] as HTMLElement)

    const input = screen.getByPlaceholderText('Press the new keys')
    await user.clear(input)
    await user.type(input, 'Ctrl + Shift{Enter}')

    expect(mockSetCustomShortcut).not.toHaveBeenCalled()
    expect(input).toBeInTheDocument()
    expect(input).toHaveValue('Ctrl + Shift')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent(
      t('keyboard.settings.validationModifierOnly'),
    )
  })

  it('Enter rejects a binding with a valid and modifier-only alternative', async () => {
    const user = userEvent.setup()
    render(<KeyboardTab />)

    const editButtons = screen.getAllByRole('button', { name: /Edit shortcut for/i })
    await user.click(editButtons[0] as HTMLElement)

    const input = screen.getByPlaceholderText('Press the new keys')
    await user.clear(input)
    await user.type(input, 'Ctrl + E / Shift{Enter}')

    expect(mockSetCustomShortcut).not.toHaveBeenCalled()
    expect(input).toBeInTheDocument()
    expect(input).toHaveValue('Ctrl + E / Shift')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent(
      t('keyboard.settings.validationModifierOnly'),
    )
  })

  it('has no a11y violations', async () => {
    const { container } = render(<KeyboardTab />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // The ~97 rows scroll with the page; a nested scroll box cut through rows on
  // desktop and left 3-5 rows visible on a phone.
  it('lists every shortcut without a nested scroll container', () => {
    const { container } = render(<KeyboardTab />)
    expect(container.querySelector('[data-slot="scroll-area"]')).toBeNull()
    expect(screen.getByText(t('keyboard.moveToPreviousBlock'))).toBeInTheDocument()
    expect(screen.getByText(t('keyboard.tagPicker'))).toBeInTheDocument()
  })

  it('renders the Ctrl token as ⌘ on macOS', async () => {
    vi.resetModules()
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    ;(navigator as any).userAgentData = undefined

    try {
      const { __resetPlatformCacheForTests } = await import('@/lib/platform')
      __resetPlatformCacheForTests()
      const { KeyboardTab: MacTab } = await import('@/components/settings/KeyboardTab')

      render(<MacTab />)

      // The indentBlock row has keys "Ctrl + Shift + Arrow Right" — on macOS
      // it is drawn as ⌘⇧→, with no literal "Ctrl".
      expect(screen.getAllByText('⌘⇧→').length).toBeGreaterThan(0)
      expect(screen.queryByText(/Ctrl/)).toBeNull()
    } finally {
      platform.mockRestore()
    }
  })

  it('renders the Ctrl token verbatim on non-macOS', async () => {
    vi.resetModules()
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Linux x86_64')
    ;(navigator as any).userAgentData = undefined

    try {
      const { __resetPlatformCacheForTests } = await import('@/lib/platform')
      __resetPlatformCacheForTests()
      const { KeyboardTab: LinuxTab } = await import('@/components/settings/KeyboardTab')

      render(<LinuxTab />)

      // On Linux, Ctrl renders literally and no ⌘ appears.
      expect(screen.getAllByText('Ctrl+Shift+→').length).toBeGreaterThan(0)
      expect(screen.queryByText(/⌘/)).toBeNull()
    } finally {
      platform.mockRestore()
    }
  })
})

// The system-wide quick-capture chord moved here from General.
describe('KeyboardTab — quick capture shortcut', () => {
  it('is the first row, before the first shortcut category', () => {
    render(<KeyboardTab />)

    const row = screen.getByTestId('quick-capture-settings-row')
    const firstCategory = screen.getByText(t('keyboard.category.navigation'))
    expect(row.compareDocumentPosition(firstCategory) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(row).toHaveTextContent(t('settings.quickCapture.label'))
  })

  it('shows the default chord, or the persisted one', () => {
    const { unmount } = render(<KeyboardTab />)
    // Default chord on Linux happy-dom (isMac() is false).
    expect(screen.getByTestId('quick-capture-shortcut-binding')).toHaveTextContent('Ctrl+Alt+N')
    unmount()

    localStorage.setItem('agaric:quickCaptureShortcut', 'Ctrl+Shift+J')
    render(<KeyboardTab />)
    expect(screen.getByTestId('quick-capture-shortcut-binding')).toHaveTextContent('Ctrl+Shift+J')
  })

  it('Save persists the new chord, and a remount reads it back', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<KeyboardTab />)

    await user.click(screen.getByTestId('quick-capture-shortcut-edit'))
    const input = screen.getByTestId('quick-capture-shortcut-input')
    await user.clear(input)
    await user.type(input, 'Ctrl+Shift+J')
    await user.click(screen.getByTestId('quick-capture-shortcut-save'))

    await waitFor(() => {
      expect(localStorage.getItem('agaric:quickCaptureShortcut')).toBe('Ctrl+Shift+J')
    })
    unmount()
    render(<KeyboardTab />)
    expect(screen.getByTestId('quick-capture-shortcut-binding')).toHaveTextContent('Ctrl+Shift+J')
  })

  it('Cancel keeps the previous chord and stores nothing', async () => {
    const user = userEvent.setup()
    render(<KeyboardTab />)

    await user.click(screen.getByTestId('quick-capture-shortcut-edit'))
    const input = screen.getByTestId('quick-capture-shortcut-input')
    await user.clear(input)
    await user.type(input, 'Ctrl+Shift+J')
    await user.click(screen.getByTestId('quick-capture-shortcut-cancel'))

    expect(mockShortcutRegister).not.toHaveBeenCalled()
    expect(localStorage.getItem('agaric:quickCaptureShortcut')).toBeNull()
    expect(screen.getByTestId('quick-capture-shortcut-binding')).toHaveTextContent('Ctrl+Alt+N')
  })

  it('a chord the OS refuses toasts and is not stored', async () => {
    // Twice: a chord the app itself still holds is released and tried again.
    mockShortcutRegister
      .mockRejectedValueOnce(new Error('shortcut conflict'))
      .mockRejectedValueOnce(new Error('shortcut conflict'))
    const user = userEvent.setup()
    render(<KeyboardTab />)

    await user.click(screen.getByTestId('quick-capture-shortcut-edit'))
    const input = screen.getByTestId('quick-capture-shortcut-input')
    await user.clear(input)
    await user.type(input, 'Ctrl+Shift+J')
    await user.click(screen.getByTestId('quick-capture-shortcut-save'))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(t('settings.quickCapture.saveFailed'))
    })
    expect(localStorage.getItem('agaric:quickCaptureShortcut')).toBeNull()
  })
})
