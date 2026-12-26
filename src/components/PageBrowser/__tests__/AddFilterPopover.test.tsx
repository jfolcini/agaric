/**
 * The *Add filter* menu of Pages and of a Query group: which filters each
 * offers, and the primitive every row and form hands over. The menu itself
 * (rows, back arrow, focus) is `filters/__tests__/AddFilterMenu.test.tsx`.
 */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makePageHeading } from '@/__tests__/fixtures'
import { typeDate } from '@/__tests__/helpers/date-field'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { propertyHandlers } from '@/__tests__/helpers/properties'
import { FilterGroup } from '@/components/AdvancedQuery/FilterGroup'
import { MatcherEditor, type MatcherEditorProps } from '@/components/AdvancedQuery/MatcherEditor'
import { AddFilterPopover } from '@/components/PageBrowser/AddFilterPopover'
import type { FilterPrimitive } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { PRIORITY_LEVELS } from '@/lib/priority-levels'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

// The has-parent facet's editor (and its recursive sub-builder) is
// dependency-injected: `AddFilterPopover` imports neither `MatcherEditor`
// nor `FilterGroup`, to keep the import graph acyclic. Production (FilterGroup)
// injects this exact closure; mirror it here so the has-parent tests exercise the
// same nested-builder UX they always did.
const renderMatcherEditor = (props: { onApply: MatcherEditorProps['onApply'] }) => (
  <MatcherEditor {...props} renderBuilder={(b) => <FilterGroup {...b} />} />
)

/** Opens the popover via its trigger and resolves once the dialog is mounted. */
async function openPopover(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  const trigger = screen.getByRole('button', { name: 'Add filter' })
  await user.click(trigger)
  await screen.findByRole('dialog', { name: 'Add filter' })
  return trigger
}

/** Picks a property from the list, once the space's properties are read. */
async function pickKey(user: ReturnType<typeof userEvent.setup>, key: string): Promise<void> {
  await screen.findByRole('option', { name: key })
  await user.selectOptions(screen.getByLabelText('Property key'), key)
}

/** The space's properties, by name and type. */
function mockProperties(types: Record<string, string>): void {
  vi.mocked(invoke).mockImplementation(mockInvokeCommands(propertyHandlers(types)))
}

describe('AddFilterPopover', () => {
  beforeEach(() => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_PAGES' })
    mockProperties({ status: 'text' })
  })

  it('adds a boolean Pages primitive immediately on click', async () => {
    const user = userEvent.setup()
    const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
    render(<AddFilterPopover onAddFilter={onAddFilter} />)
    await openPopover(user)

    await user.click(screen.getByText('No links in or out'))
    expect(onAddFilter).toHaveBeenCalledWith({ type: 'Orphan' })
  })

  it('"Exclude journal pages" emits the exact-date PathGlob exclude chip (#5370)', async () => {
    const user = userEvent.setup()
    const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
    render(<AddFilterPopover onAddFilter={onAddFilter} />)
    await openPopover(user)

    await user.click(screen.getByText('Exclude journal pages'))
    expect(onAddFilter).toHaveBeenCalledWith({
      type: 'PathGlob',
      pattern: '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]',
      exclude: true,
    })
  })

  it('does not offer "Exclude journal pages" with the Pages facets hidden', async () => {
    const user = userEvent.setup()
    render(<AddFilterPopover onAddFilter={vi.fn()} hidePagesFacets />)
    await openPopover(user)
    expect(screen.queryByText('Exclude journal pages')).not.toBeInTheDocument()
  })

  it('maps the "Edited this week" bucket to Rolling { days: 7 }', async () => {
    const user = userEvent.setup()
    const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
    render(<AddFilterPopover onAddFilter={onAddFilter} />)
    await openPopover(user)

    await user.click(screen.getByText('Last edited'))
    await user.click(screen.getByText('Edited this week'))
    expect(onAddFilter).toHaveBeenCalledWith({
      type: 'LastEdited',
      spec: { type: 'Rolling', days: 7 },
    })
  })

  it('maps "Edited long ago" to OlderThan { days: 30 }', async () => {
    const user = userEvent.setup()
    const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
    render(<AddFilterPopover onAddFilter={onAddFilter} />)
    await openPopover(user)

    await user.click(screen.getByText('Last edited'))
    await user.click(screen.getByText('Edited long ago'))
    expect(onAddFilter).toHaveBeenCalledWith({
      type: 'LastEdited',
      spec: { type: 'OlderThan', days: 30 },
    })
  })

  // The offered Priority values are `PRIORITY_LEVELS`, NOT a hardcoded
  // `A/B/C`; a level button emits that exact string so the backend
  // `b.priority = ?` match succeeds.
  it('offers exactly the priority levels 1/2/3', async () => {
    const user = userEvent.setup()
    render(<AddFilterPopover onAddFilter={vi.fn()} />)
    await openPopover(user)

    await user.click(screen.getByText('Priority'))
    for (const level of PRIORITY_LEVELS) {
      expect(screen.getByRole('button', { name: level })).toBeInTheDocument()
    }
    // The legacy hardcoded A/B/C must no longer be offered.
    expect(screen.queryByRole('button', { name: 'A' })).not.toBeInTheDocument()
  })

  it('emits a Priority primitive carrying the level value', async () => {
    const user = userEvent.setup()
    const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
    render(<AddFilterPopover onAddFilter={onAddFilter} />)
    await openPopover(user)

    await user.click(screen.getByText('Priority'))
    await user.click(screen.getByRole('button', { name: '1' }))
    expect(onAddFilter).toHaveBeenCalledWith({
      type: 'Priority',
      values: ['1'],
      is_null: false,
      exclude: false,
    })
  })

  // The Tag facet used to be a free-text box placeholdered "Tag id",
  // but the primitive compiles to `tag_id = ?` and no surface exposes a tag
  // ULID, so typing the tag NAME produced a filter that matched nothing. The
  // facet now searches by name and emits the id.
  it('emits a Tag primitive carrying the picked tag id, not the typed text', async () => {
    const user = userEvent.setup()
    const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
    useSpaceStore.setState({ currentSpaceId: 'SPACE_TAGS' })
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_all_tags_in_space') {
        return [{ tag_id: '01JTAGPROJECT', name: 'project', usage_count: 3, updated_at: null }]
      }
      return null
    })
    render(<AddFilterPopover onAddFilter={onAddFilter} />)
    await openPopover(user)

    await user.click(screen.getByText('Tag'))
    // The picker lists tags by NAME…
    await user.click(await screen.findByRole('option', { name: 'project' }))

    // …and emits that row's ULID.
    expect(onAddFilter).toHaveBeenCalledWith({ type: 'Tag', tag: '01JTAGPROJECT' })
    expect(onAddFilter).not.toHaveBeenCalledWith({ type: 'Tag', tag: 'project' })
  })

  it('filters the tag picker by name and reports an empty result honestly', async () => {
    const user = userEvent.setup()
    useSpaceStore.setState({ currentSpaceId: 'SPACE_TAGS' })
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_all_tags_in_space') {
        return [{ tag_id: '01JTAGPROJECT', name: 'project', usage_count: 3, updated_at: null }]
      }
      return null
    })
    render(<AddFilterPopover onAddFilter={vi.fn()} />)
    await openPopover(user)

    await user.click(screen.getByText('Tag'))
    await screen.findByRole('option', { name: 'project' })
    await user.type(screen.getByLabelText(t('search.searchTags')), 'zzz')

    expect(await screen.findByText(t('search.noTagsFound'))).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'project' })).not.toBeInTheDocument()
  })

  it('emits a PathGlob primitive (exclude=false) from the path editor', async () => {
    const user = userEvent.setup()
    const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
    render(<AddFilterPopover onAddFilter={onAddFilter} />)
    await openPopover(user)

    await user.click(screen.getByText('Page path'))
    await user.type(screen.getByLabelText('Page path'), 'Projects/*')
    await user.click(screen.getByRole('button', { name: 'Add' }))

    expect(onAddFilter).toHaveBeenCalledWith({
      type: 'PathGlob',
      pattern: 'Projects/*',
      exclude: false,
    })
  })

  // The path-exclude toggle emits PathGlob{exclude:true} ("not path:").
  it('emits a PathGlob primitive (exclude=true) when the Exclude toggle is on', async () => {
    const user = userEvent.setup()
    const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
    render(<AddFilterPopover onAddFilter={onAddFilter} />)
    await openPopover(user)

    await user.click(screen.getByText('Page path'))
    await user.type(screen.getByLabelText('Page path'), 'Projects/*')
    await user.click(screen.getByRole('checkbox', { name: 'Exclude matching pages' }))
    await user.click(screen.getByRole('button', { name: 'Add' }))

    expect(onAddFilter).toHaveBeenCalledWith({
      type: 'PathGlob',
      pattern: 'Projects/*',
      exclude: true,
    })
  })

  // An unclosed `[` is refused here with the Search parser's rule, not only
  // once the backend rejects the applied chip.
  it('shows a malformed pattern inline and refuses to apply it', async () => {
    const user = userEvent.setup()
    const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
    render(<AddFilterPopover onAddFilter={onAddFilter} />)
    await openPopover(user)

    await user.click(screen.getByText('Page path'))
    const input = screen.getByLabelText('Page path')
    // `[[` is user-event's escape for a literal `[`.
    expect(input).not.toHaveAttribute('aria-invalid')
    await user.type(input, ' Projects/[[ab')

    expect(screen.getByRole('alert')).toHaveTextContent('That page name pattern is not valid.')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription('That page name pattern is not valid.')
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
    await user.type(input, '{Enter}')
    expect(onAddFilter).not.toHaveBeenCalled()
    expect(await axe(document.body)).toHaveNoViolations()

    await user.type(input, ']')
    expect(screen.queryByRole('alert')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Add' }))
    expect(onAddFilter).toHaveBeenCalledWith({
      type: 'PathGlob',
      pattern: 'Projects/[ab]',
      exclude: false,
    })
  })

  // The default op is Eq; key + value → Eq with a Text payload.
  it('emits HasProperty with an Eq predicate when a value is given (default op)', async () => {
    const user = userEvent.setup()
    const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
    render(<AddFilterPopover onAddFilter={onAddFilter} />)
    await openPopover(user)

    await user.click(screen.getByText('Has property'))
    await pickKey(user, 'status')
    await user.type(screen.getByLabelText('Value'), 'done')
    await user.click(screen.getByRole('button', { name: 'Add' }))

    expect(onAddFilter).toHaveBeenCalledWith({
      type: 'HasProperty',
      key: 'status',
      predicate: { type: 'Eq', value: { type: 'Text', value: 'done' } },
    })
  })

  // Selecting "is not" emits an Ne predicate.
  it('emits HasProperty with an Ne predicate when "is not" is chosen', async () => {
    const user = userEvent.setup()
    const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
    render(<AddFilterPopover onAddFilter={onAddFilter} />)
    await openPopover(user)

    await user.click(screen.getByText('Has property'))
    await pickKey(user, 'status')
    await user.selectOptions(screen.getByLabelText('Comparison'), 'Ne')
    await user.type(screen.getByLabelText('Value'), 'done')
    await user.click(screen.getByRole('button', { name: 'Add' }))

    expect(onAddFilter).toHaveBeenCalledWith({
      type: 'HasProperty',
      key: 'status',
      predicate: { type: 'Ne', value: { type: 'Text', value: 'done' } },
    })
  })

  // "exists" hides the value input and emits an Exists predicate on the
  // key alone (Apply enabled with no value).
  it('emits HasProperty with an Exists predicate and hides the value input', async () => {
    const user = userEvent.setup()
    const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
    render(<AddFilterPopover onAddFilter={onAddFilter} />)
    await openPopover(user)

    await user.click(screen.getByText('Has property'))
    await pickKey(user, 'status')
    await user.selectOptions(screen.getByLabelText('Comparison'), 'Exists')
    // Value input is gone for Exists.
    expect(screen.queryByLabelText('Value')).not.toBeInTheDocument()
    // Apply is enabled on the key alone.
    const apply = screen.getByRole('button', { name: 'Add' })
    expect(apply).toBeEnabled()
    await user.click(apply)

    expect(onAddFilter).toHaveBeenCalledWith({
      type: 'HasProperty',
      key: 'status',
      predicate: { type: 'Exists' },
    })
  })

  // "doesn't exist" emits a NotExists predicate, value input hidden.
  it('emits HasProperty with a NotExists predicate (value input hidden)', async () => {
    const user = userEvent.setup()
    const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
    render(<AddFilterPopover onAddFilter={onAddFilter} />)
    await openPopover(user)

    await user.click(screen.getByText('Has property'))
    await pickKey(user, 'status')
    await user.selectOptions(screen.getByLabelText('Comparison'), 'NotExists')
    expect(screen.queryByLabelText('Value')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add' }))

    expect(onAddFilter).toHaveBeenCalledWith({
      type: 'HasProperty',
      key: 'status',
      predicate: { type: 'NotExists' },
    })
  })

  it('does not offer Search-only primitives', async () => {
    const user = userEvent.setup()
    render(<AddFilterPopover onAddFilter={vi.fn()} />)
    await openPopover(user)
    expect(screen.queryByText(/regex/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/whole word/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/snippet/i)).not.toBeInTheDocument()
  })

  it('shows the many-filters warning when warnManyFilters is set', async () => {
    const user = userEvent.setup()
    render(<AddFilterPopover onAddFilter={vi.fn()} warnManyFilters />)
    await openPopover(user)
    expect(screen.getByText('Many filters can slow the view.')).toBeInTheDocument()
  })

  // --- Apply disabled while the required input is empty ---
  it('disables Apply while the path input is empty and enables it once filled', async () => {
    const user = userEvent.setup()
    render(<AddFilterPopover onAddFilter={vi.fn()} />)
    await openPopover(user)

    await user.click(screen.getByText('Page path'))
    const apply = screen.getByRole('button', { name: 'Add' })
    expect(apply).toBeDisabled()

    await user.type(screen.getByLabelText('Page path'), 'Projects/*')
    expect(apply).toBeEnabled()
  })

  it('does not emit on Enter while the path input is empty', async () => {
    const user = userEvent.setup()
    const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
    render(<AddFilterPopover onAddFilter={onAddFilter} />)
    await openPopover(user)

    await user.click(screen.getByText('Page path'))
    const input = screen.getByLabelText('Page path')
    input.focus()
    await user.keyboard('{Enter}')
    expect(onAddFilter).not.toHaveBeenCalled()
  })

  it('disables Apply in the property editor while the key is empty', async () => {
    const user = userEvent.setup()
    render(<AddFilterPopover onAddFilter={vi.fn()} />)
    await openPopover(user)

    await user.click(screen.getByText('Has property'))
    const apply = screen.getByRole('button', { name: 'Add' })
    // Value alone (no key) keeps Apply disabled — key is always required.
    await user.type(screen.getByLabelText('Value'), 'done')
    expect(apply).toBeDisabled()

    await pickKey(user, 'status')
    expect(apply).toBeEnabled()
  })

  // For Eq/Ne the value is required too — key alone keeps Apply disabled.
  it('keeps Apply disabled for Eq while the value is empty', async () => {
    const user = userEvent.setup()
    render(<AddFilterPopover onAddFilter={vi.fn()} />)
    await openPopover(user)

    await user.click(screen.getByText('Has property'))
    await pickKey(user, 'status')
    const apply = screen.getByRole('button', { name: 'Add' })
    // Default op is Eq → value still required.
    expect(apply).toBeDisabled()
    await user.type(screen.getByLabelText('Value'), 'done')
    expect(apply).toBeEnabled()
  })

  it('applies the property filter on Enter from the value input', async () => {
    const user = userEvent.setup()
    const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
    render(<AddFilterPopover onAddFilter={onAddFilter} />)
    await openPopover(user)

    await user.click(screen.getByText('Has property'))
    await pickKey(user, 'status')
    await user.type(screen.getByLabelText('Value'), ' done {Enter}')

    expect(onAddFilter).toHaveBeenCalledWith({
      type: 'HasProperty',
      key: 'status',
      predicate: { type: 'Eq', value: { type: 'Text', value: 'done' } },
    })
  })

  it('has no a11y violations with the popover open', async () => {
    const user = userEvent.setup()
    render(<AddFilterPopover onAddFilter={vi.fn()} />)
    await openPopover(user)
    // Radix portals PopoverContent to document.body (outside the render
    // container), so scan the whole body to actually include the open dialog.
    expect(await axe(document.body)).toHaveNoViolations()
  })

  // ── #1280 D2 — advanced-only facets (State / Block type / Due / Scheduled /
  // Created), gated on `showAdvancedFacets`. ───────────────────────────────
  describe('advanced facets (#1280 D2)', () => {
    it('does NOT offer the advanced facets by default (Pages surface unchanged)', async () => {
      const user = userEvent.setup()
      render(<AddFilterPopover onAddFilter={vi.fn()} />)
      await openPopover(user)
      expect(screen.queryByText('State')).not.toBeInTheDocument()
      expect(screen.queryByText('Block type')).not.toBeInTheDocument()
      expect(screen.queryByText('Due date')).not.toBeInTheDocument()
      expect(screen.queryByText('Scheduled')).not.toBeInTheDocument()
      expect(screen.queryByText('Created')).not.toBeInTheDocument()
    })

    it('offers the advanced facets when showAdvancedFacets is set', async () => {
      mockedInvoke.mockImplementation(mockInvokeCommands({ list_all_tags_in_space: () => [] }))
      const user = userEvent.setup()
      render(<AddFilterPopover onAddFilter={vi.fn()} showAdvancedFacets />)
      await openPopover(user)
      expect(screen.getByText('State')).toBeInTheDocument()
      expect(screen.getByText('Block type')).toBeInTheDocument()
      expect(screen.getByText('Due date')).toBeInTheDocument()
      expect(screen.getByText('Scheduled')).toBeInTheDocument()
      expect(screen.getByText('Created')).toBeInTheDocument()
      // The shared facets are still offered alongside them, in a query's words.
      await user.click(screen.getByText('Tag'))
      expect(screen.getByText('Blocks with this tag.')).toBeInTheDocument()
    })

    it('emits a State primitive with the exact { values, is_null, exclude } shape', async () => {
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      render(<AddFilterPopover onAddFilter={onAddFilter} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('State'))
      await user.click(screen.getByRole('checkbox', { name: 'TODO' }))
      await user.click(screen.getByRole('checkbox', { name: 'DOING' }))
      await user.click(screen.getByRole('checkbox', { name: 'Exclude matching blocks' }))
      await user.click(screen.getByRole('button', { name: 'Add' }))

      expect(onAddFilter).toHaveBeenCalledWith({
        type: 'State',
        values: ['TODO', 'DOING'],
        is_null: false,
        exclude: true,
      })
    })

    it('emits a State primitive with is_null when the "no state" toggle is on', async () => {
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      render(<AddFilterPopover onAddFilter={onAddFilter} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('State'))
      await user.click(screen.getByRole('checkbox', { name: 'No state (unset)' }))
      await user.click(screen.getByRole('button', { name: 'Add' }))

      expect(onAddFilter).toHaveBeenCalledWith({
        type: 'State',
        values: [],
        is_null: true,
        exclude: false,
      })
    })

    it('disables State Apply until a value or the is-null toggle is set', async () => {
      const user = userEvent.setup()
      render(<AddFilterPopover onAddFilter={vi.fn()} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('State'))
      const apply = screen.getByRole('button', { name: 'Add' })
      expect(apply).toBeDisabled()
      await user.click(screen.getByRole('checkbox', { name: 'TODO' }))
      expect(apply).toBeEnabled()
    })

    it('emits a BlockType primitive with the exact { values, exclude } shape', async () => {
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      render(<AddFilterPopover onAddFilter={onAddFilter} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Block type'))
      await user.click(screen.getByRole('checkbox', { name: 'Content' }))
      await user.click(screen.getByRole('checkbox', { name: 'Page' }))
      await user.click(screen.getByRole('button', { name: 'Add' }))

      expect(onAddFilter).toHaveBeenCalledWith({
        type: 'BlockType',
        values: ['content', 'page'],
        exclude: false,
      })
    })

    it('emits a DueDate primitive with an OnOrBefore date predicate', async () => {
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      render(<AddFilterPopover onAddFilter={onAddFilter} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Due date'))
      // Default op is OnOrBefore; supply the single date.
      await typeDate(user, screen.getByLabelText('Date'), '2026-04-01')
      await user.click(screen.getByRole('button', { name: 'Add' }))

      expect(onAddFilter).toHaveBeenCalledWith({
        type: 'DueDate',
        predicate: { type: 'OnOrBefore', date: '2026-04-01' },
      })
    })

    it('emits a DueDate IsNull predicate with no date input shown', async () => {
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      render(<AddFilterPopover onAddFilter={onAddFilter} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Due date'))
      await user.selectOptions(screen.getByLabelText('Condition'), 'IsNull')
      expect(screen.queryByLabelText('Date')).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Add' }))

      expect(onAddFilter).toHaveBeenCalledWith({
        type: 'DueDate',
        predicate: { type: 'IsNull' },
      })
    })

    it('emits a Scheduled Between predicate with two dates', async () => {
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      render(<AddFilterPopover onAddFilter={onAddFilter} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Scheduled'))
      await user.selectOptions(screen.getByLabelText('Condition'), 'Between')
      await typeDate(user, screen.getByLabelText('From date'), '2026-01-01')
      await typeDate(user, screen.getByLabelText('To date'), '2026-03-31')
      await user.click(screen.getByRole('button', { name: 'Add' }))

      expect(onAddFilter).toHaveBeenCalledWith({
        type: 'Scheduled',
        predicate: { type: 'Between', from: '2026-01-01', to: '2026-03-31' },
      })
    })

    it('disables date Apply until the required date(s) are supplied', async () => {
      const user = userEvent.setup()
      render(<AddFilterPopover onAddFilter={vi.fn()} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Due date'))
      const apply = screen.getByRole('button', { name: 'Add' })
      expect(apply).toBeDisabled()
      await typeDate(user, screen.getByLabelText('Date'), '2026-04-01')
      expect(apply).toBeEnabled()
    })

    it('emits a Created primitive with the exact { after, before } shape (after only)', async () => {
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      render(<AddFilterPopover onAddFilter={onAddFilter} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Created'))
      await typeDate(user, screen.getByLabelText('Created after'), '2026-01-01')
      await user.click(screen.getByRole('button', { name: 'Add' }))

      expect(onAddFilter).toHaveBeenCalledWith({
        type: 'Created',
        after: '2026-01-01',
        before: null,
      })
    })

    it('emits a Created primitive with both bounds', async () => {
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      render(<AddFilterPopover onAddFilter={onAddFilter} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Created'))
      await typeDate(user, screen.getByLabelText('Created after'), '2026-01-01')
      await typeDate(user, screen.getByLabelText('Created before'), '2026-06-01')
      await user.click(screen.getByRole('button', { name: 'Add' }))

      expect(onAddFilter).toHaveBeenCalledWith({
        type: 'Created',
        after: '2026-01-01',
        before: '2026-06-01',
      })
    })

    it('disables Created Apply until at least one bound is set', async () => {
      const user = userEvent.setup()
      render(<AddFilterPopover onAddFilter={vi.fn()} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Created'))
      const apply = screen.getByRole('button', { name: 'Add' })
      expect(apply).toBeDisabled()
      await typeDate(user, screen.getByLabelText('Created before'), '2026-06-01')
      expect(apply).toBeEnabled()
    })

    it('has no a11y violations with each advanced editor open', async () => {
      const user = userEvent.setup()
      render(<AddFilterPopover onAddFilter={vi.fn()} showAdvancedFacets />)
      await openPopover(user)

      for (const facet of ['State', 'Block type', 'Due date', 'Created']) {
        await user.click(screen.getByText(facet))
        expect(await axe(document.body)).toHaveNoViolations()
        await user.click(screen.getByRole('button', { name: 'Back to all filters' }))
      }
    })
  })

  // ── #4553 Phase 1 — tiered property-predicate exposure: the operator set +
  // `PropertyValue` variant are DERIVED from the key's declared `value_type`
  // (via `listPropertyDefs`); the Pages browser keeps only its four
  // operators of that set. ───────────────────────────────────────────────────
  describe('tiered property-predicate exposure (#4553 Phase 1)', () => {
    // AC1 — a `number`-declared key offers exactly Eq/Ne/Lt/Lte/Gt/Gte/
    // Exists/NotExists, and the emitted primitive carries `PropertyValue::Num`.
    it('AC1 — offers all 8 ordered-comparison ops for a number-declared key and emits Num', async () => {
      mockProperties({ estimate: 'number' })
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      render(<AddFilterPopover onAddFilter={onAddFilter} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Has property'))
      await pickKey(user, 'estimate')

      const select = screen.getByLabelText('Comparison') as HTMLSelectElement
      await waitFor(() => {
        const values = Array.from(select.options).map((o) => o.value)
        expect(values).toEqual(['Eq', 'Ne', 'Lt', 'Lte', 'Gt', 'Gte', 'Exists', 'NotExists'])
      })

      await user.selectOptions(select, 'Gt')
      const valueInput = screen.getByLabelText('Value') as HTMLInputElement
      expect(valueInput).toHaveAttribute('type', 'number')
      await user.type(valueInput, '3')
      await user.click(screen.getByRole('button', { name: 'Add' }))

      expect(onAddFilter).toHaveBeenCalledWith({
        type: 'HasProperty',
        key: 'estimate',
        predicate: { type: 'Gt', value: { type: 'Num', value: 3 } },
      })
    })

    // AC2 — text / select / undeclared all offer exactly Eq/Ne/Contains/
    // StartsWith/Exists/NotExists; ordered comparisons are absent from the DOM
    // (not merely unselected — the <option> itself is not rendered).
    it('AC2 — offers exactly 6 ops (no ordered comparisons) for text/select/undeclared', async () => {
      vi.mocked(invoke).mockImplementation(
        mockInvokeCommands(propertyHandlers({ status: 'select' }, ['loose'])),
      )
      const user = userEvent.setup()
      render(<AddFilterPopover onAddFilter={vi.fn()} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Has property'))
      await pickKey(user, 'status')

      const select = screen.getByLabelText('Comparison') as HTMLSelectElement
      const expectedOps = ['Eq', 'Ne', 'Contains', 'StartsWith', 'Exists', 'NotExists']
      await waitFor(() => {
        expect(Array.from(select.options).map((o) => o.value)).toEqual(expectedOps)
      })
      expect(select.querySelector('option[value="Lt"]')).toBeNull()
      expect(select.querySelector('option[value="Gt"]')).toBeNull()
      expect(select.querySelector('option[value="Lte"]')).toBeNull()
      expect(select.querySelector('option[value="Gte"]')).toBeNull()

      // A name only blocks hold, with no definition, behaves identically.
      await pickKey(user, 'loose')
      await waitFor(() => {
        expect(Array.from(select.options).map((o) => o.value)).toEqual(expectedOps)
      })
    })

    // AC3 — a `date`-declared key gets the app's `DateField`, and emits
    // `PropertyValue::Date`.
    it('AC3 — date-declared key gets a date value input and emits Date', async () => {
      mockProperties({ deadline: 'date' })
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      render(<AddFilterPopover onAddFilter={onAddFilter} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Has property'))
      await pickKey(user, 'deadline')

      const select = screen.getByLabelText('Comparison') as HTMLSelectElement
      await waitFor(() => expect(Array.from(select.options).map((o) => o.value)).toContain('Lte'))
      await user.selectOptions(select, 'Lte')

      await typeDate(user, screen.getByRole('button', { name: 'Value' }), '2026-03-01')
      await user.click(screen.getByRole('button', { name: 'Add' }))

      expect(onAddFilter).toHaveBeenCalledWith({
        type: 'HasProperty',
        key: 'deadline',
        predicate: { type: 'Lte', value: { type: 'Date', value: '2026-03-01' } },
      })
    })

    // AC4 — a `ref`-declared key offers only Eq/Ne/Exists/NotExists, and its
    // value control is the SHARED page/block picker (not a bare text box) —
    // emits `PropertyValue::Ref` carrying the picked page's ULID.
    it('AC4 — ref-declared key uses the page/block picker and emits Ref', async () => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_REF' })
      useResolveStore.setState({ cache: new Map(), version: 0 })
      vi.mocked(invoke).mockImplementation(
        mockInvokeCommands({
          ...propertyHandlers({ owner: 'ref' }),
          list_all_pages_in_space: () => [makePageHeading({ id: 'PAGE_A', content: 'Roadmap' })],
        }),
      )
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      render(<AddFilterPopover onAddFilter={onAddFilter} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Has property'))
      await pickKey(user, 'owner')

      const select = screen.getByLabelText('Comparison') as HTMLSelectElement
      await waitFor(() => {
        expect(Array.from(select.options).map((o) => o.value)).toEqual([
          'Eq',
          'Ne',
          'Exists',
          'NotExists',
        ])
      })

      // The picker, not a bare text box: no plain "Value" text input, and the
      // shared page-search UI (same testid `LinkTargetEditor` builds on) mounts.
      expect(screen.getByTestId('page-ref-input')).toBeInTheDocument()
      await screen.findByText('Roadmap')
      await user.click(screen.getByText('Roadmap'))
      // The "you picked this" readout appears once a page is chosen.
      expect(screen.getByTestId('page-ref-selected')).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Add' }))

      expect(onAddFilter).toHaveBeenCalledWith({
        type: 'HasProperty',
        key: 'owner',
        predicate: { type: 'Eq', value: { type: 'Ref', value: 'PAGE_A' } },
      })
    })

    // #4553 review, note 6 — the operator RECONCILIATION had no test at all
    // (the PR description claimed one; it did not exist). `propOp` is DERIVED
    // during render as `propertyOps.some(op => op.value === rawPropOp) ? rawPropOp
    // : 'Eq'`, so an operator that the newly-typed key's tier does not offer
    // must fall back to `Eq` — both in the rendered <select> and, crucially, in
    // what `buildPredicate` emits. Without the fallback the popover emits a
    // predicate the user cannot see selected: `Contains` against a `number`
    // key, which the engine compiles to `1=0` (matches nothing, silently).
    it('reconciles a now-invalid operator to Eq when the key changes tier', async () => {
      vi.mocked(invoke).mockImplementation(
        mockInvokeCommands({
          ...propertyHandlers({ status: 'text', estimate: 'number' }),
        }),
      )
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      render(<AddFilterPopover onAddFilter={onAddFilter} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Has property'))
      await pickKey(user, 'status')

      // Pick a Text-ONLY operator.
      const select = screen.getByLabelText('Comparison') as HTMLSelectElement
      await waitFor(() => {
        expect(Array.from(select.options).map((o) => o.value)).toContain('Contains')
      })
      await user.selectOptions(select, 'Contains')
      expect(select.value).toBe('Contains')

      // Now retype the key as a `number`-declared one. `Contains` is not in the
      // Num tier, so it must not survive.
      await pickKey(user, 'estimate')
      await waitFor(() => {
        expect(Array.from(select.options).map((o) => o.value)).toEqual([
          'Eq',
          'Ne',
          'Lt',
          'Lte',
          'Gt',
          'Gte',
          'Exists',
          'NotExists',
        ])
      })
      // The <select> shows Eq — not a stale `Contains` pointing at an <option>
      // that no longer renders.
      expect(select.value).toBe('Eq')
      expect(select.querySelector('option[value="Contains"]')).toBeNull()

      // And the EMITTED predicate agrees with what the user can see: `Eq`,
      // over the Num variant the new key's tier selects. (Asserting only the
      // <select> would pass even if `buildPredicate` read the stale operator.)
      await user.type(screen.getByLabelText('Value'), '3')
      await user.click(screen.getByRole('button', { name: 'Add' }))
      expect(onAddFilter).toHaveBeenCalledWith({
        type: 'HasProperty',
        key: 'estimate',
        predicate: { type: 'Eq', value: { type: 'Num', value: 3 } },
      })
    })

    // The OPERAND is reconciled alongside the operator. The
    // operator reconciliation above landed in #4553; the value box was left
    // alone, so `3` typed against a `number`-declared key survived into a
    // `date`-declared one, and Apply emitted `Date("3")`, a comparison against
    // a date nobody typed.
    it('clears the operand when the key changes tier (#4571)', async () => {
      vi.mocked(invoke).mockImplementation(
        mockInvokeCommands({
          ...propertyHandlers({ estimate: 'number', deadline: 'date' }),
        }),
      )
      const user = userEvent.setup()
      render(<AddFilterPopover onAddFilter={vi.fn()} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Has property'))
      await pickKey(user, 'estimate')

      // A DECLARED number key: numeric value control, and a complete operand.
      await waitFor(() => {
        expect(screen.getByLabelText('Value')).toHaveAttribute('type', 'number')
      })
      await user.type(screen.getByLabelText('Value'), '3')
      expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled()

      // Retype it as a DECLARED date key — another tier, another control.
      await pickKey(user, 'deadline')
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Value' })).toHaveTextContent(
          t('taskRow.menuPickDate'),
        )
      })
      expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
    })

    // A `boolean`-declared key is existence-only, see
    // `propertyOpsForValueType`.
    //
    // This also pins the operator FALLBACK: `Eq` is not in this tier, so the
    // pre-#4571 `: 'Eq'` landing spot would leave the <select> pointing at an
    // <option> that does not render.
    it('offers a boolean-declared key existence only, and emits Exists (#4571)', async () => {
      mockProperties({ archived: 'boolean' })
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      render(<AddFilterPopover onAddFilter={onAddFilter} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Has property'))
      await pickKey(user, 'archived')

      const select = screen.getByLabelText('Comparison') as HTMLSelectElement
      await waitFor(() => {
        expect(Array.from(select.options).map((o) => o.value)).toEqual(['Exists', 'NotExists'])
      })
      expect(select.value).toBe('Exists')
      // A nullary operator takes no operand, so there is no value control at all.
      expect(screen.queryByLabelText('Value')).toBeNull()

      await user.click(screen.getByRole('button', { name: 'Add' }))
      expect(onAddFilter).toHaveBeenCalledWith({
        type: 'HasProperty',
        key: 'archived',
        predicate: { type: 'Exists' },
      })
    })

    // AC7 — the Pages browser (no `showAdvancedFacets`) keeps its four
    // operators, but the operand carries the key's declared type: a Text
    // operand against a number property compares `value_text`, which is NULL
    // there, so **is** never matched and **is not** always did.
    it('AC7 — the Pages browser keeps four operators and emits the declared type', async () => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_PAGES' })
      mockProperties({ estimate: 'number' })
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      render(<AddFilterPopover onAddFilter={onAddFilter} />)
      await openPopover(user)

      await user.click(screen.getByText('Has property'))
      await pickKey(user, 'estimate')

      await waitFor(() => {
        expect(screen.getByLabelText('Value')).toHaveAttribute('type', 'number')
      })
      const select = screen.getByLabelText('Comparison') as HTMLSelectElement
      expect(Array.from(select.options).map((o) => o.value)).toEqual([
        'Eq',
        'Ne',
        'Exists',
        'NotExists',
      ])
      await user.type(screen.getByLabelText('Value'), '3')
      await user.click(screen.getByRole('button', { name: 'Add' }))

      expect(onAddFilter).toHaveBeenCalledWith({
        type: 'HasProperty',
        key: 'estimate',
        predicate: { type: 'Eq', value: { type: 'Num', value: 3 } },
      })
    })

    it('AC7 — the Pages browser offers a boolean-declared key existence only', async () => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_PAGES' })
      mockProperties({ archived: 'boolean' })
      const user = userEvent.setup()
      render(<AddFilterPopover onAddFilter={vi.fn()} />)
      await openPopover(user)

      await user.click(screen.getByText('Has property'))
      await pickKey(user, 'archived')

      const select = screen.getByLabelText('Comparison') as HTMLSelectElement
      await waitFor(() => {
        expect(Array.from(select.options).map((o) => o.value)).toEqual(['Exists', 'NotExists'])
      })
    })

    // AC8 — vitest-axe over the widened editor: empty, populated, and the
    // Ref picker's error (load-rejected) state.
    it('AC8 — no a11y violations in the widened property editor (empty + populated)', async () => {
      mockProperties({ estimate: 'number' })
      const user = userEvent.setup()
      render(<AddFilterPopover onAddFilter={vi.fn()} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Has property'))
      // Empty state: key untyped, default Eq/Text.
      expect(await axe(document.body)).toHaveNoViolations()

      await pickKey(user, 'estimate')
      await waitFor(() => {
        const select = screen.getByLabelText('Comparison') as HTMLSelectElement
        expect(Array.from(select.options).map((o) => o.value)).toContain('Lt')
      })
      await user.selectOptions(screen.getByLabelText('Comparison'), 'Gt')
      await user.type(screen.getByLabelText('Value'), '3')
      // Populated state: number key, ordered comparison + value filled.
      expect(await axe(document.body)).toHaveNoViolations()
    })

    it('AC8 — no a11y violations in the Ref picker error (load-rejected) state', async () => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_REF' })
      useResolveStore.setState({ cache: new Map(), version: 0 })
      vi.mocked(invoke).mockImplementation(
        mockInvokeCommands({
          ...propertyHandlers({ owner: 'ref' }),
          list_all_pages_in_space: () => Promise.reject(new Error('backend down')),
        }),
      )
      const user = userEvent.setup()
      render(<AddFilterPopover onAddFilter={vi.fn()} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Has property'))
      await pickKey(user, 'owner')
      // The rejected load recovers to the picker's empty state without crashing.
      await screen.findByText('No matching pages')
      expect(await axe(document.body)).toHaveNoViolations()
    })
  })

  // ── #1478 — relational facets (links-to / linked-from / has-parent-matching),
  // gated on `showAdvancedFacets` alongside the other advanced facets. ─────────
  describe('relational facets (#1478)', () => {
    const SPACE = 'SPACE_REL'

    beforeEach(() => {
      vi.clearAllMocks()
      useSpaceStore.setState({ currentSpaceId: SPACE })
      useResolveStore.setState({ cache: new Map(), version: 0 })
      // The link picker loads the space's pages via `list_all_pages_in_space`.
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_all_pages_in_space')
          return [
            { id: 'PAGE_A', content: 'Roadmap' },
            { id: 'PAGE_B', content: 'Backlog' },
          ]
        if (cmd === 'list_all_tags_in_space')
          return [{ tag_id: '01JTAGURGENT', name: 'urgent', usage_count: 1, updated_at: null }]
        return null
      })
    })

    it('offers the three relational facets when showAdvancedFacets is set', async () => {
      const user = userEvent.setup()
      render(
        <AddFilterPopover
          onAddFilter={vi.fn()}
          showAdvancedFacets
          renderMatcherEditor={renderMatcherEditor}
        />,
      )
      await openPopover(user)
      expect(screen.getByText('Links to')).toBeInTheDocument()
      expect(screen.getByText('Linked from')).toBeInTheDocument()
      expect(screen.getByText('Has parent matching')).toBeInTheDocument()
    })

    it('the link picker stores the ULID and emits a LinksTo primitive', async () => {
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      render(<AddFilterPopover onAddFilter={onAddFilter} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Links to'))
      // The picker shows page titles; clicking one stores its id, not its title.
      await screen.findByText('Roadmap')
      await user.click(screen.getByText('Roadmap'))

      expect(onAddFilter).toHaveBeenCalledWith({ type: 'LinksTo', target: 'PAGE_A' })
    })

    it('filters the picker by folded title search', async () => {
      const user = userEvent.setup()
      render(<AddFilterPopover onAddFilter={vi.fn()} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Linked from'))
      await screen.findByText('Roadmap')
      await user.type(screen.getByLabelText('Search pages'), 'back')
      expect(screen.queryByText('Roadmap')).not.toBeInTheDocument()
      expect(screen.getByText('Backlog')).toBeInTheDocument()
    })

    // A content-less page whose title comes from the resolver must stay
    // visible when the user types that RESOLVED title. Previously the filter
    // matched only `content` (empty here), hiding a row the picker still
    // displayed by its resolved title.
    it('filters on the resolved title for content-less pages', async () => {
      // A page with no in-band content, resolvable to "Hidden Gem" via the cache.
      mockedInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_all_pages_in_space')
          return [
            { id: 'PAGE_A', content: 'Roadmap' },
            { id: 'PAGE_C', content: null },
          ]
        return null
      })
      useResolveStore.setState({
        cache: new Map([
          [`${SPACE}::PAGE_C`, { title: 'Hidden Gem', deleted: false, resolved: true }],
        ]),
        version: 1,
      })

      const user = userEvent.setup()
      render(<AddFilterPopover onAddFilter={vi.fn()} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Links to'))
      await screen.findByText('Hidden Gem')
      await user.type(screen.getByLabelText('Search pages'), 'gem')
      // The resolved-title row survives the filter; the unrelated one is gone.
      expect(screen.getByText('Hidden Gem')).toBeInTheDocument()
      expect(screen.queryByText('Roadmap')).not.toBeInTheDocument()
    })

    it('the linked-from picker emits a LinkedFrom primitive storing the ULID', async () => {
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      render(<AddFilterPopover onAddFilter={onAddFilter} showAdvancedFacets />)
      await openPopover(user)

      await user.click(screen.getByText('Linked from'))
      await screen.findByText('Backlog')
      await user.click(screen.getByText('Backlog'))

      expect(onAddFilter).toHaveBeenCalledWith({ type: 'LinkedFrom', source: 'PAGE_B' })
    })

    it('has-parent-matching nests a sub-expr and compiles to { HasParentMatching, matcher }', async () => {
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      render(
        <AddFilterPopover
          onAddFilter={onAddFilter}
          showAdvancedFacets
          renderMatcherEditor={renderMatcherEditor}
        />,
      )
      await openPopover(user)

      await user.click(screen.getByText('Has parent matching'))
      const editor = await screen.findByTestId('matcher-editor')
      // Apply is gated until the matcher has at least one condition.
      expect(within(editor).getByRole('button', { name: 'Add' })).toBeDisabled()

      // Add a Tag leaf into the nested mini-builder (its own Add-filter popover).
      await user.click(within(editor).getByRole('button', { name: 'Add filter' }))
      // The inner popover is a SECOND dialog (the mini-builder's own AddFilter);
      // scope to the most-recently-opened one.
      const dialogs = await waitFor(() => {
        const all = screen.getAllByRole('dialog', { name: 'Add filter' })
        if (all.length < 2) throw new Error('inner popover not yet open')
        return all
      })
      const inner = dialogs.at(-1) as HTMLElement
      await user.click(within(inner).getByText('Tag'))
      await user.click(await within(inner).findByRole('option', { name: 'urgent' }))

      // Now the matcher is non-empty; Apply the has-parent leaf.
      await waitFor(() =>
        expect(
          within(screen.getByTestId('matcher-editor')).getByRole('button', {
            name: 'Add',
          }),
        ).toBeEnabled(),
      )
      await user.click(
        within(screen.getByTestId('matcher-editor')).getByRole('button', {
          name: 'Add',
        }),
      )

      expect(onAddFilter).toHaveBeenCalledWith({
        type: 'HasParentMatching',
        matcher: {
          type: 'And',
          children: [{ type: 'Leaf', primitive: { type: 'Tag', tag: '01JTAGURGENT' } }],
        },
      })
    })

    it.each([
      ['On a page that…', { type: 'Page' }],
      ['Links to a page that…', { type: 'LinksTo' }],
      ['Linked from a page that…', { type: 'LinkedFrom' }],
      ['Property is a page that…', { type: 'Property', key: 'author' }],
      ['Has a block below that…', { type: 'Below' }],
    ])('%s holds its filter for that relation', async (row, by) => {
      const user = userEvent.setup()
      const onAddFilter = vi.fn<(f: FilterPrimitive) => void>()
      const matcher = { type: 'And' as const, children: [] }
      mockProperties({ author: 'ref' })
      render(
        <AddFilterPopover
          onAddFilter={onAddFilter}
          showAdvancedFacets
          renderMatcherEditor={({ onApply }) => (
            <button type="button" onClick={() => onApply(matcher)}>
              Apply it
            </button>
          )}
        />,
      )
      await openPopover(user)
      await user.click(screen.getByText(row))
      if (by.type === 'Property') {
        expect(screen.queryByText('Apply it')).not.toBeInTheDocument()
        await pickKey(user, 'author')
      }
      await user.click(await screen.findByText('Apply it'))
      expect(onAddFilter).toHaveBeenCalledWith({ type: 'Related', by, matcher })
    })

    it('disables has-parent Apply on an empty matcher', async () => {
      const user = userEvent.setup()
      render(
        <AddFilterPopover
          onAddFilter={vi.fn()}
          showAdvancedFacets
          renderMatcherEditor={renderMatcherEditor}
        />,
      )
      await openPopover(user)

      await user.click(screen.getByText('Has parent matching'))
      const editor = await screen.findByTestId('matcher-editor')
      expect(within(editor).getByRole('button', { name: 'Add' })).toBeDisabled()
      expect(within(editor).getByTestId('matcher-empty-hint')).toBeInTheDocument()
    })

    it('has no a11y violations with each relational editor open', async () => {
      const user = userEvent.setup()
      render(
        <AddFilterPopover
          onAddFilter={vi.fn()}
          showAdvancedFacets
          renderMatcherEditor={renderMatcherEditor}
        />,
      )
      await openPopover(user)

      await user.click(screen.getByText('Links to'))
      await screen.findByText('Roadmap')
      expect(await axe(document.body)).toHaveNoViolations()
      await user.click(screen.getByRole('button', { name: 'Back to all filters' }))

      await user.click(screen.getByText('Has parent matching'))
      await screen.findByTestId('matcher-editor')
      expect(await axe(document.body)).toHaveNoViolations()
      await user.click(screen.getByRole('button', { name: 'Back to all filters' }))

      await user.click(screen.getByText('Property is a page that…'))
      await screen.findByLabelText('Property key')
      expect(await axe(document.body)).toHaveNoViolations()
    })
  })
})
