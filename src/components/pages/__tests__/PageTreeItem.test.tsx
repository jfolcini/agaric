/**
 * Tests for PageTreeItem component.
 *
 * Validates:
 *  - Renders leaf page with its name
 *  - Click on leaf triggers onNavigate
 *  - Renders namespace folder with chevron and children
 *  - Expand/collapse toggles children visibility
 *  - Renders hybrid node (page + namespace)
 *  - Create-under button calls onCreateUnder
 *  - a11y compliance
 */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { PageTreeItem } from '@/components/pages/PageTreeItem'
import type { PageTreeNode } from '@/lib/page-tree'

beforeEach(() => {
  vi.clearAllMocks()
})

/** Helper: create a leaf node (page with no children). */
function makeLeaf(name: string, fullPath: string, pageId: string): PageTreeNode {
  return { name, fullPath, pageId, children: [] }
}

/** Helper: create a namespace node (no pageId, with children). */
function makeNamespace(name: string, fullPath: string, children: PageTreeNode[]): PageTreeNode {
  return { name, fullPath, children }
}

/** Helper: create a hybrid node (has pageId and children). */
function makeHybrid(
  name: string,
  fullPath: string,
  pageId: string,
  children: PageTreeNode[],
): PageTreeNode {
  return { name, fullPath, pageId, children }
}

const defaultProps = {
  depth: 0,
  onNavigate: vi.fn(),
  onCreateUnder: vi.fn(),
}

describe('PageTreeItem', () => {
  it('indents each level by one step more', () => {
    const leaf = makeLeaf('Tasks', 'work/home/Tasks', 'P1')
    const node = makeNamespace('work', 'work', [makeNamespace('home', 'work/home', [leaf])])
    render(<PageTreeItem node={node} {...defaultProps} />)
    const indent = (name: string) =>
      getComputedStyle(screen.getByText(name).closest('.group') as HTMLElement).paddingLeft
    expect(['work', 'home', 'Tasks'].map(indent)).toEqual(['0px', '16px', '32px'])
  })

  it('gives a chevron of its own only to a page that is a folder too', () => {
    const leaf = makeLeaf('Tasks', 'work/Tasks', 'P1')
    const { rerender } = render(<PageTreeItem node={leaf} {...defaultProps} />)
    const chevron = () => screen.queryByRole('button', { name: /^Pages in/ })
    expect(chevron()).toBeNull()
    rerender(<PageTreeItem node={makeNamespace('work', 'work', [leaf])} {...defaultProps} />)
    expect(chevron()).toBeNull()
    rerender(<PageTreeItem node={makeHybrid('work', 'work', 'P2', [leaf])} {...defaultProps} />)
    expect(chevron()).toBeInTheDocument()
  })

  it('tells only a page whose title another one has too apart, by its place', () => {
    const leaf = makeLeaf('Tasks', 'Tasks', '01HZ0000000000000000000001')
    const { container, rerender } = render(<PageTreeItem node={leaf} {...defaultProps} />)
    const plain = container.textContent
    expect(plain).toBe('Tasks')
    rerender(<PageTreeItem node={{ ...leaf, duplicateTitle: true }} {...defaultProps} />)
    expect(container.textContent).not.toBe(plain)
  })

  describe('leaf node', () => {
    it('renders the page name', () => {
      const node = makeLeaf('My Page', 'My Page', 'P1')
      render(<PageTreeItem node={node} {...defaultProps} />)

      expect(screen.getByText('My Page')).toBeInTheDocument()
    })

    it('calls onNavigate with pageId and fullPath on click', async () => {
      const user = userEvent.setup()
      const onNavigate = vi.fn()
      const node = makeLeaf('My Page', 'work/My Page', 'P1')
      render(<PageTreeItem node={node} {...defaultProps} onNavigate={onNavigate} />)

      await user.click(screen.getByText('My Page'))
      expect(onNavigate).toHaveBeenCalledWith('P1', 'work/My Page')
    })
  })

  describe('namespace folder', () => {
    it('renders namespace name and children', () => {
      const child = makeLeaf('child-page', 'ns/child-page', 'P1')
      const node = makeNamespace('ns', 'ns', [child])
      render(<PageTreeItem node={node} {...defaultProps} />)

      expect(screen.getByText('ns')).toBeInTheDocument()
      // Children are visible by default (expanded = true)
      expect(screen.getByText('child-page')).toBeInTheDocument()
    })

    it('collapses children when namespace button is clicked', async () => {
      const user = userEvent.setup()
      const child = makeLeaf('child-page', 'ns/child-page', 'P1')
      const node = makeNamespace('ns', 'ns', [child])
      render(<PageTreeItem node={node} {...defaultProps} />)

      const folder = screen.getByRole('button', { name: 'ns' })
      expect(folder).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getByText('child-page')).toBeInTheDocument()

      await user.click(folder)
      expect(folder).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByText('child-page')).not.toBeInTheDocument()

      await user.click(folder)
      expect(screen.getByText('child-page')).toBeInTheDocument()
    })

    it('shows create-under button', () => {
      const child = makeLeaf('child', 'ns/child', 'P1')
      const node = makeNamespace('ns', 'ns', [child])
      render(<PageTreeItem node={node} {...defaultProps} />)

      expect(screen.getByRole('button', { name: /Create page under ns/ })).toBeInTheDocument()
    })

    it('calls onCreateUnder when create button is clicked', async () => {
      const user = userEvent.setup()
      const onCreateUnder = vi.fn()
      const child = makeLeaf('child', 'ns/child', 'P1')
      const node = makeNamespace('ns', 'ns', [child])
      render(<PageTreeItem node={node} {...defaultProps} onCreateUnder={onCreateUnder} />)

      await user.click(screen.getByRole('button', { name: /Create page under ns/ }))
      expect(onCreateUnder).toHaveBeenCalledWith('ns')
    })
  })

  describe('hybrid node (page + namespace)', () => {
    it('renders name and children', () => {
      const child = makeLeaf('sub-page', 'work/sub-page', 'P2')
      const node = makeHybrid('work', 'work', 'P1', [child])
      render(<PageTreeItem node={node} {...defaultProps} />)

      expect(screen.getByText('work')).toBeInTheDocument()
      expect(screen.getByText('sub-page')).toBeInTheDocument()
    })

    it('navigates to page when name is clicked', async () => {
      const user = userEvent.setup()
      const onNavigate = vi.fn()
      const child = makeLeaf('sub-page', 'work/sub-page', 'P2')
      const node = makeHybrid('work', 'work', 'P1', [child])
      render(<PageTreeItem node={node} {...defaultProps} onNavigate={onNavigate} />)

      await user.click(screen.getByText('work'))
      expect(onNavigate).toHaveBeenCalledWith('P1', 'work')
    })

    it('toggles children via chevron button', async () => {
      const user = userEvent.setup()
      const child = makeLeaf('sub-page', 'work/sub-page', 'P2')
      const node = makeHybrid('work', 'work', 'P1', [child])
      render(<PageTreeItem node={node} {...defaultProps} />)

      const chevron = screen.getByRole('button', { name: 'Pages in work' })
      expect(chevron).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getByText('sub-page')).toBeInTheDocument()

      await user.click(chevron)
      expect(chevron).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByText('sub-page')).not.toBeInTheDocument()
    })
  })

  // ── #4709 — duplicate titles ─────────────────────────────────────────
  describe('duplicate-title siblings', () => {
    /**
     * `buildPageTree` emits a real sibling node per colliding page, and
     * they share a `fullPath`. The children must key off `nodeKey`, or
     * React collapses the two rows onto one key.
     */
    function duplicatePair(parent: string): PageTreeNode[] {
      return [
        {
          name: 'dup',
          fullPath: `${parent}/dup`,
          pageId: 'D1',
          duplicateTitle: true,
          children: [],
        },
        {
          name: 'dup',
          fullPath: `${parent}/dup`,
          pageId: 'D2',
          nodeKey: `${parent}/dup#D2`,
          duplicateTitle: true,
          children: [],
        },
      ]
    }

    /** Collect React's "same key" console warnings raised by `render`. */
    function renderCapturingKeyWarnings(node: PageTreeNode): string[] {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        render(<PageTreeItem node={node} {...defaultProps} />)
        return spy.mock.calls
          .map((args) => String(args[0]))
          .filter((msg) => msg.includes('same key'))
      } finally {
        spy.mockRestore()
      }
    }

    it('renders both children of a NAMESPACE parent without a key collision', () => {
      const node = makeNamespace('ns', 'ns', duplicatePair('ns'))
      const warnings = renderCapturingKeyWarnings(node)
      expect(screen.getAllByText('dup')).toHaveLength(2)
      expect(warnings).toEqual([])
    })

    it('renders both children of a HYBRID parent without a key collision', () => {
      // Symmetric to the namespace case above. `DevEx/workstations` on
      // the reporting vault is exactly this: a real page that also
      // parents others, one of whose children has a duplicate title.
      const node = makeHybrid('work', 'work', 'P1', duplicatePair('work'))
      const warnings = renderCapturingKeyWarnings(node)
      expect(screen.getAllByText('dup')).toHaveLength(2)
      expect(warnings).toEqual([])
    })
  })

  it('cuts a long leaf or hybrid name with the hover kept for when it is cut (#6895)', () => {
    const leaf = makeLeaf('A long leaf name', 'Work/A long leaf name', 'P1')
    const { unmount } = render(<PageTreeItem node={leaf} {...defaultProps} />)
    expect(
      screen.getByText('A long leaf name').closest('[data-slot="truncated-text"]'),
    ).not.toBeNull()
    unmount()

    const hybrid = makeHybrid('A long hybrid name', 'A long hybrid name', 'P2', [
      makeLeaf('child', 'A long hybrid name/child', 'P3'),
    ])
    render(<PageTreeItem node={hybrid} {...defaultProps} />)
    expect(
      screen.getByText('A long hybrid name').closest('[data-slot="truncated-text"]'),
    ).not.toBeNull()
  })

  it('has no a11y violations for leaf node', async () => {
    const node = makeLeaf('Accessible Page', 'Accessible Page', 'P1')
    const { container } = render(<PageTreeItem node={node} {...defaultProps} />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations for namespace node', async () => {
    const child = makeLeaf('child', 'ns/child', 'P1')
    const node = makeNamespace('ns', 'ns', [child])
    const { container } = render(<PageTreeItem node={node} {...defaultProps} />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  describe('touch-target classes on Plus buttons', () => {
    const touchClasses = [
      'focus-ring-visible',
      'coarse:h-(--touch-target)',
      'coarse:w-(--touch-target)',
      'active:bg-accent',
      'active:scale-95',
    ]

    it('namespace Plus button has touch-target classes', () => {
      const child = makeLeaf('child', 'ns/child', 'P1')
      const node = makeNamespace('ns', 'ns', [child])
      render(<PageTreeItem node={node} {...defaultProps} />)

      const btn = screen.getByRole('button', { name: /Create page under ns/ })
      for (const cls of touchClasses) {
        expect(btn.className).toContain(cls)
      }
    })

    it('hybrid Plus button has touch-target classes', () => {
      const child = makeLeaf('sub', 'work/sub', 'P2')
      const node = makeHybrid('work', 'work', 'P1', [child])
      render(<PageTreeItem node={node} {...defaultProps} />)

      const btn = screen.getByRole('button', { name: /Create page under work/ })
      for (const cls of touchClasses) {
        expect(btn.className).toContain(cls)
      }
    })
  })

  describe('Plus buttons are visible on desktop without hover', () => {
    it('namespace Plus button is not hidden behind opacity-0/group-hover', () => {
      const child = makeLeaf('child', 'ns/child', 'P1')
      const node = makeNamespace('ns', 'ns', [child])
      render(<PageTreeItem node={node} {...defaultProps} />)

      const btn = screen.getByRole('button', { name: /Create page under ns/ })
      expect(btn.className).not.toContain('opacity-0')
      expect(btn.className).not.toContain('group-hover:opacity-100')
    })

    it('hybrid Plus button is not hidden behind opacity-0/group-hover', () => {
      const child = makeLeaf('sub', 'work/sub', 'P2')
      const node = makeHybrid('work', 'work', 'P1', [child])
      render(<PageTreeItem node={node} {...defaultProps} />)

      const btn = screen.getByRole('button', { name: /Create page under work/ })
      expect(btn.className).not.toContain('opacity-0')
      expect(btn.className).not.toContain('group-hover:opacity-100')
    })
  })

  describe('focus-visible ring + aria-labels on hand-rolled buttons', () => {
    const ringClasses = ['focus-ring-visible']

    it('leaf page button has focus-visible ring tokens', () => {
      const node = makeLeaf('Leaf Page', 'Leaf Page', 'P1')
      const { container } = render(<PageTreeItem node={node} {...defaultProps} />)

      // The leaf navigation button is the first <button> child
      const leafBtn = container.querySelector('button')
      if (leafBtn === null) throw new Error('expected leaf button to render')
      for (const cls of ringClasses) {
        expect(leafBtn.className).toContain(cls)
      }
    })

    it('namespace toggle has focus-visible ring tokens', () => {
      const child = makeLeaf('child', 'ns/child', 'P1')
      const node = makeNamespace('ns', 'ns', [child])
      render(<PageTreeItem node={node} {...defaultProps} />)

      const toggle = screen.getByRole('button', { name: 'ns' })
      expect(toggle).toBeInTheDocument()
      for (const cls of ringClasses) {
        expect(toggle.className).toContain(cls)
      }
    })

    it('hybrid toggle has aria-label and focus-visible ring tokens', () => {
      const child = makeLeaf('sub', 'work/sub', 'P2')
      const node = makeHybrid('work', 'work', 'P1', [child])
      render(<PageTreeItem node={node} {...defaultProps} />)

      const toggle = screen.getByRole('button', { name: 'Pages in work' })
      expect(toggle).toBeInTheDocument()
      for (const cls of ringClasses) {
        expect(toggle.className).toContain(cls)
      }
    })

    it('hybrid name button has focus-visible ring tokens', () => {
      const child = makeLeaf('sub', 'work/sub', 'P2')
      const node = makeHybrid('work', 'work', 'P1', [child])
      render(<PageTreeItem node={node} {...defaultProps} />)

      // The hybrid name button has the page name as text
      const nameBtn = screen.getByText('work').closest('button') as HTMLElement
      for (const cls of ringClasses) {
        expect(nameBtn.className).toContain(cls)
      }
    })
  })
})
