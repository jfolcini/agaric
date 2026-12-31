import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { emptyPage, makeBlockRow } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { ReferencingSections } from '@/components/pages/ReferencingSections'
import { invalidateDomains } from '@/hooks/derived-caches'
import type { BlockRow, ReferencingKey } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { invalidateNameCaches } from '@/lib/name-change-bus'
import { dispatchPropertyChange } from '@/lib/property-change-dispatch'
import { queryClient } from '@/lib/query-client'
import { useSpaceStore } from '@/stores/space'

const FRANK = 'PAGE0000000000000000000001'
const DUNE = makeBlockRow({
  id: 'PAGE0000000000000000000002',
  block_type: 'page',
  content: 'Dune',
  page_id: 'PAGE0000000000000000000002',
})
const NOTE = makeBlockRow({
  id: 'BLOCK000000000000000000001',
  content: 'Letters to edit',
  todo_state: 'TODO',
  parent_id: DUNE.id,
  page_id: DUNE.id,
})
const HERETICS = makeBlockRow({ ...DUNE, id: 'PAGE0000000000000000000003', content: 'Heretics' })

/** What the backend holds: the keys that name Frank, and the rows under each. */
let keys: ReferencingKey[]
let held: Record<string, BlockRow[] | Error>

beforeEach(() => {
  vi.clearAllMocks()
  queryClient.clear()
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  keys = [
    { key: 'author', tags: ['article', 'my book'] },
    { key: 'co_editors', tags: [] },
  ]
  held = { author: [DUNE], co_editors: [NOTE] }
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands({
      list_referencing_keys: ({ pageId }) => (pageId === FRANK ? keys : []),
      run_advanced_query: (args) => {
        const { filter, cursor } = args['request'] as {
          filter: { children: { primitive: { key?: string; predicate?: unknown } }[] }
          cursor: string | null
        }
        const { key = '', predicate } = filter.children[1]?.primitive ?? {}
        expect(predicate).toEqual({ type: 'Eq', value: { type: 'Ref', value: FRANK } })
        const rows = held[key]
        if (rows === undefined || rows instanceof Error) throw rows ?? new Error(key)
        const at = Number(cursor ?? 0)
        const next = at + 1 < rows.length ? String(at + 1) : null
        return {
          rows: rows.slice(at, at + 1),
          nextCursor: next,
          hasMore: next !== null,
          totalCount: cursor === null ? rows.length : null,
        }
      },
      set_property_batch: () => ({ updated: 1, op_refs: [] }),
      // A names change reads the page icons again; there are none.
      query_by_property: () => emptyPage,
      batch_resolve: () => [{ id: DUNE.id, title: 'Dune', block_type: 'page', deleted: false }],
    }),
  )
})

const BOOKS = '#article, #[[my book]] · Author'
const findSection = (name: string) => screen.findByRole('region', { name })

describe('ReferencingSections', () => {
  it('lists what holds the page, a section per property under its tags', async () => {
    const { container } = render(<ReferencingSections pageId={FRANK} />)

    const books = await findSection(BOOKS)
    expect(within(books).getByText('Dune')).toBeInTheDocument()
    expect(within(books).getByRole('button', { name: `${BOOKS} 1` })).toBeInTheDocument()
    // A key no tag lists stands under its own name.
    const edits = await findSection('Co Editors')
    expect(within(edits).getByText('Letters to edit')).toBeInTheDocument()
    expect(within(edits).getByRole('button', { name: /TODO|To do/i })).toBeInTheDocument()
    expect(within(edits).getByText(/Dune/)).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('shows a task’s priority and dates, and its menu takes the dates away', async () => {
    held = {
      author: [DUNE],
      co_editors: [
        { ...NOTE, priority: '1', due_date: '2099-08-09', scheduled_date: '2099-08-02' },
      ],
    }
    render(<ReferencingSections pageId={FRANK} />)
    const row = within(await findSection('Co Editors')).getByRole('listitem')
    expect(within(row).getByTestId('priority-badge')).toHaveTextContent('P1')
    expect(within(row).getByRole('button', { name: /Aug 9, 2099/ })).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: /Aug 2, 2099/ })).toBeInTheDocument()

    fireEvent.contextMenu(row)
    fireEvent.click(await screen.findByRole('menuitem', { name: t('agenda.noDate') }))
    await waitFor(() =>
      expect(
        vi
          .mocked(invoke)
          .mock.calls.filter(([cmd]) => cmd === 'set_property_batch')
          .map(([, args]) => args),
      ).toEqual([
        { blockIds: [NOTE.id], key: 'due_date', value: null },
        { blockIds: [NOTE.id], key: 'scheduled_date', value: null },
      ]),
    )
  })

  it('shows nothing on a page no property names', async () => {
    const { container } = render(<ReferencingSections pageId={DUNE.id} />)
    await waitFor(() => expect(invoke).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })

  it('opens a row where it is, by a press and by keyboard', async () => {
    const user = userEvent.setup()
    const onNavigateToPage = vi.fn()
    render(<ReferencingSections pageId={FRANK} onNavigateToPage={onNavigateToPage} />)

    await user.click(within(await findSection('Co Editors')).getByText('Letters to edit'))
    expect(onNavigateToPage).toHaveBeenLastCalledWith(DUNE.id, 'Dune', NOTE.id)

    within(await findSection(BOOKS))
      .getByRole('listitem')
      .focus()
    await user.keyboard('{Enter}')
    expect(onNavigateToPage).toHaveBeenLastCalledWith(DUNE.id, 'Dune', DUNE.id)
  })

  it('counts every row, loads more of them and folds', async () => {
    const user = userEvent.setup()
    held = { author: [DUNE, HERETICS], co_editors: [] }
    render(<ReferencingSections pageId={FRANK} />)

    const books = await findSection(BOOKS)
    const header = within(books).getByRole('button', { name: `${BOOKS} 2` })
    expect(within(books).queryByText('Heretics')).not.toBeInTheDocument()
    await user.click(within(books).getByRole('button', { name: /^Load more/ }))
    expect(await within(books).findByText('Heretics')).toBeInTheDocument()

    await user.click(header)
    expect(header).toHaveAttribute('aria-expanded', 'false')
    expect(within(books).queryByText('Dune')).not.toBeInTheDocument()
    // Its rows went to the Trash between the two reads.
    expect(screen.queryByRole('region', { name: 'Co Editors' })).not.toBeInTheDocument()
  })

  it.each([
    ['a sync changed what names the page', invalidateNameCaches],
    ['a property is written', () => dispatchPropertyChange({ block_id: 'B', changed_keys: [] })],
  ])('reads again when %s', async (_when, change) => {
    render(<ReferencingSections pageId={FRANK} />)
    await findSection(BOOKS)
    keys = [{ key: 'author', tags: ['book'] }]
    held = { author: [HERETICS] }
    act(change)
    const books = await findSection('#book · Author')
    expect(await within(books).findByText('Heretics')).toBeInTheDocument()
    expect(within(books).queryByText('Dune')).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Co Editors' })).not.toBeInTheDocument()
  })

  it('follows an edit of a block that holds the page', async () => {
    render(<ReferencingSections pageId={FRANK} />)
    await screen.findByText('Letters to edit')

    held = { author: [DUNE], co_editors: [{ ...NOTE, content: 'Letters to print' }] }
    act(() => invalidateDomains(['structure']))

    expect(await screen.findByText('Letters to print')).toBeInTheDocument()
  })

  it('reads the keys again when the page is opened again', async () => {
    const { unmount } = render(<ReferencingSections pageId={FRANK} />)
    await findSection(BOOKS)
    unmount()
    keys = [...keys, { key: 'editor', tags: [] }]
    held = { ...held, editor: [HERETICS] }
    render(<ReferencingSections pageId={FRANK} />)
    expect(await findSection('Editor')).toBeInTheDocument()
  })

  it('shows nothing when the keys cannot be read', async () => {
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        list_referencing_keys: () => {
          throw new Error('boom')
        },
      }),
    )
    const { container } = render(<ReferencingSections pageId={FRANK} />)
    await waitFor(() =>
      expect(queryClient.getQueryState(['referencing', FRANK])?.status).toBe('error'),
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('says a section did not load and tries it again', async () => {
    const user = userEvent.setup()
    held = { author: new Error('boom'), co_editors: [NOTE] }
    render(<ReferencingSections pageId={FRANK} />)
    const books = await findSection(BOOKS)
    expect(within(books).getByRole('alert')).toHaveTextContent(`Failed to load ${BOOKS}`)

    held = { author: [DUNE], co_editors: [NOTE] }
    await user.click(within(books).getByRole('button', { name: 'Retry' }))
    expect(await within(books).findByText('Dune')).toBeInTheDocument()
  })
})
