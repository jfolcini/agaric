// @vitest-environment jsdom
// Drop-indicator assertion reads `style.marginLeft` which contains
// `calc(var(--indent-width) * N)`. happy-dom's CSS parser rejects `var()` and
// `calc()` so the property never lands. Pin to jsdom.

/**
 * Tests for SortableBlockWrapper component.
 *
 * Validates the per-row branching that was extracted from
 * BlockListRenderer:
 *  - Virtualized placeholder when offscreen and not focused
 *  - Full render (with SortableBlock) when focused, even if offscreen
 *  - Full render when onscreen
 *  - aria-level / aria-setsize / aria-posinset / aria-expanded
 *  - Drop indicator visibility (projected + overId + activeId)
 *  - Animation class gating on isAnimating
 *  - axe a11y
 *
 * Per-block action callbacks and reference resolvers no longer flow
 * Through SortableBlockWrapper as props — they're published
 * via `BlockActionsProvider` / `BlockResolversProvider`. The tests
 * covering callback gating live with SortableBlock now.
 */

import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock } from '@/__tests__/fixtures'
import { useHostRowAriaLevel } from '@/components/editor/embed/host-row-aria'

// Mock SortableBlock — record props so we can assert on them
const sortableBlockProps: Array<Record<string, unknown>> = []

vi.mock('@/components/editor/SortableBlock', () => ({
  SortableBlock: (props: Record<string, unknown>) => {
    sortableBlockProps.push(props)
    // Read the host-row aria level the wrapper publishes, so the test
    // below can assert an `{{embed}}` rendered inside this row would announce
    // its own rows relative to the HOST tree.
    const hostAriaLevel = useHostRowAriaLevel()
    return (
      <button
        type="button"
        data-testid={`sortable-block-${String(props['blockId'])}`}
        data-depth={String(props['depth'])}
        data-host-aria-level={String(hostAriaLevel)}
        data-is-selected={String(props['isSelected'])}
      >
        SortableBlock {String(props['blockId'])}
      </button>
    )
  },
  INDENT_WIDTH: 24,
}))

import { staticViewport } from '@/__tests__/helpers/viewport-observer-mocks'
import { SortableBlockWrapper } from '@/components/editor/SortableBlockWrapper'

/** Minimal props for SortableBlockWrapper — overrides merge on top. */
function makeProps(
  overrides: Partial<React.ComponentProps<typeof SortableBlockWrapper>> = {},
): React.ComponentProps<typeof SortableBlockWrapper> {
  return {
    block: makeBlock({ id: 'BLK001', content: 'Hello', depth: 0 }),
    isFocused: false,
    isSelected: false,
    isCursor: false,
    pastInitialWindow: false,
    projected: null,
    activeId: null,
    overId: null,
    dropAfter: false,
    viewport: staticViewport({ getHeight: () => 40 }),
    rovingEditor: {
      editor: null,
      mount: vi.fn(),
      unmount: vi.fn(() => null),
      activeBlockId: null,
    } as never,
    hasChildren: false,
    isCollapsed: false,
    isAnimating: false,
    siblingSetsize: 1,
    siblingPosinset: 1,
    properties: undefined,
    ...overrides,
  }
}

/** Each test must wrap the <li> in a <ul> to satisfy DOM semantics. */
function renderInList(
  props: React.ComponentProps<typeof SortableBlockWrapper>,
): ReturnType<typeof render> {
  return render(
    <ul>
      <SortableBlockWrapper {...props} />
    </ul>,
  )
}

describe('SortableBlockWrapper', () => {
  beforeEach(() => {
    sortableBlockProps.length = 0
  })

  it('renders full SortableBlock when onscreen', () => {
    const { container } = renderInList(makeProps())

    expect(screen.getByTestId('sortable-block-BLK001')).toBeInTheDocument()
    const li = container.querySelector('li[data-block-id="BLK001"]')
    expect(li).toBeInTheDocument()
    expect(li?.classList.contains('block-placeholder')).toBe(false)
  })

  it('renders virtualized placeholder when offscreen and not focused', () => {
    const viewport = staticViewport({
      isOffscreen: (id: string) => id === 'BLK001',
      getHeight: () => 120,
    })
    const { container } = renderInList(makeProps({ viewport }))

    expect(screen.queryByTestId('sortable-block-BLK001')).not.toBeInTheDocument()
    const li = container.querySelector('li[data-block-id="BLK001"]')
    expect(li).toBeInTheDocument()
    expect(li?.classList.contains('block-placeholder')).toBe(true)
    expect((li as HTMLElement).style.minHeight).toBe('120px')
  })

  it('renders full SortableBlock when focused, even if reported offscreen', () => {
    const viewport = staticViewport({ isOffscreen: () => true, getHeight: () => 120 })
    const { container } = renderInList(makeProps({ viewport, isFocused: true }))

    // Focused block is never virtualized
    expect(screen.getByTestId('sortable-block-BLK001')).toBeInTheDocument()
    const li = container.querySelector('li[data-block-id="BLK001"]')
    expect(li?.classList.contains('block-placeholder')).toBe(false)
  })

  // A row past the initial window asks the viewport for the
  // off-screen answer WITH the start-off-screen flag, so its first render is a
  // placeholder with the estimated height instead of the full block. The mock
  // answers the flag the way the real hook does for a row that has not
  // attached yet.
  it('mounts as a placeholder of estimated height when past the initial window (#5329)', () => {
    const viewport = staticViewport({
      isOffscreen: (_id: string, startsOffscreen = false) => startsOffscreen,
    })
    const { container } = renderInList(makeProps({ viewport, pastInitialWindow: true }))

    expect(screen.queryByTestId('sortable-block-BLK001')).not.toBeInTheDocument()
    const li = container.querySelector('li[data-block-id="BLK001"]') as HTMLElement
    expect(li).toHaveClass('block-placeholder')
    // The marker `useViewportObserver` reads at attach to seed the row off-screen.
    expect(li).toHaveAttribute('data-placeholder')
    // No measurement yet: the CSS estimate stands, no inline override.
    expect(li).toHaveClass('min-h-[1.75rem]')
    expect(li.style.minHeight).toBe('')
  })

  it('renders in full inside the initial window before any measurement (#5329)', () => {
    const viewport = staticViewport({
      isOffscreen: (_id: string, startsOffscreen = false) => startsOffscreen,
    })
    const { container } = renderInList(makeProps({ viewport, pastInitialWindow: false }))

    expect(screen.getByTestId('sortable-block-BLK001')).toBeInTheDocument()
    expect(container.querySelector('li[data-placeholder]')).toBeNull()
  })

  it('renders the focused block in full even past the initial window (#5329)', () => {
    const viewport = staticViewport({
      isOffscreen: (_id: string, startsOffscreen = false) => startsOffscreen,
    })
    renderInList(makeProps({ viewport, pastInitialWindow: true, isFocused: true }))

    expect(screen.getByTestId('sortable-block-BLK001')).toBeInTheDocument()
  })

  it('sets aria-level, aria-setsize, and aria-posinset from props', () => {
    const block = makeBlock({ id: 'BLK001', depth: 2 })
    const { container } = renderInList(
      makeProps({
        block,
        siblingSetsize: 5,
        siblingPosinset: 3,
      }),
    )

    const li = container.querySelector('li[data-block-id="BLK001"]')
    expect(li).toHaveAttribute('aria-level', '3') // depth 2 → level 3
    expect(li).toHaveAttribute('aria-setsize', '5')
    expect(li).toHaveAttribute('aria-posinset', '3')
  })

  // An `{{embed}}` rendered inside this row needs the row's OWN level
  // to announce its embedded rows host-relatively. Nothing under `StaticBlock`
  // receives depth, so the wrapper — the single component that writes
  // `aria-level` — publishes it. Without the provider the embed falls back to
  // level 0 and announces its rows as if they were page roots.
  it('publishes the row aria-level for an embed rendered inside it', () => {
    renderInList(makeProps({ block: makeBlock({ id: 'BLK001', depth: 2 }) }))
    expect(screen.getByTestId('sortable-block-BLK001')).toHaveAttribute('data-host-aria-level', '3')
  })

  it('publishes the STORED depth, not the transient drag-projected depth', () => {
    // A row being dragged previews its projected indent, but what a screen
    // reader announces must not change mid-drag.
    renderInList(
      makeProps({
        block: makeBlock({ id: 'BLK001', depth: 1 }),
        activeId: 'BLK001',
        projected: { depth: 4, parentId: null, maxDepth: 4, minDepth: 0 },
      }),
    )
    expect(screen.getByTestId('sortable-block-BLK001')).toHaveAttribute('data-host-aria-level', '2')
  })

  it('omits aria-setsize / aria-posinset when sibling props are undefined', () => {
    const { container } = renderInList(
      makeProps({ siblingSetsize: undefined, siblingPosinset: undefined }),
    )

    const li = container.querySelector('li[data-block-id="BLK001"]')
    expect(li).not.toHaveAttribute('aria-setsize')
    expect(li).not.toHaveAttribute('aria-posinset')
  })

  it('sets aria-expanded="true" when hasChildren and not collapsed', () => {
    const { container } = renderInList(makeProps({ hasChildren: true, isCollapsed: false }))

    const li = container.querySelector('li[data-block-id="BLK001"]')
    expect(li).toHaveAttribute('aria-expanded', 'true')
  })

  it('sets aria-expanded="false" when hasChildren and collapsed', () => {
    const { container } = renderInList(makeProps({ hasChildren: true, isCollapsed: true }))

    const li = container.querySelector('li[data-block-id="BLK001"]')
    expect(li).toHaveAttribute('aria-expanded', 'false')
  })

  it('omits aria-expanded when hasChildren is false', () => {
    const { container } = renderInList(makeProps({ hasChildren: false }))

    const li = container.querySelector('li[data-block-id="BLK001"]')
    expect(li).not.toHaveAttribute('aria-expanded')
  })

  it('sets aria-expanded on placeholder as well when offscreen', () => {
    const viewport = staticViewport({ isOffscreen: () => true, getHeight: () => 40 })
    const { container } = renderInList(
      makeProps({ viewport, hasChildren: true, isCollapsed: true }),
    )

    const li = container.querySelector('li[data-block-id="BLK001"]')
    expect(li?.classList.contains('block-placeholder')).toBe(true)
    expect(li).toHaveAttribute('aria-expanded', 'false')
  })

  it('applies block-children-enter class when isAnimating', () => {
    const { container } = renderInList(makeProps({ isAnimating: true }))

    const li = container.querySelector('li[data-block-id="BLK001"]')
    expect(li).toHaveClass('block-children-enter')
  })

  it('does not apply animation class when not animating', () => {
    const { container } = renderInList(makeProps({ isAnimating: false }))

    const li = container.querySelector('li[data-block-id="BLK001"]')
    expect(li).not.toHaveClass('block-children-enter')
  })

  it('renders drop indicator when over-this-block and not the active drag target', () => {
    const { container } = renderInList(
      makeProps({
        activeId: 'BLK999',
        overId: 'BLK001',
        projected: { depth: 2, parentId: null, maxDepth: 3, minDepth: 0 },
      }),
    )

    const indicators = container.querySelectorAll('.drop-indicator')
    expect(indicators).toHaveLength(1)
    expect((indicators[0] as HTMLElement).style.marginLeft).toBe(
      'calc(var(--indent-width) * 2 + var(--block-tree-task-shift) * 0)',
    )
  })

  it('renders the drop indicator ABOVE the row when dropAfter is false (#923)', () => {
    const { container } = renderInList(
      makeProps({
        activeId: 'BLK999',
        overId: 'BLK001',
        dropAfter: false,
        projected: { depth: 0, parentId: null, maxDepth: 3, minDepth: 0 },
      }),
    )

    const li = container.querySelector('li[data-block-id="BLK001"]')
    const indicatorEl = li?.querySelector('.drop-indicator')
    const blockEl = container.querySelector('[data-testid="sortable-block-BLK001"]')
    expect(indicatorEl).toBeInTheDocument()
    expect(blockEl).toBeInTheDocument()
    // DOCUMENT_POSITION_FOLLOWING (4) means blockEl comes after indicatorEl.
    expect(indicatorEl?.compareDocumentPosition(blockEl as Node)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
  })

  it('renders the drop indicator BELOW the row when dropAfter is true (#923)', () => {
    const { container } = renderInList(
      makeProps({
        activeId: 'BLK999',
        overId: 'BLK001',
        dropAfter: true,
        projected: { depth: 0, parentId: null, maxDepth: 3, minDepth: 0 },
      }),
    )

    const li = container.querySelector('li[data-block-id="BLK001"]')
    const indicatorEl = li?.querySelector('.drop-indicator')
    const blockEl = container.querySelector('[data-testid="sortable-block-BLK001"]')
    expect(indicatorEl).toBeInTheDocument()
    expect(blockEl).toBeInTheDocument()
    // DOCUMENT_POSITION_PRECEDING (2) means blockEl comes before indicatorEl.
    expect(indicatorEl?.compareDocumentPosition(blockEl as Node)).toBe(
      Node.DOCUMENT_POSITION_PRECEDING,
    )
  })

  it('keeps the projected indent on the indicator regardless of placement (#923)', () => {
    const { container } = renderInList(
      makeProps({
        activeId: 'BLK999',
        overId: 'BLK001',
        dropAfter: true,
        projected: { depth: 2, parentId: null, maxDepth: 3, minDepth: 0 },
      }),
    )

    const indicator = container.querySelector('.drop-indicator') as HTMLElement
    expect(indicator.style.marginLeft).toBe(
      'calc(var(--indent-width) * 2 + var(--block-tree-task-shift) * 0)',
    )
  })

  it("indents the indicator past the tasks above the projection, not the over-row's own", () => {
    const { container } = renderInList(
      makeProps({
        block: makeBlock({ id: 'BLK001', depth: 2 }),
        tasksAbove: 2,
        activeId: 'BLK999',
        overId: 'BLK001',
        projected: { depth: 1, parentId: null, maxDepth: 3, minDepth: 0 },
      }),
    )

    const indicator = container.querySelector('.drop-indicator') as HTMLElement
    expect(indicator.style.marginLeft).toBe(
      'calc(var(--indent-width) * 1 + var(--block-tree-task-shift) * 0)',
    )
    expect(sortableBlockProps[0]?.['tasksAbove']).toBe(0)
  })

  it('does not render drop indicator when this block is the active drag target', () => {
    const { container } = renderInList(
      makeProps({
        activeId: 'BLK001',
        overId: 'BLK001',
        projected: { depth: 1, parentId: null, maxDepth: 3, minDepth: 0 },
      }),
    )

    expect(container.querySelectorAll('.drop-indicator')).toHaveLength(0)
  })

  it('does not render drop indicator when overId does not match this block', () => {
    const { container } = renderInList(
      makeProps({
        activeId: 'BLK002',
        overId: 'BLK003',
        projected: { depth: 1, parentId: null, maxDepth: 3, minDepth: 0 },
      }),
    )

    expect(container.querySelectorAll('.drop-indicator')).toHaveLength(0)
  })

  it('does not render drop indicator when projected is null', () => {
    const { container } = renderInList(
      makeProps({ activeId: 'BLK999', overId: 'BLK001', projected: null }),
    )

    expect(container.querySelectorAll('.drop-indicator')).toHaveLength(0)
  })

  // ── #991 — committed row-level drop-over tint ──────────────────────

  it('tints the over-row with the drop colour when showDropIndicator is true (#991)', () => {
    const { container } = renderInList(
      makeProps({
        activeId: 'BLK999',
        overId: 'BLK001',
        projected: { depth: 0, parentId: null, maxDepth: 3, minDepth: 0 },
      }),
    )

    const li = container.querySelector('li[data-block-id="BLK001"]')
    expect(li).toHaveClass('bg-(--accent-blue)/5')
  })

  it('tints the over-row independent of focus state (#991)', () => {
    const { container } = renderInList(
      makeProps({
        isFocused: true,
        activeId: 'BLK999',
        overId: 'BLK001',
        projected: { depth: 0, parentId: null, maxDepth: 3, minDepth: 0 },
      }),
    )

    const li = container.querySelector('li[data-block-id="BLK001"]')
    expect(li).toHaveClass('bg-(--accent-blue)/5')
  })

  it('does not tint the row when it is the active drag target (#991)', () => {
    const { container } = renderInList(
      makeProps({
        activeId: 'BLK001',
        overId: 'BLK001',
        projected: { depth: 0, parentId: null, maxDepth: 3, minDepth: 0 },
      }),
    )

    const li = container.querySelector('li[data-block-id="BLK001"]')
    expect(li?.className).not.toContain('bg-(--accent-blue)/5')
  })

  it('does not tint the row when it is not the over-target (#991)', () => {
    const { container } = renderInList(
      makeProps({
        activeId: 'BLK999',
        overId: 'BLK_OTHER',
        projected: { depth: 0, parentId: null, maxDepth: 3, minDepth: 0 },
      }),
    )

    const li = container.querySelector('li[data-block-id="BLK001"]')
    expect(li?.className).not.toContain('bg-(--accent-blue)/5')
  })

  it('uses projected depth for the active drag target', () => {
    const block = makeBlock({ id: 'BLK001', depth: 0 })
    renderInList(
      makeProps({
        block,
        activeId: 'BLK001',
        overId: 'BLK001',
        projected: { depth: 3, parentId: null, maxDepth: 5, minDepth: 0 },
      }),
    )

    expect(sortableBlockProps).toHaveLength(1)
    const lastProps = sortableBlockProps[0]
    expect(lastProps).toBeDefined()
    expect(lastProps?.['depth']).toBe(3)
  })

  it('previews projected depth on the dragged row even when hovering a DIFFERENT block (B3, #217)', () => {
    // The active drag row used to keep its original depth while the cursor was
    // over another block — only the drop indicator hinted at the landing depth.
    // The drag depth preview makes the lifted row itself reflect `projected.depth` so the indent is
    // legible during the drag, regardless of which block is the over-target.
    const block = makeBlock({ id: 'BLK001', depth: 0 })
    renderInList(
      makeProps({
        block,
        activeId: 'BLK001',
        overId: 'BLK_OTHER', // hovering a different row
        projected: { depth: 2, parentId: null, maxDepth: 5, minDepth: 0 },
      }),
    )

    expect(sortableBlockProps).toHaveLength(1)
    expect(sortableBlockProps[0]?.['depth']).toBe(2)
  })

  it('keeps block.depth on the dragged row when there is no projection', () => {
    const block = makeBlock({ id: 'BLK001', depth: 1 })
    renderInList(
      makeProps({
        block,
        activeId: 'BLK001',
        overId: 'BLK_OTHER',
        projected: null,
      }),
    )

    expect(sortableBlockProps).toHaveLength(1)
    expect(sortableBlockProps[0]?.['depth']).toBe(1)
  })

  it('passes the tasks above the row on when it is not being dragged', () => {
    renderInList(makeProps({ block: makeBlock({ id: 'BLK001', depth: 2 }), tasksAbove: 2 }))

    expect(sortableBlockProps).toHaveLength(1)
    expect(sortableBlockProps[0]?.['tasksAbove']).toBe(2)
  })

  it('uses block.depth when this block is not being dragged', () => {
    const block = makeBlock({ id: 'BLK001', depth: 1 })
    renderInList(
      makeProps({
        block,
        activeId: 'BLK_OTHER',
        overId: 'BLK_OTHER',
        projected: { depth: 3, parentId: null, maxDepth: 5, minDepth: 0 },
      }),
    )

    expect(sortableBlockProps).toHaveLength(1)
    const lastProps = sortableBlockProps[0]
    expect(lastProps).toBeDefined()
    expect(lastProps?.['depth']).toBe(1)
  })

  it('forwards isSelected as a pass-through prop', () => {
    renderInList(makeProps({ isSelected: true }))

    expect(sortableBlockProps).toHaveLength(1)
    const lastProps = sortableBlockProps[0]
    expect(lastProps).toBeDefined()
    expect(lastProps?.['isSelected']).toBe(true)
  })

  it('forwards properties array to SortableBlock', () => {
    const props = [{ key: 'effort', value: '3h' }]
    renderInList(makeProps({ properties: props }))

    expect(sortableBlockProps).toHaveLength(1)
    expect(sortableBlockProps[0]?.['properties']).toEqual(props)
  })

  it('has no a11y violations in the full render path', async () => {
    const { container } = renderInList(
      makeProps({
        hasChildren: true,
        siblingSetsize: 2,
        siblingPosinset: 1,
      }),
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations in the virtualized placeholder path', async () => {
    const viewport = staticViewport({ isOffscreen: () => true, getHeight: () => 80 })
    const { container } = renderInList(
      makeProps({
        viewport,
        hasChildren: true,
        isCollapsed: false,
        siblingSetsize: 1,
        siblingPosinset: 1,
      }),
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // The block-select cursor row holds DOM focus (script-only, so Tab order
  // is unchanged), which shows its focus ring and is what assistive tech follows.
  describe('block-select cursor (#5734)', () => {
    const rowLi = (container: HTMLElement, id: string) =>
      container.querySelector(`li[data-block-id="${id}"]`) as HTMLElement

    function renderTwoRows(cursor: 'BLK001' | 'BLK002' | null) {
      const rows = (c: typeof cursor) => (
        <ul>
          <SortableBlockWrapper {...makeProps({ isCursor: c === 'BLK001' })} />
          <SortableBlockWrapper
            {...makeProps({
              block: makeBlock({ id: 'BLK002', content: 'World', depth: 0 }),
              isCursor: c === 'BLK002',
            })}
          />
        </ul>
      )
      const view = render(rows(cursor))
      return { ...view, moveCursor: (c: typeof cursor) => view.rerender(rows(c)) }
    }

    it('focuses the cursor row and moves focus with the cursor', () => {
      const { container, moveCursor } = renderTwoRows('BLK001')
      expect(rowLi(container, 'BLK001')).toHaveFocus()
      expect(rowLi(container, 'BLK001')).toHaveAttribute('tabindex', '-1')
      expect(rowLi(container, 'BLK002')).not.toHaveAttribute('tabindex')

      moveCursor('BLK002')

      expect(rowLi(container, 'BLK002')).toHaveFocus()
      expect(rowLi(container, 'BLK001')).not.toHaveAttribute('tabindex')
    })

    it('does not take focus from a text field outside the tree', () => {
      const input = document.createElement('input')
      document.body.append(input)
      onTestFinished(() => input.remove())
      input.focus()

      renderTwoRows('BLK001')

      expect(input).toHaveFocus()
    })

    it('takes focus from a control inside a block row, as a click on its select checkbox does', () => {
      const { container, moveCursor } = renderTwoRows(null)
      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      rowLi(container, 'BLK002').append(checkbox)
      checkbox.focus()

      moveCursor('BLK001')

      expect(rowLi(container, 'BLK001')).toHaveFocus()
    })

    it('renders the cursor row in full even when reported offscreen', () => {
      const viewport = staticViewport({ isOffscreen: () => true, getHeight: () => 120 })
      const { container } = renderInList(makeProps({ viewport, isCursor: true }))

      expect(screen.getByTestId('sortable-block-BLK001')).toBeInTheDocument()
      expect(rowLi(container, 'BLK001')).not.toHaveClass('block-placeholder')
    })

    it('has no a11y violations with the cursor shown', async () => {
      const { container } = renderTwoRows('BLK001')
      expect(rowLi(container, 'BLK001')).toHaveFocus()

      expect(await axe(container)).toHaveNoViolations()
    })
  })
})
