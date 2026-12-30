/** The page's own state, priority and dates: a write that is refused. The rest is in `PagePropertyTable.test.tsx`. */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { PageTaskRows } from '@/components/pages/PageTaskRows'
import type { PropertyDefinition } from '@/lib/bindings'
import { t } from '@/lib/i18n'

const PRIORITY: PropertyDefinition = {
  key: 'priority',
  value_type: 'select',
  builtin: true,
  options: '["1","2","3"]',
  created_at: '2026-01-01T00:00:00Z',
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('PageTaskRows', () => {
  it('says so when a date is not taken away, and keeps showing it', async () => {
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        get_block: () => makeBlockRow({ id: 'P1', due_date: '2026-03-05' }),
        set_property_batch: () => Promise.reject(new Error('locked')),
      }),
    )
    const onWritten = vi.fn()
    const user = userEvent.setup()
    const { container } = render(
      <PageTaskRows pageId="P1" definitions={[]} onWritten={onWritten} />,
    )
    const remove = await screen.findByRole('button', {
      name: t('pageProperty.deletePropertyLabel', { key: 'due_date' }),
    })
    expect(await axe(container)).toHaveNoViolations()

    await user.click(remove)

    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(t('pageProperty.saveFailed'))
    expect(onWritten).not.toHaveBeenCalled()
    expect(remove).toBeInTheDocument()
  })

  it('shows the stored priority again when another is refused', async () => {
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        get_block: () => makeBlockRow({ id: 'P1', priority: '1' }),
        set_property_batch: () => Promise.reject(new Error('locked')),
      }),
    )
    const user = userEvent.setup()
    render(<PageTaskRows pageId="P1" definitions={[PRIORITY]} onWritten={vi.fn()} />)
    const priority = await screen.findByRole('combobox')

    await user.selectOptions(priority, '2')

    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(priority).toHaveValue('1'))
  })
})
