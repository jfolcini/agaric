import { invoke } from '@tauri-apps/api/core'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { typeDate } from '@/__tests__/helpers/date-field'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { propertyHandlers } from '@/__tests__/helpers/properties'
import {
  BacklinkFilterForm,
  type BacklinkFilterKind,
  type SourcePageOption,
} from '@/components/backlink-filter/BacklinkFilterForm'
import type { BacklinkFilter } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { PRIORITY_LEVELS } from '@/lib/priority-levels'
import { formatPropertyName } from '@/lib/property-utils'
import { TASK_STATES } from '@/lib/task-states'
import { useSpaceStore } from '@/stores/space'

const SOURCE_PAGES: SourcePageOption[] = [
  { pageId: 'P1', pageTitle: 'Alpha', blockCount: 2 },
  { pageId: 'P2', pageTitle: 'Beta', blockCount: 5 },
  { pageId: 'P3', pageTitle: null, blockCount: 1 },
]

function setup(kind: BacklinkFilterKind, sourcePages = SOURCE_PAGES) {
  const added: BacklinkFilter[] = []
  const { container } = render(
    <BacklinkFilterForm kind={kind} sourcePages={sourcePages} onAdd={(f) => added.push(f)} />,
  )
  return { user: userEvent.setup(), added, container }
}

const add = () => screen.getByRole('button', { name: 'Add' })

beforeEach(() => {
  localStorage.clear()
  useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands({
      ...propertyHandlers({ note: 'text', effort: 'number', starts: 'date', owner: 'ref' }),
      list_all_tags_in_space: () => [
        { tag_id: 'TAG_1', name: 'work', usage_count: 1, updated_at: '' },
      ],
    }),
  )
})

describe('BacklinkFilterForm', () => {
  it.each<[BacklinkFilterKind, string, BacklinkFilter]>([
    ['type', 'Content', { type: 'BlockType', block_type: 'content' }],
    ['type', 'Tag', { type: 'BlockType', block_type: 'tag' }],
    ['status', 'DOING', { type: 'TodoState', state: 'DOING' }],
    [
      'status',
      'None',
      {
        type: 'Not',
        filter: { type: 'Or', filters: TASK_STATES.map((state) => ({ type: 'TodoState', state })) },
      },
    ],
    ['priority', '2', { type: 'Priority', level: '2' }],
    [
      'priority',
      'None',
      {
        type: 'Not',
        filter: {
          type: 'Or',
          filters: PRIORITY_LEVELS.map((level) => ({ type: 'Priority', level })),
        },
      },
    ],
  ])('%s: pressing %s adds it', async (kind, choice, filter) => {
    const { user, added } = setup(kind)
    await user.click(screen.getByRole('button', { name: choice }))
    expect(added).toEqual([filter])
  })

  it.each<[BacklinkFilterKind, string, BacklinkFilter]>([
    ['contains', 'Contains text', { type: 'Contains', query: 'plan b' }],
    ['tagPrefix', 'Tag prefix', { type: 'HasTagPrefix', prefix: 'plan b' }],
  ])('%s: adds the typed text, trimmed, on Enter', async (kind, label, filter) => {
    const { user, added } = setup(kind)
    expect(add()).toBeDisabled()
    await user.type(screen.getByRole('textbox', { name: label }), ' plan b {Enter}')
    expect(added).toEqual([filter])
  })

  it('tag: adds the picked tag by its id', async () => {
    const { user, added } = setup('tag')
    await user.click(await screen.findByRole('option', { name: 'work' }))
    expect(added).toEqual([{ type: 'HasTag', tag_id: 'TAG_1' }])
  })

  it('created: adds the days it was given', async () => {
    const { user, added } = setup('created')
    await typeDate(user, screen.getByLabelText('Created after'), '2026-01-31')
    await user.click(add())
    expect(added).toEqual([{ type: 'CreatedInRange', after: '2026-01-31', before: null }])
  })

  it.each<[string, string, string, BacklinkFilter]>([
    ['note', 'Eq', 'x', { type: 'PropertyText', key: 'note', op: 'Eq', value: 'x' }],
    ['note', 'Contains', 'x', { type: 'PropertyText', key: 'note', op: 'Contains', value: 'x' }],
    ['note', 'Ne', 'x', { type: 'PropertyText', key: 'note', op: 'Neq', value: 'x' }],
    ['effort', 'Gte', '3', { type: 'PropertyNum', key: 'effort', op: 'Gte', value: 3 }],
    [
      'starts',
      'Lt',
      '2026-01-31',
      { type: 'PropertyDate', key: 'starts', op: 'Lt', value: '2026-01-31' },
    ],
    ['note', 'Exists', '', { type: 'PropertyIsSet', key: 'note' }],
    ['note', 'NotExists', '', { type: 'PropertyIsEmpty', key: 'note' }],
  ])('property: %s %s %s', async (key, op, value, filter) => {
    const { user, added } = setup('property')
    await screen.findByRole('option', { name: formatPropertyName(key, t) })
    await user.selectOptions(screen.getByLabelText('Property key'), key)
    await user.selectOptions(screen.getByLabelText('Comparison'), op)
    if (value) {
      const field = screen.getByLabelText('Value')
      await (key === 'starts' ? typeDate(user, field, value) : user.type(field, value))
    }
    await user.click(add())
    expect(added).toEqual([filter])
  })

  it('property: one that holds a page is only set or not set', async () => {
    const { user } = setup('property')
    await screen.findByRole('option', { name: 'Owner' })
    await user.selectOptions(screen.getByLabelText('Property key'), 'owner')
    const ops = within(screen.getByLabelText('Comparison')).getAllByRole('option')
    expect(ops.map((op) => (op as HTMLOptionElement).value)).toEqual(['Exists', 'NotExists'])
  })

  it('source page: lists the pages by their references, and searches them', async () => {
    const { user, container } = setup('sourcePage')
    const rows = () => screen.queryAllByRole('button').map((row) => row.textContent)
    expect(rows()).toEqual(['Beta(5)', 'Alpha(2)', 'Untitled(1)'])
    expect(await axe(container)).toHaveNoViolations()
    await user.type(screen.getByRole('textbox'), 'alp')
    expect(rows()).toEqual(['Alpha(2)'])
    await user.type(screen.getByRole('textbox'), 'zz')
    expect(screen.getByText(t('sourceFilter.noPagesFound'))).toBeInTheDocument()
  })

  it("source page: a journal page is shown in the user's date format, and found by it and by its title", async () => {
    localStorage.setItem('journal-date-format', 'dd/MM/yyyy')
    const { user, added } = setup('sourcePage', [
      ...SOURCE_PAGES,
      { pageId: 'DAY', pageTitle: '2026-06-17', blockCount: 9 },
    ])
    const rows = () => screen.queryAllByRole('button').map((row) => row.textContent)
    expect(rows()).toEqual(['17/06/2026(9)', 'Beta(5)', 'Alpha(2)', 'Untitled(1)'])
    const field = screen.getByRole('textbox')
    for (const typed of ['17/06', '2026-06-17']) {
      await user.clear(field)
      await user.type(field, typed)
      expect(rows()).toEqual(['17/06/2026(9)'])
    }
    await user.click(screen.getByRole('button', { name: /^17/ }))
    expect(added).toEqual([{ type: 'SourcePage', included: ['DAY'], excluded: [] }])
  })

  it.each<[string, BacklinkFilter]>([
    ['is', { type: 'SourcePage', included: ['P1'], excluded: [] }],
    ['is not', { type: 'SourcePage', included: [], excluded: ['P1'] }],
  ])('source page: %s a page adds it', async (op, filter) => {
    const { user, added } = setup('sourcePage')
    expect(screen.getByRole('radio', { name: 'is' })).toBeChecked()
    expect(screen.queryByText(t('sourceFilter.noPagesFound'))).not.toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: op }))
    await user.type(screen.getByRole('textbox', { name: 'Search source pages' }), 'alp ')
    await user.click(screen.getByRole('button', { name: /^Alpha/ }))
    expect(added).toEqual([filter])
  })
})
