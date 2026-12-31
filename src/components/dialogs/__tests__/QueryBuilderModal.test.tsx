/** Tests for QueryBuilderModal: the query text each form writes, and reads back. */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makePageHeading } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { propertyHandlers } from '@/__tests__/helpers/properties'
import { QueryBuilderModal } from '@/components/dialogs/QueryBuilderModal'
import { useIsMobile } from '@/hooks/useIsMobile'
import { decodeInlineQueryPayload, encodeInlineQueryPayload } from '@/lib/inline-query-spec'
import { logger } from '@/lib/logger'
import { keyFor, useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

// Radix Select is mocked globally via the shared mock in src/test-setup.ts
// (see src/__tests__/mocks/ui-select.tsx).

// The dialog swaps to a bottom Sheet via `useDialogOrSheet` when
// `useIsMobile()` is true. Mock the hook so each test can pin the
// viewport-state boolean.
vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(() => false),
}))

const mockedInvoke = vi.mocked(invoke)
const mockedUseIsMobile = vi.mocked(useIsMobile)

const ROADMAP_ID = '01HZ00000000000000ROADMAP0'

type User = ReturnType<typeof userEvent.setup>

async function pickTag(user: User, name: string): Promise<void> {
  await user.click(await screen.findByRole('option', { name }))
}

/** Pick a property by the name the app shows for it. */
async function pickKey(user: User, name: string): Promise<void> {
  await screen.findByRole('option', { name })
  await user.selectOptions(screen.getByLabelText(/property key/i), name)
}

describe('QueryBuilderModal', () => {
  const defaultProps = {
    open: true,
    onOpenChange: vi.fn(),
    onSave: vi.fn(),
  }

  /** The text *Insert query* or *Update query* writes now. */
  async function savedText(user: User): Promise<string | undefined> {
    await user.click(screen.getByRole('button', { name: /(insert|update) query/i }))
    return defaultProps.onSave.mock.lastCall?.[0]
  }

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    // The known keys are the active space's definitions.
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
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        ...propertyHandlers({ effort: 'number', status: 'text' }),
        list_all_pages_in_space: () => [makePageHeading({ id: ROADMAP_ID, content: 'Roadmap' })],
        list_all_tags_in_space: () =>
          ['work', 'project', 'deep work'].map((name) => ({
            tag_id: `TAG_${name}`,
            name,
            usage_count: 1,
            updated_at: '',
          })),
      }),
    )
  })

  it('renders with 3 query type buttons', () => {
    render(<QueryBuilderModal {...defaultProps} />)

    const radioGroup = screen.getByRole('radiogroup', { name: /query type/i })
    expect(radioGroup).toBeInTheDocument()

    const radios = screen.getAllByRole('radio')
    expect(radios).toHaveLength(3)

    expect(screen.getByRole('radio', { name: /^Tag$/i })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /^Property$/i })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /^Incoming links$/i })).toBeInTheDocument()
  })

  it('shows tag form by default', () => {
    render(<QueryBuilderModal {...defaultProps} />)

    // Tag is selected by default
    expect(screen.getByRole('radio', { name: /^Tag$/i })).toHaveAttribute('aria-checked', 'true')

    expect(screen.getByRole('group', { name: 'Tag' })).toBeInTheDocument()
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

    await user.click(screen.getByRole('radio', { name: /^Incoming links$/i }))

    expect(screen.getByRole('radio', { name: /^Incoming links$/i })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    // A page picker over the space's pages, not a raw-id text box.
    expect(screen.getByRole('group', { name: /target page/i })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /search pages/i })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Roadmap' })).toBeInTheDocument()
  })

  // Roving keyboard navigation across the role="radiogroup" type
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
      const backlinksRadio = screen.getByRole('radio', { name: /^Incoming links$/i })
      expect(backlinksRadio).toHaveAttribute('aria-checked', 'true')
      expect(backlinksRadio).toHaveFocus()
    })

    it('ArrowLeft/ArrowUp select the previous radio and move focus', async () => {
      const user = userEvent.setup()
      render(<QueryBuilderModal {...defaultProps} />)

      // Move to backlinks first.
      await user.click(screen.getByRole('radio', { name: /^Incoming links$/i }))
      screen.getByRole('radio', { name: /^Incoming links$/i }).focus()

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

      const backlinksRadio = screen.getByRole('radio', { name: /^Incoming links$/i })
      expect(backlinksRadio).toHaveAttribute('aria-checked', 'true')
      expect(backlinksRadio).toHaveFocus()
    })

    it('ArrowRight from the last radio wraps to the first', async () => {
      const user = userEvent.setup()
      render(<QueryBuilderModal {...defaultProps} />)

      await user.click(screen.getByRole('radio', { name: /^Incoming links$/i }))
      screen.getByRole('radio', { name: /^Incoming links$/i }).focus()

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
      const backlinksRadio = screen.getByRole('radio', { name: /^Incoming links$/i })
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

    await pickTag(user, 'work')

    expect(await savedText(user)).toBe('#[TAG_work]')
  })

  // By name, `expr:art` would list what is tagged `article` too.
  it('names the picked tag by its id', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    render(<QueryBuilderModal {...defaultProps} onSave={onSave} />)

    await pickTag(user, 'deep work')
    expect(screen.getByTestId('readable-preview')).toHaveTextContent('Blocks tagged with deep work')
    await user.click(screen.getByRole('button', { name: /insert query/i }))

    expect(onSave.mock.calls).toEqual([['#[TAG_deep work]']])
  })

  it('generates property expression with operator', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /^Property$/i }))

    await pickKey(user, 'Status')
    await user.type(screen.getByLabelText(/^value$/i), 'open')

    // Default operator is eq, which is omitted
    expect(await savedText(user)).toBe('type:property key:status value:open')

    // Change operator to neq via the native <select> (mocked from Radix Select)
    await user.selectOptions(screen.getByRole('combobox', { name: /operator/i }), 'neq')

    expect(await savedText(user)).toBe('type:property key:status value:open operator:neq')
  })

  // The older text ends a value at its first space, and compares text as text.
  it('keeps a value of several words, and compares a number as one', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /^Property$/i }))
    await pickKey(user, 'Status')
    await user.type(screen.getByLabelText(/^value$/i), 'in progress')
    expect(await savedText(user)).toBe('prop:status="in progress"')

    await pickKey(user, 'Effort')
    expect(screen.getByLabelText(/^value$/i)).toHaveDisplayValue('')
    await user.type(screen.getByLabelText(/^value$/i), '5')
    await user.selectOptions(screen.getByRole('combobox', { name: /operator/i }), 'gte')
    expect(await savedText(user)).toBe('prop:effort>=5')
  })

  it("generates backlinks expression from the picked page's id", async () => {
    const user = userEvent.setup()
    const { container } = render(<QueryBuilderModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /^Incoming links$/i }))
    await user.click(await screen.findByRole('button', { name: 'Roadmap' }))

    expect(await axe(container)).toHaveNoViolations()
    expect(await savedText(user)).toBe(`type:backlinks target:${ROADMAP_ID}`)
  })

  it('appends table:true when checkbox checked', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await pickTag(user, 'work')
    await user.click(screen.getByLabelText(/show results as table/i))

    expect(await savedText(user)).toBe('#[TAG_work] table:true')
  })

  // The "show as table" toggle is the shared Radix Checkbox primitive,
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

      await pickTag(user, 'work')

      await user.click(checkbox)
      expect(checkbox).toHaveAttribute('aria-checked', 'true')
      expect(await savedText(user)).toBe('#[TAG_work] table:true')

      await user.click(checkbox)
      expect(checkbox).toHaveAttribute('aria-checked', 'false')
      expect(await savedText(user)).toBe('#[TAG_work]')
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

    await pickTag(user, 'project')
    await user.click(screen.getByRole('button', { name: /insert query/i }))

    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenCalledWith('#[TAG_project]')
  })

  it('marks the tag of the block it opens', async () => {
    render(<QueryBuilderModal {...defaultProps} initialExpression="type:tag expr:work" />)

    expect(screen.getByRole('radio', { name: /^Tag$/i })).toHaveAttribute('aria-checked', 'true')
    expect(await screen.findByRole('option', { name: 'work' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    expect(await savedText(userEvent.setup())).toBe('type:tag expr:work')
  })

  it('parses initialExpression to populate form (property with operator)', async () => {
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
    expect(await savedText(userEvent.setup())).toBe(
      'type:property key:priority value:1 operator:neq',
    )
  })

  it('parses initialExpression to populate form (backlinks, shown by title)', async () => {
    render(
      <QueryBuilderModal
        {...defaultProps}
        initialExpression={`type:backlinks target:${ROADMAP_ID}`}
      />,
    )

    expect(screen.getByRole('radio', { name: /^Incoming links$/i })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    expect(screen.getByTestId('page-ref-selected')).toHaveTextContent('Selected: Roadmap')
    expect(screen.getByTestId('readable-preview')).toHaveTextContent('Blocks that link to Roadmap')
    expect(await savedText(userEvent.setup())).toBe(`type:backlinks target:${ROADMAP_ID}`)
  })

  it('names a journal page in the date format of the user, in the picker and in the sentence', () => {
    localStorage.setItem('journal-date-format', 'dd/MM/yyyy')
    useResolveStore.setState({
      cache: new Map([
        [keyFor('SPACE_1', ROADMAP_ID), { title: '2026-06-17', deleted: false, resolved: true }],
      ]),
    })
    render(
      <QueryBuilderModal
        {...defaultProps}
        initialExpression={`type:backlinks target:${ROADMAP_ID}`}
      />,
    )

    expect(screen.getByTestId('page-ref-selected')).toHaveTextContent('Selected: 17/06/2026')
    expect(screen.getByTestId('readable-preview')).toHaveTextContent(
      'Blocks that link to 17/06/2026',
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

    await pickTag(user, 'project')

    const readable = screen.getByTestId('readable-preview')
    expect(readable).toHaveTextContent('Blocks tagged with project')
  })

  it('renders plain-English readable preview for property query with operator', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /^Property$/i }))
    await pickKey(user, 'Effort')
    await user.type(screen.getByLabelText(/^value$/i), '5')
    await user.selectOptions(screen.getByRole('combobox', { name: /operator/i }), 'lte')

    const readable = screen.getByTestId('readable-preview')
    expect(readable).toHaveTextContent('Blocks where property "Effort" is at most "5"')
  })

  it('renders plain-English readable preview for backlinks query', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /^Incoming links$/i }))
    await user.click(await screen.findByRole('button', { name: 'Roadmap' }))

    const readable = screen.getByTestId('readable-preview')
    expect(readable).toHaveTextContent('Blocks that link to Roadmap')
  })

  it('adds "Display as a table." line when showAsTable is checked', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await pickTag(user, 'work')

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

  it('offers the properties of the space and the fields of a task as keys', async () => {
    const user = userEvent.setup()
    render(<QueryBuilderModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /^Property$/i }))
    await screen.findByRole('option', { name: 'Effort' })

    const keys = screen.getByLabelText(/property key/i) as HTMLSelectElement
    expect([...keys.options].map((o) => o.value).filter((v) => v !== '')).toEqual([
      'todo_state',
      'priority',
      'due_date',
      'scheduled_date',
      'effort',
      'status',
    ])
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

    it('saves an And of search tokens as text', async () => {
      const user = userEvent.setup()
      const onSave = vi.fn()
      const payload = encodeInlineQueryPayload({
        filter: { type: 'And', children: [todo, tagged] },
        table: true,
        columns: ['owner'],
      })
      render(<QueryBuilderModal {...defaultProps} onSave={onSave} initialExpression={payload} />)

      const text = `state:TODO #[${TAG}] table:true columns:owner`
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
      await user.click(screen.getByRole('button', { name: /update query/i }))
      expect(onSave).toHaveBeenCalledWith(text)
    })

    it('saves an age without a word as a v2 payload, and says it is not text', async () => {
      const user = userEvent.setup()
      const onSave = vi.fn()
      const filter = {
        type: 'And' as const,
        children: [
          {
            type: 'Leaf' as const,
            primitive: {
              type: 'LastEdited' as const,
              spec: { type: 'OlderThan' as const, days: 45 },
            },
          },
          tagged,
        ],
      }
      const payload = encodeInlineQueryPayload({ filter, table: false })
      render(<QueryBuilderModal {...defaultProps} onSave={onSave} initialExpression={payload} />)

      expect(screen.getByText(/can't be written as text/i)).toBeInTheDocument()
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

    it('opens a text query that names a page with the id of the page', async () => {
      const user = userEvent.setup()
      const onSave = vi.fn()
      const backend = mockedInvoke.getMockImplementation()
      mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
        if (cmd !== 'resolve_page_title') return await backend?.(cmd, args as never)
        const { title } = args as { title: string }
        return { title, page_id: title === 'Roadmap' ? ROADMAP_ID : null }
      })
      render(
        <QueryBuilderModal
          {...defaultProps}
          onSave={onSave}
          initialExpression="links-to:[[Roadmap]]"
        />,
      )

      expect(await screen.findByTestId('advanced-filter-count')).toHaveTextContent(/1 filter/i)
      await user.click(screen.getByRole('button', { name: /update query/i }))
      expect(onSave).toHaveBeenCalledWith(`links-to:[[${ROADMAP_ID}]]`)
    })

    it('looks no page up without a space', async () => {
      useSpaceStore.setState({ currentSpaceId: null })
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      render(<QueryBuilderModal {...defaultProps} initialExpression="links-to:[[Roadmap]]" />)

      expect(await screen.findByText(/can only be edited as text/i)).toBeInTheDocument()
      expect(warn).not.toHaveBeenCalled()
      warn.mockRestore()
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

    it.each([
      ['state:TODO due:today', 'state: TODO', 'due: today'],
      ['links-to:this-page', 'links to This page'],
      ['prop:client=this-page', 'Client = This page'],
    ])('opens %s in the form, and saves the same words', async (text, ...conditions) => {
      const user = userEvent.setup()
      render(<QueryBuilderModal {...defaultProps} initialExpression={text} />)

      await screen.findByTestId('advanced-filter-count')
      for (const condition of conditions) {
        expect(await screen.findByRole('group', { name: condition })).toBeInTheDocument()
      }
      expect(await savedText(user)).toBe(text)
    })

    it.each(['prop:finished=today', 'state:TODO due:tomorrow'])(
      'does not open %s, which it cannot hold, and cannot overwrite it',
      async (text) => {
        render(<QueryBuilderModal {...defaultProps} initialExpression={text} />)

        expect(await screen.findByText(/can only be edited as text/i)).toBeInTheDocument()
        expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: /update query/i })).toBeDisabled()
      },
    )
  })

  describe('the column list a table query names (#6544)', () => {
    it('keeps it when a text query is saved', async () => {
      const user = userEvent.setup()
      const onSave = vi.fn()
      render(
        <QueryBuilderModal
          {...defaultProps}
          onSave={onSave}
          initialExpression="type:tag expr:work table:true columns:owner,due_date sort:owner:desc"
        />,
      )
      await user.click(screen.getByRole('button', { name: /update query/i }))
      expect(onSave).toHaveBeenCalledWith(
        'type:tag expr:work table:true columns:owner,due_date sort:owner:desc',
      )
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
  // The dialog mounts under both the desktop Dialog path and the
  // mobile Sheet path via useDialogOrSheet('dialog'). Assert on body
  // content (the query type radios) being visible rather than the
  // Dialog / Sheet DOM specifics so the test stays decoupled from the
  // underlying primitive.
  // -----------------------------------------------------------------------
  describe('mobile / desktop responsive surfaces', () => {
    it('opens on the search field, and on a phone, whose keyboard would cover it, does not', () => {
      mockedUseIsMobile.mockReturnValue(false)
      const { unmount } = render(<QueryBuilderModal {...defaultProps} />)
      expect(screen.getByRole('combobox', { name: 'Search tags...' })).toHaveFocus()
      unmount()

      mockedUseIsMobile.mockReturnValue(true)
      render(<QueryBuilderModal {...defaultProps} />)
      expect(screen.getByRole('combobox', { name: 'Search tags...' })).not.toHaveFocus()
    })

    it('opens a property query on its value', () => {
      mockedUseIsMobile.mockReturnValue(false)
      render(<QueryBuilderModal {...defaultProps} initialExpression="type:property key:effort" />)
      expect(screen.getByRole('textbox')).toHaveFocus()
    })

    it('renders the query builder form on the mobile Sheet path', () => {
      mockedUseIsMobile.mockReturnValue(true)
      render(<QueryBuilderModal {...defaultProps} />)

      expect(screen.getByRole('radiogroup', { name: /query type/i })).toBeInTheDocument()
      expect(screen.getByRole('group', { name: 'Tag' })).toBeInTheDocument()
    })

    it('renders the query builder form on the desktop Dialog path', () => {
      mockedUseIsMobile.mockReturnValue(false)
      render(<QueryBuilderModal {...defaultProps} />)

      expect(screen.getByRole('radiogroup', { name: /query type/i })).toBeInTheDocument()
      expect(screen.getByRole('group', { name: 'Tag' })).toBeInTheDocument()
    })

    // This modal passes no className at all, so before the primitive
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
