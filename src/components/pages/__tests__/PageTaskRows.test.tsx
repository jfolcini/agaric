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
import type { OpRef, PropertyDefinition } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { formatPropertyName } from '@/lib/property-utils'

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
      name: t('pageProperty.deletePropertyLabel', { key: formatPropertyName('due_date', t) }),
    })
    expect(await axe(container)).toHaveNoViolations()

    await user.click(remove)

    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(t('pageProperty.saveFailed'))
    expect(onWritten).not.toHaveBeenCalled()
    expect(remove).toBeInTheDocument()
  })

  it('offers a date taken away back, and shows it again', async () => {
    let due: string | null = '2026-03-05'
    const refs = [{ device_id: 'D1', seq: 7 }]
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        get_block: () => makeBlockRow({ id: 'P1', due_date: due }),
        set_property_batch: () => {
          due = null
          return { updated: 1, op_refs: refs }
        },
        undo_op: ({ opRef }) => {
          due = '2026-03-05'
          return {
            reversed_op: opRef as OpRef,
            new_op_ref: { device_id: 'D1', seq: 8 },
            block_id: 'P1',
            property_key: null,
            new_op_type: 'set_property',
            reversed_op_type: 'set_property',
            is_redo: false,
          }
        },
        list_spaces: () => [],
      }),
    )
    const user = userEvent.setup()
    render(<PageTaskRows pageId="P1" definitions={[]} onWritten={vi.fn()} />)
    const name = t('pageProperty.deletePropertyLabel', { key: formatPropertyName('due_date', t) })

    await user.click(await screen.findByRole('button', { name }))
    await waitFor(() => expect(screen.queryByRole('button', { name })).toBeNull())
    const [message, options] = vi.mocked(toast).mock.calls[0] as unknown as [
      string,
      { action: { onClick: () => void } },
    ]
    expect(message).toBe(t('property.deleted', { name: formatPropertyName('due_date', t) }))
    options.action.onClick()

    expect(await screen.findByRole('button', { name })).toBeVisible()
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
