/**
 * Tests for `SearchResultBlockRow` — the single search result row with
 * Snippet highlighting.
 *
 * Covers the row chrome (focus state, click handler, role=option,
 * loading spinner, badge for page/tag rows) plus the snippet fallback
 * for rows with no FTS snippet (page-name-only hits).
 *
 * The row is rendered as a `role="option"` `<li>` (not a `<button>`) so
 * the `<li>` can sit inside a `role="listbox"` without violating axe's
 * `nested-interactive` rule.
 */

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { SearchResultBlockRow } from '@/components/search/SearchResultBlockRow'
import type { SearchBlockRow as SearchBlockRowT } from '@/lib/bindings'
import { t } from '@/lib/i18n'

// The backend `snippet()` highlight sentinels (PUA U+E000 open /
// U+E001 close) that `SnippetHighlight` parses into `<mark>` nodes.
const OPEN = '\u{E000}'
const CLOSE = '\u{E001}'

function makeRow(overrides: Partial<SearchBlockRowT> = {}): SearchBlockRowT {
  return {
    id: 'BLK1',
    block_type: 'content',
    content: 'content text',
    parent_id: null,
    position: 0,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
    page_id: 'PAGE1',
    snippet: null,
    ...overrides,
  }
}

describe('SearchResultBlockRow', () => {
  it('renders a role=option <li> with the focus state applied', () => {
    render(
      <ul>
        <SearchResultBlockRow row={makeRow()} isFocused onClick={() => {}} />
      </ul>,
    )
    const option = screen.getByRole('option')
    expect(option).toHaveAttribute('aria-selected', 'true')
    expect(option.tagName).toBe('LI')
  })

  it('draws a task’s state, priority and dates as pictures, and redraws each one that changes', async () => {
    const draw = (over: Partial<SearchBlockRowT>) => (
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/no-noninteractive-element-to-interactive-role -- as in the axe case below
      <ul role="listbox" aria-label="results">
        <SearchResultBlockRow
          row={makeRow({
            todo_state: 'TODO',
            priority: '1',
            due_date: '2099-08-09',
            scheduled_date: '2099-07-01',
            ...over,
          })}
          isFocused={false}
          onClick={onClick}
        />
      </ul>
    )
    const onClick = vi.fn()
    const { container, rerender } = render(draw({}))
    const option = screen.getByRole('option', { name: /TODO.*content text.*P1.*Aug.*Jul/ })
    expect(option.querySelector('button')).toBeNull()
    expect(await axe(container)).toHaveNoViolations()

    // One field more each time, so only that one is new.
    const now: Partial<SearchBlockRowT> = { todo_state: 'DONE' }
    rerender(draw(now))
    expect(screen.getByTestId('task-checkbox-done')).toBeInTheDocument()
    now.priority = '3'
    rerender(draw(now))
    expect(option).toHaveTextContent('P3')
    now.due_date = '2099-09-09'
    rerender(draw(now))
    expect(option).toHaveTextContent('Sep 9')
    now.scheduled_date = '2099-10-10'
    rerender(draw(now))
    expect(option).toHaveTextContent('Oct 10')
  })

  it('draws no checkbox for a block that is no task', () => {
    render(
      <ul>
        <SearchResultBlockRow row={makeRow()} isFocused={false} onClick={() => {}} />
      </ul>,
    )
    expect(screen.getByRole('option').querySelector('.task-checkbox')).toBeNull()
  })

  it('renders the snippet with highlights when `row.snippet` is set', () => {
    render(
      <ul>
        <SearchResultBlockRow
          row={makeRow({ snippet: `hello ${OPEN}alpha${CLOSE} world` })}
          isFocused={false}
          onClick={() => {}}
        />
      </ul>,
    )
    const marks = document.querySelectorAll('mark.search-result-mark')
    expect(marks).toHaveLength(1)
    expect(marks[0]?.textContent).toBe('alpha')
  })

  // The offset-driven highlight (page-content rows carrying
  // `match_offsets`) must use the SAME `.search-result-mark` treatment as
  // the FTS `snippet` path (`SnippetHighlight`), so two search-result rows
  // in one listbox read as one colour. It previously rendered a hand-coded
  // `bg-yellow-200/70 dark:bg-yellow-500/30`, diverging from the accent
  // snippet highlight.
  it('renders offset highlights with the shared `.search-result-mark` class', () => {
    render(
      <ul>
        <SearchResultBlockRow
          row={makeRow({
            content: 'hello alpha world',
            match_offsets: [{ start: 6, end: 11 }],
          })}
          isFocused={false}
          onClick={() => {}}
        />
      </ul>,
    )
    const marks = document.querySelectorAll('mark.search-result-mark')
    expect(marks).toHaveLength(1)
    expect(marks[0]?.textContent).toBe('alpha')
    // The diverging yellow literal must be gone.
    expect(document.querySelector('mark.bg-yellow-200\\/70')).toBeNull()
  })

  it('uses the same highlight class for offset rows and snippet rows', () => {
    const { rerender } = render(
      <ul>
        <SearchResultBlockRow
          row={makeRow({ snippet: `hello ${OPEN}alpha${CLOSE} world` })}
          isFocused={false}
          onClick={() => {}}
        />
      </ul>,
    )
    const snippetMarkClass = document.querySelector('mark')?.className
    expect(snippetMarkClass).toBe('search-result-mark')

    rerender(
      <ul>
        <SearchResultBlockRow
          row={makeRow({
            snippet: null,
            content: 'hello alpha world',
            match_offsets: [{ start: 6, end: 11 }],
          })}
          isFocused={false}
          onClick={() => {}}
        />
      </ul>,
    )
    const offsetMarkClass = document.querySelector('mark')?.className
    expect(offsetMarkClass).toBe(snippetMarkClass)
  })

  it('has no axe violations when rendering offset highlights', async () => {
    const { container } = render(
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/no-noninteractive-element-to-interactive-role -- mirror the production listbox so the `role="option"` row has a valid parent for axe; a native <select>/<datalist> can't host the rich row content.
      <ul role="listbox" aria-label="results">
        <SearchResultBlockRow
          row={makeRow({
            content: 'hello alpha world',
            match_offsets: [{ start: 6, end: 11 }],
          })}
          isFocused={false}
          onClick={() => {}}
          id="search-result-BLK1"
        />
      </ul>,
    )
    expect(await axe(container)).toHaveNoViolations()
  })

  it('falls back to `row.content` when `snippet` is null', () => {
    render(
      <ul>
        <SearchResultBlockRow
          row={makeRow({ snippet: null, content: 'literal content' })}
          isFocused={false}
          onClick={() => {}}
        />
      </ul>,
    )
    expect(screen.getByText('literal content')).toBeInTheDocument()
    // No mark elements when there's no snippet.
    expect(document.querySelector('mark')).toBeNull()
  })

  // A filter-only search sends neither a snippet nor match offsets.
  it.each([
    ['**Audit** every *screen*', 'Audit every screen'],
    [
      '| Screen | Status |\n| --- | --- |\n| Journal | Reviewed |',
      'Screen Status Journal Reviewed',
    ],
  ])('shows a row without a snippet as its text, not its Markdown: %j', (content, shown) => {
    render(
      <ul>
        <SearchResultBlockRow
          row={makeRow({ snippet: null, content })}
          isFocused={false}
          onClick={() => {}}
        />
      </ul>,
    )
    expect(screen.getByRole('option')).toHaveTextContent(new RegExp(`^${shown}$`))
  })

  it.each([null, ''])('says that a row with the text %j is empty', (content) => {
    render(
      <ul>
        <SearchResultBlockRow row={makeRow({ content })} isFocused={false} onClick={() => {}} />
      </ul>,
    )
    expect(screen.getByRole('option')).toHaveTextContent(t('common.empty'))
  })

  it('draws a link as text, since the row is what is pressed', () => {
    render(
      <ul>
        <SearchResultBlockRow
          row={makeRow({ content: 'see [[01HZ0000000000000000000001]]' })}
          isFocused={false}
          onClick={() => {}}
        />
      </ul>,
    )
    expect(screen.getByTestId('block-link-chip')).not.toHaveAttribute('tabindex')
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('invokes onClick when the row is clicked', () => {
    const onClick = vi.fn()
    render(
      <ul>
        <SearchResultBlockRow row={makeRow()} isFocused={false} onClick={onClick} />
      </ul>,
    )
    fireEvent.click(screen.getByRole('option'))
    expect(onClick).toHaveBeenCalledOnce()
  })

  // Phase 3.U3 — the Enter/Space row-level keyDown handler was
  // dead code: the row has `tabIndex={-1}` so nothing in real usage
  // (including ARIA combobox patterns with aria-activedescendant) ever
  // focuses it, meaning the keydown event never fires through the row.
  // Enter/Space activation in production lives on the parent combobox
  // input, which dispatches to the active descendant by id. These two
  // tests exercised the removed handler via `fireEvent.keyDown` which
  // bypasses the focus prerequisite — green tests over dead code. The
  // click path below is the row's actual public contract.

  it('does not invoke onClick when `loading` is true', () => {
    const onClick = vi.fn()
    render(
      <ul>
        <SearchResultBlockRow row={makeRow()} isFocused={false} onClick={onClick} loading />
      </ul>,
    )
    const option = screen.getByRole('option')
    expect(option).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(option)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('shows a Badge for page-typed rows', () => {
    render(
      <ul>
        <SearchResultBlockRow
          row={makeRow({ block_type: 'page' })}
          isFocused={false}
          onClick={() => {}}
        />
      </ul>,
    )
    expect(screen.getByText('page')).toBeInTheDocument()
  })

  it('shows a Badge for tag-typed rows', () => {
    render(
      <ul>
        <SearchResultBlockRow
          row={makeRow({ block_type: 'tag' })}
          isFocused={false}
          onClick={() => {}}
        />
      </ul>,
    )
    expect(screen.getByText('tag')).toBeInTheDocument()
  })

  it('threads the DOM `id` for `aria-activedescendant` plumbing', () => {
    render(
      <ul>
        <SearchResultBlockRow
          row={makeRow()}
          isFocused={false}
          onClick={() => {}}
          id="search-result-BLK1"
        />
      </ul>,
    )
    const option = screen.getByRole('option')
    expect(option).toHaveAttribute('id', 'search-result-BLK1')
  })
})
