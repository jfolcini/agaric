/**
 * A page's Outgoing links section: what the page's blocks link to,
 * grouped by the target's page, unresolved targets on their own. Read as the
 * page opens, hidden while the page links nowhere, collapsed until opened, its
 * header counting the links; a link added or dropped refetches it in place.
 */
import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { deferred, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { OutgoingLinks } from '@/components/backlinks/OutgoingLinks'
import type { OutgoingLinkRow, PageResponse } from '@/lib/bindings'
import { recordGraphStructureChange } from '@/lib/graph-structure-events'
import { t } from '@/lib/i18n'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

function row(overrides: Partial<OutgoingLinkRow>): OutgoingLinkRow {
  return {
    source_id: 'SRC_1',
    source_content: 'see the plan',
    target_id: 'PAGE_PLAN',
    kind: 'page_link',
    target_page_id: 'PAGE_PLAN',
    target_page_title: 'Plan',
    ...overrides,
  }
}

function page(items: OutgoingLinkRow[], hasMore = false): PageResponse<OutgoingLinkRow> {
  return {
    items,
    next_cursor: hasMore ? 'NEXT' : null,
    has_more: hasMore,
    total_count: null,
  }
}

const TWO_LINKS = page([
  row({ source_id: 'SRC_1', source_content: 'see the plan' }),
  row({
    source_id: 'SRC_2',
    source_content: 'quote from notes',
    target_id: 'NOTE_BLOCK',
    kind: 'block_ref',
    target_page_id: 'PAGE_NOTES',
    target_page_title: 'Notes',
  }),
])

function renderSection(onNavigateToPage = vi.fn()) {
  return {
    onNavigateToPage,
    ...render(
      <OutgoingLinks pageId="PAGE_HOME" pageTitle="Home" onNavigateToPage={onNavigateToPage} />,
    ),
  }
}

/** The section's header button, once the first read has landed. */
const findHeader = () => screen.findByRole('button', { name: /^Outgoing links/ })

async function expand(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await findHeader())
}

const listCalls = () => mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_outgoing_links')

function answer(
  listOutgoingLinks: () => PageResponse<OutgoingLinkRow> | Promise<PageResponse<OutgoingLinkRow>>,
) {
  mockedInvoke.mockImplementation(
    mockInvokeCommands({ list_outgoing_links: listOutgoingLinks, batch_resolve: () => [] }),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
  answer(() => TWO_LINKS)
})

describe('OutgoingLinks (#6749)', () => {
  it('reads the first page as the page opens and counts it in the collapsed header', async () => {
    renderSection()
    const header = await findHeader()
    expect(header).toHaveAttribute('aria-expanded', 'false')
    expect(header).toHaveTextContent(`${t('outgoingLinks.header')} 2`)
    expect(screen.queryByText('see the plan')).not.toBeInTheDocument()
    expect(listCalls()).toEqual([
      [
        'list_outgoing_links',
        {
          pageId: 'PAGE_HOME',
          kind: null,
          cursor: null,
          limit: expect.any(Number),
          scope: { kind: 'active', space_id: 'SPACE_TEST' },
        },
      ],
    ])
  })

  it('a count past the first page says it is a bound', async () => {
    answer(() => page([row({})], true))
    renderSection()
    expect(await findHeader()).toHaveTextContent(`${t('outgoingLinks.header')} 1+`)
  })

  it('renders nothing while the page links nowhere, nor before the first read lands', async () => {
    let resolve: (value: PageResponse<OutgoingLinkRow>) => void = () => {}
    answer(
      () =>
        new Promise<PageResponse<OutgoingLinkRow>>((r) => {
          resolve = r
        }),
    )
    const { container } = renderSection()
    await waitFor(() => expect(listCalls()).toHaveLength(1))
    expect(container).toBeEmptyDOMElement()

    await act(async () => {
      resolve(page([]))
    })
    expect(container).toBeEmptyDOMElement()
  })

  it('a page with two links lists both under their pages and jumps to the linking block', async () => {
    const user = userEvent.setup()
    const { onNavigateToPage } = renderSection()
    await expand(user)

    expect(
      within(
        screen.getByRole('list', { name: t('outgoingLinks.listLabel', { title: 'Plan' }) }),
      ).getByText('see the plan'),
    ).toBeInTheDocument()
    expect(
      within(
        screen.getByRole('list', { name: t('outgoingLinks.listLabel', { title: 'Notes' }) }),
      ).getByText('quote from notes'),
    ).toBeInTheDocument()
    // Expanding draws the rows already read: no second read.
    expect(listCalls()).toHaveLength(1)

    await user.click(screen.getByText('quote from notes'))
    expect(onNavigateToPage).toHaveBeenCalledExactlyOnceWith('PAGE_HOME', 'Home', 'SRC_2')
  })

  it('a link added while mounted refetches the section and its count in place', async () => {
    answer(() => page([row({})]))
    renderSection()
    expect(await findHeader()).toHaveTextContent(`${t('outgoingLinks.header')} 1`)

    answer(() => TWO_LINKS)
    act(() => {
      recordGraphStructureChange()
    })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Outgoing links/ })).toHaveTextContent(
        `${t('outgoingLinks.header')} 2`,
      ),
    )
  })

  it('Load more pressed while a changed link is read again shows the change and the next page', async () => {
    let content = 'see the plan'
    let reading = Promise.resolve()
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        list_outgoing_links: async ({ cursor }) => {
          const link = cursor
            ? row({ source_id: 'SRC_2', source_content: 'quote from notes' })
            : row({ source_content: content })
          await reading
          return page([link], cursor === null)
        },
        batch_resolve: () => [],
      }),
    )
    const user = userEvent.setup()
    renderSection()
    await expand(user)
    await screen.findByText('see the plan')

    content = 'see the new plan'
    const read = deferred<void>()
    reading = read.promise
    act(() => recordGraphStructureChange())
    await waitFor(() => expect(listCalls()).toHaveLength(2))
    await user.click(screen.getByRole('button', { name: t('references.loadMore') }))
    await act(async () => read.resolve())

    expect(await screen.findByText('quote from notes')).toBeInTheDocument()
    expect(screen.getByText('see the new plan')).toBeInTheDocument()
  })

  // The section stays mounted from page to page, and a change made on another
  // page invalidates only that page's prefix: returning must read again, not
  // serve the entry cached before the change.
  it('returning to a page read before reads its links again', async () => {
    let homeLinks = page([row({})])
    const elsewhere = page([
      row({ source_id: 'SRC_7' }),
      row({ source_id: 'SRC_8' }),
      row({ source_id: 'SRC_9' }),
    ])
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        list_outgoing_links: (args) => (args['pageId'] === 'PAGE_HOME' ? homeLinks : elsewhere),
        batch_resolve: () => [],
      }),
    )
    const currentHeader = () => screen.getByRole('button', { name: /^Outgoing links/ })
    const { rerender } = renderSection()
    expect(await findHeader()).toHaveTextContent(`${t('outgoingLinks.header')} 1`)

    rerender(<OutgoingLinks pageId="PAGE_OTHER" pageTitle="Other" />)
    await waitFor(() => expect(currentHeader()).toHaveTextContent(`${t('outgoingLinks.header')} 3`))

    homeLinks = TWO_LINKS
    rerender(<OutgoingLinks pageId="PAGE_HOME" pageTitle="Home" />)

    await waitFor(() => expect(currentHeader()).toHaveTextContent(`${t('outgoingLinks.header')} 2`))
  })

  // A link renamed or added while no page showed the section must show when it
  // mounts again.
  it('a section mounted again reads its links again', async () => {
    answer(() => page([row({})]))
    const { unmount } = renderSection()
    expect(await findHeader()).toHaveTextContent(`${t('outgoingLinks.header')} 1`)
    unmount()

    answer(() => TWO_LINKS)
    renderSection()

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Outgoing links/ })).toHaveTextContent(
        `${t('outgoingLinks.header')} 2`,
      ),
    )
  })

  it('the last link dropped while mounted hides the section', async () => {
    const { container } = renderSection()
    await findHeader()

    answer(() => page([]))
    act(() => {
      recordGraphStructureChange()
    })
    await waitFor(() => expect(container).toBeEmptyDOMElement())
  })

  it('lists an unresolved target in a group of its own, titled without a link', async () => {
    answer(() =>
      page([
        row({ source_id: 'SRC_1' }),
        row({
          source_id: 'SRC_3',
          source_content: 'points at a trashed page',
          target_id: 'GONE',
          target_page_id: null,
          target_page_title: null,
        }),
      ]),
    )
    const user = userEvent.setup()
    renderSection()
    await expand(user)
    const unresolved = screen.getByRole('list', {
      name: t('outgoingLinks.listLabel', { title: t('outgoingLinks.unresolved') }),
    })
    expect(within(unresolved).getByText('points at a trashed page')).toBeInTheDocument()
    expect(within(unresolved).queryByText('see the plan')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Plan' })).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: t('outgoingLinks.unresolved') }),
    ).not.toBeInTheDocument()
  })

  it('narrows six links to block references with the kind toggle, and keeps the section on an empty kind', async () => {
    const user = userEvent.setup()
    answer(() => page(Array.from({ length: 6 }, (_, i) => row({ source_id: `SRC_${i}` }))))
    renderSection()
    await expand(user)
    answer(() => page([]))
    await user.click(screen.getByRole('radio', { name: t('references.kindBlockRefs') }))
    await waitFor(() => expect(listCalls().at(-1)?.[1]).toMatchObject({ kind: 'block_ref' }))
    expect(await screen.findByText(t('outgoingLinks.empty'))).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: t('references.kindBlockRefs') })).toBeChecked()
  })

  it('has no kind toggle for five links', async () => {
    const user = userEvent.setup()
    answer(() => page(Array.from({ length: 5 }, (_, i) => row({ source_id: `SRC_${i}` }))))
    renderSection()
    await expand(user)
    expect(await screen.findAllByText('see the plan')).toHaveLength(5)
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
  })

  it('shows the section, uncounted, and the error in it when the read fails', async () => {
    answer(() => Promise.reject(new Error('backend gone')))
    const user = userEvent.setup()
    renderSection()
    // A bare label (no count) is named for its action.
    const header = await screen.findByRole('button', {
      name: t('common.expand', { section: t('outgoingLinks.header') }),
    })
    expect(header).toHaveTextContent(new RegExp(`^${t('outgoingLinks.header')}$`))
    await user.click(header)
    expect(await screen.findByText(t('outgoingLinks.loadFailed'))).toBeInTheDocument()
  })

  it('has no a11y violations, collapsed or open', async () => {
    const user = userEvent.setup()
    const { container } = renderSection()
    await findHeader()
    expect(await axe(container)).toHaveNoViolations()
    await expand(user)
    await screen.findByText('see the plan')
    expect(await axe(container)).toHaveNoViolations()
  })
})
