/**
 * Integration tests for `<SearchPanel>` toggles + history.
 *
 * Coverage:
 * - Clicking a toggle changes the IPC payload's `caseSensitive` /
 *   `wholeWord` / `isRegex` flag.
 * - Submitting a query pushes it onto the history store; the history
 *   dropdown surfaces it on a subsequent focus while the input is
 *   empty.
 * - Clicking a history entry refills the input + fires a search.
 * - Toggle state persists across re-mounts via localStorage.
 * - Backward-compat: a row carrying `match_offsets` renders highlight
 *   nodes.
 *
 * NB: these tests intentionally use synchronous `fireEvent` + form
 * submit (mirroring `SearchPanel.test.tsx`) because the debounce-
 * timer pattern doesn't play well with `userEvent` + `advanceTimersByTime`.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { emptyPage } from '@/__tests__/fixtures'
import {
  type CommandReturns,
  deferred,
  type TypedInvokeHandlers,
  mockInvokeCommands,
} from '@/__tests__/helpers/invoke'
import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'
import { SearchPanel } from '@/components/SearchPanel'
import { t } from '@/lib/i18n'
import { useNavigationStore } from '@/stores/navigation'
import { useSearchHistoryStore } from '@/stores/search-history'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

// Virtualized result listbox: render every row in jsdom
// (zero-height scroll container would otherwise window to zero rows) so the
// match-offset `<mark>` assertion below can find the rendered row.
vi.mock('@tanstack/react-virtual', () => mockReactVirtual())

const device = vi.hoisted(() => ({ touch: false, phone: false }))
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => device.touch }))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => device.phone }))

const mockResolvePageByAlias = vi.hoisted(() => vi.fn().mockResolvedValue(null))
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      resolvePageByAlias: (...args: unknown[]) =>
        mockResolvePageByAlias(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

const mockedInvoke = vi.mocked(invoke)

/**
 * Command-keyed `invoke`, with the search itself resolving empty by default.
 * Typing a `tag:` token also starts the input's debounced tag autocomplete,
 * which lands only if the test is still running when the timer fires.
 */
function stubInvoke(handlers: Readonly<TypedInvokeHandlers> = {}) {
  mockedInvoke.mockImplementation(
    mockInvokeCommands({
      search_blocks: () => emptyPage,
      list_tags_by_prefix: () => [],
      ...handlers,
    }),
  )
}

function typeAndSubmit(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } })
  const form = input.closest('form')
  if (form) fireEvent.submit(form)
}

function lastFilter(): Record<string, unknown> | null {
  const calls = mockedInvoke.mock.calls.filter((c) => c[0] === 'search_blocks')
  if (calls.length === 0) return null
  const last = calls.at(-1) as unknown as [string, { filter: Record<string, unknown> }]
  return last[1].filter
}

// The raw query string forwarded to `search_blocks`. In regex
// mode this must be the parsed free-text remainder (the regex pattern),
// NOT the full input including filter tokens like `tag:`.
function lastQuery(): string | null {
  const calls = mockedInvoke.mock.calls.filter((c) => c[0] === 'search_blocks')
  if (calls.length === 0) return null
  const last = calls.at(-1) as unknown as [string, { query: string }]
  return last[1].query
}

beforeEach(() => {
  vi.clearAllMocks()
  device.touch = false
  device.phone = false
  localStorage.clear()
  useSearchHistoryStore.setState({ bySpace: {} })
  useNavigationStore.setState({ currentView: 'search', selectedBlockId: null })
  useTabsStore.setState({ tabs: [{ id: '0', pageStack: [], label: '' }], activeTabIndex: 0 })
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
})

describe('SearchPanel toggles', () => {
  it('clicking the regex toggle threads `isRegex: true` into the IPC payload', async () => {
    stubInvoke()
    render(<SearchPanel />)

    const regexButton = screen.getByTestId('search-toggle-regex')
    fireEvent.click(regexButton)
    expect(regexButton).toHaveAttribute('aria-pressed', 'true')

    // Flipping regex mode swaps in the regex placeholder.
    const input = screen.getByPlaceholderText(t('search.searchPlaceholderRegex'))
    typeAndSubmit(input, '^TODO')

    await waitFor(() => {
      const filter = lastFilter()
      expect(filter).not.toBeNull()
      expect(filter?.['isRegex']).toBe(true)
      expect(filter?.['caseSensitive']).toBe(false)
      expect(filter?.['wholeWord']).toBe(false)
    })
  })

  // Regex mode is symmetric with non-regex mode: filter
  // tokens are parsed OUT of the input and applied as structural SQL
  // filters; only the remaining free text is the regex pattern.
  it('regex mode applies structural filters AND sends only the free text as the pattern', async () => {
    stubInvoke({
      list_all_tags_in_space: () => [
        { tag_id: 'TAG_WIP', name: 'wip', usage_count: 1, updated_at: '2025-01-01T00:00:00Z' },
      ],
    })
    render(<SearchPanel />)

    fireEvent.click(screen.getByTestId('search-toggle-regex'))

    const input = screen.getByPlaceholderText(t('search.searchPlaceholderRegex'))
    typeAndSubmit(input, 'tag:wip foo.*')

    // The tag name resolves asynchronously via `list_all_tags_in_space`;
    // wait until the resolved id reaches the IPC payload.
    await waitFor(() => {
      const filter = lastFilter()
      expect(filter?.['tagIds']).toEqual(['TAG_WIP'])
    })

    const filter = lastFilter()
    expect(filter?.['isRegex']).toBe(true)
    // The regex pattern is the free text only — `tag:wip` was stripped.
    expect(lastQuery()).toBe('foo.*')
  })

  it('regex mode still renders the tag chip parsed from the input', async () => {
    stubInvoke({
      list_all_tags_in_space: () => [
        { tag_id: 'TAG_WIP', name: 'wip', usage_count: 1, updated_at: '2025-01-01T00:00:00Z' },
      ],
    })
    render(<SearchPanel />)

    fireEvent.click(screen.getByTestId('search-toggle-regex'))

    const input = screen.getByPlaceholderText(t('search.searchPlaceholderRegex'))
    fireEvent.change(input, { target: { value: 'tag:wip foo.*' } })

    // Chips render from the live AST regardless of mode. The chip label
    // is the canonical token source (`tag:#wip`).
    await waitFor(() => {
      const chipBar = screen.getByTestId('filter-chip-bar')
      expect(within(chipBar).getByText('tag:#wip')).toBeInTheDocument()
    })
  })

  it('regex mode fires the IPC for a filter-only query (no free text)', async () => {
    stubInvoke({
      list_all_tags_in_space: () => [
        { tag_id: 'TAG_WIP', name: 'wip', usage_count: 1, updated_at: '2025-01-01T00:00:00Z' },
      ],
    })
    render(<SearchPanel />)

    fireEvent.click(screen.getByTestId('search-toggle-regex'))

    const input = screen.getByPlaceholderText(t('search.searchPlaceholderRegex'))
    typeAndSubmit(input, 'tag:wip')

    await waitFor(() => {
      expect(lastFilter()?.['tagIds']).toEqual(['TAG_WIP'])
    })
    // Free text is empty (only the filter token was typed), so the regex
    // pattern sent is '' — the filter travels via `tagIds`, not the pattern.
    expect(lastQuery()).toBe('')
  })

  it('clicking case-sensitive sends `caseSensitive: true`', async () => {
    stubInvoke()
    render(<SearchPanel />)
    fireEvent.click(screen.getByTestId('search-toggle-case-sensitive'))
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'Alpha')
    await waitFor(() => {
      expect(lastFilter()?.['caseSensitive']).toBe(true)
      expect(lastFilter()?.['isRegex']).toBe(false)
    })
  })

  it('clicking whole-word sends `wholeWord: true`', async () => {
    stubInvoke()
    render(<SearchPanel />)
    fireEvent.click(screen.getByTestId('search-toggle-whole-word'))
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'cat')
    await waitFor(() => {
      expect(lastFilter()?.['wholeWord']).toBe(true)
    })
  })

  it('persists toggle state in localStorage across re-renders', () => {
    stubInvoke()
    const { unmount } = render(<SearchPanel />)
    fireEvent.click(screen.getByTestId('search-toggle-whole-word'))
    expect(screen.getByTestId('search-toggle-whole-word')).toHaveAttribute('aria-pressed', 'true')
    unmount()
    render(<SearchPanel />)
    expect(screen.getByTestId('search-toggle-whole-word')).toHaveAttribute('aria-pressed', 'true')
  })

  // The default `useLocalStoragePreference` parse is a bare `as
  // SearchToggleState` cast; a persisted value with a wrong-typed field
  // (e.g. from a hand-edited devtools value, or a future schema change)
  // would otherwise flow straight through as if it were valid. `SearchPanel`
  // now supplies `validate` so a structurally-wrong stored value falls back
  // to the defaults instead of being trusted.
  it('falls back to default toggles when the persisted value has a wrong-typed field', () => {
    localStorage.setItem(
      'agaric:searchToggles:v1',
      JSON.stringify({ caseSensitive: 'yes', wholeWord: false, isRegex: false }),
    )
    stubInvoke()
    render(<SearchPanel />)
    expect(screen.getByTestId('search-toggle-case-sensitive')).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  })

  it('renders the toggle row as a named group', () => {
    render(<SearchPanel />)
    expect(screen.getByRole('group', { name: /Search modes/i })).toBeInTheDocument()
  })

  it('has no a11y violations on the toggle row', async () => {
    stubInvoke()
    const { container } = render(<SearchPanel />)
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})

// A visual + a11y cue that the input free-text is matched
// as a regular expression when regex mode is on.
describe('SearchPanel regex-mode input cue', () => {
  it('off by default: normal placeholder, no font-mono, no regex hint', () => {
    stubInvoke()
    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    expect(input).toBeInTheDocument()
    expect(input).not.toHaveClass('font-mono')
    expect(input).toHaveAttribute('aria-describedby', 'search-filter-hint')
    expect(screen.queryByText(t('search.regexModeHint'))).not.toBeInTheDocument()
  })

  it('on: regex placeholder + font-mono + aria-describedby wired to the sr-only hint', () => {
    stubInvoke()
    render(<SearchPanel />)

    fireEvent.click(screen.getByTestId('search-toggle-regex'))

    const input = screen.getByPlaceholderText(t('search.searchPlaceholderRegex'))
    expect(input).toHaveClass('font-mono')
    expect(input).toHaveAttribute('aria-describedby', 'search-filter-hint search-regex-hint')

    const hint = document.getElementById('search-regex-hint')
    expect(hint).not.toBeNull()
    expect(hint).toHaveClass('sr-only')
    expect(hint).toHaveTextContent(t('search.regexModeHint'))
  })

  it('has no a11y violations with the regex cue showing', async () => {
    stubInvoke()
    const { container } = render(<SearchPanel />)
    fireEvent.click(screen.getByTestId('search-toggle-regex'))
    // The describedby target must exist for the input that references it.
    expect(screen.getByPlaceholderText(t('search.searchPlaceholderRegex'))).toHaveAttribute(
      'aria-describedby',
      'search-filter-hint search-regex-hint',
    )
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('SearchPanel history', () => {
  it('submitting a query pushes it onto the per-space history store', async () => {
    stubInvoke()
    render(<SearchPanel />)
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'hello world')
    await waitFor(() => {
      const state = useSearchHistoryStore.getState()
      expect(state.bySpace['SPACE_TEST']).toEqual(['hello world'])
    })
  })

  it('focused-while-empty surfaces the history dropdown with stored entries', async () => {
    useSearchHistoryStore.setState({
      bySpace: { SPACE_TEST: ['recent A', 'recent B'] },
    })
    stubInvoke()
    render(<SearchPanel />)
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    fireEvent.focus(input)
    await waitFor(() => {
      expect(screen.getByTestId('search-history-dropdown')).toBeInTheDocument()
    })
    expect(screen.getByTestId('search-history-entry-0')).toHaveTextContent('recent A')
    expect(screen.getByTestId('search-history-entry-1')).toHaveTextContent('recent B')
  })

  it('typing hides the dropdown (input no longer empty)', async () => {
    useSearchHistoryStore.setState({ bySpace: { SPACE_TEST: ['alpha'] } })
    stubInvoke()
    render(<SearchPanel />)
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    fireEvent.focus(input)
    await waitFor(() => {
      expect(screen.queryByTestId('search-history-dropdown')).not.toBeNull()
    })
    fireEvent.change(input, { target: { value: 'x' } })
    await waitFor(() => {
      expect(screen.queryByTestId('search-history-dropdown')).toBeNull()
    })
  })

  it('clicking Clear history wipes the per-space MRU', async () => {
    useSearchHistoryStore.setState({ bySpace: { SPACE_TEST: ['alpha', 'beta'] } })
    stubInvoke()
    render(<SearchPanel />)
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    fireEvent.focus(input)
    await waitFor(() => expect(screen.getByTestId('search-history-clear')).toBeInTheDocument())
    fireEvent.click(screen.getByTestId('search-history-clear'))
    expect(useSearchHistoryStore.getState().bySpace['SPACE_TEST']).toEqual([])
  })
})

describe('SearchPanel match-offset rendering', () => {
  it('renders <mark> highlights from match_offsets when the backend provides them', async () => {
    stubInvoke({
      search_blocks: () => ({
        items: [
          {
            id: 'B1',
            block_type: 'content',
            content: 'TODO review Alpha cohort',
            parent_id: null,
            position: 1,
            deleted_at: null,
            todo_state: null,
            priority: null,
            due_date: null,
            scheduled_date: null,
            page_id: null,
            snippet: null,
            // "Alpha" lives at UTF-16 indices 12..17.
            match_offsets: [{ start: 12, end: 17 }],
          },
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
    })
    render(<SearchPanel />)
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'Alpha')
    await waitFor(() => {
      const marks = document.querySelectorAll('mark')
      expect(marks.length).toBeGreaterThan(0)
      expect(marks[0]?.textContent).toBe('Alpha')
    })
  })
})

describe('SearchPanel invalid-regex announcement', () => {
  it('does not double-announce: the status live region stays silent on an invalid regex', async () => {
    // The backend rejects an unparseable pattern with a structured
    // `InvalidRegex`-coded validation error; SearchPanel surfaces
    // the specific message inline in the header. The generic "Search
    // failed" status branch must NOT also fire (that would double-announce
    // to screen readers).
    stubInvoke({
      search_blocks: () =>
        Promise.reject({
          kind: 'validation',
          code: 'InvalidRegex',
          message: 'unclosed group at position 0',
        }),
    })
    render(<SearchPanel />)

    fireEvent.click(screen.getByTestId('search-toggle-regex'))
    const input = screen.getByPlaceholderText(t('search.searchPlaceholderRegex'))
    typeAndSubmit(input, '(')

    // The inline regex error owns the failure.
    await waitFor(() => {
      expect(screen.getByTestId('search-inline-error')).toBeInTheDocument()
    })
    expect(input).toHaveAccessibleDescription(
      expect.stringContaining(screen.getByTestId('search-inline-error').textContent ?? ''),
    )

    // The `role="status"` live region does NOT announce the generic error.
    const status = screen.getByTestId('search-results-status')
    expect(status).not.toHaveTextContent(t('search.statusError'))
    expect(within(status).queryByTestId('search-results-count')).toBeNull()
  })

  it('does NOT surface the inline regex alert for an `InvalidRegex`-coded error when regex mode is OFF', async () => {
    // Case-sensitive / whole-word mode builds a *literal*
    // match regex server-side; an oversized literal makes the backend reject
    // with an `InvalidRegex`-coded validation error even though the user
    // never enabled regex. The inline "invalid regex" alert must NOT fire in
    // that case — the failure falls through to the generic error body + status.
    stubInvoke({
      search_blocks: () =>
        Promise.reject({ kind: 'validation', code: 'InvalidRegex', message: 'pattern too large' }),
    })
    render(<SearchPanel />)

    // Regex toggle stays OFF (the default); use the case-sensitive toggle to
    // reflect the literal-match mode that triggers the backend rejection.
    const caseButton = screen.getByTestId('search-toggle-case-sensitive')
    fireEvent.click(caseButton)
    expect(caseButton).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('search-toggle-regex')).toHaveAttribute('aria-pressed', 'false')

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'a'.repeat(50))

    // The generic error body owns the failure...
    await waitFor(() => {
      expect(screen.getByTestId('search-error-state')).toBeInTheDocument()
    })
    // ...and the inline regex alert must never appear in non-regex mode.
    expect(screen.queryByTestId('search-inline-error')).toBeNull()
    // The status region announces the generic failure (not a double-suppress).
    expect(screen.getByTestId('search-results-status')).toHaveTextContent(t('search.statusError'))
  })

  it('still announces the generic failure for a non-regex backend error', async () => {
    // A plain backend error (no `InvalidRegex` code) must still light
    // Up the status region — only suppresses the regex case.
    stubInvoke({ search_blocks: () => Promise.reject(new Error('database is locked')) })
    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'hello')

    await waitFor(() => {
      const status = screen.getByTestId('search-results-status')
      expect(status).toHaveTextContent(t('search.statusError'))
    })
    expect(screen.queryByTestId('search-inline-error')).toBeNull()
  })

  it('has no a11y violations while showing an invalid-regex error', async () => {
    stubInvoke({
      search_blocks: () =>
        Promise.reject({
          kind: 'validation',
          code: 'InvalidRegex',
          message: 'unclosed group at position 0',
        }),
    })
    const { container } = render(<SearchPanel />)
    fireEvent.click(screen.getByTestId('search-toggle-regex'))
    const input = screen.getByPlaceholderText(t('search.searchPlaceholderRegex'))
    typeAndSubmit(input, '(')
    await waitFor(() => {
      expect(screen.getByTestId('search-inline-error')).toBeInTheDocument()
    })
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('SearchPanel history dropdown aria parity', () => {
  it('does not advertise a listbox when history is disabled+empty (no dangling aria-controls)', async () => {
    // Recording OFF + zero entries: the dropdown shell is still shown (so
    // the Enable toggle stays reachable) but it renders NO `role="listbox"`
    // element. The combobox must therefore NOT report itself expanded into
    // a listbox, and must not reference a non-existent `aria-controls` id.
    useSearchHistoryStore.setState({ bySpace: {}, historyEnabled: false })
    stubInvoke()
    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    fireEvent.focus(input)

    await waitFor(() => {
      expect(screen.getByTestId('search-history-dropdown')).toBeInTheDocument()
    })
    // No listbox is rendered in the empty case…
    expect(screen.queryByTestId('search-history-list')).toBeNull()
    // …so the combobox must not claim to be expanded/controlling one.
    expect(input).toHaveAttribute('aria-expanded', 'false')
    expect(input).not.toHaveAttribute('aria-controls')
  })

  it('advertises the history listbox when entries exist (aria-controls resolves)', async () => {
    // Recording OFF but with prior entries: the `role="listbox"` renders,
    // so the combobox is expanded and `aria-controls` must point at the
    // listbox element that actually exists in the DOM.
    useSearchHistoryStore.setState({
      bySpace: { SPACE_TEST: ['recent A', 'recent B'] },
      historyEnabled: false,
    })
    stubInvoke()
    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    fireEvent.focus(input)

    const listbox = await screen.findByTestId('search-history-list')
    expect(input).toHaveAttribute('aria-expanded', 'true')
    const controls = input.getAttribute('aria-controls')
    expect(controls).toBeTruthy()
    // The referenced id must resolve to the rendered listbox element.
    expect(listbox).toHaveAttribute('id', controls)
  })

  it('aria-expanded is false when the dropdown is not shown (focused but typing)', async () => {
    useSearchHistoryStore.setState({ bySpace: {}, historyEnabled: false })
    stubInvoke()
    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'x' } })

    await waitFor(() => {
      expect(screen.queryByTestId('search-history-dropdown')).toBeNull()
    })
    expect(input).toHaveAttribute('aria-expanded', 'false')
    expect(input).not.toHaveAttribute('aria-controls')
  })

  // ── #3315 item 1: regex-mode scan-window discoverability ──────────────────
  //
  // `regex_mode_query` post-filters only the newest `REGEX_PRE_FILTER_CAP`
  // structurally-filtered rows and then returns `has_more: false` with NO
  // cursor, so the panel hides Load-more and announces the truncated count as
  // the complete answer; when nothing in that window matches it rendered the
  // generic "No results found" empty state, telling the user the text is not in
  // their vault when it may simply be older than the scan window. The bound
  // itself is intentional and documented — the gap was that no frontend
  // affordance distinguished "no matches in the scan window" from "no matches
  // in the vault".

  it('#3315 item 1: regex mode shows a standing scan-scope notice', async () => {
    stubInvoke()
    render(<SearchPanel />)

    // No notice in plain FTS mode, even with a query in flight.
    const plainInput = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(plainInput, 'invoice')
    await waitFor(() => {
      expect(lastFilter()).not.toBeNull()
    })
    expect(screen.queryByTestId('search-regex-scope-notice')).toBeNull()

    fireEvent.click(screen.getByTestId('search-toggle-regex'))
    const regexInput = screen.getByPlaceholderText(t('search.searchPlaceholderRegex'))
    typeAndSubmit(regexInput, '^TODO.*invoice')

    const notice = await screen.findByTestId('search-regex-scope-notice')
    expect(notice).toHaveTextContent(t('search.regexScopeNotice'))
    // Announced, not merely decorative.
    expect(notice).toHaveRole('status')
  })

  it('#3315 item 1: an empty regex result set says the scan window was bounded', async () => {
    stubInvoke()
    render(<SearchPanel />)

    fireEvent.click(screen.getByTestId('search-toggle-regex'))
    const regexInput = screen.getByPlaceholderText(t('search.searchPlaceholderRegex'))
    typeAndSubmit(regexInput, '^TODO.*invoice')

    expect(await screen.findByText(t('search.noResultsRegexScope'))).toBeInTheDocument()
    // The generic copy — which asserts the text is not in the vault — must not
    // be what a regex user is shown.
    expect(screen.queryByText(t('search.noResultsFound'))).toBeNull()
  })

  it('#3315 item 1: the scan-scope notice is suppressed while the pattern is invalid', async () => {
    // Unterminated group — the backend rejects it with an `InvalidRegex`
    // validation error and the header renders that inline. There is no scan to
    // describe, so the scope notice must stay out of the way.
    stubInvoke({
      search_blocks: () =>
        Promise.reject({ kind: 'validation', code: 'InvalidRegex', message: 'unclosed group' }),
    })
    render(<SearchPanel />)

    fireEvent.click(screen.getByTestId('search-toggle-regex'))
    const regexInput = screen.getByPlaceholderText(t('search.searchPlaceholderRegex'))
    typeAndSubmit(regexInput, '([a-z')

    // The inline regex alert appears…
    await screen.findByTestId('search-inline-error')
    // …and the scope notice does not.
    expect(screen.queryByTestId('search-regex-scope-notice')).toBeNull()
  })
})

describe('SearchPanel on a phone', () => {
  it.each([
    ['a tablet', true, false],
    ['a narrow window with a mouse', false, true],
  ])('has the toggles in the row, not in a sheet, on %s', (_, touch, phone) => {
    device.touch = touch
    device.phone = phone
    stubInvoke()
    render(<SearchPanel />)
    expect(screen.getByTestId('search-toggle-row')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Search' })).toBeInTheDocument()
    expect(screen.queryByTestId('filters-button')).toBeNull()
  })

  it('says in the field that it loads, while the last results stay up', async () => {
    device.touch = true
    device.phone = true
    const invoice: CommandReturns['search_blocks']['items'][number] = {
      id: 'B_1',
      block_type: 'content',
      content: 'invoice',
      parent_id: null,
      page_id: null,
      position: 1,
      deleted_at: null,
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
    }
    const second = deferred<CommandReturns['search_blocks']>()
    stubInvoke({
      search_blocks: ({ query }) =>
        query === 'invoice' ? { ...emptyPage, items: [invoice] } : second.promise,
    })
    const { container } = render(<SearchPanel />)
    const field = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    const spinner = () =>
      field.closest('[data-slot="search-input"]')?.querySelector('[data-slot="spinner"]')
    typeAndSubmit(field, 'invoice')
    expect(await screen.findAllByRole('option')).toHaveLength(1)
    expect(spinner()).toBeNull()

    fireEvent.change(field, { target: { value: 'receipt' } })
    expect(screen.queryByText(t('search.typing'))).not.toBeInTheDocument()
    typeAndSubmit(field, 'receipt')
    await waitFor(() => expect(spinner()).toBeInTheDocument())
    expect(screen.getAllByRole('option')).toHaveLength(1)
    expect(await axe(container)).toHaveNoViolations()

    await act(async () => second.resolve(emptyPage))
    await waitFor(() => expect(spinner()).toBeNull())
  })

  it('has the match switches in the Filters sheet, which counts them with the filters', async () => {
    device.touch = true
    device.phone = true
    stubInvoke({ list_all_tags_in_space: () => [] })
    const { baseElement } = render(<SearchPanel />)
    // The keyboard's Enter submits.
    expect(screen.queryByRole('button', { name: 'Search' })).toBeNull()
    expect(screen.queryByTestId('search-toggle-row')).toBeNull()
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'invoice tag:#work')

    fireEvent.click(screen.getByRole('button', { name: 'Filters, 1 active' }))
    const sheet = within(screen.getByRole('dialog', { name: 'Filters' }))
    expect(sheet.getByText('tag:#work')).toBeInTheDocument()
    expect(sheet.getAllByRole('switch').map((el) => el.getAttribute('aria-label'))).toEqual([
      'Case-sensitive',
      'Whole word',
      'Regex',
    ])
    fireEvent.click(sheet.getByText('Whole word'))
    expect(sheet.getByRole('switch', { name: 'Whole word' })).toBeChecked()
    expect(screen.getByTestId('filters-button')).toHaveAccessibleName('Filters, 2 active')
    await waitFor(() => {
      expect(lastFilter()).toMatchObject({ caseSensitive: false, wholeWord: true, isRegex: false })
    })
    expect(await axe(baseElement)).toHaveNoViolations()
  })
})
