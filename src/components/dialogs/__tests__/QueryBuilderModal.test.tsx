/**
 * Tests for QueryBuilderModal.
 *
 * Validates:
 *  - Renders 3 query type buttons
 *  - Tag form shown by default
 *  - Switching to property shows property fields
 *  - Switching to backlinks shows the target page picker
 *  - Generates tag expression
 *  - Generates property expression with operator
 *  - Generates backlinks expression from the picked page's id
 *  - "table:true" appended when checkbox checked
 *  - Insert button disabled when required fields empty
 *  - Insert button calls onSave with expression
 *  - Parses initialExpression to populate form (tag)
 *  - Parses initialExpression to populate form (property with operator)
 *  - Expression preview shows generated syntax
 *  - Parses initialExpression to populate form (backlinks, shown by title)
 *  - Parses initialExpression with table:true flag
 *  - Parses initialExpression with gte operator and value
 *  - Parses initialExpression with property key only (no value or operator)
 *  - Disables Insert button when property key is empty
 *  - a11y audit
 */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makePageHeading } from '@/__tests__/fixtures'
import { QueryBuilderModal } from '@/components/dialogs/QueryBuilderModal'
import { useIsMobile } from '@/hooks/useIsMobile'
import { decodeInlineQueryPayload, encodeInlineQueryPayload } from '@/lib/inline-query-spec'
import { keyFor, useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

// Radix Select is mocked globally via the shared mock in src/test-setup.ts
// (see src/__tests__/mocks/ui-select.tsx).

// The dialog swaps to a bottom Sheet via `useDialogOrSheet` (#2665) when
// `useIsMobile()` is true. Mock the hook so each test can pin the
// viewport-state boolean.
vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(() => false),
}))

const mockedInvoke = vi.mocked(invoke)
const mockedUseIsMobile = vi.mocked(useIsMobile)

const ROADMAP_ID = '01HZ00000000000000ROADMAP0'

describe('QueryBuilderModal', () => {
  const defaultProps = {
    open: true,
    onOpenChange: vi.fn(),
    onSave: vi.fn(),
  }

  beforeEach(() => {
    vi.clearAllMocks()
    // The known keys are the active space's definitions (#5841).
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    // The boot preload caches the active space's page titles.
    useResolveStore.setState({
      cache: new Map([
        [keyFor('SPACE_1', ROADMAP_ID), { title: 'Roadmap', deleted: false, resolved: true }],
      ]),
      version: useResolveStore.getState().version + 1,
    })
    // Default to the desktop path so existing test bodies keep their semantics.
    mockedUseIsMobile.mockReturnValue(false)
    mockedInvoke.mockImplementation(async (cmd: string) => {
      // `list_property_defs` returns a paginated PageResponse envelope.
      if (cmd === 'list_property_defs')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      if (cmd === 'list_all_pages_in_space')
        return [makePageHeading({ id: ROADMAP_ID, content: 'Roadmap' })]
      return null
    })
  })

  it('renders with 3 query type buttons', () => {
    render(<QueryBuilderModal {...defaultProps} />)

    const radioGroup = screen.getByRole('radiogroup', { name: /query type/i })
    expect(radioGroup).toBeInTheDocument()

    const radios = screen.getAllByRole('radio')
    expect(radios).toHaveLength(3)

    expect(screen.getByRole('radio', { name: /^Tag$/i })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /^Property$/i })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /^Backlinks$/i })).toBeInTheDocument()
  })

  it('shows tag form by default', () => {
    render(<QueryBuilderModal {...defaultProps} />)

    // Tag is selected by default
    expect(screen.getByRole('radio', { name: /^Tag$/i })).toHaveAttribute('aria-checked', 'true')

    // Tag prefix input should be visible
    expect(screen.getByLabelText(/tag prefix/i)).toBeInTheDocument()
  })

  it('switches to property and shows property fields', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /^Property$/i }))

    expect(screen.getByRole('radio', { name: /^Property$/i })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    expect(screen.getByLabelText(/property key/i)).toBeInTheDocument()
    expect(screen.getByLabelText(/operator/i)).toBeInTheDocument()
    expect(screen.getByLabelText(/^value$/i)).toBeInTheDocument()
  })

  it('switches to backlinks and shows target field', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /^Backlinks$/i }))

    expect(screen.getByRole('radio', { name: /^Backlinks$/i })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    // A page picker over the space's pages, not a raw-id text box.
    expect(screen.getByRole('group', { name: /target page/i })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /search pages/i })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Roadmap' })).toBeInTheDocument()
  })

  // #205: roving keyboard navigation across the role="radiogroup" type
  // selector. WAI-ARIA radiogroup with automatic activation: arrow keys move
  // focus AND select. Radios are ordered tag, property, backlinks.
  describe('roving keyboard navigation (radiogroup)', () => {
    it('ArrowRight/ArrowDown select the next radio, move focus, and roll the roving tabindex', async () => {
      const user = userEvent.setup()
      render(<QueryBuilderModal {...defaultProps} />)

      const tagRadio = screen.getByRole('radio', { name: /^Tag$/i })
      tagRadio.focus()
      await user.keyboard('{ArrowRight}')

      const propertyRadio = screen.getByRole('radio', { name: /^Property$/i })
      expect(propertyRadio).toHaveAttribute('aria-checked', 'true')
      expect(propertyRadio).toHaveFocus()
      expect(screen.getAllByRole('radio').filter((r) => r.tabIndex === 0)).toEqual([propertyRadio])

      await user.keyboard('{ArrowDown}')
      const backlinksRadio = screen.getByRole('radio', { name: /^Backlinks$/i })
      expect(backlinksRadio).toHaveAttribute('aria-checked', 'true')
      expect(backlinksRadio).toHaveFocus()
    })

    it('ArrowLeft/ArrowUp select the previous radio and move focus', async () => {
      const user = userEvent.setup()
      render(<QueryBuilderModal {...defaultProps} />)

      // Move to backlinks first.
      await user.click(screen.getByRole('radio', { name: /^Backlinks$/i }))
      screen.getByRole('radio', { name: /^Backlinks$/i }).focus()

      await user.keyboard('{ArrowUp}')
      const propertyRadio = screen.getByRole('radio', { name: /^Property$/i })
      expect(propertyRadio).toHaveAttribute('aria-checked', 'true')
      expect(propertyRadio).toHaveFocus()

      await user.keyboard('{ArrowLeft}')
      const tagRadio = screen.getByRole('radio', { name: /^Tag$/i })
      expect(tagRadio).toHaveAttribute('aria-checked', 'true')
      expect(tagRadio).toHaveFocus()
    })

    it('ArrowLeft from the first radio wraps to the last', async () => {
      const user = userEvent.setup()
      render(<QueryBuilderModal {...defaultProps} />)

      screen.getByRole('radio', { name: /^Tag$/i }).focus()
      await user.keyboard('{ArrowLeft}')

      const backlinksRadio = screen.getByRole('radio', { name: /^Backlinks$/i })
      expect(backlinksRadio).toHaveAttribute('aria-checked', 'true')
      expect(backlinksRadio).toHaveFocus()
    })

    it('ArrowRight from the last radio wraps to the first', async () => {
      const user = userEvent.setup()
      render(<QueryBuilderModal {...defaultProps} />)

      await user.click(screen.getByRole('radio', { name: /^Backlinks$/i }))
      screen.getByRole('radio', { name: /^Backlinks$/i }).focus()

      await user.keyboard('{ArrowRight}')
      const tagRadio = screen.getByRole('radio', { name: /^Tag$/i })
      expect(tagRadio).toHaveAttribute('aria-checked', 'true')
      expect(tagRadio).toHaveFocus()
    })

    it('Home jumps to the first radio and End to the last', async () => {
      const user = userEvent.setup()
      render(<QueryBuilderModal {...defaultProps} />)

      screen.getByRole('radio', { name: /^Tag$/i }).focus()
      await user.keyboard('{End}')
      const backlinksRadio = screen.getByRole('radio', { name: /^Backlinks$/i })
      expect(backlinksRadio).toHaveAttribute('aria-checked', 'true')
      expect(backlinksRadio).toHaveFocus()

      await user.keyboard('{Home}')
      const tagRadio = screen.getByRole('radio', { name: /^Tag$/i })
      expect(tagRadio).toHaveAttribute('aria-checked', 'true')
      expect(tagRadio).toHaveFocus()
    })

    it('has no a11y violations after keyboard-driven selection', async () => {
      const user = userEvent.setup()
      const { container } = render(<QueryBuilderModal {...defaultProps} />)

      screen.getByRole('radio', { name: /^Tag$/i }).focus()
      await user.keyboard('{ArrowRight}')

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('generates tag expression', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await user.type(screen.getByLabelText(/tag prefix/i), 'work')

    const preview = screen.getByTestId('expression-preview')
    expect(preview).toHaveTextContent('type:tag expr:work')
  })

  it('generates property expression with operator', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /^Property$/i }))

    await user.type(screen.getByLabelText(/property key/i), 'priority')
    await user.type(screen.getByLabelText(/^value$/i), '1')

    // Default operator is eq, which is omitted
    const preview = screen.getByTestId('expression-preview')
    expect(preview).toHaveTextContent('type:property key:priority value:1')

    // Change operator to neq via the native <select> (mocked from Radix Select)
    await user.selectOptions(screen.getByRole('combobox', { name: /operator/i }), 'neq')

    expect(preview).toHaveTextContent('type:property key:priority value:1 operator:neq')
  })

  it("generates backlinks expression from the picked page's id", async () => {
    const user = userEvent.setup()
    const { container } = render(<QueryBuilderModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /^Backlinks$/i }))
    await user.click(await screen.findByRole('button', { name: 'Roadmap' }))

    const preview = screen.getByTestId('expression-preview')
    expect(preview).toHaveTextContent(`type:backlinks target:${ROADMAP_ID}`)
    expect(await axe(container)).toHaveNoViolations()
  })

  it('appends table:true when checkbox checked', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await user.type(screen.getByLabelText(/tag prefix/i), 'work')
    await user.click(screen.getByLabelText(/show results as table/i))

    const preview = screen.getByTestId('expression-preview')
    expect(preview).toHaveTextContent('type:tag expr:work table:true')
  })

  // #1093 — the "show as table" toggle is the shared Radix Checkbox primitive,
  // not a raw native input. It must expose role=checkbox with an accessible
  // name, and toggle its bound state via onCheckedChange on click.
  describe('show-as-table checkbox (Checkbox primitive)', () => {
    it('exposes role=checkbox with an accessible name', () => {
      render(<QueryBuilderModal {...defaultProps} />)

      const checkbox = screen.getByRole('checkbox', { name: /show results as table/i })
      expect(checkbox).toBeInTheDocument()
      expect(checkbox).toHaveAttribute('aria-checked', 'false')
    })

    it('toggles its bound state when clicked (onCheckedChange wiring)', async () => {
      const user = userEvent.setup()
      render(<QueryBuilderModal {...defaultProps} />)

      const checkbox = screen.getByRole('checkbox', { name: /show results as table/i })
      expect(checkbox).toHaveAttribute('aria-checked', 'false')

      // Drive a tag query so the preview reflects the flag.
      await user.type(screen.getByLabelText(/tag prefix/i), 'work')

      await user.click(checkbox)
      expect(checkbox).toHaveAttribute('aria-checked', 'true')
      expect(screen.getByTestId('expression-preview')).toHaveTextContent('table:true')

      await user.click(checkbox)
      expect(checkbox).toHaveAttribute('aria-checked', 'false')
      expect(screen.getByTestId('expression-preview')).not.toHaveTextContent('table:true')
    })

    it('has no a11y violations with the toggle checked', async () => {
      const user = userEvent.setup()
      const { container } = render(<QueryBuilderModal {...defaultProps} />)

      await user.click(screen.getByRole('checkbox', { name: /show results as table/i }))

      await waitFor(async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      })
    })
  })

  it('disables Insert button when required fields are empty', () => {
    render(<QueryBuilderModal {...defaultProps} />)

    const insertBtn = screen.getByRole('button', { name: /insert query/i })
    expect(insertBtn).toBeDisabled()
  })

  it('Insert button calls onSave with expression', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    render(<QueryBuilderModal {...defaultProps} onSave={onSave} />)

    await user.type(screen.getByLabelText(/tag prefix/i), 'project')
    await user.click(screen.getByRole('button', { name: /insert query/i }))

    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenCalledWith('type:tag expr:project')
  })

  it('parses initialExpression to populate form (tag)', () => {
    render(<QueryBuilderModal {...defaultProps} initialExpression="type:tag expr:work" />)

    expect(screen.getByRole('radio', { name: /^Tag$/i })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByLabelText(/tag prefix/i)).toHaveValue('work')

    const preview = screen.getByTestId('expression-preview')
    expect(preview).toHaveTextContent('type:tag expr:work')
  })

  it('parses initialExpression to populate form (property with operator)', () => {
    render(
      <QueryBuilderModal
        {...defaultProps}
        initialExpression="type:property key:priority value:1 operator:neq"
      />,
    )

    expect(screen.getByRole('radio', { name: /^Property$/i })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    expect(screen.getByLabelText(/property key/i)).toHaveValue('priority')
    expect(screen.getByLabelText(/^value$/i)).toHaveValue('1')

    const preview = screen.getByTestId('expression-preview')
    expect(preview).toHaveTextContent('type:property key:priority value:1 operator:neq')
  })

  it('shows expression preview with generated syntax', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    // Preview should not be visible when expression is empty
    expect(screen.queryByTestId('expression-preview')).not.toBeInTheDocument()

    await user.type(screen.getByLabelText(/tag prefix/i), 'test')

    // Preview should appear after typing
    const preview = screen.getByTestId('expression-preview')
    expect(preview).toBeInTheDocument()
    expect(preview).toHaveTextContent('type:tag expr:test')
  })

  it('parses initialExpression to populate form (backlinks, shown by title)', () => {
    render(
      <QueryBuilderModal
        {...defaultProps}
        initialExpression={`type:backlinks target:${ROADMAP_ID}`}
      />,
    )

    expect(screen.getByRole('radio', { name: /^Backlinks$/i })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    expect(screen.getByTestId('page-ref-selected')).toHaveTextContent('Selected: Roadmap')
    expect(screen.getByTestId('readable-preview')).toHaveTextContent('Blocks that link to Roadmap')
    expect(screen.getByTestId('expression-preview')).toHaveTextContent(
      `type:backlinks target:${ROADMAP_ID}`,
    )
  })

  it('parses initialExpression with table:true flag', () => {
    render(
      <QueryBuilderModal {...defaultProps} initialExpression="type:tag prefix:todo table:true" />,
    )

    expect(screen.getByLabelText(/show results as table/i)).toBeChecked()
  })

  it('parses initialExpression with gte operator and value', () => {
    render(
      <QueryBuilderModal
        {...defaultProps}
        initialExpression="type:property key:effort operator:gte value:5"
      />,
    )

    expect(screen.getByRole('combobox', { name: /operator/i })).toHaveValue('gte')
    expect(screen.getByLabelText(/^value$/i)).toHaveValue('5')
  })

  it('parses initialExpression with property key only (no value or operator)', () => {
    render(<QueryBuilderModal {...defaultProps} initialExpression="type:property key:status" />)

    expect(screen.getByLabelText(/property key/i)).toHaveValue('status')
    expect(screen.getByLabelText(/^value$/i)).toHaveValue('')
  })

  it('disables Insert button when property key is empty', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /^Property$/i }))

    // Key is empty, so the button should be disabled
    const insertBtn = screen.getByRole('button', { name: /insert query/i })
    expect(insertBtn).toBeDisabled()
  })

  // -----------------------------------------------------------------------
  // Plain-English readable preview line above the raw expression.
  // Lets users without prior knowledge of the `type:... key:...` syntax
  // verify intent at a glance.
  // -----------------------------------------------------------------------
  it('renders plain-English readable preview for tag query', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await user.type(screen.getByLabelText(/tag prefix/i), 'project')

    const readable = screen.getByTestId('readable-preview')
    expect(readable).toHaveTextContent('Pages tagged with project')
  })

  it('renders plain-English readable preview for property query with operator', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /^Property$/i }))
    await user.type(screen.getByLabelText(/property key/i), 'priority')
    await user.type(screen.getByLabelText(/^value$/i), 'high')
    await user.selectOptions(screen.getByRole('combobox', { name: /operator/i }), 'lte')

    const readable = screen.getByTestId('readable-preview')
    expect(readable).toHaveTextContent('Pages where property "priority" is at most "high"')
  })

  it('renders plain-English readable preview for backlinks query', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /^Backlinks$/i }))
    await user.click(await screen.findByRole('button', { name: 'Roadmap' }))

    const readable = screen.getByTestId('readable-preview')
    expect(readable).toHaveTextContent('Blocks that link to Roadmap')
  })

  it('adds "Display as a table." line when showAsTable is checked', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await user.type(screen.getByLabelText(/tag prefix/i), 'work')

    // Not present until the toggle flips on
    expect(screen.queryByText('Display as a table.')).not.toBeInTheDocument()

    await user.click(screen.getByLabelText(/show results as table/i))

    expect(screen.getByText('Display as a table.')).toBeInTheDocument()
  })

  // -----------------------------------------------------------------------
  // Operator dropdown rows show text descriptions next to the glyph
  // (the trigger keeps showing only the symbol via Radix auto-mirror).
  // -----------------------------------------------------------------------
  it('renders operator dropdown options with both glyph and text description', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /^Property$/i }))

    // Each operator row exposes a human-readable description alongside the
    // symbol so users unfamiliar with the glyphs (=, ≠, <, >, ≤, ≥) can
    // disambiguate. Descriptions are portaled out of the native <option>
    // by the mocked SelectItem `endContent` slot — querying via getByText
    // finds them anywhere in the document.
    expect(screen.getByText('equals')).toBeInTheDocument()
    expect(screen.getByText('not equal')).toBeInTheDocument()
    expect(screen.getByText('less than')).toBeInTheDocument()
    expect(screen.getByText('greater than')).toBeInTheDocument()
    expect(screen.getByText('less than or equal')).toBeInTheDocument()
    expect(screen.getByText('greater than or equal')).toBeInTheDocument()
  })

  it('has no a11y violations', async () => {
    const { container } = render(<QueryBuilderModal {...defaultProps} />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // -----------------------------------------------------------------------
  // Property-key validation against listPropertyDefs()
  // -----------------------------------------------------------------------
  describe('property-key validation', () => {
    it('populates the datalist with known property definitions', async () => {
      // Paginated `list_property_defs` envelope.
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_property_defs') {
          return {
            items: [
              { key: 'priority', value_type: 'number', options: null, created_at: '2026-01-01' },
              { key: 'status', value_type: 'text', options: null, created_at: '2026-01-01' },
            ],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        return null
      })

      const user = userEvent.setup()
      render(<QueryBuilderModal {...defaultProps} />)

      await user.click(screen.getByRole('radio', { name: /^Property$/i }))

      // Datalist exists with 2 options
      await waitFor(() => {
        const datalist = screen.getByTestId('qb-prop-key-list')
        const options = datalist.querySelectorAll('option')
        expect(options.length).toBe(2)
        expect((options[0] as HTMLOptionElement).value).toBe('priority')
        expect((options[1] as HTMLOptionElement).value).toBe('status')
      })

      // Input is wired to the datalist
      const keyInput = screen.getByLabelText(/property key/i) as HTMLInputElement
      expect(keyInput.getAttribute('list')).toBe('qb-prop-key-list')
      // Input also exposes ARIA autocomplete semantics for the datalist
      expect(keyInput.getAttribute('aria-autocomplete')).toBe('list')
      expect(keyInput.getAttribute('aria-controls')).toBe('qb-prop-key-list')
    })

    it('shows inline warning when entered key is not a known definition', async () => {
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_property_defs') {
          return {
            items: [{ key: 'priority', value_type: 'number', options: null, created_at: 'x' }],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        return null
      })

      const user = userEvent.setup()
      render(<QueryBuilderModal {...defaultProps} />)

      await user.click(screen.getByRole('radio', { name: /^Property$/i }))

      // Wait for definitions to load before typing
      await waitFor(() => {
        const datalist = screen.getByTestId('qb-prop-key-list')
        expect(datalist.querySelectorAll('option').length).toBe(1)
      })

      const keyInput = screen.getByLabelText(/property key/i) as HTMLInputElement
      await user.type(keyInput, 'unknown_key')

      // Warning is announced (aria-live=polite) and input is marked invalid
      const warning = screen.getByText(/not yet defined/i)
      expect(warning).toBeInTheDocument()
      expect(warning.getAttribute('aria-live')).toBe('polite')
      expect(warning.getAttribute('role')).not.toBe('status')
      expect(keyInput).toHaveAttribute('aria-invalid', 'true')
      expect(keyInput.className).toContain('border-destructive')
    })

    it('does NOT show warning for a known property key', async () => {
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_property_defs') {
          return {
            items: [{ key: 'priority', value_type: 'number', options: null, created_at: 'x' }],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        return null
      })

      const user = userEvent.setup()
      render(<QueryBuilderModal {...defaultProps} />)

      await user.click(screen.getByRole('radio', { name: /^Property$/i }))

      await waitFor(() => {
        const datalist = screen.getByTestId('qb-prop-key-list')
        expect(datalist.querySelectorAll('option').length).toBe(1)
      })

      const keyInput = screen.getByLabelText(/property key/i) as HTMLInputElement
      await user.type(keyInput, 'priority')

      expect(screen.queryByText(/not yet defined/i)).not.toBeInTheDocument()
      expect(keyInput).toHaveAttribute('aria-invalid', 'false')
    })

    it('suppresses warning when listPropertyDefs() returns empty (loader fail-safe)', async () => {
      // beforeEach already returns [] for list_property_defs
      const user = userEvent.setup()
      render(<QueryBuilderModal {...defaultProps} />)

      await user.click(screen.getByRole('radio', { name: /^Property$/i }))

      const keyInput = screen.getByLabelText(/property key/i) as HTMLInputElement
      await user.type(keyInput, 'anything')

      // No warning when there are zero known keys (avoids false positive)
      expect(screen.queryByText(/not yet defined/i)).not.toBeInTheDocument()
      expect(keyInput).toHaveAttribute('aria-invalid', 'false')
    })

    it('still allows submission of an unknown key (soft warning, not blocking)', async () => {
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_property_defs') {
          return {
            items: [{ key: 'priority', value_type: 'number', options: null, created_at: 'x' }],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        return null
      })

      const user = userEvent.setup()
      const onSave = vi.fn()
      render(<QueryBuilderModal {...defaultProps} onSave={onSave} />)

      await user.click(screen.getByRole('radio', { name: /^Property$/i }))

      await waitFor(() => {
        const datalist = screen.getByTestId('qb-prop-key-list')
        expect(datalist.querySelectorAll('option').length).toBe(1)
      })

      await user.type(screen.getByLabelText(/property key/i), 'future_key')

      // The Insert button stays enabled despite the warning
      const insertBtn = screen.getByRole('button', { name: /insert query/i })
      expect(insertBtn).not.toBeDisabled()

      await user.click(insertBtn)
      expect(onSave).toHaveBeenCalledWith('type:property key:future_key')
    })

    // IPC error-path (AGENTS.md § Testing › Conventions / check-ipc-error-path.mjs). When the
    // mount-effect `listPropertyDefs()` rejects, the component SILENTLY
    // handles the failure: it logs a warning and falls back to an empty
    // `knownPropertyKeys` list (no toast, no banner). The observable
    // Contract is the fail-safe documented at with zero known
    // keys the modal renders fine, the datalist is empty, and NO
    // "not yet defined" warning fires even for an arbitrary key (avoiding
    // a false positive on every key). We assert it reaches that safe state
    // and never crashes.
    it('falls back safely (empty datalist, no warning) when listPropertyDefs rejects', async () => {
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_property_defs') return Promise.reject(new Error('boom'))
        return null
      })

      const user = userEvent.setup()
      render(<QueryBuilderModal {...defaultProps} />)

      await user.click(screen.getByRole('radio', { name: /^Property$/i }))

      // Datalist stays empty (the rejected load left knownPropertyKeys = []).
      await waitFor(() => {
        const datalist = screen.getByTestId('qb-prop-key-list')
        expect(datalist.querySelectorAll('option').length).toBe(0)
      })

      // Typing any key produces NO validation warning (fail-safe: zero known
      // keys suppresses the unknown-key warning) and never crashes the modal.
      const keyInput = screen.getByLabelText(/property key/i) as HTMLInputElement
      await user.type(keyInput, 'anything')
      expect(screen.queryByText(/not yet defined/i)).not.toBeInTheDocument()
      expect(keyInput).toHaveAttribute('aria-invalid', 'false')
      expect(keyInput).toHaveValue('anything')
    })

    it('does NOT call list_property_defs while modal is closed', async () => {
      render(<QueryBuilderModal {...defaultProps} open={false} />)
      // Allow any pending microtasks to settle
      await waitFor(() => {
        const calls = mockedInvoke.mock.calls.filter((c) => c[0] === 'list_property_defs')
        expect(calls.length).toBe(0)
      })
    })

    it('warning region has no a11y violations', async () => {
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_property_defs') {
          return {
            items: [{ key: 'priority', value_type: 'number', options: null, created_at: 'x' }],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        }
        return null
      })

      const user = userEvent.setup()
      const { container } = render(<QueryBuilderModal {...defaultProps} />)

      await user.click(screen.getByRole('radio', { name: /^Property$/i }))

      await waitFor(() => {
        const datalist = screen.getByTestId('qb-prop-key-list')
        expect(datalist.querySelectorAll('option').length).toBe(1)
      })

      await user.type(screen.getByLabelText(/property key/i), 'unknown_key')
      expect(screen.getByText(/not yet defined/i)).toBeInTheDocument()

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  describe('advanced (nested-builder) mode', () => {
    it('switching to Advanced reveals the builder and hides the simple form', async () => {
      const user = userEvent.setup()
      render(<QueryBuilderModal {...defaultProps} />)

      const modes = screen.getByRole('tablist', { name: 'Builder mode' })
      expect(within(modes).getByRole('tab', { name: /^simple$/i })).toHaveAttribute(
        'aria-selected',
        'true',
      )
      await user.click(within(modes).getByRole('tab', { name: /^advanced$/i }))

      // The empty builder hint is shown; the simple type selector is gone.
      expect(screen.getByText(/add at least one filter/i)).toBeInTheDocument()
      expect(screen.queryByRole('radiogroup', { name: /query type/i })).not.toBeInTheDocument()
      // Save is disabled while the builder has no conditions.
      expect(screen.getByRole('button', { name: /insert query/i })).toBeDisabled()
    })

    it('opens an existing v2 block straight into Advanced mode, pre-populated', () => {
      const payload = encodeInlineQueryPayload({
        filter: {
          type: 'Or',
          children: [
            { type: 'Leaf', primitive: { type: 'Priority', values: ['high'] } },
            { type: 'Leaf', primitive: { type: 'Tag', tag: 'T1' } },
          ],
        },
        table: false,
      })
      render(<QueryBuilderModal {...defaultProps} initialExpression={payload} />)

      // The Advanced tab is selected and the two conditions are counted.
      expect(screen.getByRole('tab', { name: /^advanced$/i })).toHaveAttribute(
        'aria-selected',
        'true',
      )
      expect(screen.getByTestId('advanced-filter-count')).toHaveTextContent(/2 filters/i)
    })

    it('saving an edited v2 block emits a v2 payload that round-trips', async () => {
      const user = userEvent.setup()
      const onSave = vi.fn()
      const filter = {
        type: 'And' as const,
        children: [
          { type: 'Leaf' as const, primitive: { type: 'Priority' as const, values: ['high'] } },
        ],
      }
      const payload = encodeInlineQueryPayload({ filter, table: false })
      render(<QueryBuilderModal {...defaultProps} onSave={onSave} initialExpression={payload} />)

      await user.click(screen.getByRole('button', { name: /update query/i }))

      expect(onSave).toHaveBeenCalledTimes(1)
      const saved = onSave.mock.calls[0]?.[0] as string
      expect(decodeInlineQueryPayload(saved)?.filter).toEqual(filter)
    })
  })

  describe('search-syntax text (#6628)', () => {
    const TAG = '01HZY3V9Q8K2M4N6P7R8S9T0VW'
    const todo = {
      type: 'Leaf' as const,
      primitive: { type: 'State' as const, values: ['TODO'], is_null: false, exclude: false },
    }
    const tagged = { type: 'Leaf' as const, primitive: { type: 'Tag' as const, tag: TAG } }
    const done = {
      type: 'Leaf' as const,
      primitive: { type: 'Priority' as const, values: ['1'], is_null: false, exclude: false },
    }

    it('saves an And of search tokens as text, and previews it', async () => {
      const user = userEvent.setup()
      const onSave = vi.fn()
      const payload = encodeInlineQueryPayload({
        filter: { type: 'And', children: [todo, tagged] },
        table: true,
        columns: ['owner'],
      })
      render(<QueryBuilderModal {...defaultProps} onSave={onSave} initialExpression={payload} />)

      const text = `state:TODO #[${TAG}] table:true columns:owner`
      expect(screen.getByTestId('expression-preview')).toHaveTextContent(text)
      await user.click(screen.getByRole('button', { name: /update query/i }))
      expect(onSave).toHaveBeenCalledWith(text)
    })

    it('saves an Or of search tokens as text (#6742)', async () => {
      const user = userEvent.setup()
      const onSave = vi.fn()
      const filter = {
        type: 'And' as const,
        children: [todo, { type: 'Or' as const, children: [tagged, done] }],
      }
      const payload = encodeInlineQueryPayload({ filter, table: false })
      render(<QueryBuilderModal {...defaultProps} onSave={onSave} initialExpression={payload} />)

      const text = `state:TODO (#[${TAG}] OR priority:1)`
      expect(screen.getByTestId('expression-preview')).toHaveTextContent(text)
      await user.click(screen.getByRole('button', { name: /update query/i }))
      expect(onSave).toHaveBeenCalledWith(text)
    })

    it('saves a Not as a v2 payload, and says it is not text', async () => {
      const user = userEvent.setup()
      const onSave = vi.fn()
      const filter = {
        type: 'And' as const,
        children: [{ type: 'Not' as const, child: todo }, tagged],
      }
      const payload = encodeInlineQueryPayload({ filter, table: false })
      render(<QueryBuilderModal {...defaultProps} onSave={onSave} initialExpression={payload} />)

      expect(screen.getByText(/can't be written as text/i)).toBeInTheDocument()
      expect(screen.queryByTestId('expression-preview')).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: /update query/i }))
      const saved = onSave.mock.calls[0]?.[0] as string
      expect(decodeInlineQueryPayload(saved)?.filter).toEqual(filter)
    })

    it('opens a text query in the builder with the same filter, a named tag as its id', async () => {
      const user = userEvent.setup()
      const onSave = vi.fn()
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_all_tags_in_space') return [{ tag_id: TAG, name: 'work' }]
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      })
      render(
        <QueryBuilderModal
          {...defaultProps}
          onSave={onSave}
          // The stored text carries the block's Markdown escape for `=`.
          initialExpression={'tag:#work state:TODO prop:k\\=v table:true'}
        />,
      )

      expect(await screen.findByTestId('advanced-filter-count')).toHaveTextContent(/3 filters/i)
      expect(screen.getByRole('tab', { name: /^advanced$/i })).toHaveAttribute(
        'aria-selected',
        'true',
      )
      expect(screen.getByRole('checkbox', { name: /show results as table/i })).toBeChecked()
      await user.click(screen.getByRole('button', { name: /update query/i }))
      expect(onSave).toHaveBeenCalledWith(`#[${TAG}] state:TODO prop:k=v table:true`)
    })

    it('does not open a text query whose tag it could not look up', async () => {
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_all_tags_in_space') throw new Error('backend down')
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      })
      render(<QueryBuilderModal {...defaultProps} initialExpression="tag:#work" />)

      expect(await screen.findByText(/can only be edited as text/i)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /update query/i })).toBeDisabled()
    })

    it('does not open a text query whose tag name stands for its nested tags (#6760)', async () => {
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_all_tags_in_space') return [{ tag_id: TAG, name: 'work/urgent' }]
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      })
      render(<QueryBuilderModal {...defaultProps} initialExpression="tag:#work state:TODO" />)

      // Saving the `Or` the name compiles to would freeze it to today's tags.
      expect(await screen.findByText(/can only be edited as text/i)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /update query/i })).toBeDisabled()
    })

    it('does not open a text query it cannot hold, and cannot overwrite it', async () => {
      render(<QueryBuilderModal {...defaultProps} initialExpression="state:TODO due:today" />)

      expect(await screen.findByText(/can only be edited as text/i)).toBeInTheDocument()
      expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: /update query/i })).toBeDisabled()
    })
  })

  describe('the column list a table query names (#6544)', () => {
    it('keeps it when a text query is saved', async () => {
      const user = userEvent.setup()
      const onSave = vi.fn()
      render(
        <QueryBuilderModal
          {...defaultProps}
          onSave={onSave}
          initialExpression="type:tag expr:work table:true columns:owner,due_date"
        />,
      )
      await user.click(screen.getByRole('button', { name: /update query/i }))
      expect(onSave).toHaveBeenCalledWith('type:tag expr:work table:true columns:owner,due_date')
    })

    it('keeps it when a structured query is saved', async () => {
      const user = userEvent.setup()
      const onSave = vi.fn()
      const filter = {
        type: 'And' as const,
        children: [
          { type: 'Leaf' as const, primitive: { type: 'Priority' as const, values: ['high'] } },
        ],
      }
      const payload = encodeInlineQueryPayload({ filter, table: true, columns: ['owner'] })
      render(<QueryBuilderModal {...defaultProps} onSave={onSave} initialExpression={payload} />)
      await user.click(screen.getByRole('button', { name: /update query/i }))
      const saved = onSave.mock.calls[0]?.[0] as string
      expect(decodeInlineQueryPayload(saved)?.columns).toEqual(['owner'])
    })
  })

  // -----------------------------------------------------------------------
  // #2665 — the dialog mounts under both the desktop Dialog path and the
  // mobile Sheet path via useDialogOrSheet('dialog'). Assert on body
  // content (the query type radios) being visible rather than the
  // Dialog / Sheet DOM specifics so the test stays decoupled from the
  // underlying primitive.
  // -----------------------------------------------------------------------
  describe('mobile / desktop responsive surfaces', () => {
    it('renders the query builder form on the mobile Sheet path', () => {
      mockedUseIsMobile.mockReturnValue(true)
      render(<QueryBuilderModal {...defaultProps} />)

      expect(screen.getByRole('radiogroup', { name: /query type/i })).toBeInTheDocument()
      expect(screen.getByLabelText(/tag prefix/i)).toBeInTheDocument()
    })

    it('renders the query builder form on the desktop Dialog path', () => {
      mockedUseIsMobile.mockReturnValue(false)
      render(<QueryBuilderModal {...defaultProps} />)

      expect(screen.getByRole('radiogroup', { name: /query type/i })).toBeInTheDocument()
      expect(screen.getByLabelText(/tag prefix/i)).toBeInTheDocument()
    })

    // #3336 — this modal passes no className at all, so before the primitive
    // carried a cap its mobile sheet was `bottom-0 h-auto overflow-hidden`
    // with unbounded height: the header could be pushed off the top of the
    // screen with no reachable scroll region. It gets its anchor and its cap
    // from `useDialogOrSheet`, not from a hand-rolled prop here.
    it('renders as a height-capped bottom sheet on mobile without a local override', () => {
      mockedUseIsMobile.mockReturnValue(true)
      render(<QueryBuilderModal {...defaultProps} />)

      const shell = screen.getByRole('dialog')
      expect(shell).toHaveClass('bottom-0')
      expect(shell).toHaveClass('inset-x-0')
      expect(shell).toHaveClass('max-h-[calc(100dvh-var(--phone-header-h)-var(--safe-area-top))]')
      expect(shell).not.toHaveClass('right-0')
    })
  })
})
