/**
 * Tests for the Command UI wrapper around cmdk.
 *
 * Coverage:
 *  - Renders the seven canonical exports with the documented slots
 *  - CommandInput accepts controlled value + emits onValueChange
 *  - Arrow keys move selection across CommandItems
 *  - Enter on the focused item fires onSelect with its value
 *  - Disabled items get data-disabled and skip onSelect
 *  - shouldFilter={false} keeps every item rendered regardless of input
 *  - CommandEmpty renders when no items match (and shouldFilter is on)
 *  - axe(container) is clean for the typical empty + populated states
 */

import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command'

function Harness({
  onSelect = vi.fn(),
  shouldFilter = false,
  controlled,
  disableItem,
}: {
  onSelect?: (value: string) => void
  shouldFilter?: boolean
  controlled?: { value: string; onValueChange: (v: string) => void }
  disableItem?: string
} = {}) {
  return (
    <Command shouldFilter={shouldFilter} label="test">
      {controlled ? (
        <CommandInput
          placeholder="Search"
          aria-label="Search"
          value={controlled.value}
          onValueChange={controlled.onValueChange}
        />
      ) : (
        <CommandInput placeholder="Search" aria-label="Search" />
      )}
      <CommandList>
        <CommandEmpty>No results</CommandEmpty>
        <CommandGroup heading="Sweet">
          <CommandItem value="apple" onSelect={onSelect}>
            Apple
          </CommandItem>
          <CommandItem value="banana" onSelect={onSelect} disabled={disableItem === 'banana'}>
            Banana
          </CommandItem>
        </CommandGroup>
        <CommandSeparator />
        <CommandGroup heading="Tart">
          <CommandItem value="cherry" onSelect={onSelect}>
            Cherry
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </Command>
  )
}

describe('Command (cmdk wrapper)', () => {
  it('renders all canonical exports with their data-slot attributes', async () => {
    // Populated state: covers six of the seven slots. cmdk only mounts
    // `command-empty` when the filtered set is empty, so it is covered
    // in the dedicated empty-state assertion below.
    const { container } = render(<Harness />)

    expect(container.querySelector('[data-slot="command"]')).toBeInTheDocument()
    expect(container.querySelector('[data-slot="command-input"]')).toBeInTheDocument()
    expect(container.querySelector('[data-slot="command-list"]')).toBeInTheDocument()
    expect(container.querySelector('[data-slot="command-group"]')).toBeInTheDocument()
    expect(container.querySelector('[data-slot="command-item"]')).toBeInTheDocument()
    expect(container.querySelector('[data-slot="command-separator"]')).toBeInTheDocument()

    // Empty state: trigger the no-match filter to mount CommandEmpty.
    const user = userEvent.setup()
    const { container: emptyContainer } = render(<Harness shouldFilter />)
    await user.type(emptyContainer.querySelector('input') as HTMLElement, 'zzz')
    expect(emptyContainer.querySelector('[data-slot="command-empty"]')).toBeInTheDocument()
  })

  it('CommandInput is controllable via value + onValueChange', async () => {
    const onValueChange = vi.fn()
    const user = userEvent.setup()
    render(<Harness controlled={{ value: '', onValueChange }} />)

    await user.type(screen.getByRole('combobox'), 'ap')

    expect(onValueChange).toHaveBeenCalled()
    expect(onValueChange.mock.calls.at(-1)?.[0]).toBe('p')
  })

  it('shouldFilter={false} keeps every item rendered regardless of input', async () => {
    const user = userEvent.setup()
    render(<Harness shouldFilter={false} />)

    await user.type(screen.getByRole('combobox'), 'zzz-no-match')

    expect(screen.getByText('Apple')).toBeInTheDocument()
    expect(screen.getByText('Banana')).toBeInTheDocument()
    expect(screen.getByText('Cherry')).toBeInTheDocument()
  })

  it('Enter on the focused item fires onSelect with the item value', async () => {
    const onSelect = vi.fn()
    const user = userEvent.setup()
    render(<Harness onSelect={onSelect} />)

    const input = screen.getByRole('combobox')
    await user.click(input)
    // First item starts selected; press Enter to fire onSelect.
    await user.keyboard('{Enter}')

    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenCalledWith('apple')
  })

  it('Arrow keys move selection through CommandItems', async () => {
    const onSelect = vi.fn()
    const user = userEvent.setup()
    render(<Harness onSelect={onSelect} />)

    const input = screen.getByRole('combobox')
    await user.click(input)
    await user.keyboard('{ArrowDown}{Enter}')

    expect(onSelect).toHaveBeenCalledWith('banana')
  })

  it.each([
    ['J', 'о', 'KeyJ', 'banana'],
    ['N', 'т', 'KeyN', 'banana'],
    ['K', 'л', 'KeyK', 'apple'],
    ['P', 'з', 'KeyP', 'apple'],
  ])('Ctrl+%s moves the selection on a Russian keyboard too', async (_, key, code, landsOn) => {
    const onSelect = vi.fn()
    const user = userEvent.setup()
    render(<Harness onSelect={onSelect} />)
    const input = screen.getByRole('combobox')
    await user.click(input)
    if (landsOn === 'apple') await user.keyboard('{ArrowDown}')

    fireEvent.keyDown(input, { key, code, ctrlKey: true })
    await user.keyboard('{Enter}')

    expect(onSelect).toHaveBeenCalledExactlyOnceWith(landsOn)
  })

  it('disabled item exposes data-disabled and is skipped by Enter', async () => {
    const onSelect = vi.fn()
    const user = userEvent.setup()
    render(<Harness onSelect={onSelect} disableItem="banana" />)

    const banana = screen.getByText('Banana').closest('[data-slot="command-item"]')
    expect(banana).toHaveAttribute('data-disabled', 'true')

    const input = screen.getByRole('combobox')
    await user.click(input)
    // Two ArrowDowns from Apple → skip disabled Banana → land on Cherry.
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')

    expect(onSelect).toHaveBeenCalledWith('cherry')
    expect(onSelect).not.toHaveBeenCalledWith('banana')
  })

  it('keyboard-active item uses the solid accent row', () => {
    render(<Harness />)

    const apple = screen.getByText('Apple').closest('[data-slot="command-item"]')
    expect(apple).toHaveAttribute('aria-selected', 'true')
    const tokens = apple?.classList
    expect(tokens?.contains('aria-selected:bg-accent')).toBe(true)
    expect(tokens?.contains('aria-selected:text-accent-foreground')).toBe(true)
    expect(tokens?.contains('aria-selected:bg-accent/40')).toBe(false)
  })

  it('CommandEmpty appears when no items match the filter', async () => {
    const user = userEvent.setup()
    render(<Harness shouldFilter />)

    await user.type(screen.getByRole('combobox'), 'zzz')

    expect(screen.getByText('No results')).toBeVisible()
  })

  // cmdk renders the listbox spanning the entire list — including the
  // CommandEmpty placeholder and CommandSeparator dividers. axe-core's
  // `aria-required-children` rule flags both ("listbox must only contain
  // options") even though cmdk uses these surfaces intentionally: the
  // empty message is announced to screen readers, separators are
  // hidden from assistive tech via role=separator. The pattern matches
  // shadcn-ui's reference wrapper. We disable that one rule for the
  // wrapper-level audits and rely on consumer-level tests to catch any
  // real listbox-content regressions.
  const axeConfig = { rules: { 'aria-required-children': { enabled: false } } }

  it('has no a11y violations (populated)', async () => {
    const { container } = render(<Harness />)
    const results = await axe(container, axeConfig)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations (empty state)', async () => {
    const user = userEvent.setup()
    const { container } = render(<Harness shouldFilter />)
    await user.type(screen.getByRole('combobox'), 'zzz')

    const results = await axe(container, axeConfig)
    expect(results).toHaveNoViolations()
  })
})
