/**
 * Tests for DiffDisplay component.
 *
 * Validates:
 *  - Empty state rendering for zero spans
 *  - Delete span renders <del> with red styling
 *  - Insert span renders <ins> with green styling
 *  - Equal span renders as plain <span>
 *  - Mixed spans render in correct order
 *  - Edge cases: long text, empty strings, unicode
 *  - Rich content rendering (ULID tokens resolved via renderRichContent)
 *  - a11y compliance
 */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { DiffDisplay } from '@/components/rendering/DiffDisplay'
import type { DiffSpan } from '@/lib/bindings'

vi.mock('@/hooks/useRichContentCallbacks', () => ({
  useRichContentCallbacks: vi.fn(() => ({
    resolveBlockTitle: vi.fn((id: string) => (id === 'PAGE1' ? 'My Page' : undefined)),
    resolveBlockStatus: vi.fn(() => 'active' as const),
    resolveTagName: vi.fn((id: string) => (id === 'TAG1' ? 'project' : undefined)),
    resolveTagStatus: vi.fn(() => 'active' as const),
  })),
  useTagClickHandler: vi.fn(() => vi.fn()),
}))

function makeSpan(tag: DiffSpan['tag'], value: string): DiffSpan {
  return { tag, value }
}

describe('DiffDisplay', () => {
  it('renders empty state for zero spans', () => {
    render(<DiffDisplay spans={[]} />)

    expect(screen.getByText('No changes')).toBeInTheDocument()
  })

  it('draws neighbours of one kind as one change, with one sign', () => {
    const spans = ['one', ' ', 'two'].map((value) => makeSpan('Insert', value))

    const { container } = render(<DiffDisplay spans={[makeSpan('Equal', 'a '), ...spans]} />)

    expect(container.querySelectorAll('ins')).toHaveLength(1)
    expect(container.querySelector('ins')).toHaveTextContent('one two')
  })

  it('renders Delete span with del element', () => {
    const spans: DiffSpan[] = [makeSpan('Delete', 'removed text')]

    const { container } = render(<DiffDisplay spans={spans} />)

    const del = container.querySelector('del')
    expect(del).not.toBeNull()
    expect(del).toHaveTextContent('removed text')
    expect(del).toHaveClass('bg-destructive/10', 'text-destructive')
  })

  it('renders Insert span with ins element', () => {
    const spans: DiffSpan[] = [makeSpan('Insert', 'added text')]

    const { container } = render(<DiffDisplay spans={spans} />)

    const ins = container.querySelector('ins')
    expect(ins).not.toBeNull()
    expect(ins).toHaveTextContent('added text')
    expect(ins).toHaveClass('bg-status-done', 'text-status-done-foreground')
  })

  // #1738 WCAG 1.4.1: insert/delete must be distinguishable without relying on
  // color. Insertions get a leading "+" marker, deletions a leading "−" marker
  // (rendered via a ::before pseudo-element so they stay out of textContent and
  // the a11y tree — the <ins>/<del> tags already convey the semantics, and a
  // pseudo-element keeps the diff text clean for copy + assertions). Equal spans
  // carry no marker. jsdom can't compute ::before content, so we assert the
  // Tailwind `before:content-[…]` utility classes that produce the markers.
  it('renders non-color +/− affordance markers on insert/delete', () => {
    const spans: DiffSpan[] = [
      makeSpan('Delete', 'old'),
      makeSpan('Insert', 'new'),
      makeSpan('Equal', 'same'),
    ]

    const { container } = render(<DiffDisplay spans={spans} />)

    const del = container.querySelector('del')
    expect(del).not.toBeNull()
    expect(del?.className).toContain("before:content-['−']")
    // marker is pseudo-element-only: it must NOT pollute the diff text
    expect(del?.textContent).toBe('old')

    const ins = container.querySelector('ins')
    expect(ins).not.toBeNull()
    expect(ins?.className).toContain("before:content-['+']")
    expect(ins?.textContent).toBe('new')

    // Equal spans must not carry a marker class.
    const equalSpan = Array.from(container.querySelectorAll('p.diff-display > span')).find(
      (el) => el.textContent === 'same',
    )
    expect(equalSpan).toBeDefined()
    expect(equalSpan?.className ?? '').not.toContain('before:content')
  })

  it('renders Equal span as plain text', () => {
    const spans: DiffSpan[] = [makeSpan('Equal', 'unchanged')]

    const { container } = render(<DiffDisplay spans={spans} />)

    // Equal spans render as <span> inside the <p>
    const p = container.querySelector('p.diff-display')
    expect(p).not.toBeNull()
    const span = p?.querySelector('span')
    expect(span).not.toBeNull()
    expect(span).toHaveTextContent('unchanged')
  })

  it('renders mixed spans in order', () => {
    const spans: DiffSpan[] = [
      makeSpan('Delete', 'old'),
      makeSpan('Insert', 'new'),
      makeSpan('Equal', 'same'),
    ]

    const { container } = render(<DiffDisplay spans={spans} />)

    const p = container.querySelector('p.diff-display')
    expect(p).not.toBeNull()

    const children = Array.from((p as HTMLElement).children)
    expect(children).toHaveLength(3)

    expect(children[0]?.tagName).toBe('DEL')
    expect(children[0] as HTMLElement).toHaveTextContent('old')

    expect(children[1]?.tagName).toBe('INS')
    expect(children[1] as HTMLElement).toHaveTextContent('new')

    expect(children[2]?.tagName).toBe('SPAN')
    expect(children[2] as HTMLElement).toHaveTextContent('same')
  })

  it('handles very long text', () => {
    const longText = 'a'.repeat(10000)
    const spans: DiffSpan[] = [makeSpan('Equal', longText)]

    const { container } = render(<DiffDisplay spans={spans} />)

    const span = container.querySelector('p.diff-display span')
    expect(span).not.toBeNull()
    expect((span as HTMLElement).textContent).toHaveLength(10000)
  })

  it('handles empty string values', () => {
    const spans: DiffSpan[] = [
      makeSpan('Delete', ''),
      makeSpan('Insert', ''),
      makeSpan('Equal', ''),
    ]

    const { container } = render(<DiffDisplay spans={spans} />)

    const p = container.querySelector('p.diff-display')
    expect(p).not.toBeNull()

    const children = Array.from((p as HTMLElement).children)
    expect(children).toHaveLength(3)
    expect(children[0]?.tagName).toBe('DEL')
    expect(children[1]?.tagName).toBe('INS')
    expect(children[2]?.tagName).toBe('SPAN')
  })

  it('handles unicode characters', () => {
    const spans: DiffSpan[] = [
      makeSpan('Delete', '🔥 fire'),
      makeSpan('Insert', '日本語テスト'),
      makeSpan('Equal', '✅ done — «quoted»'),
    ]

    const { container } = render(<DiffDisplay spans={spans} />)

    // renderRichContent wraps text in elements; check textContent on diff elements
    const del = container.querySelector('del')
    expect(del).not.toBeNull()
    expect((del as Element).textContent).toContain('🔥 fire')

    const ins = container.querySelector('ins')
    expect(ins).not.toBeNull()
    expect((ins as Element).textContent).toContain('日本語テスト')

    // Equal spans are inside <span> within <p>
    const p = container.querySelector('p.diff-display')
    expect(p).not.toBeNull()
    expect((p as Element).textContent).toContain('✅ done — «quoted»')
  })

  it('has no a11y violations', async () => {
    const spans: DiffSpan[] = [
      makeSpan('Delete', 'removed'),
      makeSpan('Insert', 'added'),
      makeSpan('Equal', 'unchanged'),
    ]

    const { container } = render(<DiffDisplay spans={spans} />)

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // -- Rich content rendering ----------------------------------------

  it('renders diff spans through renderRichContent', () => {
    const spans: DiffSpan[] = [
      makeSpan('Equal', 'Check '),
      makeSpan('Delete', 'old text'),
      makeSpan('Insert', 'new text'),
    ]

    const { container } = render(<DiffDisplay spans={spans} />)

    const p = container.querySelector('p.diff-display')
    expect(p).not.toBeNull()
    // Content is rendered through renderRichContent but plain text still appears
    expect((p as Element).textContent).toContain('Check')
    expect((p as Element).textContent).toContain('old text')
    expect((p as Element).textContent).toContain('new text')
    // Diff semantics preserved
    expect((container.querySelector('del') as Element).textContent).toContain('old text')
    expect((container.querySelector('ins') as Element).textContent).toContain('new text')
  })

  // -- sub-fix 5: large-diff toggle --------------------------------
  describe(' large-diff toggle', () => {
    /** Build a span list that exceeds the LARGE_DIFF_THRESHOLD (500). */
    function makeLargeSpans(count: number): DiffSpan[] {
      return Array.from({ length: count }, (_, i) =>
        makeSpan(i % 3 === 0 ? 'Insert' : i % 3 === 1 ? 'Delete' : 'Equal', `tok${i}`),
      )
    }

    it('does not render the toggle for diffs below the threshold', () => {
      // 500 spans is the threshold; 500 should NOT trigger the toggle.
      const spans = makeLargeSpans(500)

      const { container } = render(<DiffDisplay spans={spans} />)

      expect(container.querySelector('[data-testid="diff-toggle-btn"]')).toBeNull()
      const p = container.querySelector('p.diff-display') as HTMLElement
      expect(p.children.length).toBe(500)
    })

    it('renders the Show full diff toggle when spans exceed the threshold', () => {
      const spans = makeLargeSpans(750)

      const { container } = render(<DiffDisplay spans={spans} />)

      const toggle = container.querySelector('[data-testid="diff-toggle-btn"]') as HTMLElement
      expect(toggle).toBeTruthy()
      expect(toggle.textContent).toMatch(/Show full diff/i)
      // Hidden count is total - visible (100 visible by default) = 650.
      expect(toggle.textContent).toContain('650')
    })

    it('default state shows only the first 100 spans when diff is large', () => {
      const spans = makeLargeSpans(750)

      const { container } = render(<DiffDisplay spans={spans} />)

      const p = container.querySelector('p.diff-display') as HTMLElement
      expect(p.children.length).toBe(100)
    })

    it('expanding the toggle reveals all spans and switches to Collapse label', async () => {
      const user = userEvent.setup()
      const spans = makeLargeSpans(750)

      const { container } = render(<DiffDisplay spans={spans} />)

      const toggle = container.querySelector('[data-testid="diff-toggle-btn"]') as HTMLElement
      expect(toggle.getAttribute('aria-expanded')).toBe('false')

      await user.click(toggle)

      const p = container.querySelector('p.diff-display') as HTMLElement
      expect(p.children.length).toBe(750)
      expect(toggle.getAttribute('aria-expanded')).toBe('true')
      expect(toggle.textContent).toMatch(/Collapse diff/i)

      // Re-collapse round-trips back to 100 visible.
      await user.click(toggle)
      const p2 = container.querySelector('p.diff-display') as HTMLElement
      expect(p2.children.length).toBe(100)
      expect(toggle.textContent).toMatch(/Show full diff/i)
    })

    it('hidden count in toggle label tracks span total', () => {
      // 501 spans → 100 visible, 401 hidden. Just over the threshold
      // exercises the i18n plural template's count interpolation.
      const spans = makeLargeSpans(501)

      const { container } = render(<DiffDisplay spans={spans} />)

      const toggle = container.querySelector('[data-testid="diff-toggle-btn"]') as HTMLElement
      expect(toggle.textContent).toContain('401')
    })
  })

  // -- sub-fix 1: hunk navigation -----------------------------------
  describe(' hunk navigation', () => {
    it('wraps the diff in a labelled region', () => {
      const spans: DiffSpan[] = [makeSpan('Equal', 'unchanged')]

      render(<DiffDisplay spans={spans} />)

      // The diff region is a labelled landmark via aria-label.
      expect(screen.getByRole('region', { name: /diff content/i })).toBeInTheDocument()
    })

    it('does not render hunk-nav buttons when there are no changes', () => {
      // All-Equal diff has no hunks — nav UI must not appear.
      const spans: DiffSpan[] = [makeSpan('Equal', 'a'), makeSpan('Equal', 'b')]

      render(<DiffDisplay spans={spans} />)

      expect(screen.queryByTestId('diff-prev-hunk-btn')).not.toBeInTheDocument()
      expect(screen.queryByTestId('diff-next-hunk-btn')).not.toBeInTheDocument()
    })

    it('renders prev/next buttons and a counter when at least one hunk exists', () => {
      const spans: DiffSpan[] = [
        makeSpan('Equal', 'a '),
        makeSpan('Insert', 'one'),
        makeSpan('Equal', ' b '),
        makeSpan('Delete', 'two'),
        makeSpan('Equal', ' c'),
      ]

      render(<DiffDisplay spans={spans} />)

      expect(screen.getByTestId('diff-prev-hunk-btn')).toBeInTheDocument()
      expect(screen.getByTestId('diff-next-hunk-btn')).toBeInTheDocument()
      // Two non-Equal runs → 2 hunks.
      expect(screen.getByTestId('diff-hunk-counter')).toHaveTextContent(/1\s+of\s+2\s+changes/i)
    })

    it('groups consecutive Insert/Delete spans into a single hunk', () => {
      // Insert directly followed by Delete (no Equal between) coalesces
      // into one hunk; the trailing Insert (after an Equal) is a second
      // hunk. Total: 2 hunks — proves the grouping logic without tripping
      // hide-nav-when-only-one-hunk rule.
      const spans: DiffSpan[] = [
        makeSpan('Equal', 'before '),
        makeSpan('Insert', 'inserted'),
        makeSpan('Delete', 'deleted'),
        makeSpan('Equal', ' middle '),
        makeSpan('Insert', 'tail'),
      ]

      render(<DiffDisplay spans={spans} />)

      expect(screen.getByTestId('diff-hunk-counter')).toHaveTextContent(/1\s+of\s+2\s+changes/i)
    })

    it('disables prev at first hunk and next at last hunk', async () => {
      const user = userEvent.setup()
      const spans: DiffSpan[] = [
        makeSpan('Equal', 'a '),
        makeSpan('Insert', 'one'),
        makeSpan('Equal', ' b '),
        makeSpan('Delete', 'two'),
        makeSpan('Equal', ' c'),
      ]

      render(<DiffDisplay spans={spans} />)

      const prev = screen.getByTestId('diff-prev-hunk-btn') as HTMLButtonElement
      const next = screen.getByTestId('diff-next-hunk-btn') as HTMLButtonElement

      // Initial: at first hunk → prev disabled, next enabled.
      expect(prev).toBeDisabled()
      expect(next).not.toBeDisabled()

      await user.click(next)

      // Now at last hunk → next disabled, prev enabled.
      expect(prev).not.toBeDisabled()
      expect(next).toBeDisabled()

      // Step back to first hunk.
      await user.click(prev)
      expect(prev).toBeDisabled()
      expect(next).not.toBeDisabled()
    })

    it('scrolls the active hunk into view when next/prev is clicked', async () => {
      const user = userEvent.setup()
      const scrollIntoViewSpy = vi
        .spyOn(HTMLElement.prototype, 'scrollIntoView')
        .mockImplementation(() => {})

      const spans: DiffSpan[] = [
        makeSpan('Equal', 'a '),
        makeSpan('Insert', 'one'),
        makeSpan('Equal', ' b '),
        makeSpan('Delete', 'two'),
        makeSpan('Equal', ' c'),
      ]

      render(<DiffDisplay spans={spans} />)

      await user.click(screen.getByTestId('diff-next-hunk-btn'))

      expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })

      scrollIntoViewSpy.mockRestore()
    })

    it('counter updates as the user steps through hunks', async () => {
      const user = userEvent.setup()
      const spans: DiffSpan[] = [
        makeSpan('Insert', 'one'),
        makeSpan('Equal', ' '),
        makeSpan('Delete', 'two'),
        makeSpan('Equal', ' '),
        makeSpan('Insert', 'three'),
      ]

      render(<DiffDisplay spans={spans} />)

      const counter = screen.getByTestId('diff-hunk-counter')
      expect(counter).toHaveTextContent(/1\s+of\s+3\s+changes/i)

      await user.click(screen.getByTestId('diff-next-hunk-btn'))
      expect(counter).toHaveTextContent(/2\s+of\s+3\s+changes/i)

      await user.click(screen.getByTestId('diff-next-hunk-btn'))
      expect(counter).toHaveTextContent(/3\s+of\s+3\s+changes/i)
    })

    it('hunk-nav region has no a11y violations', async () => {
      const spans: DiffSpan[] = [
        makeSpan('Equal', 'before '),
        makeSpan('Insert', 'changed'),
        makeSpan('Equal', ' after'),
      ]

      const { container } = render(<DiffDisplay spans={spans} />)

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })

    // Hunk-nav row must wrap on narrow viewports so long file
    //              paths / counter text don't overflow horizontally on phones.
    //              Needs ≥ 2 hunks for the nav to render at all
    // (hides nav for trivial diffs).
    it('hunk-nav row has flex-wrap', () => {
      const spans: DiffSpan[] = [
        makeSpan('Equal', 'before '),
        makeSpan('Insert', 'changed'),
        makeSpan('Equal', ' middle '),
        makeSpan('Delete', 'removed'),
        makeSpan('Equal', ' after'),
      ]

      const { container } = render(<DiffDisplay spans={spans} />)

      const nav = container.querySelector('.diff-hunk-nav')
      expect(nav).not.toBeNull()
      expect(nav?.className).toContain('flex-wrap')
    })

    // SR users navigating with prev/next must hear the
    // counter update. The counter span is wrapped in a polite live region
    // with aria-atomic so the whole "X of Y" string is re-announced on
    // every step, not just the changed digit.
    it('hunk counter has aria-live=polite and aria-atomic=true', () => {
      const spans: DiffSpan[] = [
        makeSpan('Equal', 'a '),
        makeSpan('Insert', 'one'),
        makeSpan('Equal', ' b '),
        makeSpan('Delete', 'two'),
        makeSpan('Equal', ' c'),
      ]

      render(<DiffDisplay spans={spans} />)

      const counter = screen.getByTestId('diff-hunk-counter')
      expect(counter).toHaveAttribute('aria-live', 'polite')
      expect(counter).toHaveAttribute('aria-atomic', 'true')
    })

    // -- Part A: visible / honest hunk-nav --------------------------

    it('active hunk receives data-hunk-active and a ring; previous active hunk loses it', async () => {
      const user = userEvent.setup()
      const spans: DiffSpan[] = [
        makeSpan('Equal', 'a '),
        makeSpan('Insert', 'one'), // hunk 0
        makeSpan('Equal', ' b '),
        makeSpan('Delete', 'two'), // hunk 1
        makeSpan('Equal', ' c'),
      ]

      const { container } = render(<DiffDisplay spans={spans} />)
      const ins = container.querySelector('ins') as HTMLElement
      const del = container.querySelector('del') as HTMLElement

      // Initially: hunk 0 (the <ins>) is active, hunk 1 (the <del>) is not.
      expect(ins.getAttribute('data-hunk-active')).toBe('true')
      expect(del.getAttribute('data-hunk-active')).toBeNull()
      expect(ins.className).toContain('ring-2')
      expect(del.className).not.toContain('ring-2')

      await user.click(screen.getByTestId('diff-next-hunk-btn'))

      // After Next: hunk 1 (<del>) is active, hunk 0 (<ins>) is not.
      expect(ins.getAttribute('data-hunk-active')).toBeNull()
      expect(del.getAttribute('data-hunk-active')).toBe('true')
      expect(ins.className).not.toContain('ring-2')
      expect(del.className).toContain('ring-2')
    })

    it('single-hunk diff renders no nav', () => {
      // Exactly one hunk — there is nothing to navigate, so the prev/next
      // buttons and the counter must all be hidden.
      const spans: DiffSpan[] = [
        makeSpan('Equal', 'before '),
        makeSpan('Insert', 'changed'),
        makeSpan('Equal', ' after'),
      ]

      render(<DiffDisplay spans={spans} />)

      expect(screen.queryByTestId('diff-prev-hunk-btn')).not.toBeInTheDocument()
      expect(screen.queryByTestId('diff-next-hunk-btn')).not.toBeInTheDocument()
      expect(screen.queryByTestId('diff-hunk-counter')).not.toBeInTheDocument()
    })

    it('scrollIntoView is NOT called when target is fully visible in scrollable ancestor', async () => {
      const user = userEvent.setup()
      const scrollSpy = vi
        .spyOn(HTMLElement.prototype, 'scrollIntoView')
        .mockImplementation(() => {})

      // Mark every ancestor as scrollable so `scrollParentAny` stops at the
      // first parent (the <p>).
      const computedSpy = vi.spyOn(window, 'getComputedStyle').mockReturnValue({
        overflow: 'visible',
        overflowY: 'auto',
        overflowX: 'visible',
      } as unknown as CSSStyleDeclaration)

      // target rect (ins/del) sits fully inside ancestor rect → in view.
      const targetRect = {
        top: 100,
        bottom: 120,
        left: 0,
        right: 100,
        width: 100,
        height: 20,
        x: 0,
        y: 100,
        toJSON: () => ({}),
      } as DOMRect
      const ancestorRect = {
        top: 0,
        bottom: 200,
        left: 0,
        right: 100,
        width: 100,
        height: 200,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect
      const rectSpy = vi
        .spyOn(Element.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: Element) {
          return this.tagName === 'INS' || this.tagName === 'DEL' ? targetRect : ancestorRect
        })

      const spans: DiffSpan[] = [
        makeSpan('Equal', 'a '),
        makeSpan('Insert', 'one'),
        makeSpan('Equal', ' b '),
        makeSpan('Delete', 'two'),
        makeSpan('Equal', ' c'),
      ]

      render(<DiffDisplay spans={spans} />)

      await user.click(screen.getByTestId('diff-next-hunk-btn'))

      expect(scrollSpy).not.toHaveBeenCalled()

      scrollSpy.mockRestore()
      computedSpy.mockRestore()
      rectSpy.mockRestore()
    })

    it('scrollIntoView IS called when target is below the scrollable ancestor', async () => {
      const user = userEvent.setup()
      const scrollSpy = vi
        .spyOn(HTMLElement.prototype, 'scrollIntoView')
        .mockImplementation(() => {})

      const computedSpy = vi.spyOn(window, 'getComputedStyle').mockReturnValue({
        overflow: 'visible',
        overflowY: 'auto',
        overflowX: 'visible',
      } as unknown as CSSStyleDeclaration)

      // target rect sits below the ancestor's bottom edge → offscreen.
      const targetRect = {
        top: 250,
        bottom: 270,
        left: 0,
        right: 100,
        width: 100,
        height: 20,
        x: 0,
        y: 250,
        toJSON: () => ({}),
      } as DOMRect
      const ancestorRect = {
        top: 0,
        bottom: 200,
        left: 0,
        right: 100,
        width: 100,
        height: 200,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect
      const rectSpy = vi
        .spyOn(Element.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: Element) {
          return this.tagName === 'INS' || this.tagName === 'DEL' ? targetRect : ancestorRect
        })

      const spans: DiffSpan[] = [
        makeSpan('Equal', 'a '),
        makeSpan('Insert', 'one'),
        makeSpan('Equal', ' b '),
        makeSpan('Delete', 'two'),
        makeSpan('Equal', ' c'),
      ]

      render(<DiffDisplay spans={spans} />)

      await user.click(screen.getByTestId('diff-next-hunk-btn'))

      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })

      scrollSpy.mockRestore()
      computedSpy.mockRestore()
      rectSpy.mockRestore()
    })
  })
})
