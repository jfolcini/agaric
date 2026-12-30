import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

/**
 * The four keys `validate_set_property` accepts an all-null ("clear") payload
 * for — `RESERVED_PROPERTY_KEYS` in `src-tauri/agaric-store/src/op.rs`.
 */
const RESERVED_KEYS = new Set(['todo_state', 'priority', 'due_date', 'scheduled_date'])

/**
 * Payload-shape rules of `validate_set_property`
 * (`src-tauri/agaric-store/src/op.rs:531`), returning the backend's error
 * string or `null` when the payload is accepted.
 *
 * HAND-PORT — the twin of `validate_set_property` in
 * `src-tauri/agaric-store/src/op.rs` (which carries a pointer back to this
 * function). There is no automated drift guard between the two: if you change
 * the payload rules on either side, change them here as well, or this suite
 * goes back to accepting a payload the backend rejects — the exact blindness
 * that hid the all-null rename clear below. It models the payload SHAPE rules
 * only, not `validate_property_value` steps 3-5 in
 * `agaric-engine/src/block_ops.rs` (reserved-key field shape, declared-type
 * match, select-options membership), so a declared-type mismatch on a carried
 * write is out of its reach.
 *
 * Adversarial review — the fixture below USED to resolve `{status:'ok'}` for
 * every call, which made this suite structurally unable to see a rejected
 * write. It hid a live bug: the rename path's old-key clear sends an all-null
 * `set_property`, which the engine accepts only for the four reserved keys, so
 * every rename of an ordinary user key failed in production while every test
 * here passed. A fixture that cannot say "no" cannot falsify anything.
 */
function validateSetPropertyPayload(
  key: string,
  values: Record<string, unknown> | undefined,
): string | null {
  const fields = [
    'value_text',
    'value_num',
    'value_date',
    'value_ref',
    'value_bool',
    'value_list',
  ] as const
  const present = fields.filter((f) => values?.[f] != null)
  if (present.length === 0) {
    // count == 0 is legal for reserved keys ONLY (op.rs — "Reserved keys allow
    // all-null values (= clear the column)").
    return RESERVED_KEYS.has(key)
      ? null
      : 'SetProperty must have exactly 1 non-null value field, found 0'
  }
  if (present.length > 1) {
    return `SetProperty must have exactly 1 non-null value field, found ${present.length}`
  }
  // Empty / whitespace-only string fields are rejected by name.
  for (const f of ['value_text', 'value_date', 'value_ref'] as const) {
    const v = values?.[f]
    if (typeof v === 'string' && v.trim() === '') return `set_property.${f}.empty`
  }
  return null
}

/** Engine-faithful `set_property` fixture: rejects what `op.rs` rejects. */
function defaultSetProperty(...args: unknown[]): Promise<unknown> {
  const [, key, values] = args as [string, string, Record<string, unknown> | undefined]
  const error = validateSetPropertyPayload(key, values)
  return Promise.resolve(
    error ? { status: 'error', error } : { status: 'ok', data: { op_refs: [] } },
  )
}

// `BlockPropertyEditor` now calls `commands.setProperty`
// from `@/lib/bindings` directly instead of the hand-written wrapper.
const mockSetProperty = vi.fn(defaultSetProperty)
// The key-rename path now reads the OLD key's raw typed row via
// `getProperties` (instead of re-writing the flattened display string) so it
// can carry `value_num`/`value_date`/etc. over to the new key unmolested.
const mockGetProperties = vi.fn().mockResolvedValue({ status: 'ok', data: [] })
// The value commit now resolves the definition for THIS key itself
// when the prop-level `valueType` has not landed yet, instead of discarding
// what the user typed. The key rename carries the old key's
// definition over, and an emptied chip clears via `deleteProperty`.
const mockGetPropertyDef = vi.fn().mockResolvedValue({ status: 'ok', data: null })
const mockCreatePropertyDef = vi.fn().mockResolvedValue({ status: 'ok', data: null })
const mockDeleteProperty = vi.fn().mockResolvedValue({ status: 'ok', data: { op_refs: [] } })
// #4041 review notes 3+4 — the rename's declaration pre-flight: `queryByProperty`
// finds a block of the space holding the key (the predicate
// `delete_property_def_inner` counts before refusing), and `deletePropertyDef`
// withdraws a declaration a failed rename created.
const NO_HOLDERS = {
  status: 'ok',
  data: { items: [], next_cursor: null, has_more: false, total_count: null },
}
const mockQueryByProperty = vi.fn().mockResolvedValue(NO_HOLDERS)
const mockListReferenceClasses = vi.fn()
const mockListPropertyDefs = vi.fn()
const NO_DEFS = { status: 'ok', data: { items: [], next_cursor: null, has_more: false } }
const mockDeletePropertyDef = vi.fn().mockResolvedValue({ status: 'ok', data: null })
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      setProperty: (...args: unknown[]) => mockSetProperty(...args),
      getProperties: (...args: unknown[]) => mockGetProperties(...args),
      getPropertyDef: (...args: unknown[]) => mockGetPropertyDef(...args),
      createPropertyDef: (...args: unknown[]) => mockCreatePropertyDef(...args),
      deleteProperty: (...args: unknown[]) => mockDeleteProperty(...args),
      queryByProperty: (...args: unknown[]) => mockQueryByProperty(...args),
      deletePropertyDef: (...args: unknown[]) => mockDeletePropertyDef(...args),
      listReferenceClasses: () => mockListReferenceClasses(),
      listPropertyDefs: () => mockListPropertyDefs(),
      listPropertyKeys: () => Promise.resolve({ status: 'ok', data: [] }),
    },
  }
})

const mockToastError = vi.fn()
vi.mock('sonner', () => ({
  toast: { error: (...args: unknown[]) => mockToastError(...args) },
}))

// Mock @floating-ui/dom — JSDOM has no layout engine, so mirror the pattern
// used by suggestion-renderer.test.ts / LinkPreviewTooltip.test.tsx. The
// `autoUpdate` mock invokes the update callback once on registration and
// re-invokes it on `window` `resize`, returning a cleanup fn — that is the
// minimal contract callers depend on.
//
// Default implementations are named (rather than inlined in the `vi.mock`
// factory) so `beforeEach` below can re-seed them after `mockReset()` — see
// the note there (`computePosition` takes a `mockRejectedValueOnce`
// elsewhere in this file, the same hazard `mockGetPropertyDef` has).
// `Parameters`/`Awaited<ReturnType<...>>` of the REAL import, not a hand-typed
// signature, so this cannot silently drift from the library's actual contract.
function defaultAutoUpdate(...args: Parameters<typeof import('@floating-ui/dom').autoUpdate>) {
  const [, , update] = args
  update()
  const handler = (): void => update()
  window.addEventListener('resize', handler)
  return () => window.removeEventListener('resize', handler)
}
function defaultComputePositionResult(): Awaited<
  ReturnType<typeof import('@floating-ui/dom').computePosition>
> {
  return { x: 42, y: 84, placement: 'bottom', strategy: 'absolute', middlewareData: {} }
}
// The three middleware stubs are inert: the component only passes whatever
// they return straight to `computePosition`, which is itself mocked, so the
// value never has to be a real `Middleware`. Named here (like the two above)
// so `beforeEach` can re-seed them after `mockReset()`.
function defaultMiddleware(): ReturnType<typeof import('@floating-ui/dom').flip> {
  return {} as ReturnType<typeof import('@floating-ui/dom').flip>
}
vi.mock('@floating-ui/dom', () => ({
  computePosition: vi.fn().mockResolvedValue(defaultComputePositionResult()),
  autoUpdate: vi.fn(defaultAutoUpdate),
  flip: vi.fn(defaultMiddleware),
  shift: vi.fn(defaultMiddleware),
  offset: vi.fn(defaultMiddleware),
}))

import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom'

import { makeBlock } from '@/__tests__/fixtures'
import {
  BlockPropertyEditor,
  type BlockPropertyEditorProps,
} from '@/components/editor/BlockPropertyEditor'
import { dayFromToday } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { propertyKeysQueryKey } from '@/lib/property-keys-cache'
import { NON_DELETABLE_PROPERTIES } from '@/lib/property-save-utils'
import { queryClient } from '@/lib/query-client'
import { overlayBackHandler } from '@/stores/back-handlers'
import { createPageBlockStore, PageBlockContext } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'
import { allUndoHolds } from '@/stores/undo-holds'

// Make rAF synchronous so the deferred outside-click registration runs
// immediately within the test's microtask flush.
beforeEach(() => {
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
    cb(0)
    return 0
  })
  // Definitions are per space; the edited block is in the active one.
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
})

function makeProps(overrides: Partial<BlockPropertyEditorProps> = {}): BlockPropertyEditorProps {
  return {
    blockId: 'BLOCK_1',
    editingProp: null,
    setEditingProp: vi.fn(),
    editingKey: null,
    setEditingKey: vi.fn(),
    selectOptions: null,
    isRefProp: false,
    refPages: [],
    refSearch: '',
    setRefSearch: vi.fn(),
    valueType: 'text',
    ...overrides,
  }
}

/** What is wrong is said under the field, which keeps the text and the popup. */
async function expectRefused(reason: string, typed: string, close: unknown): Promise<void> {
  expect(await screen.findByRole('alert')).toHaveTextContent(reason)
  const field = screen.getByRole('textbox')
  expect(field).toHaveValue(typed)
  expect(field).toHaveAccessibleDescription(reason)
  expect(close).not.toHaveBeenCalled()
  expect(mockToastError).not.toHaveBeenCalled()
}

describe('BlockPropertyEditor', () => {
  beforeEach(() => {
    // `clearAllMocks()` clears CALLS but does NOT drain a queued
    // `mockReturnValueOnce`/`mockResolvedValueOnce`. When a test queues one
    // (the `#4009 — late-resolving property definition` tests below do, on
    // `mockGetPropertyDef`) and the code path it exercises does not end up
    // calling that mock, the once-value stays queued and is handed to the
    // NEXT test that calls the same mock instead — which then hangs on a
    // promise nobody will ever resolve until `waitFor` times out, ~8s later,
    // in a test that has nothing to do with the one that queued it.
    // `mockReset()` clears the once-queue AND the base implementation
    // (unlike `clearAllMocks()`), so every mock is unconditionally re-seeded
    // below regardless of what a previous test left queued.
    mockSetProperty.mockReset().mockImplementation(defaultSetProperty)
    mockGetProperties.mockReset().mockResolvedValue({ status: 'ok', data: [] })
    mockGetPropertyDef.mockReset().mockResolvedValue({ status: 'ok', data: null })
    mockCreatePropertyDef.mockReset().mockResolvedValue({ status: 'ok', data: null })
    mockDeleteProperty.mockReset().mockResolvedValue({ status: 'ok', data: { op_refs: [] } })
    mockQueryByProperty.mockReset().mockResolvedValue(NO_HOLDERS)
    mockDeletePropertyDef.mockReset().mockResolvedValue({ status: 'ok', data: null })
    mockListReferenceClasses.mockReset().mockResolvedValue({ status: 'ok', data: [] })
    mockListPropertyDefs.mockReset().mockResolvedValue(NO_DEFS)
    mockToastError.mockReset()
    // `computePosition` also takes a `mockRejectedValueOnce` below (the
    // "logs a warning when computePosition rejects" test) — the identical
    // hazard, the identical fix. `autoUpdate` never queues a `...Once`
    // today, but re-seeding it here too (rather than leaving it to
    // `clearAllMocks`, which this file no longer calls) keeps its default
    // implementation intact regardless.
    vi.mocked(computePosition).mockReset().mockResolvedValue(defaultComputePositionResult())
    vi.mocked(autoUpdate).mockReset().mockImplementation(defaultAutoUpdate)
    // #4012 review note 8 — `flip`/`shift`/`offset` are inert stubs that
    // nothing asserts on TODAY, which is exactly why they need to be here:
    // dropping `clearAllMocks()` means every mock this file does not name
    // keeps its call history for the whole file, so the first future
    // assertion on one of them would see calls from earlier tests and fail
    // for a reason nothing in that test explains. Reset them with the rest,
    // so the file's rule is "every mock is reset here", with no exceptions
    // to rediscover.
    vi.mocked(flip).mockReset().mockImplementation(defaultMiddleware)
    vi.mocked(shift).mockReset().mockImplementation(defaultMiddleware)
    vi.mocked(offset).mockReset().mockImplementation(defaultMiddleware)
  })

  it('renders nothing when editingProp and editingKey are null', () => {
    render(<BlockPropertyEditor {...makeProps()} />)
    expect(document.querySelector('[role="dialog"]')).not.toBeInTheDocument()
    expect(document.querySelector('.property-key-editor')).not.toBeInTheDocument()
    expect(document.querySelector('[data-editor-portal]')).not.toBeInTheDocument()
  })

  it('renders text input when editingProp is set without selectOptions', () => {
    render(<BlockPropertyEditor {...makeProps({ editingProp: { key: 'effort', value: '2h' } })} />)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    const input = screen.getByRole('textbox')
    expect(input).toBeInTheDocument()
    expect(input).toHaveValue('2h')
  })

  it('saves value on blur when text has changed', async () => {
    const setEditingProp = vi.fn()
    render(
      <BlockPropertyEditor
        {...makeProps({
          editingProp: { key: 'effort', value: '2h' },
          setEditingProp,
        })}
      />,
    )
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '4h' } })
    fireEvent.blur(input)

    await waitFor(() => {
      expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_1', 'effort', {
        value_text: '4h',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      })
    })
    await waitFor(() => {
      expect(setEditingProp).toHaveBeenCalledWith(null)
    })
  })

  it('does not save when text has not changed', async () => {
    const setEditingProp = vi.fn()
    render(
      <BlockPropertyEditor
        {...makeProps({
          editingProp: { key: 'effort', value: '2h' },
          setEditingProp,
        })}
      />,
    )
    const input = screen.getByRole('textbox')
    fireEvent.blur(input)

    await waitFor(() => {
      expect(setEditingProp).toHaveBeenCalledWith(null)
    })
    expect(mockSetProperty).not.toHaveBeenCalled()
  })

  it.each([
    ['value', 'setEditingProp', { editingProp: { key: 'effort', value: '2h' } }],
    ['key', 'setEditingKey', { editingKey: { oldKey: 'effort', value: '2h' } }],
  ] as const)('closes the %s popup on Android’s Back', (_popup, setter, editing) => {
    const close = vi.fn()
    render(<BlockPropertyEditor {...makeProps({ ...editing, [setter]: close })} />)

    act(() => {
      expect(overlayBackHandler()).toBe(true)
    })
    expect(close).toHaveBeenCalledWith(null)
  })

  it('closes on Escape key', () => {
    const setEditingProp = vi.fn()
    render(
      <BlockPropertyEditor
        {...makeProps({
          editingProp: { key: 'effort', value: '2h' },
          setEditingProp,
        })}
      />,
    )
    const input = screen.getByRole('textbox')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(setEditingProp).toHaveBeenCalledWith(null)
  })

  it('takes the Escape that closes it from the view behind', async () => {
    const setEditingProp = vi.fn()
    render(
      <BlockPropertyEditor
        {...makeProps({ editingProp: { key: 'effort', value: '2h' }, setEditingProp })}
      />,
    )
    // Heard at the document, which the popup listens on from the next frame.
    await waitFor(() => {
      expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false)
    })
    expect(setEditingProp).toHaveBeenCalledWith(null)
  })

  it('blurs input on Enter key', () => {
    const setEditingProp = vi.fn()
    render(
      <BlockPropertyEditor
        {...makeProps({
          editingProp: { key: 'effort', value: '2h' },
          setEditingProp,
        })}
      />,
    )
    const input = screen.getByRole('textbox')
    fireEvent.keyDown(input, { key: 'Enter' })
    // blur triggers setEditingProp(null)
    expect(setEditingProp).toHaveBeenCalledWith(null)
  })

  it('says a save error under the field', async () => {
    mockSetProperty.mockRejectedValueOnce(new Error('fail'))
    const setEditingProp = vi.fn()
    render(
      <BlockPropertyEditor
        {...makeProps({
          editingProp: { key: 'effort', value: '2h' },
          setEditingProp,
        })}
      />,
    )
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'new' } })
    fireEvent.blur(input)

    await expectRefused('Failed to save property', 'new', setEditingProp)
  })

  // Inline chip edits on a user-defined `number`/`date` property used
  // to hard-code `value_num: null` / `value_date: null` on every commit,
  // silently dropping the typed column even though the value type was
  // already resolvable (`usePropertyDefForEdit` → `valueType`). These pin the
  // inline path to `buildPropertyParams` — the exact function the drawer path
  // (`property-save-utils.ts` → `handleSaveProperty`) already uses — so the
  // two commit paths cannot diverge again without both failing here and in
  // `property-save-utils.test.ts`.
  describe('#3275 — typed column routing', () => {
    it('commits a number-typed inline edit through value_num, not value_text', async () => {
      const setEditingProp = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'estimate', value: '5' },
            valueType: 'number',
            setEditingProp,
          })}
        />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: '8' } })
      fireEvent.blur(input)

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_1', 'estimate', {
          value_text: null,
          value_num: 8,
          value_date: null,
          value_ref: null,
          value_bool: null,
        })
      })
      expect(setEditingProp).toHaveBeenCalledWith(null)
    })

    it('writes the date typed in words through value_date, not value_text', async () => {
      const setEditingProp = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'deadline', value: '2026-08-01' },
            valueType: 'date',
            setEditingProp,
          })}
        />,
      )
      const input = await screen.findByRole('textbox', { name: t('dateChip.inputLabel') })
      fireEvent.change(input, { target: { value: 'tomorrow' } })
      fireEvent.keyDown(input, { key: 'Enter' })

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_1', 'deadline', {
          value_text: null,
          value_num: null,
          value_date: dayFromToday(1),
          value_ref: null,
          value_bool: null,
        })
      })
      await waitFor(() => expect(setEditingProp).toHaveBeenCalledWith(null))
    })

    it('a date the backend refuses is said in a toast', async () => {
      mockSetProperty.mockRejectedValueOnce(new Error('fail'))
      const editingProp = { key: 'deadline', value: '2026-08-01' }
      render(<BlockPropertyEditor {...makeProps({ editingProp, valueType: 'date' })} />)
      fireEvent.click(await screen.findByRole('button', { name: t('dateChip.tomorrow') }))

      await waitFor(() => {
        expect(mockToastError).toHaveBeenCalledWith('Failed to save property')
      })
    })

    it('says a number field takes no unparseable input, and does not write', async () => {
      const setEditingProp = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'estimate', value: '5' },
            valueType: 'number',
            setEditingProp,
          })}
        />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: 'abc' } })
      fireEvent.blur(input)

      await expectRefused('Invalid number value', 'abc', setEditingProp)
      expect(mockSetProperty).not.toHaveBeenCalled()
    })

    // The chip edits a datetime as its local date and time and saves it as UTC.
    describe('datetime', () => {
      afterEach(() => {
        vi.unstubAllEnvs()
      })
      /** Berlin is UTC+1 in November; a worker that ignores `TZ` (Stryker's threads) skips. */
      function inBerlin(): boolean {
        vi.stubEnv('TZ', 'Europe/Berlin')
        return new Date(Date.UTC(2026, 10, 14, 8, 30)).getHours() === 9
      }
      const setEditingProp = vi.fn()
      beforeEach(() => setEditingProp.mockReset())
      const renderDatetime = () =>
        render(
          <BlockPropertyEditor
            {...makeProps({
              editingProp: { key: 'meeting', value: '2026-11-14T08:30Z' },
              valueType: 'datetime',
              setEditingProp,
            })}
          />,
        )

      const timeInput = () => screen.getByLabelText(/time$/)

      it('shows the local value, and Enter in the time commits the canonical UTC value_date', async () => {
        if (!inBerlin()) return
        renderDatetime()
        const input = timeInput()
        expect(input).toHaveValue('09:30')
        fireEvent.change(input, { target: { value: '10:15' } })
        fireEvent.keyDown(input, { key: 'Enter' })

        await waitFor(() => {
          expect(mockSetProperty).toHaveBeenCalledExactlyOnceWith('BLOCK_1', 'meeting', {
            value_text: null,
            value_num: null,
            value_date: '2026-11-14T09:15Z',
            value_ref: null,
            value_bool: null,
          })
        })
        await waitFor(() => expect(setEditingProp).toHaveBeenCalledWith(null))
      })

      it('a time left by a click outside is saved, and the close follows the save', async () => {
        if (!inBerlin()) return
        let answer: (value: Awaited<ReturnType<typeof defaultSetProperty>>) => void = () => {}
        mockSetProperty.mockReturnValue(new Promise((resolve) => (answer = resolve)))
        const { rerender } = renderDatetime()
        const input = timeInput()
        input.focus()
        fireEvent.change(input, { target: { value: '10:15' } })
        await waitFor(() => {
          fireEvent.pointerDown(document.body)
          expect(mockSetProperty).toHaveBeenCalledOnce()
        })
        rerender(<BlockPropertyEditor {...makeProps({ setEditingProp })} />)
        setEditingProp.mockClear()
        await act(async () => answer({ status: 'ok', data: { op_refs: [] } as never }))

        expect(setEditingProp).toHaveBeenCalledExactlyOnceWith(null)
      })

      it('writes nothing for an untouched value', async () => {
        if (!inBerlin()) return
        renderDatetime()
        fireEvent.keyDown(timeInput(), { key: 'Enter' })
        await waitFor(() => {
          expect(setEditingProp).toHaveBeenCalledWith(null)
        })
        expect(mockSetProperty).not.toHaveBeenCalled()
      })
    })

    it('carries the typed value_num column over on key rename instead of nulling it', async () => {
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [
          {
            key: 'estimate',
            value_text: null,
            value_num: 5,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        ],
      })
      const setEditingKey = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingKey: { oldKey: 'estimate', value: '5' },
            setEditingKey,
          })}
        />,
      )
      const input = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.change(input, { target: { value: 'effortPoints' } })
      fireEvent.blur(input)

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_1', 'effortPoints', {
          value_text: null,
          value_num: 5,
          value_date: null,
          value_ref: null,
          value_bool: null,
        })
      })
      // The old key is then removed. This assertion used to pin an all-null
      // `set_property`, a payload `validate_set_property` rejects for any
      // non-reserved key — the test pinned a call that could only ever fail in
      // production. The invariant it means to hold ("the old key does not
      // survive the rename") is unchanged; the mechanism is the one the
      // backend actually accepts.
      await waitFor(() => {
        expect(mockDeleteProperty).toHaveBeenCalledWith('BLOCK_1', 'estimate')
      })
      expect(setEditingKey).toHaveBeenCalledWith(null)
    })

    // #3275 (review finding 1) — `valueType` is `null` until the property
    // definition for THIS key has resolved. Committing in that window used to
    // run against whatever type the PREVIOUS key resolved to (e.g.
    // `Number('2026-09-15')` → NaN/garbage in `value_num`), so the commit path
    // must never write against a guessed type.
    //
    // #4009 narrowed WHEN that refusal fires: the commit now resolves the
    // definition for THIS key before deciding (see the `#4009` describe), so
    // the only remaining "no type in hand" case is a lookup that actually
    // failed. That case still refuses, for exactly #3275's reason.
    it('refuses to write when the targeted definition lookup fails', async () => {
      mockGetPropertyDef.mockRejectedValueOnce(new Error('ipc down'))
      const setEditingProp = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'deadline', value: '2026-08-01' },
            valueType: null,
            setEditingProp,
          })}
        />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: '2026-09-15' } })
      fireEvent.blur(input)

      await expectRefused('Failed to save property', '2026-09-15', setEditingProp)
      expect(mockSetProperty).not.toHaveBeenCalled()
    })

    // `boolean` renders the plain text input. It used to coerce anything that
    // isn't the literal 'true' to `value_bool: false`, discarding the user's
    // text: the inline path refuses the commit and says so, as it does for an
    // unparseable number.
    it('commits a boolean-typed inline edit through value_bool for the literal true/false', async () => {
      const setEditingProp = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'archived', value: 'false' },
            valueType: 'boolean',
            setEditingProp,
          })}
        />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: 'true' } })
      fireEvent.blur(input)

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_1', 'archived', {
          value_text: null,
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: true,
        })
      })
    })

    // #4010 (clear half) — an emptied chip on a USER-DEFINED key used to go
    // out as an all-null `set_property`, which `op.rs` rejects for a
    // non-reserved key (`SetProperty must have exactly 1 non-null value
    // field, found 0`), so the clear could never actually succeed. Clearing a
    // user-defined key is expressed as `delete_property` instead.
    it('clears a boolean-typed property by deleting it when the inline field is emptied', async () => {
      const setEditingProp = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'archived', value: 'true' },
            valueType: 'boolean',
            setEditingProp,
          })}
        />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: '' } })
      fireEvent.blur(input)

      await waitFor(() => {
        expect(mockDeleteProperty).toHaveBeenCalledWith('BLOCK_1', 'archived')
      })
      expect(mockSetProperty).not.toHaveBeenCalled()
      expect(mockToastError).not.toHaveBeenCalled()
    })

    it('refuses to coerce arbitrary text in a boolean chip to false', async () => {
      const setEditingProp = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'archived', value: 'true' },
            valueType: 'boolean',
            setEditingProp,
          })}
        />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: 'maybe' } })
      fireEvent.blur(input)

      await expectRefused('Not a yes or no: use true or false', 'maybe', setEditingProp)
      // The stored `value_bool: true` must survive: no write at all, rather
      // than a silent overwrite with `false`.
      expect(mockSetProperty).not.toHaveBeenCalled()
    })

    it('does not toast when an unresolved-type popup closes without an edit', async () => {
      const setEditingProp = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'deadline', value: '2026-08-01' },
            valueType: null,
            setEditingProp,
          })}
        />,
      )
      fireEvent.blur(screen.getByRole('textbox'))

      await waitFor(() => {
        expect(setEditingProp).toHaveBeenCalledWith(null)
      })
      expect(mockToastError).not.toHaveBeenCalled()
      expect(mockSetProperty).not.toHaveBeenCalled()
    })

    // When `getProperties` cannot produce the old
    // key's row (empty/stale cache, concurrent delete, key mismatch, IPC
    // failure) every `oldRow?.value_X ?? null` collapsed to null and the
    // rename wrote an ALL-NULL row under the new key, destroying the value.
    // The rename must abort and leave the original key untouched.
    it('aborts the rename when getProperties does not contain the old key', async () => {
      mockGetProperties.mockResolvedValue({ status: 'ok', data: [] })
      const setEditingKey = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingKey: { oldKey: 'effort', value: '2h' },
            setEditingKey,
          })}
        />,
      )
      const input = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.change(input, { target: { value: 'duration' } })
      await act(async () => {
        fireEvent.blur(input)
      })

      // Neither the new-key write NOR the old-key clear may run: the original
      // `effort` row survives untouched.
      expect(mockSetProperty).not.toHaveBeenCalled()
      await expectRefused('Failed to rename property', 'duration', setEditingKey)
    })

    it('says which signs a key takes while it is typed, and Enter keeps the field open', async () => {
      const setEditingKey = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({ editingKey: { oldKey: 'effort', value: '2h' }, setEditingKey })}
        />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: 'año' } })
      expect(input).toHaveAccessibleDescription(t('propertiesView.keySigns'))
      expect(input).toBeInvalid()
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(input).toHaveFocus()
      expect(mockGetProperties).not.toHaveBeenCalled()

      fireEvent.change(input, { target: { value: 'effort' } })
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(input).toBeValid()
    })

    it('takes a name beyond a to z the space has, and the one being renamed', () => {
      queryClient.setQueryData(propertyKeysQueryKey('SPACE_1'), ['Länge'])
      render(
        <BlockPropertyEditor {...makeProps({ editingKey: { oldKey: 'Größe', value: '5' } })} />,
      )
      const input = screen.getByRole('textbox')
      for (const [typed, refused] of [
        ['Größe', false],
        ['Höhe', true],
        ['La\u0308nge', false],
      ] as const) {
        fireEvent.change(input, { target: { value: typed } })
        expect(input.matches(':invalid, [aria-invalid="true"]')).toBe(refused)
      }
    })

    it('renames to a key with hyphens for the spaces typed', async () => {
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [{ key: 'effort', value_text: '2h' }],
      })
      render(
        <BlockPropertyEditor {...makeProps({ editingKey: { oldKey: 'effort', value: '2h' } })} />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: 'time spent' } })
      fireEvent.blur(input)

      await waitFor(() =>
        expect(mockSetProperty).toHaveBeenCalledWith(
          'BLOCK_1',
          'time-spent',
          expect.objectContaining({ value_text: '2h' }),
        ),
      )
      await waitFor(() => expect(mockDeleteProperty).toHaveBeenCalledWith('BLOCK_1', 'effort'))
    })

    it.each([
      ['Reading time', 'reading_time'],
      ['read-time', 'read-time'],
    ])('renames to %s as %s, the property of that name if there is one', async (typed, key) => {
      mockListPropertyDefs.mockResolvedValue({
        status: 'ok',
        data: {
          items: [{ key: 'reading_time' }, { key: 'read_time' }],
          next_cursor: null,
          has_more: false,
        },
      })
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [{ key: 'read_time', value_text: '2h' }],
      })
      const editingKey = { oldKey: 'read_time', value: '2h' }
      render(<BlockPropertyEditor {...makeProps({ editingKey })} />)
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: typed } })
      fireEvent.blur(input)

      await waitFor(() =>
        expect(mockSetProperty).toHaveBeenCalledWith(
          'BLOCK_1',
          key,
          expect.objectContaining({ value_text: '2h' }),
        ),
      )
    })

    it('aborts the rename when getProperties returns an error result', async () => {
      mockGetProperties.mockResolvedValue({ status: 'error', error: { kind: 'db' } })
      const setEditingKey = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingKey: { oldKey: 'effort', value: '2h' },
            setEditingKey,
          })}
        />,
      )
      const input = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.change(input, { target: { value: 'duration' } })
      fireEvent.blur(input)

      await expectRefused('Failed to rename property', 'duration', setEditingKey)
      expect(mockSetProperty).not.toHaveBeenCalled()
    })

    it('aborts the rename when getProperties rejects', async () => {
      mockGetProperties.mockRejectedValueOnce(new Error('ipc down'))
      const setEditingKey = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingKey: { oldKey: 'effort', value: '2h' },
            setEditingKey,
          })}
        />,
      )
      const input = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.change(input, { target: { value: 'duration' } })
      fireEvent.blur(input)

      await expectRefused('Failed to rename property', 'duration', setEditingKey)
      expect(mockSetProperty).not.toHaveBeenCalled()
    })

    it('carries the typed value_date column over on key rename instead of nulling it', async () => {
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [
          {
            key: 'deadline',
            value_text: null,
            value_num: null,
            value_date: '2026-09-15',
            value_ref: null,
            value_bool: null,
          },
        ],
      })
      const setEditingKey = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingKey: { oldKey: 'deadline', value: '2026-09-15' },
            setEditingKey,
          })}
        />,
      )
      const input = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.change(input, { target: { value: 'dueBy' } })
      fireEvent.blur(input)

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_1', 'dueBy', {
          value_text: null,
          value_num: null,
          value_date: '2026-09-15',
          value_ref: null,
          value_bool: null,
        })
      })
      expect(setEditingKey).toHaveBeenCalledWith(null)
    })
  })

  // The chip editor autofocuses and is designed to be typed into
  // immediately, so the user routinely finishes typing BEFORE the per-key
  // `getPropertyDef` lookup lands. #3275's abort was right not to write
  // against a type resolved for a different key, but it also threw the typed
  // text away. The commit now resolves the definition for THIS key itself,
  // so a late-arriving definition costs a moment, not the user's input.
  //
  // These tests are written around the ORDERING: the definition resolves only
  // after the blur. A test that awaited the lookup before typing would pass
  // against the broken code, because the race would already be over.
  describe('#4009 — late-resolving property definition', () => {
    it('commits the typed text once a late-resolving definition arrives', async () => {
      let resolveDef: (value: unknown) => void = () => {}
      mockGetPropertyDef.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveDef = resolve
        }),
      )
      const setEditingProp = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'estimate', value: '5' },
            // The lookup for `estimate` is still in flight — exactly the state
            // `usePropertyDefForEdit` is in for the first ~frame of the popup.
            valueType: null,
            setEditingProp,
          })}
        />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: '8' } })
      fireEvent.blur(input)

      // Still pending: nothing written yet, and — the point of the issue —
      // nothing thrown away either.
      expect(mockSetProperty).not.toHaveBeenCalled()

      // The definition lands only NOW, after the user has typed and blurred.
      await act(async () => {
        resolveDef({
          status: 'ok',
          data: { key: 'estimate', value_type: 'number', options: null, created_at: 'T' },
        })
      })

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_1', 'estimate', {
          value_text: null,
          value_num: 8,
          value_date: null,
          value_ref: null,
          value_bool: null,
        })
      })
      expect(mockToastError).not.toHaveBeenCalled()
      expect(setEditingProp).toHaveBeenCalledWith(null)
    })

    it('falls back to text when the late lookup MISSES, rather than discarding', async () => {
      let resolveDef: (value: unknown) => void = () => {}
      mockGetPropertyDef.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveDef = resolve
        }),
      )
      render(
        <BlockPropertyEditor
          {...makeProps({ editingProp: { key: 'effort', value: '2h' }, valueType: null })}
        />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: '4h' } })
      fireEvent.blur(input)
      await act(async () => {
        resolveDef({ status: 'ok', data: null })
      })

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_1', 'effort', {
          value_text: '4h',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        })
      })
      expect(mockToastError).not.toHaveBeenCalled()
    })

    // The other arm: a definition that resolved NORMALLY must still apply its
    // own type, straight from the prop and without a second lookup. Without
    // this, "tolerate a late definition" could be satisfied by ignoring the
    // resolved one and flattening everything into `value_text`.
    it('uses an already-resolved definition as-is, with no extra lookup', async () => {
      render(
        <BlockPropertyEditor
          {...makeProps({ editingProp: { key: 'estimate', value: '5' }, valueType: 'number' })}
        />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: '8' } })
      fireEvent.blur(input)

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_1', 'estimate', {
          value_text: null,
          value_num: 8,
          value_date: null,
          value_ref: null,
          value_bool: null,
        })
      })
      expect(mockGetPropertyDef).not.toHaveBeenCalled()
    })

    // A late-resolving `boolean` definition must still get the note-4
    // refusal, not a coerced `false`: deferring the type decision must not
    // skip the validation that hangs off it.
    it('still refuses arbitrary text on a boolean definition that resolves late', async () => {
      let resolveDef: (value: unknown) => void = () => {}
      mockGetPropertyDef.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveDef = resolve
        }),
      )
      render(
        <BlockPropertyEditor
          {...makeProps({ editingProp: { key: 'archived', value: 'true' }, valueType: null })}
        />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: 'maybe' } })
      fireEvent.blur(input)
      await act(async () => {
        resolveDef({
          status: 'ok',
          data: { key: 'archived', value_type: 'boolean', options: null, created_at: 'T' },
        })
      })

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Not a yes or no: use true or false',
      )
      expect(mockSetProperty).not.toHaveBeenCalled()
    })
  })

  // The tests immediately above queue a `mockGetPropertyDef`
  // `mockReturnValueOnce` for the late-resolving-definition race and rely on
  // the render they follow it with to consume it (via blur, on the
  // `valueType === null` path). This pair reproduces the failure mode
  // directly instead of trusting that every future edit to those tests keeps
  // consuming it: the first `it` queues a never-resolving promise and then
  // deliberately exercises the OTHER path — `valueType` already resolved —
  // so `getPropertyDef` is never called and the queued promise is never
  // consumed; the second `it` then does a late-resolving-definition render of
  // its own and must resolve against the freshly re-seeded default, not
  // inherit the leftover promise from its predecessor.
  //
  // With `beforeEach` reset back to a bare `vi.clearAllMocks()` (`#4040`'s
  // reported bug), the second test hangs on the first test's never-resolving
  // promise until `waitFor`'s ~1s default timeout — reproducing, at smaller
  // scale, the real ~8s cross-test failure the issue describes.
  describe('#4040 — a leftover mockGetPropertyDef queue', { shuffle: false }, () => {
    // One experiment in two halves, so never shuffled: the leftover queue must be
    // created before the test that must not inherit it. Out of order the second
    // fails, by the flag below, rather than pass without proving anything.
    let leftoverQueuedByPreviousTest = false

    it('queues a deferred lookup that this render never consumes', () => {
      // Modeled on a real regression shape: a lookup queued for the
      // late-resolving-definition race, but the render below takes the
      // ALREADY-resolved path (`valueType: 'text'`), which never calls
      // `getPropertyDef` at all — mirroring #4009's own "uses an
      // already-resolved definition as-is, with no extra lookup" case one
      // section up. The promise below is never even given a `resolve`.
      mockGetPropertyDef.mockReturnValueOnce(new Promise(() => {}))

      render(
        <BlockPropertyEditor
          {...makeProps({ editingProp: { key: 'effort', value: '2h' }, valueType: 'text' })}
        />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: '4h' } })
      fireEvent.blur(input)

      // Confirms the premise: the queued lookup really is unconsumed.
      expect(mockGetPropertyDef).not.toHaveBeenCalled()
      leftoverQueuedByPreviousTest = true
    })

    it('does not inherit the previous test leftover queue — resolves against the fresh default', async () => {
      // The ordering requirement, pinned (see the note above): without the
      // test before this one having queued an unconsumed promise, there is
      // nothing here for the reset to have to survive.
      expect(leftoverQueuedByPreviousTest).toBe(true)

      // A late-resolving-definition render of its own: this DOES call
      // `getPropertyDef` on blur. If the once-queue from the test above
      // survived the reset, this call would receive that never-resolving
      // promise instead of the re-seeded `{ status: 'ok', data: null }`
      // default, and the assertions below would time out rather than pass.
      render(
        <BlockPropertyEditor
          {...makeProps({ editingProp: { key: 'estimate', value: '5' }, valueType: null })}
        />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: '8' } })
      fireEvent.blur(input)

      await waitFor(
        () => {
          expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_1', 'estimate', {
            value_text: '8',
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          })
        },
        // Short on purpose: against the fresh default this resolves almost
        // immediately, and a leftover never-resolving promise must fail
        // (not merely go slow) well inside the file's default `waitFor`
        // budget, not paper over a hang with a long timeout.
        { timeout: 1000 },
      )
    })
  })

  // `set_property` never inserts a `property_definitions` row, so a
  // renamed key had no definition of its own: `getPropertyDef(newKey)` missed,
  // `valueType` fell back to `'text'`, and the NEXT inline edit re-flattened
  // the typed column that the rename had just carried over. The rename now
  // carries the DEFINITION alongside the value.
  //
  // The falsification is about the SECOND edit, and the definitions registry
  // below is stateful for exactly that reason: the second edit reads back
  // whatever the rename did (or did not) write.
  describe('#4010 — rename carries the property definition', () => {
    /**
     * Stand-in `property_definitions` table, mutated by `createPropertyDef`
     * and `deletePropertyDef`.
     *
     * `keysInUse` is the keys blocks of the space hold — what
     * `query_by_property` finds a holder for, and the same predicate
     * `delete_property_def_inner` COUNTs before refusing a delete. Modelling
     * both from one source keeps the fixture honest about the state note 4
     * describes: a declaration over an in-use key cannot be withdrawn.
     */
    function installDefinitionRegistry(
      seed: Array<{ key: string; value_type: string; options: string | null; multiple?: boolean }>,
      keysInUse: string[] = [],
    ): Map<
      string,
      { key: string; value_type: string; options: string | null; created_at: string }
    > {
      const defs = new Map(seed.map((d) => [d.key, { ...d, created_at: 'T' }]))
      mockGetPropertyDef.mockImplementation((_spaceId: string, key: string) =>
        Promise.resolve({ status: 'ok', data: defs.get(key) ?? null }),
      )
      // `create_property_def_inner` refuses every built-in key.
      mockCreatePropertyDef.mockImplementation(
        (_spaceId: string, key: string, valueType: string, options: string | null) => {
          if (NON_DELETABLE_PROPERTIES.has(key))
            return Promise.resolve({
              status: 'error',
              error: `property '${key}' is built in and cannot be changed`,
            })
          if (!defs.has(key))
            defs.set(key, { key, value_type: valueType, options, created_at: 'T' })
          return Promise.resolve({ status: 'ok', data: defs.get(key) })
        },
      )
      mockQueryByProperty.mockImplementation((request: { key: string }) =>
        Promise.resolve(
          keysInUse.includes(request.key)
            ? { status: 'ok', data: { ...NO_HOLDERS.data, items: [{ id: 'HOLDER' }] } }
            : NO_HOLDERS,
        ),
      )
      // `delete_property_def_inner` (`src-tauri/src/commands/properties.rs`):
      // refuses every builtin key outright, refuses while any
      // `block_properties` row references the key, and 404s an absent row.
      mockDeletePropertyDef.mockImplementation((_spaceId: string, key: string) => {
        if (NON_DELETABLE_PROPERTIES.has(key))
          return Promise.resolve({
            status: 'error',
            error: `property '${key}' is built in and cannot be changed`,
          })
        if (keysInUse.includes(key))
          return Promise.resolve({
            status: 'error',
            error: `Can't delete '${key}': 1 block(s) still use it. Remove the property from them first.`,
          })
        if (!defs.has(key))
          return Promise.resolve({ status: 'error', error: `property definition '${key}'` })
        defs.delete(key)
        return Promise.resolve({ status: 'ok', data: null })
      })
      return defs
    }

    it('keeps value_num on the SECOND edit of a renamed number property', async () => {
      installDefinitionRegistry([{ key: 'estimate', value_type: 'number', options: null }])
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [
          {
            key: 'estimate',
            value_text: null,
            value_num: 5,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        ],
      })

      // 1. Rename `estimate` → `effortPoints`.
      const { rerender } = render(
        <BlockPropertyEditor {...makeProps({ editingKey: { oldKey: 'estimate', value: '5' } })} />,
      )
      const keyInput = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.change(keyInput, { target: { value: 'effortPoints' } })
      await act(async () => {
        fireEvent.blur(keyInput)
      })
      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith(
          'BLOCK_1',
          'effortPoints',
          expect.objectContaining({ value_num: 5 }),
        )
      })
      mockSetProperty.mockClear()

      // 2. Open the renamed chip and edit it again. `valueType` is null
      //    because the popup's own per-key lookup has not landed yet — the
      //    commit resolves `effortPoints` against the registry, which is
      //    where the missing definition row bites.
      rerender(
        <BlockPropertyEditor
          {...makeProps({ editingProp: { key: 'effortPoints', value: '5' }, valueType: null })}
        />,
      )
      const valueInput = screen.getByRole('textbox')
      fireEvent.change(valueInput, { target: { value: '8' } })
      await act(async () => {
        fireEvent.blur(valueInput)
      })

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_1', 'effortPoints', {
          value_text: null,
          value_num: 8,
          value_date: null,
          value_ref: null,
          value_bool: null,
        })
      })
    })

    it('creates the new key definition BEFORE writing the carried value', async () => {
      installDefinitionRegistry([{ key: 'deadline', value_type: 'date', options: null }])
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [
          {
            key: 'deadline',
            value_text: null,
            value_num: null,
            value_date: '2026-09-15',
            value_ref: null,
            value_bool: null,
          },
        ],
      })
      const order: string[] = []
      mockCreatePropertyDef.mockImplementation(() => {
        order.push('createPropertyDef')
        return Promise.resolve({ status: 'ok', data: null })
      })
      mockSetProperty.mockImplementation((...args: unknown[]) => {
        order.push('setProperty')
        // Delegate, so ordering instrumentation does not quietly re-open the
        // permissive fixture this suite used to rely on.
        return defaultSetProperty(...args)
      })

      render(
        <BlockPropertyEditor
          {...makeProps({ editingKey: { oldKey: 'deadline', value: '2026-09-15' } })}
        />,
      )
      const keyInput = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.change(keyInput, { target: { value: 'dueBy' } })
      await act(async () => {
        fireEvent.blur(keyInput)
      })

      await waitFor(() => {
        expect(mockCreatePropertyDef).toHaveBeenCalledWith(
          'SPACE_1',
          'dueBy',
          'date',
          null,
          null,
          null,
        )
      })
      // The engine validates the payload shape against the definition row, so
      // the definition has to exist before the typed write lands.
      expect(order[0]).toBe('createPropertyDef')
    })

    // The other arm: a property with NO definition of its own is genuinely
    // untyped, and must stay that way. The rename may carry a definition, not
    // invent one — otherwise "keeps its type" would be satisfied by declaring
    // a type for every key that ever gets renamed.
    it('invents no definition for an untyped property, which still flattens to value_text', async () => {
      installDefinitionRegistry([])
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [
          {
            key: 'note',
            value_text: 'hi',
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        ],
      })

      const { rerender } = render(
        <BlockPropertyEditor {...makeProps({ editingKey: { oldKey: 'note', value: 'hi' } })} />,
      )
      const keyInput = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.change(keyInput, { target: { value: 'remark' } })
      await act(async () => {
        fireEvent.blur(keyInput)
      })
      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith(
          'BLOCK_1',
          'remark',
          expect.objectContaining({ value_text: 'hi' }),
        )
      })
      expect(mockCreatePropertyDef).not.toHaveBeenCalled()
      mockSetProperty.mockClear()

      rerender(
        <BlockPropertyEditor
          {...makeProps({ editingProp: { key: 'remark', value: 'hi' }, valueType: null })}
        />,
      )
      const valueInput = screen.getByRole('textbox')
      fireEvent.change(valueInput, { target: { value: 'bye' } })
      await act(async () => {
        fireEvent.blur(valueInput)
      })

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_1', 'remark', {
          value_text: 'bye',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        })
      })
    })

    // Drift guard: if the old key's declared type disagrees with the column
    // actually being carried, copying the declaration would make the engine
    // reject the very write the rename is trying to perform. Skip the copy
    // and let the rename succeed exactly as it does today.
    it('skips the definition copy when the declared type contradicts the carried column', async () => {
      installDefinitionRegistry([{ key: 'estimate', value_type: 'number', options: null }])
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [
          {
            key: 'estimate',
            value_text: 'about five',
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        ],
      })
      render(
        <BlockPropertyEditor
          {...makeProps({ editingKey: { oldKey: 'estimate', value: 'about five' } })}
        />,
      )
      const keyInput = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.change(keyInput, { target: { value: 'effortPoints' } })
      await act(async () => {
        fireEvent.blur(keyInput)
      })

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith(
          'BLOCK_1',
          'effortPoints',
          expect.objectContaining({ value_text: 'about five' }),
        )
      })
      expect(mockCreatePropertyDef).not.toHaveBeenCalled()
    })

    // Adversarial review — the END-TO-END rename, against a `set_property`
    // fixture that enforces `validate_set_property`'s payload rules.
    //
    // The rename writes the new key and then CLEARS the old one, and that
    // clear went out as an all-null `set_property` — a payload the engine
    // accepts only for the four reserved keys. For an ordinary user key it is
    // rejected ("found 0"), `unwrap` throws, and the whole rename ends in
    // `property.renameFailed` with the old chip still on the block. Every test
    // here passed anyway, because the fixture said yes to everything.
    it('renames a user-defined key end to end, with no failure toast', async () => {
      installDefinitionRegistry([{ key: 'estimate', value_type: 'number', options: null }])
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [
          {
            key: 'estimate',
            value_text: null,
            value_num: 5,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        ],
      })

      render(
        <BlockPropertyEditor {...makeProps({ editingKey: { oldKey: 'estimate', value: '5' } })} />,
      )
      const keyInput = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.change(keyInput, { target: { value: 'effortPoints' } })
      await act(async () => {
        fireEvent.blur(keyInput)
      })

      // The value lands on the new key...
      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith(
          'BLOCK_1',
          'effortPoints',
          expect.objectContaining({ value_num: 5 }),
        )
      })
      // ...the old key is removed the only way a user key CAN be removed...
      expect(mockDeleteProperty).toHaveBeenCalledWith('BLOCK_1', 'estimate')
      // ...never through the all-null payload the engine refuses for it...
      expect(mockSetProperty).not.toHaveBeenCalledWith('BLOCK_1', 'estimate', expect.anything())
      // ...and the user sees no failure.
      expect(mockToastError).not.toHaveBeenCalled()
    })

    // A list is taken only by a key declared to hold several values:
    // the rename declares the new key so and writes the items, or the write
    // is refused and the old key's list stays where it was.
    it('renames a key holding a list, carrying the items and the flag', async () => {
      installDefinitionRegistry([
        { key: 'stages', value_type: 'select', options: '["a","b"]', multiple: true },
      ])
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [
          {
            key: 'stages',
            value_text: null,
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
            value_list: ['a', 'b'],
          },
        ],
      })

      render(
        <BlockPropertyEditor {...makeProps({ editingKey: { oldKey: 'stages', value: 'a, b' } })} />,
      )
      const keyInput = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.change(keyInput, { target: { value: 'phases' } })
      await act(async () => {
        fireEvent.blur(keyInput)
      })

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_1', 'phases', {
          value_text: null,
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
          value_list: ['a', 'b'],
        })
      })
      expect(mockCreatePropertyDef).toHaveBeenCalledWith(
        expect.any(String),
        'phases',
        'select',
        '["a","b"]',
        true,
        null,
      )
      expect(mockDeleteProperty).toHaveBeenCalledWith('BLOCK_1', 'stages')
      expect(mockToastError).not.toHaveBeenCalled()
    })

    // The repeat rule's end date is a chip too; `delete_property` removes it.
    it('renames a repeat-until chip, removing the old key by deleting it', async () => {
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [
          {
            key: 'repeat-until',
            value_text: null,
            value_num: null,
            value_date: '2026-12-31',
            value_ref: null,
            value_bool: null,
          },
        ],
      })

      render(
        <BlockPropertyEditor
          {...makeProps({ editingKey: { oldKey: 'repeat-until', value: '2026-12-31' } })}
        />,
      )
      const keyInput = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.change(keyInput, { target: { value: 'ends' } })
      await act(async () => {
        fireEvent.blur(keyInput)
      })

      await waitFor(() => {
        expect(mockDeleteProperty).toHaveBeenCalledWith('BLOCK_1', 'repeat-until')
      })
      expect(mockSetProperty).not.toHaveBeenCalledWith('BLOCK_1', 'repeat-until', expect.anything())
      expect(mockToastError).not.toHaveBeenCalled()
    })

    // The other arm: the fixture must still be able to FAIL a rename, or the
    // test above would pass against a mock that simply says yes again.
    it('says the failure when the carried write is genuinely rejected', async () => {
      installDefinitionRegistry([])
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [
          {
            // Whitespace-only `value_text` — rejected by name
            // (`set_property.value_text.empty`), exactly as the backend does.
            key: 'note',
            value_text: '   ',
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        ],
      })

      render(<BlockPropertyEditor {...makeProps({ editingKey: { oldKey: 'note', value: ' ' } })} />)
      const keyInput = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.change(keyInput, { target: { value: 'remark' } })
      await act(async () => {
        fireEvent.blur(keyInput)
      })

      expect(await screen.findByRole('alert')).toHaveTextContent('Failed to rename property')
      // The carried write failed, so the old key must SURVIVE — a rename that
      // could not write the new key must not delete the original.
      expect(mockDeleteProperty).not.toHaveBeenCalled()
    })

    // Adversarial review — renaming ONTO a column-backed key (`due_date` &
    // co., `space`) cannot succeed: those live in a `blocks` column and the
    // engine rejects the carried payload's shape. `create_property_def` has no
    // reserved-key guard of its own, so without an explicit skip the failed
    // rename would still persist a bogus global declaration ("due_date is a
    // number"), which the drawer and Properties tab then render against.
    it('declares nothing when the rename target is a column-backed key', async () => {
      installDefinitionRegistry([{ key: 'estimate', value_type: 'number', options: null }])
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [
          {
            key: 'estimate',
            value_text: null,
            value_num: 5,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        ],
      })
      render(
        <BlockPropertyEditor {...makeProps({ editingKey: { oldKey: 'estimate', value: '5' } })} />,
      )
      const keyInput = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.change(keyInput, { target: { value: 'due_date' } })
      await act(async () => {
        fireEvent.blur(keyInput)
      })

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith(
          'BLOCK_1',
          'due_date',
          expect.objectContaining({ value_num: 5 }),
        )
      })
      expect(mockCreatePropertyDef).not.toHaveBeenCalled()
    })

    // A failed definition copy must not fail the rename: the value carry is
    // the part that matters, and it worked before definitions were carried
    // at all.
    it('completes the rename even when the definition copy fails', async () => {
      installDefinitionRegistry([{ key: 'estimate', value_type: 'number', options: null }])
      mockCreatePropertyDef.mockRejectedValue(new Error('def write failed'))
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [
          {
            key: 'estimate',
            value_text: null,
            value_num: 5,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        ],
      })
      render(
        <BlockPropertyEditor {...makeProps({ editingKey: { oldKey: 'estimate', value: '5' } })} />,
      )
      const keyInput = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.change(keyInput, { target: { value: 'effortPoints' } })
      await act(async () => {
        fireEvent.blur(keyInput)
      })

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith(
          'BLOCK_1',
          'effortPoints',
          expect.objectContaining({ value_num: 5 }),
        )
      })
      expect(mockToastError).not.toHaveBeenCalled()
    })

    // #4041 review notes 3 + 4 — the declaration is written BEFORE the value
    // (the engine validates the payload against it), so a value write that
    // then fails for any other reason used to leave a GLOBAL
    // `property_definitions` row behind for a rename that never happened.
    describe('#4041 — a failed rename leaves no declaration behind', () => {
      /** A block-level rejection the payload rules cannot see. */
      const softDeleted = { status: 'error', error: "block 'BLOCK_1' has been soft-deleted" }

      function seedNumberRow() {
        mockGetProperties.mockResolvedValue({
          status: 'ok',
          data: [
            {
              key: 'estimate',
              value_text: null,
              value_num: 5,
              value_date: null,
              value_ref: null,
              value_bool: null,
            },
          ],
        })
      }

      it('withdraws the declaration when the carried value write fails', async () => {
        const defs = installDefinitionRegistry([
          { key: 'estimate', value_type: 'number', options: null },
        ])
        seedNumberRow()
        // Fails only for the NEW key, and for a reason `validate_set_property`
        // cannot express — the block was soft-deleted between the definition
        // copy and the value write.
        mockSetProperty.mockImplementation((...args: unknown[]) => {
          const [, key] = args as [string, string]
          return key === 'effortPoints' ? Promise.resolve(softDeleted) : defaultSetProperty(...args)
        })

        render(
          <BlockPropertyEditor
            {...makeProps({ editingKey: { oldKey: 'estimate', value: '5' } })}
          />,
        )
        const keyInput = document.querySelector('.property-key-editor input') as HTMLInputElement
        fireEvent.change(keyInput, { target: { value: 'effortPoints' } })
        await act(async () => {
          fireEvent.blur(keyInput)
        })

        expect(await screen.findByRole('alert')).toHaveTextContent('Failed to rename property')
        // The copy did happen — this is not passing by never declaring.
        expect(mockCreatePropertyDef).toHaveBeenCalledWith(
          'SPACE_1',
          'effortPoints',
          'number',
          null,
          null,
          null,
        )
        // ...and nothing survives the rename that did not happen. `defs` is
        // the registry itself, so this fails if the withdrawal is merely
        // ATTEMPTED and refused.
        expect(defs.has('effortPoints')).toBe(false)
        // The original property is untouched.
        expect(defs.get('estimate')?.value_type).toBe('number')
        expect(mockDeleteProperty).not.toHaveBeenCalled()
      })

      // The other arm: the fix must not pass by never creating a declaration,
      // or by deleting one on the happy path.
      it('keeps the declaration when the rename succeeds', async () => {
        const defs = installDefinitionRegistry([
          { key: 'estimate', value_type: 'number', options: null },
        ])
        seedNumberRow()

        render(
          <BlockPropertyEditor
            {...makeProps({ editingKey: { oldKey: 'estimate', value: '5' } })}
          />,
        )
        const keyInput = document.querySelector('.property-key-editor input') as HTMLInputElement
        fireEvent.change(keyInput, { target: { value: 'effortPoints' } })
        await act(async () => {
          fireEvent.blur(keyInput)
        })

        await waitFor(() => {
          expect(mockDeleteProperty).toHaveBeenCalledWith('BLOCK_1', 'estimate')
        })
        expect(defs.get('effortPoints')).toMatchObject({ value_type: 'number', options: null })
        expect(mockDeletePropertyDef).not.toHaveBeenCalled()
        expect(mockToastError).not.toHaveBeenCalled()
      })

      // Note 4's un-exitable state: `delete_property_def_inner` refuses while
      // ANY `block_properties` row references the key, so a declaration
      // written over a key other blocks already use could never be withdrawn
      // — not by the code below, and not by the user from the Properties tab.
      // The only remedy is not to write it: the rename still carries the
      // VALUE, and the new key stays undeclared exactly as it was before
      // #4010 carried definitions at all.
      it('declares nothing when other blocks already hold values under the new key', async () => {
        const defs = installDefinitionRegistry(
          [{ key: 'estimate', value_type: 'number', options: null }],
          // `status` is in use elsewhere as free text and undeclared.
          ['estimate', 'status'],
        )
        seedNumberRow()

        render(
          <BlockPropertyEditor
            {...makeProps({ editingKey: { oldKey: 'estimate', value: '5' } })}
          />,
        )
        const keyInput = document.querySelector('.property-key-editor input') as HTMLInputElement
        fireEvent.change(keyInput, { target: { value: 'status' } })
        await act(async () => {
          fireEvent.blur(keyInput)
        })

        // The rename itself still goes through, value intact.
        await waitFor(() => {
          expect(mockSetProperty).toHaveBeenCalledWith(
            'BLOCK_1',
            'status',
            expect.objectContaining({ value_num: 5 }),
          )
        })
        expect(mockCreatePropertyDef).not.toHaveBeenCalled()
        expect(defs.has('status')).toBe(false)
        expect(mockToastError).not.toHaveBeenCalled()
      })

      // `create_property_def` has no builtin guard, but
      // `delete_property_def_inner` refuses every builtin outright, so a
      // declaration written for one is unremovable the instant it lands —
      // whether or not the value write then fails. `repeat` is reachable:
      // it is NOT column-backed, so the existing guard did not cover it, and
      // `set_property_inner` rejects a malformed rule at the boundary.
      it('declares nothing when the rename target is a builtin lifecycle key', async () => {
        const defs = installDefinitionRegistry([{ key: 'note', value_type: 'text', options: null }])
        mockGetProperties.mockResolvedValue({
          status: 'ok',
          data: [
            {
              key: 'note',
              value_text: 'every other tuesday-ish',
              value_num: null,
              value_date: null,
              value_ref: null,
              value_bool: null,
            },
          ],
        })
        mockSetProperty.mockImplementation((...args: unknown[]) => {
          const [, key] = args as [string, string]
          return key === 'repeat'
            ? Promise.resolve({ status: 'error', error: 'invalid repeat rule' })
            : defaultSetProperty(...args)
        })

        render(
          <BlockPropertyEditor
            {...makeProps({ editingKey: { oldKey: 'note', value: 'every other tuesday-ish' } })}
          />,
        )
        const keyInput = document.querySelector('.property-key-editor input') as HTMLInputElement
        fireEvent.change(keyInput, { target: { value: 'repeat' } })
        await act(async () => {
          fireEvent.blur(keyInput)
        })

        expect(await screen.findByRole('alert')).toHaveTextContent('Failed to rename property')
        expect(mockCreatePropertyDef).not.toHaveBeenCalled()
        expect(defs.has('repeat')).toBe(false)
      })

      // A declaration the user made earlier is not this rename's to remove:
      // `create_property_def` is INSERT OR IGNORE, so renaming onto an
      // already-declared key never creates anything, and the failure path
      // must not delete what it did not write.
      it('never withdraws a declaration that already existed', async () => {
        const defs = installDefinitionRegistry([
          { key: 'estimate', value_type: 'number', options: null },
          { key: 'effortPoints', value_type: 'number', options: null },
        ])
        seedNumberRow()
        mockSetProperty.mockImplementation((...args: unknown[]) => {
          const [, key] = args as [string, string]
          return key === 'effortPoints' ? Promise.resolve(softDeleted) : defaultSetProperty(...args)
        })

        render(
          <BlockPropertyEditor
            {...makeProps({ editingKey: { oldKey: 'estimate', value: '5' } })}
          />,
        )
        const keyInput = document.querySelector('.property-key-editor input') as HTMLInputElement
        fireEvent.change(keyInput, { target: { value: 'effortPoints' } })
        await act(async () => {
          fireEvent.blur(keyInput)
        })

        expect(await screen.findByRole('alert')).toHaveTextContent('Failed to rename property')
        expect(mockCreatePropertyDef).not.toHaveBeenCalled()
        expect(mockDeletePropertyDef).not.toHaveBeenCalled()
        expect(defs.has('effortPoints')).toBe(true)
      })
    })
  })

  // #4010 (clear half) — `buildPropertyParams` sends `''` through for a text
  // property and `null` for every other type, and `op.rs` rejects both for a
  // non-reserved key (`set_property.value_text.empty` / "found 0"). So an
  // inline chip on a user-defined key could not be cleared AT ALL: the user
  // got `property.saveFailed` whatever they did.
  describe('#4010 — clearing an inline chip', () => {
    it('deletes the property when a user-defined text chip is emptied', async () => {
      const setEditingProp = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'effort', value: '2h' },
            valueType: 'text',
            setEditingProp,
          })}
        />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: '' } })
      fireEvent.blur(input)

      await waitFor(() => {
        expect(mockDeleteProperty).toHaveBeenCalledWith('BLOCK_1', 'effort')
      })
      // The rejected empty-string write must be gone, not merely tolerated.
      expect(mockSetProperty).not.toHaveBeenCalled()
      expect(mockToastError).not.toHaveBeenCalled()
      expect(setEditingProp).toHaveBeenCalledWith(null)
    })

    // The repeat rule's end conditions are chips, and `delete_property`
    // removes them; the all-null write is refused for them as for any key
    // that is not reserved.
    it.each([
      ['repeat-until', '2026-12-31', 'date'],
      ['repeat-count', '3', 'number'],
    ] as const)('clears a %s chip by deleting it', async (key, value, valueType) => {
      render(<BlockPropertyEditor {...makeProps({ editingProp: { key, value }, valueType })} />)
      if (valueType === 'date') {
        fireEvent.click(await screen.findByRole('button', { name: t('dateChip.clear') }))
      } else {
        const input = screen.getByRole('textbox')
        fireEvent.change(input, { target: { value: '' } })
        fireEvent.blur(input)
      }

      await waitFor(() => {
        expect(mockDeleteProperty).toHaveBeenCalledWith('BLOCK_1', key)
      })
      expect(mockSetProperty).not.toHaveBeenCalled()
      expect(mockToastError).not.toHaveBeenCalled()
    })

    it('surfaces a failed clear instead of silently closing', async () => {
      mockDeleteProperty.mockRejectedValueOnce(new Error('nope'))
      render(
        <BlockPropertyEditor
          {...makeProps({ editingProp: { key: 'effort', value: '2h' }, valueType: 'text' })}
        />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: '' } })
      fireEvent.blur(input)

      expect(await screen.findByRole('alert')).toHaveTextContent('Failed to save property')
    })
  })

  // ── portal + floating-ui ─────────────────────────────────────
  describe('portal rendering', () => {
    it('renders the value popup as a portal in document.body, not inside the trigger tree', () => {
      const { container } = render(
        <BlockPropertyEditor {...makeProps({ editingProp: { key: 'effort', value: '2h' } })} />,
      )
      const popup = document.querySelector('[role="dialog"]')
      expect(popup).toBeInTheDocument()
      expect(popup).toHaveAttribute('data-editor-portal')
      // The popup must NOT live inside the rendered React subtree — that's
      // The whole point of (escapes overflow:hidden ancestors).
      expect(container.contains(popup)).toBe(false)
      expect(popup?.parentElement).toBe(document.body)
    })

    // This is a custom floating-UI portal, not a Radix
    // PopoverContent, so the Radix `max-w-[calc(100vw-2rem)]` baseline does
    // not apply. The inner ref-picker fieldset is hard-coded `w-56` and
    // would clip on a 360 px phone without an explicit viewport cap on the
    // outer portal.
    it('value popup portal carries max-w-[calc(100vw-2rem)] viewport constraint', () => {
      render(
        <BlockPropertyEditor {...makeProps({ editingProp: { key: 'effort', value: '2h' } })} />,
      )
      const popup = document.querySelector('[data-editor-portal]') as HTMLElement
      expect(popup).toBeInTheDocument()
      expect(popup.className).toContain('max-w-[calc(100vw-2rem)]')
    })

    it('renders the key-rename popup as a portal with property-key-editor + data-editor-portal', () => {
      const { container } = render(
        <BlockPropertyEditor {...makeProps({ editingKey: { oldKey: 'effort', value: '2h' } })} />,
      )
      const popup = document.querySelector('.property-key-editor')
      expect(popup).toBeInTheDocument()
      expect(popup).toHaveAttribute('data-editor-portal')
      expect(container.contains(popup)).toBe(false)
      expect(popup?.parentElement).toBe(document.body)
    })

    it('calls computePosition + autoUpdate when the value popup mounts', async () => {
      render(
        <BlockPropertyEditor {...makeProps({ editingProp: { key: 'effort', value: '2h' } })} />,
      )
      await waitFor(() => {
        expect(autoUpdate).toHaveBeenCalledWith(
          expect.any(HTMLElement),
          expect.any(HTMLElement),
          expect.any(Function),
        )
        expect(computePosition).toHaveBeenCalledWith(
          expect.any(HTMLElement),
          expect.any(HTMLElement),
          expect.objectContaining({ placement: 'bottom-start' }),
        )
      })
    })

    // This file resets its mocks one by one (no
    // `clearAllMocks()`, which cannot drain a `...Once` queue), so a mock
    // left off that list keeps its call history for the WHOLE file. The
    // middleware stubs are the ones nothing asserted on, which is exactly how
    // such a leak stays invisible until some future test does assert on them
    // and fails for a reason nothing in it explains. Pin the reset itself.
    it('starts each test with a clean middleware call history', async () => {
      expect(flip).not.toHaveBeenCalled()
      expect(shift).not.toHaveBeenCalled()
      expect(offset).not.toHaveBeenCalled()

      render(
        <BlockPropertyEditor {...makeProps({ editingProp: { key: 'effort', value: '2h' } })} />,
      )
      await waitFor(() => {
        expect(computePosition).toHaveBeenCalled()
      })

      // Confirms the premise: a popup render really does call all three, so
      // the "clean" assertions above are about a history that would otherwise
      // have been non-empty — the popup tests above this one render too.
      expect(flip).toHaveBeenCalledTimes(1)
      expect(shift).toHaveBeenCalledTimes(1)
      expect(offset).toHaveBeenCalledTimes(1)
    })

    it('recomputes position on window resize', async () => {
      render(
        <BlockPropertyEditor {...makeProps({ editingProp: { key: 'effort', value: '2h' } })} />,
      )
      await waitFor(() => {
        expect(computePosition).toHaveBeenCalledWith(
          expect.any(HTMLElement),
          expect.any(HTMLElement),
          expect.objectContaining({ placement: 'bottom-start' }),
        )
      })
      vi.mocked(computePosition).mockClear()
      fireEvent(window, new Event('resize'))
      await waitFor(() => {
        expect(computePosition).toHaveBeenCalledWith(
          expect.any(HTMLElement),
          expect.any(HTMLElement),
          expect.objectContaining({ placement: 'bottom-start' }),
        )
      })
    })

    it('keeps the side it opened on, and its opened height above the chip', async () => {
      vi.mocked(computePosition).mockResolvedValueOnce({
        ...defaultComputePositionResult(),
        placement: 'top-start',
      })
      render(
        <BlockPropertyEditor {...makeProps({ editingProp: { key: 'effort', value: '2h' } })} />,
      )
      const popup = screen.getByRole('dialog')
      await waitFor(() => {
        expect(popup.style.minHeight).toBe(`${popup.offsetHeight}px`)
      })
      vi.mocked(computePosition).mockClear()
      vi.mocked(flip).mockClear()
      fireEvent(window, new Event('resize'))
      await waitFor(() => {
        expect(computePosition).toHaveBeenCalledWith(
          expect.any(HTMLElement),
          expect.any(HTMLElement),
          expect.objectContaining({ placement: 'top-start' }),
        )
      })
      expect(flip).not.toHaveBeenCalled()
    })

    it('cleans up the portal when editingProp returns to null', () => {
      const { rerender } = render(
        <BlockPropertyEditor {...makeProps({ editingProp: { key: 'effort', value: '2h' } })} />,
      )
      expect(document.querySelector('[data-editor-portal]')).toBeInTheDocument()
      rerender(<BlockPropertyEditor {...makeProps({ editingProp: null })} />)
      expect(document.querySelector('[data-editor-portal]')).not.toBeInTheDocument()
    })

    it('logs a warning when computePosition rejects (stale state lifecycle)', async () => {
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      const err = new Error('computePosition boom')
      vi.mocked(computePosition).mockRejectedValueOnce(err)

      render(
        <BlockPropertyEditor {...makeProps({ editingProp: { key: 'effort', value: '2h' } })} />,
      )

      await waitFor(() => {
        expect(warnSpy).toHaveBeenCalledWith(
          'BlockPropertyEditor',
          'value popup computePosition failed',
          { key: 'effort' },
          err,
        )
      })
      warnSpy.mockRestore()
    })

    it('logs a warning when the anchor is detached while the popup is open', async () => {
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})

      render(
        <BlockPropertyEditor {...makeProps({ editingProp: { key: 'effort', value: '2h' } })} />,
      )
      await waitFor(() => {
        expect(autoUpdate).toHaveBeenCalledWith(
          expect.any(HTMLElement),
          expect.any(HTMLElement),
          expect.any(Function),
        )
      })

      // Pull the update callback handed to autoUpdate, simulate the anchor
      // being torn out of the document tree, then invoke it manually — this
      // is the desync `update()` guards against (mirrors
      // `suggestion-renderer.ts:onUpdate`). We override `isConnected` rather
      // than calling `.remove()` so React's reconciliation can still unmount
      // the element cleanly during test teardown.
      const calls = vi.mocked(autoUpdate).mock.calls
      const lastCall = calls.at(-1)
      expect(lastCall).toBeDefined()
      const update = lastCall?.[2] as () => void
      const anchor = document.querySelector(
        '[data-testid="block-property-editor-anchor"]',
      ) as HTMLElement | null
      expect(anchor).toBeInTheDocument()
      Object.defineProperty(anchor, 'isConnected', { configurable: true, get: () => false })

      warnSpy.mockClear()
      update()

      expect(warnSpy).toHaveBeenCalledWith(
        'BlockPropertyEditor',
        'anchor unmounted while value popup open',
        expect.objectContaining({ key: 'effort' }),
      )
      warnSpy.mockRestore()
    })

    it('dismisses the value popup on outside click', async () => {
      const setEditingProp = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'effort', value: '2h' },
            setEditingProp,
          })}
        />,
      )

      // Wait for the deferred (rAF) registration of the outside-click handler.
      await waitFor(() => {
        expect(document.querySelector('[role="dialog"]')).toBeInTheDocument()
      })

      // Click on document.body (outside both the popup and the anchor).
      fireEvent.pointerDown(document.body)
      expect(setEditingProp).toHaveBeenCalledWith(null)
    })

    // The browser sends the outside click's pointerdown before it blurs the
    // field, and React hears no blur from a field it is removing.
    it.each([
      {
        what: 'a typed value',
        props: { editingProp: { key: 'effort', value: '2h' } },
        act: () => {
          fireEvent.change(screen.getByRole('textbox'), { target: { value: '4h' } })
          fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
        },
        seqs: [1],
      },
      {
        what: 'an emptied value',
        props: { editingProp: { key: 'effort', value: '2h' } },
        act: () => {
          fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } })
          fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
        },
        seqs: [2],
      },
      {
        what: 'a picked option',
        props: { editingProp: { key: 'size', value: 'S' }, selectOptions: ['S', 'L'] },
        act: () => fireEvent.click(screen.getByRole('option', { name: 'L' })),
        seqs: [1],
      },
      {
        what: 'a picked page',
        props: {
          editingProp: { key: 'owner', value: '' },
          valueType: 'ref',
          isRefProp: true,
          refPages: [{ id: 'P2', content: 'Projects' }],
        },
        act: async () => fireEvent.click(await screen.findByRole('button', { name: 'Projects' })),
        seqs: [1],
      },
      {
        what: 'a new name, with the old one’s removal',
        props: { editingKey: { oldKey: 'effort', value: '2h' } },
        act: () => {
          fireEvent.change(screen.getByRole('textbox'), { target: { value: 'duration' } })
          fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
        },
        seqs: [1, 2],
      },
    ])('makes $what one step of undo, which waits for it', async ({ props, act: press, seqs }) => {
      useUndoStore.setState({ pages: new Map() })
      const written = (seq: number) => ({
        status: 'ok',
        data: { op_refs: [{ device_id: 'D', seq }] },
      })
      let held = false
      mockSetProperty.mockImplementation(async () => {
        held = allUndoHolds().length > 0
        return written(1) as never
      })
      mockDeleteProperty.mockImplementation(async () => {
        held = allUndoHolds().length > 0
        return written(2)
      })
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [{ key: 'effort', value_text: '2h' }],
      })
      const store = createPageBlockStore('PAGE_1')
      render(
        <PageBlockContext.Provider value={store}>
          <BlockPropertyEditor {...makeProps(props as Partial<BlockPropertyEditorProps>)} />
        </PageBlockContext.Provider>,
      )
      await act(async () => press())

      const steps = () =>
        useUndoStore
          .getState()
          .pages.get('PAGE_1')
          ?.undoStack.map(({ refs }) => refs?.map(({ seq }) => seq))
      await waitFor(() => expect(steps()).toEqual([seqs]))
      expect(held).toBe(true)
      expect(allUndoHolds()).toEqual([])
    })

    it('saves a typed value on an outside click, and closes once the save answers', async () => {
      let answer: (value: Awaited<ReturnType<typeof defaultSetProperty>>) => void = () => {}
      mockSetProperty.mockImplementation(
        () =>
          new Promise((resolve) => {
            answer = resolve
          }),
      )
      const setEditingProp = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({ editingProp: { key: 'effort', value: '2h' }, setEditingProp })}
        />,
      )
      fireEvent.change(screen.getByRole('textbox'), { target: { value: '4h' } })

      fireEvent.pointerDown(document.body)

      expect(mockSetProperty).toHaveBeenCalledExactlyOnceWith(
        'BLOCK_1',
        'effort',
        expect.objectContaining({ value_text: '4h' }),
      )
      // Page mode reads the chips on a close: one before the write would show the old value.
      expect(setEditingProp).not.toHaveBeenCalled()
      await act(async () => answer({ status: 'ok', data: { op_refs: [] } as never }))
      expect(setEditingProp).toHaveBeenCalledExactlyOnceWith(null)
    })

    it.each([
      {
        what: 'value',
        first: { editingProp: { key: 'effort', value: '2h' } },
        other: { editingProp: { key: 'room', value: 'A1' } },
      },
      {
        what: 'choice',
        first: { editingProp: { key: 'effort', value: '2h' }, selectOptions: ['typed'] },
        other: { editingProp: { key: 'room', value: 'A1' } },
      },
      {
        what: 'page',
        first: {
          editingProp: { key: 'effort', value: '2h' },
          isRefProp: true,
          refPages: [makeBlock({ id: 'PAGE_1', content: 'typed' })],
        },
        other: { editingProp: { key: 'room', value: 'A1' } },
      },
      {
        what: 'key',
        first: { editingKey: { oldKey: 'effort', value: '2h' } },
        other: { editingKey: { oldKey: 'room', value: 'A1' } },
      },
    ])('a $what saved after another chip was opened leaves that one open', async (chip) => {
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [
          {
            key: 'effort',
            value_text: '2h',
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        ],
      })
      let answer: (value: Awaited<ReturnType<typeof defaultSetProperty>>) => void = () => {}
      mockSetProperty.mockImplementation(
        () =>
          new Promise((resolve) => {
            answer = resolve
          }),
      )
      const close = vi.fn()
      const props = { setEditingProp: close, setEditingKey: close }
      const { rerender } = render(
        <BlockPropertyEditor {...makeProps({ ...props, ...chip.first })} />,
      )
      const choice =
        'isRefProp' in chip.first ? await screen.findByText('typed') : screen.queryByText('typed')
      if (choice) fireEvent.click(choice)
      else fireEvent.change(screen.getByRole('textbox'), { target: { value: 'typed' } })
      fireEvent.pointerDown(document.body)
      await waitFor(() => expect(mockSetProperty).toHaveBeenCalledOnce())

      rerender(<BlockPropertyEditor {...makeProps({ ...props, ...chip.other })} />)
      close.mockClear()
      await act(async () => answer({ status: 'ok', data: { op_refs: [] } as never }))

      expect(close).not.toHaveBeenCalled()
    })

    it('a choice made in a chip opened after the editor mounted is saved, and closes it', async () => {
      const setEditingProp = vi.fn()
      const { rerender } = render(<BlockPropertyEditor {...makeProps({ setEditingProp })} />)
      rerender(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'effort', value: '2h' },
            selectOptions: ['4h'],
            setEditingProp,
          })}
        />,
      )

      fireEvent.click(screen.getByText('4h'))

      await waitFor(() => expect(setEditingProp).toHaveBeenCalledExactlyOnceWith(null))
      expect(mockSetProperty).toHaveBeenCalledExactlyOnceWith(
        'BLOCK_1',
        'effort',
        expect.objectContaining({ value_text: '4h' }),
      )
    })

    it('an outside click leaves the focus of a field outside the popup alone', () => {
      const onBlur = vi.fn()
      render(
        <>
          <input aria-label="Elsewhere" onBlur={onBlur} />
          <BlockPropertyEditor
            {...makeProps({ editingProp: { key: 'effort', value: '2h' }, setEditingProp: vi.fn() })}
          />
        </>,
      )
      screen.getByRole('textbox', { name: 'Elsewhere' }).focus()

      fireEvent.pointerDown(document.body)

      expect(onBlur).not.toHaveBeenCalled()
    })

    it('saves a typed key on an outside click', async () => {
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [
          {
            key: 'effort',
            value_text: '2h',
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        ],
      })
      const setEditingKey = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({ editingKey: { oldKey: 'effort', value: '2h' }, setEditingKey })}
        />,
      )
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'time' } })

      fireEvent.pointerDown(document.body)

      await waitFor(() => expect(mockDeleteProperty).toHaveBeenCalledWith('BLOCK_1', 'effort'))
      expect(mockSetProperty).toHaveBeenCalledExactlyOnceWith(
        'BLOCK_1',
        'time',
        expect.objectContaining({ value_text: '2h' }),
      )
      await waitFor(() => expect(setEditingKey).toHaveBeenCalledExactlyOnceWith(null))
    })

    it('a refusal that comes after another chip was opened is said in a toast', async () => {
      let refuse: (reason: Error) => void = () => {}
      mockSetProperty.mockReturnValue(new Promise((_, reject) => (refuse = reject)))
      const { rerender } = render(
        <BlockPropertyEditor {...makeProps({ editingProp: { key: 'effort', value: '2h' } })} />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: '4h' } })
      fireEvent.blur(input)
      await waitFor(() => expect(mockSetProperty).toHaveBeenCalledOnce())
      rerender(
        <BlockPropertyEditor {...makeProps({ editingProp: { key: 'room', value: 'A1' } })} />,
      )
      await act(async () => refuse(new Error('locked')))

      expect(mockToastError).toHaveBeenCalledWith('Failed to save property')
      expect(screen.getByRole('textbox')).toHaveValue('A1')
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('Enter in a chip saves while another chip’s save still runs', async () => {
      const answers: (() => void)[] = []
      mockSetProperty.mockImplementation(
        () =>
          new Promise((resolve) =>
            answers.push(() => resolve({ status: 'ok', data: { op_refs: [] } })),
          ),
      )
      const setEditingProp = vi.fn()
      const chip = (key: string, value: string) => (
        <BlockPropertyEditor {...makeProps({ editingProp: { key, value }, setEditingProp })} />
      )
      const type = (value: string) => {
        fireEvent.change(screen.getByRole('textbox'), { target: { value } })
        fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
      }
      const { rerender } = render(chip('effort', '2h'))
      type('4h')
      rerender(chip('room', 'A1'))
      type('B2')
      expect(mockSetProperty.mock.calls.map(([, key]) => key)).toEqual(['effort', 'room'])
      // The first answer leaves the second chip's own save in charge of its popup.
      await act(async () => answers[0]?.())
      fireEvent.pointerDown(document.body)
      expect(setEditingProp).not.toHaveBeenCalled()
      expect(mockSetProperty).toHaveBeenCalledTimes(2)
      await act(async () => answers[1]?.())
      expect(setEditingProp).toHaveBeenCalledExactlyOnceWith(null)
    })

    it('text typed before its definition lands stays in its field', () => {
      const editingProp = { key: 'deadline', value: '2026-08-01' }
      const { rerender } = render(
        <BlockPropertyEditor {...makeProps({ editingProp, valueType: null })} />,
      )
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: '2026-09-15' } })
      rerender(<BlockPropertyEditor {...makeProps({ editingProp, valueType: 'date' })} />)
      expect(input).toBeInTheDocument()
      expect(input).toHaveValue('2026-09-15')
    })

    it.each(['value', 'key'])('Escape discards a typed %s', (part) => {
      function Host() {
        const [prop, setProp] = useState<BlockPropertyEditorProps['editingProp']>(
          part === 'value' ? { key: 'effort', value: '2h' } : null,
        )
        const [key, setKey] = useState<BlockPropertyEditorProps['editingKey']>(
          part === 'key' ? { oldKey: 'effort', value: '2h' } : null,
        )
        return (
          <BlockPropertyEditor
            {...makeProps({
              editingProp: prop,
              setEditingProp: setProp,
              editingKey: key,
              setEditingKey: setKey,
            })}
          />
        )
      }
      render(<Host />)
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: 'typed' } })
      fireEvent.keyDown(input, { key: 'Escape' })

      expect(screen.queryAllByRole('textbox')).toHaveLength(0)
      expect(mockSetProperty).not.toHaveBeenCalled()
      expect(mockGetProperties).not.toHaveBeenCalled()
    })

    it('does not dismiss on click inside the popup', async () => {
      const setEditingProp = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'effort', value: '2h' },
            setEditingProp,
          })}
        />,
      )
      await waitFor(() => {
        expect(document.querySelector('[role="dialog"]')).toBeInTheDocument()
      })
      const popup = document.querySelector('[role="dialog"]') as HTMLElement
      fireEvent.pointerDown(popup)
      expect(setEditingProp).not.toHaveBeenCalled()
    })

    it('focuses the input on mount', async () => {
      render(
        <BlockPropertyEditor {...makeProps({ editingProp: { key: 'effort', value: '2h' } })} />,
      )
      const input = await screen.findByRole('textbox')
      expect(input).toHaveFocus()
    })
  })

  describe('select options dropdown', () => {
    it('renders select options when available', () => {
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'status', value: 'open' },
            selectOptions: ['open', 'closed', 'review'],
          })}
        />,
      )
      expect(screen.getByTestId('select-options-dropdown')).toBeInTheDocument()
      expect(screen.getByText('open')).toBeInTheDocument()
      expect(screen.getByText('closed')).toBeInTheDocument()
      expect(screen.getByText('review')).toBeInTheDocument()
    })

    it('highlights current value', () => {
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'status', value: 'open' },
            selectOptions: ['open', 'closed'],
          })}
        />,
      )
      const openBtn = screen.getByText('open')
      expect(openBtn.className).toContain('font-medium')
    })

    it('calls setProperty on option click', async () => {
      const user = userEvent.setup()
      const setEditingProp = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'status', value: 'open' },
            selectOptions: ['open', 'closed'],
            setEditingProp,
          })}
        />,
      )
      await user.click(screen.getByText('closed'))

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_1', 'status', {
          value_text: 'closed',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        })
      })
      expect(setEditingProp).toHaveBeenCalledWith(null)
    })

    // Regression: the popover wrapper must expose listbox
    // semantics, each option must carry `role="option"` + `aria-selected`,
    // and the listbox's `aria-activedescendant` must point at the selected
    // option's id.
    it('exposes ARIA listbox semantics on the select-options dropdown', async () => {
      const { container } = render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'status', value: 'closed' },
            selectOptions: ['open', 'closed', 'review'],
          })}
        />,
      )

      const listbox = screen.getByTestId('select-options-dropdown')
      expect(listbox).toHaveAttribute('role', 'listbox')

      const options = screen.getAllByRole('option')
      expect(options).toHaveLength(3)

      // 'closed' is selected (matches editingProp.value).
      const [openOpt, closedOpt, reviewOpt] = options
      expect(openOpt).toHaveAttribute('aria-selected', 'false')
      expect(closedOpt).toHaveAttribute('aria-selected', 'true')
      expect(reviewOpt).toHaveAttribute('aria-selected', 'false')

      // aria-activedescendant must reference the selected option's id.
      const activeId = listbox.getAttribute('aria-activedescendant')
      expect(activeId).toBeTruthy()
      expect(closedOpt?.id).toBe(activeId)

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })

    // The listbox previously had ARIA but ZERO key handlers, so
    // AT users had to Tab through every option. Verify Arrow/Home/End move the
    // `aria-activedescendant` and Enter commits the active option.
    it('moves aria-activedescendant on ArrowDown/ArrowUp (#976)', async () => {
      const user = userEvent.setup()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'status', value: 'open' },
            selectOptions: ['open', 'closed', 'review'],
          })}
        />,
      )

      const listbox = screen.getByTestId('select-options-dropdown')
      const options = screen.getAllByRole('option')
      // Seeds on the selected value ('open' → index 0).
      expect(listbox.getAttribute('aria-activedescendant')).toBe(options[0]?.id)

      listbox.focus()
      await user.keyboard('{ArrowDown}')
      expect(listbox.getAttribute('aria-activedescendant')).toBe(options[1]?.id)

      await user.keyboard('{ArrowDown}')
      expect(listbox.getAttribute('aria-activedescendant')).toBe(options[2]?.id)

      // Clamps at the last option.
      await user.keyboard('{ArrowDown}')
      expect(listbox.getAttribute('aria-activedescendant')).toBe(options[2]?.id)

      await user.keyboard('{ArrowUp}')
      expect(listbox.getAttribute('aria-activedescendant')).toBe(options[1]?.id)
    })

    it('jumps to first/last option on Home/End (#976)', async () => {
      const user = userEvent.setup()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'status', value: 'open' },
            selectOptions: ['open', 'closed', 'review'],
          })}
        />,
      )
      const listbox = screen.getByTestId('select-options-dropdown')
      const options = screen.getAllByRole('option')
      listbox.focus()

      await user.keyboard('{End}')
      expect(listbox.getAttribute('aria-activedescendant')).toBe(options[2]?.id)
      await user.keyboard('{Home}')
      expect(listbox.getAttribute('aria-activedescendant')).toBe(options[0]?.id)
    })

    it('commits the active option on Enter (#976)', async () => {
      const user = userEvent.setup()
      const setEditingProp = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'status', value: 'open' },
            selectOptions: ['open', 'closed', 'review'],
            setEditingProp,
          })}
        />,
      )
      const listbox = screen.getByTestId('select-options-dropdown')
      listbox.focus()
      // Move to 'closed' then commit.
      await user.keyboard('{ArrowDown}{Enter}')
      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_1', 'status', {
          value_text: 'closed',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        })
      })
      expect(setEditingProp).toHaveBeenCalledWith(null)
    })

    // Keyboard users need a visible focus ring while navigating
    // the listbox; the option buttons must carry the shared `focus-ring-visible`.
    it('applies focus-ring-visible to the option buttons (#976)', () => {
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'status', value: 'open' },
            selectOptions: ['open', 'closed'],
          })}
        />,
      )
      for (const opt of screen.getAllByRole('option')) {
        expect(opt.className).toContain('focus-ring-visible')
      }
    })
  })

  describe('ref picker', () => {
    const pages = [
      {
        id: 'P1',
        content: 'Page Alpha',
        block_type: 'page',
        parent_id: null,
        position: null,
        deleted_at: null,
        todo_state: null,
        priority: null,
        due_date: null,
        scheduled_date: null,
        page_id: null,
      },
      {
        id: 'P2',
        content: 'Page Beta',
        block_type: 'page',
        parent_id: null,
        position: null,
        deleted_at: null,
        todo_state: null,
        priority: null,
        due_date: null,
        scheduled_date: null,
        page_id: null,
      },
    ]

    it('renders ref picker when isRefProp is true', async () => {
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'ref', value: 'P1' },
            isRefProp: true,
            refPages: pages,
          })}
        />,
      )
      expect(screen.getByTestId('ref-picker')).toBeInTheDocument()
      expect(screen.getByTestId('ref-search-input')).toBeInTheDocument()
      // The search input has a programmatic name independent of its
      // placeholder, so it is reachable by its accessible name.
      expect(screen.getByLabelText('Search pages...')).toBe(screen.getByTestId('ref-search-input'))
      expect(await screen.findByText('Page Alpha')).toBeInTheDocument()
      expect(screen.getByText('Page Beta')).toBeInTheDocument()
    })

    // Ref-picker option buttons also need the visible focus ring.
    it('applies focus-ring-visible to the ref-picker option buttons (#976)', async () => {
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'ref', value: 'P1' },
            isRefProp: true,
            refPages: pages,
          })}
        />,
      )
      const alpha = (await screen.findByText('Page Alpha')).closest('button')
      expect(alpha?.className).toContain('focus-ring-visible')
    })

    it('chooses its side again once the tags of the key are read', async () => {
      queryClient.clear()
      useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
      let release: (read: object) => void = () => {}
      mockListReferenceClasses.mockReturnValue(
        new Promise((resolve) => {
          release = resolve
        }),
      )
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'ref', value: '' },
            isRefProp: true,
            refPages: pages,
          })}
        />,
      )
      await waitFor(() => expect(flip).toHaveBeenCalled())
      vi.mocked(flip).mockClear()
      await act(async () => release({ status: 'ok', data: [] }))
      expect(await screen.findByText('Page Alpha')).toBeInTheDocument()
      await waitFor(() => expect(flip).toHaveBeenCalled())
    })

    it('filters pages by search text', async () => {
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'ref', value: '' },
            isRefProp: true,
            refPages: pages,
            refSearch: 'alpha',
          })}
        />,
      )
      expect(await screen.findByText('Page Alpha')).toBeInTheDocument()
      expect(screen.queryByText('Page Beta')).not.toBeInTheDocument()
    })

    // Unicode-aware fold via `matchesSearchFolded`.
    it('ref picker matches Turkish İstanbul when query is lowercase istanbul', async () => {
      const unicodePages = [
        {
          id: 'P1',
          content: 'İstanbul trip',
          block_type: 'page',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
        {
          id: 'P2',
          content: 'Ankara plans',
          block_type: 'page',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
        },
      ]
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'ref', value: '' },
            isRefProp: true,
            refPages: unicodePages,
            refSearch: 'istanbul',
          })}
        />,
      )
      expect(await screen.findByText('İstanbul trip')).toBeInTheDocument()
      expect(screen.queryByText('Ankara plans')).not.toBeInTheDocument()
    })

    it('shows no results message when filtered list is empty', async () => {
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'ref', value: '' },
            isRefProp: true,
            refPages: pages,
            refSearch: 'zzzzz',
          })}
        />,
      )
      expect(await screen.findByText(t('properties.refPickerEmptyTitle'))).toBeInTheDocument()
    })

    it('calls setRefSearch on input change', async () => {
      const user = userEvent.setup()
      const setRefSearch = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'ref', value: '' },
            isRefProp: true,
            refPages: pages,
            setRefSearch,
          })}
        />,
      )
      await user.type(screen.getByTestId('ref-search-input'), 'a')
      expect(setRefSearch).toHaveBeenCalledWith('a')
    })

    it('calls setProperty with valueRef on page selection', async () => {
      const user = userEvent.setup()
      const setEditingProp = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingProp: { key: 'ref', value: '' },
            isRefProp: true,
            refPages: pages,
            setEditingProp,
          })}
        />,
      )
      await user.click(await screen.findByText('Page Beta'))

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_1', 'ref', {
          value_text: null,
          value_num: null,
          value_date: null,
          value_ref: 'P2',
          value_bool: null,
        })
      })
      expect(setEditingProp).toHaveBeenCalledWith(null)
    })
  })

  describe('key rename popover', () => {
    it('renders key rename input when editingKey is set', () => {
      render(
        <BlockPropertyEditor {...makeProps({ editingKey: { oldKey: 'effort', value: '2h' } })} />,
      )
      const popup = document.querySelector('.property-key-editor')
      expect(popup).toBeInTheDocument()
      const input = popup?.querySelector('input') as HTMLInputElement
      expect(input).toHaveValue('effort')
    })

    it('renames key on blur with new name, carrying the raw typed row', async () => {
      // The rename reads the OLD key's raw row via `getProperties`
      // (not the flattened `editingKey.value` display string) so it can
      // carry the exact typed columns to the new key.
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [
          {
            key: 'effort',
            value_text: '2h',
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        ],
      })
      const setEditingKey = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingKey: { oldKey: 'effort', value: '2h' },
            setEditingKey,
          })}
        />,
      )
      const input = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.change(input, { target: { value: 'time' } })
      fireEvent.blur(input)

      await waitFor(() => {
        expect(mockSetProperty).toHaveBeenCalledWith('BLOCK_1', 'time', {
          value_text: '2h',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        })
      })
      // Old key removed via `delete_property` — the all-null `set_property`
      // this used to assert is rejected by the engine for a non-reserved key.
      await waitFor(() => {
        expect(mockDeleteProperty).toHaveBeenCalledWith('BLOCK_1', 'effort')
      })
      expect(setEditingKey).toHaveBeenCalledWith(null)
    })

    it('does not rename when key has not changed', async () => {
      const setEditingKey = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingKey: { oldKey: 'effort', value: '2h' },
            setEditingKey,
          })}
        />,
      )
      const input = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.blur(input)

      await waitFor(() => {
        expect(setEditingKey).toHaveBeenCalledWith(null)
      })
      expect(mockSetProperty).not.toHaveBeenCalled()
    })

    it('says a rename error under the field', async () => {
      // The old key's row must resolve, otherwise the rename aborts before it
      // ever reaches `setProperty` (see the getProperties-miss test above) and
      // this would pass without exercising the write-failure path at all.
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [
          {
            key: 'effort',
            value_text: '2h',
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        ],
      })
      mockSetProperty.mockRejectedValueOnce(new Error('fail'))
      const setEditingKey = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingKey: { oldKey: 'effort', value: '2h' },
            setEditingKey,
          })}
        />,
      )
      const input = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.change(input, { target: { value: 'time' } })
      fireEvent.blur(input)

      expect(await screen.findByRole('alert')).toHaveTextContent('Failed to rename property')
    })

    it('writes nothing onto a key the block holds, and says so', async () => {
      const row = (key: string, value_text: string) => ({
        key,
        value_text,
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      })
      mockGetProperties.mockResolvedValue({
        status: 'ok',
        data: [row('effort', '2h'), row('website', 'example.com')],
      })
      const setEditingKey = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({ editingKey: { oldKey: 'effort', value: '2h' }, setEditingKey })}
        />,
      )
      const input = screen.getByRole('textbox', { name: t('property.rename') })
      fireEvent.change(input, { target: { value: 'website' } })
      fireEvent.keyDown(input, { key: 'Enter' })

      await expectRefused('This line already has Website.', 'website', setEditingKey)
      expect(mockSetProperty).not.toHaveBeenCalled()
      expect(mockDeleteProperty).not.toHaveBeenCalled()
      expect(mockCreatePropertyDef).not.toHaveBeenCalled()
      // The refused text is left behind by the next press outside.
      fireEvent.pointerDown(document.body)
      await waitFor(() => expect(setEditingKey).toHaveBeenCalledExactlyOnceWith(null))
    })

    it('closes on Escape key', () => {
      const setEditingKey = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingKey: { oldKey: 'effort', value: '2h' },
            setEditingKey,
          })}
        />,
      )
      const input = document.querySelector('.property-key-editor input') as HTMLInputElement
      fireEvent.keyDown(input, { key: 'Escape' })
      expect(setEditingKey).toHaveBeenCalledWith(null)
    })

    it('dismisses on outside click', async () => {
      const setEditingKey = vi.fn()
      render(
        <BlockPropertyEditor
          {...makeProps({
            editingKey: { oldKey: 'effort', value: '2h' },
            setEditingKey,
          })}
        />,
      )
      await waitFor(() => {
        expect(document.querySelector('.property-key-editor')).toBeInTheDocument()
      })
      fireEvent.pointerDown(document.body)
      expect(setEditingKey).toHaveBeenCalledWith(null)
    })
  })

  it('has no a11y violations (text input mode)', async () => {
    const { container } = render(
      <BlockPropertyEditor {...makeProps({ editingProp: { key: 'effort', value: '2h' } })} />,
    )
    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations (select mode)', async () => {
    const { container } = render(
      <BlockPropertyEditor
        {...makeProps({
          editingProp: { key: 'status', value: 'open' },
          selectOptions: ['open', 'closed'],
        })}
      />,
    )
    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations (ref picker mode)', async () => {
    const { container } = render(
      <BlockPropertyEditor
        {...makeProps({
          editingProp: { key: 'ref', value: '' },
          isRefProp: true,
          refPages: [],
        })}
      />,
    )
    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations on the portal contents (text input mode)', async () => {
    render(<BlockPropertyEditor {...makeProps({ editingProp: { key: 'effort', value: '2h' } })} />)
    const portal = document.querySelector('[data-editor-portal]') as HTMLElement
    expect(portal).toBeInTheDocument()
    await waitFor(async () => {
      const results = await axe(portal)
      expect(results).toHaveNoViolations()
    })
  })
})
