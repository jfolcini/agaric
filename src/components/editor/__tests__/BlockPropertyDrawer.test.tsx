/**
 * Tests for BlockPropertyDrawer component.
 *
 * Validates:
 *  - Renders "Block properties" title when open
 *  - Shows loading state initially
 *  - Shows property list after loading
 *  - Delete button calls deleteProperty
 *  - Has no a11y violations (axe audit)
 */

import type { InvokeArgs } from '@tauri-apps/api/core'
import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import type { StoreApi } from 'zustand'

import type { PropertyDefinition, PropertyRow } from '@/lib/bindings'
import { recordBlockPropertyChange } from '@/lib/block-property-events'
import { formatCompactDate } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import { reportIpcError } from '@/lib/report-ipc-error'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { opLog, properties, spacePropertyDefs, SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { useBlockStore } from '@/stores/blocks'
import { createPageBlockStore, PageBlockContext, type PageBlockState } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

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

// Radix Select is mocked globally via the shared mock in src/test-setup.ts
// (see src/__tests__/mocks/ui-select.tsx).

import { makeBlockRow, withOps } from '@/__tests__/fixtures'
import { typeDate } from '@/__tests__/helpers/date-field'
import {
  type CommandReturns,
  deferred,
  stubInvoke,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import { heldDuring } from '@/__tests__/helpers/undo-holds'
import { BlockPropertyDrawer } from '@/components/editor/BlockPropertyDrawer'
import { PropertyField } from '@/components/properties/PropertyField'
import { invalidateDomains } from '@/hooks/derived-caches'
import { allUndoHolds } from '@/stores/undo-holds'

let pageStore: StoreApi<PageBlockState>

/** Render a component wrapped in the per-page store provider. */
function renderWithProvider(ui: React.ReactElement) {
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    createElement(PageBlockContext.Provider, { value: pageStore }, children)
  return render(ui, { wrapper })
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

function makeDef(key: string, valueType = 'text'): PropertyDefinition {
  return {
    key,
    value_type: valueType,
    options: null,
    created_at: '2026-01-01T00:00:00Z',
    builtin: false,
  }
}

/**
 * The commands the drawer fires, defaulted to success. `overrides` is how a
 * test fails exactly one of them: a positional `mockRejectedValueOnce` failed
 * whichever call happened to land first, whatever command it was.
 */
function setupMock(
  props: PropertyRow[] = [],
  defs: PropertyDefinition[] = [],
  overrides: TypedInvokeHandlers = {},
) {
  stubInvoke(mockedInvoke, {
    get_properties: () => props,
    list_suggested_properties: () => [],
    list_property_defs: () => ({
      items: defs,
      next_cursor: null,
      has_more: false,
      total_count: null,
    }),
    set_property: () => withOps(makeBlockRow({ id: 'BLOCK_1' })),
    delete_property: () => withOps({ block_id: 'BLOCK_1', key: 'my_custom' }),
    set_property_batch: () => ({ updated: 1, op_refs: [] }),
    ...overrides,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  pageStore = createPageBlockStore('PAGE_1')
  // The block is in the active space, whose definitions the drawer lists.
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  useBlockStore.setState({
    focusedBlockId: null,
    selectedBlockIds: [],
  })
})

describe('BlockPropertyDrawer', () => {
  it('renders "Block properties" title when open', async () => {
    setupMock()
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    expect(screen.getByText('Block properties')).toBeInTheDocument()
  })

  it('shows LoadingSkeleton initially (sub-fix 3)', () => {
    // Parked promise keeps the loading state up.
    const pending = deferred<CommandReturns['get_properties']>()
    setupMock([], [], { get_properties: () => pending.promise })
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    // Sheet portals to document.body; query the document instead of container
    const loading = document.querySelector('[data-testid="block-property-drawer-loading"]')
    expect(loading).toBeInTheDocument()
    // 3 skeleton rows
    const skeletons = loading?.querySelectorAll('[data-slot="skeleton"]')
    expect(skeletons?.length).toBe(3)
  })

  it('disables the Add property button while loading, an ⓘ saying why (sub-fix 3, #6895)', async () => {
    const user = userEvent.setup()
    const pending = deferred<CommandReturns['get_properties']>()
    setupMock([], [], { get_properties: () => pending.promise })
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    const addBtn = screen.getByRole('button', { name: 'Add property' })
    expect(addBtn).toBeDisabled()

    await user.click(
      screen.getByRole('button', { name: t('pageProperty.addPropertyDisabledInfo') }),
    )
    expect(
      await screen.findByRole('dialog', { name: t('pageProperty.addPropertyDisabledInfo') }),
    ).toHaveTextContent('Properties loading\u2026')
  })

  it('shows property list after loading', async () => {
    const props = [
      makeProp('status', { value_text: 'active' }),
      makeProp('priority', { value_num: 1 }),
    ]
    setupMock(props, [makeDef('status'), makeDef('priority', 'number')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Status')).toBeInTheDocument()
    })
    expect(screen.getByText('Priority')).toBeInTheDocument()
  })

  it('shows "No properties set" when block has no properties', async () => {
    setupMock([], [])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('No properties set')).toBeInTheDocument()
    })
  })

  it('shows a change made elsewhere while it is open, as an undo is', async () => {
    let props = [makeProp('status', { value_text: 'new' })]
    setupMock([], [], { get_properties: () => props })
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)
    await screen.findByDisplayValue('new')

    props = [makeProp('status', { value_text: 'old' })]
    act(() => recordBlockPropertyChange())

    expect(await screen.findByDisplayValue('old')).toBeInTheDocument()
  })

  it('delete button calls deleteProperty', async () => {
    const user = userEvent.setup()
    const props = [makeProp('status', { value_text: 'active' })]
    setupMock(props, [makeDef('status')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Status')).toBeInTheDocument()
    })

    const deleteBtn = screen.getByRole('button', { name: /^Delete property/ })
    await user.click(deleteBtn)

    expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
      blockId: 'BLOCK_1',
      key: 'status',
    })
  })

  it('does not render content when open=false', () => {
    setupMock()
    renderWithProvider(
      <BlockPropertyDrawer blockId="BLOCK_1" open={false} onOpenChange={vi.fn()} />,
    )

    expect(screen.queryByText('Block properties')).not.toBeInTheDocument()
  })

  // The SheetContent is as wide as Block history's: 75% of the window, capped at
  // `sm:max-w-lg` on desktop, never a narrower per-drawer override.
  it("SheetContent shares Block history's width", () => {
    setupMock()
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    const sheetContent = document.querySelector('[data-slot="sheet-content"]') as HTMLElement
    expect(sheetContent).not.toBeNull()
    expect(sheetContent.className).toContain('w-3/4')
    expect(sheetContent.className).toContain('sm:max-w-lg')
    expect(sheetContent.className).not.toContain('sm:w-80')
  })

  // The body sits in SheetBody, which already indents it to the header's gutter;
  // an extra `px-4` here would push it 16px right of the header line again.
  it('drawer body sits in the SheetBody without its own horizontal padding', async () => {
    const props = [makeProp('status', { value_text: 'active' })]
    setupMock(props, [makeDef('status')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Status')).toBeInTheDocument()
    })

    const bodyDiv = screen.getByText('Status').closest('.space-y-3')
    expect(bodyDiv).not.toBeNull()
    expect(bodyDiv).not.toHaveClass('px-4')
    expect(bodyDiv?.closest('[data-slot="sheet-body"]')).not.toBeNull()
  })

  it('wraps content in a ScrollArea for overflow scrolling', async () => {
    const props = [makeProp('status', { value_text: 'active' })]
    setupMock(props, [makeDef('status')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Status')).toBeInTheDocument()
    })

    // SheetBody is a ScrollArea and renders with data-slot="sheet-body"
    const scrollArea = document.querySelector('[data-slot="sheet-body"]')
    expect(scrollArea).toBeInTheDocument()

    // The content div should be inside the scroll area
    const statusEl = screen.getByText('Status')
    const bodyDiv = statusEl.closest('.space-y-3')
    expect(bodyDiv).not.toBeNull()
    expect(scrollArea?.contains(bodyDiv)).toBe(true)
  })

  it('has no a11y violations when open with properties', async () => {
    const props = [makeProp('status', { value_text: 'active' })]
    setupMock(props, [makeDef('status')])

    const { container } = renderWithProvider(
      <BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />,
    )

    await waitFor(() => {
      expect(screen.getByText('Status')).toBeInTheDocument()
    })

    await waitFor(
      async () => {
        expect(await axe(container)).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })

  // ── Built-in date fields from block store ───────────────────────

  it('shows due_date from the block store', async () => {
    pageStore.setState({
      blocks: [
        {
          id: 'BLOCK_1',
          block_type: 'content',
          content: 'test',
          parent_id: 'PAGE_1',
          position: 0,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: '2026-06-15',
          scheduled_date: null,
          page_id: null,
          depth: 0,
        },
      ],
    })
    setupMock()

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Due')).toBeInTheDocument()
    })
    const dateInput = screen.getByText(formatCompactDate('2026-06-15'))
    expect(dateInput).toBeInTheDocument()
  })

  it('shows scheduled_date from the block store', async () => {
    pageStore.setState({
      blocks: [
        {
          id: 'BLOCK_1',
          block_type: 'content',
          content: 'test',
          parent_id: 'PAGE_1',
          position: 0,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: '2026-07-01',
          page_id: null,
          depth: 0,
        },
      ],
    })
    setupMock()

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Scheduled')).toBeInTheDocument()
    })
    const dateInput = screen.getByText(formatCompactDate('2026-07-01'))
    expect(dateInput).toBeInTheDocument()
  })

  it('does not show "No properties set" when block has built-in dates', async () => {
    pageStore.setState({
      blocks: [
        {
          id: 'BLOCK_1',
          block_type: 'content',
          content: 'test',
          parent_id: 'PAGE_1',
          position: 0,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: '2026-06-15',
          scheduled_date: null,
          page_id: null,
          depth: 0,
        },
      ],
    })
    setupMock([], [])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Due')).toBeInTheDocument()
    })
    expect(screen.queryByText('No properties set')).not.toBeInTheDocument()
  })

  it('the clear due date button clears it', async () => {
    const user = userEvent.setup()
    pageStore.setState({
      blocks: [
        {
          id: 'BLOCK_1',
          block_type: 'content',
          content: 'test',
          parent_id: 'PAGE_1',
          position: 0,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: '2026-06-15',
          scheduled_date: null,
          page_id: null,
          depth: 0,
        },
      ],
    })
    setupMock()

    const held = heldDuring(mockedInvoke, 'set_property_batch')
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Due')).toBeInTheDocument()
    })

    const clearBtn = screen.getByRole('button', { name: 'Clear due date' })
    await user.click(clearBtn)

    expect(mockedInvoke).toHaveBeenCalledWith('set_property_batch', {
      blockIds: ['BLOCK_1'],
      key: 'due_date',
      value: null,
    })
    expect(held).toEqual([true])
    await waitFor(() => expect(allUndoHolds()).toEqual([]))
  })

  it('updates reactively when block store due_date changes', async () => {
    pageStore.setState({
      blocks: [
        {
          id: 'BLOCK_1',
          block_type: 'content',
          content: 'test',
          parent_id: 'PAGE_1',
          position: 0,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: null,
          depth: 0,
        },
      ],
    })
    setupMock()

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    // Initially no date shown
    await waitFor(() => {
      expect(screen.queryByTestId('block-property-drawer-loading')).not.toBeInTheDocument()
    })
    expect(screen.queryByText('Due')).not.toBeInTheDocument()

    // Simulate toolbar setting a due date
    pageStore.setState((s) => ({
      blocks: s.blocks.map((b) => (b.id === 'BLOCK_1' ? { ...b, due_date: '2026-08-20' } : b)),
    }))

    await waitFor(() => {
      expect(screen.getByText('Due')).toBeInTheDocument()
    })
    expect(screen.getByText(formatCompactDate('2026-08-20'))).toBeInTheDocument()
  })

  it('property value inputs have accessible labels', async () => {
    setupMock([makeProp('status', { value_text: 'active' })], [makeDef('status')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    const input = await screen.findByLabelText('Status value')
    expect(input).toBeInTheDocument()
  })

  it('does not show delete button for built-in properties', async () => {
    const props = [makeProp('created_at', { value_text: '2026-01-01' })]
    setupMock(props, [makeDef('created_at')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Created At')).toBeInTheDocument()
    })

    expect(screen.queryByRole('button', { name: /^Delete property/ })).not.toBeInTheDocument()
  })

  it('shows delete button for custom properties', async () => {
    const props = [makeProp('my_custom', { value_text: 'hello' })]
    setupMock(props, [makeDef('my_custom')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('My Custom')).toBeInTheDocument()
    })

    expect(screen.getByRole('button', { name: /^Delete property/ })).toBeInTheDocument()
  })

  it('shows the delete button for the repeat rule, the user’s to remove', async () => {
    const props = [makeProp('repeat', { value_text: '+1w' })]
    setupMock(props, [makeDef('repeat')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Repeat')).toBeInTheDocument()
    })

    expect(screen.getByRole('button', { name: /^Delete property/ })).toBeInTheDocument()
  })

  // The button follows what `delete_property` refuses, so a repeat
  // limit is removable while the occurrence count recurrence writes is not.
  it('removes a repeat limit against the real mock, but offers no delete for repeat-seq', async () => {
    const user = userEvent.setup()
    const blockId = SEED_IDS.BLOCK_GS_1
    seedBlocks()
    const row = (key: string, valueNum: number) => ({ ...makeProp(key), value_num: valueNum })
    properties.set(
      blockId,
      new Map([
        ['repeat-count', row('repeat-count', 3)],
        ['repeat-seq', row('repeat-seq', 2)],
      ]),
    )
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))

    renderWithProvider(<BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} />)
    await screen.findByTestId('property-value-input-repeat-seq')
    const deletes = screen.getAllByRole('button', { name: /^Delete property/ })
    expect(deletes).toHaveLength(1)
    // The Sheet portals out of the render container; its focus guards are Radix's.
    const sheet = document.querySelector('[data-slot="sheet-content"]') as HTMLElement
    expect(await axe(sheet)).toHaveNoViolations()

    await user.click(deletes[0] as HTMLElement)

    await waitFor(() => {
      expect([...(properties.get(blockId)?.keys() ?? [])]).toEqual(['repeat-seq'])
    })
  })

  it('records a value and a removal as steps of undo of its page', async () => {
    const user = userEvent.setup()
    const refs = (seq: number) => ({ op_refs: [{ device_id: 'D', seq }] })
    useUndoStore.setState({ pages: new Map() })
    setupMock([makeProp('my_custom', { value_text: 'old' })], [makeDef('my_custom')], {
      set_property: () => ({ ...makeBlockRow({ id: 'BLOCK_1' }), ...refs(1) }),
      delete_property: () => ({ block_id: 'BLOCK_1', key: 'my_custom', ...refs(2) }),
    })
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    const field = await screen.findByRole('textbox')
    await user.clear(field)
    await user.type(field, 'new{Enter}')
    await user.click(await screen.findByRole('button', { name: /^Delete property/ }))

    const steps = () =>
      useUndoStore
        .getState()
        .pages.get('PAGE_1')
        ?.undoStack.map(({ refs: held }) => held?.[0]?.seq)
    await waitFor(() => expect(steps()).toEqual([2, 1]))
  })

  // #8050 J6-22.
  it('the toast after a removal brings the value back into the open drawer', async () => {
    const user = userEvent.setup()
    seedBlocks()
    vi.mocked(invoke).mockImplementation(async (cmd, args) => dispatch(cmd, args))
    useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
    const blockId = SEED_IDS.BLOCK_GS_1
    await dispatch('set_property', { blockId, key: 'context', value: { value_text: '@home' } })
    renderWithProvider(<BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} />)

    await user.click(await screen.findByRole('button', { name: /^Delete property/ }))
    await waitFor(() => expect(properties.get(blockId)?.has('context')).toBe(false))
    await waitFor(() => expect(screen.queryByDisplayValue('@home')).not.toBeInTheDocument())
    const undo = vi.mocked(toast).mock.lastCall?.[1]?.action as unknown as { onClick: () => void }
    act(() => undo.onClick())

    expect(await screen.findByDisplayValue('@home')).toBeInTheDocument()
  })

  // ── Repeat-syntax help popover ────────────────────────────────

  it('renders the repeat-syntax help popover trigger on the repeat property row', async () => {
    const props = [makeProp('repeat', { value_text: '++ 1d' })]
    setupMock(props, [makeDef('repeat')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Repeat')).toBeInTheDocument()
    })

    expect(screen.getByRole('button', { name: 'Repeat syntax help' })).toBeInTheDocument()
  })

  it('opens a popover explaining ++ and .+ when the help trigger is clicked', async () => {
    const user = userEvent.setup()
    const props = [makeProp('repeat', { value_text: '++ 1d' })]
    setupMock(props, [makeDef('repeat')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Repeat')).toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: 'Repeat syntax help' }))

    const help = await screen.findByRole('dialog', { name: 'Repeat syntax help' })
    expect(help).toHaveTextContent('Repeat syntax')
    expect(help).toHaveTextContent(
      'Reschedule from the original date plus the interval (catch-up).',
    )
    expect(help).toHaveTextContent('Reschedule from the moment of completion.')
  })

  it('does not render the repeat-syntax help popover for non-repeat properties', async () => {
    const props = [makeProp('my_custom', { value_text: 'hello' })]
    setupMock(props, [makeDef('my_custom')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('My Custom')).toBeInTheDocument()
    })

    expect(screen.queryByRole('button', { name: 'Repeat syntax help' })).not.toBeInTheDocument()
  })

  // ── Consistent built-in property rendering ────────────────────

  it('renders built-in property (created_at) with icon and formatted name', async () => {
    const props = [makeProp('created_at', { value_text: '2026-01-01' })]
    setupMock(props, [makeDef('created_at')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Created At')).toBeInTheDocument()
    })

    // The label shows the formatted name
    const badge = screen
      .getByText('Created At')
      .closest('[data-slot="property-label"]') as HTMLElement
    expect(badge).toBeInTheDocument()

    // The label has icon styling (flex items-center gap-1) and NOT font-mono
    expect(badge).toHaveClass('flex', 'items-center', 'gap-1')
    expect(badge).not.toHaveClass('font-mono')

    // Should contain an SVG icon
    const svg = badge.querySelector('svg')
    expect(svg).toBeInTheDocument()
  })

  it('renders built-in property (effort) with icon and formatted name', async () => {
    const props = [makeProp('effort', { value_num: 30 })]
    setupMock(props, [makeDef('effort', 'number')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Effort')).toBeInTheDocument()
    })

    const badge = screen.getByText('Effort').closest('[data-slot="property-label"]') as HTMLElement
    expect(badge).toHaveClass('flex', 'items-center', 'gap-1')
    expect(badge).not.toHaveClass('font-mono')

    const svg = badge.querySelector('svg')
    expect(svg).toBeInTheDocument()
  })

  it('renders custom properties by their name, in the font of a built-in one', async () => {
    const props = [makeProp('my_custom', { value_text: 'hello' })]
    setupMock(props, [makeDef('my_custom')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('My Custom')).toBeInTheDocument()
    })

    const badge = screen
      .getByText('My Custom')
      .closest('[data-slot="property-label"]') as HTMLElement
    expect(badge).not.toHaveClass('font-mono')

    // No icon for custom properties
    const svg = badge.querySelector('svg')
    expect(svg).not.toBeInTheDocument()
  })

  // ── Ref-type property rendering ───────────────────────────────────────

  it('renders ref-type property with page picker button instead of text input', async () => {
    const props = [makeProp('linked_page', { value_ref: null })]
    setupMock(props, [makeDef('linked_page', 'ref')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    // PropertyRowEditor formats the key: linked_page → "Linked Page"
    await waitFor(() => {
      expect(screen.getByText('Linked Page')).toBeInTheDocument()
    })

    // Should render a page picker button (from PropertyRowEditor) instead of a plain input
    const pickerBtn = screen.getByLabelText('Linked Page value')
    expect(pickerBtn.tagName).toBe('BUTTON')
    // Should not have a plain text input for this property
    expect(screen.queryByRole('textbox', { name: 'Linked Page value' })).not.toBeInTheDocument()
  })

  it('offers delete for a ref row unless recurrence or a move writes it', async () => {
    const props = [
      makeProp('linked_page', { value_ref: null }),
      makeProp('repeat-origin', { value_ref: null }),
      makeProp('space', { value_ref: null }),
    ]
    setupMock(props, [
      makeDef('linked_page', 'ref'),
      makeDef('repeat-origin', 'ref'),
      makeDef('space', 'ref'),
    ])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    expect(await screen.findByLabelText('Delete property Linked Page')).toBeInTheDocument()
    expect(screen.queryByLabelText('Delete property Repeat Origin')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Space value')).toBeInTheDocument()
    expect(screen.queryByLabelText('Delete property Space')).not.toBeInTheDocument()
  })

  it('renders ref-type property with resolved page title', async () => {
    // Pre-populate resolve cache so the title is available.
    // Cache is keyed by composite `${spaceId}::${ulid}`, in the active space.
    const { useResolveStore, keyFor } = await import('@/stores/resolve')
    useResolveStore.setState({
      cache: new Map([
        [
          keyFor(SEED_IDS.SPACE_PERSONAL, 'TARGET_PAGE'),
          { title: 'My Target Page', deleted: false, resolved: true },
        ],
      ]),
      version: 1,
    })

    const props = [makeProp('linked_page', { value_ref: 'TARGET_PAGE' })]
    setupMock(props, [makeDef('linked_page', 'ref')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('My Target Page')).toBeInTheDocument()
    })
  })

  // ── Error path tests ────────────────────────────────────────────────

  it('shows error toast when loading properties fails', async () => {
    setupMock([], [], { get_properties: () => Promise.reject(new Error('network failure')) })

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to load properties')
    })
    expect(mockedReportIpcError).toHaveBeenCalledWith(
      'BlockPropertyDrawer',
      'property.loadFailed',
      expect.any(Error),
      expect.any(Function),
      { blockId: 'BLOCK_1', fetch: 'getProperties' },
    )
  })

  it("shows none of the last block's properties when the next one's fail to load", async () => {
    setupMock([], [], {
      get_properties: (args) =>
        args['blockId'] === 'BLOCK_1'
          ? [makeProp('my_custom', { value_text: 'x' })]
          : Promise.reject(new Error('network failure')),
    })
    const drawer = (blockId: string) => (
      <BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} />
    )
    const { rerender } = renderWithProvider(drawer('BLOCK_1'))
    expect(await screen.findByText('My Custom')).toBeInTheDocument()

    rerender(drawer('BLOCK_2'))

    expect(await screen.findByText(t('property.noProperties'))).toBeInTheDocument()
    expect(screen.queryByText('My Custom')).not.toBeInTheDocument()
  })

  it.each([
    { held: 'my_custom', rules: 1 },
    { held: 'listStyle', rules: 0 },
  ])('puts a rule under the dates only above a listed property: $held', async (c) => {
    pageStore.setState({
      blocks: [{ ...makeBlockRow({ id: 'BLOCK_1', due_date: '2026-03-15' }), depth: 0 }],
    })
    setupMock([makeProp(c.held, { value_text: 'x' })])
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await screen.findByRole('button', { name: 'Clear due date' })
    expect(document.querySelectorAll('[data-slot="sheet-content"] .border-t')).toHaveLength(c.rules)
  })

  it('exits loading state when loading properties fails', async () => {
    setupMock([], [], { get_properties: () => Promise.reject(new Error('network failure')) })

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.queryByTestId('block-property-drawer-loading')).not.toBeInTheDocument()
    })
  })

  it('partial failure (listPropertyDefs rejects) renders properties and reports failure', async () => {
    // get_properties succeeds, list_property_defs rejects — the drawer should
    // still render the property row from the successful side and surface the
    // defs failure via reportIpcError instead of failing the whole load.
    const props = [makeProp('status', { value_text: 'active' })]
    setupMock(props, [], {
      list_property_defs: () => Promise.reject(new Error('defs IPC failed')),
    })

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    // (a) The successful side still renders.
    await waitFor(() => {
      expect(screen.getByText('Status')).toBeInTheDocument()
    })

    // (b) reportIpcError was called for the listPropertyDefs failure with the
    // module/messageKey/context expected.
    expect(mockedReportIpcError).toHaveBeenCalledWith(
      'BlockPropertyDrawer',
      'property.loadFailed',
      expect.any(Error),
      expect.any(Function),
      expect.objectContaining({ blockId: 'BLOCK_1', fetch: 'listPropertyDefs' }),
    )
    // The successful fetch must NOT trigger a report.
    expect(mockedReportIpcError).not.toHaveBeenCalledWith(
      'BlockPropertyDrawer',
      'property.loadFailed',
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ fetch: 'getProperties' }),
    )
  })

  it('shows error toast when saving a property fails', async () => {
    const user = userEvent.setup()
    const props = [makeProp('status', { value_text: 'active' })]
    setupMock(props, [makeDef('status')], {
      set_property: () => Promise.reject(new Error('save failure')),
    })

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Status')).toBeInTheDocument()
    })

    const input = screen.getByLabelText('Status value')
    await user.clear(input)
    await user.type(input, 'new-value')
    await user.tab() // triggers onBlur → handleSave

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to save property')
    })
  })

  it('shows error toast when deleting a property fails', async () => {
    const user = userEvent.setup()
    const props = [makeProp('my_custom', { value_text: 'hello' })]
    setupMock(props, [makeDef('my_custom')], {
      delete_property: () => Promise.reject(new Error('delete failure')),
    })

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('My Custom')).toBeInTheDocument()
    })

    const deleteBtn = screen.getByRole('button', { name: /^Delete property/ })
    await user.click(deleteBtn)

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to delete property')
    })
  })

  it('preserves property list when delete fails', async () => {
    const user = userEvent.setup()
    const props = [makeProp('my_custom', { value_text: 'hello' })]
    setupMock(props, [makeDef('my_custom')], {
      delete_property: () => Promise.reject(new Error('delete failure')),
    })

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('My Custom')).toBeInTheDocument()
    })

    const deleteBtn = screen.getByRole('button', { name: /^Delete property/ })
    await user.click(deleteBtn)

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to delete property')
    })

    // Property should still be visible since delete failed
    expect(screen.getByText('My Custom')).toBeInTheDocument()
  })

  it('shows error toast when clearing a builtin due date fails', async () => {
    const user = userEvent.setup()
    pageStore.setState({
      blocks: [
        {
          id: 'BLOCK_1',
          block_type: 'content',
          content: 'test',
          parent_id: 'PAGE_1',
          position: 0,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: '2026-06-15',
          scheduled_date: null,
          page_id: null,
          depth: 0,
        },
      ],
    })
    setupMock([], [], { set_property_batch: () => Promise.reject(new Error('clear date failure')) })

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Due')).toBeInTheDocument()
    })

    const clearBtn = screen.getByRole('button', { name: 'Clear due date' })
    await user.click(clearBtn)

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to save property')
    })
  })

  it('shows error toast when clearing a builtin scheduled date fails', async () => {
    const user = userEvent.setup()
    pageStore.setState({
      blocks: [
        {
          id: 'BLOCK_1',
          block_type: 'content',
          content: 'test',
          parent_id: 'PAGE_1',
          position: 0,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: '2026-07-01',
          page_id: null,
          depth: 0,
        },
      ],
    })
    setupMock([], [], {
      set_property_batch: () => Promise.reject(new Error('clear scheduled failure')),
    })

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Scheduled')).toBeInTheDocument()
    })

    const clearBtn = screen.getByRole('button', { name: 'Clear scheduled date' })
    await user.click(clearBtn)

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to save property')
    })
  })

  it('shows error toast when saving a builtin due date fails', async () => {
    const user = userEvent.setup()
    pageStore.setState({
      blocks: [
        {
          id: 'BLOCK_1',
          block_type: 'content',
          content: 'test',
          parent_id: 'PAGE_1',
          position: 0,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: '2026-06-15',
          scheduled_date: null,
          page_id: null,
          depth: 0,
        },
      ],
    })
    setupMock([], [], { set_property_batch: () => Promise.reject(new Error('save date failure')) })

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Due')).toBeInTheDocument()
    })

    const dateInput = screen.getByRole('button', { name: 'Due value' })
    await typeDate(user, dateInput, '2026-12-25')

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to save property')
    })
  })

  it('edits a date property with the date editor, and a text one as text', async () => {
    setupMock(
      [
        makeProp('started', { value_date: '2026-06-15' }),
        makeProp('note', { value_text: '2026-06-15' }),
      ],
      [makeDef('started', 'date'), makeDef('note')],
    )
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    expect(
      await screen.findByRole('button', { name: t('property.valueLabel', { key: 'Started' }) }),
    ).toHaveTextContent(formatCompactDate('2026-06-15'))
    expect(
      screen.getByRole('textbox', { name: t('property.valueLabel', { key: 'Note' }) }),
    ).toHaveValue('2026-06-15')
  })

  it('shows error toast when adding a property from definition fails', async () => {
    const user = userEvent.setup()
    // A yes or no is written on being added, so this exercises the add-time failure path.
    const defs = [makeDef('new_prop', 'boolean')]
    // No existing properties, but one definition available
    setupMock([], defs, { set_property: () => Promise.reject(new Error('add property failure')) })

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.queryByTestId('block-property-drawer-loading')).not.toBeInTheDocument()
    })

    // Open the add-property popover
    const addBtn = screen.getByRole('button', { name: 'Add property' })
    await user.click(addBtn)

    // Click on the definition in the popover
    const defOption = await screen.findByText('New Prop')
    await user.click(defOption)

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to save property')
    })
  })

  // Text/select properties cannot be created with an empty value_text
  // (the real backend rejects it). Adding one from a definition creates a local
  // DRAFT row for value entry; it persists only on a non-empty save.
  it('adds a text property as an editable draft WITHOUT an empty set_property', async () => {
    const user = userEvent.setup()
    setupMock([], [makeDef('assignee', 'text')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.queryByTestId('block-property-drawer-loading')).not.toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: 'Add property' }))
    await user.click(await screen.findByText('Assignee'))

    // An editable input for the draft appears…
    const input = await screen.findByTestId('property-value-input-assignee')
    expect(input).toBeInTheDocument()
    // …and NO empty-value set_property was fired (the old bug).
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
  })

  it('Enter on the name of a property the block has adds no other one', async () => {
    const user = userEvent.setup()
    setupMock(
      [makeProp('work', { value_text: 'x' })],
      [makeDef('work', 'text'), makeDef('homework', 'text')],
    )
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add property' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'Add property' }))
    const search = await screen.findByLabelText(t('pageProperty.searchLabel'))
    expect(screen.getByText('Homework')).toBeInTheDocument()
    await user.type(search, 'work{Enter}')

    expect(screen.queryByTestId('property-value-input-homework')).not.toBeInTheDocument()
    expect(search).toBeInTheDocument()
  })

  it('persists a text draft with a valid value_text on save', async () => {
    const user = userEvent.setup()
    setupMock([], [makeDef('assignee', 'text')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.queryByTestId('block-property-drawer-loading')).not.toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: 'Add property' }))
    await user.click(await screen.findByText('Assignee'))

    const input = await screen.findByTestId('property-value-input-assignee')
    await user.type(input, 'Ada')
    await user.tab() // blur → onSave

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'set_property',
        expect.objectContaining({
          blockId: 'BLOCK_1',
          key: 'assignee',
          value: expect.objectContaining({ value_text: 'Ada' }),
        }),
      )
    })
  })

  it('keeps a draft added before the save of another property answers', async () => {
    const user = userEvent.setup()
    setupMock(
      [makeProp('work', { value_text: 'x' })],
      [makeDef('work', 'text'), makeDef('assignee', 'text')],
    )
    const answers = mockedInvoke.getMockImplementation()
    const answer = deferred<void>()
    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'set_property') await answer.promise
      return answers?.(cmd, args)
    })
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)
    await user.type(await screen.findByTestId('property-value-input-work'), 'y')
    await user.click(screen.getByRole('button', { name: 'Add property' }))
    await user.click(await screen.findByText('Assignee'))
    expect(await screen.findByTestId('property-value-input-assignee')).toBeInTheDocument()

    mockedInvoke.mockClear()
    answer.resolve(undefined)
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('get_properties', { blockId: 'BLOCK_1' })
    })
    await act(async () => {})
    expect(screen.getByTestId('property-value-input-assignee')).toBeInTheDocument()
  })

  it('drops an empty text draft on blur without any set_property', async () => {
    const user = userEvent.setup()
    setupMock([], [makeDef('assignee', 'text')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.queryByTestId('block-property-drawer-loading')).not.toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: 'Add property' }))
    await user.click(await screen.findByText('Assignee'))

    const input = await screen.findByTestId('property-value-input-assignee')
    input.focus()
    await user.tab() // blur with no value → draft dropped

    await waitFor(() => {
      expect(screen.queryByTestId('property-value-input-assignee')).not.toBeInTheDocument()
    })
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
  })

  it('a number refused is still a draft: clearing it writes no removal', async () => {
    const user = userEvent.setup()
    setupMock([], [makeDef('guests', 'number')])
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)
    await waitFor(() => {
      expect(screen.queryByTestId('block-property-drawer-loading')).not.toBeInTheDocument()
    })
    await user.click(screen.getByRole('button', { name: 'Add property' }))
    await user.click(await screen.findByText('Guests'))
    await user.type(await screen.findByTestId('property-value-input-guests'), 'abc{Enter}')
    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('property.invalidNumber')),
    )

    const input = screen.getByTestId('property-value-input-guests')
    await user.clear(input)
    await user.tab()

    await waitFor(() => expect(input).not.toBeInTheDocument())
    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_property', expect.anything())
  })

  // The block never held the draft's key, and the undo of a DeleteProperty
  // for it fails, which aborts the page's undo group.
  it('removes a text draft without any delete_property', async () => {
    const user = userEvent.setup()
    setupMock([], [makeDef('assignee', 'text')])

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.queryByTestId('block-property-drawer-loading')).not.toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: 'Add property' }))
    await user.click(await screen.findByText('Assignee'))
    expect(await screen.findByTestId('property-value-input-assignee')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^Delete property/ }))

    await waitFor(() => {
      expect(screen.queryByTestId('property-value-input-assignee')).not.toBeInTheDocument()
    })
    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_property', expect.anything())
  })

  it('drops unsaved draft rows when the drawer switches to a different block', async () => {
    const user = userEvent.setup()
    setupMock([], [makeDef('assignee', 'text')])

    const { rerender } = renderWithProvider(
      <BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />,
    )
    await waitFor(() => {
      expect(screen.queryByTestId('block-property-drawer-loading')).not.toBeInTheDocument()
    })

    // Start an unsaved draft on BLOCK_1.
    await user.click(screen.getByRole('button', { name: 'Add property' }))
    await user.click(await screen.findByText('Assignee'))
    expect(await screen.findByTestId('property-value-input-assignee')).toBeInTheDocument()

    // Switch the drawer to BLOCK_2: the stale draft must not leak across.
    rerender(<BlockPropertyDrawer blockId="BLOCK_2" open onOpenChange={vi.fn()} />)
    await waitFor(() => {
      expect(screen.queryByTestId('property-value-input-assignee')).not.toBeInTheDocument()
    })
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
  })

  // A boolean row is the page Properties table's checkbox, not a text box.
  describe('boolean property', () => {
    const blockId = SEED_IDS.BLOCK_GS_1
    const checkbox = () =>
      screen.findByRole('checkbox', { name: t('property.booleanToggle', { key: 'Billable' }) })

    function seedBillable(valueBool: number) {
      seedBlocks()
      spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).set('billable', {
        key: 'billable',
        value_type: 'boolean',
        options: null,
        created_at: '2026-01-01T00:00:00.000Z',
        builtin: false,
      })
      properties.set(
        blockId,
        new Map([['billable', makeProp('billable', { value_bool: valueBool })]]),
      )
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
    }

    it('toggles to true against the real mock and is checked when the drawer opens again', async () => {
      const user = userEvent.setup()
      seedBillable(0)
      const { unmount } = renderWithProvider(
        <BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} />,
      )
      expect(await checkbox()).not.toBeChecked()
      const sheet = document.querySelector('[data-slot="sheet-content"]') as HTMLElement
      expect(await axe(sheet)).toHaveNoViolations()

      await user.click(await checkbox())

      await waitFor(() => {
        expect(properties.get(blockId)?.get('billable')?.['value_bool']).toBe(1)
      })
      unmount()
      renderWithProvider(<BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} />)
      expect(await checkbox()).toBeChecked()
    })

    it('stays unchecked and says so when the write is refused', async () => {
      const user = userEvent.setup()
      setupMock([makeProp('billable', { value_bool: 0 })], [makeDef('billable', 'boolean')], {
        set_property: () => Promise.reject(new Error('refused')),
      })
      renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

      await user.click(await checkbox())

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(t('property.saveFailed'))
      })
      expect(await checkbox()).not.toBeChecked()
    })
  })

  // A datetime is a date and a time in the device's time zone, saved
  // as its canonical UTC value.
  describe('datetime property', () => {
    const blockId = SEED_IDS.BLOCK_GS_1
    const timeInput = () =>
      screen.findByLabelText(
        t('property.datetimeTimeLabel', {
          label: t('pageProperty.valueLabel', { key: 'Meeting' }),
        }),
      )
    const dateInput = () =>
      screen.findByLabelText(
        t('property.datetimeDateLabel', {
          label: t('pageProperty.valueLabel', { key: 'Meeting' }),
        }),
      )
    /** Berlin is UTC+1 in November; a worker that ignores `TZ` (Stryker's threads) skips. */
    function inBerlin(): boolean {
      vi.stubEnv('TZ', 'Europe/Berlin')
      return new Date(Date.UTC(2026, 10, 14, 8, 30)).getHours() === 9
    }

    afterEach(() => {
      vi.unstubAllEnvs()
    })

    it('shows the local date and time, and saves an edit as UTC against the real mock', async () => {
      if (!inBerlin()) return
      seedBlocks()
      spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).set('meeting', {
        key: 'meeting',
        value_type: 'datetime',
        options: null,
        created_at: '2026-01-01T00:00:00.000Z',
        builtin: false,
      })
      properties.set(
        blockId,
        new Map([['meeting', makeProp('meeting', { value_date: '2026-11-14T08:30Z' })]]),
      )
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
      const { unmount } = renderWithProvider(
        <BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} />,
      )
      expect(await dateInput()).toHaveTextContent(formatCompactDate('2026-11-14'))
      expect(await timeInput()).toHaveValue('09:30')
      const sheet = document.querySelector('[data-slot="sheet-content"]') as HTMLElement
      expect(await axe(sheet)).toHaveNoViolations()

      fireEvent.change(await timeInput(), { target: { value: '10:15' } })
      fireEvent.blur(await timeInput())

      await waitFor(() => {
        expect(properties.get(blockId)?.get('meeting')?.['value_date']).toBe('2026-11-14T09:15Z')
      })
      unmount()
      renderWithProvider(<BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} />)
      expect(await timeInput()).toHaveValue('10:15')
    })

    it('says so when the write is refused', async () => {
      setupMock(
        [makeProp('meeting', { value_date: '2026-11-14T08:30Z' })],
        [makeDef('meeting', 'datetime')],
        { set_property: () => Promise.reject(new Error('refused')) },
      )
      renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

      await typeDate(userEvent.setup(), await dateInput(), '2026-11-20')

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(t('property.saveFailed'))
      })
    })
  })

  // A ref with no target is a row with no value, which the backend
  // refuses (`validate_set_property`), so adding one writes nothing until a page is picked.
  describe('ref draft', () => {
    const blockId = SEED_IDS.BLOCK_GS_1
    const removeOwner = () =>
      screen.getByRole('button', { name: t('pageProperty.deletePropertyLabel', { key: 'Owner' }) })

    beforeEach(() => {
      seedBlocks()
      spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).set('owner', {
        key: 'owner',
        value_type: 'ref',
        options: null,
        created_at: '2026-01-01T00:00:00.000Z',
        builtin: false,
      })
      useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
    })

    /** Open the drawer, add an `owner` ref draft and return its page picker. */
    async function addOwnerDraft(user: ReturnType<typeof userEvent.setup>) {
      renderWithProvider(<BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} />)
      await waitFor(() => {
        expect(screen.queryByTestId('block-property-drawer-loading')).not.toBeInTheDocument()
      })
      await user.click(screen.getByRole('button', { name: 'Add property' }))
      await user.click(await screen.findByText('Owner'))
      return screen.findByRole('button', { name: t('pageProperty.valueLabel', { key: 'Owner' }) })
    }

    it('writes it only once a page is picked', async () => {
      const user = userEvent.setup()
      const picker = await addOwnerDraft(user)
      expect(properties.get(blockId)?.has('owner') ?? false).toBe(false)

      await user.click(picker)
      await user.click(await screen.findByRole('button', { name: 'Quick Notes' }))

      await waitFor(() => {
        expect(properties.get(blockId)?.get('owner')?.['value_ref']).toBe(SEED_IDS.PAGE_QUICK_NOTES)
      })
    })

    // The block never held the key, and the undo of a DeleteProperty
    // for it fails, which aborts the page's undo group.
    it('removed before a page is picked, writes no delete', async () => {
      const user = userEvent.setup()
      await addOwnerDraft(user)

      await user.click(removeOwner())

      await waitFor(() => {
        expect(
          screen.queryByRole('button', { name: t('pageProperty.valueLabel', { key: 'Owner' }) }),
        ).not.toBeInTheDocument()
      })
      expect(opLog.filter((op) => op.op_type === 'delete_property')).toEqual([])
      expect(mockedInvoke).not.toHaveBeenCalledWith('delete_property', expect.anything())
    })

    it('removed after a page is picked, deletes the stored value', async () => {
      const user = userEvent.setup()
      await user.click(await addOwnerDraft(user))
      await user.click(await screen.findByRole('button', { name: 'Quick Notes' }))
      await waitFor(() => {
        expect(properties.get(blockId)?.has('owner')).toBe(true)
      })

      await user.click(removeOwner())

      await waitFor(() => {
        expect(properties.get(blockId)?.has('owner')).toBe(false)
      })
    })
  })

  // A key that holds several values is edited as its items, never
  // through the text field, and adding it writes nothing until it has one.
  describe('list property, against the real mock', () => {
    const blockId = SEED_IDS.BLOCK_GS_1
    const addItem = () => screen.getByLabelText(t('property.addListItem', { key: 'Scores' }))

    beforeEach(() => {
      seedBlocks()
      spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).set('scores', {
        key: 'scores',
        value_type: 'number',
        options: null,
        created_at: '2026-01-01T00:00:00.000Z',
        builtin: false,
        multiple: true,
      })
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
    })

    it('removed as its first item is refused, writes no delete', async () => {
      const user = userEvent.setup()
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
        if (cmd === 'set_property') throw new Error('locked')
        return dispatch(cmd, args)
      })
      renderWithProvider(<BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} />)
      await waitFor(() => {
        expect(screen.queryByTestId('block-property-drawer-loading')).not.toBeInTheDocument()
      })
      await user.click(screen.getByRole('button', { name: 'Add property' }))
      await user.click(await screen.findByText('Scores'))
      await user.type(addItem(), '3')
      await user.click(screen.getByRole('button', { name: 'Delete property Scores' }))

      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: 'Delete property Scores' }),
        ).not.toBeInTheDocument(),
      )
      expect(mockedInvoke).toHaveBeenCalledWith('set_property', expect.anything())
      expect(mockedInvoke).not.toHaveBeenCalledWith('delete_property', expect.anything())
    })

    it('adds a list from its definition as a draft, then writes and re-reads its items', async () => {
      const user = userEvent.setup()
      renderWithProvider(<BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} />)
      await waitFor(() => {
        expect(screen.queryByTestId('block-property-drawer-loading')).not.toBeInTheDocument()
      })
      await user.click(screen.getByRole('button', { name: 'Add property' }))
      await user.click(await screen.findByText('Scores'))
      expect(properties.get(blockId)?.has('scores') ?? false).toBe(false)
      expect(screen.queryByTestId('property-value-input-scores')).not.toBeInTheDocument()

      await user.type(addItem(), '3{Enter}')
      await waitFor(() => {
        expect(properties.get(blockId)?.get('scores')?.['value_list']).toEqual([3])
      })
      await user.type(addItem(), '5{Enter}')
      await waitFor(() => {
        expect(properties.get(blockId)?.get('scores')?.['value_list']).toEqual([3, 5])
      })
      expect(
        await screen.findByRole('button', { name: t('property.removeListItem', { item: '5' }) }),
      ).toBeInTheDocument()

      await user.click(
        screen.getByRole('button', { name: t('property.removeListItem', { item: '3' }) }),
      )
      await waitFor(() => {
        expect(properties.get(blockId)?.get('scores')?.['value_list']).toEqual([5])
      })
    })
  })

  describe('opened on a property, against the real mock', () => {
    const blockId = SEED_IDS.BLOCK_GS_1

    beforeEach(() => {
      seedBlocks()
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
    })

    it('has the caret in the empty field, and writes only what is typed there', async () => {
      const user = userEvent.setup()
      await dispatch('set_property', { blockId, key: 'context', value: { value_text: '@home' } })
      renderWithProvider(
        <BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} focusKey="location" />,
      )
      const field = await screen.findByTestId('property-value-input-location')
      expect(field).toHaveFocus()
      expect(properties.get(blockId)?.has('location') ?? false).toBe(false)

      await user.keyboard('Basement{Enter}')
      await waitFor(() =>
        expect(properties.get(blockId)?.get('location')?.['value_text']).toBe('Basement'),
      )
      expect(screen.getByTestId('property-value-input-location')).toHaveValue('Basement')
    })

    it('has the caret in no property when none is named', async () => {
      await dispatch('set_property', { blockId, key: 'context', value: { value_text: '@home' } })
      renderWithProvider(<BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} />)

      expect(await screen.findByTestId('property-value-input-context')).not.toHaveFocus()
    })

    // A list's first control is the remove button of its first item.
    it.each([
      { value_type: 'text', items: ['Ana', 'Bo'], typed: 'Mary Ann{Enter}', added: ['Mary Ann'] },
      { value_type: 'ref', items: [SEED_IDS.PAGE_QUICK_NOTES], typed: ' ', added: [] },
    ])('is ready to take another item in a $value_type list, and keeps its items', async (c) => {
      const user = userEvent.setup()
      spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).set('assignee', {
        ...makeDef('assignee', c.value_type),
        multiple: true,
      })
      useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
      await dispatch('set_property', {
        blockId,
        key: 'assignee',
        value: { value_list: c.items },
      })
      renderWithProvider(
        <BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} focusKey="assignee" />,
      )
      expect(
        await screen.findByLabelText(t('property.addListItem', { key: 'Assignee' })),
      ).toHaveFocus()

      await user.keyboard(c.typed)
      await waitFor(() =>
        expect(properties.get(blockId)?.get('assignee')?.['value_list']).toEqual([
          ...c.items,
          ...c.added,
        ]),
      )
    })

    it('drops the empty field when it is left untouched', async () => {
      const user = userEvent.setup()
      renderWithProvider(
        <BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} focusKey="location" />,
      )
      await screen.findByTestId('property-value-input-location')
      await user.tab()

      await waitFor(() =>
        expect(screen.queryByTestId('property-value-input-location')).not.toBeInTheDocument(),
      )
      expect(properties.get(blockId)?.has('location') ?? false).toBe(false)
    })

    it('selects the value the block holds, so typing replaces it', async () => {
      const user = userEvent.setup()
      await dispatch('set_property', {
        blockId,
        key: 'location',
        value: { value_text: 'Attic' },
      })
      renderWithProvider(
        <BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} focusKey="location" />,
      )
      expect(await screen.findByTestId('property-value-input-location')).toHaveFocus()

      await user.keyboard('Basement{Enter}')
      await waitFor(() =>
        expect(properties.get(blockId)?.get('location')?.['value_text']).toBe('Basement'),
      )
    })
  })

  describe('a property with a new name, against the real mock', () => {
    const blockId = SEED_IDS.BLOCK_GS_1

    beforeEach(() => {
      seedBlocks()
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
    })

    async function createNumber(user: ReturnType<typeof userEvent.setup>, key: string) {
      await dispatch('set_property', { blockId, key: 'context', value: { value_text: '@home' } })
      renderWithProvider(<BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} />)
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Add property' })).toBeEnabled(),
      )
      await user.click(screen.getByRole('button', { name: 'Add property' }))
      await user.type(await screen.findByLabelText(t('pageProperty.searchLabel')), key)
      await user.click(
        await screen.findByRole('button', {
          name: new RegExp(`^${t('pageProperty.createButton', { name: key })}`),
        }),
      )
      await user.selectOptions(screen.getByLabelText(t('pageProperty.valueTypeLabel')), 'number')
      await user.click(
        screen.getByRole('button', { name: t('pageProperty.createDefinitionButton') }),
      )
    }

    it('is declared, and its row saves as the type picked', async () => {
      const user = userEvent.setup()
      await createNumber(user, 'mileage')

      const field = await screen.findByTestId('property-value-input-mileage')
      expect(spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).get('mileage')).toMatchObject({
        value_type: 'number',
      })
      // #8050 J6-14: no 0 nobody typed.
      expect(field).toHaveValue('')
      expect(properties.get(blockId)?.has('mileage')).toBe(false)
      await user.type(field, '42{Enter}')
      await waitFor(() => expect(properties.get(blockId)?.get('mileage')?.['value_num']).toBe(42))
    })

    it('keeps the value of a key the block holds', async () => {
      const user = userEvent.setup()
      const space = SEED_IDS.SPACE_PERSONAL
      await dispatch('create_property_def', {
        spaceId: space,
        key: 'mileage',
        valueType: 'number',
        options: null,
        multiple: null,
        description: null,
      })
      await dispatch('set_property', { blockId, key: 'mileage', value: { value_num: 42 } })
      await createNumber(user, 'mileage')

      await waitFor(() =>
        expect(screen.queryByLabelText(t('pageProperty.searchLabel'))).not.toBeInTheDocument(),
      )
      expect(properties.get(blockId)?.get('mileage')?.['value_num']).toBe(42)
    })

    it('shows none of the keys the app keeps, and says there are no properties', async () => {
      await dispatch('set_property', {
        blockId,
        key: 'listStyle',
        value: { value_text: 'bullet' },
      })
      renderWithProvider(<BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} />)

      expect(await screen.findByText(t('property.noProperties'))).toBeInTheDocument()
      expect(screen.queryByText('listStyle')).not.toBeInTheDocument()
    })
  })

  it('does not crash when reloading properties after ref save fails', async () => {
    const props = [makeProp('linked_page', { value_ref: null })]
    const defs = [makeDef('linked_page', 'ref')]
    // The initial load succeeds; the reload `onRefSaved` triggers rejects.
    let loaded = false
    setupMock(props, defs, {
      get_properties: () => {
        if (loaded) return Promise.reject(new Error('reload failure'))
        loaded = true
        return props
      },
    })

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('Linked Page')).toBeInTheDocument()
    })

    // The reloadProperties function is passed as onRefSaved to PropertyRowEditor.
    // It catches errors silently (logger.warn only, no toast).
    // Verify the component is still rendered and didn't crash.
    expect(screen.getByText('Linked Page')).toBeInTheDocument()
  })
})

// A value that doesn't fit its key is marked in its field, shows even
// when it sits in the boolean slot, and an untouched blur leaves it as it is.
describe("BlockPropertyDrawer values that don't fit", () => {
  const mark = (key: string, value: string) =>
    screen.queryByRole('button', { name: t('property.unfitReview', { key, value }) })

  it("marks a value outside a select's options, and not one that fits", async () => {
    setupMock(
      [makeProp('project', { value_text: 'beta' }), makeProp('context', { value_text: 'work' })],
      [{ ...makeDef('project', 'select'), options: '["alpha"]' }, makeDef('context')],
    )
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    expect(await screen.findByLabelText(t('property.valueLabel', { key: 'Project' }))).toHaveValue(
      'beta',
    )
    expect(mark('Project', 'beta')).toBeInTheDocument()
    expect(mark('Context', 'work')).not.toBeInTheDocument()
  })

  it("shows a text key's boolean as true", async () => {
    setupMock([makeProp('note', { value_bool: 1 })], [makeDef('note')])
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    expect(await screen.findByLabelText(t('property.valueLabel', { key: 'Note' }))).toHaveValue(
      'true',
    )
    expect(mark('Note', 'true')).toBeInTheDocument()
  })

  // A list a key of one value does not take still shows, as its text.
  it("shows a text key's list as its items' text", async () => {
    setupMock([makeProp('note', { value_list: ['a', 'b, c'] })], [makeDef('note')])
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    expect(await screen.findByLabelText(t('property.valueLabel', { key: 'Note' }))).toHaveValue(
      'a, "b, c"',
    )
  })

  // An undeclared key's list, as an import writes one, is its items.
  it("shows an undeclared key's list as its items", async () => {
    setupMock([makeProp('note', { value_list: ['a', 'b, c'] })], [])
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    const items = await screen.findByRole('group', {
      name: t('pageProperty.valueLabel', { key: 'Note' }),
    })
    expect(within(items).getByText('b, c')).toBeInTheDocument()
    expect(screen.queryByDisplayValue(/b, c/)).not.toBeInTheDocument()
  })

  it("shows a ref under a number key as its target's title, and an untouched blur writes nothing", async () => {
    const user = userEvent.setup()
    setupMock([makeProp('weight', { value_ref: 'WEIGHT_TARGET' })], [makeDef('weight', 'number')], {
      batch_resolve: () => [
        { id: 'WEIGHT_TARGET', title: 'My Target', block_type: 'page', deleted: false },
      ],
    })
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    // Asked for: the title is not cached.
    await waitFor(() =>
      expect(screen.getByLabelText(t('property.valueLabel', { key: 'Weight' }))).toHaveValue(
        'My Target',
      ),
    )
    expect(mark('Weight', 'My Target')).toBeInTheDocument()

    await user.click(screen.getByLabelText(t('property.valueLabel', { key: 'Weight' })))
    await user.tab()
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
  })

  it("writes nothing when a text key's ref is blurred untouched", async () => {
    const user = userEvent.setup()
    const { useResolveStore, keyFor } = await import('@/stores/resolve')
    useResolveStore.setState({
      cache: new Map([
        [
          keyFor(SEED_IDS.SPACE_PERSONAL, 'TARGET_PAGE'),
          { title: 'My Target', deleted: false, resolved: true },
        ],
      ]),
      version: 1,
    })
    setupMock([makeProp('note', { value_ref: 'TARGET_PAGE' })], [makeDef('note')])
    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)

    const input = await screen.findByLabelText(t('property.valueLabel', { key: 'Note' }))
    expect(input).toHaveValue('My Target')

    await user.click(input)
    await user.tab()
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
  })

  describe('against the real mock', () => {
    const blockId = SEED_IDS.BLOCK_GS_1

    beforeEach(() => {
      seedBlocks()
      spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).set('weight', {
        key: 'weight',
        value_type: 'number',
        options: null,
        created_at: '2026-01-01T00:00:00.000Z',
        builtin: false,
      })
      properties.set(blockId, new Map([['weight', makeProp('weight', { value_text: 'abc' })]]))
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
    })

    it('writes nothing and raises no toast on an untouched blur, and saves an edit', async () => {
      const user = userEvent.setup()
      renderWithProvider(<BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} />)
      const input = await screen.findByLabelText(t('property.valueLabel', { key: 'Weight' }))
      expect(mark('Weight', 'abc')).toBeInTheDocument()

      await user.click(input)
      await user.tab()

      expect(toast.error).not.toHaveBeenCalled()
      expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
      expect(properties.get(blockId)?.get('weight')?.['value_text']).toBe('abc')

      // Positive control: an edit of the same field is written.
      await user.clear(input)
      await user.type(input, '42')
      await user.tab()
      await waitFor(() => {
        expect(properties.get(blockId)?.get('weight')?.['value_num']).toBe(42)
      })
    })

    it('has no a11y violations with a marked field', async () => {
      renderWithProvider(<BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} />)
      await screen.findByLabelText(t('property.valueLabel', { key: 'Weight' }))
      const sheet = document.querySelector('[data-slot="sheet-content"]') as HTMLElement
      await waitFor(async () => {
        expect(await axe(sheet)).toHaveNoViolations()
      })
    })
  })
})

// ── PropertyField unit tests ──────────────────────────────────────────────

describe('PropertyField', () => {
  it('renders label and value', () => {
    render(
      <PropertyField label="Status" value="active" ariaLabel="Status value" onSave={vi.fn()} />,
    )

    // The label truncates to the badge's width, as TruncatedText.
    expect(screen.getByText('Status')).toHaveAttribute('data-slot', 'truncated-text')
    expect(screen.getByDisplayValue('active')).toBeInTheDocument()
  })

  it('calls onSave when input is blurred', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    render(<PropertyField label="Name" value="" ariaLabel="Name value" onSave={onSave} />)

    const input = screen.getByLabelText('Name value')
    await user.click(input)
    await user.type(input, 'hello')
    await user.tab()

    expect(onSave).toHaveBeenCalledWith('hello')
  })

  // The stored value may have changed under the open field; writing the shown one back would
  // overwrite it.
  it('writes nothing when an untouched field is left', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    render(<PropertyField label="Name" value="active" ariaLabel="Name value" onSave={onSave} />)

    const input = screen.getByLabelText('Name value')
    await user.click(input)
    expect(input).toHaveValue('active')
    await user.tab()
    expect(onSave).not.toHaveBeenCalled()

    // Emptying it is an edit.
    await user.clear(input)
    await user.tab()
    expect(onSave).toHaveBeenCalledExactlyOnceWith('')
  })

  // Another field's save reloads every property, so a value synced since lands in a mounted field.
  describe('when the stored value changes under the field', () => {
    async function mountThenChange(
      from: string,
      to: string,
      before: (input: HTMLElement, user: ReturnType<typeof userEvent.setup>) => Promise<void>,
    ) {
      const user = userEvent.setup()
      const onSave = vi.fn()
      const field = (value: string) => (
        <PropertyField label="Name" value={value} ariaLabel="Name value" onSave={onSave} />
      )
      const { rerender } = render(field(from))
      const input = screen.getByLabelText('Name value')
      await before(input, user)
      rerender(field(to))
      return { user, onSave, input }
    }

    it('an untouched field shows it and writes nothing', async () => {
      const { user, onSave, input } = await mountThenChange('old', 'synced', async (el, u) =>
        u.click(el),
      )
      expect(input).toHaveValue('synced')
      await user.tab()
      await user.click(input)
      await user.tab()
      expect(onSave).not.toHaveBeenCalled()
    })

    it('keeps the text being typed, and writes it when left', async () => {
      const { user, onSave, input } = await mountThenChange('old', 'synced', async (el, u) => {
        await u.click(el)
        await u.type(el, 'er')
      })
      expect(input).toHaveValue('older')
      await user.tab()
      expect(onSave).toHaveBeenCalledExactlyOnceWith('older')
    })

    it('shows it over an edit that was already left', async () => {
      const { user, onSave, input } = await mountThenChange('1', '2', async (el, u) => {
        await u.type(el, '.0')
        await u.tab()
      })
      expect(onSave).toHaveBeenCalledExactlyOnceWith('1.0')
      expect(input).toHaveValue('2')
      await user.click(input)
      await user.tab()
      expect(onSave).toHaveBeenCalledOnce()
    })
  })

  it('after Escape, a save that answers late is shown and not written over', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    const field = (value: string) => (
      <PropertyField label="Name" value={value} ariaLabel="Name value" onSave={onSave} />
    )
    const { rerender } = render(field('one'))
    const input = screen.getByLabelText('Name value')
    await user.clear(input)
    await user.type(input, 'two{Enter}')
    expect(onSave).toHaveBeenCalledExactlyOnceWith('two')
    await user.type(input, 'x{Escape}')
    rerender(field('two'))
    expect(input).toHaveValue('two')
    await user.tab()
    expect(onSave).toHaveBeenCalledOnce()
  })

  it('a number typed another way is no change, and shows as it is stored', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    render(
      <PropertyField label="Guests" value="12" number ariaLabel="Guests value" onSave={onSave} />,
    )
    const input = screen.getByLabelText('Guests value')
    expect(input).toHaveAttribute('inputmode', 'decimal')
    await user.type(input, ',0{Enter}')
    expect(input).toHaveValue('12')
    expect(onSave).not.toHaveBeenCalled()
    await user.type(input, ',5{Enter}')
    expect(onSave).toHaveBeenCalledExactlyOnceWith('12,5')
  })

  it.each(['12', 'about 5'])(
    'text that is no number is handed on to be refused, and the stored %s comes back',
    async (stored) => {
      const user = userEvent.setup()
      const onSave = vi.fn()
      render(
        <PropertyField
          label="Guests"
          value={stored}
          number
          ariaLabel="Guests value"
          onSave={onSave}
        />,
      )
      const input = screen.getByLabelText('Guests value')
      await user.clear(input)
      await user.type(input, '5 people{Enter}')
      expect(onSave).toHaveBeenCalledExactlyOnceWith('5 people')
      expect(input).toHaveValue(stored)
    },
  )

  it('writes an edit again when left again, as after a save that failed', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    render(<PropertyField label="Name" value="old" ariaLabel="Name value" onSave={onSave} />)
    const input = screen.getByLabelText('Name value')
    await user.type(input, 'er')
    await user.tab()
    await user.click(input)
    await user.tab()
    expect(onSave.mock.calls).toEqual([['older'], ['older']])
  })

  it('calls onSave via Enter key', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    render(<PropertyField label="Name" value="" ariaLabel="Name value" onSave={onSave} />)

    const input = screen.getByLabelText('Name value')
    await user.click(input)
    await user.type(input, 'world')
    await user.keyboard('{Enter}')

    expect(onSave).toHaveBeenCalledWith('world')
  })

  it('calls onRemove when X button is clicked', async () => {
    const user = userEvent.setup()
    const onRemove = vi.fn()
    render(
      <PropertyField
        label="Tag"
        value="v1"
        ariaLabel="Tag value"
        onSave={vi.fn()}
        onRemove={onRemove}
        removeAriaLabel="Remove tag"
      />,
    )

    const removeBtn = screen.getByRole('button', { name: 'Remove tag' })
    await user.click(removeBtn)

    expect(onRemove).toHaveBeenCalledTimes(1)
  })

  it('does not render X button when onRemove is not provided', () => {
    render(
      <PropertyField label="ReadOnly" value="locked" ariaLabel="ReadOnly value" onSave={vi.fn()} />,
    )

    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('renders a text input by default', () => {
    render(<PropertyField label="Note" value="some text" ariaLabel="Note value" onSave={vi.fn()} />)

    const input = screen.getByLabelText('Note value')
    // When no type is specified, the input defaults to text
    expect(input).not.toHaveAttribute('type', 'date')
    expect(input).toHaveValue('some text')
  })

  it('shows icon styling when icon is provided', () => {
    // Use a simple SVG component as a stand-in for a LucideIcon
    const FakeIcon = ({ size }: { size: number }) => (
      <svg data-testid="fake-icon" width={size} height={size} />
    )
    render(
      <PropertyField
        icon={FakeIcon as unknown as import('lucide-react').LucideIcon}
        label="Due Date"
        value="2026-01-01"
        ariaLabel="Due Date value"
        onSave={vi.fn()}
      />,
    )

    const badge = screen
      .getByText('Due Date')
      .closest('[data-slot="property-label"]') as HTMLElement
    expect(badge).toHaveClass('flex', 'items-center', 'gap-1')
    expect(badge).not.toHaveClass('font-mono')
    expect(badge.querySelector('svg')).toBeInTheDocument()
  })

  it('has no a11y violations', async () => {
    const { container } = render(
      <PropertyField
        label="Status"
        value="active"
        ariaLabel="Status value"
        onSave={vi.fn()}
        onRemove={vi.fn()}
        removeAriaLabel="Remove status"
      />,
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})

// `meeting_date` is a built-in the user sets by hand, so the drawer's
// add-property list offers it, while the app's own built-ins stay out.
describe('BlockPropertyDrawer offers the user-set built-ins', () => {
  it('lists meeting_date when adding a property but not repeat-until', async () => {
    const user = userEvent.setup()
    setupMock(
      [],
      [
        { ...makeDef('meeting_date', 'date'), builtin: true },
        { ...makeDef('repeat-until', 'date'), builtin: true },
      ],
    )

    renderWithProvider(<BlockPropertyDrawer blockId="BLOCK_1" open onOpenChange={vi.fn()} />)
    await waitFor(() => {
      expect(screen.queryByTestId('block-property-drawer-loading')).not.toBeInTheDocument()
    })
    await user.click(screen.getByRole('button', { name: 'Add property' }))

    expect(await screen.findByText('Meeting Date')).toBeInTheDocument()
    expect(screen.queryByText('Repeat Until')).not.toBeInTheDocument()
  })

  // A key the block's tag lists is an empty row labelled with the tag,
  // written only once filled.
  describe('suggested by a tag, against the real mock', () => {
    const blockId = SEED_IDS.BLOCK_MTG_1

    beforeEach(async () => {
      seedBlocks()
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
      await dispatch('set_property', {
        blockId: SEED_IDS.TAG_WORK,
        key: 'tag_properties',
        value: { value_list: ['isbn'] },
      })
    })

    // The tag of `#work` typed just before is indexed after its text is saved,
    // and the change feed reports the edit once it is.
    it('offers the keys of a tag indexed while it is open', async () => {
      const untagged = SEED_IDS.BLOCK_GS_1
      renderWithProvider(<BlockPropertyDrawer blockId={untagged} open onOpenChange={vi.fn()} />)
      expect(await screen.findByText(t('property.noProperties'))).toBeInTheDocument()

      await dispatch('edit_block', { blockId: untagged, toText: `Read #[${SEED_IDS.TAG_WORK}]` })
      invalidateDomains(['structure'])

      expect(
        await screen.findByText(t('property.suggestedFrom', { tag: 'work' })),
      ).toBeInTheDocument()
      expect(screen.queryByText(t('property.noProperties'))).not.toBeInTheDocument()
    })

    // Neither editor saves through the text field's path.
    it('moves the focus on from a page picked and from a list given an item', async () => {
      const user = userEvent.setup()
      for (const [key, value_type, multiple] of [
        ['owner', 'ref', false],
        ['scores', 'number', true],
        ['isbn', 'text', false],
      ] as const) {
        spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).set(key, {
          ...makeDef(key, value_type),
          multiple,
        })
      }
      await dispatch('set_property', {
        blockId: SEED_IDS.TAG_WORK,
        key: 'tag_properties',
        value: { value_list: ['owner', 'scores', 'isbn'] },
      })
      renderWithProvider(<BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} />)

      await user.click(
        await screen.findByRole('button', { name: t('pageProperty.valueLabel', { key: 'Owner' }) }),
      )
      await user.click(await screen.findByRole('button', { name: 'Quick Notes' }))
      const addScore = () => screen.getByLabelText(t('property.addListItem', { key: 'Scores' }))
      await waitFor(() => expect(addScore()).toHaveFocus())
      expect(properties.get(blockId)?.get('owner')?.['value_ref']).toBe(SEED_IDS.PAGE_QUICK_NOTES)

      await user.keyboard('3{Enter}')
      await waitFor(() =>
        expect(screen.getByLabelText(t('pageProperty.valueLabel', { key: 'Isbn' }))).toHaveFocus(),
      )
      expect(properties.get(blockId)?.get('scores')?.['value_list']).toEqual([3])
    })

    it('offers the key from its tag and writes it once filled', async () => {
      const user = userEvent.setup()
      renderWithProvider(<BlockPropertyDrawer blockId={blockId} open onOpenChange={vi.fn()} />)
      expect(
        await screen.findByText(t('property.suggestedFrom', { tag: 'work' })),
      ).toBeInTheDocument()
      expect(properties.get(blockId)?.has('isbn') ?? false).toBe(false)

      await user.type(screen.getByLabelText(t('pageProperty.valueLabel', { key: 'Isbn' })), '978')
      await user.tab()
      await waitFor(() => {
        expect(properties.get(blockId)?.get('isbn')?.['value_text']).toBe('978')
      })
    })
  })
})
