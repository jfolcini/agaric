/**
 * Tests for BacklinkGroupRenderer component.
 *
 * Validates:
 *  - Renders group header with title and block count
 *  - Expand/collapse toggling hides/shows blocks
 *  - Renders child block items: content, plus a type badge only for non-content blocks
 *  - Handles multiple groups
 *  - Handles null page_title (shows "Untitled")
 *  - Clicking block item invokes handleBlockClick
 *  - Keyboard navigation invokes handleBlockKeyDown
 *  - a11y compliance with axe
 */

import { invoke } from '@tauri-apps/api/core'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Component, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'

// The reference panels now window each expanded group's rows
// through `@tanstack/react-virtual`. jsdom gives the group's scroll container
// zero height, so the real virtualizer collapses the window to zero rows and
// every row assertion below would find nothing. The shared mock lays out all
// rows, keeping these tests about behaviour rather than about jsdom layout.
// The windowing itself is pinned by
// `src/components/common/__tests__/CollapsibleGroupList.virtualization.test.tsx`.
vi.mock('@tanstack/react-virtual', () => mockReactVirtual())

import { makeBlock } from '@/__tests__/fixtures'
import { answerInvokeFromMock } from '@/__tests__/helpers/invoke'
import { BacklinkGroupRenderer } from '@/components/backlinks/BacklinkGroupRenderer'
import { renderRichContent } from '@/components/RichContentRenderer'
import { SidePaneProvider, useSidePane } from '@/hooks/useSidePane'
import type { BacklinkGroup, BlockRow } from '@/lib/bindings'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { useTabsStore } from '@/stores/tabs'

vi.mock('@/components/pages/PageLink', () => ({
  PageLink: ({
    pageId,
    title,
    className,
  }: {
    pageId: string
    title: string
    className?: string
  }) => (
    <button
      type="button"
      data-testid={`page-link-${pageId}`}
      className={className}
      onClick={(e) => e.stopPropagation()}
    >
      {title}
    </button>
  ),
}))

vi.mock('@/components/RichContentRenderer', () => ({
  renderRichContent: vi.fn((content: string, _options?: unknown) => content),
}))

/** Expect the header of the group linking to `pageId` to read `title`, then `count`. */
function expectHeader(pageId: string, title: string, count: number) {
  const link = screen.getByTestId(`page-link-${pageId}`)
  expect(link).toHaveTextContent(title)
  expect(within(link.parentElement as HTMLElement).getByText(String(count))).toBeInTheDocument()
}

function makeGroup(pageId: string, pageTitle: string | null, blocks: BlockRow[]): BacklinkGroup {
  return { page_id: pageId, page_title: pageTitle, blocks }
}

const defaultResolvers = {
  resolveBlockTitle: (id: string) => `Title:${id}`,
  resolveBlockStatus: () => 'active' as const,
  resolveTagName: (id: string) => `Tag:${id}`,
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('BacklinkGroupRenderer', () => {
  it('ticks a task by its checkbox, without opening the row, and draws none for a block that is none', async () => {
    await answerInvokeFromMock(vi.mocked(invoke))
    const read = () => dispatch('get_block', { blockId: SEED_IDS.BLOCK_GS_1 }) as BlockRow
    dispatch('set_todo_state', { blockId: read().id, state: 'TODO', skipOccurrence: false })
    const handleBlockClick = vi.fn()
    const { container } = render(
      <BacklinkGroupRenderer
        groups={[makeGroup('P1', 'My Page', [read(), makeBlock({ id: 'B2', content: 'a note' })])]}
        expandedGroups={{ P1: true }}
        onToggleGroup={vi.fn()}
        handleBlockClick={handleBlockClick}
        handleBlockKeyDown={vi.fn()}
        {...defaultResolvers}
      />,
    )
    const checkbox = screen.getByTestId('task-marker')
    expect(checkbox).toHaveAccessibleName(new RegExp(`${read().content?.slice(0, 7)}`))
    await userEvent.setup().click(checkbox)
    await waitFor(() => expect(read().todo_state).toBe('DONE'))
    expect(handleBlockClick).not.toHaveBeenCalled()
    expect((await axe(container)).violations).toEqual([])
  })

  it('opens in a tab behind with Ctrl held, and in the side pane with Shift', async () => {
    const handleBlockClick = vi.fn()
    const row = makeBlock({ id: 'B1', content: 'a note', page_id: 'P1' })
    function Pane() {
      return <output>pane: {useSidePane()?.pageId}</output>
    }
    render(
      <SidePaneProvider>
        <Pane />
        <BacklinkGroupRenderer
          groups={[makeGroup('P1', 'My Page', [row])]}
          expandedGroups={{ P1: true }}
          onToggleGroup={vi.fn()}
          handleBlockClick={handleBlockClick}
          handleBlockKeyDown={vi.fn()}
          blockChildren={{
            expanded: new Set(['B1']),
            onToggle: vi.fn(),
            render: () => <p>a child</p>,
          }}
          {...defaultResolvers}
        />
      </SidePaneProvider>,
    )
    // A child's text is no part of the row: Shift+click there stretches the selection.
    fireEvent.click(screen.getByText('a child'), { shiftKey: true })
    expect(screen.queryByText('pane: P1')).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('a note'), { ctrlKey: true })
    expect(useTabsStore.getState().tabs.at(-1)?.pageStack).toMatchObject([{ pageId: 'P1' }])
    fireEvent.click(screen.getByText('a note'), { shiftKey: true })
    expect(screen.getByText('pane: P1')).toBeInTheDocument()
    expect(handleBlockClick).not.toHaveBeenCalled()
  })

  it('shows a row that is a whole embed by its target, without the braces', () => {
    const target = '01HAAAAAAAAAAAAAAAAAAAAAAA'
    render(
      <BacklinkGroupRenderer
        groups={[
          makeGroup('P1', 'My Page', [
            makeBlock({ id: 'B1', content: `{{embed [[${target}]]}}` }),
            makeBlock({ id: 'B2', content: `{{embed ((${target}))}}` }),
            makeBlock({ id: 'B3', content: `see {{embed [[${target}]]}}` }),
          ]),
        ]}
        expandedGroups={{ P1: true }}
        onToggleGroup={vi.fn()}
        handleBlockClick={vi.fn()}
        handleBlockKeyDown={vi.fn()}
        {...defaultResolvers}
      />,
    )
    const rows = [...document.querySelectorAll('.linked-reference-item-text')]
    expect(rows.map((row) => row.textContent)).toEqual([
      `[[${target}]]`,
      `((${target}))`,
      `see {{embed [[${target}]]}}`,
    ])
    expect(rows.map((row) => row.querySelectorAll('svg').length)).toEqual([1, 1, 0])
  })

  it('steps a task’s priority and opens its date there, without opening the row', async () => {
    await answerInvokeFromMock(vi.mocked(invoke))
    const blockId = SEED_IDS.BLOCK_GS_1
    const read = () => dispatch('get_block', { blockId }) as BlockRow
    dispatch('set_todo_state', { blockId, state: 'TODO', skipOccurrence: false })
    dispatch('set_priority', { blockId, level: '1' })
    dispatch('set_due_date', { blockId, date: '2099-08-09' })
    const handleBlockClick = vi.fn()
    const handleBlockKeyDown = vi.fn()
    const { container } = render(
      <BacklinkGroupRenderer
        groups={[makeGroup('P1', 'My Page', [read()])]}
        expandedGroups={{ P1: true }}
        onToggleGroup={vi.fn()}
        handleBlockClick={handleBlockClick}
        handleBlockKeyDown={handleBlockKeyDown}
        {...defaultResolvers}
      />,
    )
    expect((await axe(container)).violations).toEqual([])
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /P1/ }))
    await waitFor(() => expect(read().priority).toBe('2'))
    screen.getByRole('button', { name: /Aug/ }).focus()
    await user.keyboard('{Enter}')
    const editor = await screen.findByTestId('due-date-popover')
    // A click in the row's React tree but outside the row, as on a sheet's scrim.
    fireEvent.click(editor.parentElement as HTMLElement)
    expect(handleBlockClick).not.toHaveBeenCalled()
    expect(handleBlockKeyDown).not.toHaveBeenCalled()
  })

  it('renders group header with title and block count', () => {
    const groups = [makeGroup('P1', 'My Page', [makeBlock({ id: 'B1', content: 'block content' })])]

    render(
      <BacklinkGroupRenderer
        groups={groups}
        expandedGroups={{ P1: true }}
        onToggleGroup={vi.fn()}
        handleBlockClick={vi.fn()}
        handleBlockKeyDown={vi.fn()}
        {...defaultResolvers}
      />,
    )

    expectHeader('P1', 'My Page', 1)
  })

  it('renders collapsed group without showing blocks', () => {
    const groups = [makeGroup('P1', 'Page One', [makeBlock({ id: 'B1', content: 'hidden block' })])]

    render(
      <BacklinkGroupRenderer
        groups={groups}
        expandedGroups={{ P1: false }}
        onToggleGroup={vi.fn()}
        handleBlockClick={vi.fn()}
        handleBlockKeyDown={vi.fn()}
        {...defaultResolvers}
      />,
    )

    expectHeader('P1', 'Page One', 1)
    expect(screen.queryByText('hidden block')).not.toBeInTheDocument()
  })

  // The panel must drive its rows through the shared windowed
  // list, not the eager `<ul>`. The virtualization contract is visible on each
  // row: an absolute offset from the virtualizer plus the `data-index` that
  // `measureElement` reads back. Without the wiring these are absent and every
  // row of every expanded group is committed (up to 20 groups x
  // MAX_BLOCKS_PER_GROUP = 200 for a hub page).
  it('#3316 item 3: rows carry the virtualization contract (offset + data-index)', () => {
    const groups = [
      makeGroup('P1', 'Page One', [
        makeBlock({ id: 'B1', content: 'row one' }),
        makeBlock({ id: 'B2', content: 'row two' }),
      ]),
    ]

    const { container } = render(
      <BacklinkGroupRenderer
        groups={groups}
        expandedGroups={{ P1: true }}
        onToggleGroup={vi.fn()}
        handleBlockClick={vi.fn()}
        handleBlockKeyDown={vi.fn()}
        {...defaultResolvers}
      />,
    )

    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-backlink-item]'))
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => r.dataset['index'])).toEqual(['0', '1'])
    for (const row of rows) {
      expect(row.style.position).toBe('absolute')
      expect(row.style.transform).toMatch(/^translateY\(\d+px\)$/)
    }
  })

  it('renders expanded group with blocks visible', () => {
    const groups = [
      makeGroup('P1', 'Page One', [makeBlock({ id: 'B1', content: 'visible block' })]),
    ]

    render(
      <BacklinkGroupRenderer
        groups={groups}
        expandedGroups={{ P1: true }}
        onToggleGroup={vi.fn()}
        handleBlockClick={vi.fn()}
        handleBlockKeyDown={vi.fn()}
        {...defaultResolvers}
      />,
    )

    expect(screen.getByText('visible block')).toBeInTheDocument()
  })

  it('calls onToggleGroup when the header chevron is clicked', async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    const groups = [makeGroup('P1', 'Page One', [makeBlock({ id: 'B1', content: 'block' })])]

    render(
      <BacklinkGroupRenderer
        groups={groups}
        expandedGroups={{ P1: true }}
        onToggleGroup={onToggle}
        handleBlockClick={vi.fn()}
        handleBlockKeyDown={vi.fn()}
        {...defaultResolvers}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Collapse group' }))
    expect(onToggle).toHaveBeenCalledWith('P1')
  })

  it('renders a content block as its text alone: no type badge, no ULID fragment', () => {
    const groups = [
      makeGroup('P1', 'Page', [
        makeBlock({ id: '01HAAAAA00000000000001', content: 'My block text' }),
      ]),
    ]

    const { container } = render(
      <BacklinkGroupRenderer
        groups={groups}
        expandedGroups={{ P1: true }}
        onToggleGroup={vi.fn()}
        handleBlockClick={vi.fn()}
        handleBlockKeyDown={vi.fn()}
        {...defaultResolvers}
      />,
    )

    expect(screen.getByText('My block text')).toBeInTheDocument()
    expect(container.querySelector('.linked-reference-item-type')).toBeNull()
    expect(screen.queryByText('content')).not.toBeInTheDocument()
    expect(container.querySelector('.linked-reference-item-id')).toBeNull()
    expect(screen.queryByText(/01HAAAAA/)).not.toBeInTheDocument()
  })

  it('renders the block type badge for a non-content block', () => {
    const groups = [
      makeGroup('P1', 'Page', [
        makeBlock({ id: 'B1', content: 'A tag row', block_type: 'tag' }),
        makeBlock({ id: 'B2', content: 'Plain row' }),
      ]),
    ]

    const { container } = render(
      <BacklinkGroupRenderer
        groups={groups}
        expandedGroups={{ P1: true }}
        onToggleGroup={vi.fn()}
        handleBlockClick={vi.fn()}
        handleBlockKeyDown={vi.fn()}
        {...defaultResolvers}
      />,
    )

    const badges = container.querySelectorAll('.linked-reference-item-type')
    expect(badges).toHaveLength(1)
    expect(badges[0]).toHaveTextContent('tag')
    expect(screen.getByText('A tag row').closest('li')).toContainElement(badges[0] as HTMLElement)
  })

  it('handles null page_title with "Untitled"', () => {
    const groups = [makeGroup('P1', null, [makeBlock({ id: 'B1', content: 'block' })])]

    render(
      <BacklinkGroupRenderer
        groups={groups}
        expandedGroups={{ P1: true }}
        onToggleGroup={vi.fn()}
        handleBlockClick={vi.fn()}
        handleBlockKeyDown={vi.fn()}
        {...defaultResolvers}
      />,
    )

    expectHeader('P1', 'Untitled', 1)
  })

  it('renders multiple groups', () => {
    const groups = [
      makeGroup('P1', 'Page One', [makeBlock({ id: 'B1', content: 'block 1' })]),
      makeGroup('P2', 'Page Two', [
        makeBlock({ id: 'B2', content: 'block 2' }),
        makeBlock({ id: 'B3', content: 'block 3' }),
      ]),
    ]

    render(
      <BacklinkGroupRenderer
        groups={groups}
        expandedGroups={{ P1: true, P2: true }}
        onToggleGroup={vi.fn()}
        handleBlockClick={vi.fn()}
        handleBlockKeyDown={vi.fn()}
        {...defaultResolvers}
      />,
    )

    expectHeader('P1', 'Page One', 1)
    expectHeader('P2', 'Page Two', 2)
    expect(screen.getByText('block 1')).toBeInTheDocument()
    expect(screen.getByText('block 2')).toBeInTheDocument()
    expect(screen.getByText('block 3')).toBeInTheDocument()
  })

  it('calls handleBlockClick when a block item is clicked', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    const block = makeBlock({ id: 'B1', content: 'clickable block' })
    const groups = [makeGroup('P1', 'Page', [block])]

    render(
      <BacklinkGroupRenderer
        groups={groups}
        expandedGroups={{ P1: true }}
        onToggleGroup={vi.fn()}
        handleBlockClick={onClick}
        handleBlockKeyDown={vi.fn()}
        {...defaultResolvers}
      />,
    )

    await user.click(screen.getByText('clickable block'))
    expect(onClick).toHaveBeenCalledWith(block)
  })

  it('calls handleBlockKeyDown on keyboard events', async () => {
    const user = userEvent.setup()
    const onKeyDown = vi.fn()
    const block = makeBlock({ id: 'B1', content: 'keyboard block' })
    const groups = [makeGroup('P1', 'Page', [block])]

    render(
      <BacklinkGroupRenderer
        groups={groups}
        expandedGroups={{ P1: true }}
        onToggleGroup={vi.fn()}
        handleBlockClick={vi.fn()}
        handleBlockKeyDown={onKeyDown}
        {...defaultResolvers}
      />,
    )

    const blockEl = screen.getByText('keyboard block')
    const li = blockEl.closest('li') as HTMLElement
    li.focus()
    await user.keyboard('{Enter}')

    expect(onKeyDown).toHaveBeenCalled()
    expect(onKeyDown.mock.calls[0]?.[1]).toEqual(block)
  })

  it('shows "Empty" for blocks with null content', () => {
    const groups = [makeGroup('P1', 'Page', [makeBlock({ id: 'B1', content: null })])]

    render(
      <BacklinkGroupRenderer
        groups={groups}
        expandedGroups={{ P1: true }}
        onToggleGroup={vi.fn()}
        handleBlockClick={vi.fn()}
        handleBlockKeyDown={vi.fn()}
        {...defaultResolvers}
      />,
    )

    expect(screen.getByText('(empty)')).toBeInTheDocument()
  })

  it('has accessible aria-label on block lists', () => {
    const groups = [makeGroup('P1', 'Page One', [makeBlock({ id: 'B1', content: 'block' })])]

    render(
      <BacklinkGroupRenderer
        groups={groups}
        expandedGroups={{ P1: true }}
        onToggleGroup={vi.fn()}
        handleBlockClick={vi.fn()}
        handleBlockKeyDown={vi.fn()}
        {...defaultResolvers}
      />,
    )

    expect(screen.getByLabelText('Links from Page One')).toBeInTheDocument()
  })

  it('has no a11y violations', async () => {
    const groups = [
      makeGroup('P1', 'Page One', [makeBlock({ id: 'B1', content: 'accessible block' })]),
    ]

    const { container } = render(
      <BacklinkGroupRenderer
        groups={groups}
        expandedGroups={{ P1: true }}
        onToggleGroup={vi.fn()}
        handleBlockClick={vi.fn()}
        handleBlockKeyDown={vi.fn()}
        {...defaultResolvers}
      />,
    )

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations with collapsed group', async () => {
    const groups = [makeGroup('P1', 'Page One', [makeBlock({ id: 'B1', content: 'hidden block' })])]

    const { container } = render(
      <BacklinkGroupRenderer
        groups={groups}
        expandedGroups={{ P1: false }}
        onToggleGroup={vi.fn()}
        handleBlockClick={vi.fn()}
        handleBlockKeyDown={vi.fn()}
        {...defaultResolvers}
      />,
    )

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  /*
   * BacklinkGroupRenderer is purely presentational — it contains no invoke
   * calls and no async work. Error-path tests below cover synchronous render
   * failures (renderRichContent throwing) and data edge cases that upstream
   * invoke failures would produce (empty groups, zero blocks, all-null content).
   */

  describe('error paths', () => {
    it('renders nothing when groups array is empty', () => {
      const { container } = render(
        <BacklinkGroupRenderer
          groups={[]}
          expandedGroups={{}}
          onToggleGroup={vi.fn()}
          handleBlockClick={vi.fn()}
          handleBlockKeyDown={vi.fn()}
          {...defaultResolvers}
        />,
      )

      expect(container.querySelector('.linked-references-group')).toBeNull()
    })

    it('renders group header but no block items when group has zero blocks', () => {
      const groups = [makeGroup('P1', 'Empty Page', [])]

      render(
        <BacklinkGroupRenderer
          groups={groups}
          expandedGroups={{ P1: true }}
          onToggleGroup={vi.fn()}
          handleBlockClick={vi.fn()}
          handleBlockKeyDown={vi.fn()}
          {...defaultResolvers}
        />,
      )

      expectHeader('P1', 'Empty Page', 0)
      expect(screen.queryByRole('listitem')).not.toBeInTheDocument()
    })

    it('propagates render error when renderRichContent throws', () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const caughtError = { current: null as Error | null }
      const mockFn = vi.mocked(renderRichContent)

      class TestErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
        override state = { hasError: false }
        static getDerivedStateFromError() {
          return { hasError: true }
        }
        override componentDidCatch(error: Error) {
          caughtError.current = error
        }
        override render() {
          return this.state.hasError ? (
            <div data-testid="error-fallback">error</div>
          ) : (
            this.props.children
          )
        }
      }

      // Persistent mock — React retries render after errors, so
      // mockImplementationOnce is consumed on the first attempt and the
      // retry succeeds with the default. Use mockImplementation instead.
      mockFn.mockImplementation(() => {
        throw new Error('parse failure')
      })

      const groups = [makeGroup('P1', 'Page', [makeBlock({ id: 'B1', content: 'bad content' })])]

      render(
        <TestErrorBoundary>
          <BacklinkGroupRenderer
            groups={groups}
            expandedGroups={{ P1: true }}
            onToggleGroup={vi.fn()}
            handleBlockClick={vi.fn()}
            handleBlockKeyDown={vi.fn()}
            {...defaultResolvers}
          />
        </TestErrorBoundary>,
      )

      expect(screen.getByTestId('error-fallback')).toBeInTheDocument()
      expect(caughtError.current).toBeInstanceOf(Error)
      expect(caughtError.current?.message).toBe('parse failure')

      // Restore default mock for subsequent tests
      mockFn.mockImplementation((content: string) => content)
      consoleSpy.mockRestore()
    })

    it('renders "(empty)" for every null-content block in a group', () => {
      const groups = [
        makeGroup('P1', 'Page', [
          makeBlock({ id: 'B1', content: null }),
          makeBlock({ id: 'B2', content: null }),
          makeBlock({ id: 'B3', content: 'valid' }),
        ]),
      ]

      render(
        <BacklinkGroupRenderer
          groups={groups}
          expandedGroups={{ P1: true }}
          onToggleGroup={vi.fn()}
          handleBlockClick={vi.fn()}
          handleBlockKeyDown={vi.fn()}
          {...defaultResolvers}
        />,
      )

      const empties = screen.getAllByText('(empty)')
      expect(empties).toHaveLength(2)
      expect(screen.getByText('valid')).toBeInTheDocument()
    })
  })

  // Each backlink row is a memoized <BacklinkRow> that parses its
  // content inside a useMemo keyed on content + resolve version. A parent
  // re-render (e.g. LinkedReferences flipping roving focus) that passes fresh
  // callback closures must NOT re-run renderRichContent for unchanged rows.
  describe('memoization (#2193)', () => {
    it('does not re-parse backlink content when parent re-renders with fresh callbacks', () => {
      const mockFn = vi.mocked(renderRichContent)
      const groups = [
        makeGroup('P1', 'Page', [
          makeBlock({ id: 'B1', content: 'alpha content' }),
          makeBlock({ id: 'B2', content: 'beta content' }),
        ]),
      ]

      const { rerender } = render(
        <BacklinkGroupRenderer
          groups={groups}
          expandedGroups={{ P1: true }}
          onToggleGroup={vi.fn()}
          handleBlockClick={vi.fn()}
          handleBlockKeyDown={vi.fn()}
          {...defaultResolvers}
        />,
      )

      expect(screen.getByText('alpha content')).toBeInTheDocument()
      expect(screen.getByText('beta content')).toBeInTheDocument()
      const callsAfterFirstRender = mockFn.mock.calls.length
      expect(callsAfterFirstRender).toBe(2)

      // Simulate a focus-navigation re-render: same content, brand-new
      // callback identities (mirrors a parent closure churn per keystroke).
      rerender(
        <BacklinkGroupRenderer
          groups={groups}
          expandedGroups={{ P1: true }}
          onToggleGroup={vi.fn()}
          handleBlockClick={vi.fn()}
          handleBlockKeyDown={vi.fn()}
          {...defaultResolvers}
        />,
      )

      // Output unchanged AND no additional renderRichContent (parse) calls.
      expect(screen.getByText('alpha content')).toBeInTheDocument()
      expect(screen.getByText('beta content')).toBeInTheDocument()
      expect(mockFn.mock.calls.length).toBe(callsAfterFirstRender)
    })

    it('re-parses only the row whose content changed', () => {
      const mockFn = vi.mocked(renderRichContent)
      const groups = [
        makeGroup('P1', 'Page', [
          makeBlock({ id: 'B1', content: 'stable content' }),
          makeBlock({ id: 'B2', content: 'old content' }),
        ]),
      ]

      const { rerender } = render(
        <BacklinkGroupRenderer
          groups={groups}
          expandedGroups={{ P1: true }}
          onToggleGroup={vi.fn()}
          handleBlockClick={vi.fn()}
          handleBlockKeyDown={vi.fn()}
          {...defaultResolvers}
        />,
      )

      const callsAfterFirstRender = mockFn.mock.calls.length
      expect(callsAfterFirstRender).toBe(2)

      const nextGroups = [
        makeGroup('P1', 'Page', [
          makeBlock({ id: 'B1', content: 'stable content' }),
          makeBlock({ id: 'B2', content: 'new content' }),
        ]),
      ]
      rerender(
        <BacklinkGroupRenderer
          groups={nextGroups}
          expandedGroups={{ P1: true }}
          onToggleGroup={vi.fn()}
          handleBlockClick={vi.fn()}
          handleBlockKeyDown={vi.fn()}
          {...defaultResolvers}
        />,
      )

      expect(screen.getByText('new content')).toBeInTheDocument()
      // Only the changed row re-parses (one additional call).
      expect(mockFn.mock.calls.length).toBe(callsAfterFirstRender + 1)
    })
  })
})

describe('BacklinkGroupRenderer expanded block children (#5679)', () => {
  function renderWithChildren(handleBlockClick = vi.fn()) {
    render(
      <BacklinkGroupRenderer
        groups={[makeGroup('P1', 'Page', [makeBlock({ id: 'B1', content: 'row text' })])]}
        expandedGroups={{ P1: true }}
        onToggleGroup={vi.fn()}
        handleBlockClick={handleBlockClick}
        handleBlockKeyDown={vi.fn()}
        blockChildren={{
          expanded: new Set(['B1']),
          onToggle: vi.fn(),
          render: () => <p>child text</p>,
        }}
        {...defaultResolvers}
      />,
    )
    return handleBlockClick
  }

  it('does not open the block when a child is clicked, but does for the row text', async () => {
    const user = userEvent.setup()
    const handleBlockClick = renderWithChildren()

    await user.click(screen.getByText('child text'))
    expect(handleBlockClick).not.toHaveBeenCalled()

    await user.click(screen.getByText('row text'))
    expect(handleBlockClick).toHaveBeenCalledTimes(1)
  })

  it('does not open the block when a click lands on the row after selecting child text', () => {
    const handleBlockClick = renderWithChildren()

    const range = document.createRange()
    range.selectNodeContents(screen.getByText('child text'))
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
    // A drag that ends outside the children container clicks the row itself.
    fireEvent.click(screen.getByRole('listitem'))
    window.getSelection()?.removeAllRanges()

    expect(handleBlockClick).not.toHaveBeenCalled()
  })
})
