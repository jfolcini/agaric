// @vitest-environment jsdom
// The "active filters" a11y test throws STACK_TRACE_ERROR (not a clean
// assertion failure) under happy-dom — render or axe walk crashes deep in the
// runner. Other tests in this file would work under happy-dom but pinning the
// whole file is the conservative call until that crash is investigated.

/**
 * Tests for BacklinkFilterBuilder: its menu's rows, the pills a new filter adds
 * to, turns round or repeats, their removal, and the sort beside them. What
 * each form hands over is `backlink-filter/__tests__/BacklinkFilterForm.test.tsx`.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import type { BacklinkFilterBuilderProps } from '@/components/BacklinkFilterBuilder'
import { BacklinkFilterBuilder } from '@/components/BacklinkFilterBuilder'
import type { BacklinkFilter } from '@/lib/bindings'
import { useSpaceStore } from '@/stores/space'

// Radix Select is mocked globally via the shared mock in src/test-setup.ts
// (see src/__tests__/mocks/ui-select.tsx).

// The tag picker calls `commands.listAllTagsInSpace` and unwraps its `Result`.
const { mockListAllTags } = vi.hoisted(() => ({
  mockListAllTags: vi.fn().mockResolvedValue({ status: 'ok', data: [] }),
}))

vi.mock('@/lib/bindings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/bindings')>('@/lib/bindings')
  return {
    ...actual,
    commands: { ...actual.commands, listAllTagsInSpace: mockListAllTags },
  }
})

const defaultProps: BacklinkFilterBuilderProps = {
  filters: [],
  sort: null,
  onFiltersChange: vi.fn(),
  onSortChange: vi.fn(),
  totalCount: 10,
  filteredCount: 10,
  // The sort's property group is FilterSortControls' own test; none of these needs it.
  loadSortProperties: false,
}

type RenderOptions = Partial<BacklinkFilterBuilderProps> & {
  /** The space's tags, which the tag picker lists. */
  tags?: Array<{ id: string; name: string }>
}

function renderBuilder({ tags, ...overrides }: RenderOptions = {}) {
  if (tags) {
    mockListAllTags.mockResolvedValue({
      status: 'ok',
      data: tags.map((tag) => ({ tag_id: tag.id, name: tag.name, usage_count: 0, updated_at: '' })),
    })
  }
  const props = { ...defaultProps, ...overrides }
  return render(<BacklinkFilterBuilder {...props} />)
}

/** Opens *Add filter* and the form of `row`, whose module loads then. */
async function openForm(user: ReturnType<typeof userEvent.setup>, row: string) {
  await user.click(screen.getByRole('button', { name: 'Add filter' }))
  await user.click(await screen.findByRole('button', { name: new RegExp(`^${row}`) }))
}

/** Adds a filter whose form is a list to pick one value from. */
async function addChoice(user: ReturnType<typeof userEvent.setup>, row: string, choice: string) {
  await openForm(user, row)
  await user.click(await screen.findByRole('button', { name: choice }))
}

beforeEach(() => {
  vi.clearAllMocks()
  mockListAllTags.mockReset()
  mockListAllTags.mockResolvedValue({ status: 'ok', data: [] })
  useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
})

describe('BacklinkFilterBuilder', () => {
  // An icon that labels a button sits inside it, not beside it.
  it('draws its funnel inside the Add filter button, with no standalone icon', () => {
    const { container } = renderBuilder()

    const addButton = screen.getByRole('button', { name: /Add filter/i })
    expect(addButton.querySelectorAll('svg')).toHaveLength(1)
    for (const icon of container.querySelectorAll('svg')) {
      expect(icon.closest('button')).not.toBeNull()
    }
  })

  // The hosting reference panels used to list every tag at page open.

  it('renders "Add filter" button', () => {
    renderBuilder()
    expect(screen.getByRole('button', { name: /Add filter/i })).toBeInTheDocument()
  })

  it('renders group with proper aria-label', () => {
    renderBuilder()
    expect(screen.getByRole('group', { name: /Link filters/i })).toBeInTheDocument()
  })

  it('does not show count when no filters are active', () => {
    renderBuilder()
    expect(screen.queryByText(/Showing/)).not.toBeInTheDocument()
  })

  it('shows count when filters are active', () => {
    renderBuilder({
      filters: [{ type: 'BlockType', block_type: 'content' }],
      filteredCount: 5,
      totalCount: 10,
    })
    expect(screen.getByText('Showing 5 of 10 links')).toBeInTheDocument()
  })

  describe('the focus, once pills are gone', () => {
    function Builder({ queries }: { queries: string[] }) {
      const [filters, setFilters] = useState<BacklinkFilter[]>(
        queries.map((query) => ({ type: 'Contains', query })),
      )
      return (
        <BacklinkFilterBuilder {...defaultProps} filters={filters} onFiltersChange={setFilters} />
      )
    }
    const remove = (query: string) => screen.getByLabelText(`Remove filter contains "${query}"`)
    const addFilter = () => screen.getByRole('button', { name: 'Add filter' })

    it("goes to the next pill's × after a key, then to Add filter", async () => {
      const user = userEvent.setup()
      render(<Builder queries={['one', 'two']} />)
      remove('one').focus()
      await user.keyboard('{Enter}')
      await waitFor(() => expect(remove('two')).toHaveFocus())
      await user.keyboard('{Enter}')
      await waitFor(() => expect(addFilter()).toHaveFocus())
    })

    it('goes to Add filter after Clear all by key', async () => {
      const user = userEvent.setup()
      render(<Builder queries={['one', 'two']} />)
      screen.getByText('Clear all').focus()
      await user.keyboard('{Enter}')
      await waitFor(() => expect(addFilter()).toHaveFocus())
    })

    it('stays in an Add filter menu opened right after Clear all', async () => {
      render(<Builder queries={['one']} />)
      fireEvent.click(screen.getByText('Clear all'))
      fireEvent.click(addFilter())
      const menu = screen.getByRole('dialog', { name: 'Add filter' })
      await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
      expect(menu).toContainElement(document.activeElement as HTMLElement)
    })
  })

  describe('removing filters', () => {
    it('removes a filter pill when X is clicked', async () => {
      const user = userEvent.setup()
      const onFiltersChange = vi.fn()
      const filters: BacklinkFilter[] = [
        { type: 'BlockType', block_type: 'content' },
        { type: 'Contains', query: 'test' },
      ]
      renderBuilder({ filters, onFiltersChange })

      // Should see both pills
      expect(screen.getByText('type = content')).toBeInTheDocument()
      expect(screen.getByText('contains "test"')).toBeInTheDocument()

      // Remove the first filter
      await user.click(screen.getByLabelText('Remove filter type = content'))

      expect(onFiltersChange).toHaveBeenCalledWith([{ type: 'Contains', query: 'test' }])
    })
  })

  describe('clear all', () => {
    it('clears all filters and sort when Clear all is clicked', async () => {
      const user = userEvent.setup()
      const onFiltersChange = vi.fn()
      const onSortChange = vi.fn()
      renderBuilder({
        filters: [{ type: 'BlockType', block_type: 'page' }],
        sort: { type: 'Created', dir: 'Desc' },
        onFiltersChange,
        onSortChange,
      })

      await user.click(screen.getByText('Clear all'))

      expect(onFiltersChange).toHaveBeenCalledWith([])
      expect(onSortChange).toHaveBeenCalledWith(null)
    })

    it('does not show Clear all button when no filters are active', () => {
      renderBuilder()
      expect(screen.queryByText('Clear all')).not.toBeInTheDocument()
    })
  })

  describe('sort control', () => {
    it('changes sort when a sort option is selected', async () => {
      const user = userEvent.setup()
      const onSortChange = vi.fn()
      renderBuilder({ onSortChange })

      await user.selectOptions(screen.getByLabelText('Sort by'), 'priority')

      expect(onSortChange).toHaveBeenCalledWith({
        type: 'PropertyText',
        key: 'priority',
        dir: 'Asc',
      })
    })

    it('toggles sort direction', async () => {
      const user = userEvent.setup()
      const onSortChange = vi.fn()
      renderBuilder({
        sort: { type: 'Created', dir: 'Desc' },
        onSortChange,
      })

      await user.click(screen.getByRole('button', { name: 'Sorted descending, click to reverse' }))

      expect(onSortChange).toHaveBeenCalledWith({ type: 'Created', dir: 'Asc' })
    })
  })

  describe('a11y', () => {
    it('has no a11y violations with no filters', async () => {
      const { container } = renderBuilder()
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })

    it('has no a11y violations with active filters', async () => {
      const { container } = renderBuilder({
        filters: [
          { type: 'BlockType', block_type: 'content' },
          { type: 'Contains', query: 'test' },
        ],
        sort: { type: 'Created', dir: 'Desc' },
      })
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })

    it('renders sr-only legend inside fieldset (#336)', () => {
      const { container } = renderBuilder()
      const legend = container.querySelector('fieldset legend')
      expect(legend).toBeInTheDocument()
      expect(legend).toHaveTextContent('Link filters')
      expect(legend).toHaveClass('sr-only')
    })

    it('wraps filter pills in a semantic list (#332)', () => {
      const { container } = renderBuilder({
        filters: [
          { type: 'BlockType', block_type: 'content' },
          { type: 'Contains', query: 'test' },
        ],
      })
      const list = container.querySelector('ul[aria-label="Applied filters"]')
      expect(list).toBeInTheDocument()
      const items = list?.querySelectorAll('li')
      expect(items).toHaveLength(2)
    })

    it('does not render applied filters list when no filters active (#332)', () => {
      const { container } = renderBuilder()
      expect(container.querySelector('ul[aria-label="Applied filters"]')).not.toBeInTheDocument()
    })
  })

  describe('sort direction always visible (#333)', () => {
    it('renders an enabled sort direction button even when sort is null', () => {
      renderBuilder()
      const btn = screen.getByRole('button', { name: 'Sorted ascending, click to reverse' })
      expect(btn).toBeEnabled()
    })
  })

  describe('structural duplicate detection (#329)', () => {
    it('detects duplicates using full filter structure, not display summary', async () => {
      const user = userEvent.setup()
      const onFiltersChange = vi.fn()
      // Two HasTag filters with same 8-char prefix but different full IDs
      // Old string-based comparison would consider these duplicates
      const TAG_A = '01ABCDEFGHIJKLMNOPQRSTUVWX'
      const TAG_B = '01ABCDEFZZZZZZZZZZZZZZZZZZ'
      const tags = [
        { id: TAG_A, name: 'Alpha' },
        { id: TAG_B, name: 'Beta' },
      ]
      renderBuilder({
        filters: [{ type: 'HasTag', tag_id: TAG_A }],
        tags,
        onFiltersChange,
      })

      await openForm(user, 'Has tag')
      await user.click(await screen.findByRole('option', { name: 'Beta' }))

      // Should NOT be flagged as duplicate since full tag_ids differ
      expect(toast.error).not.toHaveBeenCalledWith('Filter already applied')
      expect(onFiltersChange).toHaveBeenCalledWith([
        { type: 'HasTag', tag_id: TAG_A },
        expect.objectContaining({ type: 'HasTag', tag_id: TAG_B }),
      ])
    })

    // The filters the parent holds carry the `_addId` stamp; a fresh one does not.
    it.each([
      ['State', 'TODO'],
      ['State', 'None'],
      ['Priority', '1'],
      ['Priority', 'None'],
    ])('detects a duplicate %s = %s filter', async (row, choice) => {
      const user = userEvent.setup()
      const onFiltersChange = vi.fn()
      const { rerender } = renderBuilder({ onFiltersChange })
      const addFilter = () => addChoice(user, row, choice)

      await addFilter()
      const stamped = onFiltersChange.mock.calls[0]?.[0] as BacklinkFilter[]
      rerender(
        <BacklinkFilterBuilder
          {...defaultProps}
          filters={stamped}
          onFiltersChange={onFiltersChange}
        />,
      )
      await addFilter()

      expect(toast.error).toHaveBeenCalledWith('Filter already applied')
      expect(onFiltersChange).toHaveBeenCalledTimes(1)
    })

    it('still detects true duplicates', async () => {
      const user = userEvent.setup()
      const onFiltersChange = vi.fn()
      renderBuilder({
        filters: [{ type: 'BlockType', block_type: 'content' }],
        onFiltersChange,
      })

      await addChoice(user, 'Block type', 'Content')

      expect(toast.error).toHaveBeenCalledWith('Filter already applied')
      expect(onFiltersChange).not.toHaveBeenCalled()
    })
  })

  // ====================================================================
  // `_addId` per-add monotonic React key on filter pills.
  //
  // Replaces the previous `key={index}` + oxlint-disable workaround. Each
  // add stamps a fresh `_addId`, so byte-identical filters that bypass
  // the data-level dedup (or any future code that injects duplicates)
  // still get distinct React identities — no "two children with the
  // same key" warning.
  //
  // The reorder-preserves-identity scenario from the original brief
  // does not apply here: `BacklinkFilterBuilder` exposes only add /
  // remove / clear-all, no reorder UI. The collision-free key is still
  // useful: it pre-empts a class of bugs around future filter
  // reorder / animation work.
  // ====================================================================
  describe('per-add React key stamping', () => {
    it('does not emit React duplicate-key warnings on rapid identical add', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const user = userEvent.setup()
        const onFiltersChange = vi.fn()
        const { rerender } = renderBuilder({ onFiltersChange })

        // First add — produces a stamped filter via handleAddFilter.
        await addChoice(user, 'Block type', 'Page')

        expect(onFiltersChange).toHaveBeenCalled()
        const stamped = (onFiltersChange.mock.calls[0]?.[0] as BacklinkFilter[]) ?? []
        // Reflect the parent's state update back into the controlled component.
        rerender(
          <BacklinkFilterBuilder
            {...defaultProps}
            filters={stamped}
            onFiltersChange={onFiltersChange}
          />,
        )

        expect(onFiltersChange).toHaveBeenCalledTimes(1)

        // Second add of the byte-identical filter — dedup must reject it.
        await addChoice(user, 'Block type', 'Page')

        expect(toast.error).toHaveBeenCalledWith('Filter already applied')
        expect(onFiltersChange).toHaveBeenCalledTimes(1)

        const keyWarnings = consoleErrorSpy.mock.calls.filter(
          (call) =>
            typeof call[0] === 'string' &&
            call[0].includes('Encountered two children with the same key'),
        )
        expect(keyWarnings).toEqual([])
      } finally {
        consoleErrorSpy.mockRestore()
      }
    })

    it('renders distinct list items with unique `_addId` keys for two filters', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const user = userEvent.setup()
        const onFiltersChange = vi.fn()
        const { rerender } = renderBuilder({ onFiltersChange })

        // Add filter A.
        await openForm(user, 'Contains')
        await user.type(
          await screen.findByRole('textbox', { name: 'Contains text' }),
          'alpha{Enter}',
        )

        const afterFirst = (onFiltersChange.mock.calls.at(-1)?.[0] as BacklinkFilter[]) ?? []
        rerender(
          <BacklinkFilterBuilder
            {...defaultProps}
            filters={afterFirst}
            onFiltersChange={onFiltersChange}
          />,
        )

        // Add filter B.
        await openForm(user, 'Contains')
        await user.type(
          await screen.findByRole('textbox', { name: 'Contains text' }),
          'beta{Enter}',
        )

        const afterSecond = (onFiltersChange.mock.calls.at(-1)?.[0] as BacklinkFilter[]) ?? []
        rerender(
          <BacklinkFilterBuilder
            {...defaultProps}
            filters={afterSecond}
            onFiltersChange={onFiltersChange}
          />,
        )

        // Both pills are mounted as distinct list items.
        const list = screen.getByRole('list', { name: /Applied filters/i })
        const items = list.querySelectorAll('li')
        expect(items).toHaveLength(2)

        // Each stamped filter has its own monotonic `_addId`; the values
        // must differ so the React keys collide-free.
        const stampedFilters = afterSecond as Array<BacklinkFilter & { _addId?: number }>
        expect(stampedFilters).toHaveLength(2)
        expect(typeof stampedFilters[0]?._addId).toBe('number')
        expect(typeof stampedFilters[1]?._addId).toBe('number')
        expect(stampedFilters[0]?._addId).not.toBe(stampedFilters[1]?._addId)

        const keyWarnings = consoleErrorSpy.mock.calls.filter(
          (call) =>
            typeof call[0] === 'string' &&
            call[0].includes('Encountered two children with the same key'),
        )
        expect(keyWarnings).toEqual([])
      } finally {
        consoleErrorSpy.mockRestore()
      }
    })
  })

  // Source page lives in Add filter like every other dimension: a pill per page,
  // "is" including it and "is not" excluding it.
  describe('source page', () => {
    const SOURCE_PAGES = [
      { pageId: 'P1', pageTitle: 'Alpha Page', blockCount: 5 },
      { pageId: 'P2', pageTitle: 'Beta Page', blockCount: 3 },
    ]
    const TITLES: Record<string, string> = { P1: 'Alpha Page', P2: 'Beta Page' }
    const pageResolver = (id: string) => TITLES[id] ?? id

    async function addSourcePage(
      user: ReturnType<typeof userEvent.setup>,
      op: 'is' | 'is not',
      title: string,
    ) {
      await openForm(user, 'Source page')
      await user.click(await screen.findByRole('radio', { name: op }))
      await user.click(screen.getByRole('button', { name: new RegExp(`^${title}`) }))
    }

    it('is a row only where the panel hands over its source pages', async () => {
      const user = userEvent.setup()
      const rows = async () => {
        await user.click(screen.getByRole('button', { name: 'Add filter' }))
        const menu = await screen.findByRole('dialog', { name: 'Add filter' })
        return within(menu)
          .getAllByRole('button')
          .map((row) => row.querySelector('span')?.textContent)
      }
      const { unmount } = renderBuilder()
      const without = await rows()
      expect(without).not.toContain('Source page')
      unmount()

      renderBuilder({ sourcePages: SOURCE_PAGES })
      expect((await rows()).filter((row) => !without.includes(row))).toEqual(['Source page'])
    })

    it('"is" adds a pill including the page', async () => {
      const user = userEvent.setup()
      const onFiltersChange = vi.fn()
      renderBuilder({ sourcePages: SOURCE_PAGES, onFiltersChange })

      await addSourcePage(user, 'is', 'Beta Page')

      expect(onFiltersChange).toHaveBeenCalledWith([
        expect.objectContaining({ type: 'SourcePage', included: ['P2'], excluded: [] }),
      ])
    })

    it('"is not" adds a pill excluding the page', async () => {
      const user = userEvent.setup()
      const onFiltersChange = vi.fn()
      renderBuilder({ sourcePages: SOURCE_PAGES, onFiltersChange })

      await addSourcePage(user, 'is not', 'Alpha Page')

      expect(onFiltersChange).toHaveBeenCalledWith([
        expect.objectContaining({ type: 'SourcePage', included: [], excluded: ['P1'] }),
      ])
    })

    it("the opposite operator flips the page's pill in place", async () => {
      const user = userEvent.setup()
      const onFiltersChange = vi.fn()
      const contains: BacklinkFilter = { type: 'Contains', query: 'x' }
      renderBuilder({
        sourcePages: SOURCE_PAGES,
        filters: [{ type: 'SourcePage', included: ['P1'], excluded: [] }, contains],
        onFiltersChange,
      })

      await addSourcePage(user, 'is not', 'Alpha Page')

      expect(onFiltersChange).toHaveBeenCalledWith([
        expect.objectContaining({ type: 'SourcePage', included: [], excluded: ['P1'] }),
        contains,
      ])
    })

    it('another page gets a pill of its own', async () => {
      const user = userEvent.setup()
      const onFiltersChange = vi.fn()
      const alpha: BacklinkFilter = { type: 'SourcePage', included: [], excluded: ['P1'] }
      renderBuilder({ sourcePages: SOURCE_PAGES, filters: [alpha], onFiltersChange })

      await addSourcePage(user, 'is not', 'Beta Page')

      expect(onFiltersChange).toHaveBeenCalledWith([
        alpha,
        expect.objectContaining({ type: 'SourcePage', included: [], excluded: ['P2'] }),
      ])
    })

    it('the same page and operator again is already applied', async () => {
      const user = userEvent.setup()
      const onFiltersChange = vi.fn()
      const { rerender } = renderBuilder({ sourcePages: SOURCE_PAGES, onFiltersChange })
      await addSourcePage(user, 'is', 'Alpha Page')
      // The parent holds the stamped filter the first add handed it.
      const stamped = onFiltersChange.mock.calls[0]?.[0] as BacklinkFilter[]
      rerender(
        <BacklinkFilterBuilder
          {...defaultProps}
          sourcePages={SOURCE_PAGES}
          filters={stamped}
          onFiltersChange={onFiltersChange}
        />,
      )

      await addSourcePage(user, 'is', 'Alpha Page')

      expect(toast.error).toHaveBeenCalledWith('Filter already applied')
      expect(onFiltersChange).toHaveBeenCalledTimes(1)
    })

    it('names the page on its pill, which Clear all removes with the rest', async () => {
      const user = userEvent.setup()
      const onFiltersChange = vi.fn()
      const { container } = renderBuilder({
        pageResolver,
        filters: [
          { type: 'SourcePage', included: ['P1'], excluded: [] },
          { type: 'SourcePage', included: [], excluded: ['P2'] },
        ],
        onFiltersChange,
      })

      expect(
        screen.getByRole('group', { name: 'Filter: source page is Alpha Page' }),
      ).toBeInTheDocument()
      expect(
        screen.getByRole('group', { name: 'Filter: source page is not Beta Page' }),
      ).toBeInTheDocument()
      expect(screen.getByText('2 filters applied')).toBeInTheDocument()
      await waitFor(async () => {
        expect(await axe(container)).toHaveNoViolations()
      })

      await user.click(screen.getByLabelText('Remove filter source page is not Beta Page'))
      expect(onFiltersChange).toHaveBeenLastCalledWith([
        { type: 'SourcePage', included: ['P1'], excluded: [] },
      ])
      await user.click(screen.getByText('Clear all'))
      expect(onFiltersChange).toHaveBeenLastCalledWith([])
    })
  })

  // ====================================================================
  // Tag select rendering with actual tags (updated for SearchablePopover)
  // ====================================================================

  describe('tag names', () => {
    const tagsData = [
      { id: '01ARZTAGAAAAAAAAAAAAAAAAAA', name: 'Project' },
      { id: '01ARZTAGBBBBBBBBBBBBBBBBBB', name: 'Review' },
    ]

    it('uses tagResolver in pill aria-label (#388)', () => {
      const tagResolver = (id: string) => {
        const tag = tagsData.find((t) => t.id === id)
        return tag ? tag.name : id
      }
      renderBuilder({
        tagResolver,
        filters: [{ type: 'HasTag', tag_id: '01ARZTAGAAAAAAAAAAAAAAAAAA' }],
      })

      expect(screen.getByRole('group', { name: 'Filter: has tag Project' })).toBeInTheDocument()
      expect(screen.getByLabelText('Remove filter has tag Project')).toBeInTheDocument()
    })
  })

  // ====================================================================
  // Aria-live SR announcement content
  // ====================================================================

  describe('aria-live announcement (#403)', () => {
    it('announces "2 filters applied" when 2 filters are active', () => {
      renderBuilder({
        filters: [
          { type: 'BlockType', block_type: 'content' },
          { type: 'Contains', query: 'test' },
        ],
      })

      const liveRegion = document.querySelector('[aria-live="polite"][aria-atomic="true"].sr-only')
      expect(liveRegion).toBeInTheDocument()
      expect(liveRegion).toHaveTextContent('2 filters applied')
    })

    it('announces "1 filter applied" for a single filter', () => {
      renderBuilder({
        filters: [{ type: 'BlockType', block_type: 'page' }],
      })

      const liveRegion = document.querySelector('[aria-live="polite"][aria-atomic="true"].sr-only')
      expect(liveRegion).toBeInTheDocument()
      expect(liveRegion).toHaveTextContent('1 filter applied')
    })

    it('announces "0 filters applied" when no filters active', () => {
      renderBuilder()

      const liveRegion = document.querySelector('[aria-live="polite"][aria-atomic="true"].sr-only')
      expect(liveRegion).toBeInTheDocument()
      expect(liveRegion).toHaveTextContent('0 filters applied')
    })
  })

  // ====================================================================
  // Property key existence check (defense-in-depth).
  // When propertyKeys is populated, a <select> dropdown is shown — the user
  // can only pick valid keys, so the error path (unknown key) is unreachable
  // through normal UI interaction.  The validation guards against programmatic
  // state bugs.  Tests below cover the two reachable UI paths.

  // ====================================================================
  // Touch target sizes h-11/44px (#323/#324 fix)
  // ====================================================================
})
