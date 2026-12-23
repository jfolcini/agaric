/**
 * Tests for useBlockPropertyIpc hook — typed wrappers around the
 * getProperties / setProperty IPCs used by the
 * BlockPropertyDrawer surface.
 *
 * Validates:
 * - getProperties forwards blockId to the get_properties IPC and returns rows
 * - setProperty maps the param object to the positional bindings call
 * - errors propagate from the IPC layer (no swallowing)
 */

import { invoke } from '@tauri-apps/api/core'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlockRow, withOps } from '@/__tests__/fixtures'
import { mockInvokeCommands, type TypedInvokeHandlers } from '@/__tests__/helpers/invoke'
import { useBlockPropertyIpc } from '@/hooks/useBlockPropertyIpc'
import type { PropertyRow } from '@/lib/bindings'

const mockedInvoke = vi.mocked(invoke)

function stubInvoke(handlers: Readonly<TypedInvokeHandlers>): void {
  mockedInvoke.mockImplementation(mockInvokeCommands(handlers))
}

/** `set_property` returns the row inside the `op_refs` envelope. */
const setPropertyResult = withOps(makeBlockRow({ id: 'BLOCK_1' }))

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useBlockPropertyIpc.getProperties', () => {
  it('invokes get_properties with the block id and returns the rows', async () => {
    // `PropertyRow` has no `block_id` (the caller passed it) and does carry
    // `value_bool`; the previous literal had it exactly backwards.
    const rows: PropertyRow[] = [
      {
        key: 'effort',
        value_text: '3',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    ]
    stubInvoke({ get_properties: () => rows })

    const { result } = renderHook(() => useBlockPropertyIpc())

    let returned: unknown
    await act(async () => {
      returned = await result.current.getProperties('BLOCK_1')
    })

    expect(mockedInvoke).toHaveBeenCalledWith('get_properties', { blockId: 'BLOCK_1' })
    expect(returned).toEqual(rows)
  })

  it('propagates rejection from the IPC layer', async () => {
    const cause = new Error('IPC failure')
    stubInvoke({ get_properties: () => Promise.reject(cause) })

    const { result } = renderHook(() => useBlockPropertyIpc())

    await expect(
      act(async () => {
        await result.current.getProperties('BLOCK_1')
      }),
    ).rejects.toBe(cause)
  })
})

describe('useBlockPropertyIpc.setProperty', () => {
  it('maps the param object to the positional bindings call (text)', async () => {
    stubInvoke({ set_property: () => setPropertyResult })

    const { result } = renderHook(() => useBlockPropertyIpc())

    await act(async () => {
      await result.current.setProperty({
        blockId: 'BLOCK_1',
        key: 'effort',
        valueText: '3',
      })
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
      blockId: 'BLOCK_1',
      key: 'effort',
      // `value_bool` is spelled even though `SetPropertyParams` has no boolean
      // slot: the five-key contract is enforced by `check-set-property-args`,
      // because an omitted key drops whatever was stored.
      value: {
        value_text: '3',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
  })

  it('forwards null defaults for unset value fields', async () => {
    stubInvoke({ set_property: () => setPropertyResult })

    const { result } = renderHook(() => useBlockPropertyIpc())

    await act(async () => {
      await result.current.setProperty({
        blockId: 'BLOCK_1',
        key: 'priority',
        valueNum: 1,
      })
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
      blockId: 'BLOCK_1',
      key: 'priority',
      value: {
        value_text: null,
        value_num: 1,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
  })

  it('propagates rejection from the IPC layer', async () => {
    const cause = new Error('write failed')
    stubInvoke({ set_property: () => Promise.reject(cause) })

    const { result } = renderHook(() => useBlockPropertyIpc())

    await expect(
      act(async () => {
        await result.current.setProperty({
          blockId: 'BLOCK_1',
          key: 'effort',
          valueText: '3',
        })
      }),
    ).rejects.toBe(cause)
  })

  it('forwards valueBool, the only field the retired wrapper typed and this hook did not', async () => {
    // `buildInitParams` returns `{ valueBool: false }` for a
    // `value_type: 'boolean'` definition. `SetPropertyParams` never declared
    // the field, so it reached the backend only through the wrapper's own
    // param type; deleting the wrapper dropped it, and `false` arriving as
    // `null` makes `validate_set_property` reject the add outright.
    stubInvoke({ set_property: () => setPropertyResult })

    const { result } = renderHook(() => useBlockPropertyIpc())

    await act(async () => {
      await result.current.setProperty({
        blockId: 'BLOCK_1',
        key: 'done',
        valueBool: false,
      })
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
      blockId: 'BLOCK_1',
      key: 'done',
      value: {
        value_text: null,
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: false,
      },
    })
  })
})
