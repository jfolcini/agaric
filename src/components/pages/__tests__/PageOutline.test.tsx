/**
 * Tests for PageOutline component.
 *
 * Validates:
 *  - Renders heading list from blocks with `# `, `## ` prefixes
 *  - Indents headings by level
 *  - Shows empty state when no headings found
 *  - Click heading calls scrollIntoView
 *  - extractHeadings utility correctness
 *  - Axe a11y audit passes
 */

import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import type { StoreApi } from 'zustand'
import { createStore } from 'zustand'

import { makeBlock } from '@/__tests__/fixtures'
import { extractHeadings, PageOutline } from '@/components/pages/PageOutline'
import { t } from '@/lib/i18n'
import type { FlatBlock } from '@/stores/page-blocks'
import { PageBlockContext, type PageBlockState } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

// ── Helpers ──────────────────────────────────────────────────────────────

function createTestStore(blocks: FlatBlock[]): StoreApi<PageBlockState> {
  // G — `blocksById` mirrors `blocks` for O(1) lookups.
  const blocksById = new Map(blocks.map((b) => [b.id, b]))
  return createStore<PageBlockState>()(() => ({
    blocks,
    blocksById,
    rootParentId: 'PAGE_1',
    loading: false,
    loadFailed: false,
    completedLoads: 1,
    truncatedTotal: null,
    staleFocusedBlock: null,
    seeding: null,
    getBlockById: (id: string) => blocksById.get(id),
    holdLoads: () => () => undefined,
    optimisticWrite: vi.fn(),
    load: vi.fn(),
    createBelow: vi.fn(),
    createAbove: vi.fn(),
    edit: vi.fn(),
    sendText: vi.fn(),
    whenEditsSettle: vi.fn(),
    editInFlight: vi.fn(),
    remove: vi.fn(),
    removeMany: vi.fn(),
    splitBlock: vi.fn(),
    splitOff: vi.fn(),
    mergeInto: vi.fn(),
    reorder: vi.fn(),
    moveToParent: vi.fn(),
    moveBlocks: vi.fn(),
    indent: vi.fn(),
    dedent: vi.fn(),
    moveUp: vi.fn(),
    moveDown: vi.fn(),
    pasteBlocks: vi.fn(),
    duplicateBlock: vi.fn(),
    applyPageSource: vi.fn(),
    appendBlock: vi.fn(),
    merge: vi.fn(),
    toggleCollapse: vi.fn(),
    setCollapse: vi.fn(),
  })) as StoreApi<PageBlockState>
}

function renderOutline(blocks: FlatBlock[]) {
  const store = createTestStore(blocks)
  return render(
    createElement(
      PageBlockContext.Provider,
      { value: store },
      createElement(PageOutline, { open: true, onOpenChange: vi.fn() }),
    ),
  )
}

// ── extractHeadings unit tests ───────────────────────────────────────────

describe('extractHeadings', () => {
  it('extracts headings from blocks with heading prefixes', () => {
    const blocks: FlatBlock[] = [
      makeBlock({ id: 'b1', content: '# Introduction' }),
      makeBlock({ id: 'b2', content: 'Some paragraph text' }),
      makeBlock({ id: 'b3', content: '## Section A' }),
      makeBlock({ id: 'b4', content: '### Sub-section' }),
    ]
    const headings = extractHeadings(blocks)
    expect(headings).toEqual([
      { blockId: 'b1', level: 1, text: 'Introduction' },
      { blockId: 'b3', level: 2, text: 'Section A' },
      { blockId: 'b4', level: 3, text: 'Sub-section' },
    ])
  })

  it('skips blocks with null content', () => {
    const blocks: FlatBlock[] = [
      makeBlock({ id: 'b1', content: null }),
      makeBlock({ id: 'b2', content: '# Title' }),
    ]
    const headings = extractHeadings(blocks)
    expect(headings).toEqual([{ blockId: 'b2', level: 1, text: 'Title' }])
  })

  it('skips blocks without heading prefix', () => {
    const blocks: FlatBlock[] = [
      makeBlock({ id: 'b1', content: 'no heading here' }),
      makeBlock({ id: 'b2', content: '#no space after hash' }),
    ]
    const headings = extractHeadings(blocks)
    expect(headings).toEqual([])
  })

  it('handles up to h6 headings', () => {
    const blocks: FlatBlock[] = [makeBlock({ id: 'b1', content: '###### Deep heading' })]
    const headings = extractHeadings(blocks)
    expect(headings).toEqual([{ blockId: 'b1', level: 6, text: 'Deep heading' }])
  })

  it('returns empty array when no blocks', () => {
    expect(extractHeadings([])).toEqual([])
  })
})

// ── PageOutline component tests ──────────────────────────────────────────

describe('PageOutline', () => {
  it('shows empty state when no headings found', () => {
    renderOutline([makeBlock({ id: 'b1', content: 'just text' })])

    expect(screen.getByText('No headings found')).toBeInTheDocument()
    expect(screen.getByText(t('pages.outline.emptyHint'))).toBeInTheDocument()
  })

  it('walks the headings with the arrow keys', async () => {
    const user = userEvent.setup()
    renderOutline([
      makeBlock({ id: 'b1', content: '# One' }),
      makeBlock({ id: 'b2', content: '## Two' }),
    ])
    const [one, two] = ['One', 'Two'].map((name) => screen.getByRole('button', { name }))

    act(() => one?.focus())
    await user.keyboard('{ArrowDown}')
    expect(two).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(one).toHaveFocus()
  })

  it('renders the heading list inside the shared SheetBody so it aligns with the header', () => {
    renderOutline([makeBlock({ id: 'b1', content: '# Title' })])

    const body = document.querySelector('[data-slot="sheet-body"]')
    expect(body).not.toBeNull()
    expect(body).toContainElement(screen.getByRole('navigation', { name: 'Page outline' }))
  })

  it('renders heading list from blocks with heading prefixes', () => {
    renderOutline([
      makeBlock({ id: 'b1', content: '# Title' }),
      makeBlock({ id: 'b2', content: '## Subtitle' }),
      makeBlock({ id: 'b3', content: 'plain text' }),
      makeBlock({ id: 'b4', content: '### Deep' }),
    ])

    expect(screen.getByText('Title')).toBeInTheDocument()
    expect(screen.getByText('Subtitle')).toBeInTheDocument()
    expect(screen.getByText('Deep')).toBeInTheDocument()
    expect(screen.queryByText('plain text')).not.toBeInTheDocument()
  })

  it('indents headings by level via paddingLeft', () => {
    renderOutline([
      makeBlock({ id: 'b1', content: '# H1' }),
      makeBlock({ id: 'b2', content: '## H2' }),
      makeBlock({ id: 'b3', content: '### H3' }),
    ])

    const nav = screen.getByRole('navigation', { name: 'Page outline' })
    const items = within(nav).getAllByRole('listitem')

    // level 1 → (1-1)*12 = 0px
    expect(items[0]).toHaveStyle({ paddingLeft: '0px' })
    // level 2 → (2-1)*12 = 12px
    expect(items[1]).toHaveStyle({ paddingLeft: '12px' })
    // level 3 → (3-1)*12 = 24px
    expect(items[2]).toHaveStyle({ paddingLeft: '24px' })
  })

  it('clicking a heading scrolls the block into view via data-block-id (#2211)', async () => {
    const user = userEvent.setup()
    const mockScrollIntoView = vi.fn()

    // The real block DOM carries `data-block-id={blockId}`; the element's own
    // `id` is `editor-${blockId}`. A prior version resolved via
    // `getElementById(blockId)`, so the click silently scrolled nowhere. Render
    // a realistic element (id !== blockId, data-block-id === blockId) so the
    // regression is actually defended.
    const realEl = document.createElement('div')
    realEl.id = 'editor-b1'
    realEl.setAttribute('data-block-id', 'b1')
    realEl.scrollIntoView = mockScrollIntoView
    document.body.append(realEl)

    renderOutline([makeBlock({ id: 'b1', content: '# Click me' })])
    await user.click(screen.getByText('Click me'))

    expect(mockScrollIntoView).toHaveBeenCalledWith({ block: 'start' })

    document.body.removeChild(realEl)
  })

  it('heading buttons draw their focus ring inside so they are not clipped by the inner ScrollArea', () => {
    renderOutline([makeBlock({ id: 'b1', content: '# Heading 1' })])

    const headingBtn = screen.getByRole('button', { name: 'Heading 1' })
    expect(headingBtn).toHaveClass('focus-ring-visible')
    expect(headingBtn).toHaveClass('focus-visible:-outline-offset-3')
  })

  // A heading is stored markdown: its links, tags and refs are ids.
  describe('rich heading text', () => {
    const PAGE = '01K0000000000000000000PAGE'
    const TAG = '01K00000000000000000000TAG'
    const GONE = '01K000000000000000000000GN'

    beforeEach(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
      useResolveStore.setState({ cache: new Map(), version: 0 })
      useResolveStore.getState().batchSet([
        { id: PAGE, title: 'Project Plan', deleted: false },
        { id: TAG, title: 'urgent', deleted: false },
      ])
    })

    it('shows a linked page by its title, not its id', () => {
      renderOutline([makeBlock({ id: 'b1', content: `# See [[${PAGE}]]` })])

      const button = screen.getByRole('button', { name: 'See Project Plan' })
      expect(button).not.toHaveTextContent(PAGE)
    })

    it('shows a tag by its name, not its id', () => {
      renderOutline([makeBlock({ id: 'b1', content: `## Filed #[${TAG}]` })])

      const button = screen.getByRole('button', { name: /^Filed\s+urgent$/ })
      expect(button).not.toHaveTextContent(TAG)
    })

    it('renders marks as formatting, not as their markdown', () => {
      renderOutline([makeBlock({ id: 'b1', content: '# A **bold** move' })])

      const button = screen.getByRole('button', { name: 'A bold move' })
      expect(button.querySelector('strong')).toHaveTextContent('bold')
    })

    it('shows the fallback label for a target nothing resolves', () => {
      useResolveStore
        .getState()
        .batchSet([{ id: GONE, title: '[[01K00000...]]', deleted: true, resolved: false }])
      renderOutline([makeBlock({ id: 'b1', content: `# Lost [[${GONE}]]` })])

      const chip = within(screen.getByRole('navigation', { name: 'Page outline' })).getByTestId(
        'block-link-chip',
      )
      expect(chip).toHaveClass('block-link-deleted')
      expect(chip).toHaveTextContent('[[01K00000...]]')
    })
  })

  it('passes axe a11y audit', async () => {
    renderOutline([
      makeBlock({ id: 'b1', content: '# Accessible heading' }),
      makeBlock({ id: 'b2', content: '## Another heading' }),
    ])

    // The sheet portals to `document.body`, outside the render container.
    const results = await axe(document.body)
    expect(results).toHaveNoViolations()
  })

  it('passes axe a11y audit with empty state', async () => {
    renderOutline([makeBlock({ id: 'b1', content: 'no headings' })])

    const results = await axe(document.body)
    expect(results).toHaveNoViolations()
  })
})
