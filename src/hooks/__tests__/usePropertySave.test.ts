/**
 * Tests for usePropertySave hook.
 *
 * Validates:
 *  - handleSave calls handleSaveProperty and refreshes property list
 *  - handleSave shows invalidNumber toast when validation fails
 *  - handleSave shows saveFailed toast on error
 *  - handleSave shows the repeat-rule help for a coded InvalidRepeatRule
 *  - handleSave announces on success when announceOnSave is set
 *  - handleSave logs errors when logTag is set
 *  - handleDelete calls handleDeleteProperty and removes from list
 *  - handleDelete shows deleteFailed toast on error
 *  - handleDelete announces on success when announceOnDelete is set
 *  - No-ops when blockId is null
 *  - Supports custom toast keys
 */

import { invoke } from '@tauri-apps/api/core'
import { act, renderHook } from '@testing-library/react'
import type { Dispatch, SetStateAction } from 'react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlockRow, withOps } from '@/__tests__/fixtures'
import { mockInvokeCommands, type TypedInvokeHandlers } from '@/__tests__/helpers/invoke'
import { heldDuring } from '@/__tests__/helpers/undo-holds'
import { usePropertySave } from '@/hooks/usePropertySave'
import type { PropertyRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { allUndoHolds } from '@/stores/undo-holds'

vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))

const mockedInvoke = vi.mocked(invoke)

function stubInvoke(handlers: Readonly<TypedInvokeHandlers>): void {
  mockedInvoke.mockImplementation(mockInvokeCommands(handlers))
}

/** `set_property` answers with the block row inside the `op_refs` envelope. */
const setPropertyResult = withOps(makeBlockRow({ id: 'BLOCK_1' }))

function makeProp(key: string, overrides?: Partial<PropertyRow>): PropertyRow {
  return {
    key,
    value_text: null,
    value_num: null,
    value_date: null,
    value_ref: null,
    value_bool: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('usePropertySave handleSave', () => {
  it('calls setProperty and refreshes property list on success', async () => {
    const updatedProps = [makeProp('status', { value_text: 'active' })]
    stubInvoke({
      set_property: () => setPropertyResult,
      get_properties: () => updatedProps,
    })

    const setProperties = vi.fn()
    const { result } = renderHook(() => usePropertySave({ blockId: 'BLOCK_1', setProperties }))

    await act(async () => {
      await result.current.handleSave('status', 'active', 'text')
    })

    expect(mockedInvoke).toHaveBeenCalledWith(
      'set_property',
      expect.objectContaining({
        blockId: 'BLOCK_1',
        key: 'status',
        value: expect.objectContaining({ value_text: 'active' }),
      }),
    )
    expect(setProperties.mock.calls[0]?.[0]([])).toEqual(updatedProps)
  })

  it('holds undo until a save and a delete have told of their ops', async () => {
    stubInvoke({
      set_property: () => withOps(makeBlockRow({ id: 'BLOCK_1' })),
      delete_property: () => withOps({ block_id: 'BLOCK_1', key: 'status' }),
    })
    const saves = heldDuring(mockedInvoke, 'set_property')
    const deletes = heldDuring(mockedInvoke, 'delete_property')
    const told: boolean[] = []
    const onWritten = () => void told.push(allUndoHolds().length > 0)
    const { result } = renderHook(() => usePropertySave({ blockId: 'BLOCK_1', onWritten }))

    await act(() => result.current.handleSave('status', 'active', 'text'))
    await act(() => result.current.handleDelete('status'))

    expect([saves, deletes, told]).toEqual([[true], [true], [true, true]])
    expect(allUndoHolds()).toEqual([])
  })

  it('shows invalidNumber toast when number validation fails', async () => {
    // No IPC should fire: the number validation rejects before `set_property`.
    stubInvoke({})

    const setProperties = vi.fn()
    const { result } = renderHook(() => usePropertySave({ blockId: 'BLOCK_1', setProperties }))

    await act(async () => {
      await result.current.handleSave('priority', 'abc', 'number')
    })

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Invalid number value')
  })

  it('shows saveFailed toast on error', async () => {
    stubInvoke({ set_property: () => Promise.reject(new Error('backend error')) })

    const setProperties = vi.fn()
    const { result } = renderHook(() => usePropertySave({ blockId: 'BLOCK_1', setProperties }))

    await act(async () => {
      await result.current.handleSave('status', 'val', 'text')
    })

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Failed to save property')
  })

  // The backend validates the `repeat` recurrence grammar at
  // `set_property` and ships the reason as a CODED validation error
  // (`InvalidRepeatRule`). Collapsing that into the generic toast would leave
  // the user exactly as uninformed as the silent misbehaviour the validation
  // replaced, so the toast says which rules are valid.
  it('surfaces the repeat-rule help for a malformed repeat rule (#3647)', async () => {
    stubInvoke({
      set_property: () =>
        Promise.reject(
          Object.assign(new Error('rejected'), {
            kind: 'validation',
            code: 'InvalidRepeatRule',
            message:
              "repeat rule '++ 1d' is not valid: it contains a space — write `++1d`, not `++ 1d`",
          }),
        ),
    })

    const setProperties = vi.fn()
    const { result } = renderHook(() => usePropertySave({ blockId: 'BLOCK_1', setProperties }))

    await act(async () => {
      await result.current.handleSave('repeat', '++ 1d', 'text')
    })

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('errorCode.invalidRepeatRule'))
    expect(vi.mocked(toast.error)).not.toHaveBeenCalledWith('Failed to save property')
  })

  // Only the coded repeat rejection is special-cased: any other validation
  // failure keeps the established generic copy.
  it('keeps the generic toast for an uncoded validation failure (#3647)', async () => {
    stubInvoke({
      set_property: () =>
        Promise.reject(
          Object.assign(new Error('rejected'), {
            kind: 'validation',
            message: 'set_property.value_text.empty',
          }),
        ),
    })

    const setProperties = vi.fn()
    const { result } = renderHook(() => usePropertySave({ blockId: 'BLOCK_1', setProperties }))

    await act(async () => {
      await result.current.handleSave('status', 'val', 'text')
    })

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Failed to save property')
  })

  it.each(['text', 'select', 'number'])('an emptied %s takes the property off', async (type) => {
    const setProperties = vi.fn()
    stubInvoke({ delete_property: () => withOps({ block_id: 'BLOCK_1', key: 'status' }) })
    const { result } = renderHook(() => usePropertySave({ blockId: 'BLOCK_1', setProperties }))

    await act(async () => {
      await result.current.handleSave('status', ' ', type)
    })

    const left = setProperties.mock.lastCall?.[0]([makeProp('status'), makeProp('other')])
    expect(left.map((p: PropertyRow) => p.key)).toEqual(['other'])
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
  })

  it('reads nothing back, and reports no failure, when it has no list to refresh', async () => {
    const onWritten = vi.fn()
    stubInvoke({
      set_property: () => setPropertyResult,
      get_properties: () => Promise.reject(new Error('read failed')),
    })

    const { result } = renderHook(() => usePropertySave({ blockId: 'BLOCK_1', onWritten }))

    await act(async () => {
      await result.current.handleSave('status', 'val', 'text')
    })

    expect(onWritten).toHaveBeenCalledTimes(1)
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
  })

  it('announces on save when announceOnSave is set', async () => {
    const { announce } = await import('@/lib/announcer')
    const updatedProps = [makeProp('status', { value_text: 'done' })]
    stubInvoke({
      set_property: () => setPropertyResult,
      get_properties: () => updatedProps,
    })

    const setProperties = vi.fn()
    const { result } = renderHook(() =>
      usePropertySave({
        blockId: 'BLOCK_1',
        setProperties,
        announceOnSave: 'property.saved',
      }),
    )

    await act(async () => {
      await result.current.handleSave('status', 'done', 'text')
    })

    expect(vi.mocked(announce)).toHaveBeenCalledWith('Property saved')
  })

  it('does not announce when announceOnSave is not set', async () => {
    const { announce } = await import('@/lib/announcer')
    const updatedProps = [makeProp('status', { value_text: 'done' })]
    stubInvoke({
      set_property: () => setPropertyResult,
      get_properties: () => updatedProps,
    })

    const setProperties = vi.fn()
    const { result } = renderHook(() => usePropertySave({ blockId: 'BLOCK_1', setProperties }))

    await act(async () => {
      await result.current.handleSave('status', 'done', 'text')
    })

    expect(vi.mocked(announce)).not.toHaveBeenCalled()
  })

  it('logs errors when logTag is set', async () => {
    const { logger } = await import('@/lib/logger')
    vi.spyOn(logger, 'error').mockImplementation(() => {})
    stubInvoke({ set_property: () => Promise.reject(new Error('backend error')) })

    const setProperties = vi.fn()
    const { result } = renderHook(() =>
      usePropertySave({
        blockId: 'BLOCK_1',
        setProperties,
        logTag: 'TestComponent',
      }),
    )

    await act(async () => {
      await result.current.handleSave('status', 'val', 'text')
    })

    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      'TestComponent',
      'Failed to save property',
      expect.objectContaining({ blockId: 'BLOCK_1', key: 'status' }),
      expect.any(Error),
    )
  })

  it('is a no-op when blockId is null', async () => {
    const setProperties = vi.fn()
    const { result } = renderHook(() => usePropertySave({ blockId: null, setProperties }))

    await act(async () => {
      await result.current.handleSave('status', 'val', 'text')
    })

    expect(mockedInvoke).not.toHaveBeenCalled()
    expect(setProperties).not.toHaveBeenCalled()
  })

  it('supports custom toast keys', async () => {
    stubInvoke({ set_property: () => Promise.reject(new Error('backend error')) })

    const setProperties = vi.fn()
    const { result } = renderHook(() =>
      usePropertySave({
        blockId: 'BLOCK_1',
        setProperties,
        // Any key whose text differs from the default's, so ignoring it fails.
        toasts: { saveFailed: 'pageProperty.addFailed' },
      }),
    )

    await act(async () => {
      await result.current.handleSave('status', 'val', 'text')
    })

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Failed to add property')
  })
})

describe('usePropertySave handleDelete', () => {
  it('calls deleteProperty and removes from list', async () => {
    stubInvoke({ delete_property: () => withOps({ block_id: 'BLOCK_1', key: 'status' }) })

    const setProperties = vi.fn()
    const { result } = renderHook(() => usePropertySave({ blockId: 'BLOCK_1', setProperties }))

    await act(async () => {
      await result.current.handleDelete('status')
    })

    expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
      blockId: 'BLOCK_1',
      key: 'status',
    })
    // setProperties should be called with the filter function
    expect(setProperties).toHaveBeenCalled()
  })

  it('shows deleteFailed toast on error', async () => {
    stubInvoke({ delete_property: () => Promise.reject(new Error('delete error')) })

    const setProperties = vi.fn()
    const { result } = renderHook(() => usePropertySave({ blockId: 'BLOCK_1', setProperties }))

    await act(async () => {
      await result.current.handleDelete('status')
    })

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Failed to delete property')
  })

  it('announces on delete when announceOnDelete is set', async () => {
    const { announce } = await import('@/lib/announcer')
    stubInvoke({ delete_property: () => withOps({ block_id: 'BLOCK_1', key: 'status' }) })

    const setProperties = vi.fn()
    const { result } = renderHook(() =>
      usePropertySave({
        blockId: 'BLOCK_1',
        setProperties,
        announceOnDelete: 'property.deleted',
      }),
    )

    await act(async () => {
      await result.current.handleDelete('status')
    })

    expect(vi.mocked(announce)).toHaveBeenCalledWith('Property deleted')
  })

  it('does not announce when announceOnDelete is not set', async () => {
    const { announce } = await import('@/lib/announcer')
    stubInvoke({ delete_property: () => withOps({ block_id: 'BLOCK_1', key: 'status' }) })

    const setProperties = vi.fn()
    const { result } = renderHook(() => usePropertySave({ blockId: 'BLOCK_1', setProperties }))

    await act(async () => {
      await result.current.handleDelete('status')
    })

    expect(vi.mocked(announce)).not.toHaveBeenCalled()
  })

  it('is a no-op when blockId is null', async () => {
    const setProperties = vi.fn()
    const { result } = renderHook(() => usePropertySave({ blockId: null, setProperties }))

    await act(async () => {
      await result.current.handleDelete('status')
    })

    expect(mockedInvoke).not.toHaveBeenCalled()
    expect(setProperties).not.toHaveBeenCalled()
  })

  it('logs errors when logTag is set', async () => {
    const { logger } = await import('@/lib/logger')
    vi.spyOn(logger, 'error').mockImplementation(() => {})
    stubInvoke({ delete_property: () => Promise.reject(new Error('delete error')) })

    const setProperties = vi.fn()
    const { result } = renderHook(() =>
      usePropertySave({
        blockId: 'BLOCK_1',
        setProperties,
        logTag: 'TestComponent',
      }),
    )

    await act(async () => {
      await result.current.handleDelete('status')
    })

    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      'TestComponent',
      'Failed to delete property',
      expect.objectContaining({ blockId: 'BLOCK_1', key: 'status' }),
      expect.any(Error),
    )
  })

  it('supports custom deleteFailed toast key', async () => {
    stubInvoke({ delete_property: () => Promise.reject(new Error('delete error')) })

    const setProperties = vi.fn()
    const { result } = renderHook(() =>
      usePropertySave({
        blockId: 'BLOCK_1',
        setProperties,
        // Any key whose text differs from the default's, so ignoring it fails.
        toasts: { deleteFailed: 'pageProperty.loadFailed' },
      }),
    )

    await act(async () => {
      await result.current.handleDelete('status')
    })

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Failed to load properties')
  })

  it('filter function removes the deleted key from the list', async () => {
    stubInvoke({ delete_property: () => withOps({ block_id: 'BLOCK_1', key: 'status' }) })

    const setProperties = vi.fn<Dispatch<SetStateAction<PropertyRow[]>>>()

    const { result } = renderHook(() => usePropertySave({ blockId: 'BLOCK_1', setProperties }))

    await act(async () => {
      await result.current.handleDelete('status')
    })

    const updater = setProperties.mock.calls[0]?.[0]
    if (typeof updater !== 'function') throw new Error('handleDelete passed no updater function')
    const prev = [
      makeProp('status', { value_text: 'active' }),
      makeProp('priority', { value_num: 1 }),
    ]
    const filtered = updater(prev)
    expect(filtered).toHaveLength(1)
    expect(filtered[0]?.key).toBe('priority')
  })
})
