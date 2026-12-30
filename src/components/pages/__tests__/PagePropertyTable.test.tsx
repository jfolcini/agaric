/**
 * Tests for PagePropertyTable component.
 *
 * Validates:
 *  - Rendering: collapsed default, expand toggle, loading skeletons, property count
 *  - Property display: text, number, date, select inputs
 *  - Property editing: blur save, select change, delete
 *  - Add property flow: popover, search, add from def, create def
 *  - Error handling: load error, save error
 *  - Accessibility compliance
 */

import type { InvokeArgs } from '@tauri-apps/api/core'
import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow, withOps } from '@/__tests__/fixtures'
import { typeDate } from '@/__tests__/helpers/date-field'
import {
  type CommandReturns,
  mockInvokeCommands,
  type TypedInvokeHandlers,
  deferred,
} from '@/__tests__/helpers/invoke'
import { uncaughtErrors } from '@/__tests__/helpers/uncaught-errors'
import type { AppError } from '@/lib/app-error'
import type { PropertyDefinition, PropertyRow } from '@/lib/bindings'
import {
  getBlockPropertyInvalidationKey,
  recordBlockPropertyChange,
} from '@/lib/block-property-events'
import { formatCompactDate, getTodayString } from '@/lib/date-utils'
import { logger } from '@/lib/logger'
import { reportIpcError } from '@/lib/report-ipc-error'
import { dispatch } from '@/lib/tauri-mock/handlers'
import {
  blocks,
  opLog,
  properties,
  spacePropertyDefs,
  seedBlocks,
  SEED_IDS,
} from '@/lib/tauri-mock/seed'

// Wrap `reportIpcError` in a spy that delegates to the real implementation.
// Lets partial-failure assertions inspect call arguments while
// existing tests that rely on the real toast/logger side-effects keep passing.
vi.mock('@/lib/report-ipc-error', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/report-ipc-error')>('@/lib/report-ipc-error')
  return {
    ...actual,
    reportIpcError: vi.fn(actual.reportIpcError),
  }
})

const mockedInvoke = vi.mocked(invoke)
const mockedReportIpcError = vi.mocked(reportIpcError)

vi.mock('lucide-react', () => ({
  ArrowDown: () => <svg data-testid="arrow-down-icon" />,
  ArrowUp: () => <svg data-testid="arrow-up-icon" />,
  Flag: () => <svg data-testid="flag-icon" />,
  CalendarClock: () => <svg data-testid="calendar-clock-icon" />,
  CalendarPlus: () => <svg data-testid="calendar-plus-icon" />,
  Check: () => <svg data-testid="check-icon" />,
  CheckCircle2: () => <svg data-testid="check-circle2-icon" />,
  ChevronDown: () => <svg data-testid="chevron-down" />,
  ChevronRight: () => <svg data-testid="chevron-right" />,
  ChevronLeft: () => <svg />,
  Clock: () => <svg data-testid="clock-icon" />,
  FileSearch: () => <svg data-testid="file-search-icon" />,
  Loader2: ({ className }: { className?: string }) => (
    <svg data-testid="loader2-icon" className={className} />
  ),
  Lock: () => <svg data-testid="lock-icon" />,
  MapPin: () => <svg data-testid="map-pin-icon" />,
  Pencil: () => <svg data-testid="pencil-icon" />,
  Plus: () => <svg data-testid="plus-icon" />,
  Repeat: () => <svg data-testid="repeat-icon" />,
  TriangleAlert: () => <svg data-testid="triangle-alert-icon" />,
  XIcon: () => <svg data-testid="x-icon" />,
  User: () => <svg data-testid="user-icon" />,
  X: () => <svg data-testid="x-icon" />,
}))

// Radix Select is mocked globally via the shared mock in src/test-setup.ts
// (see src/__tests__/mocks/ui-select.tsx).

import { toast } from 'sonner'

import { heldDuring } from '@/__tests__/helpers/undo-holds'
import { PagePropertyTable } from '@/components/pages/PagePropertyTable'
import { performPageUndo } from '@/hooks/useUndoShortcuts'
import { t } from '@/lib/i18n'
import { invalidatePropertyCaches } from '@/lib/property-caches'
import { PageBlockStoreProvider } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'
import { allUndoHolds } from '@/stores/undo-holds'

const mockedToastError = vi.mocked(toast.error)

const noop = (): void => {}

/** Opens the Add property picker once its button is enabled (it waits for the load). */
async function openAddPicker(): Promise<void> {
  const button = await screen.findByRole('button', { name: t('pageProperty.addPropertyButton') })
  await waitFor(() => expect(button).toBeEnabled())
  fireEvent.click(button)
}

function makeDef(key: string, valueType: string, options?: string): PropertyDefinition {
  return {
    key,
    value_type: valueType,
    options: options ?? null,
    created_at: '2026-01-01T00:00:00Z',
    builtin: false,
  }
}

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
  // The page is in the active space, whose definitions the table lists.
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
})

function stubInvoke(handlers: Readonly<TypedInvokeHandlers>): void {
  // The table reads the page's suggested properties and its own row; nothing in either here.
  mockedInvoke.mockImplementation(
    mockInvokeCommands({
      list_suggested_properties: () => [],
      get_block: () => makeBlockRow({ id: 'PAGE_1' }),
      ...handlers,
    }),
  )
}

/**
 * The `list_property_defs` envelope.
 *
 * The stubs this replaced omitted `total_count`, which
 * `PageResponse<T>` always carries (it is serialised unconditionally, so
 * consumers read it without an existence check).
 */
function defsPage(defs: PropertyDefinition[]): CommandReturns['list_property_defs'] {
  return { items: defs, next_cursor: null, has_more: false, total_count: null }
}

/**
 * `set_property` answers with the saved block row inside the op-ref envelope
 * (`WithOps<BlockRow>`); the stubs this replaced resolved `undefined`.
 */
const setPropertyResult: CommandReturns['set_property'] = withOps(makeBlockRow({ id: 'PAGE_1' }))

/** `delete_property` answers `WithOps<DeletePropertyResponse>`, not nothing. */
function deletePropertyResult(key: string): CommandReturns['delete_property'] {
  return withOps({ block_id: 'PAGE_1', key })
}

/** Standard mock: returns given properties and definitions for relevant commands. */
function setupMock(props: PropertyRow[] = [], defs: PropertyDefinition[] = []) {
  stubInvoke({
    get_properties: () => props,
    list_property_defs: () => defsPage(defs),
    set_property: () => setPropertyResult,
    delete_property: (args) => deletePropertyResult(args['key'] as string),
    create_property_def: (args) =>
      withOps(
        makeDef(
          (args['key'] as string | undefined) ?? 'new',
          (args['valueType'] as string | undefined) ?? 'text',
        ),
      ),
    // A def the backend re-sends in full; the stub this replaced spread a
    // `find()` that could be `undefined`, dropping `value_type` / `created_at`.
    update_property_def_options: (args) => {
      const key = args['key'] as string
      const existing = defs.find((def) => def.key === key)
      return withOps(makeDef(key, existing?.value_type ?? 'select', args['options'] as string))
    },
  })
}

describe('PagePropertyTable rendering', () => {
  // The page header opens it; closed, it shows nothing.
  it('renders nothing while closed', async () => {
    setupMock([makeProp('status', { value_text: 'active' })], [makeDef('status', 'text')])
    render(<PagePropertyTable pageId="PAGE_1" open={false} onOpenChange={noop} />)

    await act(async () => {})

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(
      screen.queryByLabelText(t('pageProperty.valueLabel', { key: 'status' })),
    ).not.toBeInTheDocument()
  })

  it('opens as a dialog titled Properties, showing the property rows', async () => {
    setupMock([makeProp('status', { value_text: 'active' })], [makeDef('status', 'text')])
    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    const dialog = await screen.findByRole('dialog', { name: t('pageProperty.propertiesButton') })
    expect(
      await within(dialog).findByLabelText(t('pageProperty.valueLabel', { key: 'status' })),
    ).toHaveValue('active')
  })

  // The tags' suggested keys are read when the table opens, not on
  // every page open (the perf spec pins a page open's IPC).
  it("reads the tags' suggested keys once the table opens, and shows them", async () => {
    stubInvoke({
      get_properties: () => [makeProp('status', { value_text: 'active' })],
      list_property_defs: () => defsPage([makeDef('status', 'text'), makeDef('author', 'text')]),
      list_suggested_properties: () => [{ key: 'author', tag_id: 'TAG_1', tag_name: 'book' }],
    })
    const { rerender } = render(
      <PagePropertyTable pageId="PAGE_1" open={false} onOpenChange={noop} />,
    )
    await act(async () => {})
    const suggestionReads = () =>
      mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_suggested_properties').length
    expect(suggestionReads()).toBe(0)

    rerender(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    expect(await screen.findByText(t('property.suggestedFrom', { tag: 'book' }))).toBeVisible()
    expect(suggestionReads()).toBe(1)
  })

  it('closes through onOpenChange from its close button', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    setupMock([makeProp('status', { value_text: 'active' })], [makeDef('status', 'text')])
    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={onOpenChange} />)

    const dialog = await screen.findByRole('dialog', { name: t('pageProperty.propertiesButton') })
    await user.click(within(dialog).getByRole('button', { name: /close/i }))

    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  // A focused value would raise a phone's keyboard over the sheet.
  it('focuses the dialog itself on open, then returns focus to what opened it', async () => {
    setupMock([makeProp('status', { value_text: 'active' })], [makeDef('status', 'text')])
    const { rerender } = render(
      <>
        <button type="button">chip</button>
        <PagePropertyTable pageId="PAGE_1" open={false} onOpenChange={noop} />
      </>,
    )
    const opener = screen.getByRole('button', { name: 'chip' })
    opener.focus()

    rerender(
      <>
        <button type="button">chip</button>
        <PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />
      </>,
    )
    const dialog = await screen.findByRole('dialog', { name: t('pageProperty.propertiesButton') })
    await within(dialog).findByLabelText(t('pageProperty.valueLabel', { key: 'status' }))
    expect(dialog).toHaveFocus()

    rerender(
      <>
        <button type="button">chip</button>
        <PagePropertyTable pageId="PAGE_1" open={false} onOpenChange={noop} />
      </>,
    )
    await waitFor(() => expect(opener).toHaveFocus())
  })

  // ⋮ › Properties… opens it from a menu row that is gone by the time it closes.
  it('returns focus to returnFocusRef when what opened it is gone', async () => {
    setupMock([], [])
    const kebab = { current: null as HTMLButtonElement | null }
    const Harness = ({ open, row }: { open: boolean; row: boolean }) => (
      <>
        <button type="button" ref={kebab}>
          kebab
        </button>
        {row && <button type="button">row</button>}
        <PagePropertyTable pageId="PAGE_1" open={open} onOpenChange={noop} returnFocusRef={kebab} />
      </>
    )
    const { rerender } = render(<Harness open={false} row />)
    screen.getByRole('button', { name: 'row' }).focus()
    rerender(<Harness open row />)
    await screen.findByRole('dialog', { name: t('pageProperty.propertiesButton') })
    rerender(<Harness open row={false} />)

    rerender(<Harness open={false} row={false} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'kebab' })).toHaveFocus())
  })

  it('shows loading skeletons while data loads', async () => {
    // Never-resolving promises to simulate loading: both halves of the
    // parallel load stay pending.
    stubInvoke({
      get_properties: () => new Promise<never>(() => {}),
      list_property_defs: () => new Promise<never>(() => {}),
    })

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByTestId('property-loading')).toBeInTheDocument()
    expect(dialog.querySelector('[aria-busy="true"]')).toBeInTheDocument()
  })
})

describe('PagePropertyTable property display', () => {
  it('text property renders as text input with correct value', async () => {
    setupMock([makeProp('author', { value_text: 'Alice' })], [makeDef('author', 'text')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      const input = screen.getByLabelText(
        t('pageProperty.valueLabel', { key: 'author' }),
      ) as HTMLInputElement
      expect(input).toBeInTheDocument()
      expect(input.type).toBe('text')
      expect(input.value).toBe('Alice')
    })
  })

  it('leaves out the keys the app keeps for itself', async () => {
    stubInvoke({
      get_properties: () => [
        makeProp('bookmark', { value_num: 1 }),
        makeProp('rating', { value_num: 5 }),
      ],
      list_property_defs: () => defsPage([]),
    })
    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    expect(
      await screen.findByLabelText(t('pageProperty.valueLabel', { key: 'rating' })),
    ).toBeInTheDocument()
    expect(
      screen.queryByLabelText(t('pageProperty.valueLabel', { key: 'bookmark' })),
    ).not.toBeInTheDocument()
  })

  it('number property renders as number input', async () => {
    setupMock([makeProp('priority', { value_num: 42 })], [makeDef('priority', 'number')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      const input = screen.getByLabelText(
        t('pageProperty.valueLabel', { key: 'priority' }),
      ) as HTMLInputElement
      expect(input.inputMode).toBe('decimal')
      expect(input.value).toBe('42')
    })
  })

  it('date property shows its day', async () => {
    setupMock([makeProp('due', { value_date: '2026-06-15' })], [makeDef('due', 'date')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    expect(
      await screen.findByRole('button', { name: t('pageProperty.valueLabel', { key: 'due' }) }),
    ).toHaveTextContent(formatCompactDate('2026-06-15'))
  })

  it('select property renders as dropdown with options', async () => {
    setupMock(
      [makeProp('stage', { value_text: 'DOING' })],
      [makeDef('stage', 'select', '["TODO","DOING","DONE"]')],
    )

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      const select = screen.getByLabelText(
        t('pageProperty.valueLabel', { key: 'stage' }),
      ) as HTMLSelectElement
      expect(select.tagName).toBe('SELECT')
      expect(select.value).toBe('DOING')
      // Check options
      const opts = Array.from(select.options).map((o) => o.value)
      expect(opts).toContain('TODO')
      expect(opts).toContain('DOING')
      expect(opts).toContain('DONE')
    })
  })
})

describe('PagePropertyTable property editing', () => {
  it('text input saves value on blur via setProperty', async () => {
    const user = userEvent.setup()
    setupMock([makeProp('author', { value_text: 'Alice' })], [makeDef('author', 'text')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.valueLabel', { key: 'author' })),
      ).toBeInTheDocument()
    })

    const input = screen.getByLabelText(
      t('pageProperty.valueLabel', { key: 'author' }),
    ) as HTMLInputElement
    await user.clear(input)
    await user.type(input, 'Bob')
    await user.tab()

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'PAGE_1',
        key: 'author',
        value: {
          value_text: 'Bob',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
    })
  })

  it('number input saves on blur', async () => {
    const user = userEvent.setup()
    setupMock([makeProp('priority', { value_num: 1 })], [makeDef('priority', 'number')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.valueLabel', { key: 'priority' })),
      ).toBeInTheDocument()
    })

    const input = screen.getByLabelText(
      t('pageProperty.valueLabel', { key: 'priority' }),
    ) as HTMLInputElement
    await user.clear(input)
    await user.type(input, '99')
    await user.tab()

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'PAGE_1',
        key: 'priority',
        value: {
          value_num: 99,
          value_text: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
    })
  })

  it('select dropdown saves on change', async () => {
    const user = userEvent.setup()
    setupMock(
      [makeProp('stage', { value_text: 'TODO' })],
      [makeDef('stage', 'select', '["TODO","DOING","DONE"]')],
    )

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.valueLabel', { key: 'stage' })),
      ).toBeInTheDocument()
    })

    const select = screen.getByLabelText(
      t('pageProperty.valueLabel', { key: 'stage' }),
    ) as HTMLSelectElement
    await user.selectOptions(select, 'DONE')

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'PAGE_1',
        key: 'stage',
        value: {
          value_text: 'DONE',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
    })
  })

  it('delete button calls deleteProperty after confirmation', async () => {
    const user = userEvent.setup()
    setupMock([makeProp('author', { value_text: 'Alice' })], [makeDef('author', 'text')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.deletePropertyLabel', { key: 'author' })),
      ).toBeInTheDocument()
    })

    await user.click(
      screen.getByLabelText(t('pageProperty.deletePropertyLabel', { key: 'author' })),
    )

    // Confirmation dialog should appear
    await waitFor(() => {
      expect(screen.getByText('Delete the property “Author” from this page?')).toBeInTheDocument()
    })

    // Confirm deletion
    await user.click(screen.getByRole('button', { name: t('property.delete') }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
        blockId: 'PAGE_1',
        key: 'author',
      })
    })
  })

  it('styles the delete confirm as a plain action: Undo brings the property back', async () => {
    const user = userEvent.setup()
    setupMock([makeProp('author', { value_text: 'Alice' })], [makeDef('author', 'text')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await user.click(
      await screen.findByLabelText(t('pageProperty.deletePropertyLabel', { key: 'author' })),
    )

    expect(await screen.findByRole('button', { name: t('property.delete') })).not.toHaveClass(
      'bg-destructive',
    )
  })

  it('hides delete button for non-deletable builtin properties', async () => {
    setupMock(
      [
        makeProp('created_at', { value_text: '2026-01-01' }),
        makeProp('author', { value_text: 'Alice' }),
      ],
      [makeDef('author', 'text')],
    )

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.valueLabel', { key: 'author' })),
      ).toBeInTheDocument()
    })

    // Delete should be visible for custom property
    expect(
      screen.getByLabelText(t('pageProperty.deletePropertyLabel', { key: 'author' })),
    ).toBeInTheDocument()
    // Delete should NOT be visible for non-deletable builtin property
    expect(
      screen.queryByLabelText(t('pageProperty.deletePropertyLabel', { key: 'created_at' })),
    ).not.toBeInTheDocument()
  })
})

describe('PagePropertyTable add property flow', () => {
  it('"Add property" opens popover with definition list', async () => {
    setupMock([], [makeDef('status', 'text'), makeDef('weight', 'number')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.pickerLabel'))).toBeInTheDocument()
      expect(screen.getByText('Status')).toBeInTheDocument()
      expect(screen.getByText('Weight')).toBeInTheDocument()
    })
  })

  it('Enter on the name of a property the page has adds nothing', async () => {
    const errors = uncaughtErrors()
    const user = userEvent.setup()
    setupMock([makeProp('status', { value_text: 'x' })], [makeDef('status_note', 'text')])
    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()
    await user.type(await screen.findByLabelText(t('pageProperty.searchLabel')), 'status{Enter}')
    await act(async () => {})
    expect(screen.getByLabelText(t('pageProperty.searchLabel'))).toHaveValue('status')
    expect(errors).toEqual([])
  })

  it('search filters definitions', async () => {
    const user = userEvent.setup()
    setupMock([], [makeDef('status', 'text'), makeDef('priority', 'number')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.searchLabel'))).toBeInTheDocument()
    })

    await user.type(screen.getByLabelText(t('pageProperty.searchLabel')), 'stat')

    await waitFor(() => {
      expect(screen.getByText('Status')).toBeInTheDocument()
      expect(screen.queryByText('Priority')).not.toBeInTheDocument()
    })
  })

  it('Enter on the name of a property the page has adds no other one', async () => {
    const user = userEvent.setup()
    setupMock(
      [makeProp('work', { value_text: 'x' })],
      [makeDef('work', 'text'), makeDef('homework', 'text')],
    )
    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()
    const search = await screen.findByLabelText(t('pageProperty.searchLabel'))
    expect(screen.getByText('Homework')).toBeInTheDocument()
    await user.type(search, 'work{Enter}')

    expect(
      screen.queryByLabelText(t('pageProperty.valueLabel', { key: 'homework' })),
    ).not.toBeInTheDocument()
    expect(search).toBeInTheDocument()
  })

  // Text/select defs no longer persist an empty `value_text` on add;
  // see the "draft rows" describe block below for full coverage against the
  // real tauri-mock. This test only pins that a plain text def renders an
  // editable draft row locally instead of calling `set_property`.
  it('clicking a text definition adds a draft row WITHOUT calling set_property', async () => {
    const user = userEvent.setup()
    setupMock([], [makeDef('status', 'text')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByText('Status')).toBeInTheDocument()
    })

    await user.click(screen.getByText('Status'))

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.valueLabel', { key: 'status' })),
      ).toBeInTheDocument()
    })
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
  })

  it('clicking a number definition initializes with valueNum: 0', async () => {
    const user = userEvent.setup()
    setupMock([], [makeDef('weight', 'number')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByText('Weight')).toBeInTheDocument()
    })

    await user.click(screen.getByText('Weight'))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'PAGE_1',
        key: 'weight',
        value: {
          value_num: 0,
          value_text: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        },
      })
    })
  })

  it('clicking a date definition initializes with today as valueDate', async () => {
    const user = userEvent.setup()
    setupMock([], [makeDef('deadline', 'date')])

    const held = heldDuring(mockedInvoke, 'set_property')
    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByText('Deadline')).toBeInTheDocument()
    })

    await user.click(screen.getByText('Deadline'))

    // Local calendar day — must match the component's `getTodayString()`
    // (buildInitParams uses it deliberately; `toISOString()` is UTC and goes
    // off-by-one for negative-offset timezones around midnight).
    const today = getTodayString()
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
        blockId: 'PAGE_1',
        key: 'deadline',
        value: {
          value_date: today,
          value_text: null,
          value_num: null,
          value_ref: null,
          value_bool: null,
        },
      })
    })
    expect(held).toEqual([true])
    await waitFor(() => expect(allUndoHolds()).toEqual([]))
  })

  // A brand-new text def created via this flow has no valid empty
  // initializer (the backend rejects an empty `value_text`), so
  // `handleCreateDef` now routes text/select defs through the same draft-row
  // path as `handleAddFromDef` instead of init-persisting. This test
  // only pins that the def is created and a draft row appears WITHOUT an
  // init `set_property` call; the full draft → non-empty-save round trip
  // (and the empty-draft-dropped case) is covered against the real
  // tauri-mock in the "create-def flow against the real tauri-mock"
  // describe block below.
  it('"Create definition" flow: creates def then adds a draft row (no empty set_property)', async () => {
    const user = userEvent.setup()
    // Start with no definitions so "Create" button appears
    const props: PropertyRow[] = []
    const defs: PropertyDefinition[] = []

    stubInvoke({
      get_properties: () => [...props],
      list_property_defs: () => defsPage([...defs]),
      create_property_def: (args) => {
        const newDef = makeDef(
          args['key'] as string,
          (args['valueType'] as string | undefined) ?? 'text',
        )
        defs.push(newDef)
        return withOps(newDef)
      },
      set_property: () => setPropertyResult,
    })

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.searchLabel'))).toBeInTheDocument()
    })

    await user.type(screen.getByLabelText(t('pageProperty.searchLabel')), 'newfield')

    // Click the "Create" prompt
    await waitFor(() => {
      expect(screen.getByText(/Create "newfield"/)).toBeInTheDocument()
    })
    await user.click(screen.getByText(/Create "newfield"/))

    // Should show type selector
    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.valueTypeLabel'))).toBeInTheDocument()
    })

    // Click "Create definition" button
    await user.click(screen.getByRole('button', { name: /create definition/i }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('create_property_def', {
        spaceId: SEED_IDS.SPACE_PERSONAL,
        key: 'newfield',
        valueType: 'text',
        options: null,
        multiple: null,
        description: null,
      })
    })

    // A draft row for the new definition renders locally…
    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.valueLabel', { key: 'newfield' })),
      ).toBeInTheDocument()
    })
    // …without ever init-persisting an empty `value_text`.
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
  })
  // `url` is text on the wire, so it shares text's "no valid empty
  // initializer": the create-def flow must open a draft row, never
  // init-persist `value_text: ''` (which the backend refuses).
  it('"Create definition" flow with the url type adds a draft row (no empty set_property)', async () => {
    const user = userEvent.setup()
    const props: PropertyRow[] = []
    const defs: PropertyDefinition[] = []

    stubInvoke({
      get_properties: () => [...props],
      list_property_defs: () => defsPage([...defs]),
      create_property_def: (args) => {
        const newDef = makeDef(args['key'] as string, args['valueType'] as string)
        defs.push(newDef)
        return withOps(newDef)
      },
      set_property: () => setPropertyResult,
    })

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.searchLabel'))).toBeInTheDocument()
    })
    await user.type(screen.getByLabelText(t('pageProperty.searchLabel')), 'homepage')
    await waitFor(() => {
      expect(screen.getByText(/Create "homepage"/)).toBeInTheDocument()
    })
    await user.click(screen.getByText(/Create "homepage"/))
    await user.selectOptions(await screen.findByLabelText(t('pageProperty.valueTypeLabel')), 'url')
    await user.click(screen.getByRole('button', { name: /create definition/i }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('create_property_def', {
        spaceId: SEED_IDS.SPACE_PERSONAL,
        key: 'homepage',
        valueType: 'url',
        options: null,
        multiple: null,
        description: null,
      })
    })
    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.valueLabel', { key: 'homepage' })),
      ).toBeInTheDocument()
    })
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
  })

  it('shows ref option in the property type dropdown', async () => {
    const user = userEvent.setup()
    const props: PropertyRow[] = []
    const defs: PropertyDefinition[] = []

    stubInvoke({
      get_properties: () => [...props],
      list_property_defs: () => defsPage([...defs]),
    })

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.searchLabel'))).toBeInTheDocument()
    })

    await user.type(screen.getByLabelText(t('pageProperty.searchLabel')), 'myref')

    await waitFor(() => {
      expect(screen.getByText(/Create "myref"/)).toBeInTheDocument()
    })
    await user.click(screen.getByText(/Create "myref"/))

    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.valueTypeLabel'))).toBeInTheDocument()
    })

    const select = screen.getByLabelText(t('pageProperty.valueTypeLabel')) as HTMLSelectElement
    const opts = Array.from(select.options).map((o) => o.value)
    expect(opts).toContain('ref')
  })

  it('displays formatted property names in the add-property popover', async () => {
    setupMock([], [makeDef('reviewed_at', 'date'), makeDef('my_custom_prop', 'text')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByText('Reviewed At')).toBeInTheDocument()
      expect(screen.getByText('My Custom Prop')).toBeInTheDocument()
      // Raw keys should NOT appear
      expect(screen.queryByText('reviewed_at')).not.toBeInTheDocument()
      expect(screen.queryByText('my_custom_prop')).not.toBeInTheDocument()
    })
  })
})

describe('PagePropertyTable error handling', () => {
  it('load error shows toast', async () => {
    const fail = () => Promise.reject(new Error('backend error'))
    stubInvoke({ get_properties: fail, list_property_defs: fail })

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t('pageProperty.loadFailed'))
    })
  })

  it('partial failure (listPropertyDefs rejects) renders properties and reports failure', async () => {
    // get_properties succeeds, list_property_defs rejects — the table should
    // still render the property row from the successful side and surface the
    // defs failure via reportIpcError instead of failing the whole load.
    stubInvoke({
      get_properties: () => [makeProp('author', { value_text: 'Alice' })],
      list_property_defs: () => Promise.reject(new Error('defs IPC failed')),
    })

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    // (a) The successful side renders.
    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.valueLabel', { key: 'author' })),
      ).toBeInTheDocument()
    })

    // (b) reportIpcError was called for the listPropertyDefs failure with the
    // module/messageKey/context expected.
    expect(mockedReportIpcError).toHaveBeenCalledWith(
      'PagePropertyTable',
      'pageProperty.loadFailed',
      expect.any(Error),
      expect.any(Function),
      expect.objectContaining({ pageId: 'PAGE_1', fetch: 'listPropertyDefs' }),
    )
    // The successful fetch must NOT trigger a report.
    expect(mockedReportIpcError).not.toHaveBeenCalledWith(
      'PagePropertyTable',
      'pageProperty.loadFailed',
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ fetch: 'getProperties' }),
    )
  })

  it('save error shows toast', async () => {
    const user = userEvent.setup()
    stubInvoke({
      get_properties: () => [makeProp('author', { value_text: 'Alice' })],
      list_property_defs: () => defsPage([makeDef('author', 'text')]),
      set_property: () => Promise.reject(new Error('save failed')),
    })

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.valueLabel', { key: 'author' })),
      ).toBeInTheDocument()
    })

    const input = screen.getByLabelText(
      t('pageProperty.valueLabel', { key: 'author' }),
    ) as HTMLInputElement
    await user.clear(input)
    await user.type(input, 'Bob')
    await user.tab()

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t('pageProperty.saveFailed'))
    })
  })
})

describe('PagePropertyTable error paths (mockRejectedValue)', () => {
  it('delete_property rejection shows deleteFailed toast', async () => {
    const user = userEvent.setup()
    stubInvoke({
      get_properties: () => [makeProp('author', { value_text: 'Alice' })],
      list_property_defs: () => defsPage([makeDef('author', 'text')]),
      delete_property: () => Promise.reject(new Error('backend delete error')),
    })

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.deletePropertyLabel', { key: 'author' })),
      ).toBeInTheDocument()
    })

    await user.click(
      screen.getByLabelText(t('pageProperty.deletePropertyLabel', { key: 'author' })),
    )

    // Confirm in the dialog
    await waitFor(() => {
      expect(screen.getByRole('button', { name: t('property.delete') })).toBeInTheDocument()
    })
    await user.click(screen.getByRole('button', { name: t('property.delete') }))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t('pageProperty.deleteFailed'))
    })
  })

  it('set_property rejection during handleAddFromDef shows addFailed toast', async () => {
    const user = userEvent.setup()
    // A number def persists immediately on add (buildInitParams gives
    // a valid `value_num: 0`), so this exercises the add-time failure path.
    // (text/select defs no longer persist on add — see the draft-row tests.)
    stubInvoke({
      get_properties: () => [],
      list_property_defs: () => defsPage([makeDef('weight', 'number')]),
      set_property: () => Promise.reject(new Error('backend set error')),
    })

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByText('Weight')).toBeInTheDocument()
    })

    const logged = vi.spyOn(logger, 'error')
    await user.click(screen.getByText('Weight'))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t('pageProperty.addFailed'))
    })
    expect(logged).toHaveBeenCalledWith(
      'PagePropertyTable',
      expect.any(String),
      { pageId: 'PAGE_1', key: 'weight' },
      expect.any(Error),
    )
  })

  it('get_properties rejection during handleAddFromDef shows addFailed toast', async () => {
    const user = userEvent.setup()
    let addPhase = false
    // Number def (see note above): still init-persists on add. The
    // reload AFTER that write is the one that fails, so `get_properties`
    // keys on the phase the `set_property` handler flips.
    stubInvoke({
      get_properties: () => {
        if (addPhase) throw new Error('backend reload error')
        return []
      },
      list_property_defs: () => defsPage([makeDef('weight', 'number')]),
      set_property: () => {
        addPhase = true
        return setPropertyResult
      },
    })

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByText('Weight')).toBeInTheDocument()
    })

    await user.click(screen.getByText('Weight'))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t('pageProperty.addFailed'))
    })
  })

  // The rejection this renders is now a real one: `create_property_def`
  // refuses to declare a type over a key whose existing values contradict it,
  // and the reason (which key, how many values, what shape) is the whole point.
  //
  // The mock used to `throw new Error(...)`, which no backend rejection ever
  // looks like: `typedError` RETHROWS an `Error` and returns everything else as
  // data, so `unwrap` throws the deserialized `AppError` OBJECT. The old
  // `err instanceof Error ? err.message : undefined` was therefore false for
  // every real rejection and the branch this test claimed to cover was dead —
  // green on a shape the backend cannot produce. The mock now rejects with the
  // wire shape.
  it('create_property_def rejection shows the validation message from backend', async () => {
    const user = userEvent.setup()
    stubInvoke({
      get_properties: () => [],
      list_property_defs: () => defsPage([]),
      create_property_def: () => {
        const rejection: AppError = {
          kind: 'validation',
          code: null,
          message:
            "cannot declare property 'status' as 'text': 2 value(s) already stored under this " +
            'key would be rejected by that type (2 stored as number).',
        }
        throw rejection
      },
    })

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.searchLabel'))).toBeInTheDocument()
    })

    await user.type(screen.getByLabelText(t('pageProperty.searchLabel')), 'status')

    await waitFor(() => {
      expect(screen.getByText(/Create "status"/)).toBeInTheDocument()
    })
    await user.click(screen.getByText(/Create "status"/))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /create definition/i })).toBeInTheDocument()
    })
    await user.click(screen.getByRole('button', { name: /create definition/i }))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(
        expect.stringContaining("cannot declare property 'status' as 'text'"),
      )
    })
    // ...and never the generic fallback, which is what the user got before.
    expect(mockedToastError).not.toHaveBeenCalledWith(t('property.createDefFailed'))
  })

  // The other half: a TRANSPORT failure (a real `Error`, which
  // `typedError` rethrows) is not a message written for a user, so it keeps the
  // localized toast. Without this, "show the reason" could be satisfied by
  // showing every thrown message.
  it('create_property_def transport Error shows the localized fallback', async () => {
    const user = userEvent.setup()
    stubInvoke({
      get_properties: () => [],
      list_property_defs: () => defsPage([]),
      create_property_def: () => Promise.reject(new Error('ipc channel closed')),
    })

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.searchLabel'))).toBeInTheDocument()
    })

    await user.type(screen.getByLabelText(t('pageProperty.searchLabel')), 'status')

    await waitFor(() => {
      expect(screen.getByText(/Create "status"/)).toBeInTheDocument()
    })
    await user.click(screen.getByText(/Create "status"/))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /create definition/i })).toBeInTheDocument()
    })
    await user.click(screen.getByRole('button', { name: /create definition/i }))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t('property.createDefFailed'))
    })
    expect(mockedToastError).not.toHaveBeenCalledWith('ipc channel closed')
  })

  it('create_property_def rejection without message shows fallback toast', async () => {
    const user = userEvent.setup()
    stubInvoke({
      get_properties: () => [],
      list_property_defs: () => defsPage([]),
      create_property_def: () => {
        const err = new Error()
        Reflect.set(err, 'message', undefined)
        throw err
      },
    })

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.searchLabel'))).toBeInTheDocument()
    })

    await user.type(screen.getByLabelText(t('pageProperty.searchLabel')), 'newprop')

    await waitFor(() => {
      expect(screen.getByText(/Create "newprop"/)).toBeInTheDocument()
    })
    await user.click(screen.getByText(/Create "newprop"/))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /create definition/i })).toBeInTheDocument()
    })
    await user.click(screen.getByRole('button', { name: /create definition/i }))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t('property.createDefFailed'))
    })
  })

  it('set_property rejection during handleCreateDef shows error toast', async () => {
    const user = userEvent.setup()
    // Text/select defs no longer init-persist on create (see the
    // "creates a draft row" tests), so this exercises the init-persist
    // failure path with a number def instead, which still calls
    // `set_property` immediately after creation.
    stubInvoke({
      get_properties: () => [],
      list_property_defs: () => defsPage([]),
      create_property_def: (args) =>
        withOps(
          makeDef(
            (args['key'] as string | undefined) ?? 'myprop',
            (args['valueType'] as string | undefined) ?? 'number',
          ),
        ),
      // The wire shape a real `set_property` rejection has (an
      // `AppError` OBJECT, which is what `unwrap` throws), not an `Error`,
      // which `typedError` rethrows and no backend rejection ever produces.
      set_property: () => {
        const rejection: AppError = {
          kind: 'validation',
          code: null,
          message: 'set failed after create',
        }
        throw rejection
      },
    })

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.searchLabel'))).toBeInTheDocument()
    })

    await user.type(screen.getByLabelText(t('pageProperty.searchLabel')), 'myprop')

    await waitFor(() => {
      expect(screen.getByText(/Create "myprop"/)).toBeInTheDocument()
    })
    await user.click(screen.getByText(/Create "myprop"/))

    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.valueTypeLabel'))).toBeInTheDocument()
    })
    const select = screen.getByLabelText(t('pageProperty.valueTypeLabel')) as HTMLSelectElement
    await user.selectOptions(select, 'number')

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /create definition/i })).toBeInTheDocument()
    })
    await user.click(screen.getByRole('button', { name: /create definition/i }))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('set failed after create')
    })
  })

  it('component does not crash when all invoke calls reject on mount', async () => {
    const fail = () => Promise.reject(new Error('total failure'))
    stubInvoke({ get_properties: fail, list_property_defs: fail })

    const { container } = render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t('pageProperty.loadFailed'))
    })

    // Component should not crash — should either render nothing or a degraded state
    expect(container).toBeTruthy()
  })
})

describe('PagePropertyTable accessibility', () => {
  it('the open dialog has no a11y violations', async () => {
    setupMock([makeProp('author', { value_text: 'Alice' })], [makeDef('author', 'text')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.valueLabel', { key: 'author' })),
      ).toBeInTheDocument()
    })

    await waitFor(async () => {
      const results = await axe(screen.getByRole('dialog'))
      expect(results).toHaveNoViolations()
    })
  })
})

describe('PagePropertyTable validation and confirmation', () => {
  it('shows error toast when invalid number is entered', async () => {
    setupMock([makeProp('priority', { value_num: 1 })], [makeDef('priority', 'number')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.valueLabel', { key: 'priority' })),
      ).toBeInTheDocument()
    })

    const input = screen.getByLabelText(
      t('pageProperty.valueLabel', { key: 'priority' }),
    ) as HTMLInputElement
    // Override the value property to bypass jsdom's number-input sanitization
    // (jsdom rejects non-numeric characters on type="number" inputs)
    Object.defineProperty(input, 'value', {
      value: 'abc',
      writable: true,
      configurable: true,
    })
    fireEvent.change(input)
    fireEvent.blur(input)

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t('property.invalidNumber'))
    })
  })

  it('shows confirmation dialog before deleting property', async () => {
    const user = userEvent.setup()
    setupMock([makeProp('author', { value_text: 'Alice' })], [makeDef('author', 'text')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.deletePropertyLabel', { key: 'author' })),
      ).toBeInTheDocument()
    })

    await user.click(
      screen.getByLabelText(t('pageProperty.deletePropertyLabel', { key: 'author' })),
    )

    await waitFor(() => {
      expect(screen.getByText('Delete the property “Author” from this page?')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Cancel/i })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: t('property.delete') })).toBeInTheDocument()
    })
  })

  it('does not delete until confirmation', async () => {
    const user = userEvent.setup()
    setupMock([makeProp('author', { value_text: 'Alice' })], [makeDef('author', 'text')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.deletePropertyLabel', { key: 'author' })),
      ).toBeInTheDocument()
    })

    await user.click(
      screen.getByLabelText(t('pageProperty.deletePropertyLabel', { key: 'author' })),
    )

    // Dialog should be open
    await waitFor(() => {
      expect(screen.getByText('Delete the property “Author” from this page?')).toBeInTheDocument()
    })

    // deleteProperty should NOT have been called yet
    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_property', expect.anything())

    // Cancel the dialog
    await user.click(screen.getByRole('button', { name: /Cancel/i }))

    // Dialog should be closed and deleteProperty still not called
    await waitFor(() => {
      expect(
        screen.queryByText('Delete the property “Author” from this page?'),
      ).not.toBeInTheDocument()
    })
    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_property', expect.anything())
  })
})

describe('PagePropertyTable edit select options', () => {
  it('shows edit options (pencil) button for select properties', async () => {
    setupMock(
      [makeProp('stage', { value_text: 'TODO' })],
      [makeDef('stage', 'select', '["TODO","DOING","DONE"]')],
    )

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.editOptionsLabel', { key: 'stage' })),
      ).toBeInTheDocument()
    })
  })

  it('does not show edit options button for non-select properties', async () => {
    setupMock([makeProp('author', { value_text: 'Alice' })], [makeDef('author', 'text')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.valueLabel', { key: 'author' })),
      ).toBeInTheDocument()
    })
    expect(screen.queryByLabelText(/Edit options for/)).not.toBeInTheDocument()
  })

  it('opens popover with current options listed', async () => {
    const user = userEvent.setup()
    setupMock(
      [makeProp('stage', { value_text: 'TODO' })],
      [makeDef('stage', 'select', '["TODO","DOING","DONE"]')],
    )

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.editOptionsLabel', { key: 'stage' })),
      ).toBeInTheDocument()
    })

    await user.click(screen.getByLabelText(t('pageProperty.editOptionsLabel', { key: 'stage' })))

    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.newOptionLabel'))).toBeInTheDocument()
      // All three options should be listed in the popover
      expect(
        screen.getByLabelText(t('pageProperty.removeOptionLabel', { option: 'TODO' })),
      ).toBeInTheDocument()
      expect(
        screen.getByLabelText(t('pageProperty.removeOptionLabel', { option: 'DOING' })),
      ).toBeInTheDocument()
      expect(
        screen.getByLabelText(t('pageProperty.removeOptionLabel', { option: 'DONE' })),
      ).toBeInTheDocument()
    })
  })

  it('can add a new option and save', async () => {
    const user = userEvent.setup()
    setupMock(
      [makeProp('stage', { value_text: 'TODO' })],
      [makeDef('stage', 'select', '["TODO","DOING"]')],
    )

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.editOptionsLabel', { key: 'stage' })),
      ).toBeInTheDocument()
    })

    await user.click(screen.getByLabelText(t('pageProperty.editOptionsLabel', { key: 'stage' })))

    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.newOptionLabel'))).toBeInTheDocument()
    })

    await user.type(screen.getByLabelText(t('pageProperty.newOptionLabel')), 'DONE')
    await user.click(screen.getByLabelText(t('pageProperty.addOptionLabel')))

    // Click Save
    await user.click(screen.getByRole('button', { name: /save options/i }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('update_property_def_options', {
        spaceId: SEED_IDS.SPACE_PERSONAL,
        key: 'stage',
        options: '["TODO","DOING","DONE"]',
      })
    })
  })

  it('can remove an option and save', async () => {
    const user = userEvent.setup()
    setupMock(
      [makeProp('stage', { value_text: 'TODO' })],
      [makeDef('stage', 'select', '["TODO","DOING","DONE"]')],
    )

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.editOptionsLabel', { key: 'stage' })),
      ).toBeInTheDocument()
    })

    await user.click(screen.getByLabelText(t('pageProperty.editOptionsLabel', { key: 'stage' })))

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.removeOptionLabel', { option: 'DOING' })),
      ).toBeInTheDocument()
    })

    // Remove "DOING"
    await user.click(
      screen.getByLabelText(t('pageProperty.removeOptionLabel', { option: 'DOING' })),
    )

    // Click Save
    await user.click(screen.getByRole('button', { name: /save options/i }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('update_property_def_options', {
        spaceId: SEED_IDS.SPACE_PERSONAL,
        key: 'stage',
        options: '["TODO","DONE"]',
      })
    })
  })

  it('shows error toast when save fails', async () => {
    const user = userEvent.setup()
    stubInvoke({
      get_properties: () => [makeProp('stage', { value_text: 'TODO' })],
      list_property_defs: () => defsPage([makeDef('stage', 'select', '["TODO","DOING"]')]),
      update_property_def_options: () => Promise.reject(new Error('backend error')),
    })

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.editOptionsLabel', { key: 'stage' })),
      ).toBeInTheDocument()
    })

    await user.click(screen.getByLabelText(t('pageProperty.editOptionsLabel', { key: 'stage' })))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /save options/i })).toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: /save options/i }))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t('pageProperty.updateOptionsFailed'))
    })
  })
})

describe('PagePropertyTable task-only property filtering', () => {
  it('filters out task-only and non-deletable properties from add-property options', async () => {
    setupMock(
      [],
      [
        makeDef('effort', 'number'),
        makeDef('assignee', 'text'),
        makeDef('location', 'text'),
        makeDef('due_date', 'date'),
        makeDef('created_at', 'date'),
        makeDef('custom_prop', 'text'),
      ],
    )

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.pickerLabel'))).toBeInTheDocument()
    })

    // Task-only properties should be filtered
    expect(screen.queryByText('Effort')).not.toBeInTheDocument()
    expect(screen.queryByText('Assignee')).not.toBeInTheDocument()
    expect(screen.queryByText('Location')).not.toBeInTheDocument()
    // Non-deletable builtin properties should be filtered
    expect(screen.queryByText('Due Date')).not.toBeInTheDocument()
    expect(screen.queryByText('Created At')).not.toBeInTheDocument()
    // Custom properties should remain
    expect(screen.getByText('Custom Prop')).toBeInTheDocument()
  })

  it('shows ref-type properties in add-property options', async () => {
    setupMock([], [makeDef('linked_page', 'ref'), makeDef('notes', 'text')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.pickerLabel'))).toBeInTheDocument()
    })

    expect(screen.getByText('Linked Page')).toBeInTheDocument()
    expect(screen.getByText('Notes')).toBeInTheDocument()
  })

  // A ref with no target is a row with no value, which the backend
  // refuses (`validate_set_property`): the row is a draft until a page is picked.
  it('clicking a ref definition opens a draft row with its page picker and writes nothing', async () => {
    const user = userEvent.setup()
    setupMock([], [makeDef('linked_page', 'ref')])

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByText('Linked Page')).toBeInTheDocument()
    })

    await user.click(screen.getByText('Linked Page'))

    expect(
      await screen.findByRole('button', {
        name: t('pageProperty.valueLabel', { key: 'linked_page' }),
      }),
    ).toBeInTheDocument()
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
  })
})

describe('PagePropertyTable shows the page’s own task fields', () => {
  const PAGE_ID = SEED_IDS.PAGE_QUICK_NOTES

  beforeEach(() => {
    seedBlocks()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
    useUndoStore.setState({ pages: new Map() })
  })

  it('shows the ones it has, sets them and takes them away, each to be undone', async () => {
    Object.assign(blocks.get(PAGE_ID) ?? {}, { todo_state: 'TODO', due_date: '2026-03-05' })
    const user = userEvent.setup()
    const { container } = render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    const label = (key: string) => t('pageProperty.valueLabel', { key })

    const state = await screen.findByLabelText(label('todo_state'))
    expect(screen.getByLabelText(label('due_date'))).toBeInTheDocument()
    expect(screen.queryByLabelText(label('priority'))).not.toBeInTheDocument()
    expect(screen.queryByLabelText(label('scheduled_date'))).not.toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()

    await user.selectOptions(state, 'DOING')
    await waitFor(() => expect(blocks.get(PAGE_ID)?.['todo_state']).toBe('DOING'))

    await user.click(
      screen.getByRole('button', {
        name: t('pageProperty.deletePropertyLabel', { key: 'due_date' }),
      }),
    )
    await waitFor(() => {
      expect(screen.queryByLabelText(label('due_date'))).not.toBeInTheDocument()
    })
    expect(blocks.get(PAGE_ID)?.['due_date']).toBeNull()
    // One step or two, by how soon the second write followed.
    const steps = useUndoStore.getState().pages.get(PAGE_ID)?.undoStack ?? []
    expect(steps.flatMap(({ refs }) => refs)).toHaveLength(2)
  })
})

describe('PagePropertyTable removing the repeat rule against the real tauri-mock (#5160)', () => {
  const PAGE_ID = SEED_IDS.PAGE_QUICK_NOTES

  beforeEach(() => {
    seedBlocks()
    const row = (key: string, overrides: Partial<PropertyRow>) => ({
      ...makeProp(key),
      ...overrides,
    })
    properties.set(
      PAGE_ID,
      new Map([
        ['repeat', row('repeat', { value_text: 'daily' })],
        ['repeat-count', row('repeat-count', { value_num: 3 })],
        ['repeat-seq', row('repeat-seq', { value_num: 2 })],
      ]),
    )
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  })

  it('offers delete for the rule and its limit, not the occurrence count, and the rule takes both', async () => {
    const user = userEvent.setup()
    const deleteLabel = (key: string) => t('pageProperty.deletePropertyLabel', { key })
    const { container } = render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    const removeRule = await screen.findByLabelText(deleteLabel('repeat'))
    expect(screen.getByLabelText(deleteLabel('repeat-count'))).toBeInTheDocument()
    expect(screen.queryByLabelText(deleteLabel('repeat-seq'))).not.toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()

    useUndoStore.setState({ pages: new Map() })
    await user.click(removeRule)
    await user.click(await screen.findByRole('button', { name: t('property.delete') }))

    await waitFor(() => {
      expect(properties.get(PAGE_ID)?.size).toBe(0)
    })
    expect(useUndoStore.getState().pages.get(PAGE_ID)?.undoStack).toHaveLength(1)
    await waitFor(() => {
      expect(screen.queryByLabelText(deleteLabel('repeat-count'))).not.toBeInTheDocument()
    })
  })
})

// ── #2792 — add-from-definition against the REAL tauri-mock ────────────────
//
// Every test above stubs `invoke` directly with hand-written command
// responses, which is exactly why the empty-`value_text` bug (the
// PagePropertyTable sibling of #2656) was latent: the stubs never modeled
// the backend's `set_property` value validation, so an invalid empty write
// would have "succeeded" silently. This block instead routes the mocked
// `invoke` through the real `dispatch()` from `@/lib/tauri-mock/handlers`,
// whose `assertValidSetPropertyValue` mirrors `op.rs::validate_property_value`
// and rejects an empty `value_text` (and an out-of-options select value).
// Follows the draft-row test pattern from `BlockPropertyDrawer.test.tsx`.
describe('PagePropertyTable add-from-definition against the real tauri-mock (#2792)', () => {
  const PAGE_ID = SEED_IDS.PAGE_QUICK_NOTES

  beforeEach(() => {
    seedBlocks()
    // Start this page from a clean, deterministic property list.
    properties.set(PAGE_ID, new Map())
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  })

  it('text add-from-def creates an editable draft WITHOUT an empty set_property', async () => {
    const user = userEvent.setup()
    // `context` is a seeded text-typed property definition (see tauri-mock/seed.ts).
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByText('Context')).toBeInTheDocument()
    })
    await user.click(screen.getByText('Context'))

    // An editable draft input appears…
    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.valueLabel', { key: 'context' })),
      ).toBeInTheDocument()
    })
    // …and NO empty-value set_property was fired. Without the fix this
    // calls `set_property` with `value_text: ''`, which the real mock's
    // `assertValidSetPropertyValue` rejects (mirroring the backend) — that
    // rejection would otherwise surface as an addFailed toast.
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
    expect(mockedToastError).not.toHaveBeenCalled()
  })

  // A number that holds one value writes 0 when added; a list of numbers has no
  // empty value.
  it('adds a number def that holds several values as a draft, writing no value', async () => {
    const user = userEvent.setup()
    await dispatch('create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'scores',
      valueType: 'number',
      options: null,
      multiple: true,
    })
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    await user.click(await screen.findByText('Scores'))

    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.valueLabel', { key: 'scores' })),
      ).toBeInTheDocument()
    })
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
    expect(properties.get(PAGE_ID)?.get('scores')).toBeUndefined()
    expect(mockedToastError).not.toHaveBeenCalled()
  })

  it('persists a non-empty text draft save via the real mock', async () => {
    const user = userEvent.setup()
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByText('Context')).toBeInTheDocument()
    })
    await user.click(screen.getByText('Context'))

    const input = await screen.findByLabelText(t('pageProperty.valueLabel', { key: 'context' }))
    await user.type(input, 'work')
    await user.tab()

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'set_property',
        expect.objectContaining({
          blockId: PAGE_ID,
          key: 'context',
          value: expect.objectContaining({ value_text: 'work' }),
        }),
      )
    })
    // Actually persisted in the mock store, not just called.
    expect(properties.get(PAGE_ID)?.get('context')?.['value_text']).toBe('work')
    expect(mockedToastError).not.toHaveBeenCalled()
  })

  it('drops an empty text draft on blur without any set_property call', async () => {
    const user = userEvent.setup()
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByText('Context')).toBeInTheDocument()
    })
    await user.click(screen.getByText('Context'))

    const input = await screen.findByLabelText(t('pageProperty.valueLabel', { key: 'context' }))
    input.focus()
    await user.tab() // blur with no value entered → draft dropped

    await waitFor(() => {
      expect(
        screen.queryByLabelText(t('pageProperty.valueLabel', { key: 'context' })),
      ).not.toBeInTheDocument()
    })
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
    expect(properties.get(PAGE_ID)?.get('context')).toBeUndefined()
  })

  it('select add-from-def creates a draft; picking a valid option persists via the real mock', async () => {
    const user = userEvent.setup()
    // `project` is a seeded select-typed def with options alpha/beta/gamma.
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByText('Project')).toBeInTheDocument()
    })
    await user.click(screen.getByText('Project'))

    // Draft select renders with the definition's seeded options and no
    // premature set_property call (the empty-value bug — and, for select,
    // an invalid-option write — are both guarded by the real mock).
    const select = await screen.findByLabelText(t('pageProperty.valueLabel', { key: 'project' }))
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())

    await user.selectOptions(select, 'alpha')

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'set_property',
        expect.objectContaining({
          blockId: PAGE_ID,
          key: 'project',
          value: expect.objectContaining({ value_text: 'alpha' }),
        }),
      )
    })
    expect(properties.get(PAGE_ID)?.get('project')?.['value_text']).toBe('alpha')
    expect(mockedToastError).not.toHaveBeenCalled()
  })

  it('number and boolean defs still init-persist immediately via the real mock', async () => {
    const user = userEvent.setup()
    spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).set('weight', {
      key: 'weight',
      value_type: 'number',
      options: null,
      created_at: new Date().toISOString(),
      builtin: false,
    })
    spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).set('is_featured', {
      key: 'is_featured',
      value_type: 'boolean',
      options: null,
      created_at: new Date().toISOString(),
      builtin: false,
    })

    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    await waitFor(() => {
      expect(screen.getByText('Weight')).toBeInTheDocument()
      expect(screen.getByText('Is Featured')).toBeInTheDocument()
    })

    await user.click(screen.getByText('Weight'))
    await waitFor(() => {
      expect(properties.get(PAGE_ID)?.get('weight')?.['value_num']).toBe(0)
    })

    // Picking a definition closes the popover — reopen it for the second pick.
    await user.click(screen.getByRole('button', { name: 'Add property' }))
    await waitFor(() => {
      expect(screen.getByText('Is Featured')).toBeInTheDocument()
    })
    await user.click(screen.getByText('Is Featured'))
    await waitFor(() => {
      expect(properties.get(PAGE_ID)?.get('is_featured')?.['value_bool']).toBe(0)
    })
    expect(mockedToastError).not.toHaveBeenCalled()
  })
})

// ── #2804 — create-definition flow against the REAL tauri-mock ─────────────
//
// #2792 fixed the empty-`value_text` bug for `handleAddFromDef` (adding an
// EXISTING def); `handleCreateDef` (defining a brand-new def via the
// "Create definition" flow, which defaults to type `text`) had the same
// root cause and is fixed here. Mirrors the "add-from-definition against the
// real tauri-mock" block above: the mocked `invoke` routes through
// the real `dispatch()` so `assertValidSetPropertyValue` enforces the
// empty-value rule the hand-rolled stubs above never modeled.
describe('PagePropertyTable create-def flow against the real tauri-mock (#2804)', () => {
  const PAGE_ID = SEED_IDS.PAGE_QUICK_NOTES

  beforeEach(() => {
    seedBlocks()
    // Start this page from a clean, deterministic property list (mirrors the
    // #2792 block above).
    properties.set(PAGE_ID, new Map())
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  })

  /** Drives the popover through "Create '<key>'" up to clicking "Create definition" (type stays the default: text). */
  async function createTextDef(user: ReturnType<typeof userEvent.setup>, key: string) {
    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.searchLabel'))).toBeInTheDocument()
    })
    await user.type(screen.getByLabelText(t('pageProperty.searchLabel')), key)

    await waitFor(() => {
      expect(screen.getByText(new RegExp(`Create "${key}"`))).toBeInTheDocument()
    })
    await user.click(screen.getByText(new RegExp(`Create "${key}"`)))

    await waitFor(() => {
      expect(screen.getByLabelText(t('pageProperty.valueTypeLabel'))).toBeInTheDocument()
    })
    await user.click(screen.getByRole('button', { name: /create definition/i }))
  }

  it('creates a text def and adds a draft row WITHOUT an empty set_property', async () => {
    const user = userEvent.setup()
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    await createTextDef(user, 'newfield')

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('create_property_def', {
        spaceId: SEED_IDS.SPACE_PERSONAL,
        key: 'newfield',
        valueType: 'text',
        options: null,
        multiple: null,
        description: null,
      })
    })
    expect(spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).get('newfield')).toBeTruthy()

    // A draft row renders for value entry…
    await waitFor(() => {
      expect(
        screen.getByLabelText(t('pageProperty.valueLabel', { key: 'newfield' })),
      ).toBeInTheDocument()
    })
    // …and NO empty-value set_property was fired. Without the fix this
    // calls `set_property` with `value_text: ''`, which the real mock's
    // `assertValidSetPropertyValue` rejects (mirroring the backend).
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
    expect(mockedToastError).not.toHaveBeenCalled()
  })

  it('keeps the value of a key the page holds when its name is created again', async () => {
    const user = userEvent.setup()
    await dispatch('create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'mileage',
      valueType: 'number',
      options: null,
      multiple: null,
      description: null,
    })
    await dispatch('set_property', { blockId: PAGE_ID, key: 'mileage', value: { value_num: 42 } })
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    await createTextDef(user, 'mileage')

    await waitFor(() =>
      expect(screen.queryByLabelText(t('pageProperty.searchLabel'))).not.toBeInTheDocument(),
    )
    expect(properties.get(PAGE_ID)?.get('mileage')?.['value_num']).toBe(42)
  })

  it('persists a non-empty draft save after create-def, persisting both the def and the value', async () => {
    const user = userEvent.setup()
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    await createTextDef(user, 'newfield')

    const input = await screen.findByLabelText(t('pageProperty.valueLabel', { key: 'newfield' }))
    await user.type(input, 'work')
    await user.tab()

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'set_property',
        expect.objectContaining({
          blockId: PAGE_ID,
          key: 'newfield',
          value: expect.objectContaining({ value_text: 'work' }),
        }),
      )
    })
    // Both the definition and the value actually landed in the mock store,
    // not just the invoke call.
    expect(spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).get('newfield')).toMatchObject({
      key: 'newfield',
      value_type: 'text',
    })
    expect(properties.get(PAGE_ID)?.get('newfield')?.['value_text']).toBe('work')
    expect(mockedToastError).not.toHaveBeenCalled()
  })

  it('drops an empty draft on blur after create-def without any set_property call', async () => {
    const user = userEvent.setup()
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    await createTextDef(user, 'newfield')

    const input = await screen.findByLabelText(t('pageProperty.valueLabel', { key: 'newfield' }))
    input.focus()
    await user.tab() // blur with no value entered → draft dropped

    await waitFor(() => {
      expect(
        screen.queryByLabelText(t('pageProperty.valueLabel', { key: 'newfield' })),
      ).not.toBeInTheDocument()
    })
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
    // The def itself was still created — only the value write was skipped.
    expect(spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).get('newfield')).toBeTruthy()
    expect(properties.get(PAGE_ID)?.get('newfield')).toBeUndefined()
  })

  // A list has no empty value to write, whatever its item type: a
  // number that holds one value writes 0 at once (`set_property rejection
  // during handleCreateDef` above), a list of numbers opens a draft row.
  it('creates a number def that holds several values and writes no value for it', async () => {
    const user = userEvent.setup()
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    await user.type(await screen.findByLabelText(t('pageProperty.searchLabel')), 'scores')
    await user.click(await screen.findByText(/Create "scores"/))
    await user.selectOptions(
      await screen.findByLabelText(t('pageProperty.valueTypeLabel')),
      'number',
    )
    await user.click(screen.getByRole('checkbox', { name: t('properties.holdsSeveralValues') }))
    await user.click(screen.getByRole('button', { name: /create definition/i }))

    await waitFor(() => {
      expect(spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).get('scores')).toMatchObject({
        value_type: 'number',
        multiple: true,
      })
    })
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
    expect(properties.get(PAGE_ID)?.get('scores')).toBeUndefined()
    expect(mockedToastError).not.toHaveBeenCalled()
  })

  // The backend refuses a select definition without options.
  it('creates a select def only with its options, then saves one of them', async () => {
    const user = userEvent.setup()
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    await user.type(await screen.findByLabelText(t('pageProperty.searchLabel')), 'size')
    await user.click(await screen.findByText(/Create "size"/))
    await user.selectOptions(
      await screen.findByLabelText(t('pageProperty.valueTypeLabel')),
      'select',
    )
    const create = screen.getByRole('button', { name: /create definition/i })
    expect(create).toBeDisabled()

    await user.type(screen.getByLabelText(t('properties.newSelectOptions')), 'small, large')
    await user.click(create)
    await user.selectOptions(
      await screen.findByLabelText(t('pageProperty.valueLabel', { key: 'size' })),
      'large',
    )

    await waitFor(() => {
      expect(properties.get(PAGE_ID)?.get('size')?.['value_text']).toBe('large')
    })
    expect(spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).get('size')).toMatchObject({
      value_type: 'select',
      options: '["small","large"]',
    })
    expect(mockedToastError).not.toHaveBeenCalled()
  })
})

// Sync, MCP and undo write page properties without going through this
// table, so it refetches on `invalidatePropertyCaches()`.
describe('PagePropertyTable refetch on property changes made elsewhere (#5287)', () => {
  const PAGE_ID = SEED_IDS.PAGE_QUICK_NOTES
  const valueLabel = (key: string) => t('pageProperty.valueLabel', { key })

  beforeEach(() => {
    seedBlocks()
    properties.set(PAGE_ID, new Map())
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  })

  it('shows the value a page-level undo restored', async () => {
    const user = userEvent.setup()
    properties.set(PAGE_ID, new Map([['context', makeProp('context', { value_text: 'draft' })]]))
    useUndoStore.getState().beginVisit(PAGE_ID)
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    const input = await screen.findByLabelText(valueLabel('context'))
    expect(input).toHaveValue('draft')
    await user.clear(input)
    await user.type(input, 'final')
    await user.tab()
    await waitFor(() => {
      expect(properties.get(PAGE_ID)?.get('context')?.['value_text']).toBe('final')
    })

    await act(async () => {
      expect(await performPageUndo(PAGE_ID)).toBe(true)
    })

    expect(properties.get(PAGE_ID)?.get('context')?.['value_text']).toBe('draft')
    await waitFor(() => {
      expect(screen.getByLabelText(valueLabel('context'))).toHaveValue('draft')
    })
  })

  it('keeps a draft row added before the save of another property answers', async () => {
    const user = userEvent.setup()
    properties.set(PAGE_ID, new Map([['project', makeProp('project', { value_text: 'alpha' })]]))
    const answer = deferred<void>()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'set_property') await answer.promise
      return dispatch(cmd, args)
    })
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await user.selectOptions(await screen.findByLabelText(valueLabel('project')), 'beta')
    await openAddPicker()
    await user.click(await screen.findByText('Context'))
    expect(await screen.findByLabelText(valueLabel('context'))).toBeInTheDocument()

    mockedInvoke.mockClear()
    answer.resolve(undefined)
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('get_properties', { blockId: PAGE_ID })
    })
    await act(async () => {})
    expect(screen.getByLabelText(valueLabel('project'))).toHaveValue('beta')
    expect(screen.getByLabelText(valueLabel('context'))).toBeInTheDocument()
  })

  it('shows a property written behind it and keeps an unsaved draft row', async () => {
    const user = userEvent.setup()
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    await user.click(await screen.findByText('Context'))
    expect(await screen.findByLabelText(valueLabel('context'))).toBeInTheDocument()

    // A synced device or an MCP agent sets `project` on this page.
    dispatch('set_property', {
      blockId: PAGE_ID,
      key: 'project',
      value: {
        value_text: 'beta',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
    act(() => {
      invalidatePropertyCaches()
    })

    await waitFor(() => {
      expect(screen.getByLabelText(valueLabel('project'))).toHaveValue('beta')
    })
    expect(screen.getByLabelText(valueLabel('context'))).toBeInTheDocument()
  })

  // Settings › Properties, a synced device or MCP edits the definition.
  it("offers a select's options added to its definition elsewhere", async () => {
    const SPACE = SEED_IDS.SPACE_PERSONAL
    dispatch('create_property_def', {
      spaceId: SPACE,
      key: 'phase',
      valueType: 'select',
      options: '["alpha","beta"]',
      multiple: null,
    })
    properties.set(PAGE_ID, new Map([['phase', makeProp('phase', { value_text: 'alpha' })]]))
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()
    const optionsOf = () =>
      Array.from((screen.getByLabelText(valueLabel('phase')) as HTMLSelectElement).options).map(
        (o) => o.value,
      )
    await waitFor(() => {
      expect(optionsOf()).toContain('beta')
    })

    dispatch('update_property_def_options', {
      spaceId: SPACE,
      key: 'phase',
      options: '["alpha","beta","gamma"]',
    })
    act(() => {
      invalidatePropertyCaches()
    })

    await waitFor(() => {
      expect(optionsOf()).toContain('gamma')
    })
  })

  it('drops an unsaved draft row when the page changes', async () => {
    const OTHER = SEED_IDS.PAGE_PROJECTS
    properties.set(OTHER, new Map([['reviewer', makeProp('reviewer', { value_text: 'x' })]]))
    const user = userEvent.setup()
    const { rerender } = render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    await user.click(await screen.findByText('Context'))
    expect(await screen.findByLabelText(valueLabel('context'))).toBeInTheDocument()

    rerender(<PagePropertyTable pageId={OTHER} open onOpenChange={noop} />)
    await openAddPicker()
    await waitFor(() => {
      expect(screen.getByLabelText(valueLabel('reviewer'))).toHaveValue('x')
    })
    expect(screen.queryByLabelText(valueLabel('context'))).not.toBeInTheDocument()
  })

  it('does not take the next page’s row of the same key for that draft', async () => {
    const OTHER = SEED_IDS.PAGE_PROJECTS
    properties.set(OTHER, new Map([['context', makeProp('context', { value_text: 'kept' })]]))
    const user = userEvent.setup()
    const { rerender } = render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()
    await user.click(await screen.findByText('Context'))
    expect(await screen.findByLabelText(valueLabel('context'))).toHaveValue('')

    rerender(<PagePropertyTable pageId={OTHER} open onOpenChange={noop} />)
    await waitFor(() => expect(screen.getByLabelText(valueLabel('context'))).toHaveValue('kept'))
    mockedInvoke.mockClear()
    await user.click(screen.getByLabelText(valueLabel('context')))
    await user.tab()
    await act(async () => {})
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
  })

  it('drops an unsaved draft row when returning to a page whose properties are cached', async () => {
    const OTHER = SEED_IDS.PAGE_PROJECTS
    properties.set(OTHER, new Map([['reviewer', makeProp('reviewer', { value_text: 'x' })]]))
    const user = userEvent.setup()
    const { rerender } = render(<PagePropertyTable pageId={OTHER} open onOpenChange={noop} />)
    await openAddPicker()
    expect(await screen.findByLabelText(valueLabel('reviewer'))).toHaveValue('x')

    rerender(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()
    await user.click(await screen.findByText('Context'))
    expect(await screen.findByLabelText(valueLabel('context'))).toBeInTheDocument()

    rerender(<PagePropertyTable pageId={OTHER} open onOpenChange={noop} />)
    await openAddPicker()
    expect(await screen.findByLabelText(valueLabel('reviewer'))).toHaveValue('x')
    expect(screen.queryByLabelText(valueLabel('context'))).not.toBeInTheDocument()
  })

  it('ignores the answer for a page it already left', async () => {
    const OTHER = SEED_IDS.PAGE_PROJECTS
    properties.set(PAGE_ID, new Map([['context', makeProp('context', { value_text: 'old' })]]))
    properties.set(OTHER, new Map([['reviewer', makeProp('reviewer', { value_text: 'x' })]]))
    let answerOldPage = () => {}
    const oldPageAnswered = new Promise<void>((resolve) => {
      answerOldPage = resolve
    })
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'get_properties' && (args as { blockId: string }).blockId === PAGE_ID) {
        await oldPageAnswered
      }
      return dispatch(cmd, args)
    })
    const { rerender } = render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    rerender(<PagePropertyTable pageId={OTHER} open onOpenChange={noop} />)
    expect(await screen.findByLabelText(valueLabel('reviewer'))).toHaveValue('x')

    await act(async () => {
      answerOldPage()
      await oldPageAnswered
    })

    expect(screen.queryByLabelText(valueLabel('context'))).not.toBeInTheDocument()
    expect(screen.getByLabelText(valueLabel('reviewer'))).toHaveValue('x')
  })
})

// Removing a ref draft before a page is picked writes nothing: the page
// never held the key, and the undo of a DeleteProperty for it fails, which
// aborts the page's undo group.
describe('PagePropertyTable removing a ref draft against the real tauri-mock (#5862)', () => {
  const PAGE_ID = SEED_IDS.PAGE_QUICK_NOTES
  const valueLabel = (key: string) => t('pageProperty.valueLabel', { key })
  const removeOwner = () =>
    screen.getByRole('button', { name: t('pageProperty.deletePropertyLabel', { key: 'owner' }) })

  beforeEach(() => {
    seedBlocks()
    properties.set(PAGE_ID, new Map())
    spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).set('owner', makeDef('owner', 'ref'))
    useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  })

  /** Render the table, add an `owner` ref draft and return its page picker. */
  async function addOwnerDraft(user: ReturnType<typeof userEvent.setup>) {
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()
    await user.click(await screen.findByText('Owner'))
    return screen.findByRole('button', { name: valueLabel('owner') })
  }

  it('removed before a page is picked, writes no delete', async () => {
    const user = userEvent.setup()
    await addOwnerDraft(user)

    await user.click(removeOwner())
    await user.click(await screen.findByRole('button', { name: t('property.delete') }))

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: valueLabel('owner') })).not.toBeInTheDocument()
    })
    expect(opLog.filter((op) => op.op_type === 'delete_property')).toEqual([])
    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_property', expect.anything())
  })

  it('removed after a page is picked, deletes the stored value', async () => {
    const user = userEvent.setup()
    await user.click(await addOwnerDraft(user))
    await user.click(await screen.findByRole('button', { name: 'Getting Started' }))
    await waitFor(() => {
      expect(properties.get(PAGE_ID)?.has('owner')).toBe(true)
    })

    await user.click(removeOwner())
    await user.click(await screen.findByRole('button', { name: t('property.delete') }))

    await waitFor(() => {
      expect(properties.get(PAGE_ID)?.has('owner')).toBe(false)
    })
  })
})

// A select option renamed from the page's own options editor
// renames it across the space, and the table reads the page and the
// definition again, after the rename and after its Undo.
describe('PagePropertyTable renames a select option (#5841 S4)', () => {
  const PAGE_ID = SEED_IDS.PAGE_QUICK_NOTES
  const MTG_1 = SEED_IDS.BLOCK_MTG_1
  const valueLabel = t('pageProperty.valueLabel', { key: 'project' })

  beforeEach(() => {
    seedBlocks()
    properties.set(PAGE_ID, new Map([['project', makeProp('project', { value_text: 'alpha' })]]))
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  })

  function offered(): string[] {
    return Array.from(
      screen.getByLabelText(valueLabel).querySelectorAll('option'),
      (o) => o.textContent ?? '',
    )
  }

  async function renameFromTable(from: string, to: string): Promise<void> {
    const user = userEvent.setup()
    await user.click(
      await screen.findByRole('button', {
        name: t('pageProperty.editOptionsLabel', { key: 'project' }),
      }),
    )
    await user.click(
      await screen.findByRole('button', { name: t('properties.renameOption', { option: from }) }),
    )
    const input = screen.getByRole('textbox', {
      name: t('properties.renameOptionInput', { option: from }),
    })
    await user.clear(input)
    await user.type(input, to)
    await user.click(screen.getByRole('button', { name: t('properties.saveOptionName') }))
  }

  it("shows the new name on the page's value and in the definition's options", async () => {
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()
    await waitFor(() => {
      expect(screen.getByLabelText(valueLabel)).toHaveValue('alpha')
    })

    await renameFromTable('alpha', 'apollo')

    await waitFor(() => {
      expect(screen.getByLabelText(valueLabel)).toHaveValue('apollo')
    })
    expect(offered()).toEqual([t('pageProperty.emptyOption'), 'apollo', 'beta', 'gamma'])
    expect(properties.get(PAGE_ID)?.get('project')?.['value_text']).toBe('apollo')
    expect(properties.get(MTG_1)?.get('project')?.['value_text']).toBe('apollo')
  })

  it("the toast's Undo puts the old name back on the page and in the options", async () => {
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()
    await renameFromTable('alpha', 'apollo')
    await waitFor(() => {
      expect(screen.getByLabelText(valueLabel)).toHaveValue('apollo')
    })

    const message = t('propertiesView.optionRenamed', {
      key: 'project',
      from: 'alpha',
      to: 'apollo',
    })
    const call = vi.mocked(toast.success).mock.calls.find(([shown]) => shown === message)
    const action = (call?.[1] as { action?: { label: string; onClick: () => void } } | undefined)
      ?.action
    expect(action?.label).toBe(t('action.undo'))
    act(() => action?.onClick())

    await waitFor(() => {
      expect(screen.getByLabelText(valueLabel)).toHaveValue('alpha')
    })
    await waitFor(() => {
      expect(offered()).toEqual([t('pageProperty.emptyOption'), 'alpha', 'beta', 'gamma'])
    })
    expect(properties.get(MTG_1)?.get('project')?.['value_text']).toBe('alpha')
  })

  it("keeps the open page's redo: the rename is a space op, not one of the page's", async () => {
    const user = userEvent.setup()
    useUndoStore.getState().clearPage(PAGE_ID)
    render(
      <PageBlockStoreProvider pageId={PAGE_ID}>
        <PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />
      </PageBlockStoreProvider>,
    )
    await waitFor(() => {
      expect(screen.getByLabelText(valueLabel)).toHaveValue('alpha')
    })
    await user.selectOptions(screen.getByLabelText(valueLabel), 'beta')
    await waitFor(() => {
      expect(properties.get(PAGE_ID)?.get('project')?.['value_text']).toBe('beta')
    })
    await act(async () => {
      expect(await performPageUndo(PAGE_ID)).toBe(true)
    })
    expect(properties.get(PAGE_ID)?.get('project')?.['value_text']).toBe('alpha')

    // The select and the undo above both invalidated the property caches, and
    // that counter is debounced, so a bump is in flight here. Fold it into one
    // of this test's own and wait for that to land, or the rename's bump joins
    // the open window — the key then moves whether or not the rename
    // invalidated anything — or opens a second one and the count is a race.
    recordBlockPropertyChange()
    const settling = getBlockPropertyInvalidationKey()
    await waitFor(() => {
      expect(getBlockPropertyInvalidationKey()).toBe(settling + 1)
    })

    const chipsKey = getBlockPropertyInvalidationKey()
    await renameFromTable('alpha', 'apollo')
    await waitFor(() => {
      expect(screen.getByLabelText(valueLabel)).toHaveValue('apollo')
    })
    // The page's chips read their values again.
    await waitFor(() => {
      expect(getBlockPropertyInvalidationKey()).toBe(chipsKey + 1)
    })

    await act(async () => {
      await useUndoStore.getState().redo(PAGE_ID)
    })
    expect(properties.get(PAGE_ID)?.get('project')?.['value_text']).toBe('beta')
  })

  it("a refused rename shows the backend's reason and changes nothing", async () => {
    const refusal: AppError = {
      kind: 'validation',
      message: "'apollo' is already held by 1 block(s) of this space, the Trash included",
    }
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) =>
      cmd === 'rename_property_option' ? Promise.reject(refusal) : dispatch(cmd, args),
    )
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()
    await renameFromTable('alpha', 'apollo')

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(refusal.message)
    })
    expect(screen.getByLabelText(valueLabel)).toHaveValue('alpha')
    expect(properties.get(PAGE_ID)?.get('project')?.['value_text']).toBe('alpha')
  })
})

// A page value that doesn't fit its key is shown and marked in the
// table, and picking one of the options makes it fit.
describe("PagePropertyTable values that don't fit against the real tauri-mock (#6206)", () => {
  const PAGE_ID = SEED_IDS.PAGE_QUICK_NOTES
  const mark = (key: string, value: string) =>
    screen.queryByRole('button', { name: t('property.unfitReview', { key, value }) })

  beforeEach(() => {
    seedBlocks()
    const defs = spacePropertyDefs(SEED_IDS.SPACE_PERSONAL)
    const project = defs.get('project')
    if (!project) throw new Error('the seed declares project')
    defs.set('project', { ...project, options: JSON.stringify(['alpha']) })
    properties.set(
      PAGE_ID,
      new Map([
        ['project', makeProp('project', { value_text: 'beta' })],
        ['context', makeProp('context', { value_text: 'work' })],
      ]),
    )
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  })

  it('marks the value outside the options, and choosing an option makes it fit', async () => {
    const user = userEvent.setup()
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    const select = (await screen.findByLabelText(
      t('pageProperty.valueLabel', { key: 'project' }),
    )) as HTMLSelectElement
    expect(select.value).toBe('beta')
    expect(mark('Project', 'beta')).toBeInTheDocument()
    expect(screen.getByLabelText(t('pageProperty.valueLabel', { key: 'context' }))).toHaveValue(
      'work',
    )
    expect(mark('Context', 'work')).not.toBeInTheDocument()

    await user.selectOptions(select, 'alpha')

    await waitFor(() => {
      expect(properties.get(PAGE_ID)?.get('project')?.['value_text']).toBe('alpha')
    })
    await waitFor(() => {
      expect(mark('Project', 'beta')).not.toBeInTheDocument()
    })
    expect(mockedToastError).not.toHaveBeenCalled()
  })

  it('has no a11y violations with a marked row', async () => {
    const { container } = render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()

    expect(
      await screen.findByLabelText(t('pageProperty.valueLabel', { key: 'project' })),
    ).toBeInTheDocument()

    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})

// `meeting_date` is a built-in the user sets by hand, so the popover
// offers it, while the app's own built-ins stay out.
describe('PagePropertyTable offers the user-set built-ins', () => {
  it('lists meeting_date in the add-property popover but not repeat-until', async () => {
    setupMock(
      [],
      [
        { ...makeDef('meeting_date', 'date'), builtin: true },
        { ...makeDef('repeat-until', 'date'), builtin: true },
      ],
    )

    render(<PagePropertyTable pageId="PAGE_1" open onOpenChange={noop} />)
    await openAddPicker()

    expect(await screen.findByText('Meeting Date')).toBeInTheDocument()
    expect(screen.queryByText('Repeat Until')).not.toBeInTheDocument()
  })
})

// A key that holds several values is edited as its items in the
// page's Properties table too, and adding it writes nothing until it has one.
describe('PagePropertyTable list property against the real tauri-mock', () => {
  const PAGE_ID = SEED_IDS.PAGE_QUICK_NOTES
  const addItem = () => screen.getByLabelText(t('property.addListItem', { key: 'when' }))

  beforeEach(() => {
    seedBlocks()
    properties.set(PAGE_ID, new Map())
    spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).set('when', {
      key: 'when',
      value_type: 'date',
      options: null,
      created_at: '2026-01-01T00:00:00.000Z',
      builtin: false,
      multiple: true,
    })
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  })

  it('shows the list a tag suggests once it has an item, beside a draft row', async () => {
    const user = userEvent.setup()
    // A page's draft stays when it is left empty, where a text one goes.
    spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).set('mentor', {
      key: 'mentor',
      value_type: 'ref',
      options: null,
      created_at: '2026-01-01T00:00:00.000Z',
      builtin: false,
      multiple: false,
    })
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) =>
      cmd === 'list_suggested_properties'
        ? [{ key: 'when', tag_id: 'TAG_1', tag_name: 'trip' }]
        : dispatch(cmd, args),
    )
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()
    await user.click(await screen.findByText('Mentor'))
    const draft = () => screen.getByLabelText(t('pageProperty.valueLabel', { key: 'mentor' }))

    await typeDate(user, addItem(), '2026-03-01')

    expect(
      await screen.findByRole('button', {
        name: t('property.removeListItem', { item: '2026-03-01' }),
      }),
    ).toBeInTheDocument()
    expect(screen.queryByText(t('property.suggestedFrom', { tag: 'trip' }))).not.toBeInTheDocument()
    expect(draft()).toBeInTheDocument()
  })

  it('adds a date list as a draft, then writes its items and removes one', async () => {
    const user = userEvent.setup()
    render(<PagePropertyTable pageId={PAGE_ID} open onOpenChange={noop} />)
    await openAddPicker()
    await user.click(await screen.findByText('When'))
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())

    await typeDate(user, addItem(), '2026-03-01')
    await waitFor(() => {
      expect(properties.get(PAGE_ID)?.get('when')?.['value_list']).toEqual(['2026-03-01'])
    })
    await typeDate(user, addItem(), '2026-04-01')
    await waitFor(() => {
      expect(properties.get(PAGE_ID)?.get('when')?.['value_list']).toEqual([
        '2026-03-01',
        '2026-04-01',
      ])
    })

    await user.click(
      await screen.findByRole('button', {
        name: t('property.removeListItem', { item: '2026-03-01' }),
      }),
    )
    await waitFor(() => {
      expect(properties.get(PAGE_ID)?.get('when')?.['value_list']).toEqual(['2026-04-01'])
    })
    expect(mockedToastError).not.toHaveBeenCalled()
  })
})
