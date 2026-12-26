/**
 * QueryResult for a query block in the search syntax, against the mock
 * backend's seed: the tag `work` is attached to "Ship v2.0 release" (TODO),
 * "Fix login bug" (DOING) and "Weekly standup notes", and typed in "Try tagging blocks …".
 */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { answerInvokeFromMock, stubInvoke } from '@/__tests__/helpers/invoke'
import { QueryResult } from '@/components/query/QueryResult'
import { t } from '@/lib/i18n'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

beforeEach(async () => {
  vi.clearAllMocks()
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  await answerInvokeFromMock(mockedInvoke)
})

function header(): HTMLElement {
  return within(screen.getByTestId('query-result')).getAllByRole('button')[0] as HTMLElement
}

describe('QueryResult in the search syntax', () => {
  it('runs the text and shows its tokens as the search box chips them', async () => {
    const { container } = render(<QueryResult expression="tag:#work state:TODO" />)

    expect(await screen.findByRole('listitem', { name: /Ship v2\.0 release/ })).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    expect(within(header()).getByText('tag:#work')).toBeInTheDocument()
    expect(within(header()).getByText('state:TODO')).toBeInTheDocument()
    expect(header()).toHaveTextContent(t('query.resultCount', { count: 1 }))
    expect(await axe(container)).toHaveNoViolations()
  })

  it('runs an OR of filters and shows OR between its branches (#6742)', async () => {
    const { container } = render(
      <QueryResult expression="priority:3 OR state:TODO (tag:#work OR priority:2)" />,
    )

    // Priority 3 ("Write documentation"), or TODO and either work ("Ship v2.0
    // release") or priority 2 ("Design new dashboard").
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(3))
    expect(header()).toHaveTextContent(
      /priority:3\s*OR\s*state:TODO\s*\(tag:#work\s*OR\s*priority:2\)/,
    )
    expect(await axe(container)).toHaveNoViolations()
  })

  it('runs a NOT and shows it before what it negates', async () => {
    const { container } = render(
      <QueryResult expression="tag:#work NOT (state:TODO OR priority:2) NOT priority:1" />,
    )

    // Of the four `work` blocks, one is TODO and one has priority 2.
    await waitFor(() => expect(header()).toHaveTextContent(t('query.resultCount', { count: 2 })))
    expect(header()).toHaveTextContent(
      /tag:#work\s*NOT\s*\(state:TODO\s*OR\s*priority:2\)\s*NOT\s*priority:1/,
    )
    expect(await axe(container)).toHaveNoViolations()
  })

  it('puts a negated AND in parentheses', async () => {
    render(<QueryResult expression="tag:#work NOT (state:TODO priority:1)" />)
    await waitFor(() =>
      expect(header()).toHaveTextContent(/tag:#work\s*NOT\s*\(state:TODO\s*priority:1\)/),
    )
  })

  it('keys each branch and each NOT by a filter of its own', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const or = 'state:TODO OR NOT priority:1 OR NOT priority:2 OR (tag:#work priority:3)'
    render(<QueryResult expression={`${or} OR (tag:#work state:DONE)`} />)
    render(<QueryResult expression="tag:#work NOT (state:TODO OR priority:2) NOT priority:1" />)

    await waitFor(() =>
      expect(screen.getAllByTestId('query-result').map((block) => block.textContent)).toEqual([
        expect.stringContaining('NOTpriority:2OR'),
        expect.stringContaining('NOTpriority:1'),
      ]),
    )
    const repeated = error.mock.calls.filter(([message]) => String(message).includes('same key'))
    error.mockRestore()
    expect(repeated).toEqual([])
  })

  it('shows a tag chip as its tag name', async () => {
    useResolveStore.getState().batchSet([{ id: SEED_IDS.TAG_WORK, title: 'work', deleted: false }])
    render(<QueryResult expression={`#[${SEED_IDS.TAG_WORK}]`} />)

    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(4))
    expect(within(header()).getByText('tag:#work')).toBeInTheDocument()
  })

  it('shows a page chip as its title', async () => {
    const id = SEED_IDS.PAGE_QUICK_NOTES
    useResolveStore.getState().batchSet([{ id, title: 'Quick Notes', deleted: false }])
    render(<QueryResult expression={`links-to:[[${id}]] NOT prop:author=[[${id}]]`} />)

    await waitFor(() => expect(header()).toHaveTextContent('links-to:[[Quick Notes]]'))
    expect(within(header()).getByText('prop:author=[[Quick Notes]]')).toBeInTheDocument()
  })

  it('names each token it cannot run in the error state, and runs nothing', async () => {
    const { container } = render(<QueryResult expression="state:todo due:<2026-0" />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(
      [
        t('query.text.problem', {
          token: 'state:todo',
          column: 1,
          message: t('searchQuery.unknownState', { value: 'todo' }),
        }),
        t('query.text.problem', {
          token: 'due:<2026-0',
          column: 12,
          message: `InvalidDateFilter: ${t('searchQuery.dateExpectedAfterOperator', { op: '<', rest: '2026-0' })}`,
        }),
      ].join('; '),
    )
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument()
    expect(mockedInvoke.mock.calls.map(([cmd]) => cmd)).not.toContain('run_advanced_query')
    expect(await axe(container)).toHaveNoViolations()
  })

  it('shows a failed query as its error', async () => {
    stubInvoke(mockedInvoke, {
      run_advanced_query: () => Promise.reject(new Error('engine down')),
    })
    render(<QueryResult expression="state:TODO" />)

    expect(await screen.findByRole('alert')).toHaveTextContent('engine down')
  })
})
