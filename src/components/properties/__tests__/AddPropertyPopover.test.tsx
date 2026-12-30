/**
 * Tests for AddPropertyPopover component.
 *
 * Validates:
 *  - Renders trigger button with correct label
 *  - Shows definition list in popover
 *  - Filters definitions by search
 *  - Calls onAdd when a definition is clicked
 *  - Shows "Create" button when search doesn't match
 *  - Shows type selector in create flow
 *  - Creates the definition in the active space and adds it
 *  - Displays formatted property names
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import type { PropertyDefinition } from '@/lib/bindings'
import { i18n, t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { propertyDefsQueryKey } from '@/lib/property-caches'
import { queryClient } from '@/lib/query-client'
import { useSpaceStore } from '@/stores/space'

const mockUsePhoneLayout = vi.hoisted(() => vi.fn(() => false))

vi.mock('@/hooks/usePhoneLayout', () => ({
  usePhoneLayout: mockUsePhoneLayout,
}))

vi.mock('lucide-react', () => ({
  Flag: () => <svg data-testid="flag-icon" />,
  CalendarClock: () => <svg data-testid="calendar-clock-icon" />,
  CalendarPlus: () => <svg data-testid="calendar-plus-icon" />,
  Check: () => <svg data-testid="check-icon" />,
  CheckCircle2: () => <svg data-testid="check-circle2-icon" />,
  Clock: () => <svg data-testid="clock-icon" />,
  Info: () => <svg data-testid="info-icon" />,
  MapPin: () => <svg data-testid="map-pin-icon" />,
  Plus: () => <svg data-testid="plus-icon" />,
  Repeat: () => <svg data-testid="repeat-icon" />,
  User: () => <svg data-testid="user-icon" />,
  XIcon: () => <svg data-testid="x-icon" />,
}))

// Radix Select is mocked globally via the shared mock in src/test-setup.ts
// (see src/__tests__/mocks/ui-select.tsx).

import { withOps } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { AddPropertyPopover } from '@/components/properties/AddPropertyPopover'

function makeDef(key: string, valueType = 'text'): PropertyDefinition {
  return {
    key,
    value_type: valueType,
    options: null,
    created_at: '2026-01-01T00:00:00Z',
    builtin: false,
  }
}

/** What `create_property_def` answers in the stub below: the definition it was asked for. */
function createdDef(key: string, valueType: string, multiple = false) {
  return withOps({ ...makeDef(key, valueType), multiple })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockUsePhoneLayout.mockReturnValue(false)
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  stubInvoke(vi.mocked(invoke), {
    create_property_def: ({ key, valueType, multiple }) =>
      createdDef(key as string, valueType as string, multiple === true),
    list_property_keys: () => [],
  })
})

describe('AddPropertyPopover', () => {
  it.each([
    ['the first match', 'ate', 'rate'],
    ['the property of exactly that name', 'Date', 'date'],
    ['nothing while nothing is typed', '', null],
    ['nothing when nothing matches', 'zzz', null],
  ])('Enter adds %s', async (_what, typed, expected) => {
    const onAdd = vi.fn()
    const user = userEvent.setup()
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[makeDef('rate'), makeDef('date')]}
        onAdd={onAdd}
        open
        onOpenChange={vi.fn()}
      />,
    )
    await user.type(screen.getByLabelText(t('pageProperty.searchLabel')), `${typed}{Enter}`)
    expect(onAdd.mock.calls.map(([def]) => def.key)).toEqual(expected === null ? [] : [expected])
  })

  it('finds a built-in by the name the app’s language gives it, and by its key', async () => {
    const english = t('propertiesView.builtinName.meetingDate')
    i18n.addResource(
      'en',
      'translation',
      'propertiesView.builtinName.meetingDate',
      'Tag des Treffens',
    )
    try {
      const user = userEvent.setup()
      const picker = (heldKeys: string[], keys: string[]) => (
        <AddPropertyPopover
          heldKeys={heldKeys}
          definitions={keys.map((key) => makeDef(key))}
          onAdd={vi.fn()}
          open
          onOpenChange={vi.fn()}
        />
      )
      const { rerender } = render(picker([], ['meeting_date', 'rate']))
      const search = screen.getByLabelText(t('pageProperty.searchLabel'))
      for (const typed of ['tag des', 'Tag des Treffens', 'meeting']) {
        await user.clear(search)
        await user.type(search, typed)
        expect(screen.getByRole('button', { name: /Tag des Treffens/ })).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /Rate/ })).not.toBeInTheDocument()
        // The whole name is that property, so there is none to create.
        expect(screen.queryAllByRole('button', { name: /^Create/ })).toHaveLength(
          typed === 'Tag des Treffens' ? 0 : 1,
        )
      }

      rerender(picker(['meeting_date'], ['rate']))
      await user.clear(search)
      await user.type(search, 'Tag des Treffens')
      expect(screen.getByRole('button', { name: /^Create/ })).toHaveTextContent('meeting_date')
    } finally {
      i18n.addResource('en', 'translation', 'propertiesView.builtinName.meetingDate', english)
    }
  })

  it.each([
    ['nothing for the name of a property already there', 'Work', null],
    ['the first match for part of its name', 'wor', 'homework'],
    ['a definition of exactly that name before it', 'Café', 'café'],
  ])('Enter adds %s', async (_what, typed, expected) => {
    const onAdd = vi.fn()
    const user = userEvent.setup()
    render(
      <AddPropertyPopover
        definitions={[makeDef('homework'), makeDef('café')]}
        heldKeys={['work', 'cafe']}
        onAdd={onAdd}
        open
        onOpenChange={vi.fn()}
      />,
    )
    await user.type(screen.getByLabelText(t('pageProperty.searchLabel')), `${typed}{Enter}`)
    expect(onAdd.mock.calls.map(([def]) => def.key)).toEqual(expected === null ? [] : [expected])
  })

  it('inherits the shared viewport cap in the phone sheet', () => {
    mockUsePhoneLayout.mockReturnValue(true)
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[]}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )

    const sheet = screen.getByRole('dialog', { name: 'Add property' })
    expect(sheet).toHaveClass('max-h-[calc(100dvh-var(--phone-header-h)-var(--safe-area-top))]')
    expect(sheet).not.toHaveClass('max-h-[80vh]')
  })

  // The sheet body must not add its own top margin on top of the header gap.
  it.each([false, true])('search field sits directly under the header (phone=%s)', (phone) => {
    mockUsePhoneLayout.mockReturnValue(phone)
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[]}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )

    const search = screen.getByRole('textbox', { name: 'Find or create a property' })
    expect(search.parentElement).not.toHaveClass('mt-4')
  })

  it('renders trigger button', () => {
    render(<AddPropertyPopover heldKeys={[]} definitions={[]} onAdd={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Add property' })).toBeInTheDocument()
  })

  it('shows definition list when opened', async () => {
    const defs = [makeDef('status', 'text'), makeDef('priority', 'number')]
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={defs}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )

    await waitFor(() => {
      expect(screen.getByLabelText('Property picker')).toBeInTheDocument()
      expect(screen.getByText('Status')).toBeInTheDocument()
      expect(screen.getByText('Priority')).toBeInTheDocument()
    })
  })

  it('filters definitions by search', async () => {
    const user = userEvent.setup()
    const defs = [makeDef('status', 'text'), makeDef('priority', 'number')]
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={defs}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )

    await waitFor(() => {
      expect(screen.getByLabelText('Find or create a property')).toBeInTheDocument()
    })

    await user.type(screen.getByLabelText('Find or create a property'), 'stat')

    await waitFor(() => {
      expect(screen.getByText('Status')).toBeInTheDocument()
      expect(screen.queryByText('Priority')).not.toBeInTheDocument()
    })
  })

  it('Enter in the search takes the only match, and clears the search', async () => {
    const user = userEvent.setup()
    const status = makeDef('status', 'text')
    const onAdd = vi.fn()
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[status, makeDef('rating', 'number')]}
        onAdd={onAdd}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Add property' }))
    await user.type(await screen.findByLabelText('Find or create a property'), 'stat{Enter}')

    expect(onAdd.mock.calls).toEqual([[status]])
    await waitFor(() =>
      expect(screen.queryByLabelText('Find or create a property')).not.toBeInTheDocument(),
    )
    await user.click(screen.getByRole('button', { name: 'Add property' }))
    expect(await screen.findByLabelText('Find or create a property')).toHaveValue('')
  })

  it.each([
    { typed: 'no match', text: 'zzz{Enter}', defs: ['status'] },
    { typed: 'nothing', text: '{Enter}', defs: ['status'] },
    { typed: 'a space', text: ' {Enter}', defs: ['status'] },
    { typed: 'another key', text: 'stat{ArrowDown}', defs: ['status'] },
  ])('takes no property on $typed', async ({ text, defs }) => {
    const user = userEvent.setup()
    const onAdd = vi.fn()
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={defs.map((k) => makeDef(k, 'text'))}
        onAdd={onAdd}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Add property' }))
    await user.type(await screen.findByLabelText('Find or create a property'), text)

    expect(screen.getByLabelText('Find or create a property')).toBeInTheDocument()
    expect(onAdd).not.toHaveBeenCalled()
  })

  it('the arrows choose among the matches, and Enter adds the marked one', async () => {
    const user = userEvent.setup()
    const defs = ['stage', 'status', 'station'].map((k) => makeDef(k, 'text'))
    const onAdd = vi.fn()
    render(<AddPropertyPopover heldKeys={[]} definitions={defs} onAdd={onAdd} />)
    await user.click(screen.getByRole('button', { name: 'Add property' }))
    const search = await screen.findByLabelText('Find or create a property')
    const marked = () =>
      document.getElementById(search.getAttribute('aria-activedescendant') ?? '')?.textContent
    expect(marked()).toBeUndefined()
    await user.type(search, 'sta')
    expect(marked()).toContain('Stage')
    await user.keyboard('{ArrowDown}')
    expect(marked()).toContain('Status')
    await user.keyboard('{Enter}')

    expect(onAdd.mock.calls).toEqual([[defs[1]]])
  })

  it('offers to create nothing for a search of spaces', async () => {
    const user = userEvent.setup()
    render(<AddPropertyPopover heldKeys={[]} definitions={[]} onAdd={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: 'Add property' }))
    await user.type(await screen.findByLabelText('Find or create a property'), '  ')

    expect(screen.queryByText(/^Create/)).not.toBeInTheDocument()
  })

  it('keeps the Enter it takes from the button the focus returns to', async () => {
    const user = userEvent.setup()
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[makeDef('status', 'text')]}
        onAdd={vi.fn()}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Add property' }))
    const search = await screen.findByLabelText('Find or create a property')
    await user.type(search, 'stat')

    expect(fireEvent.keyDown(search, { key: 'Enter' })).toBe(false)
    await waitFor(() => expect(search).not.toBeInTheDocument())
  })

  // #8050 W5-22: the whole way without the mouse.
  it('makes a new property with the keyboard', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn()
    render(<AddPropertyPopover heldKeys={[]} definitions={[]} onAdd={onAdd} />)
    await user.click(screen.getByRole('button', { name: 'Add property' }))
    await user.type(await screen.findByLabelText('Find or create a property'), 'client{Enter}')

    const type = screen.getByLabelText(t('pageProperty.valueTypeLabel'))
    await waitFor(() => expect(type).toHaveFocus())
    await user.tab()
    await user.tab()
    await user.keyboard('{Enter}')

    await waitFor(() => expect(onAdd).toHaveBeenCalledOnce())
    expect(onAdd.mock.calls[0]?.[0]).toMatchObject({ key: 'client', value_type: 'text' })
  })

  // WebKit ends the word with `keyCode` 229 and `isComposing` false (#8050 J6-37).
  it.each([{ isComposing: true }, { keyCode: 229 }])(
    'takes no property on the Enter that ends an input-method word (%o)',
    async (ending) => {
      const user = userEvent.setup()
      const onAdd = vi.fn()
      render(
        <AddPropertyPopover
          heldKeys={[]}
          definitions={[makeDef('status', 'text')]}
          onAdd={onAdd}
        />,
      )
      await user.click(screen.getByRole('button', { name: 'Add property' }))
      const search = await screen.findByLabelText('Find or create a property')
      await user.type(search, 'stat')
      fireEvent.keyDown(search, { key: 'Enter', ...ending })

      expect(onAdd).not.toHaveBeenCalled()
    },
  )

  // Unicode-aware fold via `matchesSearchFolded`.
  it('search matches accented property key via diacritic fold', async () => {
    const user = userEvent.setup()
    const defs = [makeDef('café-visits', 'number'), makeDef('priority', 'number')]
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={defs}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )

    // `formatPropertyName('café-visits')` renders as `Café Visits`.
    await waitFor(() => {
      expect(screen.getByText('Café Visits')).toBeInTheDocument()
    })

    await user.type(screen.getByLabelText('Find or create a property'), 'cafe')

    await waitFor(() => {
      expect(screen.getByText('Café Visits')).toBeInTheDocument()
      expect(screen.queryByText('Priority')).not.toBeInTheDocument()
    })
  })

  // Both the filter AND the "exists-exact-match" check must
  // agree on Unicode equivalence, otherwise the picker shows the match
  // and the "Create new" suggestion simultaneously when the user types
  // a diacritic-folded form of an existing key.
  it('does NOT show "Create new" suggestion when Unicode fold matches existing definition', async () => {
    const user = userEvent.setup()
    const defs = [makeDef('café-visits', 'number')]
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={defs}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )

    await user.type(screen.getByLabelText('Find or create a property'), 'cafe-visits')

    await waitFor(() => {
      expect(screen.getByText('Café Visits')).toBeInTheDocument()
    })
    // The "Create new" prompt only appears when no existing def
    // matches.  Fold makes `cafe-visits` match `café-visits`, so the
    // create flow must stay hidden.
    expect(screen.queryByRole('button', { name: /create "cafe-visits"/i })).not.toBeInTheDocument()
  })

  // #4514, fixed in #4522 — the sigma-collapse fix in `foldForSearch`
  // broadens this exact-match dedupe, not just substring search: a
  // definition key stored with a word-final sigma (U+03C2, 'ς') now
  // folds equal to a search typed with the regular sigma (U+03C3,
  // 'σ'). Pin the user-visible consequence (the "Create new"
  // affordance stays suppressed), not just fold equality.
  //
  // Both sigmas are written as escapes rather than pasted: the two glyphs
  // are indistinguishable at a glance, and if the stored key and the
  // typed search ended in the *same* sigma the assertions below would
  // hold with or without the fold — a tautology, not a test.
  it('does NOT show "Create new" suggestion when the only difference is Greek final-sigma form (#4514, fixed in #4522)', async () => {
    const STORED_KEY = 'οδο\u03C2' // word-final sigma
    const TYPED_QUERY = 'οδο\u03C3' // regular sigma
    // Tamper-detector: normalising either escape to the other sigma makes
    // the two words identical and the assertions below vacuous. Assert
    // which code points, not just that the strings differ — otherwise a
    // swap to any other distinct pair would also pass this check.
    expect(TYPED_QUERY).not.toBe(STORED_KEY)
    expect(STORED_KEY.codePointAt(3)).toBe(0x03c2)
    expect(TYPED_QUERY.codePointAt(3)).toBe(0x03c3)
    const user = userEvent.setup()
    const defs = [makeDef(STORED_KEY)]
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={defs}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )

    // Regular sigma (U+03C3) where the stored key ends in the
    // word-final form (U+03C2) — same word, different sigma glyph.
    await user.type(screen.getByLabelText('Find or create a property'), TYPED_QUERY)

    await waitFor(() => {
      expect(screen.getByText('Οδο\u03C2')).toBeInTheDocument()
    })
    // TYPED_QUERY is interpolated into a RegExp source rather than used
    // as a literal, unlike the ASCII case above. Safe today only because
    // TYPED_QUERY's alphabet (Greek letters, escapes) contains no regex
    // metacharacters; escape it first if that constant ever gains one.
    expect(
      screen.queryByRole('button', { name: new RegExp(`create "${TYPED_QUERY}"`, 'i') }),
    ).not.toBeInTheDocument()
  })

  it('calls onAdd when a definition is clicked', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn()
    const defs = [makeDef('status', 'text')]
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={defs}
        onAdd={onAdd}
        open
        onOpenChange={vi.fn()}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('Status')).toBeInTheDocument()
    })

    await user.click(screen.getByText('Status'))

    expect(onAdd).toHaveBeenCalledWith(defs[0])
  })

  // Radix refocuses the trigger one timer after the picker unmounts; the timer
  // is held here until the new row's input has the focus, the order a stalled
  // main thread produces by chance.
  it.each([false, true])(
    'leaves the focus on the input it moved to while the picker closed (phone=%s)',
    async (phone) => {
      mockUsePhoneLayout.mockReturnValue(phone)
      const user = userEvent.setup()
      render(
        <>
          <AddPropertyPopover heldKeys={[]} definitions={[makeDef('context')]} onAdd={vi.fn()} />
          <input aria-label="new value" />
        </>,
      )
      await user.click(screen.getByRole('button', { name: 'Add property' }))

      const held: Array<() => void> = []
      const realSetTimeout = window.setTimeout.bind(window)
      vi.spyOn(window, 'setTimeout').mockImplementation(((
        fn: () => void,
        ms?: number,
        ...rest: unknown[]
      ) => {
        if (!ms) {
          held.push(fn)
          return 0
        }
        return realSetTimeout(fn, ms, ...rest)
      }) as typeof window.setTimeout)

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /Context/ }))
      })
      const input = screen.getByRole('textbox', { name: 'new value' })
      input.focus()
      act(() => {
        for (const fn of held.splice(0)) fn()
      })
      vi.mocked(window.setTimeout).mockRestore()

      expect(screen.queryByRole('button', { name: /Context/ })).not.toBeInTheDocument()
      expect(input).toHaveFocus()
    },
  )

  it('shows "Create" button when search does not match', async () => {
    const user = userEvent.setup()
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[]}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )

    await waitFor(() => {
      expect(screen.getByLabelText('Find or create a property')).toBeInTheDocument()
    })

    await user.type(screen.getByLabelText('Find or create a property'), 'newfield')

    await waitFor(() => {
      expect(screen.getByText(/Create "newfield"/)).toBeInTheDocument()
    })
  })

  // Its row would be hidden as the app's own value (`isListedPropertyKey`).
  it.each(['bookmark', ' template ', 'canvas'])(
    'offers no property under the name "%s", which the app keeps, and says so',
    async (name) => {
      const user = userEvent.setup()
      render(
        <AddPropertyPopover
          heldKeys={[]}
          definitions={[]}
          onAdd={vi.fn()}
          open
          onOpenChange={vi.fn()}
        />,
      )
      const search = await screen.findByLabelText('Find or create a property')

      await user.type(search, name)
      const reserved = t('propertiesView.reservedKey', { key: name.trim() })
      expect(screen.getByRole('alert')).toHaveTextContent(reserved)
      expect(search).toHaveAccessibleDescription(reserved)
      expect(screen.queryByText(/^Create "/)).not.toBeInTheDocument()

      await user.type(search, 's')
      expect(screen.getByText(/^Create "/)).toBeInTheDocument()
      expect(screen.queryByText(/is used by the app/)).not.toBeInTheDocument()
    },
  )

  it('makes the spaces of a name hyphens, and finds the key they already name', async () => {
    const onAdd = vi.fn()
    const user = userEvent.setup()
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[makeDef('Read-by')]}
        onAdd={onAdd}
        open
        onOpenChange={vi.fn()}
      />,
    )
    const search = screen.getByLabelText(t('pageProperty.searchLabel'))
    await user.type(search, 'read by')
    expect(screen.queryByText(/^Create "/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Read By/ })).toBeInTheDocument()

    await user.clear(search)
    await user.type(search, ' Reading  time ')
    await user.click(screen.getByText(/^Create "Reading-time"/))
    await user.click(screen.getByRole('button', { name: /create property/i }))

    await waitFor(() => expect(onAdd).toHaveBeenCalledWith(createdDef('Reading-time', 'text')))
  })

  it('takes a name spelled anew for the property that has it, held, built in or reserved', async () => {
    const user = userEvent.setup()
    render(
      <AddPropertyPopover
        heldKeys={['reading_time']}
        definitions={[]}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )
    const search = screen.getByLabelText(t('pageProperty.searchLabel'))
    await user.type(search, 'Reading time')
    expect(screen.getByText(/^Create "reading_time"/)).toBeInTheDocument()

    await user.clear(search)
    await user.type(search, 'Due Date')
    expect(screen.getByText(/^Create "due_date"/)).toBeInTheDocument()

    await user.clear(search)
    await user.type(search, 'Saved view')
    expect(search).toHaveAccessibleDescription(
      t('propertiesView.reservedKey', { key: 'Saved-view' }),
    )

    await user.clear(search)
    await user.type(search, 'journal template')
    expect(search).toHaveAccessibleDescription(
      t('propertiesView.reservedKey', { key: 'journal-template' }),
    )
  })

  it('says which signs a name takes while it is typed, before the type is asked', async () => {
    const user = userEvent.setup()
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[]}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )
    const search = screen.getByLabelText(t('pageProperty.searchLabel'))
    await user.type(search, 'año')

    expect(search).toHaveAccessibleDescription(t('propertiesView.keySigns'))
    expect(search).toBeInvalid()
    expect(screen.queryByText(/^Create "/)).not.toBeInTheDocument()

    await user.clear(search)
    await user.type(search, 'ano')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText(/^Create "ano"/)).toBeInTheDocument()
  })

  it('offers to declare a name beyond a to z that a block of the space holds', async () => {
    const user = userEvent.setup()
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    stubInvoke(vi.mocked(invoke), { list_property_keys: () => ['Größe'] })
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[]}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )
    await user.type(screen.getByLabelText(t('pageProperty.searchLabel')), 'Gro\u0308ße')

    expect(await screen.findByText(/^Create "Größe"/)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  // Sub-fix 7 — surface the default value type next to the
  // "Create new" label so users know what they get when clicking.
  it(' sub-fix 7 — surfaces the default "(text)" hint on the Create new button', async () => {
    const user = userEvent.setup()
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[]}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )

    await user.type(screen.getByLabelText('Find or create a property'), 'myfield')

    const hint = await screen.findByTestId('create-new-type-hint')
    expect(hint).toHaveTextContent('(text)')

    // The hint sits on the Create new button as a sibling of the label
    const createBtn = screen.getByText(/Create "myfield"/).closest('button')
    expect(createBtn).not.toBeNull()
    expect(createBtn).toContainElement(hint)
  })

  it('shows type selector after clicking Create', async () => {
    const user = userEvent.setup()
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[]}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )

    await waitFor(() => {
      expect(screen.getByLabelText('Find or create a property')).toBeInTheDocument()
    })

    await user.type(screen.getByLabelText('Find or create a property'), 'myfield')

    await waitFor(() => {
      expect(screen.getByText(/Create "myfield"/)).toBeInTheDocument()
    })

    await user.click(screen.getByText(/Create "myfield"/))

    await waitFor(() => {
      expect(screen.getByLabelText('Value type')).toBeInTheDocument()
    })
  })

  // The boolean value-type option must appear alongside text/number/
  // date/select/ref so users can create native boolean property defs.
  it('surfaces a "boolean" option in the value-type selector', async () => {
    const user = userEvent.setup()
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[]}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )

    await waitFor(() => {
      expect(screen.getByLabelText('Find or create a property')).toBeInTheDocument()
    })
    await user.type(screen.getByLabelText('Find or create a property'), 'myflag')
    await user.click(screen.getByText(/Create "myflag"/))

    const select = (await screen.findByLabelText('Value type')) as HTMLSelectElement
    const optionValues = Array.from(select.options).map((o) => o.value)
    expect(optionValues).toEqual(
      expect.arrayContaining(['text', 'number', 'date', 'select', 'ref', 'boolean']),
    )
  })

  it('a disabled Add says why behind an ⓘ beside it (#6895)', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[]}
        onAdd={vi.fn()}
        disabled
        disabledTooltip="Properties loading…"
      />,
    )
    expect(screen.getByRole('button', { name: t('pageProperty.addPropertyLabel') })).toBeDisabled()
    expect(await axe(container)).toHaveNoViolations()

    await user.click(
      screen.getByRole('button', { name: t('pageProperty.addPropertyDisabledInfo') }),
    )

    expect(
      await screen.findByRole('dialog', { name: t('pageProperty.addPropertyDisabledInfo') }),
    ).toHaveTextContent('Properties loading…')
  })

  // Extra a11y audit covering the create-definition surface (which
  // includes the boolean option). The default "browse mode" axe pass at the
  // top of this file does not render the create-definition select, so the
  // boolean SelectItem stays uncovered without this second pass.
  it('has no a11y violations with the create-definition select visible', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[]}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )

    await waitFor(() => {
      expect(screen.getByLabelText('Find or create a property')).toBeInTheDocument()
    })
    await user.type(screen.getByLabelText('Find or create a property'), 'myflag')
    await user.click(screen.getByText(/Create "myflag"/))
    await waitFor(() => {
      expect(screen.getByLabelText('Value type')).toBeInTheDocument()
    })

    expect(await axe(container)).toHaveNoViolations()
  })

  it('creates a definition with its key and type and adds it', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn()
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[]}
        onAdd={onAdd}
        open
        onOpenChange={vi.fn()}
      />,
    )

    await waitFor(() => {
      expect(screen.getByLabelText('Find or create a property')).toBeInTheDocument()
    })

    await user.type(screen.getByLabelText('Find or create a property'), 'newfield')

    await waitFor(() => {
      expect(screen.getByText(/Create "newfield"/)).toBeInTheDocument()
    })
    await user.click(screen.getByText(/Create "newfield"/))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /create property/i })).toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: /create property/i }))

    await waitFor(() => expect(onAdd).toHaveBeenCalledWith(createdDef('newfield', 'text')))
  })

  // A `url` definition is declared from this popover; the selected
  // type has to reach `create_property_def` verbatim or the definition lands as text.
  it('creates a url definition', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn()
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[]}
        onAdd={onAdd}
        open
        onOpenChange={vi.fn()}
      />,
    )

    await waitFor(() => {
      expect(screen.getByLabelText('Find or create a property')).toBeInTheDocument()
    })
    await user.type(screen.getByLabelText('Find or create a property'), 'homepage')
    await user.click(screen.getByText(/Create "homepage"/))

    await user.selectOptions(await screen.findByLabelText('Value type'), 'url')
    await user.click(screen.getByRole('button', { name: /create property/i }))

    await waitFor(() => expect(onAdd).toHaveBeenCalledWith(createdDef('homepage', 'url')))
  })

  // The popover offers a date-and-time definition by its label.
  it('creates a datetime definition', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn()
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[]}
        onAdd={onAdd}
        open
        onOpenChange={vi.fn()}
      />,
    )

    await user.type(await screen.findByLabelText('Find or create a property'), 'meeting')
    await user.click(screen.getByText(/Create "meeting"/))

    const typeSelect = (await screen.findByLabelText('Value type')) as HTMLSelectElement
    const option = Array.from(typeSelect.options).find((o) => o.value === 'datetime')
    expect(option?.textContent).toBe(t('pageProperty.datetimeType'))
    await user.selectOptions(typeSelect, 'datetime')
    await user.click(screen.getByRole('button', { name: /create property/i }))

    await waitFor(() => expect(onAdd).toHaveBeenCalledWith(createdDef('meeting', 'datetime')))
  })

  // The create flow declares a list with its item type.
  it('creates a definition that holds several values', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn()
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[]}
        onAdd={onAdd}
        open
        onOpenChange={vi.fn()}
      />,
    )
    await user.type(await screen.findByLabelText('Find or create a property'), 'authors')
    await user.click(await screen.findByText(/Create "authors"/))

    await user.click(screen.getByRole('checkbox', { name: t('properties.holdsSeveralValues') }))
    await user.click(screen.getByRole('button', { name: /create property/i }))

    await waitFor(() => expect(onAdd).toHaveBeenCalledWith(createdDef('authors', 'text', true)))
  })

  it('offers no several values for a boolean', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn()
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[]}
        onAdd={onAdd}
        open
        onOpenChange={vi.fn()}
      />,
    )
    await user.type(await screen.findByLabelText('Find or create a property'), 'billable')
    await user.click(await screen.findByText(/Create "billable"/))
    await user.click(screen.getByRole('checkbox', { name: t('properties.holdsSeveralValues') }))

    await user.selectOptions(screen.getByLabelText(t('pageProperty.valueTypeLabel')), 'boolean')
    expect(
      screen.queryByRole('checkbox', { name: t('properties.holdsSeveralValues') }),
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /create property/i }))

    await waitFor(() => expect(onAdd).toHaveBeenCalledWith(createdDef('billable', 'boolean')))
  })

  // The new row is typed by the shared definitions, which the change feed re-reads later.
  it('puts what it created in the shared definitions once, before adding it', async () => {
    const user = userEvent.setup()
    const key = propertyDefsQueryKey('SPACE_1')
    queryClient.setQueryData(key, [makeDef('status'), makeDef('rating', 'text')])
    const seen: unknown[] = []
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[makeDef('status')]}
        onAdd={() => void seen.push(queryClient.getQueryData(key))}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Add property' }))
    await user.type(await screen.findByLabelText('Find or create a property'), ' rating ')
    await user.click(await screen.findByText(/Create "rating"/))
    await user.selectOptions(screen.getByLabelText('Value type'), 'number')
    await user.click(screen.getByRole('button', { name: /create property/i }))

    await waitFor(() => expect(seen).toEqual([[makeDef('status'), createdDef('rating', 'number')]]))
    await waitFor(() => expect(screen.queryByLabelText('Find or create a property')).toBeNull())
  })

  it('creates nothing without an active space', async () => {
    const user = userEvent.setup()
    useSpaceStore.setState({ currentSpaceId: null })
    render(<AddPropertyPopover heldKeys={[]} definitions={[]} onAdd={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: 'Add property' }))
    await user.type(await screen.findByLabelText('Find or create a property'), 'year')
    await user.click(await screen.findByText(/Create "year"/))
    await user.click(screen.getByRole('button', { name: /create property/i }))

    expect(vi.mocked(invoke)).not.toHaveBeenCalled()
  })

  it('logs a failure to create with its key, and says the property was not created', async () => {
    const user = userEvent.setup()
    const logged = vi.spyOn(logger, 'error')
    const failure = new Error('ipc down')
    stubInvoke(vi.mocked(invoke), { create_property_def: () => Promise.reject(failure) })
    render(<AddPropertyPopover heldKeys={[]} definitions={[]} onAdd={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: 'Add property' }))
    await user.type(await screen.findByLabelText('Find or create a property'), 'year')
    await user.click(await screen.findByText(/Create "year"/))
    await user.click(screen.getByRole('button', { name: /create property/i }))

    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('property.createDefFailed')),
    )
    expect(logged).toHaveBeenCalledWith(
      'AddPropertyPopover',
      expect.any(String),
      { key: 'year' },
      failure,
    )
  })

  it('adds nothing, says why and stays open when the definition is refused', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn()
    stubInvoke(vi.mocked(invoke), {
      create_property_def: () =>
        Promise.reject({ kind: 'validation', message: "'year' already holds text" }),
    })
    render(<AddPropertyPopover heldKeys={[]} definitions={[]} onAdd={onAdd} />)
    await user.click(screen.getByRole('button', { name: 'Add property' }))
    await user.type(await screen.findByLabelText('Find or create a property'), 'year')
    await user.click(await screen.findByText(/Create "year"/))
    await user.click(screen.getByRole('button', { name: /create property/i }))

    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
        expect.stringContaining("'year' already holds text"),
      ),
    )
    expect(onAdd).not.toHaveBeenCalled()
    // What was typed stays, so the name or the type can be put right.
    expect(screen.getByLabelText('Find or create a property')).toHaveValue('year')
    expect(screen.getByRole('button', { name: /create property/i })).toBeInTheDocument()
  })

  it('marks a definition that holds several values in the picker', async () => {
    const defs = [{ ...makeDef('authors', 'select'), multiple: true }]
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={defs}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )

    expect(
      await screen.findByText(
        t('properties.severalValuesType', { type: t('pageProperty.selectType') }),
      ),
    ).toBeInTheDocument()
  })

  it('displays formatted property names', async () => {
    const defs = [makeDef('created_at', 'date'), makeDef('my_custom_prop', 'text')]
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={defs}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('Created At')).toBeInTheDocument()
      expect(screen.getByText('My Custom Prop')).toBeInTheDocument()
    })
  })

  it('shows type badges alongside definition names', async () => {
    const defs = [makeDef('status', 'text'), makeDef('count', 'number')]
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={defs}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('text')).toBeInTheDocument()
      expect(screen.getByText('number')).toBeInTheDocument()
    })
  })

  it('has no a11y violations', async () => {
    const defs = [makeDef('status', 'text')]
    const { container } = render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={defs}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })

  // Definition rows render via the Button primitive so they inherit
  // the focus-visible ring tokens from buttonVariants.
  it('definition rows render as Button primitives with focus-visible ring tokens', async () => {
    const defs = [makeDef('status', 'text')]
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={defs}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )

    const row = await screen.findByRole('button', { name: /Status/ })
    expect(row.className).toContain('focus-ring-visible')
  })

  // The type-hint contrast fix. The hint must not use the old
  // text-xs opacity-70 combo (both font-size and contrast were below
  // WCAG AA); it should now use text-xs + text-muted-foreground.
  it('create-new-type-hint uses text-xs + text-muted-foreground (no opacity-70)', async () => {
    const user = userEvent.setup()
    render(
      <AddPropertyPopover
        heldKeys={[]}
        definitions={[]}
        onAdd={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    )

    await user.type(screen.getByLabelText('Find or create a property'), 'myfield')
    const hint = await screen.findByTestId('create-new-type-hint')

    expect(hint.className).toContain('text-xs')
    expect(hint.className).toContain('text-muted-foreground')
    expect(hint.className).not.toContain('opacity-70')
  })
})
