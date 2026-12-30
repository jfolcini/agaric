import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { FilterGroup } from '@/components/AdvancedQuery/FilterGroup'
import type { DatePredicate, FilterPrimitive } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import type { BuilderGroupNode } from '@/stores/advancedQuery'
import { keyFor, useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

const TARGET = '00000000000000000000PAGE02'

const DUE: DatePredicate = { type: 'On', date: 'this-week' }

const root: BuilderGroupNode = {
  kind: 'group',
  id: 0,
  op: 'And',
  negated: false,
  children: [
    { kind: 'leaf', id: 1, primitive: { type: 'LinksTo', target: TARGET }, negated: false },
    { kind: 'leaf', id: 2, primitive: { type: 'DueDate', predicate: DUE }, negated: false },
  ],
}

function cacheTitle(title: string) {
  useResolveStore.setState({
    cache: new Map([[keyFor(null, TARGET), { title, deleted: false, resolved: true }]]),
    version: useResolveStore.getState().version + 1,
  })
}

beforeEach(() => {
  useSpaceStore.setState({ currentSpaceId: null })
  cacheTitle('Old title')
})

function renderRoot(node = root, onSetLeaf = vi.fn()) {
  return render(
    <FilterGroup
      node={node}
      path={[]}
      depth={0}
      onSetLeaf={onSetLeaf}
      onAddLeaf={vi.fn()}
      onAddGroup={vi.fn()}
      onRemoveNode={vi.fn()}
      onSetGroupOp={vi.fn()}
      onToggleNegate={vi.fn()}
    />,
  )
}

describe('FilterGroup', () => {
  // The All / Any and NOT explanations open on a tap, not a hover title.
  it('opens what All and Any mean from the ⓘ beside the toggle', async () => {
    const user = userEvent.setup()
    const { container } = renderRoot()

    await user.click(screen.getByRole('button', { name: t('advancedQuery.builder.opInfoLabel') }))

    const help = await screen.findByRole('dialog', {
      name: t('advancedQuery.builder.opInfoLabel'),
    })
    expect(help).toHaveTextContent(t('advancedQuery.builder.op.andTitle'))
    expect(help).toHaveTextContent(t('advancedQuery.builder.op.orTitle'))
    expect(await axe(container)).toHaveNoViolations()
  })

  it('opens what NOT does from the ⓘ beside the group NOT toggle', async () => {
    const user = userEvent.setup()
    renderRoot()

    await user.click(
      screen.getByRole('button', { name: t('advancedQuery.builder.negateInfoLabel') }),
    )

    expect(
      await screen.findByRole('dialog', { name: t('advancedQuery.builder.negateInfoLabel') }),
    ).toHaveTextContent(t('advancedQuery.builder.negateHelp'))
  })

  it("follows a leaf's target title when the resolve cache changes it", async () => {
    const { container } = renderRoot()
    const leaf = screen.getAllByTestId('filter-group-leaf')[0]
    expect(leaf).toHaveTextContent('Old title')

    act(() => cacheTitle('New title'))

    expect(leaf).toHaveTextContent('New title')
    expect(await axe(container)).toHaveNoViolations()
  })

  // What a form does not hold, its Save would take away.
  it.each<FilterPrimitive>([
    { type: 'State', values: ['TODO', 'DONE'], is_null: true, exclude: true },
    { type: 'Priority', values: ['1', '2'], is_null: false, exclude: true },
    { type: 'BlockType', values: ['page'], exclude: true },
    { type: 'PathGlob', pattern: 'Work/*', exclude: true },
    { type: 'Created', after: '2026-01-02', before: '2026-02-03' },
    { type: 'DueDate', predicate: DUE },
    { type: 'Scheduled', predicate: { type: 'Between', from: '2026-01-02', to: '2026-02-03' } },
    {
      type: 'HasProperty',
      key: 'owned',
      predicate: { type: 'Eq', value: { type: 'Text', value: 'true' } },
    },
    {
      type: 'HasProperty',
      key: 'cost',
      predicate: { type: 'Lt', value: { type: 'Num', value: 5 } },
    },
    {
      type: 'HasParentMatching',
      matcher: {
        type: 'And',
        children: [{ type: 'Leaf', primitive: { type: 'DueDate', predicate: DUE } }],
      },
    },
  ])(
    'saves a $type condition as it was, when nothing in its form is changed',
    async (primitive) => {
      const user = userEvent.setup()
      const defs = [
        { key: 'owned', value_type: 'boolean', options: null, created_at: '', builtin: false },
        { key: 'cost', value_type: 'number', options: null, created_at: '', builtin: false },
      ]
      vi.mocked(invoke).mockImplementation(
        mockInvokeCommands({
          list_property_keys: () => defs.map(({ key }) => key),
          list_property_defs: () => ({
            items: defs,
            next_cursor: null,
            has_more: false,
            total_count: defs.length,
          }),
        }),
      )
      useSpaceStore.setState({ currentSpaceId: 'SPACE' })
      const onSetLeaf = vi.fn()
      const leaf = { kind: 'leaf', id: 1, primitive, negated: true } as const
      renderRoot({ ...root, children: [leaf] }, onSetLeaf)

      const [, chip] = within(screen.getByTestId('filter-group-leaf')).getAllByRole('button')
      await user.click(chip as HTMLElement)
      await user.click(await screen.findByRole('button', { name: t('action.save') }))
      expect(onSetLeaf).toHaveBeenCalledExactlyOnceWith([0], primitive)
    },
  )

  it('leaves a priority of none as a text: its form has no row for none', () => {
    const primitive: FilterPrimitive = {
      type: 'Priority',
      values: [],
      is_null: true,
      exclude: false,
    }
    renderRoot({ ...root, children: [{ kind: 'leaf', id: 1, primitive, negated: false }] })
    const leaf = screen.getByTestId('filter-group-leaf')
    expect(leaf).toHaveTextContent('priority none')
    expect(within(leaf).getAllByRole('button')).toHaveLength(2)
  })
})
