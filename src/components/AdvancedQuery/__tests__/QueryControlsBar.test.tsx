import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type React from 'react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { propertyHandlers } from '@/__tests__/helpers/properties'
import type { QueryControlsBarProps } from '@/components/AdvancedQuery/QueryControlsBar'
import { QueryControlsBar } from '@/components/AdvancedQuery/QueryControlsBar'
import type { AggregateSpec, GroupSpec, SortKey } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { useSpaceStore } from '@/stores/space'

const noop = (): void => {}

const baseProps: QueryControlsBarProps = {
  fulltext: '',
  onFulltextChange: noop,
  sort: [],
  onSortChange: noop,
  groupBy: null,
  onGroupByChange: noop,
  aggregates: [],
  onAggregatesChange: noop,
  view: 'list',
  onViewChange: noop,
  boardAvailable: false,
}

describe('QueryControlsBar', () => {
  beforeEach(() => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands(propertyHandlers({ estimate: 'number', status: 'text' })),
    )
  })

  it('re-syncs the full-text input when the committed prop changes (e.g. a space switch)', () => {
    const { rerender } = render(<QueryControlsBar {...baseProps} fulltext="hello" />)
    const input = screen.getByTestId('advanced-query-fulltext') as HTMLInputElement
    expect(input.value).toBe('hello')

    // A space switch resets the committed `fulltext` to the new space's value.
    // Without the sync effect the input would keep showing the stale 'hello'
    // while the query sends nothing — the bug this guards against.
    rerender(<QueryControlsBar {...baseProps} fulltext="" />)
    expect(input.value).toBe('')

    rerender(<QueryControlsBar {...baseProps} fulltext="world" />)
    expect(input.value).toBe('world')
  })

  // Clearing the full-text term must downgrade a `Relevance` sort key.
  // The `Relevance` option is only offered while `hasFulltext`; if the user
  // empties the term with a Relevance sort active, the Select would go blank
  // (option gone) and the query would send an engine-rejected sort. The control
  // reconciles the committed sort array down to the in-vocabulary default.
  it('#2216 — downgrades a Relevance sort to Column/created when the full-text term is cleared', async () => {
    const onSortChange = vi.fn()

    // Owns the sort array so the reconcile (onSortChange) is applied and
    // reflected, mirroring the real parent store; fulltext is driven via prop.
    function Harness({ fulltext }: { fulltext: string }): React.ReactElement {
      const [sort, setSort] = useState<SortKey[]>([{ source: { type: 'Relevance' }, desc: false }])
      const handleSort = (next: SortKey[]): void => {
        onSortChange(next)
        setSort(next)
      }
      return (
        <QueryControlsBar
          {...baseProps}
          fulltext={fulltext}
          sort={sort}
          onSortChange={handleSort}
        />
      )
    }

    const { rerender } = render(<Harness fulltext="hello" />)

    // With a full-text term set, the Relevance option is available and selected.
    const row = screen.getByTestId('advanced-query-sort-row')
    const sourceSelect = within(row).getAllByRole('combobox')[0] as HTMLSelectElement
    expect(sourceSelect.value).toBe('__relevance__')
    expect(sourceSelect.querySelector('option[value="__relevance__"]')).not.toBeNull()

    // Clear the full-text term → the effect downgrades the Relevance sort key.
    rerender(<Harness fulltext="" />)

    await waitFor(() => {
      expect(onSortChange).toHaveBeenCalledWith([
        { source: { type: 'Column', name: 'created' }, desc: false },
      ])
    })
    // The Select now shows an in-vocabulary column value (not a blank/missing option).
    expect(sourceSelect.value).toBe('created')
    // The Relevance option is no longer offered without a full-text term.
    expect(sourceSelect.querySelector('option[value="__relevance__"]')).toBeNull()
  })

  // The reconcile must be surgical: only Relevance keys are rewritten;
  // other keys keep their source, direction, and position in the ordered list.
  it('#2216 — downgrades only the Relevance key, preserving other sort keys in order', async () => {
    const onSortChange = vi.fn()
    render(
      <QueryControlsBar
        {...baseProps}
        fulltext=""
        sort={[
          { source: { type: 'Column', name: 'title' }, desc: true },
          { source: { type: 'Relevance' }, desc: true },
          { source: { type: 'Column', name: 'priority' }, desc: false },
        ]}
        onSortChange={onSortChange}
      />,
    )

    await waitFor(() => {
      expect(onSortChange).toHaveBeenCalledWith([
        { source: { type: 'Column', name: 'title' }, desc: true },
        { source: { type: 'Column', name: 'created' }, desc: true },
        { source: { type: 'Column', name: 'priority' }, desc: false },
      ])
    })
  })

  // A saved query that legitimately pairs Relevance with a full-text
  // term must NOT be downgraded on mount.
  it('#2216 — leaves a Relevance sort untouched while a full-text term is set', () => {
    const onSortChange = vi.fn()
    render(
      <QueryControlsBar
        {...baseProps}
        fulltext="hello"
        sort={[{ source: { type: 'Relevance' }, desc: false }]}
        onSortChange={onSortChange}
      />,
    )
    expect(onSortChange).not.toHaveBeenCalled()
  })
})

describe('QueryControlsBar — sort by a property (#7856)', () => {
  function Harness({ onChange }: { onChange: (sort: SortKey[]) => void }): React.ReactElement {
    const [sort, setSort] = useState<SortKey[]>([
      { source: { type: 'Column', name: 'title' }, desc: true },
    ])
    const handle = (next: SortKey[]): void => {
      onChange(next)
      setSort(next)
    }
    return <QueryControlsBar {...baseProps} sort={sort} onSortChange={handle} />
  }

  it.each<[string, SortKey['source']]>([
    ['Text', { type: 'Column', name: 'content' }],
    ['State', { type: 'Column', name: 'taskState' }],
    ['Scheduled', { type: 'Column', name: 'scheduledDate' }],
    ['Relevance', { type: 'Relevance' }],
  ])('sorts by %s', async (label, source) => {
    const user = userEvent.setup()
    const onSortChange = vi.fn()
    render(
      <QueryControlsBar
        {...baseProps}
        fulltext="hello"
        sort={[{ source: { type: 'Column', name: 'title' }, desc: true }]}
        onSortChange={onSortChange}
      />,
    )
    await user.selectOptions(screen.getByRole('combobox', { name: 'Sort field' }), label)
    expect(onSortChange).toHaveBeenLastCalledWith([{ source, desc: true }])
  })

  it('offers the task fields as columns, and any property by its name', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const { container } = render(<Harness onChange={onChange} />)
    const source = screen.getByRole('combobox', { name: 'Sort field' })

    await user.selectOptions(source, 'Due date')
    expect(onChange).toHaveBeenLastCalledWith([
      { source: { type: 'Column', name: 'dueDate' }, desc: true },
    ])
    expect(screen.queryByLabelText('Property to sort by')).not.toBeInTheDocument()

    await user.selectOptions(source, 'Property')
    await screen.findByRole('option', { name: 'estimate' })
    await user.selectOptions(screen.getByLabelText('Property to sort by'), 'estimate')
    // The direction stays what it was.
    expect(onChange).toHaveBeenLastCalledWith([
      { source: { type: 'Property', key: 'estimate' }, desc: true },
    ])
    expect(source).toHaveDisplayValue('Property')
    expect(await axe(container)).toHaveNoViolations()
  })
})

// `AggregateTarget::Property`: a fourth target option
// alongside `Rows`/`priority`/`position`, revealing a property-key input.
describe('QueryControlsBar — aggregate target Property (#4553 Phase 1)', () => {
  /** A small controlled harness so selecting "Property" and typing a key are
   * reflected back into the rendered row, mirroring how the real per-space
   * store round-trips `onAggregatesChange` into `aggregates`. */
  function Harness({
    onChange,
  }: {
    onChange: (aggregates: AggregateSpec[]) => void
  }): React.ReactElement {
    const [aggregates, setAggregates] = useState<AggregateSpec[]>([{ op: 'sum', target: null }])
    const handle = (next: AggregateSpec[]): void => {
      onChange(next)
      setAggregates(next)
    }
    return <QueryControlsBar {...baseProps} aggregates={aggregates} onAggregatesChange={handle} />
  }

  it('offers a Property option; no key input until it is selected', () => {
    render(<Harness onChange={vi.fn()} />)
    const row = screen.getByTestId('advanced-query-aggregate-row')
    const targetSelect = within(row).getByLabelText(
      t('advancedQuery.aggregate.targetLabel'),
    ) as HTMLSelectElement
    expect(Array.from(targetSelect.options).map((o) => o.value)).toEqual([
      '__none__',
      'priority',
      'position',
      '__property__',
    ])
    expect(
      within(row).queryByLabelText(t('advancedQuery.aggregate.propertyKeyLabel')),
    ).not.toBeInTheDocument()
  })

  it('selecting Property reveals the list of properties; picking one emits { type: "Property", key }', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    const row = screen.getByTestId('advanced-query-aggregate-row')
    const targetSelect = within(row).getByLabelText(
      t('advancedQuery.aggregate.targetLabel'),
    ) as HTMLSelectElement

    await user.selectOptions(targetSelect, 'Property')
    expect(onChange).toHaveBeenLastCalledWith([
      { op: 'sum', target: { type: 'Property', key: '' } },
    ])

    const keySelect = within(row).getByLabelText(t('advancedQuery.aggregate.propertyKeyLabel'))
    await within(row).findByRole('option', { name: 'estimate' })
    await user.selectOptions(keySelect, 'estimate')
    expect(onChange).toHaveBeenLastCalledWith([
      { op: 'sum', target: { type: 'Property', key: 'estimate' } },
    ])
    expect(keySelect).toHaveValue('estimate')
  })

  it('switching back to a Column target hides the key input again', async () => {
    const user = userEvent.setup()
    render(<Harness onChange={vi.fn()} />)
    const row = screen.getByTestId('advanced-query-aggregate-row')
    const targetSelect = within(row).getByLabelText(
      t('advancedQuery.aggregate.targetLabel'),
    ) as HTMLSelectElement

    await user.selectOptions(targetSelect, 'Property')
    await user.type(
      within(row).getByLabelText(t('advancedQuery.aggregate.propertyKeyLabel')),
      'estimate',
    )

    await user.selectOptions(targetSelect, 'Priority')
    expect(
      within(row).queryByLabelText(t('advancedQuery.aggregate.propertyKeyLabel')),
    ).not.toBeInTheDocument()
  })
})

// `GroupKey::Property` and `GroupKey::DateBucket` in the
// group-by picker. Both variants already existed on the wire; the picker just
// never offered them.
describe('QueryControlsBar — group by Property / DateBucket (#4553 Phase 2)', () => {
  /** Controlled harness so a picked group key is reflected back into the
   * rendered controls, mirroring the per-space store round-trip. */
  function Harness({
    initial = null,
    onChange,
  }: {
    initial?: GroupSpec | null
    onChange: (groupBy: GroupSpec | null) => void
  }): React.ReactElement {
    const [groupBy, setGroupBy] = useState<GroupSpec | null>(initial)
    const handle = (next: GroupSpec | null): void => {
      onChange(next)
      setGroupBy(next)
    }
    return <QueryControlsBar {...baseProps} groupBy={groupBy} onGroupByChange={handle} />
  }

  const groupSelect = (): HTMLSelectElement =>
    screen.getByLabelText('Group by') as HTMLSelectElement

  it('offers Property and Date after the five simple keys; no secondary controls until picked', () => {
    render(<Harness onChange={vi.fn()} />)
    expect(Array.from(groupSelect().options).map((o) => o.value)).toEqual([
      '__none__',
      'Tag',
      'Page',
      'State',
      'BlockType',
      'Priority',
      'Property',
      'DateBucket',
    ])
    expect(screen.queryByTestId('advanced-query-group-property-key')).not.toBeInTheDocument()
    expect(screen.queryByTestId('advanced-query-group-date')).not.toBeInTheDocument()
  })

  it('picking Property reveals the list of properties; picking one emits { type: "Property", key }', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)

    await user.selectOptions(groupSelect(), 'Property')
    expect(onChange).toHaveBeenLastCalledWith({ key: { type: 'Property', key: '' } })

    const keySelect = screen.getByLabelText('Property key to group by')
    await screen.findByRole('option', { name: 'status' })
    await user.selectOptions(keySelect, 'status')
    expect(onChange).toHaveBeenLastCalledWith({ key: { type: 'Property', key: 'status' } })
    expect(keySelect).toHaveValue('status')
    expect(groupSelect().value).toBe('Property')
  })

  it('picking Date seeds due/week and reveals source + unit selects that emit the pair', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)

    await user.selectOptions(groupSelect(), 'Date')
    expect(onChange).toHaveBeenLastCalledWith({
      key: { type: 'DateBucket', source: 'due', unit: 'week' },
    })
    expect(groupSelect().value).toBe('DateBucket')

    const dateRow = screen.getByTestId('advanced-query-group-date')
    const source = within(dateRow).getByLabelText('Date to group by') as HTMLSelectElement
    const unit = within(dateRow).getByLabelText('Bucket size') as HTMLSelectElement
    expect(Array.from(source.options).map((o) => o.value)).toEqual([
      'due',
      'scheduled',
      'created',
      'lastEdited',
    ])
    expect(Array.from(unit.options).map((o) => o.value)).toEqual(['day', 'week', 'month'])

    await user.selectOptions(source, 'Last edited')
    expect(onChange).toHaveBeenLastCalledWith({
      key: { type: 'DateBucket', source: 'lastEdited', unit: 'week' },
    })
    await user.selectOptions(unit, 'Month')
    expect(onChange).toHaveBeenLastCalledWith({
      key: { type: 'DateBucket', source: 'lastEdited', unit: 'month' },
    })
  })

  it('a loaded Property / DateBucket grouping (e.g. a saved view) selects its option, not None', () => {
    const { rerender } = render(
      <Harness initial={{ key: { type: 'Property', key: 'estimate' } }} onChange={vi.fn()} />,
    )
    expect(groupSelect().value).toBe('Property')
    expect(screen.getByLabelText('Property key to group by')).toHaveValue('estimate')

    rerender(
      <QueryControlsBar
        {...baseProps}
        groupBy={{ key: { type: 'DateBucket', source: 'scheduled', unit: 'day' } }}
      />,
    )
    expect(groupSelect().value).toBe('DateBucket')
    expect(screen.getByLabelText('Date to group by')).toHaveValue('scheduled')
    expect(screen.getByLabelText('Bucket size')).toHaveValue('day')
  })

  it('switching back to a simple key drops the secondary controls', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness initial={{ key: { type: 'Property', key: 'estimate' } }} onChange={onChange} />)

    await user.selectOptions(groupSelect(), 'Tag')
    expect(onChange).toHaveBeenLastCalledWith({ key: { type: 'Tag' } })
    expect(screen.queryByLabelText('Property key to group by')).not.toBeInTheDocument()
    expect(screen.queryByTestId('advanced-query-group-date')).not.toBeInTheDocument()
  })

  it('has no a11y violations with the Date controls revealed', async () => {
    const { container } = render(
      <Harness
        initial={{ key: { type: 'DateBucket', source: 'due', unit: 'week' } }}
        onChange={vi.fn()}
      />,
    )
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})

describe('QueryControlsBar — view (#6542)', () => {
  const view = () => screen.getByRole('radiogroup', { name: t('advancedQuery.view.label') })
  const segment = (name: string) => within(view()).getByRole('radio', { name })

  it('offers the board only when the group key has one, and says which do', () => {
    const byTag = { ...baseProps, groupBy: { key: { type: 'Tag' } } } as const
    const { rerender } = render(<QueryControlsBar {...byTag} boardAvailable={false} />)
    expect(segment(t('advancedQuery.view.board'))).toBeDisabled()
    expect(segment(t('advancedQuery.view.list'))).toBeChecked()
    expect(view()).toHaveAccessibleDescription(t('advancedQuery.view.boardHint'))

    rerender(<QueryControlsBar {...byTag} boardAvailable />)
    expect(segment(t('advancedQuery.view.board'))).toBeEnabled()
    expect(screen.queryByText(t('advancedQuery.view.boardHint'))).not.toBeInTheDocument()

    // With nothing to group by, the board picks the state itself.
    rerender(<QueryControlsBar {...baseProps} boardAvailable={false} />)
    expect(segment(t('advancedQuery.view.board'))).toBeEnabled()
    expect(screen.queryByText(t('advancedQuery.view.boardHint'))).not.toBeInTheDocument()
  })

  it('offers the table always, and says that it shows no groups', () => {
    const byTag = { ...baseProps, view: 'table', groupBy: { key: { type: 'Tag' } } } as const
    const { rerender } = render(<QueryControlsBar {...byTag} boardAvailable={false} />)
    expect(segment(t('advancedQuery.view.table'))).toBeChecked()
    // And why there is no board for them.
    expect(view()).toHaveAccessibleDescription(
      `${t('advancedQuery.view.tableHint')} ${t('advancedQuery.view.boardHint')}`,
    )
    rerender(<QueryControlsBar {...baseProps} view="table" boardAvailable />)
    expect(view()).not.toHaveAccessibleDescription()
  })

  it('emits the chosen view, and nothing for a press on the one already chosen', async () => {
    const user = userEvent.setup()
    const onViewChange = vi.fn()
    render(<QueryControlsBar {...baseProps} boardAvailable onViewChange={onViewChange} />)

    await user.click(segment(t('advancedQuery.view.list')))
    expect(onViewChange).not.toHaveBeenCalled()
    await user.click(segment(t('advancedQuery.view.board')))
    expect(onViewChange).toHaveBeenCalledExactlyOnceWith('board')
  })

  it('has no a11y violations with the board unavailable', async () => {
    const { container } = render(
      <QueryControlsBar {...baseProps} groupBy={{ key: { type: 'Tag' } }} boardAvailable={false} />,
    )
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})

describe('QueryControlsBar — groups inside groups, and their order (#7858)', () => {
  const byPage: GroupSpec = { key: { type: 'Page' } }
  const summaries: AggregateSpec[] = [
    { op: 'count', target: null },
    { op: 'sum', target: { type: 'Property', key: 'estimate' } },
  ]

  function Harness({
    groupBy: initialGroup,
    onChange,
  }: {
    groupBy: GroupSpec
    onChange: (groupBy: GroupSpec | null) => void
  }): React.ReactElement {
    const [groupBy, setGroupBy] = useState<GroupSpec | null>(initialGroup)
    const [aggregates, setAggregates] = useState(summaries)
    return (
      <QueryControlsBar
        {...baseProps}
        groupBy={groupBy}
        onGroupByChange={(next) => {
          onChange(next)
          setGroupBy(next)
        }}
        aggregates={aggregates}
        onAggregatesChange={setAggregates}
      />
    )
  }

  it('offers neither without a grouping, nor on a board or a table', () => {
    const { rerender } = render(<QueryControlsBar {...baseProps} />)
    expect(screen.queryByLabelText('Then by')).not.toBeInTheDocument()
    for (const view of ['board', 'table'] as const) {
      rerender(<QueryControlsBar {...baseProps} groupBy={byPage} view={view} boardAvailable />)
      expect(screen.queryByLabelText('Then by')).not.toBeInTheDocument()
      expect(screen.queryByLabelText('Sort groups by')).not.toBeInTheDocument()
    }
  })

  it('adds a second key and an order, and keeps them when the first key changes', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness groupBy={byPage} onChange={onChange} />)

    await user.selectOptions(screen.getByLabelText('Then by'), 'State')
    expect(onChange).toHaveBeenLastCalledWith({ ...byPage, inner: { type: 'State' } })
    await user.selectOptions(screen.getByLabelText('Sort groups by'), 'Sum (estimate)')
    await user.selectOptions(screen.getByLabelText('Order of the groups'), 'Ascending')
    await user.selectOptions(screen.getByLabelText('Group by'), 'Tag')
    expect(onChange).toHaveBeenLastCalledWith({
      key: { type: 'Tag' },
      inner: { type: 'State' },
      sort: { aggregate: 1, desc: false },
    })
  })

  it.each([
    { sorted: 1, removed: 0, left: { aggregate: 0, desc: true } },
    { sorted: 1, removed: 1, left: undefined },
    { sorted: 0, removed: 1, left: { aggregate: 0, desc: true } },
  ])(
    'removing summary $removed keeps groups sorted by summary $sorted, or by none',
    async ({ sorted, removed, left }) => {
      const user = userEvent.setup()
      const sort = { aggregate: sorted, desc: true }
      let last: GroupSpec | null = { ...byPage, sort }
      render(<Harness groupBy={last} onChange={(next) => (last = next)} />)
      const remove = screen.getAllByRole('button', { name: t('advancedQuery.aggregate.remove') })
      await user.click(remove[removed] as HTMLElement)
      expect(last?.sort).toEqual(left)
    },
  )

  it('is the query it was once both are set back', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness groupBy={byPage} onChange={onChange} />)
    await user.selectOptions(screen.getByLabelText('Then by'), 'State')
    await user.selectOptions(screen.getByLabelText('Then by'), 'None')
    expect(JSON.stringify(onChange.mock.lastCall?.[0])).toBe(JSON.stringify(byPage))
  })

  it('names the pickers of the second key by their level', () => {
    const due = { type: 'DateBucket', source: 'due', unit: 'week' } as const
    render(<Harness groupBy={{ key: due, inner: due }} onChange={vi.fn()} />)
    for (const name of ['Date to group by', 'Bucket size']) {
      expect(screen.getByLabelText(name)).toBeInTheDocument()
      expect(screen.getByLabelText(`Then by: ${name}`)).toBeInTheDocument()
    }
  })

  it('has no a11y violations with both shown', async () => {
    const { container } = render(
      <Harness
        groupBy={{ ...byPage, inner: { type: 'State' }, sort: { aggregate: 1, desc: true } }}
        onChange={vi.fn()}
      />,
    )
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})
