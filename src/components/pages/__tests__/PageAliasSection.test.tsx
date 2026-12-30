import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { PageAliasSection } from '@/components/pages/PageAliasSection'

vi.mock('lucide-react', () => ({
  X: () => <svg data-testid="x-icon" />,
}))

const defaultProps = {
  aliases: [] as string[],
  editingAliases: false,
  aliasInput: '',
  onAliasInputChange: vi.fn(),
  onAddAlias: vi.fn(),
  onRemoveAlias: vi.fn(),
  onStartEditing: vi.fn(),
  onStopEditing: vi.fn(),
  onCancelEditing: vi.fn(),
  returnFocusRef: { current: null },
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('PageAliasSection rendering', () => {
  it('returns null when no aliases and not editing', () => {
    const { container } = render(<PageAliasSection {...defaultProps} />)
    expect(container.innerHTML).toBe('')
  })

  it('renders alias badges when aliases exist', () => {
    render(<PageAliasSection {...defaultProps} aliases={['daily-note', 'DN']} />)

    expect(screen.getByText('Also known as:')).toBeInTheDocument()
    expect(screen.getByText('daily-note')).toBeInTheDocument()
    expect(screen.getByText('DN')).toBeInTheDocument()
  })

  it('styles the label like the muted "Properties" header beside it', () => {
    render(<PageAliasSection {...defaultProps} aliases={['daily-note']} />)

    expect(screen.getByText('Also known as:')).toHaveClass(
      'text-sm',
      'font-medium',
      'text-muted-foreground',
    )
  })

  it('renders Edit button when not editing', () => {
    render(<PageAliasSection {...defaultProps} aliases={['my-alias']} />)

    expect(screen.getByRole('button', { name: /edit/i })).toBeInTheDocument()
  })

  it.each([
    ['title', "That is the page's own title"],
    ['repeated', 'The page has that alias already'],
  ] as const)('says under the field that an alias is refused: %s', (why, words) => {
    render(<PageAliasSection {...defaultProps} editingAliases aliasRefusal={why} />)
    const field = screen.getByRole('textbox', { name: /new alias/i })
    expect(field).toHaveAccessibleDescription(words)
    expect(field).toHaveAttribute('aria-invalid', 'true')
  })

  it('renders editing form when editingAliases is true', () => {
    render(<PageAliasSection {...defaultProps} aliases={['my-alias']} editingAliases />)

    expect(screen.getByLabelText('New alias input')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^add$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /done/i })).toBeInTheDocument()
  })

  it('shows remove buttons on aliases when editing', () => {
    render(<PageAliasSection {...defaultProps} aliases={['alias-a', 'alias-b']} editingAliases />)

    expect(screen.getByRole('button', { name: /remove alias alias-a/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /remove alias alias-b/i })).toBeInTheDocument()
  })

  it('does not show remove buttons when not editing', () => {
    render(<PageAliasSection {...defaultProps} aliases={['alias-a']} />)

    expect(screen.queryByRole('button', { name: /remove alias/i })).not.toBeInTheDocument()
  })

  it('renders editing form when no aliases but editingAliases is true', () => {
    render(<PageAliasSection {...defaultProps} editingAliases />)

    expect(screen.getByLabelText('New alias input')).toBeInTheDocument()
  })
})

describe('PageAliasSection interaction', () => {
  it('calls onStartEditing when Edit button clicked', async () => {
    const onStartEditing = vi.fn()
    const user = userEvent.setup()

    render(
      <PageAliasSection {...defaultProps} aliases={['my-alias']} onStartEditing={onStartEditing} />,
    )

    await user.click(screen.getByRole('button', { name: /edit/i }))
    expect(onStartEditing).toHaveBeenCalledOnce()
  })

  it('focuses the new-alias input when the editor opens', () => {
    const { rerender } = render(<PageAliasSection {...defaultProps} aliases={['my-alias']} />)

    rerender(<PageAliasSection {...defaultProps} aliases={['my-alias']} editingAliases />)

    expect(screen.getByLabelText('New alias input')).toHaveFocus()
  })

  it('gives the focus to Edit as the editor closes, or with no alias to the page menu', () => {
    const kebab = document.createElement('button')
    document.body.append(kebab)
    const props = { ...defaultProps, returnFocusRef: { current: kebab } }
    const { rerender } = render(<PageAliasSection {...props} aliases={['a']} editingAliases />)
    rerender(<PageAliasSection {...props} aliases={['a']} />)
    expect(screen.getByRole('button', { name: 'Edit' })).toHaveFocus()

    rerender(<PageAliasSection {...props} editingAliases />)
    rerender(<PageAliasSection {...props} />)
    expect(kebab).toHaveFocus()
    kebab.remove()
  })

  it('leaves the focus where a press on something else took it', () => {
    const { rerender } = render(
      <PageAliasSection {...defaultProps} aliases={['a']} editingAliases />,
    )
    const elsewhere = document.createElement('button')
    document.body.append(elsewhere)
    elsewhere.focus()
    rerender(<PageAliasSection {...defaultProps} aliases={['a']} />)
    expect(elsewhere).toHaveFocus()
    elsewhere.remove()
  })

  it('cancels on Escape', async () => {
    const onCancelEditing = vi.fn()
    const user = userEvent.setup()
    render(<PageAliasSection {...defaultProps} editingAliases onCancelEditing={onCancelEditing} />)
    await user.keyboard('typed{Escape}')
    expect(onCancelEditing).toHaveBeenCalledOnce()
  })

  it('calls onStopEditing when Done button clicked', async () => {
    const onStopEditing = vi.fn()
    const user = userEvent.setup()

    render(
      <PageAliasSection
        {...defaultProps}
        aliases={['my-alias']}
        editingAliases
        onStopEditing={onStopEditing}
      />,
    )

    await user.click(screen.getByRole('button', { name: /done/i }))
    expect(onStopEditing).toHaveBeenCalledOnce()
  })

  it('calls onAliasInputChange when typing in alias input', async () => {
    const onAliasInputChange = vi.fn()
    const user = userEvent.setup()

    render(
      <PageAliasSection {...defaultProps} editingAliases onAliasInputChange={onAliasInputChange} />,
    )

    const input = screen.getByLabelText('New alias input')
    await user.type(input, 'a')

    expect(onAliasInputChange).toHaveBeenCalledWith('a')
  })

  it('calls onAddAlias when form is submitted', async () => {
    const onAddAlias = vi.fn()
    const user = userEvent.setup()

    render(
      <PageAliasSection
        {...defaultProps}
        editingAliases
        aliasInput="new-alias"
        onAddAlias={onAddAlias}
      />,
    )

    await user.click(screen.getByRole('button', { name: /^add$/i }))
    expect(onAddAlias).toHaveBeenCalledOnce()
  })

  it('calls onAddAlias when Enter pressed in input', async () => {
    const onAddAlias = vi.fn()
    const user = userEvent.setup()

    render(
      <PageAliasSection
        {...defaultProps}
        editingAliases
        aliasInput="new-alias"
        onAddAlias={onAddAlias}
      />,
    )

    const input = screen.getByLabelText('New alias input')
    await user.click(input)
    await user.keyboard('{Enter}')

    expect(onAddAlias).toHaveBeenCalledOnce()
  })

  it('calls onRemoveAlias with the correct alias', async () => {
    const onRemoveAlias = vi.fn()
    const user = userEvent.setup()

    render(
      <PageAliasSection
        {...defaultProps}
        aliases={['alias-a', 'alias-b']}
        editingAliases
        onRemoveAlias={onRemoveAlias}
      />,
    )

    await user.click(screen.getByRole('button', { name: /remove alias alias-a/i }))
    expect(onRemoveAlias).toHaveBeenCalledWith('alias-a')
  })
})

describe('PageAliasSection focus', () => {
  it('passes from a removed alias to the next one, and from the last to the field', async () => {
    const user = userEvent.setup()
    function Aliases() {
      const [aliases, setAliases] = useState(['alias-a', 'alias-b'])
      const remove = (alias: string) => setAliases((all) => all.filter((a) => a !== alias))
      return (
        <PageAliasSection
          {...defaultProps}
          aliases={aliases}
          editingAliases
          onRemoveAlias={remove}
        />
      )
    }
    render(<Aliases />)

    screen.getByRole('button', { name: 'Remove alias alias-a' }).focus()
    await user.keyboard('{Delete}')
    expect(screen.getByRole('button', { name: 'Remove alias alias-b' })).toHaveFocus()
    await user.keyboard('{Delete}')
    expect(screen.getByRole('textbox')).toHaveFocus()
  })
})

describe('PageAliasSection controls', () => {
  it('remove-alias button keeps focus-visible ring tokens', () => {
    render(<PageAliasSection {...defaultProps} aliases={['alias-a']} editingAliases />)

    const btn = screen.getByRole('button', { name: /remove alias alias-a/i })
    expect(btn.className).toContain('focus-ring-visible')
  })

  // 96 px (w-24) is too cramped on narrow desktop viewports
  //              (~360–500 px wide, mouse pointer) where the coarse-pointer
  //              `w-full` override does not apply. Add a sm: breakpoint so the
  //              field grows to 128 px before falling back to the desktop default.
  it('alias input has sm:w-32 viewport-width breakpoint', () => {
    render(<PageAliasSection {...defaultProps} editingAliases />)

    const input = screen.getByLabelText('New alias input')
    expect(input.className).toContain('sm:w-32')
  })
})

describe('PageAliasSection accessibility', () => {
  it('has no a11y violations with aliases', async () => {
    const { container } = render(
      <PageAliasSection {...defaultProps} aliases={['daily-note', 'DN']} />,
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations in editing mode', async () => {
    const { container } = render(
      <PageAliasSection {...defaultProps} aliases={['my-alias']} editingAliases />,
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})
