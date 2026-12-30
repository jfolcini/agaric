import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  MAX_RENAME_LENGTH,
  RenameDialog,
  sanitizeRenameInput,
  validateRenameInput,
} from '@/components/dialogs/RenameDialog'
import { useIsMobile } from '@/hooks/useIsMobile'

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(() => false),
}))

const mockedUseIsMobile = vi.mocked(useIsMobile)

beforeEach(() => {
  vi.clearAllMocks()
  // Default to the desktop path so existing test bodies keep their semantics.
  mockedUseIsMobile.mockReturnValue(false)
})

describe('RenameDialog', () => {
  it('renders nothing when not open', () => {
    render(
      <RenameDialog
        open={false}
        onOpenChange={vi.fn()}
        onConfirm={vi.fn()}
        currentName="My Device"
      />,
    )
    expect(screen.queryByText('Rename device')).not.toBeInTheDocument()
  })

  it('renders title, description, input and buttons when open', () => {
    render(<RenameDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} currentName="My Device" />)
    expect(screen.getByText('Rename device')).toBeInTheDocument()
    expect(screen.getByText('Enter a name for this device.')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /device name/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /save/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument()
  })

  it('initializes input with currentName', () => {
    render(<RenameDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} currentName="Laptop" />)
    expect(screen.getByRole('textbox', { name: /device name/i })).toHaveValue('Laptop')
  })

  it('stays open until an answer comes, and with the reason of a refusal', async () => {
    const user = userEvent.setup()
    const answers: Array<(reason: string | null) => void> = []
    const onConfirm = vi.fn(
      () => new Promise<string | null>((resolve) => void answers.push(resolve)),
    )
    const onOpenChange = vi.fn()
    render(
      <RenameDialog open onOpenChange={onOpenChange} onConfirm={onConfirm} currentName="Plans" />,
    )
    const input = screen.getByRole('textbox', { name: /device name/i })
    await user.type(input, '2{Enter}{Enter}')
    // The second Enter is not a second rename.
    expect(onConfirm.mock.calls).toEqual([['Plans2']])
    // Closed, a refusal would have nowhere to stand; typed now, a name would be lost.
    await user.type(input, '3{Escape}')
    expect(input).toHaveValue('Plans2')
    expect(screen.getByRole('button', { name: /save/i })).toBeDisabled()
    expect(screen.getByRole('button', { name: /cancel/i })).toBeDisabled()
    expect(onOpenChange).not.toHaveBeenCalled()

    await act(async () => answers[0]?.('Taken'))
    expect(screen.getByRole('alert')).toHaveTextContent('Taken')
    expect(input).toHaveValue('Plans2')
    expect(onOpenChange).not.toHaveBeenCalled()

    await user.type(input, '4')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.keyboard('{Enter}')
    await act(async () => answers[1]?.(null))
    expect(onOpenChange.mock.calls).toEqual([[false]])
  })

  it('calls onConfirm with trimmed value when Save is clicked', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    render(<RenameDialog open onOpenChange={vi.fn()} onConfirm={onConfirm} currentName="" />)
    const input = screen.getByRole('textbox', { name: /device name/i })
    await user.clear(input)
    await user.type(input, '  New Name  ')
    await user.click(screen.getByRole('button', { name: /save/i }))
    expect(onConfirm).toHaveBeenCalledWith('New Name')
  })

  it('calls onConfirm with trimmed value on Enter key', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    render(<RenameDialog open onOpenChange={vi.fn()} onConfirm={onConfirm} currentName="Old" />)
    const input = screen.getByRole('textbox', { name: /device name/i })
    await user.clear(input)
    await user.type(input, ' Updated ')
    await user.keyboard('{Enter}')
    expect(onConfirm).toHaveBeenCalledWith('Updated')
  })

  it('calls onOpenChange(false) when Cancel is clicked', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    render(<RenameDialog open onOpenChange={onOpenChange} onConfirm={vi.fn()} currentName="Test" />)
    await user.click(screen.getByRole('button', { name: /cancel/i }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('has no a11y violations', async () => {
    render(<RenameDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} currentName="Device" />)
    const results = await axe(document.body)
    expect(results).toHaveNoViolations()
  })

  // ----------------------------------------------------------------------
  // Input validation (trim, empty, length cap, control chars)
  // ----------------------------------------------------------------------

  describe('validateRenameInput / sanitizeRenameInput', () => {
    it('reports empty for whitespace-only input', () => {
      expect(validateRenameInput('')).toBe('empty')
      expect(validateRenameInput('   ')).toBe('empty')
      expect(validateRenameInput('\t\n')).toBe('empty')
    })

    it('reports tooLong above MAX_RENAME_LENGTH', () => {
      const tooLong = 'a'.repeat(MAX_RENAME_LENGTH + 1)
      expect(validateRenameInput(tooLong)).toBe('tooLong')
    })

    it('accepts a name exactly at the length cap', () => {
      expect(validateRenameInput('a'.repeat(MAX_RENAME_LENGTH))).toBeNull()
    })

    it('accepts trimmed names that fit within the cap', () => {
      expect(validateRenameInput('  Living Room Mac  ')).toBeNull()
    })

    it('strips ASCII control characters before measuring length', () => {
      const noisy = `Lap\u0000top\u001Fname\u007F`
      expect(sanitizeRenameInput(noisy)).toBe('Laptopname')
      expect(validateRenameInput(noisy)).toBeNull()
    })

    it('treats input that becomes empty after stripping control chars as empty', () => {
      expect(validateRenameInput('\u0000\u001F\u007F')).toBe('empty')
    })
  })

  it('takes at most twice the longest name, so a pasted text is cut', async () => {
    const user = userEvent.setup()
    render(<RenameDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} currentName="" />)
    const input = screen.getByRole('textbox', { name: /device name/i })
    await user.click(input)
    await user.paste('x'.repeat(MAX_RENAME_LENGTH * 3))
    expect(input).toHaveValue('x'.repeat(MAX_RENAME_LENGTH * 2))
  })

  it.each([
    ['back to what opened it', false],
    ['where its caller sends it', true],
  ])('gives the focus %s', async (_name, sent) => {
    const elsewhere = createRef<HTMLButtonElement>()
    const dialog = (open: boolean) => (
      <>
        <button type="button">Opener</button>
        <button type="button" ref={elsewhere}>
          Elsewhere
        </button>
        <RenameDialog
          open={open}
          onOpenChange={vi.fn()}
          onConfirm={vi.fn()}
          currentName="Laptop"
          {...(sent && { onCloseAutoFocus: () => elsewhere.current?.focus() })}
        />
      </>
    )
    const { rerender } = render(dialog(false))
    screen.getByRole('button', { name: 'Opener' }).focus()
    rerender(dialog(true))
    expect(screen.getByRole('textbox')).toHaveFocus()
    rerender(dialog(false))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: sent ? 'Elsewhere' : 'Opener' })).toHaveFocus(),
    )
  })

  it('drops the empty parts of a path, and refuses one with nothing else', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    render(
      <RenameDialog
        open
        onOpenChange={vi.fn()}
        onConfirm={onConfirm}
        currentName="Garden/Beds"
        isPath
      />,
    )
    const field = screen.getByRole('textbox')
    await user.clear(field)
    await user.type(field, ' / {Enter}')
    expect(onConfirm).not.toHaveBeenCalled()
    await user.clear(field)
    await user.type(field, 'Garden / Paths/{Enter}')
    expect(onConfirm.mock.calls).toEqual([['Garden/Paths']])
  })

  it.each([
    { of: 'a name', isPath: false, typed: 'Rest' },
    { of: 'a path', isPath: true, typed: 'Health/Rest' },
    { of: 'an address', isPath: true, typed: 'Rest', names: ['https://a.example', 'https://b.c'] },
  ])(
    'typing replaces $of as the dialog opens, on each opening',
    async ({ isPath, typed, names = ['Health/Sleep', 'Health/Meal plan'] }) => {
      const user = userEvent.setup()
      const onConfirm = vi.fn()
      const dialog = (currentName: string | null) => (
        <RenameDialog
          open={currentName !== null}
          onOpenChange={vi.fn()}
          onConfirm={onConfirm}
          currentName={currentName ?? ''}
          isPath={isPath}
        />
      )
      const { rerender } = render(dialog(null))
      for (const name of names) {
        rerender(dialog(name))
        expect(screen.getByRole('textbox')).toHaveValue(name)
        await user.keyboard('Re')
        // Another window, and back.
        act(() => screen.getByRole('textbox').blur())
        act(() => screen.getByRole('textbox').focus())
        await user.keyboard('st{Enter}')
        rerender(dialog(null))
      }
      expect(onConfirm.mock.calls).toEqual([[typed], [typed]])
    },
  )

  it('takes a name of any length with no `maxLength`', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    const long = 'a'.repeat(MAX_RENAME_LENGTH * 3)
    render(
      <RenameDialog
        open
        onOpenChange={vi.fn()}
        onConfirm={onConfirm}
        currentName={long}
        maxLength={null}
      />,
    )
    await user.type(screen.getByRole('textbox'), '{End}b')
    await user.click(screen.getByRole('button', { name: /save/i }))
    expect(onConfirm).toHaveBeenCalledWith(`${long}b`)
  })

  it('disables Save when the input is empty', () => {
    render(<RenameDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} currentName="" />)
    const save = screen.getByRole('button', { name: /save/i })
    expect(save).toBeDisabled()
  })

  it('shows inline error after the user clears the field', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    render(<RenameDialog open onOpenChange={vi.fn()} onConfirm={onConfirm} currentName="Laptop" />)
    const input = screen.getByRole('textbox', { name: /device name/i }) as HTMLInputElement
    await user.clear(input)

    // aria-invalid is set on the input once the user has touched it.
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('alert').textContent).toMatch(/empty/i)
    expect(screen.getByRole('button', { name: /save/i })).toBeDisabled()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('blocks Save and shows tooLong error when the name exceeds the cap', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    render(<RenameDialog open onOpenChange={vi.fn()} onConfirm={onConfirm} currentName="" />)
    const input = screen.getByRole('textbox', { name: /device name/i }) as HTMLInputElement
    // Type one character past the cap. We type the full string so the touched
    // flag is set via the onChange handler.
    await user.type(input, 'a'.repeat(MAX_RENAME_LENGTH + 1))

    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('alert').textContent).toMatch(/64 characters or fewer/i)
    expect(screen.getByRole('button', { name: /save/i })).toBeDisabled()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('strips control characters from pasted input before persisting', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    render(<RenameDialog open onOpenChange={vi.fn()} onConfirm={onConfirm} currentName="" />)
    const input = screen.getByRole('textbox', { name: /device name/i }) as HTMLInputElement
    await user.click(input)
    // Paste a name with embedded control characters and surrounding whitespace.
    await user.paste('  Living\u0000Room\u001FMac  ')

    // Control chars are stripped on input; trim happens on submit.
    expect(input.value).toBe('  LivingRoomMac  ')

    await user.click(screen.getByRole('button', { name: /save/i }))
    expect(onConfirm).toHaveBeenCalledWith('LivingRoomMac')
  })

  // ----------------------------------------------------------------------
  // Dialog mounts under both desktop (Dialog) and mobile (Sheet)
  // paths via useDialogOrSheet('dialog'). We don't assert on Radix DOM
  // specifics — just that the title / form / buttons are accessible under
  // both code paths.
  // ----------------------------------------------------------------------

  describe('responsive path', () => {
    it('mounts on the mobile path (Sheet) with title, input, and buttons accessible', () => {
      mockedUseIsMobile.mockReturnValue(true)

      render(
        <RenameDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} currentName="My Device" />,
      )

      expect(screen.getByText('Rename device')).toBeInTheDocument()
      expect(screen.getByRole('textbox', { name: /device name/i })).toHaveValue('My Device')
      expect(screen.getByRole('button', { name: /save/i })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument()
    })

    it('mounts on the desktop path (Dialog) with title, input, and buttons accessible', () => {
      mockedUseIsMobile.mockReturnValue(false)

      render(
        <RenameDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} currentName="My Device" />,
      )

      expect(screen.getByText('Rename device')).toBeInTheDocument()
      expect(screen.getByRole('textbox', { name: /device name/i })).toHaveValue('My Device')
      expect(screen.getByRole('button', { name: /save/i })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument()
    })
  })
})
