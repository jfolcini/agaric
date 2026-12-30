import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { EditorTab } from '@/components/settings/EditorTab'
import { EMOJI_PICKER_ENABLED_KEY } from '@/lib/editor-preferences'
import { EXTERNAL_IMAGE_ALLOWLIST_KEY } from '@/lib/external-image-policy'
import { t } from '@/lib/i18n'
import { PREFERENCES, readPreference, writePreference } from '@/lib/preferences'

const { mockIsMobile } = vi.hoisted(() => ({ mockIsMobile: vi.fn(() => false) }))
vi.mock('@/lib/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/platform')>()),
  isMobilePlatform: mockIsMobile,
}))
const { mockKeyboardHints } = vi.hoisted(() => ({ mockKeyboardHints: vi.fn(() => true) }))
vi.mock('@/hooks/useKeyboardHints', () => ({ useKeyboardHints: mockKeyboardHints }))

describe('EditorTab', () => {
  afterEach(() => {
    vi.clearAllMocks()
    mockIsMobile.mockReturnValue(false)
    mockKeyboardHints.mockReturnValue(true)
    localStorage.clear()
  })

  it('emoji-picker toggle defaults to on', () => {
    render(<EditorTab />)
    expect(screen.getByTestId('emoji-picker-toggle')).toBeChecked()
  })

  it('toggling off persists `false` to localStorage and unchecks', async () => {
    const user = userEvent.setup()
    render(<EditorTab />)
    const toggle = screen.getByTestId('emoji-picker-toggle')
    await user.click(toggle)
    expect(toggle).not.toBeChecked()
    expect(localStorage.getItem(EMOJI_PICKER_ENABLED_KEY)).toBe('false')
  })

  it('reflects a stored `false` preference on mount', () => {
    localStorage.setItem(EMOJI_PICKER_ENABLED_KEY, 'false')
    render(<EditorTab />)
    expect(screen.getByTestId('emoji-picker-toggle')).not.toBeChecked()
  })

  it.each([
    { mobile: false, keyboard: true, shown: ['tabIndent', 'linkPreview'] },
    { mobile: true, keyboard: true, shown: ['tabIndent'] },
    { mobile: true, keyboard: false, shown: [] },
  ])('Tab needs a keyboard and the preview a pointer: %o', ({ mobile, keyboard, shown }) => {
    mockIsMobile.mockReturnValue(mobile)
    mockKeyboardHints.mockReturnValue(keyboard)

    render(<EditorTab />)

    expect(
      ['tabIndent', 'linkPreview'].filter(
        (row) => screen.queryByRole('switch', { name: t(`settings.editor.${row}Label`) }) !== null,
      ),
    ).toEqual(shown)
    expect(screen.getByTestId('emoji-picker-toggle')).toBeInTheDocument()
  })

  it('link-preview hover-fetch toggle defaults to on', () => {
    render(<EditorTab />)
    expect(screen.getByTestId('link-preview-fetch-toggle')).toBeChecked()
  })

  it('toggling the link-preview hover fetch off persists the preference', async () => {
    const user = userEvent.setup()
    render(<EditorTab />)
    const toggle = screen.getByTestId('link-preview-fetch-toggle')
    await user.click(toggle)
    expect(toggle).not.toBeChecked()
    expect(readPreference(PREFERENCES.linkPreviewHoverFetch)).toBe(false)
  })

  it('reflects a stored-off link-preview preference on mount', () => {
    writePreference(PREFERENCES.linkPreviewHoverFetch, false)
    render(<EditorTab />)
    expect(screen.getByTestId('link-preview-fetch-toggle')).not.toBeChecked()
  })

  it('changing the external-image policy persists it and raises no toast', async () => {
    const user = userEvent.setup()
    render(<EditorTab />)
    const select = screen.getByTestId('external-image-policy-select')
    await user.selectOptions(select, 'never')
    expect(select).toHaveValue('never')
    expect(localStorage.getItem('external-image-policy')).toBe('never')
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('labels the external-image select by its row and describes it with the help text', () => {
    render(<EditorTab />)
    const select = screen.getByLabelText(t('settings.editor.externalImageLabel'))
    expect(select).toBe(screen.getByTestId('external-image-policy-select'))
    expect(select).toHaveAccessibleDescription(t('settings.editor.externalImageHelp'))
  })

  describe('edit pages as (#5691)', () => {
    it('is labelled by its row, described by its help, and starts on Blocks', () => {
      render(<EditorTab />)
      const select = screen.getByLabelText(t('settings.editor.editModeLabel'))
      expect(select).toBe(screen.getByTestId('edit-mode-select'))
      expect(select).toHaveAccessibleDescription(
        t('settings.editor.editModeHelpKeys', { keys: 'Ctrl+E' }),
      )
      expect(select).toHaveValue('blocks')
    })

    it('names no key where no keyboard has shown itself', () => {
      mockKeyboardHints.mockReturnValue(false)
      render(<EditorTab />)
      expect(screen.getByTestId('edit-mode-select')).toHaveAccessibleDescription(
        'Edit one block at a time, or the whole page as one text.',
      )
    })

    it('choosing Page saves it for this device', async () => {
      const user = userEvent.setup()
      render(<EditorTab />)

      await user.selectOptions(screen.getByTestId('edit-mode-select'), 'page')

      expect(readPreference(PREFERENCES.editMode)).toBe('page')
      expect(screen.getByTestId('edit-mode-select')).toHaveValue('page')
    })

    it('is offered on touch too', () => {
      const matchMedia = vi.spyOn(window, 'matchMedia').mockImplementation(
        (query: string) =>
          ({
            matches: query === '(pointer: coarse)',
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
          }) as unknown as MediaQueryList,
      )
      const touchPoints = vi.spyOn(navigator, 'maxTouchPoints', 'get').mockReturnValue(5)
      try {
        render(<EditorTab />)
        expect(screen.getByTestId('edit-mode-select')).toBeInTheDocument()
        expect(screen.getByTestId('emoji-picker-toggle')).toBeInTheDocument()
      } finally {
        matchMedia.mockRestore()
        touchPoints.mockRestore()
      }
    })
  })

  it('has no a11y violations', async () => {
    const { container } = render(<EditorTab />)
    expect(await axe(container)).toHaveNoViolations()
  })

  describe('external-image allowlist', () => {
    it('is hidden when the allowlist is empty', () => {
      render(<EditorTab />)
      expect(screen.queryByTestId('external-image-allowlist')).not.toBeInTheDocument()
    })

    it('renders each allowed host as a design-system FilterPill chip', () => {
      localStorage.setItem(
        EXTERNAL_IMAGE_ALLOWLIST_KEY,
        JSON.stringify(['example.com', 'cdn.test']),
      )
      render(<EditorTab />)

      expect(
        screen.getByRole('heading', { level: 2, name: 'Allowed image domains' }),
      ).toBeInTheDocument()
      // Sorted, design-system pill (role="group") per host with a lucide-X
      // remove button addressable by its accessible label.
      expect(screen.getByTestId('external-image-host-example.com')).toBeInTheDocument()
      expect(screen.getByTestId('external-image-host-cdn.test')).toBeInTheDocument()
      expect(screen.getByText('example.com')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Remove example.com' })).toBeInTheDocument()
    })

    it('removing a host updates the persisted allowlist and the rendered chips', async () => {
      const user = userEvent.setup()
      localStorage.setItem(
        EXTERNAL_IMAGE_ALLOWLIST_KEY,
        JSON.stringify(['example.com', 'cdn.test']),
      )
      render(<EditorTab />)

      await user.click(screen.getByRole('button', { name: 'Remove example.com' }))

      expect(screen.queryByTestId('external-image-host-example.com')).not.toBeInTheDocument()
      expect(screen.getByTestId('external-image-host-cdn.test')).toBeInTheDocument()
      expect(JSON.parse(localStorage.getItem(EXTERNAL_IMAGE_ALLOWLIST_KEY) ?? '[]')).toEqual([
        'cdn.test',
      ])
    })

    it('has no a11y violations with a populated allowlist', async () => {
      localStorage.setItem(EXTERNAL_IMAGE_ALLOWLIST_KEY, JSON.stringify(['example.com']))
      const { container } = render(<EditorTab />)
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})
