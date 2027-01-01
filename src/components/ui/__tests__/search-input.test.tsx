/**
 * Tests for SearchInput — clear-button affordance.
 */

import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import * as React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { SearchInput } from '@/components/ui/search-input'
import { t } from '@/lib/i18n'

function Controlled({
  initial = '',
  onChange,
  placeholder,
}: {
  initial?: string
  onChange?: (value: string) => void
  placeholder?: string
}): React.ReactElement {
  const [value, setValue] = React.useState(initial)
  return (
    <SearchInput
      value={value}
      placeholder={placeholder ?? 'Search'}
      onChange={(e) => {
        setValue(e.target.value)
        onChange?.(e.target.value)
      }}
    />
  )
}

describe('SearchInput', () => {
  it('renders the underlying Input primitive', () => {
    render(<SearchInput value="" onChange={() => {}} placeholder="Search" />)
    const input = screen.getByPlaceholderText('Search') as HTMLInputElement
    expect(input.dataset['slot']).toBe('input')
  })

  it('does NOT render the clear button when value is empty', () => {
    render(<SearchInput value="" onChange={() => {}} placeholder="Search" />)
    expect(screen.queryByTestId('search-input-clear')).not.toBeInTheDocument()
  })

  it('renders the clear button when value is non-empty', () => {
    render(<SearchInput value="hello" onChange={() => {}} placeholder="Search" />)
    const clear = screen.getByTestId('search-input-clear')
    expect(clear).toBeInTheDocument()
    expect(clear).toHaveAttribute('aria-label', t('action.clear'))
  })

  it('Escape empties the field, which keeps the focus; an empty one leaves the key alone', async () => {
    const user = userEvent.setup()
    const passed = vi.fn()
    render(
      // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- hears what the field leaves
      <div onKeyDown={(e) => e.defaultPrevented || passed(e.key)}>
        <Controlled initial="hello" />
      </div>,
    )
    const input = screen.getByPlaceholderText('Search')
    await user.click(input)
    await user.keyboard('{Escape}')
    expect(input).toHaveValue('')
    expect(input).toHaveFocus()
    expect(passed).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(passed).toHaveBeenCalledExactlyOnceWith('Escape')
  })

  it.each([
    ['a dialog', { role: 'dialog' }],
    ['a popover', { 'data-radix-popper-content-wrapper': '' }],
  ])('Escape in %s is for closing it', async (_box, box) => {
    const user = userEvent.setup()
    render(
      <div {...box}>
        <Controlled initial="hello" />
      </div>,
    )
    const input = screen.getByPlaceholderText('Search')
    await user.click(input)
    await user.keyboard('{Escape}')
    expect(input).toHaveValue('hello')
  })

  it('leaves Escape to a view that answers it, and to an input method', () => {
    const onClear = vi.fn()
    const { rerender } = render(
      <SearchInput
        value="hello"
        onChange={() => {}}
        onClear={onClear}
        placeholder="Search"
        onKeyDown={(e) => e.preventDefault()}
      />,
    )
    const input = screen.getByPlaceholderText('Search')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onClear).not.toHaveBeenCalled()
    rerender(
      <SearchInput value="hello" onChange={() => {}} onClear={onClear} placeholder="Search" />,
    )
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
    expect(onClear).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onClear).toHaveBeenCalledOnce()
  })

  it('clicking the clear button fires onChange with an empty value', async () => {
    const onChange = vi.fn()
    render(<Controlled initial="hello" onChange={onChange} placeholder="Search" />)

    const user = userEvent.setup()
    const clear = screen.getByTestId('search-input-clear')
    await user.click(clear)

    // onChange is called at least once with the cleared value.
    expect(onChange).toHaveBeenCalled()
    const calls = onChange.mock.calls.map((c) => c[0])
    expect(calls).toContain('')

    // After clear, the clear button disappears (value is empty).
    expect(screen.queryByTestId('search-input-clear')).not.toBeInTheDocument()
  })

  it('fires onClear once on clear-button click (without it onChange still clears)', async () => {
    // Opt-in `onClear` is the recommended explicit signal — see the
    // component docstring. Verify it fires alongside `onChange` so a
    // caller can subscribe to either.
    const onClear = vi.fn()
    const onChange = vi.fn()

    function HarnessWithClear(): React.ReactElement {
      const [value, setValue] = React.useState('hello')
      return (
        <SearchInput
          value={value}
          placeholder="Search"
          onChange={(e) => {
            setValue(e.target.value)
            onChange(e.target.value)
          }}
          onClear={onClear}
        />
      )
    }

    render(<HarnessWithClear />)
    const user = userEvent.setup()
    const clear = screen.getByTestId('search-input-clear')
    await user.click(clear)

    expect(onClear).toHaveBeenCalledTimes(1)
    // onChange still observes the cleared value (real native dispatch,
    // not a synthetic event):
    expect(onChange.mock.calls.map((c) => c[0])).toContain('')
  })

  it('the clear button is type="button" so it does not submit a parent form', () => {
    render(
      <form>
        <SearchInput value="typed" onChange={() => {}} placeholder="Search" />
      </form>,
    )
    const clear = screen.getByTestId('search-input-clear') as HTMLButtonElement
    expect(clear.type).toBe('button')
  })

  it('forwards ref to the underlying input element', () => {
    const ref = React.createRef<HTMLInputElement>()
    render(<SearchInput ref={ref} value="" onChange={() => {}} placeholder="Search" />)
    expect(ref.current).toBeInstanceOf(HTMLInputElement)
  })

  it('allows typing characters — onChange fires with each new value', async () => {
    const onChange = vi.fn()
    render(<Controlled onChange={onChange} placeholder="Search" />)

    const user = userEvent.setup()
    const input = screen.getByPlaceholderText('Search')
    await user.type(input, 'ab')

    expect(onChange).toHaveBeenCalled()
    const last = onChange.mock.calls.at(-1)?.[0]
    expect(last).toBe('ab')
  })

  it('clear button takes its 44px touch target as a hit area inside the field', () => {
    render(<SearchInput value="x" onChange={() => {}} placeholder="Search" />)
    const clear = screen.getByTestId('search-input-clear')
    expect(clear.className).toContain('touch-hit-area')
    expect(clear.className).not.toContain('coarse:h-(--touch-target)')
  })

  it('searchIcon draws a hidden magnifier and pads the text clear of it', () => {
    const { container } = render(
      <SearchInput value="" onChange={() => {}} placeholder="Search" searchIcon />,
    )
    const icon = container.querySelector('svg.lucide-search')
    expect(icon).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByPlaceholderText('Search')).toHaveClass('pl-9')
  })

  it('draws no magnifier and no left padding without searchIcon', () => {
    const { container } = render(<SearchInput value="" onChange={() => {}} placeholder="Search" />)
    expect(container.querySelector('svg.lucide-search')).not.toBeInTheDocument()
    expect(screen.getByPlaceholderText('Search')).not.toHaveClass('pl-9')
  })

  it('turns a spinner only while it loads', () => {
    const { container, rerender } = render(<SearchInput value="a" onChange={() => {}} loading />)
    const spinner = () => container.querySelector('[data-slot="spinner"]')
    expect(spinner()).toBeInTheDocument()
    rerender(<SearchInput value="a" onChange={() => {}} loading={false} />)
    expect(spinner()).toBeNull()
  })

  it('has no a11y violations when the clear button is visible', async () => {
    const { container } = render(
      <SearchInput value="hello" onChange={() => {}} placeholder="Search" aria-label="Search" />,
    )
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations when the clear button is absent', async () => {
    const { container } = render(
      <SearchInput value="" onChange={() => {}} placeholder="Search" aria-label="Search" />,
    )
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // The small field is 28 px with a mouse, so its clear button is smaller too.
  it('size="sm" makes the field and its clear button small', () => {
    render(<SearchInput size="sm" value="hello" onChange={() => {}} placeholder="Search" />)
    expect(screen.getByPlaceholderText('Search')).toHaveClass(
      'h-[max(1.75rem,1lh+0.625rem)]',
      'pr-7',
      'coarse:pr-10',
    )
    expect(screen.getByTestId('search-input-clear')).toHaveClass('size-5', 'coarse:size-7')
  })
})
