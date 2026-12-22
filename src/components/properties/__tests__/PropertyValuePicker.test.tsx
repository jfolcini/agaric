import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
// Radix Select is mocked globally via the shared mock in src/test-setup.ts
// (see src/__tests__/mocks/ui-select.tsx).

import { mockInvokeCommands, type TypedInvokeHandlers } from '@/__tests__/helpers/invoke'
import { PropertyValuePicker } from '@/components/properties/PropertyValuePicker'
import { _resetPropertyKeysCacheForTest } from '@/hooks/usePropertyKeysCache'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

function stubInvoke(handlers: Readonly<TypedInvokeHandlers>): void {
  mockedInvoke.mockImplementation(mockInvokeCommands(handlers))
}

beforeEach(() => {
  vi.clearAllMocks()
  // Cache is module-level, so flush between tests so each
  // case observes its own `invoke('list_property_keys')` fetch.
  _resetPropertyKeysCacheForTest()
  useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
})

describe('PropertyValuePicker', () => {
  const defaultProps = {
    selected: [] as string[],
    onChange: vi.fn(),
  }

  function renderPicker(overrides?: Partial<typeof defaultProps>) {
    const props = { ...defaultProps, ...overrides }
    return render(<PropertyValuePicker {...props} />)
  }

  // -----------------------------------------------------------------------
  // Rendering
  // -----------------------------------------------------------------------
  it('renders property key select and value input', async () => {
    stubInvoke({ list_property_keys: () => ['project', 'effort'] })

    renderPicker()
    expect(screen.getByLabelText('Property key')).toBeInTheDocument()
    expect(screen.getByLabelText('Value (optional)')).toBeInTheDocument()
  })

  it('initializes key and value from selected prop with colon format', () => {
    stubInvoke({ list_property_keys: () => [] })
    renderPicker({ selected: ['project:alpha'] })

    expect(screen.getByLabelText('Value (optional)')).toHaveValue('alpha')
  })

  it('initializes key only when no colon in selected value', () => {
    stubInvoke({ list_property_keys: () => [] })
    renderPicker({ selected: ['custom_key'] })

    expect(screen.getByLabelText('Value (optional)')).toHaveValue('')
  })

  // -----------------------------------------------------------------------
  // Interaction
  // -----------------------------------------------------------------------
  it('calls onChange when property value is typed', async () => {
    stubInvoke({ list_property_keys: () => ['project'] })

    const user = userEvent.setup()
    const onChange = vi.fn()
    renderPicker({ selected: ['project'], onChange })

    await user.type(screen.getByLabelText('Value (optional)'), 'beta')
    expect(onChange).toHaveBeenCalled()
  })

  it('reports a chosen key with the value, and nothing once no key is chosen', async () => {
    stubInvoke({ list_property_keys: () => ['project', 'effort'] })
    const user = userEvent.setup()
    const onChange = vi.fn()
    renderPicker({ selected: ['project:alpha'], onChange })
    await screen.findByRole('option', { name: 'effort' })

    await user.selectOptions(screen.getByLabelText('Property key'), 'effort')
    await user.selectOptions(screen.getByLabelText('Property key'), '__none__')
    await user.type(screen.getByLabelText('Value (optional)'), '!')

    expect(onChange.mock.calls).toEqual([[['effort:alpha']], [[]], [[]]])
  })

  it('reports each edit once to a parent that renders it with a new handler', async () => {
    stubInvoke({ list_property_keys: () => ['project'] })
    const user = userEvent.setup()
    const reported: string[][] = []
    function Host() {
      const [values, setValues] = useState(['project:a'])
      return (
        <PropertyValuePicker
          selected={values}
          onChange={(next) => {
            reported.push(next)
            // A picker that reports from an effect would never stop.
            if (reported.length < 10) setValues(next)
          }}
        />
      )
    }
    render(<Host />)
    expect(reported).toEqual([])

    await user.type(screen.getByLabelText('Value (optional)'), 'b')

    expect(reported).toEqual([['project:ab']])
  })

  // -----------------------------------------------------------------------
  // A11y
  // -----------------------------------------------------------------------
  it('has no a11y violations', async () => {
    stubInvoke({ list_property_keys: () => [] })
    const { container } = renderPicker()
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations with pre-filled values', async () => {
    stubInvoke({ list_property_keys: () => ['project'] })
    const { container } = renderPicker({ selected: ['project:alpha'] })
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // -----------------------------------------------------------------------
  // Error-path tests: `mockInvokeCommands` takes a handler that rejects, so
  // the rejection path is typed like every other stub here.
  // -----------------------------------------------------------------------
  it('listPropertyKeys rejection falls back to empty property key list', async () => {
    stubInvoke({
      list_property_keys: () => Promise.reject(new Error('DB read error')),
    })

    renderPicker()

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('list_property_keys', {
        scope: { kind: 'active', space_id: 'SPACE_TEST' },
      })
    })

    // The select should only contain the placeholder option, no property keys
    const select = screen.getByLabelText('Property key')
    const options = select.querySelectorAll('option')
    expect(options).toHaveLength(1) // only the "__none__" placeholder
  })

  it('listPropertyKeys rejection still renders labels and input', async () => {
    stubInvoke({
      list_property_keys: () => Promise.reject(new Error('network timeout')),
    })

    renderPicker()

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalled()
    })

    expect(screen.getByLabelText('Property key')).toBeInTheDocument()
    expect(screen.getByLabelText('Value (optional)')).toBeInTheDocument()
  })

  it('listPropertyKeys rejection does not prevent value input interaction', async () => {
    stubInvoke({
      list_property_keys: () => Promise.reject(new Error('backend unavailable')),
    })

    const user = userEvent.setup()
    const onChange = vi.fn()
    renderPicker({ selected: ['effort'], onChange })

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalled()
    })

    // User can still type in the value input even though property keys failed to load
    await user.type(screen.getByLabelText('Value (optional)'), '3h')
    expect(onChange).toHaveBeenCalledWith(['effort:3h'])
  })

  it('has no a11y violations when listPropertyKeys rejects', async () => {
    stubInvoke({
      list_property_keys: () => Promise.reject(new Error('a11y error path')),
    })

    const { container } = renderPicker()

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalled()
    })

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})
