import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { propertyHandlers } from '@/__tests__/helpers/properties'
import { PropertyKeySelect } from '@/components/filters/forms/PropertyKeySelect'
import { useSpaceStore } from '@/stores/space'

function stub(types: Record<string, string>, used?: string[]) {
  vi.mocked(invoke).mockImplementation(mockInvokeCommands(propertyHandlers(types, used)))
}

const keys = () =>
  [...(screen.getByLabelText('Property') as HTMLSelectElement).options]
    .map((option) => option.value)
    .filter((value) => value !== '')

beforeEach(() => {
  useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
})

describe('PropertyKeySelect', () => {
  it('offers the properties in use first, then the ones only defined, each once', async () => {
    stub({ alpha: 'text', effort: 'number' }, ['status', 'effort'])
    const { container } = render(
      <PropertyKeySelect value="" onChange={() => {}} aria-label="Property" />,
    )
    await waitFor(() => expect(keys()).toEqual(['status', 'effort', 'alpha']))
    expect(await axe(container)).toHaveNoViolations()
  })

  it('leaves out the ones the app keeps for itself and the ones that are columns', async () => {
    stub({ effort: 'number', due_date: 'date', priority: 'select', space: 'ref', repeat: 'text' }, [
      'status',
      'created_at',
      'canvas_edge_01ABC',
    ])
    render(<PropertyKeySelect value="" onChange={() => {}} aria-label="Property" />)
    await waitFor(() => expect(keys()).toEqual(['status', 'effort']))
  })

  it('keeps a value the space no longer has', async () => {
    stub({ effort: 'number' })
    render(<PropertyKeySelect value="gone" onChange={() => {}} aria-label="Property" />)
    await waitFor(() => expect(keys()).toEqual(['effort', 'gone']))
    expect(screen.getByLabelText('Property')).toHaveValue('gone')
  })

  it("offers a caller's own names, and hands over the picked one", async () => {
    stub({ effort: 'number' })
    const onChange = vi.fn()
    render(
      <PropertyKeySelect
        value=""
        onChange={onChange}
        extraKeys={['due_date']}
        aria-label="Property"
      />,
    )
    await waitFor(() => expect(keys()).toEqual(['due_date', 'effort']))
    await userEvent.selectOptions(screen.getByLabelText('Property'), 'effort')
    expect(onChange.mock.calls).toEqual([['effort']])
  })

  it('is off in a space without properties', async () => {
    stub({})
    render(<PropertyKeySelect value="" onChange={() => {}} aria-label="Property" />)
    expect(screen.getByLabelText('Property')).toBeDisabled()
  })
})
