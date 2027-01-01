/**
 * Component-level tests for the InPageFind toolbar.
 *
 * Covers:
 *  - Toolbar visibility flips with the store's `open` flag.
 *  - Typing into the input drives the counter via the matcher.
 *  - Toggles (Search's `SearchToggleRow`) flip aria-pressed and affect counts.
 *  - Enter / Shift+Enter / F3 / Shift+F3 cycle matches.
 *  - Esc closes and restores focus.
 *  - Invalid regex surfaces inline error UX.
 *  - Counter has role=status + aria-live=polite (a11y).
 *  - vitest-axe finds zero violations on the rendered toolbar.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { InPageFind } from '@/components/query/InPageFind'
import { useInPageFindStore } from '@/stores/useInPageFindStore'

function resetStore(): void {
  useInPageFindStore.setState({
    open: false,
    query: '',
    toggles: { caseSensitive: false, wholeWord: false, isRegex: false },
    totalMatches: 0,
    currentIndex: -1,
    regexError: null,
    skippedLongNodes: 0,
    container: null,
    lastQuery: '',
  })
}

/** Open the toolbar from inside an `act` so React picks up the store update. */
function openToolbar(seed?: string): void {
  act(() => {
    useInPageFindStore.getState().open$(seed)
  })
}

let host: HTMLDivElement

beforeEach(() => {
  resetStore()
  // Provide a page-content host with several text nodes so the matcher
  // has something to find.
  host = document.createElement('div')
  host.innerHTML = `
    <section>alpha bravo charlie</section>
    <section>delta alpha echo</section>
    <section>foxtrot alpha alpha</section>
  `
  document.body.append(host)
  useInPageFindStore.getState().setContainer(host)
})

afterEach(() => {
  host.remove()
  resetStore()
})

describe('InPageFind — visibility', () => {
  it('renders nothing while the store is closed', () => {
    render(<InPageFind />)
    expect(screen.queryByTestId('in-page-find-toolbar')).toBeNull()
  })

  it('stays in the search sheet once the store is closed, for the sheet’s exit', () => {
    render(<InPageFind variant="embedded" />)
    expect(screen.getByTestId('in-page-find-toolbar')).toBeInTheDocument()
  })

  it('mounts when the store is opened', () => {
    render(<InPageFind />)
    openToolbar()
    expect(screen.getByTestId('in-page-find-toolbar')).toBeInTheDocument()
  })
})

describe('InPageFind — a finger on the page', () => {
  it('takes the focus off the field as it scrolls the page, not as it moves in the bar', async () => {
    render(<InPageFind />)
    openToolbar('alpha')
    const input = screen.getByTestId('in-page-find-input')
    fireEvent.touchMove(input)
    expect(input).toHaveFocus()
    fireEvent.touchMove(host)
    expect(input).not.toHaveFocus()
    await waitFor(() =>
      expect(screen.getByTestId('in-page-find-counter')).toHaveTextContent('1 of 4'),
    )
  })

  it('leaves the focus of a field in the page alone', () => {
    const field = document.createElement('textarea')
    host.append(field)
    render(<InPageFind />)
    openToolbar('alpha')
    act(() => field.focus())
    fireEvent.touchMove(host)
    expect(field).toHaveFocus()
  })
})

describe('InPageFind — typing drives the counter', () => {
  it('counts literal matches across multiple blocks', async () => {
    render(<InPageFind />)
    openToolbar()
    const input = await screen.findByTestId('in-page-find-input')
    await userEvent.type(input as HTMLInputElement, 'alpha')

    await waitFor(() => {
      const counter = screen.getByTestId('in-page-find-counter')
      expect(counter.textContent).toMatch(/of 4$/)
    })
  })

  it('clearing the query resets the counter to "0 of 0"', async () => {
    render(<InPageFind />)
    openToolbar('alpha')
    await waitFor(() => {
      expect(screen.getByTestId('in-page-find-counter').textContent).toMatch(/of 4$/)
    })
    const input = await screen.findByTestId('in-page-find-input')
    await userEvent.clear(input as HTMLInputElement)
    await waitFor(() => {
      expect(screen.getByTestId('in-page-find-counter').textContent).toBe('0 of 0')
    })
  })
})

describe('InPageFind — toggles', () => {
  it('Aa toggle narrows matches (case sensitive)', async () => {
    host.innerHTML = '<p>alpha Alpha ALPHA</p>'
    useInPageFindStore.getState().setContainer(host)

    render(<InPageFind />)
    openToolbar('Alpha')
    await waitFor(() => {
      // Case-insensitive default: 3 matches.
      expect(screen.getByTestId('in-page-find-counter').textContent).toMatch(/of 3$/)
    })

    const caseBtn = screen.getByTestId('search-toggle-case-sensitive')
    expect(caseBtn).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(caseBtn)
    expect(caseBtn).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => {
      expect(screen.getByTestId('in-page-find-counter').textContent).toMatch(/of 1$/)
    })
  })

  // Search's mode toggles, grouped apart from Replace.
  it('groups the mode toggles apart from Replace, as Search does', async () => {
    render(<InPageFind />)
    openToolbar('alpha')
    const group = await screen.findByRole('group', { name: 'Search modes' })
    expect(
      within(group)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Case-sensitive', 'Whole word', 'Regex'])
    expect(within(group).queryByTestId('in-page-find-toggle-replace')).toBeNull()
  })

  it('regex toggle activates regex mode + invalid pattern surfaces an inline error', async () => {
    render(<InPageFind />)
    openToolbar('[abc')

    const regexBtn = await screen.findByTestId('search-toggle-regex')
    await userEvent.click(regexBtn)
    expect(regexBtn).toHaveAttribute('aria-pressed', 'true')

    await waitFor(() => {
      const err = screen.getByTestId('in-page-find-error')
      expect(err).toBeInTheDocument()
      // The counter shows the em-dash placeholder while regex is invalid.
      expect(screen.getByTestId('in-page-find-counter').textContent).toBe('—')
    })
  })
})

describe('InPageFind — regexError render switches exhaustively over the union', () => {
  // The render maps each `FindRegexError` arm to its own user-facing string.
  // Drive the store's `regexError` directly (bypassing the matcher) so every
  // arm — including `tooSlow`, which only the walker driver can raise — is
  // asserted against its exact resolved text.
  it('tooLong arm renders the "too long" message', () => {
    render(<InPageFind />)
    openToolbar()
    act(() => {
      useInPageFindStore.setState({ regexError: { kind: 'tooLong' } })
    })
    expect(screen.getByTestId('in-page-find-error').textContent).toBe(
      'Pattern is too long (max 1 KB).',
    )
    expect(screen.getByTestId('in-page-find-counter').textContent).toBe('—')
  })

  it('tooSlow arm renders the "too slow" message', () => {
    render(<InPageFind />)
    openToolbar()
    act(() => {
      useInPageFindStore.setState({ regexError: { kind: 'tooSlow' } })
    })
    expect(screen.getByTestId('in-page-find-error').textContent).toBe(
      'Pattern is too slow — try a simpler expression.',
    )
    expect(screen.getByTestId('in-page-find-counter').textContent).toBe('—')
  })

  it('invalid arm renders the raw compile message verbatim', () => {
    render(<InPageFind />)
    openToolbar()
    act(() => {
      useInPageFindStore.setState({ regexError: { kind: 'invalid', message: 'boom' } })
    })
    expect(screen.getByTestId('in-page-find-error').textContent).toBe('Invalid regex: boom')
    expect(screen.getByTestId('in-page-find-input')).toHaveAccessibleDescription(
      'Invalid regex: boom',
    )
    expect(screen.getByTestId('in-page-find-counter').textContent).toBe('—')
  })
})

describe('InPageFind — navigation', () => {
  it('Enter advances to next; Shift+Enter goes back', async () => {
    render(<InPageFind />)
    openToolbar('alpha')
    await waitFor(() => {
      expect(screen.getByTestId('in-page-find-counter').textContent).toMatch(/^1 of 4$/)
    })
    const input = (await screen.findByTestId('in-page-find-input')) as HTMLInputElement
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(useInPageFindStore.getState().currentIndex).toBe(1)
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(useInPageFindStore.getState().currentIndex).toBe(0)
  })

  it('F3 / Shift+F3 cycle matches globally (not just from the input)', async () => {
    render(<InPageFind />)
    openToolbar('alpha')
    await waitFor(() => {
      expect(useInPageFindStore.getState().totalMatches).toBe(4)
    })
    fireEvent.keyDown(window, { key: 'F3' })
    expect(useInPageFindStore.getState().currentIndex).toBe(1)
    fireEvent.keyDown(window, { key: 'F3', shiftKey: true })
    expect(useInPageFindStore.getState().currentIndex).toBe(0)
  })
})

describe('InPageFind — chunked walk preserves navigation (#756)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('Enter mid-walk is not reset to match 0 by later chunks or completion', () => {
    // 60 text nodes > CHUNK_SIZE (50) forces a two-chunk walk with an
    // onProgress publish between chunks. Every node holds one match.
    host.innerHTML = Array.from({ length: 60 }, (_, i) => `<p>alpha ${i}</p>`).join('')
    useInPageFindStore.getState().setContainer(host)

    render(<InPageFind />)
    openToolbar('alpha')

    // Chunk 1 (nodes 0..49) → onProgress publishes the partial count and
    // the default starting index 0. `advanceTimersToNextTimer` fires only
    // the chunk-1 timer — chunk 2's nested setTimeout(0) stays pending.
    act(() => {
      vi.advanceTimersToNextTimer()
    })
    expect(useInPageFindStore.getState().totalMatches).toBe(50)
    expect(useInPageFindStore.getState().currentIndex).toBe(0)

    // User presses Enter while the walk is still running.
    const input = screen.getByTestId('in-page-find-input') as HTMLInputElement
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(useInPageFindStore.getState().currentIndex).toBe(1)

    // Chunk 2 completes the walk — the navigated position must survive
    // both the chunk's progress publish and onComplete.
    act(() => {
      vi.runAllTimers()
    })
    expect(useInPageFindStore.getState().totalMatches).toBe(60)
    expect(useInPageFindStore.getState().currentIndex).toBe(1)
  })

  it('a fresh walk still starts at the first match', () => {
    host.innerHTML = Array.from({ length: 60 }, (_, i) => `<p>alpha ${i}</p>`).join('')
    useInPageFindStore.getState().setContainer(host)

    render(<InPageFind />)
    openToolbar('alpha')
    act(() => {
      vi.runAllTimers()
    })
    // Navigate away, then change the query → the new walk resets to 0
    // even though the store still carried index 3 when it started.
    act(() => {
      useInPageFindStore.getState().next()
      useInPageFindStore.getState().next()
      useInPageFindStore.getState().next()
    })
    expect(useInPageFindStore.getState().currentIndex).toBe(3)
    act(() => {
      useInPageFindStore.getState().setQuery('alpha 1')
    })
    act(() => {
      vi.runAllTimers()
    })
    expect(useInPageFindStore.getState().totalMatches).toBe(11)
    expect(useInPageFindStore.getState().currentIndex).toBe(0)
  })
})

describe('InPageFind — close + a11y', () => {
  it('Esc closes the toolbar', async () => {
    render(<InPageFind />)
    openToolbar('alpha')
    const input = (await screen.findByTestId('in-page-find-input')) as HTMLInputElement
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(useInPageFindStore.getState().open).toBe(false)
  })

  it('close button closes the toolbar', async () => {
    render(<InPageFind />)
    openToolbar('alpha')
    const closeBtn = await screen.findByTestId('in-page-find-close')
    await userEvent.click(closeBtn)
    expect(useInPageFindStore.getState().open).toBe(false)
  })

  it('counter has role=status and aria-live=polite', () => {
    render(<InPageFind />)
    openToolbar()
    const counter = screen.getByTestId('in-page-find-counter')
    expect(counter).toHaveRole('status')
    expect(counter).toHaveAttribute('aria-live', 'polite')
  })

  it('passes a vitest-axe scan', async () => {
    const { container } = render(<InPageFind />)
    openToolbar('alpha')
    // Wait for the matcher to settle so the counter text is stable.
    await waitFor(() => {
      expect(screen.getByTestId('in-page-find-counter').textContent).toMatch(/of \d+/)
    })
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})

// Icon-only controls are IconButtons, so a press-and-hold names them on touch, and
// the binding sits in the tooltip after the name.
describe('InPageFind — icon button tooltips', () => {
  it.each([
    ['in-page-find-toggle-replace', 'Replace', 'Ctrl+H'],
    ['search-toggle-case-sensitive', 'Case-sensitive', null],
    ['search-toggle-whole-word', 'Whole word', null],
    ['search-toggle-regex', 'Regex', null],
    ['in-page-find-previous', 'Previous match', 'Shift+F3'],
    ['in-page-find-next', 'Next match', 'F3'],
    ['in-page-find-close', 'Close', 'Esc'],
  ])('%s shows %s and its shortcut on hover', async (testId, name, shortcut) => {
    const user = userEvent.setup()
    render(<InPageFind />)
    openToolbar('alpha')
    await waitFor(() => {
      expect(screen.getByTestId('in-page-find-counter').textContent).toMatch(/of 4$/)
    })
    const button = screen.getByTestId(testId)
    expect(button).toHaveAttribute('data-slot', 'icon-button')

    await user.hover(button)

    const tip = (await screen.findAllByRole('tooltip'))[0]
    expect(tip).toHaveTextContent(name)
    if (shortcut !== null) expect(tip).toHaveTextContent(shortcut)
  })
})
